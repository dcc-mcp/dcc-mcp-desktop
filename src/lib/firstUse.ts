import type { ChatTurn, DccRunIntent, WorkbenchThread } from '../types/workbench';
import type { WorkbenchState } from '../stores/useWorkbenchStore';
import { assistantReadiness } from './assistantReadiness';
import { captureDccRun, resolveDccRun } from './dccRunTarget';

export const firstUseTopics = ['assistant', 'dcc', 'browser', 'magpie', 'composer'] as const;
export type FirstUseTopic = typeof firstUseTopics[number];

export function completedReply(turn: Pick<ChatTurn, 'kind' | 'userText' | 'streaming' | 'errorText' | 'interrupted' | 'replyMarkdown' | 'replyPictures'>) {
  return turn.kind !== 'fresh-start' && !turn.streaming && !turn.interrupted && !turn.errorText &&
    !!turn.userText?.trim() && (!!turn.replyMarkdown?.trim() || !!turn.replyPictures?.length);
}

export const FIRST_TASK_PROMPT_MARKER = '[dcc-buddy-first-task]';

export function isFirstTaskPrompt(text: string): boolean {
  return text.trimStart().startsWith(FIRST_TASK_PROMPT_MARKER + ' ');
}


/** A reply is a conversation milestone, not proof of a DCC scene operation. */
export function firstTaskReplyReceived(threads: readonly WorkbenchThread[]) {
  return threads.some(thread => thread.turns.some(turn =>
    isFirstTaskPrompt(turn.userText) && completedReply(turn)));
}

type FirstTaskState = Pick<WorkbenchState, 'preferredAssistantId' | 'activeAgentId' |
  'activeThreadId' | 'threads' | 'instances' | 'activeBoundDccId' | 'activeDccBinding' | 'cuemeshAgents' |
  'cuemeshRuntimes' | 'assistantInventory' | 'detectedAgents' | 'cuemeshOnline'>;

export function firstTaskAdmission(state: FirstTaskState):
  { ready: true; intent: DccRunIntent } | { ready: false; step: 2 | 3 } {
  const chosen = state.preferredAssistantId;
  const thread = state.threads.find(row => row.id === state.activeThreadId);
  if (!chosen || thread?.running || (thread?.agentId ?? state.activeAgentId) !== chosen ||
      !assistantReadiness({
        agents: state.cuemeshAgents, runtimes: state.cuemeshRuntimes,
        inventory: state.assistantInventory ?? undefined, detected: state.detectedAgents,
        online: state.cuemeshOnline, preferredId: chosen,
      }).choices.some(choice => choice.agent.id === chosen)) return { ready: false, step: 3 };

  const online = state.instances.filter(row => row.online);
  const selected = state.activeBoundDccId || (online.length === 1 ? online[0].id : null);
  if (!selected) return { ready: false, step: 2 };
  const intent = captureDccRun({
    instances: state.instances, activeBoundDccId: selected,
    activeDccBinding: state.activeBoundDccId ? state.activeDccBinding : undefined,
    pendingDccRefs: [], pendingDccBindings: {},
  }, 'desktop');
  if (intent.target?.kind !== 'instance' || resolveDccRun(intent, state.instances).kind !== 'online') {
    return { ready: false, step: 2 };
  }
  return { ready: true, intent };
}

export function wizardProgress(step: unknown) {
  return typeof step === 'number' && Number.isInteger(step) && step >= 1 && step <= 4 ? step : 1;
}
