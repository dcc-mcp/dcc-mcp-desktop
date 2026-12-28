import { assertEventCursor, eventPageLimit } from '../../../lib/cueMeshCursor';
import { redactCommandOutput, redactCommandPreview, type ToolOutputRef } from '../../../lib/commandReceipts';
import {
  canInspectNode, finishedTask, identifier, matchesExecution, parseWorkspaceNodes, record, sameNode, sameRunOwner,
  workspaceRuns, workspaceTask,
  type WorkspaceNode, type WorkspaceRun, type WorkspaceTask,
} from '../../../lib/remoteWorkspace';
import {
  outputPage, reviewRequest, workspaceEvidence, type OutputCursor, type ReviewRequest, type WorkspaceEvidence,
} from '../../../lib/workspaceReceipts';
import { logTelemetry, sanitizeMessage } from '../../../lib/telemetryLogger';
import type { Message, WorkspaceRead } from '../cuemesh/client';

type Operation = WorkspaceRead | { kind: 'runs' } | { kind: 'sessions' } | { kind: 'dcc_instances' } |
  { kind: 'messages'; session_id: string } | { kind: 'events'; session_id: string; after: number };
export interface WorkspaceLink {
  scope: string;
  name: string;
  session: string;
  canReview?: (task: WorkspaceTask) => boolean;
  read: (request: Operation) => Promise<unknown>;
}

export function workspaceLink(
  request: WorkspaceLink['read'], scope: string, name: string, session: string, current: () => boolean,
): WorkspaceLink {
  return {
    scope, name, session,
    async read(operation) {
      if (!current()) throw new Error('Connection changed');
      const response = await request(operation);
      if (!current()) throw new Error('Connection changed');
      return response;
    },
  };
}

export interface WorkspaceSnapshot {
  nodes: WorkspaceNode[];
  node?: WorkspaceNode;
  runs: WorkspaceRun[];
  task?: WorkspaceTask;
  evidence?: WorkspaceEvidence;
}

export function unsupportedWorkspaceRead(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /^CueMesh workspace returned HTTP (404|501)\b/.test(message);
}

export async function loadWorkspace(
  link: WorkspaceLink, signal: AbortSignal, selection?: WorkspaceNode, selectedRun?: WorkspaceRun,
): Promise<WorkspaceSnapshot> {
  async function request(operation: Operation) {
    signal.throwIfAborted();
    const result = await link.read(operation);
    signal.throwIfAborted();
    return result;
  }
  const nodes = parseWorkspaceNodes(await request({ kind: 'workspace', op: 'nodes' }));
  const node = selection && nodes.find((candidate) => sameNode(candidate, selection));
  const runs: WorkspaceRun[] = [];
  const index = { nodes, node, runs };
  if (!node || !canInspectNode(node)) return index;
  runs.push(...workspaceRuns(await request({ kind: 'runs' }), node));
  const run = selectedRun && runs.find((candidate) => sameRunOwner(selectedRun, candidate));
  if (!run) return index;
  const task = workspaceTask(await request({ kind: 'workspace', op: 'task', run_id: run.id }), node, run);
  const evidence = await readTaskEvidence(request, task);
  logTelemetry({
    category: 'ui', action: 'workspace.receipts', ok: true,
    meta: { kind: node.target.kind, commands: evidence.commands.length, files: evidence.files.length },
  });
  return { ...index, task, evidence };
}

async function readTaskEvidence(request: WorkspaceLink['read'], task: WorkspaceTask) {
  let commands: unknown;
  try {
    commands = await request({ kind: 'workspace', op: 'commands', run_id: task.id });
  } catch (error) {
    // Only an absent endpoint permits event-only projection. Never bypass a denial.
    if (task.execution || !unsupportedWorkspaceRead(error)) throw error;
  }
  const events: unknown[] = [];
  let after = -1;
  for (let page = 0; ; page++) {
    if (page >= eventPageLimit) throw new Error('Too many event pages');
    const result = await request({ kind: 'events', session_id: task.session, after });
    if (!record(result) || result.session_id !== task.session || !Array.isArray(result.events) ||
        typeof result.next_after !== 'number') throw new Error('Invalid session events');
    assertEventCursor(after, { events: result.events, next_after: result.next_after });
    if (result.events.length === 0) break;
    for (const event of result.events) {
      if (event?.data?.run_id === task.id && typeof event.event_type === 'string' &&
          (event.event_type.startsWith('prompt.tool.') || event.event_type.startsWith('task.node.') ||
            event.event_type === 'prompt.options.accepted')) events.push(event);
    }
    after = result.next_after;
  }
  return workspaceEvidence(task, events, commands);
}

