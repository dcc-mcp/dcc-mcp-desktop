import type { PromptEvent, Run } from './client';

const activeStatuses = new Set(['queued', 'running', 'retry_wait', 'cancel_requested']);

export function activeSessionRuns(runs: Run[], sessionId: string) {
  return sessionId ? runs.filter((run) => run.kind === 'prompt' && run.session_id === sessionId && activeStatuses.has(run.status)) : [];
}

export interface RecoveredRun {
  runId: string;
  text: string;
  userMessageId?: string;
}

export function applyRecoveredRunEvents(current: RecoveredRun, events: PromptEvent[]) {
  let { text, userMessageId } = current;
  for (const event of events) {
    if (event.data.run_id !== current.runId) continue;
    if (event.event_type === 'message.created' && event.data.role === 'user' && event.data.message_id) {
      userMessageId = event.data.message_id;
    }
    if (event.event_type === 'prompt.started') text = '';
    if (event.event_type === 'prompt.delta') text += event.data.delta ?? '';
  }
  return { runId: current.runId, text, userMessageId };
}
