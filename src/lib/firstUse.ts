import type { ChatTurn } from '../types/workbench';

export const firstUseTopics = ['assistant', 'dcc', 'browser', 'magpie', 'composer'] as const;
export type FirstUseTopic = typeof firstUseTopics[number];

export function completedReply(turn: Pick<ChatTurn, 'kind' | 'userText' | 'streaming' | 'errorText' | 'interrupted' | 'replyMarkdown' | 'replyPictures'>) {
  return turn.kind !== 'fresh-start' && !turn.streaming && !turn.interrupted && !turn.errorText &&
    !!turn.userText?.trim() && (!!turn.replyMarkdown?.trim() || !!turn.replyPictures?.length);
}

export const FIRST_TASK_PROMPT_MARKER = '[dcc-buddy-first-task]';

export function isFirstTaskPrompt(text: string): boolean {
  return text.includes(FIRST_TASK_PROMPT_MARKER);
}

export function wizardProgress(step: unknown) {
  return typeof step === 'number' && Number.isInteger(step) && step >= 1 && step <= 4 ? step : 1;
}
