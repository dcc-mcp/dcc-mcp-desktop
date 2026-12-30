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
  [page]?: { promptId?: string; promptSeq?: number; replies: Fragment[] };
};

export function recordPrompt(turn: TimelineTurn) {
  turn[page] = { promptId: turn.id, promptSeq: turn.seq, replies: [] };
}

export function appendReply(turn: TimelineTurn, fragment: Fragment) {
  const data = turn[page] ??= { replies: [] };
  const old = data.replies.findIndex(reply => reply.id === fragment.id);
  if (old >= 0) {
    const replies = data.replies.slice();
    replies[old] = fragment;
    data.replies = [];
    turn.replyMarkdown = '';
    turn.replyPictures = undefined;
    for (const reply of replies) appendReply(turn, reply);
    return;
  }
  turn.replySource = { ...turn.replySource, assistantMessageId: fragment.id, assistantMessageSeq: fragment.seq };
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

export function sameTimelineOwner(previous: ChatTurn, next: ChatTurn) {
  const before = previous.inputOwner;
  const after = next.inputOwner;
  return !before || !after || (before.connection === after.connection &&
    before.sessionId === after.sessionId && before.agentId === after.agentId);
}

export function sameTimelinePrompt(previous: TimelineTurn, next: TimelineTurn) {
  const before = previous[page]?.promptId;
  const after = next[page]?.promptId;
  return previous.runId === next.runId && (!before || !after || before === after);
}

/** An empty prompt may be image-only. Only an assistant-only page inherits the previous inputs. */
export function timelineInputs(previous: TimelineTurn, next: TimelineTurn) {
  if (!next[page]?.promptId) {
    return {
      userText: previous.userText, rawUserText: previous.rawUserText, source: previous.source ?? next.source,
      userPictures: previous.userPictures, referenceImageIds: previous.referenceImageIds,
      fileRefs: previous.fileRefs, imageRefs: previous.imageRefs, inputOwner: previous.inputOwner,
      dccRefs: previous.dccRefs, feedRefs: previous.feedRefs, skillChips: previous.skillChips,
      scopedSkills: previous.scopedSkills, requiresSkillReselection: previous.requiresSkillReselection,
      threadRefs: previous.threadRefs, quotedText: previous.quotedText,
    };
  }
  const samePrompt = sameTimelinePrompt(previous, next);
  const ids = next.referenceImageIds ?? [];
  const keepImages = samePrompt && ids.length > 0 && ids.length === previous.imageRefs.length &&
    previous.imageRefs.every((image, index) => image.uploadedImageId === ids[index] &&
      image.uploadedSessionId === previous.inputOwner?.sessionId &&
      image.uploadedConnection === previous.inputOwner?.connection);
  const files = new Map(previous.fileRefs.map(file => [file.id, file]));
  return {
    userText: next.userText, rawUserText: next.rawUserText, source: next.source ?? previous.source,
    userPictures: next.userPictures, referenceImageIds: next.referenceImageIds,
    imageRefs: keepImages ? previous.imageRefs : next.imageRefs,
    fileRefs: next.fileRefs.map(file => {
      const prior = files.get(file.id);
      return samePrompt && prior && !prior.metadataOnly && prior.name === file.name &&
        prior.sizeBytes === file.sizeBytes && (prior.mimeType ?? '') === (file.mimeType ?? '') ? prior : file;
    }),
    inputOwner: samePrompt ? previous.inputOwner ?? next.inputOwner : next.inputOwner,
    dccRefs: next.dccRefs, feedRefs: next.feedRefs, skillChips: next.skillChips,
    scopedSkills: samePrompt ? previous.scopedSkills ?? next.scopedSkills : next.scopedSkills,
    requiresSkillReselection: samePrompt && previous.scopedSkills?.length ? false : next.requiresSkillReselection,
    threadRefs: samePrompt ? previous.threadRefs : undefined,
    quotedText: samePrompt ? previous.quotedText : undefined,
  };
}

/** A session cursor can advance on another lane while this message remains unchanged. */
export function timelineReply(live: TimelineTurn, persisted: TimelineTurn) {
  const source = live.replySource;
  const replies = persisted[page]?.replies;
  const item = replies?.at(-1);
  const comparable = Number.isSafeInteger(item?.seq) && Number.isSafeInteger(source?.assistantMessageSeq);
  // Legacy history can also establish order by returning both IDs on one page.
  const newer = comparable ? item.seq > source.assistantMessageSeq :
    item && item.id !== source?.assistantMessageId && replies.some(reply => reply.id === source?.assistantMessageId);
  const older = comparable && item.seq < source.assistantMessageSeq;
  // Older clients may have the message ID without its sequence or revision marker.
  const pendingSuffix = !comparable && live.streaming && source?.assistantMessageId === item?.id &&
    live.replyMarkdown.length > persisted.replyMarkdown.length && live.replyMarkdown.startsWith(persisted.replyMarkdown);
  if (!item || older || pendingSuffix || (source?.revisedInStream && !newer)) {
    return {
      ...(older ? { [page]: live[page], seq: live.seq } : {}),
      replySource: source, replyMarkdown: live.replyMarkdown, replyPictures: live.replyPictures,
    };
  }
  const replySource = { ...source, assistantMessageId: item.id, assistantMessageSeq: item.seq };
  delete replySource.revisedInStream;
  // The personal timeline can omit the media projection from session history.
  // Only the unchanged reply can inherit it. An explicit empty list clears it.
  const omitted = source?.assistantMessageId === item.id && live.replyMarkdown === persisted.replyMarkdown &&
    replies.every(reply => reply.pictures === undefined);
  if (!omitted) {
    return { replySource, replyMarkdown: persisted.replyMarkdown, replyPictures: persisted.replyPictures };
  }
  const replyPictures = live.replyPictures?.slice(0, 12);
  let nextPage: TimelineTurn[typeof page] | undefined;
  if (replyPictures?.length && persisted[page]) {
    const priorById = new Map((live[page]?.replies ?? []).map(reply => [reply.id, reply]));
    const pool = replyPictures.slice();
    const takePicture = (target: NonNullable<ChatTurn['replyPictures']>[number]) => {
      const id = target.id?.trim();
      const idx = id
        ? pool.findIndex(candidate => candidate.id?.trim() === id)
        : pool.findIndex(candidate => !candidate.id?.trim() && candidate.src === target.src);
      return idx >= 0 ? pool.splice(idx, 1)[0] : undefined;
    };
    const inheritedReplies = replies.map((reply) => {
      const prior = priorById.get(reply.id);
      if (prior?.content === reply.content && prior.pictures?.length && pool.length > 0) {
        const matched = prior.pictures.flatMap((pic) => {
          const current = takePicture(pic);
          return current ? [current] : [];
        });
        if (matched.length) return { ...reply, pictures: matched };
      }
      return reply;
    });
    if (pool.length) {
      const lastIndex = inheritedReplies.length - 1;
      const last = inheritedReplies[lastIndex];
      inheritedReplies[lastIndex] = {
        ...last,
        pictures: last.pictures?.length ? [...last.pictures, ...pool] : pool,
      };
    }
    nextPage = { ...persisted[page], replies: inheritedReplies };
  }
  return {
    ...(nextPage ? { [page]: nextPage } : {}),
    replySource,
    replyMarkdown: persisted.replyMarkdown,
    replyPictures,
  };
}

/** Keep the stream's live text and identity while advancing the persisted window. */
export function updateLiveHistory(live: TimelineTurn, persisted: TimelineTurn): TimelineTurn {
  if (!sameTimelineOwner(live, persisted)) return persisted;
  if (live === persisted || (live.replySource?.supersededMessageId &&
      live.replySource.supersededMessageId === persisted.replySource?.assistantMessageId)) return live;
  return {
    ...live,
    ...timelineInputs(live, persisted),
    [page]: persisted[page] ?? live[page],
    seq: persisted.seq ?? live.seq,
    source: persisted.source || live.source,
    ...timelineReply(live, persisted),
  };
}

function join(previous: TimelineTurn, next: TimelineTurn): TimelineTurn {
  if (!sameTimelineOwner(previous, next)) return next;
  const older = previous[page];
  const newer = next[page];
  const merged = { ...previous, ...next };
  if (!newer?.promptId && !next.userText && (previous.userText || older)) {
    Object.assign(merged, {
      id: previous.id, userText: previous.userText, timestamp: previous.timestamp,
      source: previous.source ?? next.source, userPictures: previous.userPictures,
      referenceImageIds: previous.referenceImageIds, dccRefs: previous.dccRefs,
      feedRefs: previous.feedRefs, skillChips: previous.skillChips,
      scopedSkills: previous.scopedSkills, requiresSkillReselection: previous.requiresSkillReselection,
      imageRefs: previous.imageRefs, fileRefs: previous.fileRefs,
    });
  }
  if (!older || !newer) {
    if (!next.replySource?.revisedInStream) merged.replyMarkdown ||= previous.replyMarkdown;
    return merged;
  }

  // Map replacement keeps the original message position on overlapping pages.
  const fragments = new Map(older.replies.map(reply => [reply.id, reply]));
  for (const reply of newer.replies) fragments.set(reply.id, reply);
  merged[page] = {
    promptId: newer.promptId ?? older.promptId, promptSeq: newer.promptSeq ?? older.promptSeq, replies: [],
  };
  merged.replyMarkdown = '';
  merged.replyPictures = undefined;
  for (const reply of fragments.values()) appendReply(merged, reply);
  if (next.replySource?.revisedInStream) {
    // An older page may still contain the fragment that this revision replaced.
    merged.replySource = next.replySource;
    merged.replyMarkdown = next.replyMarkdown;
    merged.replyPictures = next.replyPictures;
  } else if (next.streaming && next.replyMarkdown) merged.replyMarkdown = next.replyMarkdown;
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
        [page]: { promptId: data.promptId, promptSeq: data.promptSeq, replies: [] },
      };
      for (const reply of data.replies) {
        if (reply.seq != null && reply.seq < earliest) appendReply(partial, reply);
      }
      prefix.push(partial);
    }
  }
  return prefix.length ? mergeTimelinePages(prefix, tail) : tail;
}
