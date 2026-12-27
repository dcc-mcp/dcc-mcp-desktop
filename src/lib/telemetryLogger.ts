/**
 * Structured Telemetry & Interface Logger for DCC Buddy (`dcc-mcp-desktop`).
 *
 * Captures ring-buffered, redacted, machine-readable logs across HTTP/loopback
 * API calls, Tauri IPC invocations, SSE streams, Live Call lifecycle, thread
 * scheduling transitions, and UI errors so AI agents can debug deterministically
 * via `window.__DCC_TELEMETRY__` without manual reproduction.
 */

export type TelemetryCategory =
  | 'http'
  | 'ipc'
  | 'sse'
  | 'store'
  | 'live-call'
  | 'thread'
  | 'ui'
  | 'error';

export type TelemetryLevel = 'debug' | 'info' | 'warn' | 'error';

export interface TelemetryEntry {
  seq: number;
  ts: string;
  epochMs: number;
  category: TelemetryCategory;
  level: TelemetryLevel;
  action: string;
  traceId?: string;
  durationMs?: number;
  status?: number;
  ok?: boolean;
  meta?: Record<string, unknown>;
}

export interface TelemetryFilter {
  category?: TelemetryCategory | TelemetryCategory[];
  level?: TelemetryLevel | TelemetryLevel[];
  sinceSeq?: number;
  search?: string;
  limit?: number;
}

export interface TelemetrySummary {
  totalRecorded: number;
  buffered: number;
  byCategory: Record<string, number>;
  byLevel: Record<string, number>;
  httpErrors: number;
  slowRequests: number;
  avgHttpDurationMs: number;
  lastError: TelemetryEntry | null;
}

export interface TelemetrySpan {
  spanId: string;
  traceId: string;
  parentSpanId?: string;
  name: string;
  category: TelemetryCategory;
  threadId?: string;
  runId?: string;
  startEpochMs: number;
  endEpochMs?: number;
  durationMs?: number;
  ttftMs?: number;
  status: 'running' | 'ok' | 'error';
  meta?: Record<string, unknown>;
}

export interface TelemetryPerfSnapshot {
  heapUsedMb: number | null;
  heapLimitMb: number | null;
  domNodes: number;
  uptimeMs: number;
  p50SpanMs: number;
  p95SpanMs: number;
  activeSpans: number;
}

export interface TelemetryTraceWaterfall {
  traceId: string;
  totalDurationMs: number;
  spanCount: number;
  errorCount: number;
  spans: TelemetrySpan[];
}

const MAX_BUFFER_SIZE = 600;
const MAX_SPANS = 300;
const SLOW_HTTP_MS = 2000;
const SENSITIVE_KEY_RE =
  /(?:authorization|cookie|token|secret|api[_-]?key|password|passwd|credential|bearer|sdp|^(?:(?:file|requested|resolved|normalized)[_-]?)?path$)/i;

let nextSeq = 1;
let nextSpanSeq = 1;
const ring: TelemetryEntry[] = [];
const spans: TelemetrySpan[] = [];
const activeSpansById = new Map<string, TelemetrySpan>();
const bootEpochMs = Date.now();
const listeners = new Set<(entry: TelemetryEntry) => void>();

export function createTraceId(prefix = 'tr'): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
}

export function sanitizeUrl(rawUrl: string): string {
  try {
    const u = new URL(rawUrl, 'http://localhost');
    for (const key of Array.from(u.searchParams.keys())) {
      if (SENSITIVE_KEY_RE.test(key)) {
        u.searchParams.set(key, '[REDACTED]');
      }
    }
    return rawUrl.startsWith('http://') || rawUrl.startsWith('https://')
      ? u.toString()
      : `${u.pathname}${u.search}`;
  } catch {
    return sanitizeMessage(rawUrl).slice(0, 240);
  }
}

/**
 * Redact credentials embedded in free-form error messages (e.g. a failed
 * request URL carrying `?token=...`) before the message is stored or exported.
 * `sanitizeMeta` only redacts sensitive object keys, so message strings need
 * explicit value-level redaction.
 */
