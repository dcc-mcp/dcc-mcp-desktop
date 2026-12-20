/**
 * Small, transport-neutral receipt contract shared by voice, text, and sidebar
 * surfaces. This module deliberately does not admit, cancel, or retry runs.
 */

export type CanonicalTaskSource = 'voice' | 'text' | 'sidebar' | 'unknown';
export type CanonicalTaskStatus =
  | 'queued'
  | 'running'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'unknown';

export interface CanonicalTaskInstance {
  app?: string;
  id?: string;
  gatewayId?: string;
}

export interface CanonicalTaskReceipt {
  sessionId: string;
  runId: string;
  taskId?: string;
  instance?: CanonicalTaskInstance;
  source: CanonicalTaskSource;
  status: CanonicalTaskStatus;
  phase?: string;
  updatedAt?: string;
  errorClass?: 'admission' | 'routing' | 'execution' | 'transport' | 'unknown';
}

export interface CanonicalTaskEventInput {
  event?: string | null;
  session_id?: string | null;
  sessionId?: string | null;
  run_id?: string | null;
  runId?: string | null;
  task_id?: string | null;
  taskId?: string | null;
  source?: CanonicalTaskSource | string | null;
  status?: string | null;
  phase?: string | null;
  instance?: { app?: string; id?: string; gateway_id?: string; gatewayId?: string } | null;
  updated_at?: string | null;
  updatedAt?: string | null;
  error_class?: CanonicalTaskReceipt['errorClass'] | string | null;
  errorClass?: CanonicalTaskReceipt['errorClass'] | string | null;
}

const VALID_SOURCES = new Set<CanonicalTaskSource>(['voice', 'text', 'sidebar', 'unknown']);
const VALID_ERROR_CLASSES = new Set<NonNullable<CanonicalTaskReceipt['errorClass']>>([
  'admission',
  'routing',
  'execution',
  'transport',
  'unknown',
]);

const STATUS_MAP: Record<string, CanonicalTaskStatus> = {
  queued: 'queued',
  queue: 'queued',
  admitted: 'queued',
  pending: 'queued',
  waiting: 'queued',
  wait: 'queued',
  retry_wait: 'queued',
  running: 'running',
  in_progress: 'running',
  progress: 'running',
  started: 'running',
  start: 'running',
  completed: 'completed',
  complete: 'completed',
  succeeded: 'completed',
  success: 'completed',
  failed: 'failed',
  fail: 'failed',
  failure: 'failed',
  error: 'failed',
  errored: 'failed',
  cancel_failed: 'failed',
  cancelled: 'cancelled',
  canceled: 'cancelled',
  cancel_requested: 'cancelled',
  unknown: 'unknown',
};

const NEGATION_TOKENS = new Set(['not', 'no', 'non', 'never', 'incomplete', 'unsuccessful']);
const FAILURE_TOKENS = new Set(['fail', 'failed', 'failure', 'error', 'errored']);
const CANCEL_TOKENS = new Set(['cancelled', 'canceled', 'cancel', 'cancel_requested']);
const COMPLETED_TOKENS = new Set(['completed', 'complete', 'succeeded', 'success']);
const RUNNING_TOKENS = new Set(['running', 'progress', 'started', 'start', 'delta', 'milestone']);
const QUEUED_TOKENS = new Set(['queued', 'queue', 'admitted', 'admit', 'pending', 'waiting', 'wait']);

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function parseStatusValue(raw: string): CanonicalTaskStatus | undefined {
  const normalized = raw.toLowerCase().replace(/[\s:-]+/g, '_');
  if (Object.prototype.hasOwnProperty.call(STATUS_MAP, normalized)) {
    return STATUS_MAP[normalized];
  }
  const tokens = normalized.split(/[._]+/).filter(Boolean);
  if (tokens.some((t) => FAILURE_TOKENS.has(t))) return 'failed';
  if (tokens.some((t) => NEGATION_TOKENS.has(t))) return 'unknown';
  if (tokens.some((t) => t === 'cancelled' || t === 'canceled')) return 'cancelled';
  if (tokens.includes('unknown')) return 'unknown';
  return undefined;
}

