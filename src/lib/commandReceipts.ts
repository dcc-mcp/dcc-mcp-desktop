/**
 * Strongly typed parser, deduplicator, and classifier for CueMesh
 * `cuemesh.command_receipt.v1` command execution receipts and the read-only
 * `GET /api/v1/runs/{id}/commands` endpoint.
 */

export const RECEIPT_SCHEMA = 'cuemesh.command_receipt.v1' as const;
export const COMMAND_SUMMARY_MAX_CHARS = 1024;

export type CommandState =
  | 'queued'
  | 'running'
  | 'exited'
  | 'launch_failed'
  | 'timed_out'
  | 'cancelled'
  | 'unknown'
  | 'unsupported';

export type ExecutionNodeKind = 'local' | 'remote' | 'sandbox' | 'unknown';

export interface ExecutionNode {
  kind: ExecutionNodeKind;
  id?: string;
}

export type TerminationReason =
  | 'exit'
  | 'launch_error'
  | 'timeout'
  | 'cancelled'
  | 'signal'
  | 'transport_disconnect'
  | 'unknown'
  | 'unsupported';

export type ReceiptCapabilityStatus = 'supported' | 'partial' | 'unsupported';

export interface ReceiptCapability {
  status: ReceiptCapabilityStatus;
  runtime: string;
  source: string;
  supports_exit_code: boolean;
  supports_output_artifact: boolean;
  supports_elapsed_ms: boolean;
  reason?: string;
}

export interface ToolOutputRef {
  id: string;
  version: number;
  file: string;
  sha256: string;
  bytes: number;
  chars: number;
  session_id?: string | null;
  run_id: string;
  read_token: string;
}

export interface CommandReceipt {
  schema: string;
  command_id: string;
  /** A display label from native tool activity, never executable input. */
  title?: string;
  run_id: string;
  attempt: number;
  execution_node: ExecutionNode;
  runtime: string;
  state: CommandState;
  elapsed_ms?: number;
  exit_code?: number;
  signal?: string;
  termination_reason?: TerminationReason;
  explicit_failure?: boolean;
  has_stderr_warning?: boolean;
  output_summary?: string;
  output_bounded?: boolean;
  log_artifact_unavailable?: boolean;
  log_artifact?: ToolOutputRef;
  scope: 'command';
  /** Reported by execution-node dispatch receipts when fallback occurred. */
  local_fallback?: boolean;
}

export interface RunCommandsResponse {
  run_id: string;
  session_id: string;
  task_status: string;
  attempts: number;
  event_cursor: number;
  capability: ReceiptCapability;
  commands: CommandReceipt[];
}

export type RunCommandsResult =
  | { status: 'ok'; data: RunCommandsResponse }
  | { status: 'unsupported'; httpStatus: number; capability: ReceiptCapability; reason: string };

export interface CommandReceiptFilter {
  commandId?: string;
  attempt?: number;
}

export type CommandOutcome =
  | 'queued'
  | 'running'
  | 'success'
  | 'stderr_warning'
  | 'failed'
  | 'launch_failed'
  | 'timed_out'
  | 'cancelled'
  | 'unknown'
  | 'unsupported';

export interface CommandReceiptClassification {
  outcome: CommandOutcome;
  label: string;
  isFailure: boolean;
  isTerminal: boolean;
  canDiagnose: boolean;
  canRetry: boolean;
  localFallback: boolean;
  nodeLabel: string;
}

const VALID_STATES = new Set<CommandState>([
  'queued',
  'running',
  'exited',
  'launch_failed',
  'timed_out',
  'cancelled',
  'unknown',
  'unsupported',
]);

const TERMINAL_STATES = new Set<CommandState>([
  'exited',
  'launch_failed',
  'timed_out',
  'cancelled',
  'unsupported',
]);

const VALID_TERMINATION_REASONS = new Set<TerminationReason>([
  'exit',
  'launch_error',
  'timeout',
  'cancelled',
  'signal',
  'transport_disconnect',
  'unknown',
  'unsupported',
]);

