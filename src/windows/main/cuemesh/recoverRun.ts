import { advanceReply, currentReplyEvents, type ReplySource } from '../../../lib/chatTranscript.ts';
import { belongsToRun } from '../../../lib/assistantExecution.ts';
import type { Connection, Message, PromptEvent, Run, SubagentChild, SubagentState, read } from './client';

const activeStatuses = new Set(['queued', 'running', 'retry_wait', 'cancel_requested']);

export function activeSessionRuns(runs: Run[], sessionId: string) {
  return sessionId ? runs.filter((run) => run?.kind === 'prompt' && run.session_id === sessionId && activeStatuses.has(run.status)) : [];
}

function validId(id: unknown): id is string {
  return typeof id === 'string' && !!id && id === id.trim() && id !== '.' && id !== '..';
}

function managedRun(run: Run, child: SubagentChild) {
  return run?.kind === 'prompt' && run.agent_id === child.agent_id && run.session_id === child.session_id
    && (run.source === 'subagent' || run.source === 'subagent_followup');
}

function uniqueManagedRun(runs: Run[], id: string, child: SubagentChild) {
  const matches = runs.filter(run => run?.id === id);
  return matches.length === 1 && managedRun(matches[0], child);
}

/** The roster points to the latest submission. The run list is newest first. */
export function projectSubagentRun(child: SubagentChild, runs: Run[]): SubagentChild {
  const active = activeSessionRuns(runs, child.session_id);
  const executing = active.filter(run => run.status === 'running' || run.status === 'cancel_requested');
  const candidates = executing.length ? executing : active;
  if (candidates.length !== 1 || active.some(run => run.agent_id !== child.agent_id)) {
    return { ...child, status: activeStatuses.has(child.status ?? '') ? null : child.status, stopDisabled: true };
  }
  const [run] = candidates;
  // A direct conversation turn may be visible in the same session. Its
  // activity is informative but it is not a delegated stop target.
  const canStop = child.mode === 'cuemesh-managed'
    && [child.proposal_id, child.agent_id, child.session_id, child.run_id, run.id].every(validId)
    && uniqueManagedRun(runs, run.id, child)
    && (run.id === child.run_id || uniqueManagedRun(runs, child.run_id, child))
    && (run.status === 'running' || (run.status !== 'cancel_requested'
      && run.id === child.run_id && run.status === child.status));
  return { ...child, run_id: run.id, status: run.status, stopDisabled: !canStop };
}

/** Recheck the same parent, child and displayed turn on the original connection. */
export async function stopDisplayedSubagent(
  connection: Connection, parentId: string, shown: SubagentChild,
  current: () => boolean, request: typeof read,
) {
  if (shown.stopDisabled !== false || !validId(parentId) || parentId === shown.session_id || !current()) return;
  const roster = await request<SubagentState>(connection, { kind: 'subagents', session_id: parentId });
  if (!current() || roster?.parent !== null || !Array.isArray(roster.children)) return;
  const matches = roster.children.filter(child => child?.session_id === shown.session_id);
  if (matches.length !== 1 || matches[0].proposal_id !== shown.proposal_id
    || matches[0].agent_id !== shown.agent_id) return;
  const index = await request<{ runs: Run[] }>(connection, { kind: 'runs' });
  if (!current() || !Array.isArray(index?.runs)) return;
  const fresh = projectSubagentRun(matches[0], index.runs);
  if (fresh.stopDisabled || fresh.run_id !== shown.run_id || fresh.status !== shown.status) return;
  const receipt = await request<Run>(connection, { kind: 'cancel_run', id: shown.run_id });
  if (current() && managedRun(receipt, shown) && receipt.id === shown.run_id
    && ['cancel_requested', 'cancelled', 'completed', 'failed'].includes(receipt.status)) return receipt;
}

export interface RecoveredRun {
  runId: string;
  text: string;
  userMessageId?: string;
  replySource?: ReplySource;
  images?: Message['images'];
}

export function applyRecoveredRunEvents(
  current: RecoveredRun, events: PromptEvent[], history?: Message[], sessionId?: string,
): RecoveredRun {
  const scoped = currentReplyEvents(
    events.filter(event => belongsToRun(event, current.runId, sessionId)), current.replySource,
  );
  let { userMessageId } = current;
  for (const event of scoped) {
    if (event.event_type === 'message.created' && event.data.role === 'user' && event.data.message_id) {
      userMessageId = event.data.message_id;
    }
  }
  const { text, source, images } = advanceReply({
    text: current.text, source: current.replySource, images: current.images,
  }, scoped, history);
  return {
    runId: current.runId, text, userMessageId,
    ...(source?.event ? { replySource: source } : {}),
    ...(images ? { images } : {}),
  };
}
