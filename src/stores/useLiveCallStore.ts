/**
 * Persistent Live Call store (survives layout-mode switches across Studio Workbench,
 * Muse, GrokBot, Feed, and Settings without dropping audio or call state).
 */

import { create } from 'zustand';
import {
  deleteCueMeshLiveSession,
  getCueMeshLiveConfig,
  postCueMeshLiveUtterance,
  startCueMeshLiveSession,
  subscribeCueMeshLiveEvents,
  updateCueMeshLiveSession,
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
  mapRealtimeEvent,
  openAiConversationItemEvent,
  openAiResponseCreateEvent,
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
import { classifyTurnFailure, isDraftThreadId } from '../lib/threadLifecycle';
import { logTelemetry } from '../lib/telemetryLogger';

const browserVoiceDeps: VoiceDeps = {
  getUserMedia: (constraints) => navigator.mediaDevices.getUserMedia(constraints),
  createPeerConnection: (config) => new RTCPeerConnection(config) as unknown as PeerConnectionLike,
};

/**
 * Optional test/automation overrides so Vitest, CDP fake-audio capture harnesses,
 * and StageCut demo drivers can exercise the full live-call state machine
 * deterministically without accessing a physical microphone.
 */
export interface LiveCallTransportHooks {
  voiceDeps?: VoiceDeps;
  getLiveConfig?: typeof getCueMeshLiveConfig;
  startLiveSession?: typeof startCueMeshLiveSession;
  updateLiveSession?: typeof updateCueMeshLiveSession;
  deleteLiveSession?: typeof deleteCueMeshLiveSession;
  postLiveUtterance?: typeof postCueMeshLiveUtterance;
  subscribeLiveEvents?: typeof subscribeCueMeshLiveEvents;
}

let transportHooks: LiveCallTransportHooks | null = null;

export function configureLiveCallTransportForTest(hooks: LiveCallTransportHooks | null): void {
  transportHooks = hooks;
}

function resolveVoiceDeps(): VoiceDeps {
  return transportHooks?.voiceDeps ?? browserVoiceDeps;
}

function resolveLiveClient() {
  return {
    getConfig: transportHooks?.getLiveConfig ?? getCueMeshLiveConfig,
    startSession: transportHooks?.startLiveSession ?? startCueMeshLiveSession,
    updateSession: transportHooks?.updateLiveSession ?? updateCueMeshLiveSession,
    deleteSession: transportHooks?.deleteLiveSession ?? deleteCueMeshLiveSession,
    postUtterance: transportHooks?.postLiveUtterance ?? postCueMeshLiveUtterance,
    subscribeEvents: transportHooks?.subscribeLiveEvents ?? subscribeCueMeshLiveEvents,
  };
}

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

interface LiveRunOptionSnapshot {
  model: string | null;
  modelLabel: string | null;
  effort: string | null;
  permissionMode: string | null;
}

const EMPTY_RUN_OPTIONS: LiveRunOptionSnapshot = {
  model: null,
  modelLabel: null,
  effort: null,
  permissionMode: null,
};

function sameRunOptions(a: LiveRunOptionSnapshot, b: LiveRunOptionSnapshot): boolean {
  return (
    a.model === b.model &&
    a.modelLabel === b.modelLabel &&
    a.effort === b.effort &&
    a.permissionMode === b.permissionMode
  );
}

// Persistent non-React handles so unmounting HybridComposer across layout modes
// never interrupts WebRTC audio, SSE streaming, or the elapsed call timer.
let activeDial: VoiceDial | null = null;
// Guards the whole dial/hang-up toggle. `activeDial` is only assigned after the
// async dial resolves, so checking it alone lets two UI entries (header button
// and composer button) each open a call that contends for the same handle.
let callToggleInFlight = false;
// Invalidates a pending start when hang-up cancels it, and stale environment
// PATCH acknowledgments when a newer sync supersedes them.
let callStartToken = 0;
let sessionSyncToken = 0;
// Highest sync token whose PATCH acknowledgement was actually committed. An
// older success stays authoritative when a newer PATCH fails, while a stale
// ack can never overwrite a newer confirmation.
let confirmedSessionSyncToken = 0;
let activeCallId: string | null = null;
let activeEventsStop: (() => void) | null = null;
let utteranceTimer: number | null = null;
let elapsedTimer: number | null = null;
let ringback: Ringback | null = null;
let persistentAudio: HTMLAudioElement | null = null;
let heardBuffer = '';
let desiredRunOptions: LiveRunOptionSnapshot = { ...EMPTY_RUN_OPTIONS };
let acknowledgedRunOptions: LiveRunOptionSnapshot = { ...EMPTY_RUN_OPTIONS };
let desiredOptionsRevision = 0;
let confirmedOptionsRevision = 0;
let optionsSyncInFlight = false;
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
  voice?: string | null;
  voiceModel?: string | null;
  model?: string | null;
  modelLabel?: string | null;
  effort?: string | null;
  permissionMode?: string | null;
  channelNotOpenMessage?: string;
}