const VALID_CAPABILITY_STATUSES = new Set<ReceiptCapabilityStatus>([
  'supported',
  'partial',
  'unsupported',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function asSafeInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : undefined;
}

function asNonNegativeInt(value: unknown): number | undefined {
  const n = asSafeInt(value);
  return n !== undefined && n >= 0 ? n : undefined;
}

interface OutputEdges { cutStart?: boolean; cutEnd?: boolean }

// Find the longest suffix of left that is a prefix of right in one pass.
// NUL cannot occur in the cleaned output. Only the grant-sized edges matter.
function overlap(left: string, right: string): number {
  const size = Math.min(left.length, right.length);
  if (!size) return 0;
  const edges = right.slice(0, size) + '\0' + left.slice(-size);
  const prefix = new Uint32Array(edges.length);
  for (let i = 1; i < edges.length; i++) {
    let n = prefix[i - 1];
    while (n && edges[i] !== edges[n]) n = prefix[n - 1];
    prefix[i] = n + Number(edges[i] === edges[n]);
  }
  return prefix[edges.length - 1];
}

function maskGrant(text: string, grant: string, { cutStart, cutEnd }: OutputEdges): string {
  if (cutStart && cutEnd && text && grant.includes(text)) return '[redacted]';
  const head = cutStart ? overlap(grant, text) : 0;
  const tail = cutEnd ? overlap(text, grant) : 0;
  if (!head && !tail) return text.replaceAll(grant, '[redacted]');
  // Keep offsets stable when a complete grant overlaps a possible fragment.
  const masked = text.replaceAll(grant, match => '\0'.repeat(match.length));
  return ((head ? '\0' : '') + masked.slice(head, text.length - tail) + (tail ? '\0' : ''))
    .replace(/\0+/g, '[redacted]');
}

/** Only carry parser state across requests. Never store the previous output or a credential. */
type ValueMask = 'line' | 'value' | 'private-key' | 'single' | 'double' | 'escaped-double';
export interface OutputMask {
  value?: ValueMask;
  control?: 'esc' | 'osc' | 'osc-escape';
  footer?: number;
}

function assignmentEnd(text: string, start: number, open?: ValueMask) {
  let quote = open === 'single' ? "'" : open === 'double' || open === 'escaped-double' ? '"' : '';
  let end = start + (open === 'escaped-double' ? 1 : 0);
  for (; end < text.length; end++) {
    const char = text[end];
    if (char === '\\' && quote !== "'") {
      if (end + 1 < text.length) end++;
      else if (quote) return { end: text.length, mask: 'escaped-double' as const };
    } else if (quote) {
      if (char === quote) quote = '';
    } else if (char === '"' || char === "'") quote = char;
    else if (/[\s,;&}]/.test(char)) break;
  }
  const mask: ValueMask | undefined = quote === "'" ? 'single' : quote ? 'double' : undefined;
  return { end, mask };
}

