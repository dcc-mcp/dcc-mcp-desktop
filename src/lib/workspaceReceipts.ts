import {
  classifyCommandReceipt, foldCommandReceipts, parseCommandReceipt, parseRunCommandsResponse,
  receiptKey, redactCommandPreview, redactCommandRange,
  type CommandReceipt, type OutputMask, type ReceiptCapability, type ToolOutputRef,
} from './commandReceipts';
import { finishedTask, identifier, matchesExecution, NODE_PROTOCOL, record, type WorkspaceTask } from './remoteWorkspace';
import { sanitizeMessage } from './telemetryLogger';

export interface NodeProgress {
  state: 'preparing' | 'ready' | 'unavailable' | 'unconfirmed' | 'completed' | 'stopped';
  cleanup?: 'removed' | 'deferred';
  verified: boolean;
}

interface LocalPolicy {
  sandbox: 'read-only' | 'workspace-write';
  policy_revision: number;
}

type WorkspaceCommand = CommandReceipt & { localPolicy?: LocalPolicy };

export interface WorkspaceEvidence {
  progress?: NodeProgress;
  commands: WorkspaceCommand[];
  capability: ReceiptCapability;
  files: Array<{ id: string; attempt: number; title: string; status: string }>;
}

export interface ReviewRequest {
  kind: 'commandReview';
  scope: string;
  task: WorkspaceTask;
  prompt?: string;
  origin?: {
    action: 'diagnose' | 'retry';
    run_id: string;
    session_id: string;
    attempt: number;
    command_id: string;
    node_id: string;
    instance_id: string;
    dcc_instance_id?: string;
    sandbox?: LocalPolicy['sandbox'];
    policy_revision?: number;
    outcome: string;
    exit_code?: number;
  };
}

// Codex reports its runtime policy as a sandbox node even on the local controller.
// Keep that label. Only a committed policy for this exact local attempt can explain it.
function recordLocalPolicy(
  policies: Map<number, LocalPolicy>, task: WorkspaceTask, data: Record<string, unknown>,
  capability?: ReceiptCapability,
) {
  if (task.execution || !task.node.isLocal || !task.directory || data.cwd !== task.directory ||
      capability?.status !== 'supported' || capability.runtime !== 'codex-app-server' ||
      capability.source !== 'native-command-events' || data.provider !== capability.runtime ||
      data.sync_state !== 'effective' || typeof data.attempt !== 'number' || !task.localAttempts?.includes(data.attempt) ||
      (data.sandbox !== 'read-only' && data.sandbox !== 'workspace-write') ||
      typeof data.policy_revision !== 'number' || !Number.isSafeInteger(data.policy_revision) || data.policy_revision < 1) return;
  const previous = policies.get(data.attempt);
  if (previous && (previous.sandbox !== data.sandbox || previous.policy_revision !== data.policy_revision)) {
    throw new Error('Conflicting command policy');
  }
  policies.set(data.attempt, { sandbox: data.sandbox, policy_revision: data.policy_revision });
}

function matchesCommandOwner(task: WorkspaceTask, receipt: WorkspaceCommand): boolean {
  if (!receipt.localPolicy) return matchesExecution(task.node, receipt.execution_node);
  return task.node.isLocal && matchesExecution(task.node, 'local') && !task.execution &&
    task.localAttempts?.includes(receipt.attempt) === true && receipt.runtime === 'codex-app-server' &&
    receipt.execution_node.kind === 'sandbox' && receipt.execution_node.id === receipt.localPolicy.sandbox;
}

function checkedReceipt(
  receipt: WorkspaceCommand | null, task: WorkspaceTask, allowOutput: boolean, policies: Map<number, LocalPolicy>,
) {
  if (receipt?.execution_node.kind === 'sandbox' && task.node.isLocal) {
    receipt.localPolicy = policies.get(receipt.attempt);
  }
  if (!receipt || !identifier(receipt.command_id) || receipt.run_id !== task.id ||
      receipt.attempt < 1 || receipt.attempt > task.attempts ||
      !matchesCommandOwner(task, receipt) || receipt.local_fallback ||
      (task.execution ? receipt.runtime !== NODE_PROTOCOL || receipt.attempt !== task.attempts :
        !task.node.isLocal && receipt.local_fallback !== false)) throw new Error('Unconfirmed command owner');
  const ref = receipt.log_artifact;
  if (ref && (task.execution || !allowOutput || ref.session_id !== task.session || ref.run_id !== task.id ||
      !identifier(ref.id) || ref.file !== 'tool-output.txt' || ref.version < 1)) {
    delete receipt.log_artifact;
    receipt.log_artifact_unavailable = true;
  }
  if (task.node.isLocal && !receipt.localPolicy) receipt.execution_node = { kind: 'local', id: task.node.id };
  return receipt;
}

