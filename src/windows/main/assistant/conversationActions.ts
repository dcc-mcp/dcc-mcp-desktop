import { flushSync } from 'react-dom';
import { describeReview, type AccessReviewStatus } from '../../../api/accessReview';
import { cuemeshClient } from '../../../api/cuemeshClient';
import { bindCueMeshConnection } from '../../../api/cuemeshNextClient';
import { SessionPolicyError, inspectSessionReview, type SessionPolicyScope } from '../../../api/sessionPolicy';
import type { ClientSurfaceActionEvent } from '../../../api/surfaceBridgeClient';
import { conversationDisplayRequest, renderedConversation } from '../../../lib/conversationDisplay';
import { isDraftThreadId } from '../../../lib/threadLifecycle';
import { resolveCueMeshOrigin } from '../../../platform/platformAdapter';
import { accessReviewStatus, workbenchAccessBlock } from '../../../stores/foregroundPolicy';
import { sessionPolicyScope, sameSessionPolicyScope, useSessionPolicyStore } from '../../../stores/sessionPolicy';
import { logTelemetry } from '../../../lib/telemetryLogger';
import { readSavedConversationDisplay, useWorkbenchStore, type WorkbenchState } from '../../../stores/useWorkbenchStore';
import { retryActivityHistory } from '../useThreadActivity';
import { sameCredentials } from './scope';
import type { ScopedResult } from './scopedActions';

export function boundConversation(state: WorkbenchState) {
  if (state.railView !== 'home' || !state.cuemeshOnline || state.bootstrapPhase !== 'ready' ||
      state.liveRosterRevision !== cuemeshClient.getConnectionRevision()) return null;
  const active = state.threads.find(thread => thread.id === state.activeThreadId);
  if (!active || active.isDraft || isDraftThreadId(active.id) || !active.cuemeshSessionId ||
      active.agentId !== (state.activeAgentId || state.leadAgentId) ||
      state.threads.some(row => row !== active && row.cuemeshSessionId === active.cuemeshSessionId)) return null;
  return sessionPolicyScope(active.cuemeshSessionId, active.agentId);
}

export function conversationSnapshot(state: WorkbenchState, review?: AccessReviewStatus) {
  const thread = state.threads.find(row => row.id === state.activeThreadId);
  const scope = sessionPolicyScope(thread?.cuemeshSessionId, thread?.agentId);
  const display = state.reasoningDisplayMode;
  return {
    display,
    explicit: state.reasoningDisplayModeExplicit,
    persisted: readSavedConversationDisplay() === display,
    render: renderedConversation(thread?.cuemeshSessionId, display),
    fullAccess: review ?? accessReviewStatus(scope, !!thread?.running),
  };
}

// A background inspection can explain a public policy. It must never mint
// a private selection, replace operator consent or bring a window forward.
async function inspectAccess(scope: SessionPolicyScope, current: () => boolean): Promise<AccessReviewStatus> {
  try {
    const policy = await cuemeshClient.getSessionPolicy(scope);
    const reason = await inspectSessionReview(cuemeshClient, scope, policy, current);
    if (reason) return describeReview(reason);
    const selected = useSessionPolicyStore.getState().state;
    if (sameSessionPolicyScope(selected.scope, scope)) {
      if (selected.policy && (selected.policy.provider !== policy.provider || selected.policy.account_id !== policy.account_id ||
          selected.policy.revision !== policy.revision)) return describeReview('stale');
      return accessReviewStatus(scope);
    }
    return describeReview(workbenchAccessBlock(scope));
  } catch (error) {
    if (error instanceof SessionPolicyError) {
      if (error.code === 'forbidden') return describeReview('readOnly');
      if (error.code === 'legacy' || error.code === 'unsupported') return describeReview('provider');
      if (error.code === 'stale' || error.code === 'conflict') return describeReview('stale');
    }
    return describeReview('readFailed');
  }
}

function fail(error: string): ScopedResult {
  if (error === 'display_persistence_failed' || error === 'display_not_applied' || error === 'not_rendered') {
    logTelemetry({ category: 'ui', action: 'render.failed', ok: false, meta: { code: error } });
  }
  return { ok: false, error };
}

async function settleHistory(scope: SessionPolicyScope, current: () => boolean) {
  const renderState = () => renderedConversation(scope.sessionId, useWorkbenchStore.getState().reasoningDisplayMode).state;
  if (renderState() === 'unavailable' && current()) {
    flushSync(() => retryActivityHistory());
  }
  const pending = () => current() && renderState() === 'pending';
  if (!pending() || typeof MutationObserver === 'undefined') return;
  // A hidden transcript does not fetch history until it becomes visible.
  await new Promise<void>(resolve => {
    const finish = () => {
      observer.disconnect();
      clearTimeout(timer);
      resolve();
    };
    const observer = new MutationObserver(() => { if (!pending()) finish(); });
    const timer = setTimeout(finish, 1800);
    observer.observe(document.body, { subtree: true, childList: true, attributes: true,
      attributeFilter: ['data-conversation-display', 'data-activity-history'] });
    if (!pending()) finish();
  });
}

