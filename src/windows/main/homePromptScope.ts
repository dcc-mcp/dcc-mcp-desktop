import { cuemeshClient } from '../../api/cuemeshClient';
import { linkedDcc } from '../../platform/linkedDcc';
import { captureDraftGuard, type WorkbenchState } from '../../stores/useWorkbenchStore';
import { normalizeProjectKey } from '../../lib/projectAliases';

/** Only subscribe to the context that can invalidate a displayed prompt card. */
export function homePromptScope(state: WorkbenchState): string {
  const thread = state.threads.find(row => row.id === state.activeThreadId);
  const panel = linkedDcc();
  const target = state.activeDccBinding;
  const instance = state.instances.find(row => row.id === (panel?.id || state.activeBoundDccId));
  return JSON.stringify([
    state.activeThreadId, state.activeAgentId, thread?.cuemeshSessionId, thread?.agentId,
    state.draftGeneration, state.liveRosterRevision, state.railView,
    normalizeProjectKey(thread?.worktreePath || thread?.projectDir || state.draftWorktreePath || state.draftProjectDir),
    thread?.gitBranch || state.draftGitBranch,
    state.activeBoundDccId, target?.id, target?.pid, target?.launchId,
    panel === null ? 'invalid-panel' : panel?.id, panel?.pid,
    instance?.online, instance?.hostPid ?? instance?.pid, instance?.launchId, instance?.dccApp,
  ]);
}

export function captureHomePromptScope(state: WorkbenchState) {
  const sameDraft = captureDraftGuard(state);
  const scope = homePromptScope(state);
  const connection = cuemeshClient.getConnectionRevision();
  return (current: WorkbenchState) => sameDraft(current) && homePromptScope(current) === scope &&
    cuemeshClient.getConnectionRevision() === connection;
}
