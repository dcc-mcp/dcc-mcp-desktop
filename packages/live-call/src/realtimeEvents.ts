/**
 * Events on the Codex realtime `oai-events` data channel.
 *
 * Codex normalises the wire protocol before it reaches the client: the
 * channel carries `session.*` events, not the raw OpenAI
 * `conversation.item.*` names. Mapping the wrong names compiles fine and
 * silently shows nothing, so the exact strings are asserted in the tests.
 */

export type RealtimeUiEvent =
  | { kind: 'userCaption'; delta: string }
  | { kind: 'userFinal'; text: string }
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

/**
 * Translate one data-channel frame into something the composer can render.
 * Unknown frames return null so new server events never break the UI.
 */
export function mapRealtimeEvent(raw: unknown): RealtimeUiEvent | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const event = raw as Record<string, unknown>;
  const type = typeof event.type === 'string' ? event.type : '';

  switch (type) {
    case REALTIME_EVENT_NAMES.userTranscript: {
      const delta = stringField(event.delta);
      return delta ? { kind: 'userCaption', delta } : null;
    }

    case REALTIME_EVENT_NAMES.userTranscriptDone:
    case 'conversation.item.input_audio_transcription.completed': {
      const text = stringField(event.text) ?? stringField(event.transcript);
      return text ? { kind: 'userFinal', text } : null;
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