function maskAssignments(text: string, cutEnd: boolean) {
  // Match only the key and separator. A missing value cannot backtrack into the separator.
  const key = /(?:\b|--)[\w.-]{0,64}(?:token|secret|api[-_]?key|password|passwd|authorization|cookie|credential|private[-_]?key)["']?(?:\s*[:=]\s*|\s+)/gi;
  const parts: string[] = [];
  let copied = 0;
  let pending: ValueMask | undefined;
  while (key.exec(text)) {
    const start = key.lastIndex;
    const { end, mask } = assignmentEnd(text, start);
    if (end === text.length) pending = mask ?? (cutEnd || start === end ? 'value' : undefined);
    if (end === start) continue;
    parts.push(text.slice(copied, start), '[redacted]');
    copied = end;
    key.lastIndex = end;
  }
  return { text: parts.join('') + text.slice(copied), pending };
}

const keyEnd = /-----END [A-Z ]*PRIVATE KEY-----/;
const keyBegin = /-----BEGIN [A-Z ]*PRIVATE KEY-----/;

const endPrefix = '-----END ';
const endSuffix = 'PRIVATE KEY-----';

// Count the fixed delimiter characters already consumed. Discard any algorithm label.
function footerProgress(text: string) {
  const line = text.slice(text.lastIndexOf('\n') + 1);
  if (endPrefix.startsWith(line)) return line.length;
  if (!line.startsWith(endPrefix)) return 0;
  const matched = overlap(line, endSuffix);
  const label = line.slice(endPrefix.length, line.length - matched);
  return /^[A-Z ]*$/.test(label) ? endPrefix.length + matched : 0;
}

function resumeOutput(text: string, pending: ValueMask, cutEnd: boolean) {
  let end = 0;
  if (pending === 'private-key') {
    const close = keyEnd.exec(text);
    if (!close) return { text: '[redacted]', pending };
    end = close.index + close[0].length;
  } else if (pending !== 'line') {
    const start = pending === 'value' ? text.search(/\S/) : 0;
    if (start < 0) return { text: '[redacted]', pending };
    const value = assignmentEnd(text, start, pending);
    if (value.mask) return { text: '[redacted]', pending: value.mask };
    end = value.end;
  }
  // A suffix can remain part of a quoted shell word. Resume only at a complete row.
  const newline = text.indexOf('\n', end);
  if (newline < 0 && cutEnd) return { text: '[redacted]', pending: 'line' as const };
  return { text: '[redacted]' + (newline < 0 ? '' : text.slice(newline)), pending: undefined };
}

// OSC may span rows. Recreate only the fixed introducer, never the previous payload.
function stripTerminalControls(value: string, previous?: OutputMask['control']) {
  const prefix = previous === 'osc' ? '\x1b]' : previous === 'osc-escape' ? '\x1b]\x1b' : previous ? '\x1b' : '';
  let pending: OutputMask['control'] = value.endsWith('\x1b') ? 'esc' : undefined;
  const text = (prefix + value)
    .replace(/(?:\x1b\]|\x9d)[\s\S]*?(\x07|\x1b\\|\x9c|$)/g, (_, terminator) => {
      if (!terminator) pending = value.endsWith('\x1b') ? 'osc-escape' : 'osc';
      return '';
    })
    .replace(/(?:\x1b\[|\x9b)[0-?]*[ -/]*(?:[@-~]|$)/g, '')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, '');
  return { text, pending };
}

// Preserve ordinary context around an identifiable grant in a standalone range.
// A carried mask or an unverified workspace read always takes precedence.
function hasGrantBoundary(text: string, grant: string) {
  const first = text.split('\n', 1)[0];
  const head = overlap(grant, first);
  const at = first.indexOf(grant);
  const boundary = (index: number) => !first[index] || /\s/.test(first[index]);
  return (at >= 0 && boundary(at - 1) && boundary(at + grant.length)) || (head > 0 && boundary(head));
}

