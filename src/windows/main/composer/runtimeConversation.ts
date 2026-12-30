import type { CueMeshClient } from '../../../api/cuemeshClient';
import { confirmDccRuntime } from '../../../api/engineOptions';
import { captureDccBinding } from '../../../lib/dccRunTarget';
import { getBuiltInRuntimeOption } from '../../../lib/runtimeCatalog';
import { currentLinkedDcc, linkedDcc } from '../../../platform/linkedDcc';
import type { WorkbenchState } from '../../../stores/useWorkbenchStore';
import type { CueMeshAgentProfile, CueMeshRuntimeEntry } from '../../../types/workbench';

type Directory = {
  agents: readonly CueMeshAgentProfile[];
  runtimes: readonly CueMeshRuntimeEntry[];
};

/** A separate, already registered agent can accept a new conversation. This
 * never changes the execution grant or the transcript of the current one. */
export function conversationTarget(
  engine: string, from: string, directory: Directory, bound: boolean,
) {
  const option = getBuiltInRuntimeOption(engine);
  if (!option || (bound && !['claude-cli', 'codex-app-server'].includes(option.protocol))) return;
  // The Personal lead may itself run Codex. Only consider an exact declared
  // protocol, even for a built-in assistant with a familiar display name.
  const ids = engine === 'claude-code'
    ? [option.agentId, 'dcc-main', 'claude-code']
    : [option.agentId];
  for (const id of ids) {
    if (id === from) continue;
    const profiles = directory.agents.filter(item => item.id === id);
    const runtimes = directory.runtimes.filter(item => item.agent_id === id);
    if (profiles.length !== 1 || runtimes.length !== 1) continue;
    const agent = profiles[0], runtime = runtimes[0], entry = runtime.entrypoints?.acp;
    if (agent.can_chat !== true || agent.available !== true || agent.enabled === false ||
        agent.available_pending || runtime.available === false ||
        (runtime.availability && runtime.availability !== 'available') ||
        entry?.configured !== true || entry.available !== true || entry.protocol !== option.protocol) continue;
    return { agentId: id, engine: option.id, protocol: option.protocol, bound };
  }
}

type Target = NonNullable<ReturnType<typeof conversationTarget>>;
type Client = Pick<CueMeshClient, 'listAgents' | 'getBaseUrl' | 'getConnectionRevision' | 'getAuthHeaders'> & {
  listRuntimes(refresh: boolean): Promise<Pick<Directory, 'runtimes'>>;
};

export function needsBoundRuntime(state: WorkbenchState) {
  const thread = state.threads.find(item => item.id === state.activeThreadId);
  return linkedDcc() !== undefined || !!state.activeBoundDccId || !!state.pendingDccRefs.length ||
    state.agentAffinities[thread?.agentId || state.activeAgentId]?.mode === 'pinned';
}

export async function openRuntimeConversation(
  target: Target, client: Client, state: () => WorkbenchState, current: () => boolean,
): Promise<boolean> {
  const panel = linkedDcc();
  const revision = client.getConnectionRevision();
  const snapshot = state();
  const from = snapshot.threads.find(item => item.id === snapshot.activeThreadId)?.agentId ||
    snapshot.activeAgentId || snapshot.leadAgentId;
  const binding = panel ?? (snapshot.activeBoundDccId
    ? captureDccBinding(snapshot.instances, snapshot.activeBoundDccId) : undefined);
  if (snapshot.activeBoundDccId && (!binding || binding.id !== snapshot.activeBoundDccId)) return false;
  const owns = () => {
    const now = state();
    if (now.activeBoundDccId !== snapshot.activeBoundDccId) return false;
    if (!panel && binding) {
      const live = captureDccBinding(now.instances, binding.id);
      if (!live || live.app !== binding.app || live.pid !== binding.pid || live.launchId !== binding.launchId) return false;
    }
    return now.cuemeshOnline && !now.pendingModelWrite && !now.runtimeChangePending &&
      !now.threads.find(item => item.id === now.activeThreadId)?.running &&
      now.activeThreadId === snapshot.activeThreadId && target.bound === needsBoundRuntime(now) &&
      revision === client.getConnectionRevision() && panel === linkedDcc() &&
      (panel === undefined || (!!panel && currentLinkedDcc(panel, client.getBaseUrl()))) && current();
  };
  if (!owns()) return false;
  const [agents, { runtimes }] = await Promise.all([client.listAgents(), client.listRuntimes(true)]);
  const candidate = conversationTarget(target.engine, from, { agents, runtimes }, target.bound);
  if (!candidate || candidate.agentId !== target.agentId || !owns()) return false;
  if (binding && !(await confirmDccRuntime(client, candidate.agentId, candidate.protocol, binding))) return false;
  if (!owns()) return false;
  const id = await state().createRuntimeThread(candidate.agentId, revision, owns);
  const thread = state().threads.find(item => item.id === id);
  return !!thread && !thread.isDraft && thread.agentId === candidate.agentId &&
    state().activeThreadId === id && revision === client.getConnectionRevision();
}
