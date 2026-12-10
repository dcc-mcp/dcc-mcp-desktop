import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import type { VoiceCapabilities, VoiceEventPayload, VoiceStartResult } from '@dcc-mcp/live-call/types';

export const getLiveCallCapabilities = () => invoke<VoiceCapabilities>('live_call_capabilities');

export const startLiveCall = (offerSdp: string, options: { voice?: string; agentId?: string } = {}) =>
  invoke<VoiceStartResult>('live_call_start', {
    request: {
      offerSdp,
      voice: options.voice ?? null,
      agentId: options.agentId ?? null,
    },
  });

export const speakInLiveCall = (sessionId: string, text: string) =>
  invoke<void>('live_call_speak', { sessionId, text });

export const stopLiveCall = (sessionId: string) => invoke<void>('live_call_stop', { sessionId });

export const onLiveCallEvent = (handler: (payload: VoiceEventPayload) => void): Promise<UnlistenFn> =>
  listen<VoiceEventPayload>('live-call-event', (event) => handler(event.payload));
