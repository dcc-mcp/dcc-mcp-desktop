import type {
  CallEvent,
  CallPhase,
  CallState,
  TranscriptLine,
  VoiceEventPayload,
} from './types';

export const initialCallState: CallState = { phase: 'idle', message: null };

const ACTIVE: CallPhase[] = ['dialing', 'connecting', 'listening', 'speaking'];

export function isActive(phase: CallPhase): boolean {
  return ACTIVE.includes(phase);
}

/**
 * Pure transition table for the call panel. Keeping it pure means the awkward
 * cases - a hangup while dialing, an error after connected, a barge-in during
 * playback - are testable without a microphone.
 */
export function reduceCall(state: CallState, event: CallEvent): CallState {
  switch (event.type) {
    case 'dial':
      if (state.phase === 'dialing' || state.phase === 'connecting') return state;
      return { phase: 'dialing', message: null };

    case 'offer-ready':
      return state.phase === 'dialing' ? { phase: 'connecting', message: null } : state;

    case 'connected':
      // Only an answer to our own offer may connect the call.
      if (state.phase !== 'connecting') return state;
      return { phase: 'listening', message: null };

    case 'agent-speaking':
      if (state.phase !== 'listening') return state;
      return { phase: 'speaking', message: null };

    case 'speech-ended':
      if (state.phase !== 'speaking') return state;
      return { phase: 'listening', message: null };

    case 'interrupted':
      // A barge-in only matters once media is flowing.
      if (state.phase !== 'speaking' && state.phase !== 'listening') return state;
      return { phase: 'listening', message: null };

    case 'hangup':
      if (state.phase === 'idle') return state;
      return { phase: 'ended', message: null };

    case 'error':
      return { phase: 'error', message: event.message };

    default:
      return state;
  }
}

export function appendTranscript(
  lines: TranscriptLine[],
  line: TranscriptLine,
  limit = 12,
): TranscriptLine[] {
  const next = [...lines, line];
  return next.length > limit ? next.slice(next.length - limit) : next;
}

export function roleToLineRole(role: string | null | undefined): 'user' | 'agent' {
  return role === 'user' ? 'user' : 'agent';
}

export interface PanelState {
  call: CallState;
  transcript: TranscriptLine[];
  notice: string | null;
}

export const initialPanelState: PanelState = {
  call: initialCallState,
  transcript: [],
  notice: null,
};

/**
 * Fold one backend event into the panel. Kept pure so the awkward cases - a
 * spoken request, a streamed agent reply, a delegation failure - are testable
 * without a microphone or a live call.
 */
export function applyVoiceEvent(state: PanelState, payload: VoiceEventPayload): PanelState {
  switch (payload.kind) {
    case 'transcriptDelta':
      return {
        ...state,
        call: reduceCall(state.call, {
          type: payload.role === 'user' ? 'interrupted' : 'agent-speaking',
        }),
      };

    case 'transcriptDone': {
      const text = payload.text?.trim();
      const role = roleToLineRole(payload.role);
      // Spoken agent text is read back through `agentReply`, so only user
      // utterances enter the log here; otherwise every reply appears twice.
      const transcript =
        text && role === 'user'
          ? appendTranscript(state.transcript, {
              id: `${payload.sessionId}-${state.transcript.length}-u`,
              role,
              text,
            })
          : state.transcript;
      return {
        ...state,
        transcript,
        notice: null,
        call: reduceCall(state.call, { type: 'speech-ended' }),
      };
    }

    case 'agentReply': {
      const text = payload.text?.trim();
      if (!text) return state;
      return {
        ...state,
        notice: null,
        transcript: appendTranscript(state.transcript, {
          id: `${payload.sessionId}-${state.transcript.length}-a`,
          role: 'agent',
          text,
        }),
        call: reduceCall(state.call, { type: 'agent-speaking' }),
      };
    }

    case 'agentThinking':
      return { ...state, notice: 'Agent 正在处理…' };

    case 'delegationFailed':
      return { ...state, notice: payload.reason ?? '把请求交给 Agent 失败' };

    case 'closed':
      return { ...state, notice: null, call: reduceCall(state.call, { type: 'hangup' }) };

    case 'error':
      return {
        ...state,
        call: reduceCall(state.call, { type: 'error', message: payload.reason ?? '通话中断' }),
      };

    default:
      return state;
  }
}