function parseEventStatus(raw: string): CanonicalTaskStatus {
  const tokens = raw.toLowerCase().split(/[\s._:/-]+/).filter(Boolean);
  if (tokens.some((t) => FAILURE_TOKENS.has(t))) return 'failed';
  if (tokens.some((t) => NEGATION_TOKENS.has(t))) return 'unknown';
  if (tokens.some((t) => CANCEL_TOKENS.has(t))) return 'cancelled';
  if (tokens.some((t) => COMPLETED_TOKENS.has(t))) return 'completed';
  if (tokens.some((t) => RUNNING_TOKENS.has(t))) return 'running';
  if (tokens.some((t) => QUEUED_TOKENS.has(t))) return 'queued';
  return 'unknown';
}

function normalizeInstance(raw: CanonicalTaskEventInput['instance']): CanonicalTaskInstance | undefined {
  if (!raw) return undefined;
  const app = text(raw.app);
  const id = text(raw.id);
  const gatewayId = text(raw.gateway_id) ?? text(raw.gatewayId);
  if (!app && !id && !gatewayId) return undefined;
  return {
    ...(app ? { app } : {}),
    ...(id ? { id } : {}),
    ...(gatewayId ? { gatewayId } : {}),
  };
}

export function canonicalStatus(event: CanonicalTaskEventInput): CanonicalTaskStatus {
  const rawStatus = text(event.status);
  if (rawStatus) {
    const parsed = parseStatusValue(rawStatus);
    if (parsed !== undefined) return parsed;
  }
  const rawEvent = text(event.event);
  return rawEvent ? parseEventStatus(rawEvent) : 'unknown';
}

export function canonicalTaskReceipt(input: CanonicalTaskEventInput): CanonicalTaskReceipt | null {
  const sessionId = text(input.session_id) ?? text(input.sessionId);
  const runId = text(input.run_id) ?? text(input.runId);
  if (!sessionId || !runId) return null;
  const taskId = text(input.task_id) ?? text(input.taskId);
  const phase = text(input.phase);
  const updatedAt = text(input.updated_at) ?? text(input.updatedAt);
  const rawSource = text(input.source);
  const source: CanonicalTaskSource =
    rawSource && VALID_SOURCES.has(rawSource as CanonicalTaskSource)
      ? (rawSource as CanonicalTaskSource)
      : 'unknown';
  const rawErrorClass = text(input.error_class) ?? text(input.errorClass);
  const errorClass = rawErrorClass
    ? (VALID_ERROR_CLASSES.has(rawErrorClass as NonNullable<CanonicalTaskReceipt['errorClass']>)
        ? (rawErrorClass as NonNullable<CanonicalTaskReceipt['errorClass']>)
        : 'unknown')
    : undefined;
  const instance = normalizeInstance(input.instance);
  return {
    sessionId,
    runId,
    ...(taskId ? { taskId } : {}),
    ...(instance ? { instance } : {}),
    source,
    status: canonicalStatus(input),
    ...(phase ? { phase } : {}),
    ...(updatedAt ? { updatedAt } : {}),
    ...(errorClass ? { errorClass } : {}),
  };
}

/** Hang-up ends the voice transport; it must not discard an admitted task receipt. */
export function retainReceiptAfterHangUp(receipt: CanonicalTaskReceipt): CanonicalTaskReceipt {
  return {
    ...receipt,
    ...(receipt.instance ? { instance: { ...receipt.instance } } : {}),
  };
}

/** Canonical read-back path; callers decide when/how to fetch it. */
export function canonicalRunLookupPath(runId: string): string {
  const id = text(runId);
  if (!id || id === '.' || id === '..') throw new Error('A valid runId is required');
  return `/api/v1/runs/${encodeURIComponent(id)}`;
}
