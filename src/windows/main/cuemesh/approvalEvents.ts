import {
  createApprovalToolContext,
  isGenericApprovalTitle,
  isNativeCommandApprovalContext,
  isNativeCommandApprovalTitle,
  parseCommandExecutionIdentity,
  resolveApprovalDescription,
  type ApprovalToolContext,
  type ApprovalDescriptionTranslate,
} from '../../../lib/approvalDescription.ts';
import type { PromptEvent, RunApproval } from './client';
import { validateStructuredApprovalUi } from './structuredApproval.ts';
import { isGatewayApprovalTitle } from '../../../lib/gatewayApproval.ts';

export function applyApprovalEvents(
  current: RunApproval | undefined,
  events: PromptEvent[],
  runId: string,
  now = Date.now(),
  toolContext?: ApprovalToolContext,
  t?: ApprovalDescriptionTranslate,
  expectedSessionId?: string,
) {
  let result = current;
  const context = toolContext ?? createApprovalToolContext();
  for (let i = 0; i < events.length; i += 1) {
    const { event_type, data } = events[i];
    const envelope = events[i].session_id;
    if ((envelope && data.session_id && envelope !== data.session_id) ||
        (expectedSessionId && (envelope || data.session_id) && (envelope || data.session_id) !== expectedSessionId)) continue;
    context.remember(events[i]);
    if (data.run_id !== runId) continue;
    if (event_type === 'prompt.approval.resolved' && result?.approval_id === data.approval_id) result = undefined;
    if (event_type !== 'prompt.approval.requested' || !data.approval_id || typeof data.title !== 'string'
      || typeof data.expires_at !== 'string' || !Array.isArray(data.options)) continue;
    const expires = Date.parse(data.expires_at);
    if (!Number.isFinite(expires) || expires <= now) continue;
    const choices = data.options.filter((option) => option && typeof option.id === 'string' && typeof option.label === 'string');
    if (!choices.length) continue;
    const rawDetail = typeof data.detail === 'string' ? data.detail : '';
    const commandExecution = parseCommandExecutionIdentity(data.command_execution);
    const approvalKind = typeof data.approval_kind === 'string' && data.approval_kind.trim()
      ? data.approval_kind.trim()
      : undefined;
    const rawApproval: RunApproval = {
      run_id: runId,
      approval_id: data.approval_id,
      title: data.title,
      detail: rawDetail,
      expires_at: data.expires_at,
      options: choices,
      ui: data.ui,
      call_id: data.call_id ?? data.tool_call_id,
      ...(approvalKind ? { approval_kind: approvalKind } : {}),
      ...(commandExecution ? { command_execution: commandExecution } : {}),
    };
    const eventSessionId = typeof data.session_id === 'string' ? data.session_id : '';
    const effectiveSessionId = expectedSessionId || envelope || eventSessionId;
    // Only trust a structured runtime_approval projection after full contract validation;
    // invalid or forged projections fall back to the raw event text and tool-call correlation.
    const validation = data.ui !== undefined && effectiveSessionId
      ? validateStructuredApprovalUi(data.ui, { sessionId: effectiveSessionId, approval: rawApproval })
      : undefined;
    const validatedProjection = validation && validation.ok && validation.kind === 'runtime_approval'
      ? validation
      : undefined;
    const genericTitle = isGenericApprovalTitle(data.title.trim());
    const nativeCommand = isNativeCommandApprovalContext({
      title: data.title,
      detail: rawDetail,
      approvalKind,
      commandExecution,
      t,
    });
    const matchToolCall = resolveApprovalDescription({
      title: data.title,
      detail: rawDetail,
      callId: data.call_id ?? data.tool_call_id,
      sessionId: effectiveSessionId,
      approvalKind,
      commandExecution,
      events: context.snapshot(),
      runId,
      t,
    }, choices);
    const description = isGatewayApprovalTitle(data.title.trim()) || nativeCommand || (genericTitle && matchToolCall.identified && matchToolCall.hasResolvedDetail)
      ? matchToolCall
      : validatedProjection
        ? resolveApprovalDescription({
          title: validatedProjection.title,
          detail: validatedProjection.detail,
          callId: data.call_id ?? data.tool_call_id,
          sessionId: effectiveSessionId,
          approvalKind,
          commandExecution,
          events: context.snapshot(),
          runId,
          t,
        }, choices)
        : matchToolCall;
    result = { run_id: runId, approval_id: data.approval_id, requested_seq: events[i].seq, title: description.title,
      detail: description.detail, expires_at: data.expires_at, options: choices,
      ui: data.ui, call_id: data.call_id ?? data.tool_call_id,
      ...(approvalKind ? { approval_kind: approvalKind } : {}),
      ...(commandExecution ? { command_execution: commandExecution } : {}),
      ...(isNativeCommandApprovalTitle(description.title) && description.identified
        ? { native_command_identified: true }
        : {}) };
  }
  return result;
}