/** Redact one bounded range without changing the remote line or character cursor. */
export function redactCommandRange(value: string, grant?: string, edges: OutputEdges = {}, previous?: OutputMask) {
  const clean = stripTerminalControls(value, previous?.control);
  const prefix = edges.cutStart && previous?.value === 'private-key' && previous.footer
    ? (endPrefix + endSuffix).slice(0, previous.footer) : '';
  const result = (text: string, mask?: ValueMask) => {
    const pending: OutputMask = {};
    if (mask) pending.value = mask;
    if (clean.pending) pending.control = clean.pending;
    if (mask === 'private-key' && edges.cutEnd) {
      const matched = footerProgress(prefix + clean.text);
      if (matched) pending.footer = matched;
    }
    return { text, pending: mask || clean.pending ? pending : undefined };
  };
  let pending = previous?.value;
  if (edges.cutStart && !pending && (!grant || !hasGrantBoundary(clean.text, grant))) pending = 'line';
  let text = prefix + clean.text;
  const end = text.search(keyEnd);
  const begin = text.search(keyBegin);
  if ((end >= 0 && (begin < 0 || end < begin)) || (edges.cutStart && /^[^\n]*PRIVATE KEY-----/.test(text))) {
    pending = 'private-key';
  }
  if (pending) {
    const resumed = resumeOutput(text, pending, !!edges.cutEnd);
    if (resumed.pending) return result(resumed.text, resumed.pending);
    text = resumed.text;
  }

  let privateKey = !!edges.cutEnd && /-----BEGIN(?: [A-Z0-9 ]*-{0,4})?$/.test(text);
  text = text.replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:(-----END [A-Z ]*PRIVATE KEY-----)|$)/g,
    (_, closed) => {
      if (!closed) privateKey = true;
      return '[redacted]';
    });
  if (grant) text = maskGrant(text, grant, edges);
  // The closing @ can be beyond the preview. Do not scan beyond the bounded range.
  const preview = edges.cutEnd ? text
    .replace(/(https?:\/\/)[^/\s@]+$/i, '$1[redacted]')
    .replace(/\b(?:sk-|gh[pousr]_|github_pat_)[\w-]*$/g, '[redacted]') : text;
  const credentials = preview
    .replace(/(https?:\/\/)[^/\s@]+@/gi, '$1[redacted]@')
    .replace(/\b(?:Bearer|Basic)\s+[a-z0-9._~+/=-]+/gi, '[redacted]');
  const assignment = maskAssignments(credentials, !!edges.cutEnd);
  const partial = preview !== text || /\b(?:Bearer|Basic)[ \t]*$/i.test(text);
  const next = privateKey ? 'private-key' : assignment.pending ?? (partial ? 'line' : undefined);
  return result(
    assignment.text.replace(/\b(?:sk-[\w-]{8,}|gh[pousr]_[\w-]{8,}|github_pat_[\w-]{8,})\b/g, '[redacted]'),
    next,
  );
}

/** Only pass bounded text here. Keep line breaks and redact before clipping or displaying. */
export function redactCommandOutput(value: string, grant?: string, edges: OutputEdges = {}): string {
  return redactCommandRange(value, grant, edges).text;
}

/** Preserve the cut boundary even when the display layer clips the result again. */
export function redactCommandPreview(value: string): string {
  const preview = value.slice(0, COMMAND_SUMMARY_MAX_CHARS);
  return redactCommandOutput(preview, undefined, { cutEnd: preview.length < value.length })
    .slice(0, COMMAND_SUMMARY_MAX_CHARS);
}

export function commandSummary(value: unknown, artifact: unknown): { text: string; truncated: boolean } | undefined {
  if (typeof value !== 'string') return undefined;
  // The provider preview can repeat the read grant in its truncation notice.
  const token = isRecord(artifact) ? asNonEmptyString(artifact.read_token) : undefined;
  const preview = value.slice(0, COMMAND_SUMMARY_MAX_CHARS + 512);
  const text = redactCommandOutput(preview, token, { cutEnd: preview.length < value.length });
  return {
    text: text.slice(0, COMMAND_SUMMARY_MAX_CHARS),
    truncated: value.length > preview.length || text.length > COMMAND_SUMMARY_MAX_CHARS,
  };
}

export function parseExecutionNode(raw: unknown): ExecutionNode {
  if (typeof raw === 'string') {
    const target = /^(ssh|sandbox):([^\s\x00-\x1f\x7f]+)$/.exec(raw);
    if (target) return { kind: target[1] === 'ssh' ? 'remote' : 'sandbox', id: target[2] };
    const normalized = raw.trim().toLowerCase();
    if (normalized === 'local') return { kind: 'local' };
    if (normalized === 'remote' || normalized === 'ssh') return { kind: 'remote' };
    if (normalized === 'sandbox' || normalized === 'container') return { kind: 'sandbox' };
    return { kind: 'unknown' };
  }
  if (!isRecord(raw)) return { kind: 'unknown' };
  const rawKind = typeof raw.kind === 'string' ? raw.kind.trim().toLowerCase() : '';
  const id = asNonEmptyString(raw.id);
  let kind: ExecutionNodeKind = 'unknown';
  if (rawKind === 'local') kind = 'local';
  else if (rawKind === 'remote' || rawKind === 'ssh') kind = 'remote';
  else if (rawKind === 'sandbox' || rawKind === 'container') kind = 'sandbox';
  return id ? { kind, id } : { kind };
}

