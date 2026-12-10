/**
 * Persistent Live Call store (survives layout-mode switches across Codex+Dots,
 * Muse, GrokBot, Feed, and Settings without dropping audio or call state).
 */

import { create } from 'zustand';
import {
  deleteCueMeshLiveSession,
  postCueMeshLiveUtterance,
  startCueMeshLiveSession,
  subscribeCueMeshLiveEvents,
} from '../api/liveCallClient';
import {
  dialVoiceCall,
  type PeerConnectionLike,
  type VoiceDeps,
  type VoiceDial,
} from '@dcc-mcp/live-call/peer';
import {
  appendCaption,
  closeCallEvent,
  contextAppendEvent,
  mapRealtimeEvent,
} from '@dcc-mcp/live-call/events';
import {
  Ringback,
  availableStyles,
  browserRingbackDeps,
  nextRingbackStyle,
  resolveRingtoneSource,
  type RingbackStyle,
} from '@dcc-mcp/live-call/ringback';
import { describeLiveCallError } from '@dcc-mcp/live-call';
import type { LiveCallPhase } from '@dcc-mcp/live-call/types';
import { playUiSound } from '../lib/uiSounds';

const browserVoiceDeps: VoiceDeps = {
  getUserMedia: (constraints) => navigator.mediaDevices.getUserMedia(constraints),
  createPeerConnection: (config) => new RTCPeerConnection(config) as unknown as PeerConnectionLike,
};

function readSavedRingback(): RingbackStyle {
  if (typeof window === 'undefined') return 'classic';
  const saved = window.localStorage.getItem('dcc.ringback');
  return saved === 'classic' || saved === 'melody' || saved === 'custom' || saved === 'off'
    ? saved
    : 'classic';
}

function readCustomRingtone() {
  if (typeof window === 'undefined') return null;
  return resolveRingtoneSource(window.localStorage.getItem('dcc.ringtone'));
}

// Persistent non-React handles so unmounting HybridComposer across layout modes
// never interrupts WebRTC audio, SSE streaming, or the elapsed call timer.
let activeDial: VoiceDial | null = null;
let activeCallId: string | null = null;
let activeEventsStop: (() => void) | null = null;
let utteranceTimer: number | null = null;
let elapsedTimer: number | null = null;
let ringback: Ringback | null = null;
let persistentAudio: HTMLAudioElement | null = null;
let heardBuffer = '';
let captionBuffer = '';

function ensureAudioElement(): HTMLAudioElement | null {
  if (typeof document === 'undefined') return null;
  if (!persistentAudio) {
    persistentAudio = document.createElement('audio');
    persistentAudio.autoplay = true;
    persistentAudio.setAttribute('playsinline', 'true');
  }
  return persistentAudio;
}

function stopElapsedTimer() {
  if (elapsedTimer !== null && typeof window !== 'undefined') {
    window.clearInterval(elapsedTimer);
    elapsedTimer = null;
  }
}

function startElapsedTimer() {
  if (elapsedTimer !== null || typeof window === 'undefined') return;
  elapsedTimer = window.setInterval(() => {
    useLiveCallStore.setState((s) =>
      s.phase === 'live' || s.phase === 'thinking' ? { elapsedSec: s.elapsedSec + 1 } : s,
    );
  }, 1000);
}

export interface StartCallOptions {
  sessionId?: string | null;
  agentId?: string | null;
  context?: string | null;
  channelNotOpenMessage?: string;
}

interface LiveCallStoreState {
  phase: LiveCallPhase;
  muted: boolean;
  speakerMuted: boolean;
  expanded: boolean;
  provider: string | null;
  heard: string;
  caption: string;
  audioStream: MediaStream | null;
  ringbackStyle: RingbackStyle;
  elapsedSec: number;
  toggleCall: (options?: StartCallOptions) => Promise<void>;
  hangUp: () => Promise<void>;
  toggleMute: () => void;
  toggleSpeakerMute: () => void;
  toggleExpanded: () => void;
  cycleRingtone: () => void;
}

