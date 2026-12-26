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

function clampSummary(value: unknown): { text: string; truncated: boolean } | undefined {
  if (typeof value !== 'string') return undefined;
  if (value.length <= COMMAND_SUMMARY_MAX_CHARS) {
    return { text: value, truncated: false };
  }
  return { text: value.slice(0, COMMAND_SUMMARY_MAX_CHARS), truncated: true };
}

export function parseExecutionNode(raw: unknown): ExecutionNode {
  if (typeof raw === 'string') {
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
  const reason = asNonEmptyString(raw.reason);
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
  if (!id || !file || !sha256 || !run_id || !read_token || version === undefined || bytes === undefined || chars === undefined) {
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
  const schema = asNonEmptyString(raw.schema);
  if (!schema || schema !== RECEIPT_SCHEMA) return null;
  const command_id = asNonEmptyString(raw.command_id);
  const run_id = asNonEmptyString(raw.run_id);
  const attempt = asNonNegativeInt(raw.attempt);
  const rawState = raw.state;
  if (!command_id || !run_id || attempt === undefined) return null;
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
  const summary = clampSummary(raw.output_summary);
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
  if (log_artifact !== undefined) receipt.log_artifact = log_artifact;
  if (typeof raw.local_fallback === 'boolean') receipt.local_fallback = raw.local_fallback;

  return receipt;
}

export function parseRunCommandsResponse(raw: unknown): RunCommandsResponse | null {
  if (!isRecord(raw)) return null;
  const run_id = asNonEmptyString(raw.run_id);
  const session_id = asNonEmptyString(raw.session_id);
  const task_status = asNonEmptyString(raw.task_status);
  const attempts = asNonNegativeInt(raw.attempts);
  const event_cursor = asSafeInt(raw.event_cursor);
  const capability = parseReceiptCapability(raw.capability);
  if (!run_id || !session_id || !task_status || attempts === undefined || event_cursor === undefined || !capability) {
    return null;
  }
  if (!Array.isArray(raw.commands)) {
    return null;
  }
  const parsed: CommandReceipt[] = [];
  for (const item of raw.commands) {
    const receipt = parseCommandReceipt(item);
    if (!receipt) return null;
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
 * Deduplicate command receipts by `(command_id, attempt)` while preserving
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
    const key = `${receipt.attempt}\0${receipt.command_id}`;
    const existingIdx = positions.get(key);
    if (existingIdx === undefined) {
      positions.set(key, ordered.length);
      ordered.push(receipt);
      continue;
    }
    const existing = ordered[existingIdx];
    const existingTerminal = TERMINAL_STATES.has(existing.state);
    const incomingTerminal = TERMINAL_STATES.has(receipt.state);
    if (existingTerminal && !incomingTerminal) {
      continue;
    }
    ordered[existingIdx] = receipt;
  }

  return ordered;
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
        label: 'Unknown (disconnected)',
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
        label: 'Exited (unknown outcome)',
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
    lines.push('', 'Bounded output summary:', '```', receipt.output_summary, '```');
  }
  return lines.join('\n');
}