export function unsupportedReceiptCapability(
  reason: string,
  runtime = 'unknown',
): ReceiptCapability {
  return {
    status: 'unsupported',
    runtime,
    source: 'unavailable',
    supports_exit_code: false,
    supports_output_artifact: false,
    supports_elapsed_ms: false,
    reason,
  };
}

export function parseReceiptCapability(raw: unknown): ReceiptCapability | null {
  if (!isRecord(raw)) return null;
  const status = raw.status;
  if (typeof status !== 'string' || !VALID_CAPABILITY_STATUSES.has(status as ReceiptCapabilityStatus)) {
    return null;
  }
  const runtime = asNonEmptyString(raw.runtime) ?? 'unknown';
  const source = asNonEmptyString(raw.source) ?? 'unknown';
  const reason = typeof raw.reason === 'string' ? redactCommandPreview(raw.reason).trim() : '';
  return {
    status: status as ReceiptCapabilityStatus,
    runtime,
    source,
    supports_exit_code: raw.supports_exit_code === true,
    supports_output_artifact: raw.supports_output_artifact === true,
    supports_elapsed_ms: raw.supports_elapsed_ms === true,
    ...(reason ? { reason } : {}),
  };
}

export function parseToolOutputRef(raw: unknown): ToolOutputRef | undefined {
  if (!isRecord(raw)) return undefined;
  const id = asNonEmptyString(raw.id);
  const file = asNonEmptyString(raw.file);
  const sha256 = asNonEmptyString(raw.sha256);
  const run_id = asNonEmptyString(raw.run_id);
  const read_token = asNonEmptyString(raw.read_token);
  const version = asSafeInt(raw.version);
  const bytes = asNonNegativeInt(raw.bytes);
  const chars = asNonNegativeInt(raw.chars);
  if (!id || !file || !sha256 || !run_id || !read_token || version === undefined || bytes === undefined || chars === undefined ||
      id !== raw.id || file !== raw.file || run_id !== raw.run_id || read_token !== raw.read_token ||
      read_token.length > 512 || (raw.session_id != null && raw.session_id !== asNonEmptyString(raw.session_id))) {
    return undefined;
  }
  const session_id = raw.session_id === null ? null : asNonEmptyString(raw.session_id);
  return {
    id,
    version,
    file,
    sha256,
    bytes,
    chars,
    ...(session_id !== undefined ? { session_id } : {}),
    run_id,
    read_token,
  };
}