/** Applies only to an authenticated, uniquely targeted active chat. */
export async function conversationAction(
  event: ClientSurfaceActionEvent, clientId: string, connected: () => boolean,
): Promise<ScopedResult> {
  const request = conversationDisplayRequest(event.action, event.params);
  if (!request) return fail('invalid_params');
  const initial = useWorkbenchStore.getState();
  const scope = boundConversation(initial);
  const activeRun = initial.threads.find(row => row.id === initial.activeThreadId)?.activeRunId;
  if (!scope || !clientId || event.targetClientId !== clientId || !event.runId ||
      (activeRun && activeRun !== event.runId) ||
      event.agentId !== scope.agentId || event.sessionId !== scope.sessionId ||
      cuemeshClient.getBaseUrl() !== resolveCueMeshOrigin() || !sameCredentials()) return fail('denied');
  const bound = bindCueMeshConnection();
  let invalidated = false;
  const current = () => {
    const state = useWorkbenchStore.getState();
    const live = boundConversation(state);
    const age = Date.now() - Date.parse(event.createdAt);
    return !invalidated && Number.isFinite(age) && age >= -5000 && age < 6000 &&
      connected() && bound() && sameCredentials() && state.activeThreadId === initial.activeThreadId &&
      live?.connectionRevision === scope.connectionRevision &&
      live.agentId === scope.agentId && live.sessionId === scope.sessionId;
  };
  if (!current()) return fail('stale');
  const stop = useWorkbenchStore.subscribe(state => {
    const thread = state.threads.find(row => row.id === initial.activeThreadId);
    if (state.activeThreadId !== initial.activeThreadId || state.activeAgentId !== initial.activeAgentId ||
        state.liveRosterRevision !== scope.connectionRevision || state.railView !== 'home' || !state.cuemeshOnline ||
        thread?.cuemeshSessionId !== scope.sessionId || thread.agentId !== scope.agentId ||
        (activeRun && thread.activeRunId !== activeRun) ||
        (thread.activeRunId && thread.activeRunId !== event.runId)) invalidated = true;
  });
  try {
    // The service accepts a receipt for six seconds. Do no work that can
    // mutate settings after the read budget expires.
    const deadline = AbortSignal.timeout(2500);
    const [account, session, review] = await Promise.race([
      Promise.all([cuemeshClient.getDisplayAccountScope(), cuemeshClient.getSessionMeta(scope.sessionId, deadline),
        inspectAccess(scope, () => current() && !deadline.aborted)]),
      new Promise<never>((_, reject) => deadline.addEventListener('abort', () => reject(deadline.reason), { once: true })),
    ]);
    if (!current()) return fail('stale');
    if (!account?.account || account.revision !== scope.connectionRevision || session.id !== scope.sessionId ||
        session.agent_id !== scope.agentId || session.status !== 'open' || session.archived) return fail('denied');
    const state = useWorkbenchStore.getState();
    if (request.kind === 'write') {
      if (state.reasoningDisplayMode !== request.expected || initial.reasoningDisplayMode !== request.expected) {
        return fail('display_conflict');
      }
      const before = renderedConversation(scope.sessionId, request.expected);
      if (before.state === 'not_mounted' || before.state === 'mismatch') return fail('not_rendered');
      flushSync(() => state.setReasoningDisplayMode(request.display, { requirePersistence: true }));
      if (readSavedConversationDisplay() !== request.display) return fail('display_persistence_failed');
      await settleHistory(scope, current);
      if (!current()) return fail('stale');
    }
    const currentReview = review.state === 'needs_local_review' || review.state === 'confirmed'
      ? (() => {
          const block = workbenchAccessBlock(scope);
          return block ? describeReview(block) : review;
        })()
      : review;
    const result = conversationSnapshot(useWorkbenchStore.getState(), currentReview);
    if (request.kind === 'write') {
      if (!result.persisted || !result.explicit) return fail('display_persistence_failed');
      if (result.display !== request.display || result.render.state !== 'applied') return fail('display_not_applied');
    }
    return { ok: true, result };
  } catch {
    return fail(current() ? 'unavailable' : 'stale');
  } finally {
    invalidated = true;
    stop();
  }
}
