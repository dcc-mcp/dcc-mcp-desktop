import type { CueMeshClient } from '../../../api/cuemeshClient';
import { confirmDccRuntime } from '../../../api/engineOptions';
import { captureDccBinding } from '../../../lib/dccRunTarget';
import { getBuiltInRuntimeOption } from '../../../lib/runtimeCatalog';
import { currentLinkedDcc, linkedDcc } from '../../../platform/linkedDcc';
import type { WorkbenchState } from '../../../stores/useWorkbenchStore';
import type { CueMeshAgentProfile, CueMeshRuntimeEntry, ModelOptionItem, WorkbenchThread } from '../../../types/workbench';
import { engineOwner, ownerKey, type EngineOwner } from '../../../stores/engineSelection';
import { validSessionIndex } from '../../../stores/projectThread';
import { readRuntimeDirectory, runtimeAgentIds } from './runtimeDiscovery';

type Directory = {
  agents: readonly CueMeshAgentProfile[];
  runtimes: readonly CueMeshRuntimeEntry[];
};

/** A separate, already registered agent can accept a new conversation. This
 * never changes the execution grant or the transcript of the current one. */
export function conversationTarget(
  engine: string, from: string, directory: Directory, bound: boolean, preferredId?: string,
) {
  const option = getBuiltInRuntimeOption(engine);
  if (!option || (bound && !['claude-cli', 'codex-app-server'].includes(option.protocol))) return;
  // The Personal lead may itself run Codex. Only consider an exact declared
  // protocol, even for a built-in assistant with a familiar display name.
  for (const id of runtimeAgentIds(engine)) {
    if (preferredId && id !== preferredId) continue;
    const protocol = engine === 'workbuddy' && id !== option.agentId ? 'acp' : option.protocol;
    if (id === from) continue;
    const profiles = directory.agents.filter(item => item.id === id);
    const runtimes = directory.runtimes.filter(item => item.agent_id === id);
    if (profiles.length !== 1 || runtimes.length !== 1) continue;
    const agent = profiles[0], runtime = runtimes[0], entry = runtime.entrypoints?.acp;
    if (agent.can_chat !== true || agent.available !== true || agent.enabled === false ||
        agent.available_pending || runtime.available === false || runtime.access_mode === 'disabled' ||
        (runtime.availability && runtime.availability !== 'available') ||
        entry?.configured !== true || entry.available !== true || entry.protocol !== protocol) continue;
    if (engine === 'workbuddy' && protocol === 'acp' &&
        (entry.transport !== 'command' || runtime.type !== 'workbuddy')) continue;
    return { agentId: id, engine: option.id, protocol, bound };
  }
}

type Target = NonNullable<ReturnType<typeof conversationTarget>>;
type Client = Pick<CueMeshClient, 'listAgents' | 'getBaseUrl' | 'getConnectionRevision' | 'getAuthHeaders' |
  'getSessionMeta' | 'getDisplayAccountScope'> & {
  listRuntimes(refresh: boolean, signal?: AbortSignal, onlyAgent?: string): Promise<Pick<Directory, 'runtimes'>>;
};

// Only return to a conversation paired by an explicit switch on this connection.
// Never guess from the most recent chat, a display name, or a matching model.
const peers = new Map<string, EngineOwner>();
function peerKey(source: EngineOwner, agent: string) {
  return JSON.stringify([ownerKey(source), agent]);
}

function link(source: EngineOwner, destination: EngineOwner) {
  const key = peerKey(source, destination.agentId);
  peers.delete(key);
  peers.set(key, destination);
  if (peers.size > 64) peers.delete(peers.keys().next().value!);
}

export function pairedAgentId(owner: EngineOwner, engine: string) {
  if (!owner.sessionId) return;
  return runtimeAgentIds(engine).find(id => peers.has(peerKey(owner, id)));
}

export function runtimePeer(owner: EngineOwner, target: Target) {
  return !target.bound && owner.sessionId ? peers.get(peerKey(owner, target.agentId)) : undefined;
}

export function resumableThread(thread: WorkbenchThread, agentId: string) {
  return thread.agentId === agentId && !!thread.cuemeshSessionId && !thread.isDraft &&
    !thread.personalPlaceholder && !thread.boundDccId && !thread.scheduledJobId && !thread.sourceChannel &&
    !thread.importSource && thread.threadKind !== 'voice' && !('archived' in thread && thread.archived);
}

/** A server ID or an unsent draft is not evidence of conversation history. */
export function beforeFirstTurn(thread: WorkbenchThread | undefined): boolean {
  return !thread?.turns.length && !thread?.running && !thread?.activeRunId &&
    !thread?.runReview && !thread?.sourceChannel && !thread?.scheduledJobId && !thread?.dispatchedFromThreadId &&
    !thread?.importSource && !thread?.forkedFrom && thread?.threadKind !== 'voice' &&
    (!thread || thread.isDraft === true || thread.historyLoaded === true);
}

export function runtimeBusy(state: WorkbenchState, threadId = state.activeThreadId) {
  const thread = state.threads.find(row => row.id === threadId);
  return !!(thread?.running || thread?.activeRunId || thread?.runReview ||
    (thread && state.pendingApprovalsBySession[thread.cuemeshSessionId]?.length));
}

