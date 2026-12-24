import { applyApprovalEvents } from './approvalEvents.ts';
import { applyRecoveredRunEvents, type RecoveredRun } from './recoverRun.ts';
import type { MessageHistory, PromptEvent, Run, RunApproval, SessionEventPage } from './client';
import { assertEventCursor, eventPageLimit } from './eventCursor.ts';
import { createApprovalToolContext, type ApprovalDescriptionTranslate } from '../../../lib/approvalDescription.ts';

export interface ReplayState {
  cursor: number;
  initialized: boolean;
  restoring: boolean;
  recovered?: RecoveredRun;
  approval?: RunApproval;
  toolContext?: ReturnType<typeof createApprovalToolContext>;
}

// Prepare the entire page before publishing any of it. A failed dependent
// read must leave the cursor and all accumulated output unchanged for retry.
export async function prepareSessionReplayPage(
  state: ReplayState,
  sessionId: string,
  page: SessionEventPage,
  readRun: (id: string) => Promise<Run>,
  readHistory: () => Promise<MessageHistory>,
  now = Date.now(),
  t?: ApprovalDescriptionTranslate,
) {
  assertEventCursor(state.cursor, page);
  const recovered = state.recovered && page.events.length
    ? applyRecoveredRunEvents(state.recovered, page.events) : state.recovered;
  let approval = state.approval;
  const toolContext = state.toolContext ?? createApprovalToolContext();
  const approvalEvents: PromptEvent[] = [];
  for (const event of page.events) {
    toolContext.remember(event);
    const runId = event.data.run_id;
    if (!runId || !event.event_type.startsWith('prompt.approval.')) continue;
    if (event.event_type === 'prompt.approval.requested') {
      const expires = Date.parse(event.data.expires_at ?? '');
      if (!Number.isFinite(expires) || expires <= now) continue;
      const run = await readRun(runId);
      if (run.session_id !== sessionId || run.status !== 'running') continue;
    }
    if (state.restoring) approval = applyApprovalEvents(approval, [event], runId, now, toolContext, t);
    else approvalEvents.push(event);
  }
  const changed = !state.initialized || page.events.some(({ event_type }) =>
    event_type === 'message.created' || event_type === 'session.imported');
  const history = changed ? await readHistory() : undefined;
  const restoreComplete = state.restoring && page.events.length < eventPageLimit;
  if (restoreComplete && approval) {
    if (approval.run_id && approval.approval_id) toolContext.forgetRun(approval.run_id);
    const run = await readRun(approval.run_id);
    if (run.session_id !== sessionId || run.status !== 'running' || Date.parse(approval.expires_at) <= Date.now()) {
      approval = undefined;
    }
  }
  return {
    state: { cursor: page.next_after, initialized: state.initialized || changed,
      restoring: state.restoring && !restoreComplete, recovered, approval, toolContext },
    history, approvalEvents, restoreComplete,
  };
}