export function parseCommandReceipt(raw: unknown): CommandReceipt | null {
  if (!isRecord(raw)) return null;
  if (raw.scope !== undefined && raw.scope !== 'command') return null;
  if (raw.local_fallback !== undefined && typeof raw.local_fallback !== 'boolean') return null;
  const schema = asNonEmptyString(raw.schema);
  if (!schema || schema !== RECEIPT_SCHEMA) return null;
  const command_id = asNonEmptyString(raw.command_id);
  const run_id = asNonEmptyString(raw.run_id);
  const attempt = asNonNegativeInt(raw.attempt);
  const rawState = raw.state;
  if (!command_id || !run_id || command_id !== raw.command_id || run_id !== raw.run_id || attempt === undefined) return null;
  if (isRecord(raw.execution_node) && raw.execution_node.id != null &&
      asNonEmptyString(raw.execution_node.id) !== raw.execution_node.id) return null;
  if (typeof rawState !== 'string' || !VALID_STATES.has(rawState as CommandState)) return null;

  const runtime = asNonEmptyString(raw.runtime) ?? 'unknown';
  const elapsed_ms = asNonNegativeInt(raw.elapsed_ms);
  let exit_code: number | undefined;
  if (raw.exit_code !== undefined && raw.exit_code !== null) {
    exit_code = asSafeInt(raw.exit_code);
    if (exit_code === undefined) return null;
  }
  const signal = asNonEmptyString(raw.signal);
  const termination_reason =
    typeof raw.termination_reason === 'string' &&
    VALID_TERMINATION_REASONS.has(raw.termination_reason as TerminationReason)
      ? (raw.termination_reason as TerminationReason)
      : undefined;
  const summary = commandSummary(raw.output_summary, raw.log_artifact);
  const log_artifact = parseToolOutputRef(raw.log_artifact);

  const receipt: CommandReceipt = {
    schema,
    command_id,
    run_id,
    attempt,
    execution_node: parseExecutionNode(raw.execution_node),
    runtime,
    state: rawState as CommandState,
    scope: 'command',
  };

  if (elapsed_ms !== undefined) receipt.elapsed_ms = elapsed_ms;
  if (exit_code !== undefined) receipt.exit_code = exit_code;
  if (signal !== undefined) receipt.signal = signal;
  if (termination_reason !== undefined) receipt.termination_reason = termination_reason;
  if (raw.explicit_failure === true) receipt.explicit_failure = true;
  if (raw.has_stderr_warning === true) receipt.has_stderr_warning = true;
  if (summary !== undefined) receipt.output_summary = summary.text;
  if (raw.output_bounded === true || summary?.truncated === true) receipt.output_bounded = true;
  if (raw.log_artifact_unavailable === true) receipt.log_artifact_unavailable = true;
  if (log_artifact?.run_id === run_id && !receipt.log_artifact_unavailable) receipt.log_artifact = log_artifact;
  else if (raw.log_artifact != null) receipt.log_artifact_unavailable = true;
  if (typeof raw.local_fallback === 'boolean') receipt.local_fallback = raw.local_fallback;

  return receipt;
}

export function parseRunCommandsResponse(raw: unknown, expectedRunId?: string): RunCommandsResponse | null {
  if (!isRecord(raw) || (raw.local_fallback != null && raw.local_fallback !== false)) return null;
  const run_id = asNonEmptyString(raw.run_id);
  const session_id = asNonEmptyString(raw.session_id);
  const task_status = asNonEmptyString(raw.task_status);
  const attempts = asNonNegativeInt(raw.attempts);
  const event_cursor = asSafeInt(raw.event_cursor);
  const capability = parseReceiptCapability(raw.capability);
  if (!run_id || !session_id || !task_status || attempts === undefined || event_cursor === undefined || !capability) {
    return null;
  }
  if (run_id !== raw.run_id || session_id !== raw.session_id ||
      (expectedRunId !== undefined && run_id !== expectedRunId) || !Array.isArray(raw.commands)) {
    return null;
  }
  const parsed: CommandReceipt[] = [];
  for (const item of raw.commands) {
    if (isRecord(item) && item.session_id != null && item.session_id !== session_id) return null;
    const receipt = parseCommandReceipt(item);
    if (!receipt || receipt.run_id !== run_id || receipt.attempt > attempts || receipt.local_fallback) return null;
    if (receipt.log_artifact && (receipt.log_artifact.session_id !== session_id || !capability.supports_output_artifact)) {
      delete receipt.log_artifact;
      receipt.log_artifact_unavailable = true;
    }
    parsed.push(receipt);
  }
  return {
    run_id,
    session_id,
    task_status,
    attempts,
    event_cursor,
    capability,
    commands: foldCommandReceipts(parsed),
  };
}

/**
 * Deduplicate command receipts within a run and execution node while preserving
 * first-seen ordering. Prevents reconnect replay from regressing an already
 * terminal receipt back to `queued`/`running` or `unknown`.
 */
