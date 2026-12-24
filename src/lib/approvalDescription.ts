export interface ApprovalOptionSummary {
  id?: string;
  label?: string;
  kind?: string | null;
}

export interface ApprovalToolUpdate {
  event_type?: string;
  seq?: number;
  data?: {
    run_id?: string | null;
    tool_id?: string | null;
    tool_call_id?: string | null;
    call_id?: string | null;
    tool_name?: string | null;
    title?: string | null;
    status?: string | null;
    arguments?: unknown;
    input?: unknown;
  };
}

export type ApprovalDescriptionTranslate = (key: string, fallback: string) => string;

export interface ApprovalDescriptionInput {
  title?: string | null;
  detail?: string | null;
  callId?: string | null;
  events?: ApprovalToolUpdate[];
  runId?: string | null;
  t?: ApprovalDescriptionTranslate;
}

export interface ApprovalDescription {
  title: string;
  detail: string;
  identified: boolean;
  persistentGrantRecommended: boolean;
}

export interface ApprovalToolContext {
  remember(event: ApprovalToolUpdate): void;
  snapshot(): ApprovalToolUpdate[];
  forgetRun(runId: string): void;
  clear(): void;
}

const GENERIC_TITLES = new Set([
  'approve runtime action',
  'permission required',
  'unidentified runtime action',
  'operation and arguments unavailable',
  'agent 请求执行操作',
  '无法识别的操作与参数',
  '操作と引数を特定できません',
]);
const SENSITIVE_KEYS = /^(?:token|access[_-]?token|refresh[_-]?token|client[_-]?secret|password|secret|api[_-]?key|authorization|credential|cookie|session[_-]?key|private[_-]?key)$/i;
const LOCAL_PATH_PATTERN = /(?:[A-Za-z]:[\\/](?:[^\\\/\s]+[\\/\s])*(?:[^\\\/\s]+)?|\\\\[^\\\s]+\\[^\s]*|\/(?:Users|home|tmp|var|opt|etc)\/[^\s]*|~\/[^\s]*)/gu;
const TOOL_UPDATE_EVENTS = new Set(['prompt.tool.started', 'prompt.tool.updated', 'prompt.tool.completed']);
const MAX_TITLE_CHARS = 120;
const MAX_DETAIL_CHARS = 320;
const MAX_ARGUMENT_VALUE_CHARS = 64;
const MAX_ARGUMENTS = 4;
const MAX_TOOL_CONTEXT = 128;
const MAX_TOOL_CONTEXT_RUNS = 8;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function cleanText(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069<>]/gu, ' ').replace(/\s+/gu, ' ').trim();
}

export function isGenericApprovalTitle(value: string): boolean {
  return GENERIC_TITLES.has(value.trim().toLowerCase().replace(/\s+/gu, ' '));
}

function redactSecrets(value: string): string {
  return value
    .replace(/\b([A-Za-z_][A-Za-z0-9_.-]*)\s*[:=]\s*(?:"Bearer\s+[^\s"']+|Bearer\s+[^\n,;}]+|[^\s,;}]+)/giu,
      (match, key: string) => SENSITIVE_KEYS.test(key) ? `${key}=[REDACTED]` : match)
    .replace(/(?<![A-Za-z0-9_-])sk-[A-Za-z0-9]{8,}/gu, '[REDACTED]');
}

function redactValue(value: string): string {
  const withoutJson = value.replace(
    /"([A-Za-z_][A-Za-z0-9_.-]*)"\s*:\s*"([^"\\]*)"/gu,
    (match, key: string, secret: string) => (
      SENSITIVE_KEYS.test(key) || /sk-[A-Za-z0-9]+/u.test(secret) ? `"${key}":"[REDACTED]"` : match
    ),
  );
  const withoutBearer = withoutJson.replace(/\bBearer\s+[^\n,;}"']+/giu, 'Bearer [REDACTED]');
  const withoutPaths = withoutBearer.replace(LOCAL_PATH_PATTERN, '[REDACTED]');
  return redactSecrets(withoutPaths);
}

function clip(value: string, maxChars: number): string {
  const chars = Array.from(value);
  return chars.length <= maxChars ? value : `${chars.slice(0, maxChars - 1).join('')}...`;
}