export function sanitizeMessage(message: string): string {
  // Bound the input before matching. A pathological long message (e.g. thousands
  // of dashes) makes the key/value pattern rescan overlapping suffixes in both
  // global error hooks, which runs synchronously and can freeze the UI.
  const bounded = message.length > 320 ? message.slice(0, 320) : message;
  const redacted = bounded
    // `?token=abc`, `&api_key=abc`, `?access-token=abc` (URL query parameters)
    .replace(/([?&])([a-z0-9_-]+)=([^\s&"']+)/gi, (whole, sep, key) =>
      SENSITIVE_KEY_RE.test(key) ? `${sep}${key}=[REDACTED]` : whole,
    )
    // `token=abc`, `authorization: Bearer abc` (free-form key/value pairs).
    // Capture a leading `Bearer <token>` as part of the sensitive key's value so
    // the whole credential is removed; otherwise the generic pass only replaces
    // up to the first space and leaves the token for the bearer pass to miss.
    .replace(/\b([a-z0-9_-]+)\s*[:=]\s*(Bearer\s+[a-z0-9._~+/=-]+|[^\s,;"']+)/gi, (whole, key) =>
      SENSITIVE_KEY_RE.test(key) ? `${key}=[REDACTED]` : whole,
    )
    .replace(/\b(bearer)\s+[a-z0-9._~+/=-]+/gi, '$1 [REDACTED]');
  return redacted.length > 320 ? `${redacted.slice(0, 320)}…` : redacted;
}

export function sanitizeMeta(
  value: unknown,
  depth = 0,
): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    return value.length > 320 ? `${value.slice(0, 320)}…(${value.length} chars)` : value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (value instanceof Error) {
    return { name: value.name, message: sanitizeMessage(value.message) };
  }
  if (depth >= 3) return '[max-depth]';
  if (Array.isArray(value)) {
    return value.slice(0, 16).map((item) => sanitizeMeta(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    const entries = Object.entries(value as Record<string, unknown>).slice(0, 24);
    for (const [k, v] of entries) {
      if (SENSITIVE_KEY_RE.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = sanitizeMeta(v, depth + 1);
      }
    }
    return out;
  }
  return String(value);
}

export function logTelemetry(input: {
  category: TelemetryCategory;
  level?: TelemetryLevel;
  action: string;
  traceId?: string;
  durationMs?: number;
  status?: number;
  ok?: boolean;
  meta?: Record<string, unknown>;
}): TelemetryEntry {
  const now = Date.now();
  const entry: TelemetryEntry = {
    seq: nextSeq++,
    ts: new Date(now).toISOString(),
    epochMs: now,
    category: input.category,
    level: input.level ?? (input.ok === false ? 'error' : 'info'),
    action: input.action,
    ...(input.traceId ? { traceId: input.traceId } : {}),
    ...(typeof input.durationMs === 'number'
      ? { durationMs: Math.round(input.durationMs * 10) / 10 }
      : {}),
    ...(typeof input.status === 'number' ? { status: input.status } : {}),
    ...(typeof input.ok === 'boolean' ? { ok: input.ok } : {}),
    ...(input.meta ? { meta: sanitizeMeta(input.meta) as Record<string, unknown> } : {}),
  };

  ring.push(entry);
  if (ring.length > MAX_BUFFER_SIZE) {
    ring.splice(0, ring.length - MAX_BUFFER_SIZE);
  }

  for (const listener of listeners) {
    try {
      listener(entry);
    } catch {
      // Never allow telemetry subscribers to break app execution.
    }
  }

  return entry;
}

export function getTelemetryLogs(filter?: TelemetryFilter): TelemetryEntry[] {
  let result = ring.slice();
  if (filter) {
    if (filter.category) {
      const cats = new Set(Array.isArray(filter.category) ? filter.category : [filter.category]);
      result = result.filter((e) => cats.has(e.category));
    }
    if (filter.level) {
      const levels = new Set(Array.isArray(filter.level) ? filter.level : [filter.level]);
      result = result.filter((e) => levels.has(e.level));
    }
    if (typeof filter.sinceSeq === 'number') {
      result = result.filter((e) => e.seq > filter.sinceSeq!);
    }
    if (filter.search && filter.search.trim()) {
      const q = filter.search.trim().toLowerCase();
      result = result.filter(
        (e) =>
          e.action.toLowerCase().includes(q) ||
          JSON.stringify(e.meta ?? '').toLowerCase().includes(q),
      );
    }
    if (typeof filter.limit === 'number' && filter.limit > 0) {
      result = result.slice(-filter.limit);
    }
  }
  return result;
}

export function getTelemetrySummary(): TelemetrySummary {
  const byCategory: Record<string, number> = {};
  const byLevel: Record<string, number> = {};
  let httpErrors = 0;
  let slowRequests = 0;
  let httpDurationSum = 0;
  let httpCount = 0;
  let lastError: TelemetryEntry | null = null;

  for (const e of ring) {
    byCategory[e.category] = (byCategory[e.category] ?? 0) + 1;
    byLevel[e.level] = (byLevel[e.level] ?? 0) + 1;
    if (e.level === 'error') lastError = e;
    if (e.category === 'http') {
      httpCount += 1;
      if (typeof e.durationMs === 'number') {
        httpDurationSum += e.durationMs;
        if (e.durationMs >= SLOW_HTTP_MS) slowRequests += 1;
      }
      if (e.ok === false || (typeof e.status === 'number' && e.status >= 400)) {
        httpErrors += 1;
      }
    }
  }

  return {
    totalRecorded: nextSeq - 1,
    buffered: ring.length,
    byCategory,
    byLevel,
    httpErrors,
    slowRequests,
    avgHttpDurationMs: httpCount > 0 ? Math.round((httpDurationSum / httpCount) * 10) / 10 : 0,
    lastError,
  };
}

export function subscribeTelemetry(fn: (entry: TelemetryEntry) => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function clearTelemetryLogs(): void {
  ring.length = 0;
  spans.length = 0;
  activeSpansById.clear();
}

export function startSpan(input: {
  name: string;
  category?: TelemetryCategory;
  traceId?: string;
  parentSpanId?: string;
  threadId?: string;
  runId?: string;
  meta?: Record<string, unknown>;
}): TelemetrySpan {
  const now = Date.now();
  const span: TelemetrySpan = {
    spanId: `sp_${nextSpanSeq++}_${Math.random().toString(36).slice(2, 6)}`,
    traceId: input.traceId || createTraceId('trace'),
    parentSpanId: input.parentSpanId,
    name: input.name,
    category: input.category ?? 'thread',
    threadId: input.threadId,
    runId: input.runId,
    startEpochMs: now,
    status: 'running',
    meta: input.meta ? (sanitizeMeta(input.meta) as Record<string, unknown>) : undefined,
  };
  spans.push(span);
  if (spans.length > MAX_SPANS) {
    const evicted = spans.shift();
    if (evicted) activeSpansById.delete(evicted.spanId);
  }
  activeSpansById.set(span.spanId, span);
  return span;
}

export function endSpan(
  spanId: string,
  opts?: {
    status?: 'ok' | 'error';
    ttftMs?: number;
    meta?: Record<string, unknown>;
  },
): TelemetrySpan | null {
  const span = activeSpansById.get(spanId);
  if (!span) return null;
  const now = Date.now();
  span.endEpochMs = now;
  span.durationMs = Math.max(0, now - span.startEpochMs);
  span.status = opts?.status ?? 'ok';
  if (typeof opts?.ttftMs === 'number') {
    span.ttftMs = Math.max(0, Math.round(opts.ttftMs));
  }
  if (opts?.meta) {
    span.meta = {
      ...(span.meta ?? {}),
      ...(sanitizeMeta(opts.meta) as Record<string, unknown>),
    };
  }
  activeSpansById.delete(spanId);
  logTelemetry({
    category: span.category,
    level: span.status === 'error' ? 'error' : 'debug',
    action: `span.${span.name}`,
    traceId: span.traceId,
    durationMs: span.durationMs,
    ok: span.status !== 'error',
    meta: {
      spanId: span.spanId,
      parentSpanId: span.parentSpanId,
      ttftMs: span.ttftMs,
      ...(span.meta ?? {}),
    },
  });
  return span;
}

export function getTelemetrySpans(filter?: {
  traceId?: string;
  threadId?: string;
  limit?: number;
}): TelemetrySpan[] {
  let list = spans.slice();
  if (filter?.traceId) list = list.filter((s) => s.traceId === filter.traceId);
  if (filter?.threadId) list = list.filter((s) => s.threadId === filter.threadId);
  if (filter?.limit && filter.limit > 0) list = list.slice(-filter.limit);
  return list;
}

export function getTraceWaterfall(traceId?: string): TelemetryTraceWaterfall | null {
  const targetTraceId = traceId || spans[spans.length - 1]?.traceId;
  if (!targetTraceId) return null;
  const matched = spans.filter((s) => s.traceId === targetTraceId);
  if (matched.length === 0) return null;
  const minStart = Math.min(...matched.map((s) => s.startEpochMs));
  const maxEnd = Math.max(...matched.map((s) => s.endEpochMs ?? Date.now()));
  return {
    traceId: targetTraceId,
    totalDurationMs: Math.max(0, maxEnd - minStart),
    spanCount: matched.length,
    errorCount: matched.filter((s) => s.status === 'error').length,
    spans: matched,
  };
}

export function getTelemetryPerfSnapshot(): TelemetryPerfSnapshot {
  const completed = spans
    .filter((s) => typeof s.durationMs === 'number')
    .map((s) => s.durationMs!)
    .sort((a, b) => a - b);
  const pct = (p: number) =>
    completed.length === 0
      ? 0
      : completed[Math.min(completed.length - 1, Math.floor((completed.length - 1) * p))]!;
  const mem =
    typeof performance !== 'undefined' &&
    'memory' in performance &&
    (performance as Performance & { memory?: { usedJSHeapSize: number; jsHeapSizeLimit: number } }).memory
      ? (performance as Performance & { memory?: { usedJSHeapSize: number; jsHeapSizeLimit: number } }).memory
      : undefined;
  return {
    heapUsedMb: mem ? Math.round((mem.usedJSHeapSize / (1024 * 1024)) * 10) / 10 : null,
    heapLimitMb: mem ? Math.round((mem.jsHeapSizeLimit / (1024 * 1024)) * 10) / 10 : null,
    domNodes: typeof document !== 'undefined' ? document.getElementsByTagName('*').length : 0,
    uptimeMs: Math.max(0, Date.now() - bootEpochMs),
    p50SpanMs: pct(0.5),
    p95SpanMs: pct(0.95),
    activeSpans: activeSpansById.size,
  };
}

export function exportTelemetryJson(filter?: TelemetryFilter): string {
  return JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      summary: getTelemetrySummary(),
      performance: getTelemetryPerfSnapshot(),
      entries: getTelemetryLogs(filter),
      spans: getTelemetrySpans({ limit: 120 }),
    },
    null,
    2,
  );
}

export interface DccTelemetryGlobal {
  getLogs: typeof getTelemetryLogs;
  getSummary: typeof getTelemetrySummary;
  getSpans: typeof getTelemetrySpans;
  getTraceWaterfall: typeof getTraceWaterfall;
  getPerfSnapshot: typeof getTelemetryPerfSnapshot;
  startSpan: typeof startSpan;
  endSpan: typeof endSpan;
  exportJson: typeof exportTelemetryJson;
  clear: typeof clearTelemetryLogs;
  subscribe: typeof subscribeTelemetry;
  log: typeof logTelemetry;
}

declare global {
  interface Window {
    __DCC_TELEMETRY__?: DccTelemetryGlobal;
  }
}

let errorHooksInstalled = false;

export function installTelemetryBridge(): void {
  if (typeof window === 'undefined') return;
  window.__DCC_TELEMETRY__ = {
    getLogs: getTelemetryLogs,
    getSummary: getTelemetrySummary,
    getSpans: getTelemetrySpans,
    getTraceWaterfall,
    getPerfSnapshot: getTelemetryPerfSnapshot,
    startSpan,
    endSpan,
    exportJson: exportTelemetryJson,
    clear: clearTelemetryLogs,
    subscribe: subscribeTelemetry,
    log: logTelemetry,
  };

  if (!errorHooksInstalled && typeof window.addEventListener === 'function') {
    errorHooksInstalled = true;
    window.addEventListener('error', (ev) => {
      logTelemetry({
        category: 'error',
        level: 'error',
        action: 'window.error',
        ok: false,
        meta: {
          message: sanitizeMessage(ev.message),
          filename: sanitizeMessage(ev.filename),
          lineno: ev.lineno,
          colno: ev.colno,
        },
      });
    });
    window.addEventListener('unhandledrejection', (ev) => {
      const reason =
        ev.reason instanceof Error
          ? { name: ev.reason.name, message: sanitizeMessage(ev.reason.message) }
          : sanitizeMessage(String(ev.reason));
      logTelemetry({
        category: 'error',
        level: 'error',
        action: 'window.unhandledrejection',
        ok: false,
        meta: { reason },
      });
    });
  }
}
