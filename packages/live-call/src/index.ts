/**
 * @dcc-mcp/live-call
 *
 * Live voice calls for the desktop shell, kept free of React and Tauri so the
 * same code can be reused by other projects. The host supplies the transport
 * (Tauri `invoke`, a WebSocket, …) and the browser supplies Web Audio; nothing
 * here reaches for a global on its own.
 */

export * from './peer';
export * from './realtimeEvents';
export * from './shortcuts';
export * from './ringback';
export * from './callMachine';
export * from './errors';
export type {
  CallEvent,
  CallPhase,
  CallState,
  LiveCallPhase,
  TranscriptLine,
  VoiceCapabilities,
  VoiceEventPayload,
  VoiceStartResult,
} from './types';
export { LIVE_CALL_PHASE_LABEL, isLiveCallActive, isLiveCallVisible } from './types';
