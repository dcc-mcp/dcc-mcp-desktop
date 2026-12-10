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

export interface LiveCallTranscriptTurn {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  streaming?: boolean;
  timestamp: number;
}

interface LiveCallStoreState {
  phase: LiveCallPhase;
  activeSessionId: string | null;
  muted: boolean;
  speakerMuted: boolean;
  expanded: boolean;
  provider: string | null;
  heard: string;
  caption: string;
  progressLabel: string;
  transcriptTurns: LiveCallTranscriptTurn[];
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

const MAX_TRANSCRIPT_TURNS = 24;

function makeTurnId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

function appendUserTranscriptTurn(text: string) {
  const clean = text.trim();
  if (!clean) return;
  useLiveCallStore.setState((state) => {
    const prev = state.transcriptTurns;
    const last = prev[prev.length - 1];
    if (last && last.role === 'user' && last.text === clean) {
      return state;
    }
    const next = [
      ...prev.map((t) => (t.streaming ? { ...t, streaming: false } : t)),
      { id: makeTurnId('u'), role: 'user' as const, text: clean, timestamp: Date.now() },
    ].slice(-MAX_TRANSCRIPT_TURNS);
    return { transcriptTurns: next };
  });
}

function appendAssistantTranscriptDelta(delta: string) {
  if (!delta) return;
  useLiveCallStore.setState((state) => {
    const prev = state.transcriptTurns;
    const last = prev[prev.length - 1];
    if (last && last.role === 'assistant' && last.streaming) {
      const updated = [...prev];
      updated[updated.length - 1] = { ...last, text: last.text + delta };
      return { transcriptTurns: updated };
    }
    const next = [
      ...prev,
      {
        id: makeTurnId('a'),
        role: 'assistant' as const,
        text: delta,
        streaming: true,
        timestamp: Date.now(),
      },
    ].slice(-MAX_TRANSCRIPT_TURNS);
    return { transcriptTurns: next };
  });
}

function finalizeAssistantTranscriptTurn(fullText: string) {
  const clean = fullText.trim();
  useLiveCallStore.setState((state) => {
    const prev = state.transcriptTurns;
    const last = prev[prev.length - 1];
    if (last && last.role === 'assistant' && last.streaming) {
      const updated = [...prev];
      updated[updated.length - 1] = {
        ...last,
        text: clean || last.text,
        streaming: false,
      };
      return { transcriptTurns: updated };
    }
    if (!clean) return state;
    const next = [
      ...prev,
      {
        id: makeTurnId('a'),
        role: 'assistant' as const,
        text: clean,
        streaming: false,
        timestamp: Date.now(),
      },
    ].slice(-MAX_TRANSCRIPT_TURNS);
    return { transcriptTurns: next };
  });
}

function submitUtterance(rawText: string) {
  const text = rawText.trim();
  const callId = activeCallId;
  if (!text || !callId) return;
  heardBuffer = '';
  appendUserTranscriptTurn(text);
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
  activeSessionId: null,
  muted: false,
  speakerMuted: false,
  expanded: false,
  provider: null,
  heard: '',
  caption: '',
  progressLabel: '',
  transcriptTurns: [],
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
      activeSessionId: null,
      muted: false,
      speakerMuted: false,
      expanded: false,
      provider: null,
      heard: '',
      caption: '',
      progressLabel: '',
      transcriptTurns: [],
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
      transcriptTurns: [],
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
            appendAssistantTranscriptDelta(mapped.delta);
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
      set({
        provider: started.provider,
        activeSessionId: started.sessionId || options.sessionId || null,
        progressLabel: '',
      });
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
        if (ev.event === 'live.run.progress') {
          const tool = typeof ev.data.tool === 'string' ? ev.data.tool : '';
          const status = typeof ev.data.status === 'string' ? ev.data.status : '';
          const detail = typeof ev.data.detail === 'string' ? ev.data.detail : '';
          const label = detail || (tool ? `${status === 'completed' ? 'Done' : 'Running'} ${tool}` : '');
          if (label) {
            set({ phase: 'thinking', progressLabel: label });
          }
        } else if (ev.event === 'live.reply.delta') {
          const delta = typeof ev.data.delta === 'string' ? ev.data.delta : '';
          if (delta) {
            captionBuffer = appendCaption(captionBuffer, delta);
            set({ phase: 'live', progressLabel: '', caption: captionBuffer });
            appendAssistantTranscriptDelta(delta);
          }
        } else if (ev.event === 'live.reply.done') {
          const text = typeof ev.data.text === 'string' ? ev.data.text : '';
          set({ phase: 'live', progressLabel: '' });
          if (text) {
            captionBuffer = text.slice(-240);
            set({ caption: captionBuffer });
            finalizeAssistantTranscriptTurn(text);
            activeDial?.sendEvent(
              contextAppendEvent(`[CueMesh Agent Result — speak this concisely to the user]: ${text}`),
            );
          }
          if (typeof window !== 'undefined') {
            window.dispatchEvent(
              new CustomEvent('dcc:live-reply-done', {
                detail: { sessionId: started.sessionId || options.sessionId || null },
              }),
            );
          }
        } else if (ev.event === 'live.closed') {
          ringback?.stop();
          stopElapsedTimer();
          set({ phase: 'ended', activeSessionId: null, progressLabel: '' });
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
