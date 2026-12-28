import type { CueMeshPromptEvent, CueMeshRawMessage, CueMeshRunRecord } from '../api/cuemeshClient';
import type { SessionEventPosition } from './cueMeshCursor';
import type { PublishedImage } from '../vendor/conversation/images';

export interface ReplySource {
  event?: SessionEventPosition;
  attempt?: number;
  assistantMessageId?: string;
  /** Message order is independent of the session event cursor. */
  assistantMessageSeq?: number;
  /** A delta or same-ID replacement revised the original snapshot. */
  revisedInStream?: boolean;
  /** A lagging history poll must not restore a withdrawn message. */
  supersededMessageId?: string;
  promoted?: boolean;
}

export interface PublicReply {
  text: string;
  source?: ReplySource;
  images?: readonly PublishedImage[];
}

// Replace repeated message IDs in place. Legacy messages can omit their session tag.
export function sessionMessages<T extends Pick<CueMeshRawMessage, 'id' | 'session_id'>>(
  messages: readonly T[], sessionId?: string,
): T[] {
  const rows = new Map<string, T>();
  if (!Array.isArray(messages)) return [];
  for (const message of messages) {
    if (!message?.id || (sessionId && message.session_id && message.session_id !== sessionId)) continue;
    rows.set(message.id, message);
  }
  return Array.from(rows.values());
}

/** Use the same transport watermark for public content, attachments and side effects. */
export function currentReplyEvents<T extends CueMeshPromptEvent>(events: readonly T[], source?: ReplySource) {
  let cursor = source?.event?.seq ?? -1;
  let attempt = source?.attempt ?? 0;
  return events.filter(({ seq, data }) => {
    if (seq != null && (!Number.isSafeInteger(seq) || seq <= cursor)) return false;
    if (data.attempt != null && (!Number.isSafeInteger(data.attempt) || data.attempt < attempt)) return false;
    cursor = seq ?? cursor;
    attempt = data.attempt ?? attempt;
    return true;
  });
}

export function isAssistantSnapshot(event: CueMeshPromptEvent) {
  return event.event_type === 'message.created' && event.data.role === 'assistant' &&
    typeof event.data.message_id === 'string' && !!event.data.message_id;
}

/**
 * Fold already scoped CueMesh records. A message.created record identifies
 * persisted public content, it does not complete the run. Keep transport and
 * message identity separate, including when the final item is a rewrite.
 */
export function advanceReply(
  previous: PublicReply,
  events: readonly CueMeshPromptEvent[],
  history: readonly CueMeshRawMessage[] = [],
): PublicReply {
  let { text, images, source } = previous;
  for (const event of currentReplyEvents(events, source)) {
    const { id, session_id, seq, data, event_type } = event;
    const reset = event_type === 'prompt.started' ||
      (source?.attempt != null && data.attempt != null && data.attempt > source.attempt);
    source = {
      ...source,
      event: seq === undefined || seq === null ? source?.event : { id, session_id, seq },
      attempt: data.attempt ?? source?.attempt,
    };
    if (reset || event_type === 'prompt.reply.promote_to_thought') {
      if (event_type === 'prompt.reply.promote_to_thought') source.promoted = true;
      else delete source.promoted;
      if (source.assistantMessageId) source.supersededMessageId = source.assistantMessageId;
      source.assistantMessageId = undefined;
      delete source.assistantMessageSeq;
      delete source.revisedInStream;
      text = '';
      images = undefined;
    }
    if (event_type === 'prompt.delta' && typeof data.delta === 'string') {
      text += data.delta;
      if (data.delta && source.assistantMessageId) source.revisedInStream = true;
    } else if (isAssistantSnapshot(event)) {
      const owner = session_id ?? data.session_id;
      let message: CueMeshRawMessage | undefined;
      for (let index = history.length - 1; index >= 0; index--) {
        const row = history[index];
        if (row?.id !== data.message_id || (owner && row.session_id && row.session_id !== owner)) continue;
        message = row;
        break;
      }
      if (message?.role !== 'assistant' || typeof message.content !== 'string' ||
          (message.run_id && message.run_id !== data.run_id)) continue;
      text = message.content;
      const sameMessage = source.assistantMessageId === message.id;
      if (message.images !== undefined || !sameMessage) images = message.images;
      if (sameMessage) source.revisedInStream = true;
      else delete source.revisedInStream;
      source.assistantMessageId = message.id;
      source.assistantMessageSeq = message.seq ?? (sameMessage ? source.assistantMessageSeq : undefined);
      delete source.supersededMessageId;
      delete source.promoted;
    }
  }
  return { text, source, images };
}

/** A run summary can lag the last public item. Use it only without an authoritative message. */
export function finalReply(run: Pick<CueMeshRunRecord, 'status' | 'output'>, partial: string, source?: ReplySource) {
  if (source?.assistantMessageId || source?.promoted) return partial;
  return typeof run.output === 'string' && (run.status === 'completed' || run.output.length)
    ? run.output : partial;
}
