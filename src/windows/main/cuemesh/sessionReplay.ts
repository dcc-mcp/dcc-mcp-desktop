import { sessionMessages } from '../../../lib/chatTranscript.ts';
import { applyApprovalEvents } from './approvalEvents.ts';
import { applyRecoveredRunEvents, type RecoveredRun } from './recoverRun.ts';
import type { MessageHistory, PromptEvent, Run, RunApproval, SessionEventPage } from './client';
import { eventPageLimit, readEventPage } from './eventCursor.ts';
import { createApprovalToolContext, type ApprovalDescriptionTranslate } from '../../../lib/approvalDescription.ts';

export interface ReplayState {
  cursor: number;
  initialized: boolean;
  restoring: boolean;
  consecutiveReplays?: number;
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
  const fullPage = page.events.length >= eventPageLimit;
  const normalized = readEventPage(state.cursor, page, sessionId, state.consecutiveReplays);
  if (normalized.replay) {
    // The session poller already waits between short pages. Defer all
    // dependent reads and approval publication until a current page arrives.
    return {
      state: { ...state, consecutiveReplays: (state.consecutiveReplays ?? 0) + 1 },
      history: undefined, approvalEvents: [], restoreComplete: false,
    };
  }
  page = normalized;
  let approval = state.approval;
  // Stage context on a copy so a failed dependent read never mutates the caller's state.
  const toolContext = createApprovalToolContext();
  for (const entry of state.toolContext?.snapshot() ?? []) toolContext.remember(entry);
  const approvalEvents: { event: PromptEvent; approval: RunApproval | undefined }[] = [];
  for (let i = 0; i < page.events.length; i += 1) {
    const event = page.events[i];
    toolContext.remember(event);
    const runId = event.data.run_id;
    if (!runId || !event.event_type.startsWith('prompt.approval.')) continue;
    if (event.event_type === 'prompt.approval.requested') {
      const expires = Date.parse(event.data.expires_at ?? '');
      if (!Number.isFinite(expires) || expires <= now) continue;
      const run = await readRun(runId);
      if (run.session_id !== sessionId || run.status !== 'running') continue;
    }
    // Include later events on this page so same-page tool updates can complete
    // the correlation, while serializing approval transitions in event order.
    const context = {
      ...toolContext,
      snapshot: () => [...toolContext.snapshot(), ...page.events.slice(i + 1)],
    };
    approval = applyApprovalEvents(approval, [event], runId, now, context, t, sessionId);
    if (!state.restoring) approvalEvents.push({ event, approval });
  }
  const changed = !state.initialized || page.events.some(({ event_type }) =>
    event_type === 'message.created' || event_type === 'session.imported');
  const result = changed ? await readHistory() : undefined;
  const history = result && {
    ...result, messages: sessionMessages(result.messages, sessionId),
  };
  const recovered = state.recovered && page.events.length
    ? applyRecoveredRunEvents(state.recovered, page.events, history?.messages, sessionId) : state.recovered;
  const restoreComplete = state.restoring && !fullPage;
  if (restoreComplete && approval) {
    const verifiedRunId = approval.run_id;
    const verifiedApprovalId = approval.approval_id;
    const run = await readRun(verifiedRunId);
    if (run.session_id !== sessionId || run.status !== 'running' || Date.parse(approval.expires_at) <= Date.now()) {
      approval = undefined;
    }
    if (run.session_id !== sessionId || run.status !== 'running') {
      toolContext.forgetRun(verifiedRunId);
    }
  }
  return {
    state: { cursor: page.next_after, initialized: state.initialized || changed,
      restoring: state.restoring && !restoreComplete, recovered, approval, toolContext },
    history, approvalEvents, restoreComplete,
  };
}
