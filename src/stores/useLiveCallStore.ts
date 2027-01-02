/**
 * Persistent Live Call store (survives layout-mode switches across Studio Workbench,
 * Muse, GrokBot, Feed, and Settings without dropping audio or call state).
 */

import { create } from 'zustand';
import { liveApprovals } from './liveApprovals';
import { liveStartPermission } from '../api/liveCallPolicy';
import { SessionPolicyError } from '../api/sessionPolicy';
import {
  CueMeshLiveError,
  LIVE_CALL_CLEANUP_TIMEOUT_MS,
  LiveStartRecovery,
  deleteCueMeshLiveSession,
  getCueMeshLiveConfig,
  getCueMeshLiveSession,
  isLiveConnectionCurrent,
  interruptCueMeshLiveSession,
  postCueMeshLiveUtterance,
  prepareCueMeshLiveOrigin,
  startCueMeshLiveSession,
  subscribeCueMeshLiveEvents,
  updateCueMeshLiveSession,
  withLiveDeadline,
  type CueMeshLiveEvent,
  type CueMeshLiveOptionsReceipt,
  type CueMeshLiveInterruptResponse,
  type CueMeshLiveUtteranceResponse,
  type LiveCallConnection,
} from '../api/liveCallClient';
import {
  dialVoiceCall,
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
import {
  createLiveOptionSync, emptyLiveOptions, sameLiveTarget,
  type LiveCallPermission, type LiveCallRunOptionsSync, type LiveOptionState,
} from './liveCallOptions';
export type { LiveCallRunOptionsSync } from './liveCallOptions';
import { dialModels, type DialModels, type ResumeModel } from './liveCallModels';
import { describeLiveCallError } from '@dcc-mcp/live-call';
import { isLiveCallActive, type LiveCallPhase, type LiveDccTarget } from '@dcc-mcp/live-call/types';
import type { CallBinding } from '../lib/liveCallBinding';
import {
  blocksLiveCallRetry, isLiveCallMediaIssue, liveCallMediaAvailable, LiveCallMediaError,
  liveCallMediaMessage, liveCallVoiceDeps, requireLiveCallMedia, type LiveCallMediaIssue,
} from '../lib/liveCallMedia';
import i18n from '../i18n';
import { playUiSound } from '../lib/uiSounds';
import { classifyTurnFailure, isDraftThreadId } from '../lib/threadLifecycle';
import { logTelemetry } from '../lib/telemetryLogger';

/**
 * Optional test/automation overrides so Vitest, CDP fake-audio capture harnesses,
 * and StageCut demo drivers can exercise the full live-call state machine
 * deterministically without accessing a physical microphone.
 */
export interface LiveCallTransportHooks {
  voiceDeps?: VoiceDeps;
  prepareLiveOrigin?: typeof prepareCueMeshLiveOrigin;
  getLiveConfig?: () => Promise<Awaited<ReturnType<typeof getCueMeshLiveConfig>> | null>;
  getLiveSession?: typeof getCueMeshLiveSession;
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

/** Check before materializing a draft as well as at the actual dial boundary. */
export function liveCallUnavailableMessage(): string | null {
  return liveCallMediaAvailable(transportHooks?.voiceDeps) ? null : liveCallMediaMessage('unavailable', i18n.t);
}

function resolveLiveClient() {
  return {
    prepareOrigin: transportHooks?.prepareLiveOrigin ??
      (transportHooks?.getLiveConfig ? undefined : prepareCueMeshLiveOrigin),
    getConfig: transportHooks?.getLiveConfig ?? getCueMeshLiveConfig,
    getSession: transportHooks?.getLiveSession ?? getCueMeshLiveSession,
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

type DisconnectReason =
  | LiveCallMediaIssue
  | 'transport' | 'channel' | 'expired' | 'remote' | 'replaced' | 'denied'
  | 'runtimeChanged' | 'media' | 'target' | 'diagnostics' | 'timeout' | 'start';

interface DialAttempt {
  controller: AbortController;
  modelDefaults?: Pick<ResumeModel, 'configured' | 'composer'>;
  policy?: LiveCallPermission;
  options: StartCallOptions;
  previous: RetryContext | null;
  recovery: LiveStartRecovery;
  timeout?: ReturnType<typeof setTimeout>;
  lossTimer?: ReturnType<typeof setTimeout>;
  channelTimer?: ReturnType<typeof setTimeout>;
  settings?: ReturnType<typeof createLiveOptionSync>;
  agentId?: string;
  connected: boolean;
}

interface RetryContext {
  options: StartCallOptions;
  resume?: ResumeModel;
  recovery: LiveStartRecovery;
  connection?: LiveCallConnection | string;
  callId: string | null;
  cleanup: Promise<boolean>;
}

// Identity is local to a dial, including the time before getUserMedia resolves.
// A server call ID can be reused by a replacement service.
let attempt: DialAttempt | null = null;
let retry: RetryContext | null = null;
let activeDial: VoiceDial | null = null;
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

function releaseCallMedia(hangup = false) {
  const old = attempt;
  attempt = null;
  activeConnection = undefined;
  activeCallId = null;
  activeTurns = null;
  const unsubscribe = activeEventsStop;
  activeEventsStop = null;
  const dial = activeDial;
  activeDial = null;
  clearTimeout(old?.timeout);
  clearTimeout(old?.lossTimer);
  clearTimeout(old?.channelTimer);
  stopElapsedTimer();
  sessionSyncToken = confirmedSessionSyncToken = 0;
  captionBuffer = '';
  // Invalidate all callbacks before closing a channel that can synchronously
  // signal its own closure. A failed unsubscribe cannot retain the microphone.
  if (hangup) dial?.sendEvent(closeCallEvent());
  old?.controller.abort();
  dial?.close();
  try { unsubscribe?.(); } catch { /* Stream already detached. */ }
  ringback?.stop();
  if (persistentAudio) {
    persistentAudio.pause?.();
    persistentAudio.srcObject = null;
    persistentAudio = null;
  }
}

async function cleanupRemote(callId: string, connection?: LiveCallConnection | string) {
  try {
    await withLiveDeadline(resolveLiveClient().deleteSession(callId, connection), LIVE_CALL_CLEANUP_TIMEOUT_MS);
    logTelemetry({ category: 'live-call', action: 'live.cleanup', ok: true });
    return true;
  } catch (error) {
    logTelemetry({
      category: 'live-call', action: 'live.cleanup', ok: false,
      meta: { outcome: error instanceof CueMeshLiveError && error.code === 'timeout' ? 'timeout' : 'failed' },
    });
    return false;
  }
}

function closeReason(reason: unknown): DisconnectReason {
  if (typeof reason !== 'string') return 'remote';
  if (/expir|time.?limit/i.test(reason)) return 'expired';
  if (/replac/i.test(reason)) return 'replaced';
  if (/transport|network|disconnected/i.test(reason)) return 'transport';
  if (/unauthori[sz]ed|denied|forbidden/i.test(reason)) return 'denied';
  return 'remote';
}

function serviceFailure(cause: unknown): DisconnectReason | undefined {
  if (!(cause instanceof CueMeshLiveError)) return;
  if (cause.code === 'runtime_changed') return 'runtimeChanged';
  if (cause.code.startsWith('dcc_target') || cause.code === 'instance_unavailable') return 'target';
  if (cause.code === 'dcc_live_unsupported' || cause.code === 'unknown-slug') return 'diagnostics';
  if (cause.status === 410 || (cause.status === 404 && cause.code === 'not_found')) return 'expired';
  if (cause.status === 401 || cause.status === 403) return 'denied';
  if (cause.code === 'runtime_unreachable') return 'transport';
  if (cause.code === 'timeout') return 'timeout';
}

function disconnect(reason: DisconnectReason, remoteClosed = false, message?: string) {
  if (!attempt) return;
  const mediaIssue = isLiveCallMediaIssue(reason) ? reason : null;
  const state = useLiveCallStore.getState();
  const callId = activeCallId;
  const { options, connected, agentId, previous, recovery, modelDefaults } = attempt;
  const connection = activeConnection ?? recovery.connection;
  const sessionId = state.activeSessionId ?? options.sessionId;
  const saved: StartCallOptions = {
    ...options, sessionId, agentId: agentId ?? options.agentId,
    ...(callId && {
      // A transport receipt describes the old connection, not an explicit
      // voice preference. Read the current defaults again on a redial.
      ...(options.callModels === undefined && {
        model: state.activeModel, modelLabel: state.activeModelLabel, effort: state.activeEffort,
      }),
      permissionMode: state.activePermissionMode,
    }),
  };
  releaseCallMedia();
  logTelemetry({
    category: 'live-call', action: connected ? 'live.disconnect' : 'live.connect', ok: false,
    meta: { reason, remoteClosed },
  });
  const cleanup = callId && !remoteClosed ? cleanupRemote(callId, connection) : Promise.resolve(true);
  const resume = callId && connected && modelDefaults && state.activeModel && !state.modelFeedback &&
    options.sessionId === sessionId && options.agentId === agentId
    ? { ...modelDefaults, model: state.activeModel } : undefined;
  if (!callId || remoteClosed) {
    logTelemetry({ category: 'live-call', action: 'live.cleanup', ok: true, meta: { outcome: 'local' } });
  }
  // A failed redial owns no new call. Keep the last receipt and its original
  // cleanup result separate from the media we just released.
  retry = !callId && previous
    ? { ...previous, connection: previous.connection ?? connection }
    : { options: saved, connection, callId, cleanup, recovery, resume };
  const retrySessionId = blocksLiveCallRetry(mediaIssue) ? null : sessionId || null;
  useLiveCallStore.setState({
    ...idleCall,
    ...(retrySessionId && { muted: state.muted, speakerMuted: state.speakerMuted }),
    phase: remoteClosed ? 'ended' : 'error',
    mediaIssue,
    caption: mediaIssue ? liveCallMediaMessage(mediaIssue, i18n.t) : message || i18n.t(`liveCall.disconnect.${reason}`),
    retrySessionId,
  });
}

function policyCaption(cause: SessionPolicyError) {
  const key = cause.code === 'unsupported' ? 'policyUnsupported' : 'policyUnverified';
  const fallback = i18n.t(`executionPolicy.status.${cause.code}`, { defaultValue: i18n.t('liveCall.disconnect.denied') });
  return i18n.t(`liveCall.disconnect.${key}`, { defaultValue: fallback });
}

function terminalFailure(cause: unknown) {
  if (cause instanceof SessionPolicyError) {
    disconnect('denied', false, policyCaption(cause));
    return true;
  }
  const reason = serviceFailure(cause);
  if (reason !== 'expired' && reason !== 'runtimeChanged' && reason !== 'target') return false;
  disconnect(reason, reason !== 'target');
  return true;
}

function installOptionSync(owner: DialAttempt, callId: string, sessionId: string, receipt?: CueMeshLiveOptionsReceipt) {
  const connection = activeConnection;
  const target = owner.options.binding?.dccTarget;
  const current = () => attempt === owner && activeCallId === callId &&
    useLiveCallStore.getState().activeSessionId === sessionId;
  const settings: ReturnType<typeof createLiveOptionSync> = createLiveOptionSync({
    callId, sessionId, target, agentId: owner.agentId, signal: owner.controller.signal,
    permission: owner.policy?.mode,
    modelRevision: receipt?.modelRevision,
    current: () => current() && owner.settings === settings,
    state: useLiveCallStore.getState,
    publish: useLiveCallStore.setState,
    patch: ({ model, effort, expectedModelRevision }) =>
      resolveLiveClient().updateSession(callId, { model, effort, expectedModelRevision }, connection),
    read: () => resolveLiveClient().getSession(callId, connection),
    terminal: terminalFailure,
  }, receipt?.revision);
  owner.settings = settings;
}

function startElapsedTimer() {
  if (elapsedTimer !== null || typeof window === 'undefined') return;
  const owner = attempt;
  elapsedTimer = window.setInterval(() => {
    if (attempt !== owner) return;
    useLiveCallStore.setState((s) =>
      s.phase === 'live' || s.phase === 'thinking' ? { elapsedSec: s.elapsedSec + 1 } : s,
    );
  }, 1000);
}

export interface StartCallOptions extends DialModels {
  resolvePolicy?: (sessionId: string | null, agentId?: string | null) => Promise<LiveCallPermission>;
  /** Explicit dials can never toggle a call already started by another entry. */
  binding?: CallBinding;
  sessionId?: string | null;
  agentId?: string | null;
  context?: string | null;
  permissionMode?: string | null;
  channelNotOpenMessage?: string;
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

interface LiveCallStoreState extends LiveOptionState {
  activeAgentId: string | null;
  retrySessionId: string | null;
  mediaIssue: LiveCallMediaIssue | null;
  retryCall: (options?: LiveCallRunOptionsSync & Pick<DialModels, 'callModels'>) => Promise<void>;
  dismissDisconnect: () => void;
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
  voiceModelVerified: boolean;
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

  const readApproval = liveApprovals(callId);
  function approval(source: Parameters<typeof readApproval>[0], data: Record<string, unknown>) {
    if (activeTurns !== turns) return;
    const notice = readApproval(source, data, useLiveCallStore.getState().activeSessionId);
    if (!notice) return;
    const { sessionId } = notice;
    if (notice.kind === 'resolved') {
      const { runId, approvalId, before, after } = notice;
      if (before && useLiveCallStore.getState().progressLabel === before) {
        useLiveCallStore.setState({ progressLabel: after ?? '' });
      }
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('dcc:live-approval-resolved', { detail: { sessionId, runId, approvalId } }));
      }
    } else {
      if (notice.kind === 'ambiguous') {
        useLiveCallStore.setState({ caption: i18n.t('liveCall.chooseApproval') });
      } else if (notice.kind === 'requested') {
        useLiveCallStore.setState({ phase: 'thinking', progressLabel: notice.title });
      }
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('dcc:live-approval-requested', { detail: {
          sessionId, ...(notice.kind === 'requested' && { approval: data }),
        } }));
      }
    }
    return notice;
  }

  const turns = { connection, accept, approval, beginUtterance, interrupt, spokenStop };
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
  if (attempt?.policy && !attempt.policy.current()) {
    terminalFailure(new SessionPolicyError('stale'));
    return;
  }
  if (attempt?.options.binding?.targetAvailable?.() === false) {
    disconnect('target');
    return;
  }
  const utteranceSession = useLiveCallStore.getState().activeSessionId;
  const isCurrent = turns.beginUtterance();
  const enteredThinking = useLiveCallStore.getState().phase === 'live';
  appendUserTranscriptTurn(text);
  useLiveCallStore.setState((s) => ({
    phase: s.phase === 'live' ? 'thinking' : s.phase,
  }));
  // An explicit override here would rewrite the server's run model, racing
  // another client's selection and even undoing changes made by voice.
  void resolveLiveClient().postUtterance(callId, {
    text,
    utteranceId,
    final: true,
  }, turns.connection).then((ack) => {
    if (activeTurns !== turns || activeCallId !== callId || useLiveCallStore.getState().activeSessionId !== utteranceSession) return;
    if (typeof ack?.approvalResolved === 'boolean') {
      turns.approval('receipt', { ...ack });
      if (isCurrent() && enteredThinking && !useLiveCallStore.getState().progressLabel) {
        useLiveCallStore.setState({ phase: 'live' });
      }
      return;
    }
    if (!isCurrent()) return;
    // A model control does not create a task and will never send a terminal reply.
    if (ack.accepted && ack.control === 'model' && !ack.runId && enteredThinking) {
      const state = useLiveCallStore.getState();
      if (state.phase === 'thinking' && !state.progressLabel) useLiveCallStore.setState({ phase: 'live' });
      return;
    }
    // Spoken stop is already handled by CueMesh. A second interrupt could hit the next turn.
    turns.spokenStop(ack);
  }).catch((cause) => {
    if (!isCurrent() || terminalFailure(cause)) return;
    // A lost POST response does not end the call. A replayed event can still confirm it.
    useLiveCallStore.setState((state) => ({
      phase: state.progressLabel ? state.phase : 'live',
      caption: i18n.t('liveCall.utteranceFailed'),
    }));
  });
}

const idleCall = {
  ...emptyLiveOptions,
  phase: 'idle' as const,
  interruptStatus: 'ready' as const,
  activeAgentId: null,
  activeSessionId: null,
  retrySessionId: null,
  mediaIssue: null,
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
  voiceModelVerified: false,
  heard: '',
  caption: '',
  progressLabel: '',
  transcriptTurns: [],
  lastHangupSummary: null,
  audioStream: null,
  elapsedSec: 0,
};

export const useLiveCallStore = create<LiveCallStoreState>((set, get) => ({
  ...idleCall,
  ringbackStyle: readSavedRingback(),

  syncRunOptions: async (options) => {
    if (attempt?.policy && !attempt.policy.current()) {
      terminalFailure(new SessionPolicyError('stale'));
      return;
    }
    await attempt?.settings?.sync(options);
  },

  syncEnvironmentContext: async (env) => {
    const prev = get();
    // A bound call stays on its admitted conversation across view and DCC changes.
    if (prev.activeDccTarget || !isLiveCallActive(prev.phase)) return;
    const callId = activeCallId;
    const turns = activeTurns;
    // A sidebar selection while dialing, or a draft without an admitted
    // session, cannot supply the identity of an existing call.
    if (!callId && attempt) return;
    const requested = env.sessionId?.trim();
    const target = requested && !isDraftThreadId(requested) ? requested : null;
    if (callId && env.sessionId !== undefined && !target) return;
    const nextSessionId = target ?? prev.activeSessionId;
    // The live endpoint cannot transfer a verified session policy to another chat.
    if (attempt?.policy && nextSessionId !== prev.activeSessionId) return;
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

    const commit = (receipt?: CueMeshLiveOptionsReceipt) => {
      const switched = prev.activeSessionId !== nextSessionId;
      if (switched && attempt && callId && nextSessionId) {
        attempt.agentId = receipt?.agentId;
        installOptionSync(attempt, callId, nextSessionId, receipt);
      }
      set({
        ...(switched && {
          ...emptyLiveOptions,
          activeAgentId: receipt?.agentId ?? null,
          liveModelRevision: receipt?.modelRevision ?? null,
          activeModel: receipt?.model ?? null,
          activeModelLabel: receipt?.model ?? null,
          activeEffort: receipt?.effort ?? null,
          activePermissionMode: receipt?.permissionMode ?? null,
        }),
        activeSessionId: nextSessionId,
        activeEnvironmentLabel: nextLabel,
        activeProjectDir: nextProjectDir,
        activeDccApp: nextDccApp,
        activeRailView: nextRailView,
      });
      logTelemetry({
        category: 'live-call',
        action: 'live.environment.switched',
        meta: { switched },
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
      const ack = await withLiveDeadline(resolveLiveClient().updateSession(callId, {
        sessionId: nextSessionId,
        context: contextParts.join(' · ') || undefined,
      }, turns.connection), 8000, attempt?.controller.signal);
      if (!isCurrent()) return;
      // Options-only servers return HTTP 200 and the original session.
      // Only a matching receipt may advance the confirmed revision.
      if (ack?.callId !== callId || ack.sessionId !== nextSessionId) {
        throw new CueMeshLiveError('session_unconfirmed', 'Voice session change was not confirmed.', 0);
      }
      if (attempt?.policy && (!attempt.policy.current() || ack.permissionMode !== attempt.policy.mode)) {
        throw new SessionPolicyError('unverified');
      }
      confirmedSessionSyncToken = token;
      commit(ack);
    } catch (cause) {
      if (!isCurrent() || terminalFailure(cause)) return;
      // Non-fatal: older CueMesh backends may not accept sessionId/context on PATCH.
      // Keep the last confirmed identity; a later environment change retries.
      logTelemetry({
        category: 'live-call',
        level: 'warn',
        action: 'live.environment.sync_fallback',
        meta: { status: cause instanceof CueMeshLiveError ? cause.status : 0 },
      });
    }
  },

  interruptTurn: () => {
    if (!activeTurns || !['live', 'thinking'].includes(get().phase)) return Promise.resolve(null);
    return activeTurns.interrupt();
  },

  hangUp: async () => {
    retry?.recovery.discard();
    attempt?.recovery.discard();
    retry = null;
    if (!isLiveCallActive(get().phase)) {
      if (get().phase !== 'idle') set(idleCall);
      return;
    }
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
      meta: { elapsedSec: get().elapsedSec },
    });
    const connection = activeConnection;
    const callId = activeCallId;
    releaseCallMedia(true);
    playUiSound('call-end');
    set({ ...idleCall, lastHangupSummary: hangupSummary });
    if (callId) await cleanupRemote(callId, connection);
  },

  dismissDisconnect: () => {
    if (attempt || (!retry && !get().mediaIssue)) return;
    retry?.recovery.discard();
    retry = null;
    set(idleCall);
  },

  retryCall: async (options) => {
    if (!retry || attempt || blocksLiveCallRetry(get().mediaIssue)) return;
    const saved = retry.options;
    if (options && options.sessionId !== saved.sessionId) return;
    if (saved.binding && !saved.binding.stillCurrent(saved.sessionId)) {
      set({ caption: i18n.t('chat.dccTargetUnavailable') });
      return;
    }
    await get().toggleCall({ ...saved, ...options });
  },

  dismissHangupSummary: () => set({ lastHangupSummary: null }),

  toggleCall: async (options = {}) => {
    if (attempt || isLiveCallActive(get().phase)) return;
    const voiceDeps = transportHooks?.voiceDeps;
    if (!liveCallMediaAvailable(voiceDeps)) {
      set({ ...idleCall, phase: 'error', mediaIssue: 'unavailable', caption: liveCallMediaMessage('unavailable', i18n.t) });
      return;
    }
    const { binding } = options;
    const dccTarget = binding?.dccTarget && { ...binding.dccTarget };
    const previous = retry && retry.options.sessionId === options.sessionId ? retry : null;
    const sameConnection = !previous || isLiveConnectionCurrent(previous.connection);
    if (previous && (!sameConnection ||
        (previous.recovery.connection && (previous.options.agentId ?? null) !== (options.agentId ?? null)) ||
        !sameLiveTarget(previous.options.binding?.dccTarget, dccTarget) ||
        previous.options.binding?.stillCurrent(options.sessionId) === false)) {
      set({ caption: i18n.t(!sameConnection
        ? 'liveCall.disconnect.runtimeChanged' : 'chat.dccTargetUnavailable') });
      return;
    }
    if (binding && !binding.stillCurrent(options.sessionId)) {
      throw new Error(i18n.t('chat.dccTargetUnavailable'));
    }
    if (!previous) retry?.recovery.discard();
    const owner: DialAttempt = {
      controller: new AbortController(),
      recovery: previous?.recovery ?? new LiveStartRecovery(),
      options: {
        ...options, binding: binding && { ...binding, dccTarget },
        resolvePolicy: options.resolvePolicy ?? previous?.options.resolvePolicy,
      },
      previous,
      connected: false,
    };
    attempt = owner;
    retry = null;
    const { signal } = owner.controller;
    const cancelled = () => attempt !== owner;
    const fail = (reason: DisconnectReason, remoteClosed = false, message?: string) => {
      if (!cancelled()) disconnect(reason, remoteClosed, message);
    };
    const customTone = readCustomRingtone();
    const style = get().ringbackStyle;
    const input = createLiveInput();
    // Retry is a continuation of the same call intention, not a fresh dial.
    const silence = previous && previous.options.sessionId
      ? { muted: get().muted, speakerMuted: get().speakerMuted } : {};
    set({ ...idleCall, ...silence, phase: 'connecting', activeDccTarget: dccTarget ?? null });
    logTelemetry({ category: 'live-call', action: previous ? 'live.retry' : 'live.dial' });

    const connected = () => {
      if (cancelled()) return;
      clearTimeout(owner.lossTimer);
      owner.lossTimer = undefined;
      if (owner.connected || !activeCallId) return;
      owner.connected = true;
      clearTimeout(owner.timeout);
      ringback?.stop();
      startElapsedTimer();
      playUiSound('call-connect');
      logTelemetry({ category: 'live-call', action: 'live.connect', ok: true, meta: { retry: !!previous } });
      if (get().phase === 'connecting') set({ phase: 'live' });
    };

    try {
      ringback ??= new Ringback(browserRingbackDeps());
      ringback.setSource(customTone);
      ringback.start(style);
    } catch {
      // Audio autoplay may be restricted before first gesture.
    }

    try {
      if (cancelled()) return;
      const safeSessionId = isDraftThreadId(options.sessionId) ? null : (options.sessionId ?? null);
      const { resolvePolicy } = owner.options;
      if (resolvePolicy) {
        const policy = await withLiveDeadline(resolvePolicy(safeSessionId, options.agentId), 10_000, signal);
        if (cancelled()) return;
        if (!policy.current() || !policy.selected()) throw new SessionPolicyError('stale');
        owner.policy = policy;
        const stop = policy.watch(() => {
          if (!cancelled()) terminalFailure(new SessionPolicyError('unverified'));
        });
        signal.addEventListener('abort', stop, { once: true });
      }
      const requestedPerm = owner.policy?.mode ?? liveStartPermission(options.permissionMode);
      if (!owner.policy && requestedPerm !== 'read-only') throw new SessionPolicyError('unverified');
      const dialed = await withLiveDeadline(dialVoiceCall(liveCallVoiceDeps(voiceDeps), {
        signal,
        inputMuted: () => get().muted,
        onMediaEnded: () => fail(liveCallMediaAvailable(voiceDeps) ? 'media' : 'unavailable'),
        onEventsChannelClosed: () => fail('channel'),
        onEventsChannelOpen: () => clearTimeout(owner.channelTimer),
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
          }).catch(() => {
            if (el.srcObject === stream) fail('media');
          });
        },
        onRealtimeEvent: (event) => {
          if (cancelled()) return;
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
          if (mapped.kind === 'closed') fail(closeReason(mapped.reason));
          if (mapped.kind === 'error') fail(closeReason(mapped.message), false, mapped.message);
        },
        onConnectionState: (state) => {
          if (cancelled()) return;
          if (state === 'connected') {
            clearTimeout(owner.lossTimer);
            owner.lossTimer = undefined;
            if (activeEventsStop) connected();
          } else if (state === 'disconnected') {
            // ICE may recover on its own after a short network change.
            owner.lossTimer ??= setTimeout(() => fail('transport'), 4000);
          } else if (state === 'failed' || state === 'closed') {
            fail('transport');
          }
        },
      }), 30_000, signal);

      if (cancelled()) {
        // Hang-up arrived while dialing: close the mic/peer that arrived late.
        dialed.close();
        return;
      }

      activeDial = dialed;
      requireLiveCallMedia(voiceDeps);
      dialed.setMuted(get().muted);
      set({ audioStream: dialed.stream as unknown as MediaStream });

      const client = resolveLiveClient();
      if (client.prepareOrigin) {
        // Prepare the managed listener outside the 3000 ms config deadline so
        // fresh dials without a server session start an offline listener first.
        // Pin only when the retry context holds a captured connection.
        const pinListener = !!(previous?.connection ?? previous?.recovery.connection);
        await withLiveDeadline(client.prepareOrigin(pinListener), 30_000, signal);
        if (cancelled()) return;
      }
      const liveCfg = await withLiveDeadline(client.getConfig(), 3000, signal).catch(cause => {
        // Older servers may lack /api/v1/live/config. Never swallow transient or
        // auth failures and silently dial with substituted models or voice.
        if (cause instanceof CueMeshLiveError && [404, 405, 501].includes(cause.status)) return null;
        throw cause instanceof CueMeshLiveError ? cause
          : new CueMeshLiveError('runtime_unreachable', 'Voice service is unavailable.', 0);
      });
      if (cancelled()) return;
      const {
        model: effectiveModel, label: requestedLabel, effort: effectiveEffort,
        voice: effectiveVoice, voiceModel: effectiveVoiceModel, configured, composer,
      } = dialModels(options, liveCfg, previous?.resume);
      owner.modelDefaults = { configured, composer };
      // Omitting the model on the wire would still apply the account default.
      if (options.callModels !== undefined && effectiveModel === null && configured) {
        fail('start', false, [i18n.t('liveCall.model.unavailable'), i18n.t('voiceSettings.execModelFollow')].join(' '));
        return;
      }

      let previousCallId: string | undefined;
      if (previous?.callId && !(await previous.cleanup)) {
        if (cancelled()) return;
        // Reconfirm the receipt before asking the client to retire this ID.
        try {
          const old = await withLiveDeadline(
            resolveLiveClient().getSession(previous.callId, previous.connection), 3000, signal,
          );
          const owned = !!safeSessionId && old.callId === previous.callId && old.sessionId === safeSessionId &&
            sameLiveTarget(dccTarget, old.dccTarget) && old.agentId === previous.options.agentId;
          if (!owned) previous.callId = null;
          else if (old.agentId === options.agentId) previousCallId = old.callId;
        } catch (cause) {
          // Preserve the receipt across transport errors, but never reuse a
          // missing call ID or one that returned a contradictory identity.
          if (serviceFailure(cause) === 'expired' ||
              (cause instanceof CueMeshLiveError && cause.code === 'session_unconfirmed')) {
            previous.callId = null;
          }
        }
      }
      if (cancelled()) return;
      if (binding && !binding.stillCurrent(safeSessionId)) {
        fail('target');
        return;
      }
      if (previous && !isLiveConnectionCurrent(previous.connection)) {
        fail('runtimeChanged', true);
        return;
      }
      if (owner.policy && (!owner.policy.current() || !owner.policy.selected())) throw new SessionPolicyError('stale');
      requireLiveCallMedia(voiceDeps);
      logTelemetry({ category: 'live-call', action: previous ? 'live.retry.dispatch' : 'live.dial.dispatch',
        meta: { bound: !!dccTarget, scopedCleanup: !!previousCallId } });
      const start = resolveLiveClient().startSession({
        sdp: dialed.offerSdp,
        signal,
        recovery: owner.recovery,
        stillCurrent: () => {
          if (cancelled()) return false;
          // The client can await target verification before it posts the offer.
          requireLiveCallMedia(voiceDeps);
          return (!owner.policy || (owner.policy.current() && owner.policy.selected())) &&
            binding?.stillCurrent(safeSessionId) !== false &&
            sameLiveTarget(dccTarget, binding?.dccTarget) && (!dccTarget || binding?.targetAvailable?.() !== false);
        },
        ...(dccTarget && { dccTarget }),
        sessionId: safeSessionId,
        agentId: options.agentId ?? null,
        voice: effectiveVoice,
        voiceModel: effectiveVoiceModel,
        provider: 'auto',
        source: 'desktop',
        context: options.context ?? null,
        replaceExisting: !!previousCallId,
        previousCallId,
        model: effectiveModel,
        effort: effectiveEffort,
        permissionMode: requestedPerm,
      });

      // The native HTTP bridge may finish long after cancellation. Dispose
      // its owned receipt without letting it touch a subsequent dial.
      const started = await withLiveDeadline(start.then((receipt) => {
        if (!receipt.callId || !receipt.sessionId || (safeSessionId && receipt.sessionId !== safeSessionId) ||
            (options.agentId && receipt.agentId && options.agentId !== receipt.agentId)) {
          throw new CueMeshLiveError('session_unconfirmed', 'The voice conversation was not confirmed.', 0);
        }
        const connection = receipt.connection ?? receipt.origin;
        if (cancelled()) {
          if (receipt.callId !== activeCallId && sameLiveTarget(dccTarget, receipt.dccTarget) &&
              (!options.agentId || receipt.agentId === options.agentId)) void cleanupRemote(receipt.callId, connection);
        } else {
          // Take ownership before the next microtask. Hang-up can run between
          // the receipt callback and the continuation of the bounded wait.
          activeCallId = receipt.callId;
          activeConnection = connection;
          owner.previous = null;
        }
        return receipt;
      }), 45_000, signal);
      if (cancelled()) return;
      if (!sameLiveTarget(dccTarget, started.dccTarget) || binding?.stillCurrent(safeSessionId) === false) {
        fail('target');
        return;
      }
      owner.agentId = started.agentId ?? options.agentId ?? undefined;
      if (started.permissionMode !== undefined && started.permissionMode !== requestedPerm) {
        throw new SessionPolicyError('unverified');
      }
      if (owner.policy) {
        // The pinned start receipt omits permissionMode. Verify the scoped GET
        // before applying an answer or subscribing to server-owned utterances.
        const [confirmed] = await withLiveDeadline(Promise.all([
          resolveLiveClient().getSession(started.callId, activeConnection),
          owner.policy.verify(started.sessionId),
        ]), 10_000, signal);
        if (cancelled()) return;
        if (!owner.policy.current() || !owner.policy.selected() || !owner.agentId ||
            confirmed?.callId !== started.callId || confirmed.sessionId !== started.sessionId ||
            confirmed.agentId !== owner.agentId || !sameLiveTarget(dccTarget, confirmed.dccTarget) ||
            confirmed.permissionMode !== requestedPerm) throw new SessionPolicyError('unverified');
      }
      const turns = createLiveTurns(started.callId, activeConnection);
      activeTurns = turns;
      const resolvedModel = started.model === undefined ? effectiveModel : started.model;
      const resolvedLabel = resolvedModel === effectiveModel ? requestedLabel : resolvedModel;
      const modelMismatch = effectiveModel != null && started.model !== undefined && started.model !== effectiveModel;
      const startReceipt = started.lastModelReceipt;
      const startReceiptStatus = startReceipt?.status;
      const startModelFeedback = startReceiptStatus === 'rejected'
        ? 'rejected'
        : modelMismatch ||
          (startReceiptStatus !== undefined &&
            (startReceiptStatus !== 'verified' || startReceipt?.reportedModel !== started.model))
          ? 'unconfirmed'
          : null;
      installOptionSync(owner, started.callId, started.sessionId, started);
      set({
        provider: started.provider,
        voice: started.voice ?? null,
        voiceModel: started.voiceModel ?? null,
        voiceModelVerified: !!started.voiceModel && started.voiceModelVerified === true,
        activeAgentId: owner.agentId ?? null,
        activeSessionId: started.sessionId,
        liveModelRevision: started.modelRevision ?? null,
        activeModel: resolvedModel,
        activeModelLabel: resolvedLabel,
        // An explicit null receipt (e.g. after unsupported_effort fallback)
        // is authoritative: never restore the rejected requested effort.
        activeEffort: started.effort !== undefined ? started.effort : effectiveEffort,
        activePermissionMode: owner.policy?.mode ?? started.permissionMode ?? null,
        modelFeedback: startModelFeedback,
      });

      await withLiveDeadline(dialed.applyAnswer(started.sdp), 15_000, signal);
      if (cancelled()) return;
      if (owner.policy && (!owner.policy.current() || !owner.policy.selected())) throw new SessionPolicyError('stale');
      if (binding?.stillCurrent(safeSessionId) === false) {
        fail('target');
        return;
      }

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

      let rejectedModelUtterance: string | undefined;
      const stop = resolveLiveClient().subscribeEvents(started.callId, (ev) => {
        if (cancelled() || activeTurns !== turns ||
            (ev.data.callId != null && ev.data.callId !== started.callId) ||
            (ev.data.sessionId != null && ev.data.sessionId !== get().activeSessionId)) return;
        if (ev.event === 'live.closed') {
          fail(closeReason(ev.data.reason), true);
          return;
        }
        if (ev.data.dccTarget != null && !sameLiveTarget(dccTarget, ev.data.dccTarget)) {
          fail('target');
          return;
        }
        if (ev.event === 'live.options.updated' || ev.event === 'live.options.rejected' || ev.event === 'live.run.model') {
          const denied = owner.settings?.event(ev);
          if (denied) rejectedModelUtterance = denied;
          return;
        }
        if (dccTarget && ev.event === 'live.transcript.done' && binding?.targetAvailable?.() === false) {
          fail('target');
          return;
        }
        if (ev.event === 'live.transcript.ignored') {
          return;
        }
        if (ev.event === 'live.transcript.rejected') {
          if (ev.data.code === 'dcc_target_changed' || ev.data.code === 'instance_unavailable') fail('target');
          else if (ev.data.code === 'not_found') fail('expired', true);
          else if (owner.policy && (ev.data.code === 'forbidden' || ev.data.code === 'auth_required')) {
            // A denied spoken model switch also produces a transcript rejection.
            if (!rejectedModelUtterance || rejectedModelUtterance !== ev.data.utteranceId) fail('denied');
            rejectedModelUtterance = undefined;
          } else {
            const code = typeof ev.data.code === 'string' ? ev.data.code.trim() : '';
            const serverMsg = typeof ev.data.message === 'string' ? ev.data.message.trim() : '';
            const rejectionCaption = (() => {
              switch (code) {
                case 'unsupported_model':
                case 'invalid_model':
                  return i18n.t('liveCall.rejection.unsupportedModel');
                case 'unsupported_effort':
                case 'invalid_effort':
                  return i18n.t('liveCall.rejection.unsupportedEffort');
                case 'model_revision_conflict':
                  return i18n.t('liveCall.rejection.modelRevisionConflict');
                case 'model_unavailable':
                case 'model_catalog_unavailable':
                  return i18n.t('liveCall.rejection.modelUnavailable');
                case 'task_conflict':
                case 'call_in_progress':
                  return i18n.t('liveCall.rejection.taskConflict');
                case 'rate_limited':
                  return i18n.t('liveCall.rejection.rateLimited');
                default:
                  return serverMsg ? serverMsg.slice(0, 200) : i18n.t('liveCall.utteranceFailed');
              }
            })();
            set({ phase: 'live', caption: rejectionCaption, progressLabel: '' });
          }
          return;
        }
        if (ev.event === 'live.approval.audit' || ev.event === 'live.approval.resolved') {
          const approval = turns.approval(ev.event === 'live.approval.audit' ? 'audit' : 'resolved', ev.data);
          if (approval?.kind === 'blocked') {
            pushOpenAiRealtimeUpdate(
              '[CueMesh Approval Policy] Ask the user to choose an option in the app. Voice approval is unavailable.',
              true,
            );
          } else if (approval?.kind === 'ambiguous') {
            pushOpenAiRealtimeUpdate('[CueMesh Approval Policy] Multiple actions are pending. Ask the user to choose a card.', true);
          }
          return;
        }
        if (!turns.accept(ev)) return;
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
          const approval = turns.approval('requested', ev.data);
          if (approval?.kind !== 'requested') return;
          const title = approval.title;
          const detail = typeof ev.data.detail === 'string' ? ev.data.detail : '';
          pushOpenAiRealtimeUpdate(
            `[CueMesh Approval Needed] ${title}${detail ? ` (${detail})` : ''}`,
            true,
          );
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
              if (dccTarget && /unknown-slug|dcc_diagnostics__get_instance_info/i.test(text)) {
                fail('diagnostics');
                return;
              }
              const classified = classifyTurnFailure(text);
              const friendly = [
                i18n.t(classified.titleKey, classified.defaultTitle),
                i18n.t(classified.hintKey, classified.defaultHint),
                classified.rawDetail,
              ].filter(Boolean).join(' ');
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
                detail: { sessionId: get().activeSessionId },
              }),
            );
          }
        }
      }, {
        origin: started.origin,
        connection: started.connection,
        onResume: () => {
          if (cancelled()) return;
          if (owner.policy) {
            void withLiveDeadline(owner.policy.verify(started.sessionId), 10_000, signal).catch((error) => {
              if (!cancelled()) terminalFailure(error instanceof SessionPolicyError
                ? error : new SessionPolicyError('unverified'));
            });
          }
          void owner.settings?.refresh(true);
        },
        onError: (cause) => {
          if (cancelled() || terminalFailure(cause)) return;
          if (cause instanceof CueMeshLiveError && cause.status === 404) fail('expired', true);
          else fail(serviceFailure(cause) ?? 'transport');
        },
      });
      if (cancelled()) {
        stop();
        return;
      }
      activeEventsStop = stop;
      const state = dialed.connectionState();
      if (state === 'connected' || state === null) connected();
      else if (state === 'failed' || state === 'closed') fail('transport');
      else owner.timeout = setTimeout(() => fail('timeout'), 15_000);
      if (!cancelled() && dialed.eventsChannelState() !== 'open') {
        owner.channelTimer = setTimeout(() => {
          if (dialed.eventsChannelState() !== 'open') fail('channel', false, options.channelNotOpenMessage);
        }, 15_000);
      }
    } catch (error) {
      if (cancelled()) return;
      if (error instanceof SessionPolicyError) {
        fail('denied', false, policyCaption(error));
        return;
      }
      if (error instanceof LiveCallMediaError) {
        fail(error.issue);
        return;
      }
      const reason = serviceFailure(error);
      fail(reason ?? 'start', false, reason ? undefined : describeLiveCallError(error));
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
