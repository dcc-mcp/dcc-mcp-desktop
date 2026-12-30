import { cuemeshClient } from '../api/cuemeshClient';
import { sessionChoiceId, type ChoiceKind } from '../api/sessionModelChoice';
import { SessionSwitchQueue } from '../api/sessionSwitchQueue';
import type { SessionPolicyScope } from '../api/sessionPolicy';
import type { WorkbenchState } from './useWorkbenchStore';

const watched = new Map<string, SessionPolicyScope>();
export const nextChoices = new SessionSwitchQueue();

/** Only a locally observed ordinary run can release an in-memory model change. */
export function watchChoiceBoundary(owner: SessionPolicyScope, runId: string) {
  const scope = Object.freeze({ ...owner });
  watched.set(runId, scope);
  return () => {
    if (watched.get(runId) !== scope) return;
    watched.delete(runId);
    return nextChoices.take(scope, runId);
  };
}

export function nextChoiceScope(state: WorkbenchState) {
  const thread = state.threads.find(item => item.id === state.activeThreadId);
  const runId = thread?.activeRunId;
  const scope = runId && watched.get(runId);
  if (!runId || !scope || !thread.running || thread.isDraft || thread.runReview ||
      state.pendingApprovalsBySession[scope.sessionId]?.length || state.activeBoundDccId ||
      state.runtimeChangePending || state.pendingModelWrite || !state.cuemeshOnline ||
      !state.modelCatalog.sessionManaged || state.modelCatalog.unconfirmed || state.modelCatalog.refreshing ||
      state.activeAgentId !== scope.agentId || thread.agentId !== scope.agentId ||
      thread.cuemeshSessionId !== scope.sessionId || scope.connectionRevision !== cuemeshClient.getConnectionRevision() ||
      !cuemeshClient.isCurrentModelCatalog(state.modelCatalog, scope.agentId, scope.sessionId)) return;
  return { ...scope, runId };
}

export function stageChoice(state: WorkbenchState, runId: string, kind: ChoiceKind, value: string) {
  const owner = nextChoiceScope(state);
  const catalog = state.modelCatalog;
  if (!owner || owner.runId !== runId || !sessionChoiceId(catalog, kind, value) ||
      value === (kind === 'model' ? catalog.currentModel : catalog.currentEffort)) return;
  return nextChoices.stage(owner, runId, kind, value, catalog.currentModel, catalog.currentEffort || null);
}

export function currentChoice(scope: SessionPolicyScope, runId?: string) {
  const item = nextChoices.get(scope);
  return item && item.runId === runId ? item : undefined;
}
