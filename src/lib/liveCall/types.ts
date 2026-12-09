export type CallPhase =
  | 'idle'
  | 'dialing'
  | 'connecting'
  | 'listening'
  | 'speaking'
  | 'ended'
  | 'error';

export type CallEvent =
  | { type: 'dial' }
  | { type: 'offer-ready' }
  | { type: 'connected' }
  | { type: 'agent-speaking' }
  | { type: 'speech-ended' }
  | { type: 'interrupted' }
  | { type: 'hangup' }
  | { type: 'error'; message: string };

export interface CallState {
  phase: CallPhase;
  message: string | null;
}

export interface TranscriptLine {
  id: string;
  role: 'user' | 'agent';
  text: string;
}

export interface VoiceEventPayload {
  sessionId: string;
  kind: 'transcriptDelta' | 'transcriptDone' | 'closed' | 'error' | 'started' | string;
  role?: string | null;
  text?: string | null;
  reason?: string | null;
}

export interface VoiceCapabilities {
  provider: string;
  available: boolean;
  detail: string;
  activeSessions: number;
}

export interface VoiceStartResult {
  sessionId: string;
  threadId: string;
  realtimeSessionId: string;
  answerSdp: string;
  agentId?: string | null;
}
