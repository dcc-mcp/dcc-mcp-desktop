import { createApprovalToolContext, resolveApprovalDescription, type ApprovalToolContext, type ApprovalDescriptionTranslate } from '../../../lib/approvalDescription.ts';
import type { PromptEvent, RunApproval } from './client';

export function applyApprovalEvents(
  current: RunApproval | undefined,
  events: PromptEvent[],
  runId: string,
  now = Date.now(),
  toolContext?: ApprovalToolContext,
  t?: ApprovalDescriptionTranslate,
) {
  let result = current;
  const context = toolContext ?? createApprovalToolContext();
  for (let i = 0; i < events.length; i += 1) {
    const { event_type, data } = events[i];
    context.remember(events[i]);
    if (data.run_id !== runId) continue;
    if (event_type === 'prompt.approval.resolved' && result?.approval_id === data.approval_id) result = undefined;
    if (event_type !== 'prompt.approval.requested' || !data.approval_id || typeof data.title !== 'string'
      || typeof data.expires_at !== 'string' || !Array.isArray(data.options)) continue;
    const expires = Date.parse(data.expires_at);
    if (!Number.isFinite(expires) || expires <= now) continue;
    const choices = data.options.filter((option) => option && typeof option.id === 'string' && typeof option.label === 'string');
    if (!choices.length) continue;
    const description = resolveApprovalDescription({
      title: data.title,
      detail: typeof data.detail === 'string' ? data.detail : '',
      callId: data.call_id ?? data.tool_call_id,
      events: toolContext ? toolContext.snapshot() : events.slice(0, i),
      runId,
      t,
    }, choices);
    result = { run_id: runId, approval_id: data.approval_id, title: description.title,
      detail: description.detail, expires_at: data.expires_at, options: choices,
      ui: data.ui, call_id: data.call_id ?? data.tool_call_id };
  }
  return result;
}
