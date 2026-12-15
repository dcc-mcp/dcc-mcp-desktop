import { agentSkin, profileSkin } from '../lib/buddyIdentity';
import { preferActivity } from '../lib/assistantExecution';
import { useShallow } from 'zustand/react/shallow';
import { useWorkbenchStore, type WorkbenchState } from '../stores/useWorkbenchStore';
import type { AssistantAppearance, ChatTurn } from '../types/workbench';
import { AssistantAvatar } from './AssistantAvatar';

export function selectWorkbenchAppearance(
  state: WorkbenchState,
  agentId = state.leadAgentId,
  live = true,
): AssistantAppearance {
  const agent = state.cuemeshAgents.find((item) => item.id === agentId);
  const configured = typeof agent?.avatar === 'string' ? agent.avatar.trim() : undefined;
  // Built-in lead choices are local preferences. The catalog owns custom images
  // and explicit specialist avatars, including cached profiles during startup.
  const profile = profileSkin(configured);
  const personalProfile = profile === 'classic' || profile === 'fold' || profile === 'chick';
  const avatar = agentId === state.leadAgentId && personalProfile ? undefined : configured;
  const skin = agentId === state.leadAgentId ? state.skin : agentSkin(agent, state.skin);
  const identity: AssistantAppearance = { skin, avatar, state: 'idle' };
  if (!live || state.activeAgentId !== agentId) return identity;
  const thread = state.threads.find((item) => item.id === state.activeThreadId);
  if (!thread || thread.agentId !== agentId) return identity;
  return threadAppearance(state, thread, identity);
}

// A pinned personal conversation may differ from the open side thread.
export function selectPersonalAppearance(state: WorkbenchState, threadId: string) {
  const identity = selectWorkbenchAppearance(state, state.leadAgentId, false);
  const personal = state.threads.find(thread => thread.id === threadId && thread.agentId === state.leadAgentId);
  if (!personal) return identity;
  const appearance = threadAppearance(state, personal, identity);
  if ((threadId !== state.activeThreadId || state.activeAgentId !== state.leadAgentId) &&
      (appearance.state === 'mcp' || appearance.state === 'cua')) {
    return { ...identity, state: 'executing' as const };
  }
  return appearance;
}

function threadAppearance(state: WorkbenchState, thread: WorkbenchState['threads'][number], identity: AssistantAppearance): AssistantAppearance {
  const session = thread.cuemeshSessionId;
  if (!session) return identity;
  if (state.pendingApprovalsBySession[session]?.length) return { ...identity, state: 'waiting' };
  const last = thread.turns.at(-1);
  if (thread.running) {
    let activity = identity.state;
    for (const [runId, run] of state.runActivity) {
      if (run.sessionId !== session) continue;
      const owner = last?.runId === runId ? last : thread.turns.find((turn) => turn.runId === runId);
      if (owner?.streaming && !owner.errorText && owner.source?.toLowerCase() !== 'proactive') {
        activity = preferActivity(activity, run.state);
      }
    }
    if (activity !== 'idle') return { ...identity, state: activity };
  }
  if (last?.source?.toLowerCase() === 'proactive') return identity;
  const result = state.lastResult;
  if (result && result.sessionId === session && result.runId === last?.runId) {
    return { ...identity, state: result.state };
  }
  if (last?.errorText && (!last.runId || last.streaming)) return { ...identity, state: 'failed' };
  if (thread.running && last?.streaming) {
    const run = last.runId && state.runActivity.get(last.runId);
    if (run && run.sessionId === session && run.state === 'idle') return identity;
    return { ...identity, state: last.replyMarkdown ? 'speaking' : 'thinking' };
  }
  return identity;
}

/** Row indicators share the exact same session, approval and live ownership checks as the avatar. */
export function selectThreadActivity(state: WorkbenchState, thread: WorkbenchState['threads'][number]) {
  return threadAppearance(state, thread, { skin: state.skin, state: 'idle' }).state;
}

/** A message can only reflect its own run, never another lane's tool or approval. */
export function selectTurnAppearance(state: WorkbenchState, turn: ChatTurn, sessionId: string): AssistantAppearance {
  const appearance = selectWorkbenchAppearance(state, turn.agentId, false);
  if (!turn.streaming || turn.errorText || turn.source?.toLowerCase() === 'proactive') {
    return { ...appearance, state: turn.errorText ? 'failed' : 'idle' };
  }
  const active = state.threads.find(thread => thread.id === state.activeThreadId);
  const run = turn.runId && state.activeAgentId === turn.agentId && active?.running && active.cuemeshSessionId === sessionId && active.agentId === turn.agentId
    ? state.runActivity.get(turn.runId) : undefined;
  const waiting = turn.runId && state.pendingApprovalsBySession[sessionId]?.some((item) => item.run_id === turn.runId);
  const phase = waiting ? 'waiting' : run && run.sessionId === sessionId
    ? run.state : turn.replyMarkdown ? 'speaking' : 'thinking';
  return { ...appearance, state: phase };
}

export function useWorkbenchAppearance(agentId?: string, live = true) {
  return useWorkbenchStore(useShallow((state) => selectWorkbenchAppearance(state, agentId, live)));
}

export function WorkbenchAvatar({
  agentId,
  size,
  live,
  animate = false,
}: {
  agentId?: string;
  size: number;
  live?: boolean;
  animate?: boolean;
}) {
  const appearance = useWorkbenchAppearance(agentId, live);
  return <AssistantAvatar {...appearance} size={size} animate={animate} />;
}