function exactIdentifier(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function createApprovalToolContext(): ApprovalToolContext {
  const recent: ApprovalToolUpdate[] = [];
  return {
    remember(event: ApprovalToolUpdate) {
      if (!TOOL_UPDATE_EVENTS.has(event.event_type ?? '')) return;
      if (!isRecord(event.data)) return;
      const runId = exactIdentifier(event.data.run_id);
      if (!runId) return;
      const runCount = recent.filter((entry) => exactIdentifier(entry.data?.run_id) === runId).length;
      if (runCount >= Math.floor(MAX_TOOL_CONTEXT / MAX_TOOL_CONTEXT_RUNS)) {
        for (let i = 0; i < recent.length; i += 1) {
          if (exactIdentifier(recent[i].data?.run_id) === runId) {
            recent.splice(i, 1);
            break;
          }
        }
      }
      recent.push(event);
      if (recent.length > MAX_TOOL_CONTEXT) recent.splice(0, recent.length - MAX_TOOL_CONTEXT);
    },
    snapshot() {
      return [...recent];
    },
    forgetRun(runId: string) {
      const clean = exactIdentifier(runId);
      if (!clean) return;
      for (let i = recent.length - 1; i >= 0; i -= 1) {
        if (exactIdentifier(recent[i].data?.run_id) === clean) recent.splice(i, 1);
      }
    },
    clear() {
      recent.length = 0;
    },
  };
}

interface ToolCallMatch {
  data: Record<string, unknown>;
  score: number;
  seq: number;
}

function findMatchingToolCall(
  events: ApprovalToolUpdate[],
  callId: string,
  runId?: string | null,
): Record<string, unknown> | undefined {
  const normalizedRunId = exactIdentifier(runId);
  if (!callId || !normalizedRunId) return undefined;
  let best: ToolCallMatch | undefined;

  for (const event of events) {
    if (!TOOL_UPDATE_EVENTS.has(event.event_type ?? '')) continue;
    const data: unknown = event.data;
    if (!isRecord(data)) continue;
    if (exactIdentifier(data.run_id) !== normalizedRunId) continue;
    const eventCallId = exactIdentifier(data.tool_call_id ?? data.call_id);
    if (eventCallId !== callId) continue;
    const score = (cleanText(data.title) ? 2 : 0) + (cleanText(data.tool_name) ? 2 : 0)
      + (scopedToolArguments(data).length ? 2 : 0) + (extractTargetSlug(data) ? 1 : 0);
    const seq = typeof event.seq === 'number' ? event.seq : 0;
    if (!best || score > best.score || (score === best.score && seq >= best.seq)) {
      best = { data, score, seq };
    }
  }
  return best?.data;
}

function extractScopedToolSlug(value: string): string {
  const match = value.match(/\b([A-Za-z][A-Za-z0-9_-]*\.[A-Za-z0-9_.-]+\.[A-Za-z0-9_]+__[A-Za-z0-9_]+)\b/u);
  return match ? match[1] : '';
}

function extractTargetSlug(data: Record<string, unknown>): string {
  const nested = isRecord(data.arguments) ? data.arguments : isRecord(data.input) ? data.input : undefined;
  const candidates = [
    nested?.tool_slug,
    data.tool_slug,
    cleanText(data.title),
    cleanText(data.tool_name),
  ];
  for (const candidate of candidates) {
    const slug = extractScopedToolSlug(cleanText(candidate));
    if (slug) return slug;
  }
  return '';
}

function summarizeArguments(args: unknown, depth = 0): string[] {
  if (!isRecord(args) || depth > 1) return [];
  const summaries: string[] = [];
  for (const [rawKey, value] of Object.entries(args)) {
    if (summaries.length >= MAX_ARGUMENTS) break;
    const key = cleanText(rawKey);
    if (!key || SENSITIVE_KEYS.test(key)) continue;
    if (Array.isArray(value)) {
      summaries.push(`${key}=<${value.length} items>`);
      continue;
    }
    if (isRecord(value)) {
      const nested = depth < 1 ? summarizeArguments(value, depth + 1) : [];
      summaries.push(nested.length ? nested.join(', ') : `${key}=<object>`);
      continue;
    }
    if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') continue;
    const clean = clip(redactValue(String(value)), MAX_ARGUMENT_VALUE_CHARS);
    if (clean) summaries.push(`${key}=${clean}`);
  }
  return summaries;
}

function scopedToolArguments(data: Record<string, unknown>): string[] {
  const record = isRecord(data.arguments) ? data.arguments : isRecord(data.input) ? data.input : undefined;
  if (!record) return [];
  const innerArguments = isRecord(record.arguments) ? record.arguments : undefined;
  if (typeof record.tool_slug === 'string' && innerArguments) {
    return summarizeArguments(innerArguments);
  }
  return summarizeArguments(record);
}

const EXPLICIT_SINGLE_USE_KINDS = new Set([
  'allow_once', 'reject_once', 'accept', 'decline', 'cancel', 'deny',
]);
const EXPLICIT_PERSISTENT_GRANT_KINDS = new Set([
  'allow_always', 'allow_for_session', 'accept_for_session', 'acceptforsession',
  'session', 'permanent', 'persistent',
]);

export function isPersistentGrantOption(option: ApprovalOptionSummary): boolean {
  const kind = exactIdentifier(option.kind).toLowerCase();
  if (EXPLICIT_PERSISTENT_GRANT_KINDS.has(kind)) return true;
  if (EXPLICIT_SINGLE_USE_KINDS.has(kind)) return false;
  const id = exactIdentifier(option.id).toLowerCase();
  const label = exactIdentifier(option.label).toLowerCase();
  return /\b(?:always|forever|persistent|permanent|session)\b/u.test(`${id} ${label}`)
    || /(?:acceptforsession|allowforsession|for\s*session)/iu.test(`${id} ${label}`);
}

function renderDescription(
  title: string,
  detail: string,
  operation: string,
  target: string,
  argumentSummary: string,
  t: ApprovalDescriptionTranslate,
): { title: string; detail: string; identified: boolean } {
  const safeTitle = clip(redactValue(title), MAX_TITLE_CHARS);
  const safeDetail = clip(redactValue(detail), MAX_DETAIL_CHARS);
  if (operation || target || argumentSummary) {
    const parts = [operation, target, argumentSummary].filter(Boolean);
    const safeParts = clip(redactValue(parts.join(' · ')), MAX_DETAIL_CHARS);
    return {
      title: safeTitle || clip(safeParts, MAX_TITLE_CHARS),
      detail: safeDetail ? `${safeParts}\n${safeDetail}` : safeParts,
      identified: true,
    };
  }
  if (!safeTitle || isGenericApprovalTitle(safeTitle)) {
    return {
      title: t('approval.unidentifiedTitle', 'Unidentified runtime action'),
      detail: safeDetail || t('approval.unidentifiedDetail', 'The runtime did not identify the requested operation, target, or arguments.'),
      identified: false,
    };
  }
  return {
    title: safeTitle,
    detail: safeDetail,
    identified: false,
  };
}

export function resolveApprovalDescription(
  input: ApprovalDescriptionInput,
  options: ApprovalOptionSummary[] = [],
): ApprovalDescription {
  const rawTitle = cleanText(input.title);
  const rawDetail = cleanText(input.detail);
  const rawIdentified = Boolean(rawTitle && rawDetail && !isGenericApprovalTitle(rawTitle));
  const generic = !rawIdentified;
  const callId = exactIdentifier(input.callId);
  const toolCall = generic && callId
    ? findMatchingToolCall(input.events ?? [], callId, input.runId)
    : undefined;

  let operation = '';
  let target = '';
  let argumentSummary = '';
  let title = rawTitle;
  let detail = rawDetail;

  if (toolCall) {
    const toolName = cleanText(toolCall.tool_name);
    const toolTitle = cleanText(toolCall.title);
    target = extractTargetSlug(toolCall);
    operation = toolName && toolName !== toolTitle ? toolName : toolTitle || toolName;
    if (operation && target && operation.includes(target)) operation = '';
    const args = scopedToolArguments(toolCall);
    argumentSummary = args.length ? `args: ${args.join(', ')}` : '';
    if (!title || isGenericApprovalTitle(title)) title = operation || target;
    detail = [operation, target, argumentSummary].filter(Boolean).join(' · ');
  }

  const t: ApprovalDescriptionTranslate = input.t ?? ((_key, fallback) => fallback);
  const rendered = renderDescription(title, detail, operation, target, argumentSummary, t);
  const identified = rendered.identified || rawIdentified;
  return {
    ...rendered,
    identified,
    persistentGrantRecommended: identified && options.some(isPersistentGrantOption),
  };
}
