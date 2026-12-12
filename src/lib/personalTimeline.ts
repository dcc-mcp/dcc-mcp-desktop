import type { ChatTurn } from '../types/workbench';

/** The API pages messages, so a page can start with the reply to the previous page's prompt. */
export function mergeTimelinePages(older: ChatTurn[], newer: ChatTurn[]): ChatTurn[] {
  const byRun = new Map<string, ChatTurn>();
  const byId = new Map<string, ChatTurn>();
  for (const turn of older) {
    byId.set(turn.id, turn);
    if (turn.runId) byRun.set(turn.runId, turn);
  }
  const replaced = new Set<ChatTurn>();
  const tail = newer.map(turn => {
    const previous = byId.get(turn.id) ?? (turn.runId ? byRun.get(turn.runId) : undefined);
    if (!previous) return turn;
    replaced.add(previous);
    if (turn.userText || !previous.userText) return turn;
    return {
      ...previous, ...turn, id: previous.id, userText: previous.userText,
      source: previous.source ?? turn.source, userPictures: previous.userPictures,
      referenceImageIds: previous.referenceImageIds, dccRefs: previous.dccRefs,
      feedRefs: previous.feedRefs, skillChips: previous.skillChips,
      imageRefs: previous.imageRefs, fileRefs: previous.fileRefs,
      replyMarkdown: turn.replyMarkdown || previous.replyMarkdown,
    };
  });
  return [...older.filter(turn => !replaced.has(turn)), ...tail];
}

/** A rolling tail refresh owns only its sequence window, not earlier pages. */
export function retainTimelinePrefix(existing: ChatTurn[], tail: ChatTurn[], earliest: number | null) {
  if (earliest == null || !tail.length) return tail;
  const prefix = existing.filter(turn => !turn.streaming && turn.seq != null && turn.seq < earliest);
  return prefix.length ? mergeTimelinePages(prefix, tail) : tail;
}