export interface LiveCallRunOptionsSync {
  model?: string | null;
  modelLabel?: string | null;
  effort?: string | null;
  permissionMode?: string | null;
}

export interface LiveCallEnvironmentSync {
  sessionId?: string | null;
  environmentLabel?: string | null;
  projectDir?: string | null;
  dccApp?: string | null;
  railView?: string | null;
  context?: string | null;
}

export interface LiveCallTranscriptTurn {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  streaming?: boolean;
  timestamp: number;
}

export interface LiveCallHangupSummary {
  id: string;
  callId: string | null;
  sessionId: string | null;
  elapsedSec: number;
  userTurns: number;
  assistantTurns: number;
  outcome: 'completed' | 'failed' | 'cancelled';
  lastUserText: string;
  lastAssistantText: string;
  createdAt: number;
}

interface LiveCallStoreState {
  phase: LiveCallPhase;
  activeSessionId: string | null;
  activeEnvironmentLabel: string | null;
  activeProjectDir: string | null;
  activeDccApp: string | null;
  activeRailView: string | null;
  muted: boolean;
  speakerMuted: boolean;
  expanded: boolean;
  provider: string | null;
  voice: string | null;
  voiceModel: string | null;
  activeModel: string | null;
  activeModelLabel: string | null;
  activeEffort: string | null;
  activePermissionMode: string | null;
  heard: string;
  caption: string;
  progressLabel: string;
  transcriptTurns: LiveCallTranscriptTurn[];
  lastHangupSummary: LiveCallHangupSummary | null;
  audioStream: MediaStream | null;
  ringbackStyle: RingbackStyle;
  elapsedSec: number;
  toggleCall: (options?: StartCallOptions) => Promise<void>;
  syncRunOptions: (options: LiveCallRunOptionsSync) => Promise<void>;
  syncEnvironmentContext: (env: LiveCallEnvironmentSync) => Promise<void>;
  hangUp: () => Promise<void>;
  dismissHangupSummary: () => void;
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
  const targetOpts = desiredRunOptions;
  void resolveLiveClient().postUtterance(callId, {
    text,
    utteranceId,
    final: true,
    model: targetOpts.model,
    effort: targetOpts.effort,
    permissionMode: targetOpts.permissionMode,
  }).catch((cause) => {
    useLiveCallStore.setState({
      phase: 'error',
      caption: describeLiveCallError(cause),
    });
  });
}