// A controller can list a worker without contacting it. Only a receipt for the
// selected attempt and exact checkout can establish that preparation succeeded.
function applyNodeEvent(
  task: WorkspaceTask, progress: NodeProgress, type: string, data: Record<string, unknown>,
) {
  const worker = task.execution;
  if (!worker || data.attempt !== task.attempts || data.execution_node !== worker.id ||
      (data.instance_id != null && data.instance_id !== worker.instance) ||
      (data.runtime_version != null && data.runtime_version !== worker.version)) {
    throw new Error('Mismatched node event');
  }
  // The teardown event carries the guest ID, not the worker receipt envelope.
  if (type === 'task.node.stopped') {
    if (!worker.guest || worker.guest !== data.guest_id || task.status !== 'completed' ||
        progress.cleanup !== 'removed') throw new Error('Unverified guest shutdown');
    progress.state = 'stopped';
    return;
  }
  if (data.local_fallback !== false) throw new Error('Missing node isolation evidence');
  if (type === 'task.node.unavailable') {
    if (progress.state !== 'stopped') progress.state = 'unavailable';
    return;
  }
  if (!worker.directory || (task.node.target.kind === 'sandbox' && !worker.guest) ||
      data.instance_id !== worker.instance || data.runtime_version !== worker.version ||
      data.desktop_capability !== 'headless' || !record(data.workspace) ||
      data.workspace.cwd !== worker.directory || data.workspace.base_commit !== worker.baseCommit) {
    throw new Error('Unverified worker receipt');
  }
  if (progress.state === 'stopped') throw new Error('Guest already stopped');
  progress.verified = true;
  if (type === 'task.node.unconfirmed' || data.pending != null) {
    progress.state = 'unconfirmed';
  } else if (type === 'task.node.completed') {
    progress.state = 'completed';
    if (data.reclamation === 'removed') progress.cleanup = 'removed';
    else if (record(data.reclamation) && typeof data.reclamation.deferred === 'string') progress.cleanup = 'deferred';
  } else if (type === 'task.node.ready' && progress.state !== 'completed') {
    progress.state = 'ready';
  } else {
    throw new Error('Unknown node state');
  }
}

// Source order cannot settle contradictory terminal results for the same execution.
function mergeWorkspaceReceipts(receipts: CommandReceipt[]) {
  const terminals = new Map<string, string>();
  for (const receipt of receipts) {
    const result = classifyCommandReceipt(receipt);
    if (!result.isTerminal) continue;
    const key = receiptKey(receipt);
    const outcome = JSON.stringify([receipt.state, result.outcome, receipt.exit_code, receipt.signal]);
    const previous = terminals.get(key);
    if (previous !== undefined && previous !== outcome) throw new Error('Conflicting terminal command receipts');
    terminals.set(key, outcome);
  }
  return foldCommandReceipts(receipts);
}

