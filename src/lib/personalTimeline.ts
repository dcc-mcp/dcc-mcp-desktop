import type { ChatTurn } from '../types/workbench';

// Keep only the public projection of each message. Symbols survive immutable
// turn updates but are never included in JSON or sent back to the host.
const page = Symbol('timeline messages');
type Fragment = {
  id: string;
  seq?: number;
  content: string;
  pictures?: ChatTurn['replyPictures'];
};
type TimelineTurn = ChatTurn & {
  [page]?: { promptSeq?: number; replies: Fragment[] };
};

export function recordPrompt(turn: TimelineTurn) {
  turn[page] = { promptSeq: turn.seq, replies: [] };
}

export function appendReply(turn: TimelineTurn, fragment: Fragment) {
  const data = turn[page] ??= { replies: [] };
  // Do not retain hidden image payloads beyond the per-turn gallery limit.
  const pictures = fragment.pictures?.slice(0, 12 - (turn.replyPictures?.length ?? 0));
  data.replies.push({ ...fragment, pictures });
  turn.seq = fragment.seq ?? turn.seq;
  turn.replyMarkdown = turn.replyMarkdown
    ? turn.replyMarkdown + '\n\n' + fragment.content
    : fragment.content;
  if (pictures?.length) {
    turn.replyPictures = [...(turn.replyPictures ?? []), ...pictures];
  }
}

export function hasPersistedReply(turn: TimelineTurn) {
  return Boolean(turn[page]?.replies.length);
}

/** Keep the stream's live text and identity while advancing the persisted window. */
export function updateLiveHistory(live: TimelineTurn, persisted: TimelineTurn): TimelineTurn {
  if (live === persisted) return live;
  return {
    ...live,
    [page]: persisted[page] ?? live[page],
    seq: persisted.seq ?? live.seq,
    source: persisted.source || live.source,
    replyPictures: persisted.replyPictures ?? live.replyPictures,
  };
}

function join(previous: TimelineTurn, next: TimelineTurn): TimelineTurn {
  const older = previous[page];
  const newer = next[page];
  const merged = { ...previous, ...next };
  if (!next.userText && (previous.userText || older)) {
    Object.assign(merged, {
      id: previous.id, userText: previous.userText, timestamp: previous.timestamp,
      source: previous.source ?? next.source, userPictures: previous.userPictures,
      referenceImageIds: previous.referenceImageIds, dccRefs: previous.dccRefs,
      feedRefs: previous.feedRefs, skillChips: previous.skillChips,
      imageRefs: previous.imageRefs, fileRefs: previous.fileRefs,
    });
  }
  if (!older || !newer) {
    merged.replyMarkdown ||= previous.replyMarkdown;
    return merged;
  }

  // Map replacement keeps the original message position on overlapping pages.
  const fragments = new Map(older.replies.map(reply => [reply.id, reply]));
  for (const reply of newer.replies) fragments.set(reply.id, reply);
  merged[page] = { promptSeq: older.promptSeq ?? newer.promptSeq, replies: [] };
  merged.replyMarkdown = '';
  merged.replyPictures = undefined;
  for (const reply of fragments.values()) appendReply(merged, reply);
  if (next.streaming && next.replyMarkdown) merged.replyMarkdown = next.replyMarkdown;
  return merged;
}

/** The API pages messages. A later page may contain replies in any run order. */
export function mergeTimelinePages(older: ChatTurn[], newer: ChatTurn[]): ChatTurn[] {
  const result = older.slice();
  const byId = new Map(older.map((turn, index) => [turn.id, index]));
  const byRun = new Map<string, number>();
  older.forEach((turn, index) => {
    if (turn.runId) byRun.set(turn.runId, index);
  });
  for (const turn of newer) {
    const index = byId.get(turn.id) ?? (turn.runId ? byRun.get(turn.runId) : undefined);
    if (index == null) result.push(turn);
    else result[index] = join(result[index], turn);
  }
  return result;
}

/** Preserve the portion before the rolling window, even for a split run. */
export function retainTimelinePrefix(existing: ChatTurn[], tail: ChatTurn[], earliest: number | null) {
  if (earliest == null || !tail.length) return tail;
  const prefix: ChatTurn[] = [];
  for (const turn of existing as TimelineTurn[]) {
    const data = turn[page];
    if (turn.seq == null) continue;
    if (turn.seq < earliest) {
      prefix.push(turn);
    } else if (data && (data.promptSeq ?? data.replies[0]?.seq) < earliest) {
      const partial: TimelineTurn = {
        ...turn, seq: data.promptSeq, replyMarkdown: '', replyPictures: undefined,
        [page]: { promptSeq: data.promptSeq, replies: [] },
      };
      for (const reply of data.replies) {
        if (reply.seq != null && reply.seq < earliest) appendReply(partial, reply);
      }
      prefix.push(partial);
    }
  }
  return prefix.length ? mergeTimelinePages(prefix, tail) : tail;
}