export const useLiveCallStore = create<LiveCallStoreState>((set, get) => ({
  phase: 'idle',
  activeSessionId: null,
  activeEnvironmentLabel: null,
  activeProjectDir: null,
  activeDccApp: null,
  activeRailView: null,
  muted: false,
  speakerMuted: false,
  expanded: false,
  provider: null,
  voice: null,
  voiceModel: null,
  activeModel: null,
  activeModelLabel: null,
  activeEffort: null,
  activePermissionMode: null,
  heard: '',
  caption: '',
  progressLabel: '',
  transcriptTurns: [],
  lastHangupSummary: null,
  audioStream: null,
  ringbackStyle: readSavedRingback(),
  elapsedSec: 0,

  syncRunOptions: async (options) => {
    const nextModel =
      options.model && options.model.trim() && options.model.trim().toLowerCase() !== 'default'
        ? options.model.trim()
        : null;
    const nextLabel = options.modelLabel?.trim() || nextModel;
    const nextEffort = options.effort?.trim() || null;
    const nextPerm = options.permissionMode?.trim() || null;
    const nextOpts: LiveRunOptionSnapshot = {
      model: nextModel,
      modelLabel: nextLabel,
      effort: nextEffort,
      permissionMode: nextPerm,
    };
    if (
      sameRunOptions(desiredRunOptions, nextOpts) &&
      confirmedOptionsRevision === desiredOptionsRevision
    ) {
      return;
    }
    desiredRunOptions = nextOpts;
    desiredOptionsRevision += 1;

    if (!activeCallId) {
      acknowledgedRunOptions = nextOpts;
      confirmedOptionsRevision = desiredOptionsRevision;
      set({
        activeModel: nextModel,
        activeModelLabel: nextLabel,
        activeEffort: nextEffort,
        activePermissionMode: nextPerm,
      });
      return;
    }

    if (optionsSyncInFlight) return;
    optionsSyncInFlight = true;
    try {
      while (activeCallId && confirmedOptionsRevision < desiredOptionsRevision) {
        const targetRev = desiredOptionsRevision;
        const targetOpts = { ...desiredRunOptions };
        const callId = activeCallId;
        try {
          const ack = await resolveLiveClient().updateSession(callId, {
            model: targetOpts.model ?? 'default',
            effort: targetOpts.effort,
            permissionMode: targetOpts.permissionMode,
          });
          if (activeCallId !== callId) break;
          confirmedOptionsRevision = Math.max(confirmedOptionsRevision, targetRev);
          const resolvedModel =
            ack && typeof ack.model === 'string' && ack.model.trim() ? ack.model.trim() : targetOpts.model;
          const resolvedEffort =
            ack && typeof ack.effort === 'string' && ack.effort.trim() ? ack.effort.trim() : targetOpts.effort;
          const resolvedPerm =
            ack && typeof ack.permissionMode === 'string' && ack.permissionMode.trim()
              ? ack.permissionMode.trim()
              : targetOpts.permissionMode;
          const confirmed: LiveRunOptionSnapshot = {
            model: resolvedModel,
            modelLabel:
              targetOpts.modelLabel && resolvedModel === targetOpts.model
                ? targetOpts.modelLabel
                : resolvedModel,
            effort: resolvedEffort,
            permissionMode: resolvedPerm,
          };
          acknowledgedRunOptions = confirmed;
          if (targetRev === desiredOptionsRevision) {
            set({
              activeModel: confirmed.model,
              activeModelLabel: confirmed.modelLabel,
              activeEffort: confirmed.effort,
              activePermissionMode: confirmed.permissionMode,
            });
          }
        } catch (cause) {
          if (activeCallId !== callId) break;
          // Restore call bar display to the last server-confirmed options and surface the error,
          // while leaving `confirmedOptionsRevision < desiredOptionsRevision` so retrying works.
          set({
            activeModel: acknowledgedRunOptions.model,
            activeModelLabel: acknowledgedRunOptions.modelLabel,
            activeEffort: acknowledgedRunOptions.effort,
            activePermissionMode: acknowledgedRunOptions.permissionMode,
            caption: describeLiveCallError(cause),
          });
          break;
        }
      }
    } finally {
      optionsSyncInFlight = false;
    }
  },

  syncEnvironmentContext: async (env) => {
    const prev = get();
    const nextSessionId =
      env.sessionId !== undefined
        ? isDraftThreadId(env.sessionId)
          ? prev.activeSessionId
          : env.sessionId?.trim() || prev.activeSessionId
        : prev.activeSessionId;
    const nextLabel =
      env.environmentLabel !== undefined
        ? env.environmentLabel?.trim() || null
        : prev.activeEnvironmentLabel;
    const nextProjectDir =
      env.projectDir !== undefined ? env.projectDir?.trim() || null : prev.activeProjectDir;
    const nextDccApp = env.dccApp !== undefined ? env.dccApp?.trim() || null : prev.activeDccApp;
    const nextRailView =
      env.railView !== undefined ? env.railView?.trim() || null : prev.activeRailView;

    const changed =
      nextSessionId !== prev.activeSessionId ||
      nextLabel !== prev.activeEnvironmentLabel ||
      nextProjectDir !== prev.activeProjectDir ||
      nextDccApp !== prev.activeDccApp ||
      nextRailView !== prev.activeRailView;

    if (!changed && !env.context) return;

    // Keep confirmed call identity separate from desired environment state.
    // The session id is only committed after the backend acknowledges it, so a
    // rejected PATCH never makes the UI claim an identity the backend has not
    // accepted. Other environment labels update optimistically.
    set({
      activeEnvironmentLabel: nextLabel,
      activeProjectDir: nextProjectDir,
      activeDccApp: nextDccApp,
      activeRailView: nextRailView,
    });

    logTelemetry({
      category: 'live-call',
      action: 'live.environment.switched',
      meta: {
        callId: activeCallId,
        sessionId: nextSessionId,
        environmentLabel: nextLabel,
        projectDir: nextProjectDir,
        dccApp: nextDccApp,
        railView: nextRailView,
      },
    });

    if (!activeCallId) {
      // No backend session to acknowledge against: adopt the identity locally.
      set({ activeSessionId: nextSessionId });
      return;
    }
    const callId = activeCallId;
    const token = ++sessionSyncToken;
    const contextParts = [
      env.context?.trim(),
      nextLabel ? `Environment: ${nextLabel}` : null,
      nextProjectDir ? `Project: ${nextProjectDir}` : null,
      nextDccApp ? `DCC: ${nextDccApp}` : null,
      nextRailView ? `View: ${nextRailView}` : null,
    ].filter(Boolean);

    try {
      const ack = await resolveLiveClient().updateSession(callId, {
        sessionId: nextSessionId,
        context: contextParts.join(' · ') || undefined,
      });
      // Ignore acks for ended calls and stale acks that cannot improve on the
      // last committed confirmation. A newer PATCH failing must not erase an
      // earlier successful confirmation for the same call.
      if (activeCallId !== callId || token <= confirmedSessionSyncToken) return;
      confirmedSessionSyncToken = token;
      set({ activeSessionId: ack?.sessionId ?? nextSessionId });
    } catch (cause) {
      // Non-fatal: older CueMesh backends may not accept sessionId/context on PATCH.
      // Keep the last confirmed identity; a later environment change retries.
      logTelemetry({
        category: 'live-call',
        level: 'warn',
        action: 'live.environment.sync_fallback',
        meta: {
          callId,
          error: cause instanceof Error ? cause.message : String(cause),
        },
      });
    }
  },

  hangUp: async () => {
    // Invalidate any in-flight start. Resources that arrive after cancellation
    // are closed by toggleCall's cancellation checks instead of opening a call
    // the user already asked to stop.
    callStartToken += 1;
    const beforeHangup = get();
    const userTurns = beforeHangup.transcriptTurns.filter((turn) => turn.role === 'user');
    const assistantTurns = beforeHangup.transcriptTurns.filter((turn) => turn.role === 'assistant');
    const lastUserText = userTurns.at(-1)?.text || beforeHangup.heard || '';
    const lastAssistantText = assistantTurns.at(-1)?.text || beforeHangup.caption || '';
    const outcome: LiveCallHangupSummary['outcome'] =
      beforeHangup.phase === 'error' || /失败|failed|error/i.test(lastAssistantText)
        ? 'failed'
        : beforeHangup.phase === 'connecting'
          ? 'cancelled'
          : 'completed';
    const hangupSummary: LiveCallHangupSummary = {
      id: `live-summary-${Date.now()}`,
      callId: activeCallId,
      sessionId: beforeHangup.activeSessionId,
      elapsedSec: beforeHangup.elapsedSec,
      userTurns: userTurns.length,
      assistantTurns: assistantTurns.length,
      outcome,
      lastUserText: lastUserText.slice(0, 240),
      lastAssistantText: lastAssistantText.slice(0, 360),
      createdAt: Date.now(),
    };
    logTelemetry({
      category: 'live-call',
      action: 'live.hangup',
      meta: { callId: activeCallId, elapsedSec: get().elapsedSec },
    });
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
    desiredRunOptions = { ...EMPTY_RUN_OPTIONS };
    acknowledgedRunOptions = { ...EMPTY_RUN_OPTIONS };
    desiredOptionsRevision = 0;
    confirmedOptionsRevision = 0;
    optionsSyncInFlight = false;
    sessionSyncToken = 0;
    confirmedSessionSyncToken = 0;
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
      activeEnvironmentLabel: null,
      activeProjectDir: null,
      activeDccApp: null,
      activeRailView: null,
      muted: false,
      speakerMuted: false,
      expanded: false,
      provider: null,
      voice: null,
      voiceModel: null,
      heard: '',
      caption: '',
      progressLabel: '',
      transcriptTurns: [],
      lastHangupSummary: hangupSummary,
      audioStream: null,
      elapsedSec: 0,
    });
    if (callId) {
      await resolveLiveClient().deleteSession(callId);
    }
  },

  dismissHangupSummary: () => set({ lastHangupSummary: null }),

  toggleCall: async (options = {}) => {
    // Hang-up must never be blocked by an in-flight start: the user must be
    // able to stop a call that is still dialing. Check `activeDial` first, then
    // serialize only duplicate starts while the dial is still pending.
    if (activeDial) {
      try {
        await get().hangUp();
      } finally {
        callToggleInFlight = false;
      }
      return;
    }
    // Both the header and the composer entry call this action, and `activeDial`
    // stays null until the async dial resolves, so a per-component busy flag
    // cannot stop the other entry from opening a second contending call.
    if (callToggleInFlight) return;
    callToggleInFlight = true;
    const startToken = callStartToken;
    const cancelled = () => startToken !== callStartToken;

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
      const dialed = await dialVoiceCall(resolveVoiceDeps(), {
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

      if (cancelled()) {
        // Hang-up arrived while dialing: close the mic/peer that arrived late.
        dialed.close();
        return;
      }

      activeDial = dialed;
      set({ audioStream: dialed.stream as unknown as MediaStream });

      const liveCfg = await resolveLiveClient().getConfig().catch(() => null);
      if (cancelled()) {
        dialed.close();
        return;
      }
      const requestedModel =
        options.model && options.model.trim() && options.model.trim().toLowerCase() !== 'default'
          ? options.model.trim()
          : null;
      const effectiveModel = liveCfg?.execution_model?.trim() || requestedModel;
      const requestedLabel =
        effectiveModel && effectiveModel === requestedModel
          ? options.modelLabel?.trim() || effectiveModel
          : effectiveModel;
      const effectiveEffort = liveCfg?.execution_effort?.trim() || options.effort?.trim() || null;
      const requestedPerm = options.permissionMode?.trim() || null;
      const effectiveVoice = options.voice?.trim() || liveCfg?.voice?.trim() || null;
      const effectiveVoiceModel = options.voiceModel?.trim() || liveCfg?.voice_model?.trim() || null;

      const safeSessionId = isDraftThreadId(options.sessionId) ? null : (options.sessionId ?? null);
      const started = await resolveLiveClient().startSession({
        sdp: dialed.offerSdp,
        sessionId: safeSessionId,
        agentId: options.agentId ?? null,
        voice: effectiveVoice,
        voiceModel: effectiveVoiceModel,
        provider: 'auto',
        source: 'desktop',
        context: options.context ?? null,
        replaceExisting: true,
        model: effectiveModel,
        effort: effectiveEffort,
        permissionMode: requestedPerm,
      });

      if (cancelled()) {
        // A backend session was created after cancellation; release it so it
        // does not linger. Hang-up already cleared local state.
        if (started?.callId) void resolveLiveClient().deleteSession(started.callId);
        dialed.close();
        return;
      }

      activeCallId = started.callId;
      const resolvedModel = started.model ?? effectiveModel;
      const resolvedLabel =
        requestedLabel && resolvedModel === effectiveModel ? requestedLabel : resolvedModel;
      const resolvedEffort = started.effort ?? effectiveEffort;
      const initialOpts: LiveRunOptionSnapshot = {
        model: resolvedModel,
        modelLabel: resolvedLabel,
        effort: resolvedEffort,
        permissionMode: requestedPerm,
      };
      desiredRunOptions = initialOpts;
      acknowledgedRunOptions = initialOpts;
      desiredOptionsRevision = 0;
      confirmedOptionsRevision = 0;
      optionsSyncInFlight = false;
      set({
        provider: started.provider,
        voice: started.voice ?? null,
        voiceModel: started.voiceModel ?? null,
        activeSessionId: started.sessionId || options.sessionId || null,
        activeModel: resolvedModel,
        activeModelLabel: resolvedLabel,
        activeEffort: resolvedEffort,
        activePermissionMode: requestedPerm,
        progressLabel: '',
      });
      console.info('[live-call] connected', {
        callId: started.callId,
        sessionId: started.sessionId,
        agentId: started.agentId,
        provider: started.provider,
        voice: started.voice,
        voiceModel: started.voiceModel,
        model: resolvedModel,
        contextReceipt: started.contextReceipt,
      });

      await dialed.applyAnswer(started.sdp);
      if (cancelled()) {
        dialed.close();
        return;
      }
      ringback?.stop();
      startElapsedTimer();
      playUiSound('call-connect');
      set({ phase: 'live' });

      const pushOpenAiRealtimeUpdate = (text: string, speakNow: boolean) => {
        if (started.provider !== 'openai' || !activeDial || !text.trim()) return;
        activeDial.sendEvent(openAiConversationItemEvent(text, 'system'));
        if (speakNow) {
          activeDial.sendEvent(
            openAiResponseCreateEvent(
              'Concisely report the latest CueMesh agent update to the user in their language.',
            ),
          );
        }
      };

      activeEventsStop = resolveLiveClient().subscribeEvents(started.callId, (ev) => {
        if (ev.event === 'live.run.progress') {
          const tool = typeof ev.data.tool === 'string' ? ev.data.tool : '';
          const status = typeof ev.data.status === 'string' ? ev.data.status : '';
          const detail = typeof ev.data.detail === 'string' ? ev.data.detail : '';
          const label = detail || (tool ? `${status === 'completed' ? 'Done' : 'Running'} ${tool}` : '');
          if (label) {
            set({ phase: 'thinking', progressLabel: label });
          }
        } else if (ev.event === 'live.run.milestone') {
          const milestone = typeof ev.data.text === 'string' ? ev.data.text.trim() : '';
          if (milestone) {
            // Keep milestone text out of `captionBuffer` so reply deltas never concatenate onto it.
            set({ phase: 'thinking', progressLabel: milestone, caption: milestone.slice(-240) });
            pushOpenAiRealtimeUpdate(`[CueMesh Live Progress] ${milestone}`, false);
          }
        } else if (ev.event === 'live.approval.requested') {
          const title = typeof ev.data.title === 'string' ? ev.data.title : 'Permission required';
          const detail = typeof ev.data.detail === 'string' ? ev.data.detail : '';
          set({ phase: 'thinking', progressLabel: title });
          pushOpenAiRealtimeUpdate(
            `[CueMesh Approval Needed] ${title}${detail ? ` (${detail})` : ''}`,
            true,
          );
          if (typeof window !== 'undefined') {
            window.dispatchEvent(
              new CustomEvent('dcc:live-approval-requested', {
                detail: {
                  sessionId: started.sessionId || options.sessionId || null,
                  approval: ev.data,
                },
              }),
            );
          }
        } else if (ev.event === 'live.approval.audit') {
          const decision = typeof ev.data.decision === 'string' ? ev.data.decision : '';
          const approvalId =
            typeof ev.data.approvalId === 'string'
              ? ev.data.approvalId
              : typeof ev.data.approval_id === 'string'
                ? ev.data.approval_id
                : '';
          if (decision === 'approved' || decision === 'denied') {
            if (typeof window !== 'undefined' && approvalId) {
              window.dispatchEvent(
                new CustomEvent('dcc:live-approval-resolved', {
                  detail: {
                    sessionId: started.sessionId || options.sessionId || null,
                    approvalId,
                    decision,
                  },
                }),
              );
            }
          } else if (decision === 'blocked_ui_required') {
            pushOpenAiRealtimeUpdate(
              '[CueMesh Approval Policy] This action requires clicking the confirmation card in the app UI rather than voice approval.',
              true,
            );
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
          const spokenText = typeof ev.data.spokenText === 'string' ? ev.data.spokenText : text;
          const failed = ev.data.failed === true;
          set({ phase: 'live', progressLabel: '' });
          if (text) {
            if (failed) {
              const classified = classifyTurnFailure(text);
              const friendly = `${classified.defaultTitle}: ${classified.rawDetail.slice(0, 140)}`;
              captionBuffer = friendly.slice(-240);
              set({ caption: captionBuffer });
              finalizeAssistantTranscriptTurn(friendly);
              pushOpenAiRealtimeUpdate(`[CueMesh Agent Failed] ${friendly}`, true);
            } else {
              captionBuffer = text.slice(-240);
              set({ caption: captionBuffer });
              finalizeAssistantTranscriptTurn(text);
              // Codex v3 WebRTC receives authoritative server-side `appendText` + `appendSpeech`
              // through CueMesh's `CodexLiveHandle`; only direct OpenAI WebRTC calls push over `oai-events`.
              pushOpenAiRealtimeUpdate(`[CueMesh Agent Result] ${spokenText}`, true);
            }
          }
          if (typeof window !== 'undefined') {
            window.dispatchEvent(
              new CustomEvent('dcc:live-reply-done', {
                detail: { sessionId: started.sessionId || options.sessionId || null },
              }),
            );
          }
        } else if (ev.event === 'live.options.updated') {
          const nextModel = typeof ev.data.model === 'string' && ev.data.model.trim() ? ev.data.model.trim() : null;
          const nextEffort = typeof ev.data.effort === 'string' && ev.data.effort.trim() ? ev.data.effort.trim() : null;
          const hasPendingLocalSelection = confirmedOptionsRevision < desiredOptionsRevision;
          const matchesDesired =
            desiredRunOptions.model === nextModel && desiredRunOptions.effort === nextEffort;
          // Ignore stale server acknowledgments from an earlier PATCH when a newer local selection is in flight.
          if (hasPendingLocalSelection && !matchesDesired) {
            return;
          }
          const resolvedLabel =
            desiredRunOptions.model === nextModel && desiredRunOptions.modelLabel
              ? desiredRunOptions.modelLabel
              : nextModel;
          const updatedAck: LiveRunOptionSnapshot = {
            model: nextModel,
            modelLabel: resolvedLabel,
            effort: nextEffort,
            permissionMode: desiredRunOptions.permissionMode,
          };
          acknowledgedRunOptions = updatedAck;
          if (!hasPendingLocalSelection) {
            desiredRunOptions = updatedAck;
          }
          set({
            activeModel: updatedAck.model,
            activeModelLabel: updatedAck.modelLabel,
            activeEffort: updatedAck.effort,
          });
        } else if (ev.event === 'live.closed') {
          ringback?.stop();
          stopElapsedTimer();
          set({
            phase: 'ended',
            activeSessionId: null,
            activeModel: null,
            activeModelLabel: null,
            progressLabel: '',
          });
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
    } finally {
      callToggleInFlight = false;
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