function submitUtterance(rawText: string) {
  const text = rawText.trim();
  const callId = activeCallId;
  if (!text || !callId) return;
  heardBuffer = '';
  useLiveCallStore.setState((s) => ({
    phase: s.phase === 'live' ? 'thinking' : s.phase,
  }));
  const utteranceId =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? `utt_${crypto.randomUUID()}`
      : `utt_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  void postCueMeshLiveUtterance(callId, { text, utteranceId, final: true }).catch((cause) => {
    useLiveCallStore.setState({
      phase: 'error',
      caption: describeLiveCallError(cause),
    });
  });
}

export const useLiveCallStore = create<LiveCallStoreState>((set, get) => ({
  phase: 'idle',
  muted: false,
  speakerMuted: false,
  expanded: false,
  provider: null,
  heard: '',
  caption: '',
  audioStream: null,
  ringbackStyle: readSavedRingback(),
  elapsedSec: 0,

  hangUp: async () => {
    if (utteranceTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(utteranceTimer);
      utteranceTimer = null;
    }
    stopElapsedTimer();
    activeEventsStop?.();
    activeEventsStop = null;
    if (activeDial) {
      activeDial.sendEvent(closeCallEvent());
      activeDial.close();
      activeDial = null;
    }
    const callId = activeCallId;
    activeCallId = null;
    ringback?.stop();
    playUiSound('call-end');
    if (persistentAudio) {
      persistentAudio.srcObject = null;
      persistentAudio.muted = false;
    }
    heardBuffer = '';
    captionBuffer = '';
    set({
      phase: 'idle',
      muted: false,
      speakerMuted: false,
      expanded: false,
      provider: null,
      heard: '',
      caption: '',
      audioStream: null,
      elapsedSec: 0,
    });
    if (callId) {
      await deleteCueMeshLiveSession(callId);
    }
  },

  toggleCall: async (options = {}) => {
    if (activeDial) {
      await get().hangUp();
      return;
    }

    const customTone = readCustomRingtone();
    const style = get().ringbackStyle;
    heardBuffer = '';
    captionBuffer = '';
    stopElapsedTimer();
    set({
      phase: 'connecting',
      heard: '',
      caption: '',
      elapsedSec: 0,
    });

    try {
      ringback ??= new Ringback(browserRingbackDeps());
      ringback.setSource(customTone);
      ringback.start(style);
    } catch {
      // Audio autoplay may be restricted before first gesture.
    }

    try {
      const dialed = await dialVoiceCall(browserVoiceDeps, {
        onRemoteTrack: (track) => {
          const el = ensureAudioElement();
          if (!el) return;
          const stream = new MediaStream();
          stream.addTrack(track as MediaStreamTrack);
          el.srcObject = stream;
          el.muted = get().speakerMuted;
          void el.play().catch(() => undefined);
        },
        onRealtimeEvent: (event) => {
          console.debug('[live-call] frame', event);
          const mapped = mapRealtimeEvent(event);
          if (!mapped) return;
          if (mapped.kind === 'userCaption') {
            heardBuffer = appendCaption(heardBuffer, mapped.delta, 160);
            set({ heard: heardBuffer });
            if (utteranceTimer !== null && typeof window !== 'undefined') {
              window.clearTimeout(utteranceTimer);
            }
            if (typeof window !== 'undefined') {
              utteranceTimer = window.setTimeout(() => {
                utteranceTimer = null;
                if (heardBuffer.trim()) {
                  submitUtterance(heardBuffer);
                }
              }, 1200);
            }
            return;
          }
          if (mapped.kind === 'userFinal') {
            if (utteranceTimer !== null && typeof window !== 'undefined') {
              window.clearTimeout(utteranceTimer);
              utteranceTimer = null;
            }
            set({ heard: mapped.text });
            submitUtterance(mapped.text);
            return;
          }
          if (mapped.kind === 'agentCaption') {
            captionBuffer = appendCaption(captionBuffer, mapped.delta);
            set({ caption: captionBuffer });
            return;
          }
          if (mapped.kind === 'closed') {
            ringback?.stop();
            stopElapsedTimer();
            set({ phase: 'ended' });
            return;
          }
          if (mapped.kind === 'error') {
            ringback?.stop();
            stopElapsedTimer();
            set({ phase: 'error', caption: mapped.message });
          }
        },
        onConnectionState: (state) => {
          if (state === 'connected') {
            ringback?.stop();
            startElapsedTimer();
            set({ phase: 'live' });
          } else if (state === 'failed') {
            ringback?.stop();
            stopElapsedTimer();
            set({ phase: 'error' });
          } else if (state === 'closed') {
            ringback?.stop();
            stopElapsedTimer();
            set({ phase: 'ended' });
          }
        },
      });

      activeDial = dialed;
      set({ audioStream: dialed.stream as unknown as MediaStream });

      const started = await startCueMeshLiveSession({
        sdp: dialed.offerSdp,
        sessionId: options.sessionId ?? null,
        agentId: options.agentId ?? null,
        provider: 'auto',
        source: 'desktop',
        context: options.context ?? null,
        replaceExisting: true,
      });

      activeCallId = started.callId;
      set({ provider: started.provider });
      console.info('[live-call] connected', {
        callId: started.callId,
        sessionId: started.sessionId,
        agentId: started.agentId,
        provider: started.provider,
        contextReceipt: started.contextReceipt,
      });

      await dialed.applyAnswer(started.sdp);
      ringback?.stop();
      startElapsedTimer();
      playUiSound('call-connect');
      set({ phase: 'live' });

      activeEventsStop = subscribeCueMeshLiveEvents(started.callId, (ev) => {
        if (ev.event === 'live.reply.delta') {
          const delta = typeof ev.data.delta === 'string' ? ev.data.delta : '';
          if (delta) {
            captionBuffer = appendCaption(captionBuffer, delta);
            set({ phase: 'live', caption: captionBuffer });
          }
        } else if (ev.event === 'live.reply.done') {
          const text = typeof ev.data.text === 'string' ? ev.data.text : '';
          set({ phase: 'live' });
          if (text) {
            captionBuffer = text.slice(-240);
            set({ caption: captionBuffer });
            activeDial?.sendEvent(
              contextAppendEvent(`[CueMesh Agent Result — speak this concisely to the user]: ${text}`),
            );
          }
        } else if (ev.event === 'live.closed') {
          ringback?.stop();
          stopElapsedTimer();
          set({ phase: 'ended' });
        }
      });

      if (typeof window !== 'undefined' && options.channelNotOpenMessage) {
        const msg = options.channelNotOpenMessage;
        window.setTimeout(() => {
          if (!activeDial || activeDial.eventsChannelState() === 'open') return;
          set({ caption: `${msg} (${activeDial.eventsChannelState()})` });
        }, 6000);
      }
    } catch (error) {
      activeEventsStop?.();
      activeEventsStop = null;
      activeDial?.close();
      activeDial = null;
      activeCallId = null;
      ringback?.stop();
      stopElapsedTimer();
      set({
        audioStream: null,
        provider: null,
        phase: 'error',
        caption: describeLiveCallError(error),
      });
    }
  },

  toggleMute: () => {
    const next = !get().muted;
    activeDial?.setMuted(next);
    playUiSound(next ? 'mic-off' : 'mic-on');
    set({ muted: next });
  },

  toggleSpeakerMute: () => {
    const next = !get().speakerMuted;
    if (persistentAudio) {
      persistentAudio.muted = next;
    }
    playUiSound(next ? 'speaker-off' : 'speaker-on');
    set({ speakerMuted: next });
  },

  toggleExpanded: () => {
    set((s) => ({ expanded: !s.expanded }));
  },

  cycleRingtone: () => {
    const customTone = readCustomRingtone();
    const styles = availableStyles(customTone);
    const next = nextRingbackStyle(get().ringbackStyle, styles);
    if (typeof window !== 'undefined') {
      window.localStorage.setItem('dcc.ringback', next);
    }
    ringback?.stop();
    if (get().phase === 'connecting' && next !== 'off') {
      try {
        ringback ??= new Ringback(browserRingbackDeps());
        ringback.setSource(customTone);
        ringback.start(next);
      } catch {
        // Ignore autoplay restriction.
      }
    }
    set({ ringbackStyle: next });
  },
}));