async function verifyNode(link: WorkspaceLink, task: WorkspaceTask, signal?: AbortSignal) {
  const roster = parseWorkspaceNodes(await link.read({ kind: 'workspace', op: 'nodes' }));
  signal?.throwIfAborted();
  const node = roster.find((candidate) => sameNode(candidate, task.node));
  if (!node || !canInspectNode(node)) throw new Error('执行节点已变化，请刷新远程工作区。');
  return node;
}

async function verifyTask(link: WorkspaceLink, task: WorkspaceTask, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const node = await verifyNode(link, task, signal);
  const raw = await link.read({ kind: 'workspace', op: 'task', run_id: task.id });
  signal?.throwIfAborted();
  const fresh = workspaceTask(raw, node, task);
  if (fresh.directory !== task.directory || fresh.dcc?.app !== task.dcc?.app ||
      fresh.dcc?.instance !== task.dcc?.instance || fresh.dcc?.pid !== task.dcc?.pid) {
    throw new Error('任务的目录或实例已变化，请重新检查。');
  }
  return fresh;
}

export function validWorkspaceFile(path: string): boolean {
  return path.length <= 4096 && !/[:\\]/.test(path) && path.split('/').every((part) =>
    identifier(part) && part.toLowerCase() !== '.git' && !part.endsWith('.'));
}

// Only an explicit user action can ask the pinned worker for a small text file.
// The bridge constructs the fixed operation and validates the entire response envelope.
export async function loadWorkspaceFile(
  link: WorkspaceLink, task: WorkspaceTask, evidence: WorkspaceEvidence, path: string, signal: AbortSignal,
) {
  const worker = task.execution;
  if (!worker?.directory || !worker.baseCommit || task.uncertain || task.status !== 'waiting' ||
      evidence.progress?.state !== 'ready' || !evidence.progress.verified || !validWorkspaceFile(path)) {
    throw new Error('Unverified task file');
  }
  const fresh = await verifyTask(link, task, signal);
  if (fresh.uncertain) throw new Error('Unconfirmed task outcome');
  const result = await link.read({
    kind: 'workspace', op: 'node_file', node_id: worker.id, instance_id: worker.instance,
    runtime_version: worker.version, run_id: task.id, attempt: task.attempts,
    cwd: worker.directory, base_commit: worker.baseCommit, path,
  });
  signal.throwIfAborted();
  if (!record(result) || typeof result.text !== 'string' || result.text.includes('\0') ||
      result.text.length > 32768 || new TextEncoder().encode(result.text).length > 32768) {
    throw new Error('Invalid task file');
  }
  return redactCommandOutput(result.text);
}

export async function loadOutput(
  link: WorkspaceLink, task: WorkspaceTask, grant: ToolOutputRef, cursor: OutputCursor, signal?: AbortSignal,
) {
  if (task.execution || task.session !== grant.session_id || task.id !== grant.run_id || !grant.read_token ||
      !identifier(grant.id) || grant.file !== 'tool-output.txt') throw new Error('Unscoped output');
  await verifyTask(link, task, signal);
  const raw = await link.read({
    kind: 'workspace', op: 'output', artifact_id: grant.id, session_id: task.session,
    read_token: grant.read_token, start_line: cursor.line, char_offset: cursor.offset,
  });
  signal?.throwIfAborted();
  // A resumed read can arrive with only coordinates. Never infer a safe start from the payload.
  if (cursor.offset > 0 && !cursor.mask?.value) {
    return outputPage(raw, grant, { ...cursor, mask: { ...cursor.mask, value: 'line' } });
  }
  return outputPage(raw, grant, cursor);
}

export async function taskMessages(link: WorkspaceLink, task: WorkspaceTask, signal: AbortSignal) {
  if (task.execution) throw new Error('No agent conversation on this execution worker');
  await verifyTask(link, task, signal);
  const raw = await link.read({ kind: 'messages', session_id: task.session });
  signal.throwIfAborted();
  if (!record(raw) || raw.session_id !== task.session || !Array.isArray(raw.messages)) {
    throw new Error('Session owner changed');
  }
  const messages = new Map<string, { role: string; text: string }>();
  for (const row of raw.messages) {
    if (!record(row) || row.session_id !== task.session || typeof row.id !== 'string' ||
        typeof row.content !== 'string' || (row.role !== 'user' && row.role !== 'assistant')) continue;
    // The pinned MessageRecord has no run_id. CueMesh uses these exact persisted turn IDs.
    if (row.run_id != null ? row.run_id !== task.id : row.id !== 'msg_' + task.id + '_' + row.role) continue;
    const context = record(row.context) ? row.context : {};
    const attrs = record(context.attrs) ? context.attrs : {};
    if ([row, context, attrs].some((binding) =>
      (binding.local_fallback != null && binding.local_fallback !== false) ||
      (binding.execution_node != null && !matchesExecution(task.node, binding.execution_node)) ||
      (binding.origin_node_id != null && binding.origin_node_id !== task.node.id) ||
      (binding.resolved_node_id != null && binding.resolved_node_id !== task.node.id) ||
      (binding.resolved_instance_id != null && binding.resolved_instance_id !== task.node.instance))) continue;
    messages.set(row.id, { role: row.role, text: sanitizeMessage(redactCommandPreview(row.content)) });
  }
  return [...messages.values()];
}

