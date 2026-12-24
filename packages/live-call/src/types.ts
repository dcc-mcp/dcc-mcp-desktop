/** The exact local registration selected before starting a DCC call. */
export interface LiveDccTarget {
  readonly app: string;
  readonly instanceId: string;
  readonly pid: number;
}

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

/** Where a live call is in its lifecycle, as the composer renders it. */
export type LiveCallPhase = 'idle' | 'connecting' | 'live' | 'thinking' | 'ended' | 'error';

export const LIVE_CALL_PHASE_LABEL: Record<LiveCallPhase, string> = {
  idle: '',
  connecting: '正在接通…',
  live: '在听…',
  thinking: 'Agent 正在处理…',
  ended: '通话已结束',
  error: '通话出错',
};

/** True while the call panel should stay on screen. */
export function isLiveCallVisible(phase: LiveCallPhase): boolean {
  return phase !== 'idle';
}

/** True while the hang-up affordance should be shown. */
export function isLiveCallActive(phase: LiveCallPhase): boolean {
  return phase === 'connecting' || phase === 'live' || phase === 'thinking';
}
