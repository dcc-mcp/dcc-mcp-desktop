import type { PromptEvent, RunApproval } from './client';

export function applyApprovalEvents(current: RunApproval | undefined, events: PromptEvent[], runId: string, now = Date.now()) {
  let result = current;
  for (const { event_type, data } of events) {
    if (data.run_id !== runId) continue;
    if (event_type === 'prompt.approval.resolved' && result?.approval_id === data.approval_id) result = undefined;
    if (event_type !== 'prompt.approval.requested' || !data.approval_id || typeof data.title !== 'string'
      || typeof data.expires_at !== 'string' || !Array.isArray(data.options)) continue;
    const expires = Date.parse(data.expires_at);
    if (!Number.isFinite(expires) || expires <= now) continue;
    const choices = data.options.filter((option) => option && typeof option.id === 'string' && typeof option.label === 'string');
    if (choices.length) result = { run_id: runId, approval_id: data.approval_id, title: data.title,
      detail: typeof data.detail === 'string' ? data.detail : '', expires_at: data.expires_at, options: choices,
      ui: data.ui };
  }
  return result;
}