// Revalidate the service lifetime and DCC process at the point of handoff.
// The ordinary composer and its current approval mode own the eventual send.
export async function confirmReviewTarget(link: WorkspaceLink, task: WorkspaceTask) {
  if (task.execution || !task.node.isLocal || !finishedTask(task) || task.uncertain ||
      link.canReview?.(task) === false) throw new Error('当前服务不支持在此节点继续原会话。');
  const fresh = await verifyTask(link, task);
  if (fresh.uncertain) throw new Error('原任务的执行结果尚未确认。');
  const dcc = task.dcc;
  if (dcc) {
    const inventory = await link.read({ kind: 'dcc_instances' });
    const instances = record(inventory) && Array.isArray(inventory.instances) ? inventory.instances : [];
    const matching = instances.filter((item) => item?.id === dcc.instance);
    if (!dcc.pid || matching.length !== 1 || matching[0].app !== dcc.app || matching[0].host_pid !== dcc.pid) {
      throw new Error('无法确认原 DCC 实例，请检查进程和连接。');
    }
  }
}

/** Recheck at explicit send, even if the user left the reviewed draft open for a long time. */
export async function bindCommandReview(
  review: ReviewRequest, link: WorkspaceLink | undefined, session: string, agent: string,
  context: Message['context'],
) {
  const { task, origin } = review;
  const dcc = task.dcc;
  if (!link || link.scope !== review.scope || !origin || session !== task.session || link.session !== session ||
      agent !== task.agent || origin.run_id !== task.id || origin.session_id !== session ||
      !identifier(origin.command_id) || !Number.isSafeInteger(origin.attempt) || origin.attempt < 1 ||
      origin.attempt > task.attempts || !['diagnose', 'retry'].includes(origin.action) ||
      origin.node_id !== task.node.id || origin.instance_id !== task.node.instance ||
      origin.dcc_instance_id !== dcc?.instance || (origin.action === 'retry' && origin.attempt !== task.attempts) ||
      !context || (dcc ? context.kind !== 'dcc' || context.app !== dcc.app ||
        context.attrs?.gateway_session !== dcc.instance || context.attrs.dcc_lock !== dcc.instance ||
        context.attrs.pid !== dcc.pid : context.kind !== 'runtime')) {
    throw new Error('原命令的会话或执行目标已变化，未发送。');
  }
  await confirmReviewTarget(link, task);
  if (origin.sandbox !== undefined) {
    const runs = workspaceRuns(await link.read({ kind: 'runs' }), task.node);
    const fresh = runs.find((run) => sameRunOwner(task, run));
    if (!fresh?.localAttempts?.includes(origin.attempt) || fresh.uncertain ||
        fresh.status !== task.status || fresh.attempts !== task.attempts) {
      throw new Error('原命令的执行目标已变化，未发送。');
    }
  }
  const history = await link.read({ kind: 'sessions' });
  const sessions = record(history) && Array.isArray(history.sessions)
    ? history.sessions.filter((item) => item?.id === session) : [];
  const owner = sessions[0];
  const directory = owner?.worktree_path || owner?.project_dir;
  if (sessions.length !== 1 || owner.agent_id !== agent || owner.status === 'closed' ||
      (directory && directory !== task.directory)) throw new Error('原会话或工作目录已变化，未发送。');
  // A completed task can receive corrected terminal evidence while a draft is open.
  const evidence = await readTaskEvidence((operation) => link.read(operation), task);
  const matches = evidence.commands.filter((item) =>
    item.command_id === origin.command_id && item.attempt === origin.attempt);
  if (matches.length !== 1) throw new Error('无法唯一确认原命令回执，未发送。');
  const [receipt] = matches;
  const verified = reviewRequest(review.scope, task, receipt, origin.action).origin;
  if (verified.outcome !== origin.outcome || verified.exit_code !== origin.exit_code ||
      verified.sandbox !== origin.sandbox || verified.policy_revision !== origin.policy_revision) {
    throw new Error('命令结果已变化，请刷新任务后重试。');
  }
  context.attrs = { ...context.attrs, command_review: verified };
}