export function needsBoundRuntime(state: WorkbenchState) {
  const thread = state.threads.find(item => item.id === state.activeThreadId);
  return linkedDcc() !== undefined || !!state.activeBoundDccId || !!state.pendingDccRefs.length ||
    state.agentAffinities[thread?.agentId || state.activeAgentId]?.mode === 'pinned';
}

export async function openRuntimeConversation(
  target: Target, client: Client, state: () => WorkbenchState, current: () => boolean,
  selection: { resume?: EngineOwner; copyText?: boolean; newChat?: boolean; keepDraft?: boolean; model?: ModelOptionItem } = {},
): Promise<EngineOwner | false> {
  const { resume: previous, copyText } = selection;
  const panel = linkedDcc();
  const revision = client.getConnectionRevision();
  const snapshot = state();
  const sourceThread = snapshot.threads.find(item => item.id === snapshot.activeThreadId);
  const from = sourceThread?.agentId || snapshot.activeAgentId || snapshot.leadAgentId;
  const source = engineOwner(sourceThread, from, revision);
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
    const live = now.threads.find(row => row.id === now.activeThreadId);
    if (selection.keepDraft && (previous || !beforeFirstTurn(live) || now.pendingFiles !== snapshot.pendingFiles ||
        now.pendingImages !== snapshot.pendingImages || now.composerVoiceMeta !== snapshot.composerVoiceMeta)) return false;
    return now.cuemeshOnline && !now.pendingModelWrite && !now.runtimeChangePending &&
      !runtimeBusy(now) && now.activeAgentId === snapshot.activeAgentId &&
      now.draftGeneration === snapshot.draftGeneration && now.composerText === snapshot.composerText &&
      ownerKey(engineOwner(live, from, revision)) === ownerKey(source) &&
      now.activeThreadId === snapshot.activeThreadId && target.bound === needsBoundRuntime(now) &&
      revision === client.getConnectionRevision() && panel === linkedDcc() &&
      (panel === undefined || (!!panel && currentLinkedDcc(panel, client.getBaseUrl()))) && current();
  };
  if (!owns()) return false;
  const directory = await readRuntimeDirectory({
    listAgents: signal => client.listAgents(signal, target.agentId),
    listRuntimes: (refresh, signal) => client.listRuntimes(refresh, signal, target.agentId),
  }, [target.agentId], owns);
  if (!directory || !owns()) return false;
  const candidate = conversationTarget(target.engine, from, {
    agents: directory.agents, runtimes: directory.inventory.runtimes,
  }, target.bound, target.agentId);
  if (!candidate || candidate.protocol !== target.protocol || !owns()) return false;
  if (binding && !(await confirmDccRuntime(client, candidate.agentId, candidate.protocol, binding))) return false;
  if (!owns()) return false;
  let id: string | null;
  if (previous) {
    if (target.bound || !previous.sessionId || previous.connection !== revision ||
        previous.agentId !== candidate.agentId || selection.newChat) return false;
    const findTarget = () => state().threads.find(row => row.id === previous.threadId &&
      resumableThread(row, candidate.agentId) && !runtimeBusy(state(), row.id) &&
      ownerKey(engineOwner(row, row.agentId, revision)) === ownerKey(previous));
    if (!findTarget()) return false;
    const session = await client.getSessionMeta(previous.sessionId);
    if (!owns() || session.id !== previous.sessionId || session.agent_id !== candidate.agentId ||
        session.status !== 'open' || session.archived || session.source || session.external_id ||
        (session.thread_kind && session.thread_kind !== 'chat') ||
        !(await validSessionIndex([session], client, revision)) || !owns() || !findTarget()) return false;
    id = previous.threadId;
    await state().selectThread(id, { focusComposer: true, ...(selection.model && { pendingModel: selection.model }) });
  } else {
    // A first-turn handoff cannot implicitly create a second copy of a paired chat.
    if ((!selection.newChat || selection.keepDraft) && runtimePeer(source, candidate)) return false;
    const keepDraft = !!selection.keepDraft && !target.bound;
    id = keepDraft || selection.model
      ? await state().createRuntimeThread(candidate.agentId, revision, owns, { keepDraft, model: selection.model })
      : await state().createRuntimeThread(candidate.agentId, revision, owns);
  }
  const thread = state().threads.find(item => item.id === id);
  if (!thread || thread.isDraft || thread.agentId !== candidate.agentId || state().activeAgentId !== candidate.agentId ||
      state().activeThreadId !== id || revision !== client.getConnectionRevision()) return false;
  if (previous && (state().activeAgentId !== candidate.agentId ||
      ownerKey(engineOwner(thread, thread.agentId, revision)) !== ownerKey(previous))) return false;
  if (!previous && copyText && !target.bound && snapshot.composerText && !state().composerText &&
      state().activeAgentId === candidate.agentId && !thread.turns.length && !runtimeBusy(state(), thread.id)) {
    state().setComposerText(snapshot.composerText);
  }
  if (!target.bound && source.sessionId && sourceThread && resumableThread(sourceThread, from)) {
    const destination = engineOwner(thread, thread.agentId, revision);
    link(source, destination);
    link(destination, source);
  }
  return engineOwner(thread, thread.agentId, revision);
}