export function foldCommandReceipts(
  receipts: readonly CommandReceipt[],
  filter?: CommandReceiptFilter,
): CommandReceipt[] {
  const positions = new Map<string, number>();
  const ordered: CommandReceipt[] = [];

  for (const receipt of receipts) {
    if (filter?.commandId !== undefined && receipt.command_id !== filter.commandId) {
      continue;
    }
    if (filter?.attempt !== undefined && receipt.attempt !== filter.attempt) {
      continue;
    }
    const key = receiptKey(receipt);
    const existingIdx = positions.get(key);
    if (existingIdx === undefined) {
      positions.set(key, ordered.length);
      ordered.push(receipt);
      continue;
    }
    const existing = ordered[existingIdx];
    const existingTerminal = TERMINAL_STATES.has(existing.state);
    const incomingTerminal = TERMINAL_STATES.has(receipt.state);
    if ((existingTerminal && !incomingTerminal) || (existing.state === 'running' && receipt.state === 'queued')) {
      continue;
    }
    ordered[existingIdx] = receipt;
  }

  return ordered;
}

export function receiptKey(receipt: CommandReceipt): string {
  const { run_id, execution_node, command_id, attempt } = receipt;
  return JSON.stringify([run_id, execution_node.kind, execution_node.id, command_id, attempt]);
}

export function extractReceiptsFromEvents(
  events: ReadonlyArray<{ data?: { command_receipt?: unknown } | null }>,
  filter?: CommandReceiptFilter,
): CommandReceipt[] {
  const parsed: CommandReceipt[] = [];
  for (const event of events) {
    const raw = event.data?.command_receipt;
    if (raw === undefined) continue;
    const receipt = parseCommandReceipt(raw);
    if (receipt) parsed.push(receipt);
  }
  return foldCommandReceipts(parsed, filter);
}

export function formatExecutionNodeLabel(node: ExecutionNode): string {
  return node.id ? `${node.kind}:${node.id}` : node.kind;
}

export function classifyCommandReceipt(receipt: CommandReceipt): CommandReceiptClassification {
  const nodeLabel = formatExecutionNodeLabel(receipt.execution_node);
  const localFallback = receipt.local_fallback === true;
  if (receipt.termination_reason === 'transport_disconnect') {
    return {
      outcome: 'unknown', label: 'Unknown (disconnected)', isFailure: false, isTerminal: false,
      canDiagnose: true, canRetry: false, localFallback, nodeLabel,
    };
  }

  switch (receipt.state) {
    case 'queued':
      return {
        outcome: 'queued',
        label: 'Queued',
        isFailure: false,
        isTerminal: false,
        canDiagnose: false,
        canRetry: false,
        localFallback,
        nodeLabel,
      };
    case 'running':
      return {
        outcome: 'running',
        label: 'Running',
        isFailure: false,
        isTerminal: false,
        canDiagnose: false,
        canRetry: false,
        localFallback,
        nodeLabel,
      };
    case 'launch_failed':
      return {
        outcome: 'launch_failed',
        label: 'Launch failed',
        isFailure: true,
        isTerminal: true,
        canDiagnose: true,
        canRetry: true,
        localFallback,
        nodeLabel,
      };
    case 'timed_out':
      return {
        outcome: 'timed_out',
        label: 'Timed out',
        isFailure: true,
        isTerminal: true,
        canDiagnose: true,
        canRetry: true,
        localFallback,
        nodeLabel,
      };
    case 'cancelled':
      return {
        outcome: 'cancelled',
        label: 'Cancelled',
        isFailure: false,
        isTerminal: true,
        canDiagnose: false,
        canRetry: true,
        localFallback,
        nodeLabel,
      };
    case 'unknown':
      // Transport disconnect is never proof of command failure or safe auto-retry.
      return {
        outcome: 'unknown',
        label: 'Outcome unknown',
        isFailure: false,
        isTerminal: false,
        canDiagnose: true,
        canRetry: false,
        localFallback,
        nodeLabel,
      };
    case 'unsupported':
      return {
        outcome: 'unsupported',
        label: 'Unsupported',
        isFailure: false,
        isTerminal: true,
        canDiagnose: false,
        canRetry: false,
        localFallback,
        nodeLabel,
      };
    case 'exited': {
      const nonzeroExit = receipt.exit_code !== undefined && receipt.exit_code !== 0;
      const signalTerminated = receipt.termination_reason === 'signal';
      if (nonzeroExit || receipt.explicit_failure === true || signalTerminated) {
        return {
          outcome: 'failed',
          label: receipt.exit_code !== undefined ? `Exit ${receipt.exit_code}` : 'Failed',
          isFailure: true,
          isTerminal: true,
          canDiagnose: true,
          canRetry: true,
          localFallback,
          nodeLabel,
        };
      }
      if (receipt.exit_code === 0) {
        if (receipt.has_stderr_warning === true) {
          return {
            outcome: 'stderr_warning',
            label: 'Exit 0 (stderr warning)',
            isFailure: false,
            isTerminal: true,
            canDiagnose: true,
            canRetry: false,
            localFallback,
            nodeLabel,
          };
        }
        return {
          outcome: 'success',
          label: 'Exit 0',
          isFailure: false,
          isTerminal: true,
          canDiagnose: false,
          canRetry: false,
          localFallback,
          nodeLabel,
        };
      }
      if (receipt.termination_reason === 'unknown') {
        return {
          outcome: 'unknown',
          label: 'Exited (unknown outcome)',
          isFailure: false,
          isTerminal: true,
          canDiagnose: true,
          canRetry: false,
          localFallback,
          nodeLabel,
        };
      }
      if (receipt.has_stderr_warning === true) {
        return {
          outcome: 'stderr_warning',
          label: 'Exited (stderr warning)',
          isFailure: false,
          isTerminal: true,
          canDiagnose: true,
          canRetry: false,
          localFallback,
          nodeLabel,
        };
      }
      if (receipt.termination_reason === 'exit') {
        return {
          outcome: 'success',
          label: 'Exited',
          isFailure: false,
          isTerminal: true,
          canDiagnose: false,
          canRetry: false,
          localFallback,
          nodeLabel,
        };
      }
      return {
        outcome: 'unknown',
        label: receipt.schema === 'prompt.tool' ? 'Tool completed (exit unknown)' : 'Exited (unknown outcome)',
        isFailure: false,
        isTerminal: true,
        canDiagnose: true,
        canRetry: false,
        localFallback,
        nodeLabel,
      };
    }
  }
}

