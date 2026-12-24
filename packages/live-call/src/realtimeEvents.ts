/**
 * Events on the Codex realtime `oai-events` data channel.
 *
 * Codex normalises the wire protocol before it reaches the client: the
 * channel carries `session.*` events, not the raw OpenAI
 * `conversation.item.*` names. Mapping the wrong names compiles fine and
 * silently shows nothing, so the exact strings are asserted in the tests.
 */

export type RealtimeUiEvent =
  | { kind: 'userCaption'; delta: string; itemKey?: string }
  | { kind: 'userFinal'; text: string; itemKey?: string; eventId?: string }
  | { kind: 'agentCaption'; delta: string }
  | { kind: 'closed'; reason: string | null }
  | { kind: 'error'; message: string };

export const REALTIME_EVENT_NAMES = {
  userTranscript: 'session.input_transcript.delta',
  userTranscriptDone: 'session.input_transcript.done',
  agentTranscript: 'session.output_transcript.delta',
  closed: 'session.closed',
  /** Client → server: hang up from inside the call. */
  closeRequest: 'session.close',
  /** Client → server: push text into the live conversation. */
  contextAppend: 'session.context.append',
} as const;

function stringField(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function transcriptItem(event: Record<string, unknown>) {
  const item = stringField(event.item_id) ?? stringField(event.itemId);
  if (!item) return undefined;
  const index = event.content_index;
  return `${item}:${typeof index === 'number' && Number.isSafeInteger(index) && index >= 0 ? index : 0}`;
}

/**
 * Translate one data-channel frame into something the composer can render.
 * Unknown frames return null so new server events never break the UI.
 */
export function mapRealtimeEvent(raw: unknown): RealtimeUiEvent | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const event = raw as Record<string, unknown>;
  const type = typeof event.type === 'string' ? event.type : '';

  switch (type) {
    case REALTIME_EVENT_NAMES.userTranscript:
    case 'conversation.item.input_audio_transcription.delta': {
      const delta = stringField(event.delta);
      if (!delta) return null;
      const itemKey = transcriptItem(event);
      return itemKey ? { kind: 'userCaption', delta, itemKey } : { kind: 'userCaption', delta };
    }

    case REALTIME_EVENT_NAMES.userTranscriptDone:
    case 'conversation.item.input_audio_transcription.completed': {
      const text = (type === REALTIME_EVENT_NAMES.userTranscriptDone
        ? stringField(event.text) ?? stringField(event.transcript)
        : stringField(event.transcript) ?? stringField(event.text))?.trim();
      if (!text || (event.final !== undefined && event.final !== true)) return null;
      const itemKey = transcriptItem(event);
      if (itemKey) return { kind: 'userFinal', text, itemKey };
      const eventId = stringField(event.event_id) ?? stringField(event.eventId);
      return eventId ? { kind: 'userFinal', text, eventId } : { kind: 'userFinal', text };
    }

    case REALTIME_EVENT_NAMES.agentTranscript: {
      const delta = stringField(event.delta);
      return delta ? { kind: 'agentCaption', delta } : null;
    }

    case REALTIME_EVENT_NAMES.closed: {
      const reason = stringField(event.reason);
      return { kind: 'closed', reason };
    }

    case 'error': {
      const error = event.error;
      const message =
        typeof error === 'string'
          ? error
          : error && typeof error === 'object'
            ? stringField((error as Record<string, unknown>).message)
            : null;
      return message ? { kind: 'error', message } : null;
    }

    default:
      return null;
  }
}

/** Captions stream as deltas; keep a bounded tail so memory stays flat. */
export function appendCaption(previous: string, delta: string, limit = 240): string {
  const next = `${previous}${delta}`;
  return next.length > limit ? next.slice(next.length - limit) : next;
}

/** The payload Codex expects when pushing text into a live call. */
export function contextAppendEvent(text: string) {
  return {
    type: REALTIME_EVENT_NAMES.contextAppend,
    channel: 'commentary',
    content: [{ type: 'input_text', text }],
  };
}

/** Standard OpenAI Realtime `conversation.item.create` frame for direct OpenAI WebRTC calls. */
export function openAiConversationItemEvent(
  text: string,
  role: 'user' | 'system' = 'system',
) {
  return {
    type: 'conversation.item.create',
    item: {
      type: 'message',
      role,
      content: [{ type: 'input_text', text }],
    },
  };
}

/** Standard OpenAI Realtime `response.create` frame to trigger immediate spoken delivery. */
export function openAiResponseCreateEvent(instructions?: string) {
  return instructions
    ? { type: 'response.create', response: { instructions } }
    : { type: 'response.create' };
}

export const closeCallEvent = () => ({ type: REALTIME_EVENT_NAMES.closeRequest });

/** The ordered realtime channel identifies responses, not individual audio packets. */
export interface PlaybackState {
  responseId: string | null;
  active: boolean;
  skipped: boolean;
}

export const initialPlayback: PlaybackState = { responseId: null, active: false, skipped: false };

export function updatePlayback(state: PlaybackState, event: Record<string, unknown>): PlaybackState {
  const id = event.response_id;
  if (typeof id !== 'string' || !id.trim()) return state;
  if (event.type === 'output_audio_buffer.started') {
    return id === state.responseId ? state : { responseId: id, active: true, skipped: false };
  }
  if (id === state.responseId && state.active &&
      (event.type === 'output_audio_buffer.stopped' || event.type === 'output_audio_buffer.cleared')) {
    return { ...state, active: false };
  }
  return state;
}
