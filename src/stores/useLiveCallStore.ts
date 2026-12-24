/**
 * Persistent Live Call store (survives layout-mode switches across Studio Workbench,
 * Muse, GrokBot, Feed, and Settings without dropping audio or call state).
 */

import { create } from 'zustand';
import {
  CueMeshLiveError,
  deleteCueMeshLiveSession,
  getCueMeshLiveConfig,
  interruptCueMeshLiveSession,
  postCueMeshLiveUtterance,
  startCueMeshLiveSession,
  subscribeCueMeshLiveEvents,
  updateCueMeshLiveSession,
  type CueMeshLiveEvent,
  type CueMeshLiveInterruptResponse,
  type CueMeshLiveUtteranceResponse,
  type LiveCallConnection,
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
  initialPlayback,
  mapRealtimeEvent,
  openAiConversationItemEvent,
  openAiResponseCreateEvent,
  updatePlayback,
  type RealtimeUiEvent,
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
import { isLiveCallActive, type LiveCallPhase, type LiveDccTarget } from '@dcc-mcp/live-call/types';
import type { CallBinding } from '../lib/liveCallBinding';
import i18n from '../i18n';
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
  interruptLiveSession?: typeof interruptCueMeshLiveSession;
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
    interruptSession: transportHooks?.interruptLiveSession ?? interruptCueMeshLiveSession,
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
let activeConnection: LiveCallConnection | string | undefined;
let activeTurns: ReturnType<typeof createLiveTurns> | null = null;
let activeEventsStop: (() => void) | null = null;
let elapsedTimer: number | null = null;
let ringback: Ringback | null = null;
let persistentAudio: HTMLAudioElement | null = null;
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

function stopLiveEvents() {
  activeTurns = null;
  activeEventsStop?.();
  activeEventsStop = null;
}

function releaseCallMedia() {
  activeConnection = undefined;
  stopLiveEvents();
  stopElapsedTimer();
  activeDial?.close();
  activeDial = null;
  ringback?.stop();
  if (persistentAudio) {
    persistentAudio.srcObject = null;
    persistentAudio.muted = false;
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
  /** Explicit dials can never toggle a call already started by another entry. */
  binding?: CallBinding;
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
  sessionId?: string | null;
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

export function resolveHangupOutcome(phase: LiveCallPhase): LiveCallHangupSummary['outcome'] {
  if (phase === 'error') return 'failed';
  if (phase === 'connecting') return 'cancelled';
  return 'completed';
}

export type LiveInterruptStatus =
  | 'ready' | 'pending' | 'stopped' | 'empty'
  | 'unsupported' | 'expired' | 'denied' | 'changed' | 'unconfirmed';

function interruptFailure(cause: unknown): LiveInterruptStatus {
  if (cause instanceof CueMeshLiveError) {
    if (cause.status === 401 || cause.status === 403) return 'denied';
    if (cause.code === 'interrupt_unsupported') return 'unsupported';
    if (cause.code === 'runtime_changed') return 'changed';
    if ((cause.status === 404 && cause.code === 'not_found') || cause.status === 410) return 'expired';
  }
  return 'unconfirmed';
}

interface LiveCallStoreState {
  phase: LiveCallPhase;
  interruptStatus: LiveInterruptStatus;
  playbackReady: boolean;
  playback: ReturnType<typeof updatePlayback>;
  skipPlayback: (responseId: string) => void;
  activeSessionId: string | null;
  activeDccTarget: LiveDccTarget | null;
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
  /** Interrupt this call only. Explicit workbench run IDs still use cancelLaneRun. */
  interruptTurn: () => Promise<CueMeshLiveInterruptResponse | null>;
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

// If completion won the race with cancellation, preserve the result in the
// transcript without taking over the new turn's caption, speech or status.
function keepPreviousReply(partialId: string | undefined, text: string) {
  if (!text.trim()) return;
  useLiveCallStore.setState(({ transcriptTurns }) => {
    const turns = [...transcriptTurns];
    const index = turns.findIndex((turn) => turn.id === partialId);
    if (index >= 0) {
      turns[index] = { ...turns[index], text, streaming: false };
    } else {
      const position = turns.at(-1)?.streaming ? turns.length - 1 : turns.length;
      turns.splice(position, 0, {
        id: makeTurnId('a'), role: 'assistant', text, streaming: false, timestamp: Date.now(),
      });
    }
    return { transcriptTurns: turns.slice(-MAX_TRANSCRIPT_TURNS) };
  });
}

// One controller per negotiated call. Acknowledgements and SSE can arrive in either order.
function createLiveTurns(callId: string, connection?: LiveCallConnection | string) {
  let foreground: string | null = null;
  let utteranceRevision = 0;
  let pending: { runId: string | null; result: Promise<CueMeshLiveInterruptResponse | null> } | null = null;
  type PastTurn = 'interrupted' | 'done' | { partialId?: string };
  const past = new Map<string, PastTurn>();

  function remember(runId: string, state: PastTurn) {
    past.set(runId, state);
    if (past.size > MAX_TRANSCRIPT_TURNS) past.delete(past.keys().next().value!);
  }

  function rearm() {
    if (foreground && past.get(foreground) === 'interrupted') {
      // A new utterance may arrive even before its run ID or the old terminal reply.
      remember(foreground, 'done');
      foreground = null;
    }
    const { interruptStatus } = useLiveCallStore.getState();
    if (interruptStatus === 'stopped' || interruptStatus === 'empty' || interruptStatus === 'unconfirmed') {
      useLiveCallStore.setState({ interruptStatus: 'ready' });
    }
  }

  function beginUtterance() {
    rearm();
    const revision = ++utteranceRevision;
    return () => activeTurns === turns && revision === utteranceRevision;
  }

  function spokenStop({ accepted, interrupted: confirmed, cancelledRunId }: CueMeshLiveUtteranceResponse) {
    if (confirmed === undefined && cancelledRunId == null) return;
    // Older services return the cancelled ID without a separate interrupted flag.
    if (accepted === true && (confirmed === true || confirmed === undefined) &&
        typeof cancelledRunId === 'string' && cancelledRunId.trim()) {
      interrupted(cancelledRunId);
    } else if (!pending) {
      const empty = accepted === true && confirmed === false && cancelledRunId === null;
      useLiveCallStore.setState({
        interruptStatus: empty ? 'empty' : 'unconfirmed',
        ...(!foreground && { phase: 'live' as const, progressLabel: '' }),
      });
    }
  }

  function interrupted(runId: string, done = false) {
    if (!runId.trim()) return false;
    if (pending?.runId === runId && foreground !== runId) {
      pending = null;
      useLiveCallStore.setState({ interruptStatus: 'ready' });
    }
    const previous = past.get(runId);
    if (typeof previous === 'object') {
      remember(runId, 'done');
      return false;
    }
    if (previous === 'done' || (previous && !done)) return false;
    const background = foreground && foreground !== runId;
    remember(runId, done || background ? 'done' : 'interrupted');
    if (background) return false;
    // The event stream can confirm the stop before HTTP completes. Free the next
    // turn immediately and ignore any subsequent failure of the old request.
    pending = null;
    // A confirmed stop supersedes a lost or delayed transcript POST response.
    if (!previous) {
      utteranceRevision++;
      finalizeAssistantTranscriptTurn('');
    }
    foreground = done ? null : runId;
    captionBuffer = '';
    useLiveCallStore.setState({ phase: 'live', progressLabel: '', interruptStatus: 'stopped' });
    return true;
  }

  function accept({ event, data }: CueMeshLiveEvent) {
    const runId = typeof data.runId === 'string' ? data.runId : '';
    if (event === 'live.interrupted') {
      if (runId) interrupted(runId);
      return false;
    }
    if (event === 'live.reply.done' && data.cancelled === true) {
      return !!runId && interrupted(runId, true);
    }
    if (!runId) return true;
    const previous = past.get(runId);
    if (previous) {
      if (typeof previous === 'object' && event === 'live.reply.done' && !data.statusSnapshot) {
        remember(runId, 'done');
        if (data.failed !== true && typeof data.text === 'string') keepPreviousReply(previous.partialId, data.text);
      }
      return false;
    }
    if (event === 'live.run.progress' || event === 'live.run.milestone' ||
        event === 'live.reply.delta' || event === 'live.approval.requested') {
      if (foreground !== runId) rearm();
      if (foreground && pending?.runId === foreground && foreground !== runId) {
        // A later turn has taken over before the old interrupt was confirmed.
        const last = useLiveCallStore.getState().transcriptTurns.at(-1);
        remember(foreground, { partialId: last?.streaming ? last.id : undefined });
        captionBuffer = '';
        finalizeAssistantTranscriptTurn('');
      }
      foreground = runId;
    } else if (event === 'live.reply.done' && !data.statusSnapshot) {
      remember(runId, 'done');
      if (foreground && foreground !== runId) return false;
      foreground = null;
      if (!pending) rearm();
    }
    return true;
  }

  function interrupt(): Promise<CueMeshLiveInterruptResponse | null> {
    // A second gesture for a different turn must never inherit the first turn's result.
    if (pending) return pending.runId === foreground ? pending.result : Promise.resolve(null);
    if (useLiveCallStore.getState().interruptStatus === 'stopped') return Promise.resolve(null);

    function takeRequest(confirmedRunId?: string | null) {
      if (activeTurns !== turns || pending?.result !== result) return false;
      const current = pending.runId === foreground ||
        (pending.runId === null && confirmedRunId === foreground);
      pending = null;
      if (!current) useLiveCallStore.setState({ interruptStatus: 'ready' });
      return current;
    }

    const result = resolveLiveClient().interruptSession(callId, connection).then(
      (ack) => {
        if (!takeRequest(ack.runId)) return null;
        if (!ack.interrupted) {
          useLiveCallStore.setState({ interruptStatus: 'empty' });
        } else if (!interrupted(ack.runId)) {
          useLiveCallStore.setState({ interruptStatus: 'ready' });
        }
        return ack;
      },
      (cause) => {
        if (!takeRequest()) return null;
        useLiveCallStore.setState({ interruptStatus: interruptFailure(cause) });
        throw cause;
      },
    );
    pending = { runId: foreground, result };
    useLiveCallStore.setState({ interruptStatus: 'pending' });
    return result;
  }

  const turns = { connection, accept, beginUtterance, interrupt, spokenStop };
  return turns;
}

// Each dial owns its preview and replay history. Silence cannot commit a caption.
function createLiveInput() {
  let preview = '';
  let previewItem: string | undefined;
  let previous: { text: string; itemKey?: string; at: number } | undefined;
  // The visible transcript scrolls off after 24 turns. Replay protection lasts
  // until the dial closes and keeps only identities, never old transcript text.
  const seen = new Set<string>();

  function remember(key: string) {
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }

  function echo(text: string) {
    return !preview && previous?.text === text && Date.now() - previous.at < 6000;
  }

  function finish(text: string, itemKey?: string) {
    preview = '';
    previewItem = undefined;
    previous = { text, itemKey, at: Date.now() };
    useLiveCallStore.setState({ heard: text });
  }

  return {
    caption(delta: string, itemKey?: string) {
      if (itemKey && seen.has(`item:${itemKey}`)) return;
      if (itemKey && previewItem && itemKey !== previewItem) preview = '';
      previewItem = itemKey ?? previewItem;
      preview = appendCaption(preview, delta, 160);
      useLiveCallStore.setState({ heard: preview });
    },
    final({ text, itemKey, eventId }: Extract<RealtimeUiEvent, { kind: 'userFinal' }>) {
      if (itemKey && !remember(`item:${itemKey}`)) return;
      if (eventId && !remember(`event:${eventId}`)) return;
      // Two frames can describe one utterance. Different provider items
      // or fresh speech distinguish a genuine repetition from an echo.
      if (echo(text) && (!itemKey || !previous?.itemKey)) {
        if (previous) previous.itemKey ??= itemKey;
        return;
      }
      if (!previewItem || previewItem === itemKey) finish(text, itemKey);
      const utteranceId =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? `utt_${crypto.randomUUID()}`
          : `utt_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      remember(`receipt:${utteranceId}`);
      submitUtterance(text, utteranceId);
    },
    receipt({ role, text, utteranceId }: CueMeshLiveEvent['data']) {
      if (role !== 'user' || typeof text !== 'string' || !text.trim()) return;
      const confirmed = text.trim();
      const id = typeof utteranceId === 'string' ? utteranceId.trim() : '';
      if (id ? !remember(`receipt:${id}`) : echo(confirmed)) return;
      // The service may own a turn and send the receipt after the next
      // caption has begun. Never treat that receipt as another command.
      if (!preview || (!previewItem && preview.trim() === confirmed)) finish(confirmed);
      appendUserTranscriptTurn(confirmed);
    },
  };
}

function submitUtterance(text: string, utteranceId: string) {
  const callId = activeCallId;
  const turns = activeTurns;
  if (!text || !callId || !turns) return;
  const isCurrent = turns.beginUtterance();
  appendUserTranscriptTurn(text);
  useLiveCallStore.setState((s) => ({
    phase: s.phase === 'live' ? 'thinking' : s.phase,
  }));
  const targetOpts = desiredRunOptions;
  void resolveLiveClient().postUtterance(callId, {
    text,
    utteranceId,
    final: true,
    model: targetOpts.model,
    effort: targetOpts.effort,
    permissionMode: targetOpts.permissionMode,
  }, turns.connection).then((ack) => {
    // Spoken stop is already handled by CueMesh. A second interrupt could hit the next turn.
    if (isCurrent()) turns.spokenStop(ack);
  }).catch(() => {
    if (!isCurrent()) return;
    // A lost POST response does not end the call. A replayed event can still confirm it.
    useLiveCallStore.setState((state) => ({
      phase: state.progressLabel ? state.phase : 'live',
      caption: i18n.t('liveCall.utteranceFailed'),
    }));
  });
}

export const useLiveCallStore = create<LiveCallStoreState>((set, get) => ({
  phase: 'idle',
  interruptStatus: 'ready',
  activeSessionId: null,
  activeDccTarget: null,
  activeEnvironmentLabel: null,
  activeProjectDir: null,
  activeDccApp: null,
  activeRailView: null,
  muted: false,
  speakerMuted: false,
  playbackReady: false,
  playback: initialPlayback,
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
    const current = get();
    if (current.activeDccTarget && (!current.activeSessionId || current.activeSessionId !== options.sessionId)) return;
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
          }, activeConnection);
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
    // A bound call stays on its admitted conversation across view and DCC changes.
    if (prev.activeDccTarget) return;
    const callId = activeCallId;
    const turns = activeTurns;
    // A sidebar selection while dialing, or a draft without an admitted
    // session, cannot supply the identity of an existing call.
    if (!callId && callToggleInFlight) return;
    const requested = env.sessionId?.trim();
    const target = requested && !isDraftThreadId(requested) ? requested : null;
    if (callId && env.sessionId !== undefined && !target) return;
    const nextSessionId = target ?? prev.activeSessionId;
    const nextField = (value: string | null | undefined, current: string | null) =>
      value === undefined && nextSessionId === prev.activeSessionId ? current : value?.trim() || null;
    const nextLabel = nextField(env.environmentLabel, prev.activeEnvironmentLabel);
    const nextProjectDir = nextField(env.projectDir, prev.activeProjectDir);
    const nextDccApp = nextField(env.dccApp, prev.activeDccApp);
    const nextRailView = nextField(env.railView, prev.activeRailView);

    const changed =
      nextSessionId !== prev.activeSessionId ||
      nextLabel !== prev.activeEnvironmentLabel ||
      nextProjectDir !== prev.activeProjectDir ||
      nextDccApp !== prev.activeDccApp ||
      nextRailView !== prev.activeRailView;

    if (!changed && !env.context) return;

    const commit = () => {
      set({
        activeSessionId: nextSessionId,
        activeEnvironmentLabel: nextLabel,
        activeProjectDir: nextProjectDir,
        activeDccApp: nextDccApp,
        activeRailView: nextRailView,
      });
      logTelemetry({
        category: 'live-call',
        action: 'live.environment.switched',
        meta: {
          callId,
          sessionId: nextSessionId,
          environmentLabel: nextLabel,
          projectDir: nextProjectDir,
          dccApp: nextDccApp,
          railView: nextRailView,
        },
      });
    };
    if (!callId) return commit();
    if (!turns || !nextSessionId) return;
    const token = ++sessionSyncToken;
    const isCurrent = () =>
      activeTurns === turns && activeCallId === callId && token > confirmedSessionSyncToken;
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
      }, turns.connection);
      if (!isCurrent()) return;
      // Options-only servers return HTTP 200 and the original session.
      // Only a matching receipt may advance the confirmed revision.
      if (ack?.callId !== callId || ack.sessionId !== nextSessionId) {
        throw new CueMeshLiveError('session_unconfirmed', 'Voice session change was not confirmed.', 0);
      }
      confirmedSessionSyncToken = token;
      commit();
    } catch (cause) {
      if (!isCurrent()) return;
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

  interruptTurn: () => {
    if (!activeTurns || !['live', 'thinking'].includes(get().phase)) return Promise.resolve(null);
    return activeTurns.interrupt();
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
    const outcome = resolveHangupOutcome(beforeHangup.phase);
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
    activeDial?.sendEvent(closeCallEvent());
    const connection = activeConnection;
    releaseCallMedia();
    const callId = activeCallId;
    activeCallId = null;
    desiredRunOptions = { ...EMPTY_RUN_OPTIONS };
    acknowledgedRunOptions = { ...EMPTY_RUN_OPTIONS };
    desiredOptionsRevision = 0;
    confirmedOptionsRevision = 0;
    optionsSyncInFlight = false;
    sessionSyncToken = 0;
    confirmedSessionSyncToken = 0;
    playUiSound('call-end');
    captionBuffer = '';
    set({
      phase: 'idle',
      interruptStatus: 'ready',
      activeSessionId: null,
      activeDccTarget: null,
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
      await resolveLiveClient().deleteSession(callId, connection);
    }
  },

  dismissHangupSummary: () => set({ lastHangupSummary: null }),

  toggleCall: async (options = {}) => {
    const binding = options.binding;
    if (binding && (callToggleInFlight || activeDial || isLiveCallActive(get().phase))) return;
    if (binding && !binding.stillCurrent(options.sessionId)) {
      throw new Error(i18n.t('chat.dccTargetUnavailable'));
    }
    const dccTarget = binding?.dccTarget && { ...binding.dccTarget };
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
    const input = createLiveInput();
    captionBuffer = '';
    stopElapsedTimer();
    set({
      phase: 'connecting',
      provider: null,
      playback: initialPlayback,
      playbackReady: false,
      activeSessionId: null,
      activeDccTarget: dccTarget ?? null,
      activeEnvironmentLabel: null,
      activeProjectDir: null,
      activeDccApp: null,
      activeRailView: null,
      interruptStatus: 'ready',
      heard: '',
      caption: '',
      transcriptTurns: [],
      lastHangupSummary: null,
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
          if (cancelled()) return;
          const el = ensureAudioElement();
          if (!el) return;
          const stream = new MediaStream();
          stream.addTrack(track as MediaStreamTrack);
          el.srcObject = stream;
          el.muted = get().speakerMuted || get().playback.skipped;
          void el.play().then(() => {
            if (!cancelled() && el.srcObject === stream) set({ playbackReady: true });
          }).catch(() => undefined);
        },
        onRealtimeEvent: (event) => {
          if (cancelled() || (activeCallId && !activeTurns)) return;
          console.debug('[live-call] frame', event);
          if (get().provider === 'openai') {
            const previous = get().playback;
            const playback = updatePlayback(previous, event);
            if (playback !== previous) {
              if (persistentAudio) persistentAudio.muted = get().speakerMuted || playback.skipped;
              set({ playback });
            }
          }
          const mapped = mapRealtimeEvent(event);
          if (!mapped) return;
          if (mapped.kind === 'userCaption') {
            input.caption(mapped.delta, mapped.itemKey);
            return;
          }
          if (mapped.kind === 'userFinal') {
            input.final(mapped);
            return;
          }
          if (mapped.kind === 'agentCaption') {
            captionBuffer = appendCaption(captionBuffer, mapped.delta);
            set({ caption: captionBuffer });
            appendAssistantTranscriptDelta(mapped.delta);
            return;
          }
          if (mapped.kind === 'closed') {
            stopLiveEvents();
            ringback?.stop();
            stopElapsedTimer();
            set({ phase: 'ended', interruptStatus: 'ready' });
            return;
          }
          if (mapped.kind === 'error') {
            stopLiveEvents();
            ringback?.stop();
            stopElapsedTimer();
            set({ phase: 'error', interruptStatus: 'ready', caption: mapped.message });
          }
        },
        onConnectionState: (state) => {
          if (cancelled() || (activeCallId && !activeTurns)) return;
          if (state === 'connected') {
            ringback?.stop();
            startElapsedTimer();
            set({ phase: 'live' });
          } else if (state === 'failed') {
            stopLiveEvents();
            ringback?.stop();
            stopElapsedTimer();
            set({ phase: 'error', interruptStatus: 'ready' });
          } else if (state === 'closed') {
            stopLiveEvents();
            ringback?.stop();
            stopElapsedTimer();
            set({ phase: 'ended', interruptStatus: 'ready' });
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
      const effectiveModel = (dccTarget && requestedModel) || liveCfg?.execution_model?.trim() || requestedModel;
      const requestedLabel =
        effectiveModel && effectiveModel === requestedModel
          ? options.modelLabel?.trim() || effectiveModel
          : effectiveModel;
      const effectiveEffort = liveCfg?.execution_effort?.trim() || options.effort?.trim() || null;
      const requestedPerm = options.permissionMode?.trim() || null;
      const effectiveVoice = options.voice?.trim() || liveCfg?.voice?.trim() || null;
      const effectiveVoiceModel = options.voiceModel?.trim() || liveCfg?.voice_model?.trim() || null;

      const safeSessionId = isDraftThreadId(options.sessionId) ? null : (options.sessionId ?? null);
      if (binding && !binding.stillCurrent(safeSessionId)) {
        throw new Error(i18n.t('chat.dccTargetUnavailable'));
      }
      const started = await resolveLiveClient().startSession({
        sdp: dialed.offerSdp,
        ...(dccTarget && { dccTarget }),
        sessionId: safeSessionId,
        agentId: options.agentId ?? null,
        voice: effectiveVoice,
        voiceModel: effectiveVoiceModel,
        provider: 'auto',
        source: 'desktop',
        context: options.context ?? null,
        replaceExisting: !binding,
        model: effectiveModel,
        effort: effectiveEffort,
        permissionMode: requestedPerm,
      });

      if (cancelled()) {
        // A backend session was created after cancellation; release it so it
        // does not linger. Hang-up already cleared local state.
        if (started?.callId) void resolveLiveClient().deleteSession(started.callId, started.connection ?? started.origin);
        dialed.close();
        return;
      }

      if (binding && !binding.stillCurrent(safeSessionId)) {
        if (started.callId && started.sessionId === safeSessionId) {
          void resolveLiveClient().deleteSession(started.callId, started.connection ?? started.origin);
        }
        throw new Error(i18n.t('chat.dccTargetUnavailable'));
      }
      activeCallId = started.callId;
      activeConnection = started.connection ?? started.origin;
      const turns = createLiveTurns(started.callId, activeConnection);
      activeTurns = turns;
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
        playback: initialPlayback,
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

      const endFromService = () => {
        // The service already closed the call. Release local resources without a second DELETE.
        callStartToken++;
        releaseCallMedia();
        activeCallId = null;
        set({
          phase: 'ended', interruptStatus: 'ready', audioStream: null, muted: false, speakerMuted: false,
          activeSessionId: null, activeDccTarget: null, activeModel: null, activeModelLabel: null, progressLabel: '',
        });
      };

      activeEventsStop = resolveLiveClient().subscribeEvents(started.callId, (ev) => {
        if (activeTurns !== turns || !turns.accept(ev)) return;
        if (ev.event === 'live.transcript.done') {
          input.receipt(ev.data);
        } else if (ev.event === 'live.run.progress') {
          const tool = typeof ev.data.tool === 'string' ? ev.data.tool : '';
          const status = typeof ev.data.status === 'string' ? ev.data.status : '';
          const detail = typeof ev.data.detail === 'string' ? ev.data.detail : '';
          const label = detail || (tool ? `${status === 'completed' ? 'Done' : 'Running'} ${tool}` : '');
          if (label || ev.data.stage === 'started') {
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
            if (ev.data.cancelled === true) {
              set({ caption: text.slice(-240) });
              finalizeAssistantTranscriptTurn(text);
            } else if (failed) {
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
          endFromService();
        }
      }, {
        origin: started.origin,
        connection: started.connection,
        onError: (cause) => {
          if (activeTurns !== turns) return;
          if (cause instanceof CueMeshLiveError &&
              (cause.status === 404 || cause.status === 410 || cause.code === 'runtime_changed')) {
            endFromService();
          } else {
            set({ caption: i18n.t('liveCall.channelNotOpen') });
          }
        },
      });

      if (typeof window !== 'undefined' && options.channelNotOpenMessage) {
        const msg = options.channelNotOpenMessage;
        window.setTimeout(() => {
          if (!activeDial || activeDial.eventsChannelState() === 'open') return;
          set({ caption: `${msg} (${activeDial.eventsChannelState()})` });
        }, 6000);
      }
    } catch (error) {
      releaseCallMedia();
      activeCallId = null;
      set({
        audioStream: null,
        provider: null,
        activeDccTarget: null,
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

  skipPlayback: (responseId) => {
    const { playback, playbackReady, provider, speakerMuted, phase } = get();
    if (!isLiveCallActive(phase) || !playbackReady || provider !== 'openai' || !activeDial || !persistentAudio?.srcObject ||
        persistentAudio.paused || speakerMuted || !playback.active || playback.skipped ||
        playback.responseId !== responseId) return;
    persistentAudio.muted = true;
    set({ playback: { ...playback, skipped: true } });
  },

  toggleSpeakerMute: () => {
    const next = !get().speakerMuted;
    if (persistentAudio) {
      persistentAudio.muted = next || get().playback.skipped;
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