export function formatCommandDuration(elapsedMs?: number): string {
  if (elapsedMs === undefined || !Number.isFinite(elapsedMs) || elapsedMs < 0) {
    return '—';
  }
  if (elapsedMs < 1000) {
    return `${Math.round(elapsedMs)} ms`;
  }
  const seconds = elapsedMs / 1000;
  if (seconds < 10) {
    return `${seconds.toFixed(1)} s`;
  }
  const totalSeconds = Math.round(seconds);
  if (totalSeconds < 60) {
    return `${totalSeconds} s`;
  }
  const minutes = Math.floor(totalSeconds / 60);
  const remSeconds = totalSeconds % 60;
  return `${minutes}m ${remSeconds}s`;
}

export function buildCommandDiagnosticPrompt(receipt: CommandReceipt): string {
  const classification = classifyCommandReceipt(receipt);
  const lines = [
    `Diagnose command receipt \`${receipt.command_id}\` (run \`${receipt.run_id}\`, attempt ${receipt.attempt}):`,
    `- Node: \`${classification.nodeLabel}\` · Runtime: \`${receipt.runtime}\``,
    `- Outcome: ${classification.label} (state: \`${receipt.state}\`)`,
  ];
  if (receipt.exit_code !== undefined) lines.push(`- Exit code: \`${receipt.exit_code}\``);
  if (receipt.signal) lines.push(`- Signal: \`${receipt.signal}\``);
  if (receipt.termination_reason) lines.push(`- Termination reason: \`${receipt.termination_reason}\``);
  if (receipt.elapsed_ms !== undefined) lines.push(`- Elapsed: ${formatCommandDuration(receipt.elapsed_ms)}`);
  if (receipt.local_fallback) lines.push('- Notice: `local_fallback=true` was reported by the server');
  if (receipt.output_summary) {
    const summary = commandSummary(receipt.output_summary, receipt.log_artifact);
    lines.push('', 'Bounded output summary:', '```', summary?.text ?? '', '```');
  }
  return lines.join('\n');
}