// Only the provider's typed, native events are eligible for this limited projection.
// A shell-like tool name, stderr text or a failed parent run is not a command result.
export function workspaceEvidence(task: WorkspaceTask, events: readonly unknown[], response?: unknown): WorkspaceEvidence {
  const api = response === undefined ? null : parseRunCommandsResponse(response, task.id);
  if (response !== undefined && (!api || api.session_id !== task.session || api.attempts !== task.attempts ||
      api.task_status !== task.status || api.capability.status === 'unsupported' && api.commands.length > 0)) {
    throw new Error('Inconsistent command response');
  }
  if (record(response)) {
    const expectedId = task.execution?.id ?? task.node.id;
    const expectedInstance = task.execution?.instance ?? task.node.instance;
    if ((response.execution_node != null && !matchesExecution(task.node, response.execution_node)) ||
        (response.resolved_node_id != null && response.resolved_node_id !== expectedId) ||
        (response.resolved_instance_id != null && response.resolved_instance_id !== expectedInstance)) {
      throw new Error('Mismatched command response owner');
    }
  }
  if (task.execution && api && (api.capability.runtime !== NODE_PROTOCOL ||
      api.capability.source !== 'execution-node' || api.capability.status !== 'supported')) {
    throw new Error('Unverified execution protocol');
  }
  const progress: NodeProgress | undefined = task.execution ? { state: 'preparing', verified: false } : undefined;
  const native = new Map<string, { start?: number; receipt: CommandReceipt }>();
  const files = new Map<string, WorkspaceEvidence['files'][number]>();
  const structured: CommandReceipt[] = [];
  const policies = new Map<number, LocalPolicy>();
  for (const event of events) {
    if (!record(event) || !record(event.data) || event.data.run_id !== task.id) continue;
    const data = event.data;
    if (event.session_id !== task.session || (data.session_id != null && data.session_id !== task.session) ||
        (event.local_fallback != null && event.local_fallback !== false) ||
        (data.resolved_node_id != null && data.resolved_node_id !== (task.execution?.id ?? task.node.id)) ||
        (data.resolved_instance_id != null && data.resolved_instance_id !== (task.execution?.instance ?? task.node.instance)) ||
        (data.local_fallback != null && data.local_fallback !== false) ||
        (data.execution_node != null && !matchesExecution(task.node, data.execution_node))) {
      throw new Error('Mismatched event owner');
    }
    if (event.event_type === 'prompt.options.accepted') {
      recordLocalPolicy(policies, task, data, api?.capability);
      continue;
    }
    if (typeof event.event_type === 'string' && event.event_type.startsWith('task.node.')) {
      if (!progress) throw new Error('Unexpected worker event');
      applyNodeEvent(task, progress, event.event_type, data);
      continue;
    }
    if (data.command_receipt != null) {
      const raw = data.command_receipt;
      if (record(raw) && raw.session_id != null && raw.session_id !== task.session) throw new Error('Mismatched receipt session');
      const receipt = checkedReceipt(
        parseCommandReceipt(raw), task, api?.capability.supports_output_artifact ?? true, policies,
      );
      if (data.attempt !== receipt.attempt || (data.tool_id != null && data.tool_id !== receipt.command_id)) {
        throw new Error('Mismatched command attempt');
      }
      structured.push(receipt);
      continue;
    }
    if (task.execution || !identifier(data.tool_id) || !Number.isSafeInteger(data.attempt) || Number(data.attempt) < 1 ||
        Number(data.attempt) > task.attempts || data.tool_transport !== 'native' ||
        !['prompt.tool.started', 'prompt.tool.updated', 'prompt.tool.completed', 'prompt.tool.failed'].includes(String(event.event_type))) continue;
    const attempt = Number(data.attempt);
    const key = JSON.stringify([attempt, data.tool_id]);
    const preview = typeof data.title === 'string' ? redactCommandPreview(data.title) : '';
    const title = preview.trim() ? sanitizeMessage(preview) : undefined;
    const failed = event.event_type === 'prompt.tool.failed' || data.status === 'failed';
    const done = failed || event.event_type === 'prompt.tool.completed';
    const status = failed ? 'failed' : done ? 'completed' : 'running';
    if (data.kind === 'fileChange') {
      const prev = files.get(key);
      if (!prev || prev.status === 'running') {
        files.set(key, { id: data.tool_id, attempt, title: title || prev?.title || data.tool_id, status });
      }
    }
    if (data.kind !== 'commandExecution' || !task.node.isLocal) continue;
    const prior = native.get(key);
    if (prior?.receipt.state === 'exited') continue;
    const timestamp = typeof event.created_at === 'string' ? Date.parse(event.created_at) : NaN;
    const start = prior?.start ?? (event.event_type === 'prompt.tool.started' ? timestamp : undefined);
    const elapsed = done && start !== undefined && timestamp >= start ? timestamp - start : undefined;
    native.set(key, {
      start,
      receipt: {
        schema: 'prompt.tool', scope: 'command', run_id: task.id, command_id: data.tool_id, attempt,
        title: title || prior?.receipt.title, runtime: task.agent, execution_node: { kind: 'local', id: task.node.id },
        state: done ? 'exited' : 'running', explicit_failure: failed, elapsed_ms: elapsed,
      },
    });
  }
  if (api) {
    // Inspect each validated observation if the API parser already collapsed duplicates.
    const observations = record(response) && Array.isArray(response.commands) && response.commands.length > api.commands.length
      ? response.commands.map(parseCommandReceipt) : api.commands;
    for (const receipt of observations) {
      structured.push(checkedReceipt(receipt, task, api.capability.supports_output_artifact, policies));
    }
  }
  // v1 carries local_fallback on task.node events, not inside CommandReceipt.
  // Legacy mesh prompts still need explicit no-fallback evidence on each receipt.
  if (progress) {
    if (structured.length && !progress.verified) throw new Error('No confirmed worker receipt');
    if ((task.uncertain || finishedTask(task)) && progress.state === 'ready') progress.state = 'unconfirmed';
  } else if (!task.node.isLocal && structured.length === 0) throw new Error('No confirmed remote receipt');
  const commands = mergeWorkspaceReceipts(structured);
  const confirmed = new Set(commands.map((row) => JSON.stringify([row.attempt, row.command_id])));
  for (const [key, { receipt }] of native) {
    if (!confirmed.has(key)) {
      if (receipt.state === 'running' && (receipt.attempt < task.attempts || finishedTask(task))) {
        receipt.state = 'unknown';
      }
      commands.push(receipt);
    }
  }
  const confirmedAttempts = new Set(structured.map((receipt) => receipt.attempt));
  for (const [key, file] of files) {
    if (!task.node.isLocal && !confirmedAttempts.has(file.attempt)) {
      files.delete(key);
      continue;
    }
    if (file.status === 'running' && (file.attempt < task.attempts || finishedTask(task))) {
      file.status = 'unknown';
    }
  }
  const capability: ReceiptCapability = api?.capability ?? {
    status: commands.length ? 'partial' : 'unsupported',
    source: 'prompt.tool', runtime: task.agent,
    supports_exit_code: structured.some((row) => row.exit_code !== undefined),
    supports_elapsed_ms: commands.some((row) => row.elapsed_ms !== undefined),
    supports_output_artifact: structured.some((row) => !!row.log_artifact),
    reason: commands.length
      ? '仅显示任务事件。耗时按开始和结束事件计算，未上报的退出码和输出保持为空。'
      : '当前服务未提供命令回执，此任务也没有可核实的命令事件。',
  };
  return { commands, capability, files: [...files.values()], progress };
}

export function reviewRequest(
  scope: string, task: WorkspaceTask, receipt: WorkspaceCommand, action: 'diagnose' | 'retry',
): ReviewRequest {
  const result = classifyCommandReceipt(receipt);
  if (task.execution || !task.node.isLocal || receipt.run_id !== task.id || !matchesCommandOwner(task, receipt) ||
      receipt.attempt < 1 || receipt.attempt > task.attempts || !identifier(receipt.command_id) ||
      task.uncertain || receipt.local_fallback || !finishedTask(task) ||
      (action === 'retry' ? !result.canRetry || receipt.attempt !== task.attempts : !result.canDiagnose)) {
    throw new Error('Command cannot be reviewed on this node');
  }
  // Reference the existing turn. Never copy shell input, output, grant or paths into a new prompt.
  const origin = {
    action, run_id: task.id, session_id: task.session, attempt: receipt.attempt, command_id: receipt.command_id,
    node_id: task.node.id, instance_id: task.node.instance,
    ...(receipt.localPolicy ? {
      sandbox: receipt.localPolicy.sandbox, policy_revision: receipt.localPolicy.policy_revision,
    } : {}),
    ...(task.dcc ? { dcc_instance_id: task.dcc.instance } : {}),
    outcome: result.label, ...(receipt.exit_code === undefined ? {} : { exit_code: receipt.exit_code }),
  };
  const intent = action === 'diagnose'
    ? '请根据原会话诊断这条命令的结果并说明修复方法。只分析，不执行命令。'
    : '请核对原尝试并按现有审批流程重试这一条命令。保持原工作目录、节点和实例，无法确认时停止。';
  return { kind: 'commandReview', scope, task, origin, prompt: intent + '\n' + JSON.stringify(origin) };
}

export interface OutputCursor { line: number; offset: number; mask?: OutputMask }

export function outputPage(raw: unknown, grant: ToolOutputRef, cursor: OutputCursor) {
  if (!record(raw) || raw.id !== grant.id || raw.version !== grant.version || raw.file !== grant.file ||
      (raw.session_id != null && raw.session_id !== grant.session_id) || (raw.run_id != null && raw.run_id !== grant.run_id) ||
      (raw.sha256 != null && raw.sha256 !== grant.sha256) || !grant.read_token ||
      raw.start_line !== cursor.line || !Array.isArray(raw.lines) || raw.lines.length > 400 ||
      typeof raw.truncated !== 'boolean') {
    throw new Error('Invalid output range');
  }
  let remaining = 8000;
  for (const line of raw.lines) {
    if (typeof line !== 'string' || line.length > remaining * 2) throw new Error('Invalid output range');
    remaining -= Array.from(line).length;
    if (remaining < 0) throw new Error('Output exceeds character budget');
  }
  let next: OutputCursor | undefined;
  if (raw.truncated) {
    const line = Number(raw.next_line);
    const offset = Number(raw.next_char_offset);
    if (!Number.isSafeInteger(raw.next_line) || !Number.isSafeInteger(raw.next_char_offset) ||
        line < cursor.line || line > cursor.line + raw.lines.length || offset < 0 ||
        (line === cursor.line && offset <= cursor.offset)) throw new Error('Output cursor did not advance');
    next = { line, offset };
  }
  const { text, pending } = redactCommandRange(raw.lines.join('\n'), grant.read_token, {
    cutStart: cursor.offset > 0,
    cutEnd: (next?.offset ?? 0) > 0,
  }, cursor.mask);
  if (next && pending) next.mask = pending;
  return { text, next };
}
