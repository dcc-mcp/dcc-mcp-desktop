/**
 * CueMesh HTTP + SSE client for server-owned Live Calls.
 *
 * The frontend is strictly parameter pass-through: it negotiates local WebRTC
 * SDP, forwards final user utterances with an idempotent `utteranceId`, and
 * consumes sequenced SSE events (`live.*`) while CueMesh owns the upstream
 * voice provider and delegates every utterance into the existing session.
 */

import {
  isLoopbackOriginForPort,
  resolveCueMeshOrigin,
  setDesktopCueMeshOrigin,
  usesManagedCueMeshOrigin,
} from '../platform/platformAdapter';
import { getCueMeshHostStatus, startEcosystemService } from './workbenchCommands';
import { resolveScopedCueMeshSseHeaders } from './surfaceBridgeClient';
import { loopbackAwareFetch as fetch } from './tauriLoopbackFetch';
import { livePermissionChange, liveStartPermission } from './liveCallPolicy';
import { invoke } from '@tauri-apps/api/core';
import type { LiveDccTarget } from '@dcc-mcp/live-call/types';

/** Client-only identity check. The initial credential never becomes a field in a receipt. */
export interface LiveCallConnection {
  readonly origin: string;
  readonly sameAccount: () => boolean;
}



export type CueMeshLiveVideoMode = 'webrtc_video' | 'image_frames' | 'none';
export type CueMeshLiveVideoControlAction =
  | 'pause'
  | 'stop'
  | 'revoke'
  | 'expire'
  | 'disconnect';

export interface CueMeshLiveVideoLimits {
  maxWidth: number;
  maxHeight: number;
  maxFps: number;
  maxBitrateKbps: number;
  maxFrameBytes: number;
  maxShareDurationSec: number;
}

export interface CueMeshLiveVideoCapability {
  provider: string;
  voiceModel: string;
  transport: string;
  mode: CueMeshLiveVideoMode;
  verified: boolean;
  verifiedCodecs: string[];
  limits?: CueMeshLiveVideoLimits | null;
  unavailableReasons?: string[];
}

export interface CueMeshLiveVideoConfigV1 {
  version: number;
  capabilities: CueMeshLiveVideoCapability[];
}

export interface CueMeshLiveVideoRequest {
  version: 1;
  mode: CueMeshLiveVideoMode;
  codec?: string | null;
  shareId: string;
  generation: number;
  expiresAtMs?: number | null;
}

export interface CueMeshLiveVideoAccepted {
  version: number;
  mode: CueMeshLiveVideoMode;
  codec?: string | null;
  shareId: string;
  generation: number;
  callId: string;
  provider: string;
  transport: string;
  state: 'active' | 'paused' | 'inactive' | 'stopped';
  direction: string;
  limits?: CueMeshLiveVideoLimits | null;
  negotiatedAtMs?: number | null;
  expiresAtMs?: number | null;
  stoppedReason?: string | null;
}

export interface CueMeshLiveVideoControl {
  version: 1;
  action: CueMeshLiveVideoControlAction;
  shareId: string;
  generation: number;
  reason?: string | null;
}

export interface CueMeshLiveVideoControlResult {
  callId: string;
  sessionId?: string | null;
  accepted: boolean;
  acknowledged: boolean;
  duplicate: boolean;
  ignored?: boolean;
  generationInvalidated?: boolean;
  ackMode?: 'peer_ack' | 'local_fenced';
  state?: 'paused' | 'stopped';
  shareId?: string;
  generation?: number;
  reason?: string;
}


/** Runtime evidence for a single admitted turn, separate from the next-turn selection. */
export interface CueMeshLiveModelReceipt {
  callId: string;
  sourceCallId: string | null;
  sessionId: string;
  runId: string;
  model: string | null;
  modelRevision: number;
  reportedModel: string | null;
  status: 'verified' | 'unverified' | 'mismatch' | 'rejected';
}

export interface CueMeshLiveOptionsReceipt {
  callId: string;
  sessionId?: string | null;
  agentId?: string;
  dccTarget?: LiveDccTarget;
  model?: string | null;
  effort?: string | null;
  permissionMode?: string | null;
  lastSeq?: number;
  revision?: number;
  modelRevision?: number;
  lastModelReceipt?: CueMeshLiveModelReceipt | null;
  liveVideo?: CueMeshLiveVideoControlResult | CueMeshLiveVideoAccepted | null;
}

export interface CueMeshLiveSessionResponse extends CueMeshLiveOptionsReceipt {
  /** Captured locally at negotiation, never selected by the server. */
  origin?: string;
  connection?: LiveCallConnection;
  sessionId: string;
  provider: string;
  voiceModel?: string | null;
  /** Only an upstream confirmation can distinguish the effective voice model from the request. */
  voiceModelVerified?: boolean;
  sdp: string;
  eventsUrl: string;
  voice: string;
  contextReceipt?: Record<string, unknown>;
}

export interface CueMeshLiveApprovalConfig {
  mode: 'ui' | 'voice' | 'auto';
  voice_max_risk: 'none' | 'read' | 'write';
  always_ui: string[];
}

export interface CueMeshLiveConfig {
  approval: CueMeshLiveApprovalConfig;
  voice_model?: string | null;
  voice?: string | null;
  execution_model?: string | null;
  execution_effort?: string | null;
  liveVideoV1?: CueMeshLiveVideoConfigV1 | null;
}

export interface CueMeshLiveUtteranceResponse {
  accepted: boolean;
  control?: 'model' | 'approval' | 'status' | 'stop';
  model?: string | null;
  modelRevision?: number;
  runId?: string;
  interrupted?: boolean;
  cancelledRunId?: string | null;
  buffered?: boolean;
  approvalResolved?: boolean;
  requiresUi?: boolean;
  callId?: string;
  sessionId?: string;
  reason?: string;
  decision?: string;
  approvalId?: string;
  risk?: string;
}

export type CueMeshLiveInterruptResponse = {
  accepted: true;
  transport: 'client_managed';
} & ({ interrupted: true; runId: string } | { interrupted: false; runId: null });

export interface CueMeshLiveEvent {
  seq: number;
  event: string;
  data: Record<string, unknown>;
}

export class CueMeshLiveError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status: number) {
    super(message);
    this.name = 'CueMeshLiveError';
    this.code = code;
    this.status = status;
  }
}

/** Bound native IPC as well as browser requests. An AbortSignal cannot cancel a Tauri invoke. */
export async function withLiveDeadline<T>(operation: Promise<T>, ms: number, signal?: AbortSignal): Promise<T> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let abort: (() => void) | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new CueMeshLiveError('timeout', 'Voice request timed out.', 0)), ms);
        if (!signal) return;
        abort = () => reject(signal.reason);
        if (signal.aborted) abort();
        else signal.addEventListener('abort', abort, { once: true });
      }),
    ]);
  } finally {
    clearTimeout(timeout);
    if (abort) signal?.removeEventListener('abort', abort);
  }
}

function readBearerToken(): string | null {
  try {
    const raw = typeof window !== 'undefined' ? window.localStorage.getItem('cuemesh_token') : null;
    return raw && raw.trim() ? raw.trim() : null;
  } catch {
    return null;
  }
}

function authHeaders(extra: Record<string, string> = {}): Record<string, string> {
  const token = readBearerToken();
  return token ? { ...extra, Authorization: `Bearer ${token}` } : extra;
}

export function matchesLiveConnection(origin: string, headers: Record<string, string>): boolean {
  return origin === resolveCueMeshOrigin() && headers.Authorization === authHeaders().Authorization;
}

async function parseError(response: Response): Promise<CueMeshLiveError> {
  try {
    const body = (await response.json()) as { code?: unknown; error?: unknown };
    const code = typeof body.code === 'string' && body.code ? body.code : `http_${response.status}`;
    const message =
      typeof body.error === 'string' && body.error
        ? body.error
        : `CueMesh live request failed (${response.status})`;
    if (/startProof|[a-f0-9]{64}/i.test(code + ' ' + message)) {
      return new CueMeshLiveError(/^[a-z_]{1,48}$/.test(code) ? code : 'live_request_failed',
        'Voice request failed.', response.status);
    }
    return new CueMeshLiveError(code, message, response.status);
  } catch {
    return new CueMeshLiveError(
      `http_${response.status}`,
      `CueMesh live request failed (${response.status})`,
      response.status,
    );
  }
}

export const LIVE_CALL_CLEANUP_TIMEOUT_MS = 2500;
let preparingLocalVoice: Promise<string> | undefined;

function runtimeUnavailable(): CueMeshLiveError {
  return new CueMeshLiveError('runtime_unreachable', '当前 CueMesh 地址不可用。请等本地服务就绪后重试。', 0);
}

async function liveStartOrigin(pinListener: boolean): Promise<string> {
  const selected = resolveCueMeshOrigin();
  if (!usesManagedCueMeshOrigin(selected)) return selected;

  // Share only listener preparation. Never retry or coalesce an SDP POST.
  if (!preparingLocalVoice) {
    preparingLocalVoice = (async () => {
      let host = await withLiveDeadline(getCueMeshHostStatus(), 5000);
      if (!host?.online) {
        await withLiveDeadline(startEcosystemService('cuemesh'), 15_000);
        host = await withLiveDeadline(getCueMeshHostStatus(), 5000);
      }
      if (!host?.online || !isLoopbackOriginForPort(host.loopback_url, host.port)) {
        throw runtimeUnavailable();
      }
      return host.loopback_url;
    })().finally(() => {
      preparingLocalVoice = undefined;
    });
  }
  const actual = await preparingLocalVoice.catch(() => { throw runtimeUnavailable(); });
  const current = resolveCueMeshOrigin();
  // The old call was verified on the selected listener only.
  if (!usesManagedCueMeshOrigin(current) || (current !== selected && current !== actual) ||
      (pinListener && actual !== selected)) {
    throw new CueMeshLiveError('runtime_changed', 'CueMesh 连接已切换，请重新发起通话。', 0);
  }
  if (!setDesktopCueMeshOrigin(actual)) throw runtimeUnavailable();
  return actual;
}

/** Ensure the managed local voice listener is online before reading config or dialing. */
export async function prepareCueMeshLiveOrigin(pinListener = false): Promise<string> {
  return liveStartOrigin(pinListener);
}

/**
 * Best-effort prewarm of CueMesh's live voice lane and Codex model catalog so
 * subsequent dials validate models and connect faster. Safe on older CueMesh
 * servers that do not expose `/api/v1/live/prewarm`.
 */
export async function prewarmCueMeshLiveSession(params: {
  agentId?: string | null;
  provider?: 'auto' | 'codex' | 'gemini' | 'openai' | 'local-webrtc';
  signal?: AbortSignal;
} = {}): Promise<boolean> {
  try {
    const origin = resolveCueMeshOrigin();
    const response = await fetch(`${origin}/api/v1/live/prewarm`, {
      method: 'POST',
      redirect: 'error',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        agentId: params.agentId ?? undefined,
        provider: params.provider ?? 'auto',
      }),
      signal: params.signal,
    });
    return response.ok;
  } catch {
    return false;
  }
}

interface PendingStart {
  connection: LiveCallConnection;
  sessionId: string;
  agentId: string | null;
  target?: LiveDccTarget;
  candidates: string[];
}

// Only the HTTP boundary can read the values. The dial owns an opaque lifetime,
// never a serializable credential or a caller-provided replacement proof.
const pendingStarts = new WeakMap<LiveStartRecovery, PendingStart>();
const maxUnresolvedStarts = 3;

export class LiveStartRecovery {
  get connection() { return pendingStarts.get(this)?.connection; }
  discard() { pendingStarts.delete(this); }
}

function freshStartProof(): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function startCueMeshLiveSession(params: {
  recovery?: LiveStartRecovery;
  stillCurrent?: () => boolean;
  sdp: string;
  signal?: AbortSignal;
  dccTarget?: LiveDccTarget;
  sessionId?: string | null;
  agentId?: string | null;
  voice?: string | null;
  voiceModel?: string | null;
  provider?: 'auto' | 'codex' | 'gemini' | 'openai' | 'local-webrtc';
  source?: string;
  context?: string | null;
  /** Local intent only. Retire the verified call by ID before a normal offer. */
  replaceExisting?: boolean;
  previousCallId?: string;
  model?: string | null;
  effort?: string | null;
  permissionMode?: string | null;
  liveVideo?: CueMeshLiveVideoRequest | null;
}): Promise<CueMeshLiveSessionResponse> {
  const { dccTarget: selected, sessionId, agentId, replaceExisting = false, previousCallId } = params;
  const permissionMode = liveStartPermission(params.permissionMode);
  if (replaceExisting && (!targetIdentifier(sessionId) || !targetIdentifier(previousCallId) ||
      !/^[A-Za-z0-9_-]+$/.test(previousCallId))) {
    throw new CueMeshLiveError('session_unconfirmed', 'The voice conversation was not confirmed.', 0);
  }
  if (selected !== undefined && (
    !targetIdentifier(selected?.app) || !targetIdentifier(selected.instanceId) ||
    !Number.isSafeInteger(selected.pid) || selected.pid < 1 || selected.pid > 0xffff_ffff
  )) {
    throw new CueMeshLiveError('dcc_target_invalid', 'Select a valid DCC instance before calling.', 0);
  }
  // Snapshot before listener preparation. Only these three fields cross the wire.
  const dccTarget = selected && { app: selected.app, instanceId: selected.instanceId, pid: selected.pid };
  const { recovery } = params;
  if (sessionId != null && !targetIdentifier(sessionId)) {
    throw new CueMeshLiveError('session_unconfirmed', 'The voice conversation was not confirmed.', 0);
  }
  const previous = recovery && pendingStarts.get(recovery);
  if (previous) {
    callOrigin(previous.connection);
    if (previous.sessionId !== sessionId || previous.agentId !== (agentId ?? null) ||
        previous.target?.app !== dccTarget?.app || previous.target?.instanceId !== dccTarget?.instanceId ||
        previous.target?.pid !== dccTarget?.pid) {
      throw new CueMeshLiveError('session_unconfirmed', 'The original voice target has changed.', 0);
    }
  }
  const initialBearer = readBearerToken();
  params.signal?.throwIfAborted();
  const origin = await liveStartOrigin(replaceExisting || !!previous);
  params.signal?.throwIfAborted();
  const connection = previous?.connection ?? Object.freeze({ origin, sameAccount: () => initialBearer === readBearerToken() });
  callOrigin(connection);
  if (dccTarget && typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window &&
      usesManagedCueMeshOrigin(origin)) {
    // The native host checks only its own embedded adapter. An external
    // service must never trigger diagnostics against a local instance.
    await invoke('verify_live_call_target', { origin, target: dccTarget }).catch((reason) => {
      const code = typeof reason === 'string' && [
        'timeout', 'runtime_changed', 'dcc_target_changed', 'dcc_target_unconfirmed', 'dcc_target_invalid',
      ].includes(reason) ? reason : 'dcc_live_unsupported';
      throw new CueMeshLiveError(code, 'The DCC voice target could not be verified.', 0);
    });
    params.signal?.throwIfAborted();
    callOrigin(connection);
  }
  if (replaceExisting) {
    // A different client can acquire the chat between the ownership GET and
    // this offer. A call-scoped DELETE cannot retire that client's new call.
    await withLiveDeadline(
      deleteCueMeshLiveSession(previousCallId, connection), LIVE_CALL_CLEANUP_TIMEOUT_MS, params.signal,
    );
    params.signal?.throwIfAborted();
    callOrigin(connection);
  }
  const cleanModel =
    params.model && params.model.trim() && params.model.trim().toLowerCase() !== 'default'
      ? params.model.trim()
      : undefined;
  const cleanVoiceModel =
    params.voiceModel &&
    params.voiceModel.trim() &&
    params.voiceModel.trim().toLowerCase() !== 'default'
      ? params.voiceModel.trim()
      : undefined;
  if (params.stillCurrent?.() === false) {
    throw new CueMeshLiveError('dcc_target_changed', 'The original voice target has changed.', 0);
  }
  params.signal?.throwIfAborted();
  callOrigin(connection);
  const route = dccTarget ? 'dcc-sessions' : 'sessions';
  const prior = recovery && pendingStarts.get(recovery);
  if (prior && prior !== previous) {
    throw new CueMeshLiveError('session_unconfirmed', 'A newer voice attempt is pending.', 0);
  }
  const startProof = sessionId ? freshStartProof() : undefined;
  const previousStartProof = prior?.candidates[0];
  // Record before dispatch so a deadline can retire the peer while IPC is still pending.
  const pending = startProof && sessionId && recovery ? {
    connection, sessionId, agentId: agentId ?? null, target: dccTarget,
    candidates: [startProof, ...(prior?.candidates ?? [])].slice(0, maxUnresolvedStarts),
  } : undefined;
  if (pending && recovery) pendingStarts.set(recovery, pending);
  const cleanEffort = params.effort?.trim() || undefined;
  const buildOfferBody = (effort?: string) => JSON.stringify({
    sdp: params.sdp,
    sessionId: sessionId ?? undefined,
    startProof,
    previousStartProof,
    dccTarget,
    agentId: agentId ?? undefined,
    voice: params.voice ?? undefined,
    voiceModel: cleanVoiceModel,
    provider: params.provider ?? 'auto',
    source: params.source ?? 'desktop',
    context: dccTarget ? undefined : params.context ?? undefined,
    replaceExisting: false,
    model: cleanModel,
    effort,
    permissionMode,
    liveVideo: params.liveVideo ?? undefined,
  });
  let response = await fetch(`${origin}/api/v1/live/${route}`, {
    method: 'POST',
    redirect: 'error',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: buildOfferBody(cleanEffort),
  }).catch(() => {
    throw runtimeUnavailable();
  });
  if (!response.ok) {
    let error = await parseError(response);
    // A 422 unsupported_effort rejects before creating any call/WebRTC session
    // (e.g. saved reasoning effort not advertised by the newly chosen model).
    // Retry once without `effort` so CueMesh picks the model's fast live effort.
    if (response.status === 422 && error.code === 'unsupported_effort' && cleanEffort) {
      if (params.stillCurrent?.() === false) {
        throw new CueMeshLiveError('dcc_target_changed', 'The original voice target has changed.', 0);
      }
      params.signal?.throwIfAborted();
      callOrigin(connection);
      response = await fetch(`${origin}/api/v1/live/${route}`, {
        method: 'POST',
        redirect: 'error',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: buildOfferBody(undefined),
      }).catch(() => {
        throw runtimeUnavailable();
      });
      if (!response.ok) {
        error = await parseError(response);
      }
    }
    if (!response.ok) {
      if (pending && recovery && pendingStarts.get(recovery) === pending &&
          ![408, 502, 504].includes(response.status)) {
        // A rejected offer cannot own the slot. After a conflict try another
        // ambiguous candidate only on the next explicit dial, never automatically.
        if (!prior) recovery.discard();
        else {
          const [first, ...rest] = prior.candidates;
          pendingStarts.set(recovery, response.status === 409 ? { ...prior, candidates: [...rest, first] } : prior);
        }
      }
      if (dccTarget && ((response.status === 404 && error.code === 'http_404')
        || response.status === 405 || response.status === 501)) {
        throw new CueMeshLiveError('dcc_live_unsupported', 'This service does not support DCC calls.', response.status);
      }
      throw error;
    }
  }
  const receipt = await response.json().catch(() => {
    if (!dccTarget) throw new CueMeshLiveError('session_unconfirmed', 'The voice response was lost.', response.status);
    throw new CueMeshLiveError('dcc_target_unconfirmed', 'The DCC call target was not confirmed.', response.status);
  });
  callOrigin(connection);
  if (!dccTarget && (receipt?.dccTarget != null || (sessionId != null && (
    receipt?.sessionId !== sessionId || (agentId != null && receipt.agentId !== agentId)
    || !targetIdentifier(receipt.callId) || !/^[A-Za-z0-9_-]+$/.test(receipt.callId)
    || typeof receipt.sdp !== 'string' || !receipt.sdp.trim()
  )))) {
    throw new CueMeshLiveError('session_unconfirmed', 'The voice conversation was not confirmed.', response.status);
  }
  if (dccTarget) {
    const actual = receipt?.dccTarget;
    const validCall = typeof receipt?.callId === 'string' && /^[A-Za-z0-9_-]+$/.test(receipt.callId);
    const sameSession = targetIdentifier(receipt?.sessionId)
      && (sessionId == null || receipt.sessionId === sessionId)
      && (agentId == null || receipt.agentId === agentId);
    if (!validCall || !sameSession
      || typeof receipt.sdp !== 'string' || !receipt.sdp.trim()
      || actual?.app !== dccTarget.app || actual.instanceId !== dccTarget.instanceId
      || actual.pid !== dccTarget.pid) {
      // A foreign session ID is not authority to terminate somebody else's call.
      if (validCall && sameSession && sessionId) {
        void deleteCueMeshLiveSession(receipt.callId, connection).catch(() => undefined);
      }
      throw new CueMeshLiveError('dcc_target_unconfirmed', 'The DCC call target was not confirmed.', response.status);
    }
  }
  const { sessionId: admitted, provider, voiceModel, voiceModelVerified, sdp, eventsUrl, voice, liveVideo } = receipt;
  const options = liveOptions(receipt);
  if (pending && recovery && pendingStarts.get(recovery) === pending) recovery.discard();
  return {
    ...options,
    sessionId: admitted,
    provider,
    voiceModel,
    ...(voiceModelVerified !== undefined && { voiceModelVerified: voiceModelVerified === true }),
    sdp,
    eventsUrl,
    voice,
    origin,
    connection,
    ...(liveVideo !== undefined && { liveVideo: (liveVideo ?? null) as CueMeshLiveVideoAccepted | null }),
  };
}

function targetIdentifier(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.trim() === value
    && !/[\u0000-\u001f\u007f]/.test(value) && new TextEncoder().encode(value).length <= 200;
}

export async function getCueMeshLiveConfig(): Promise<CueMeshLiveConfig> {
  const origin = resolveCueMeshOrigin();
  const response = await fetch(`${origin}/api/v1/live/config`, {
    method: 'GET',
    headers: authHeaders(),
  });
  if (!response.ok) {
    throw await parseError(response);
  }
  return (await response.json()) as CueMeshLiveConfig;
}

export async function patchCueMeshLiveConfig(
  config: CueMeshLiveConfig,
): Promise<CueMeshLiveConfig> {
  const origin = resolveCueMeshOrigin();
  const response = await fetch(`${origin}/api/v1/live/config`, {
    method: 'PATCH',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(config),
  });
  if (!response.ok) {
    throw await parseError(response);
  }
  return (await response.json()) as CueMeshLiveConfig;
}

function isRevision(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function nullableIdentifier(value: unknown): value is string | null {
  return value === null || targetIdentifier(value);
}

/** Never retain history, provider diagnostics, or credential fields from model receipts. */
export function liveModelEvidence(raw: unknown): CueMeshLiveModelReceipt | null {
  if (!raw || typeof raw !== 'object') return null;
  const { callId, sourceCallId, sessionId, runId, model, modelRevision, reportedModel, status } =
    raw as Record<string, unknown>;
  if (!targetIdentifier(callId) || !targetIdentifier(sessionId) || !targetIdentifier(runId) ||
      !nullableIdentifier(sourceCallId) || !isRevision(modelRevision) ||
      !nullableIdentifier(model) || !nullableIdentifier(reportedModel) ||
      (status !== 'verified' && status !== 'unverified' && status !== 'mismatch' && status !== 'rejected')) return null;
  return { callId, sourceCallId, sessionId, runId, model, modelRevision, reportedModel, status };
}

function liveOptions(value: CueMeshLiveOptionsReceipt): CueMeshLiveOptionsReceipt {
  const { callId, sessionId, agentId, dccTarget, model, effort, permissionMode, lastSeq, revision, modelRevision, liveVideo } = value;
  const evidence = liveModelEvidence(value.lastModelReceipt);
  if ((dccTarget != null && (!targetIdentifier(dccTarget.app) || !targetIdentifier(dccTarget.instanceId) ||
        !Number.isSafeInteger(dccTarget.pid) || dccTarget.pid < 1 || dccTarget.pid > 0xffff_ffff)) ||
      [revision, lastSeq, modelRevision].some(n => n !== undefined && !isRevision(n)) ||
      [model, agentId, effort, permissionMode].some(id => id != null && !targetIdentifier(id)) ||
      (value.lastModelReceipt != null && (!evidence || evidence.callId !== callId || evidence.sourceCallId !== callId ||
        evidence.sessionId !== sessionId || evidence.modelRevision !== modelRevision || evidence.model !== model))) {
    throw new CueMeshLiveError('model_unconfirmed', 'Could not confirm live model options.', 0);
  }
  return {
    callId, sessionId, agentId, model, effort, permissionMode, lastSeq, revision, modelRevision,
    ...(dccTarget && { dccTarget: { app: dccTarget.app, instanceId: dccTarget.instanceId, pid: dccTarget.pid } }),
    ...(value.lastModelReceipt !== undefined && { lastModelReceipt: evidence }),
    ...(liveVideo !== undefined && { liveVideo }),
  };
}

/** The GET also contains conversation history. Keep only the call's execution state. */
export async function getCueMeshLiveSession(
  callId: string,
  connection?: LiveCallConnection | string,
): Promise<CueMeshLiveOptionsReceipt> {
  const origin = callOrigin(connection);
  const response = await fetch(`${origin}/api/v1/live/sessions/${encodeURIComponent(callId)}`, {
    method: 'GET',
    redirect: 'error',
    cache: 'no-store',
    headers: authHeaders(),
  });
  if (!response.ok) throw await parseError(response);
  const result = await response.json();
  callOrigin(connection);
  if (result?.callId !== callId || !targetIdentifier(result.sessionId)) {
    throw new CueMeshLiveError('session_unconfirmed', 'The voice conversation was not confirmed.', response.status);
  }
  return liveOptions(result);
}

export async function updateCueMeshLiveSession(
  callId: string,
  params: {
    model?: string | null;
    expectedModelRevision?: number;
    effort?: string | null;
    permissionMode?: string | null;
    sessionId?: string | null;
    context?: string | null;
    liveVideo?: CueMeshLiveVideoControl | null;
  },
  connection?: LiveCallConnection | string,
): Promise<CueMeshLiveOptionsReceipt | null> {
  const origin = callOrigin(connection);
  if (params.expectedModelRevision !== undefined && !isRevision(params.expectedModelRevision)) {
    throw new CueMeshLiveError('invalid_model_revision', 'Invalid live model revision.', 0);
  }
  const payload: Record<string, unknown> = {
    expectedModelRevision: params.expectedModelRevision,
    model: params.model !== undefined ? (params.model?.trim() || 'default') : undefined,
    effort: params.effort?.trim() || undefined,
    permissionMode: livePermissionChange(params.permissionMode),
    liveVideo: params.liveVideo ?? undefined,
  };
  if (params.sessionId !== undefined && params.sessionId?.trim()) {
    payload.sessionId = params.sessionId.trim();
  }
  if (params.context !== undefined && params.context?.trim()) {
    payload.context = params.context.trim();
  }
  let response = await fetch(`${origin}/api/v1/live/sessions/${encodeURIComponent(callId)}`, {
    method: 'PATCH',
    redirect: 'error',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    const error = await parseError(response);
    // When switching models together with a carried-over effort that the new
    // model does not advertise, retry once without `effort` so CueMesh applies
    // the model's fast live effort instead of aborting the model switch.
    if (response.status === 422 && error.code === 'unsupported_effort'
        && params.model !== undefined && payload.effort !== undefined) {
      callOrigin(connection);
      const retryPayload = { ...payload, effort: undefined };
      response = await fetch(`${origin}/api/v1/live/sessions/${encodeURIComponent(callId)}`, {
        method: 'PATCH',
        redirect: 'error',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(retryPayload),
      });
      if (!response.ok) {
        throw await parseError(response);
      }
    } else {
      throw error;
    }
  }
  const result: CueMeshLiveOptionsReceipt | null = await response.json();
  callOrigin(connection);
  if (params.liveVideo !== undefined && result?.callId === undefined && result?.sessionId === undefined) {
    const lv = result?.liveVideo;
    if (lv && 'accepted' in lv && lv.callId === callId) {
      return result;
    }
    throw new CueMeshLiveError('session_unconfirmed', 'The voice conversation was not confirmed.', response.status);
  }
  if (result?.callId !== callId || !targetIdentifier(result.sessionId)) {
    throw new CueMeshLiveError('session_unconfirmed', 'The voice conversation was not confirmed.', response.status);
  }
  return liveOptions(result);
}

export async function controlCueMeshLiveVideo(
  callId: string,
  control: CueMeshLiveVideoControl,
  connection?: LiveCallConnection | string,
): Promise<CueMeshLiveVideoControlResult | null> {
  const result = await updateCueMeshLiveSession(callId, { liveVideo: control }, connection);
  if (!result?.liveVideo || !('accepted' in result.liveVideo)) return null;
  return result.liveVideo;
}

export function isLiveConnectionCurrent(connection?: LiveCallConnection | string): boolean {
  try {
    callOrigin(connection);
    return true;
  } catch {
    return false;
  }

}

function callOrigin(expected?: LiveCallConnection | string): string {
  const origin = resolveCueMeshOrigin();
  const expectedOrigin = typeof expected === 'string' ? expected : expected?.origin;
  if ((expectedOrigin !== undefined && expectedOrigin !== origin)
      || (typeof expected === 'object' && !expected.sameAccount())) {
    throw new CueMeshLiveError('runtime_changed', 'The voice service has changed.', 0);
  }
  return origin;
}

export async function postCueMeshLiveUtterance(
  callId: string,
  params: {
    text: string;
    utteranceId: string;
    final?: boolean;
    model?: string | null;
    effort?: string | null;
    permissionMode?: string | null;
  },
  connection?: LiveCallConnection | string,
): Promise<CueMeshLiveUtteranceResponse> {
  const origin = callOrigin(connection);
  const cleanModel =
    params.model && params.model.trim() && params.model.trim().toLowerCase() !== 'default'
      ? params.model.trim()
      : undefined;
  const response = await fetch(`${origin}/api/v1/live/sessions/${encodeURIComponent(callId)}/utterances`, {
    method: 'POST',
    redirect: 'error',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      text: params.text,
      utteranceId: params.utteranceId,
      final: params.final ?? true,
      model: cleanModel,
      effort: params.effort?.trim() || undefined,
      permissionMode: livePermissionChange(params.permissionMode),
    }),
  });
  if (!response.ok) {
    throw await parseError(response);
  }
  const result = await response.json();
  callOrigin(connection);
  return result as CueMeshLiveUtteranceResponse;
}

/** A second POST could cancel the next queued turn. Never restart, redirect or replay it. */
export async function interruptCueMeshLiveSession(
  callId: string,
  connection?: LiveCallConnection | string,
): Promise<CueMeshLiveInterruptResponse> {
  const origin = callOrigin(connection);
  const unconfirmed = (status: number) =>
    new CueMeshLiveError('interrupt_unconfirmed', 'The voice interrupt was not confirmed.', status);
  const response = await fetch(`${origin}/api/v1/live/sessions/${encodeURIComponent(callId)}/interrupt`, {
    method: 'POST',
    headers: authHeaders(),
    redirect: 'error',
  }).catch(() => { throw unconfirmed(0); });
  if (!response.ok) {
    const error = await parseError(response);
    // CueMesh returns a structured not_found for an expired call. Older routers return a bare 404.
    if ((response.status === 404 && error.code === 'http_404') || response.status === 405 || response.status === 501) {
      throw new CueMeshLiveError('interrupt_unsupported', 'Voice interrupt is unavailable.', response.status);
    }
    throw error;
  }
  const result = await response.json().catch(() => null);
  callOrigin(connection);
  if (response.status !== 202 || result?.accepted !== true || result.transport !== 'client_managed') {
    throw unconfirmed(response.status);
  }
  if (result.interrupted === true && typeof result.runId === 'string' && result.runId.trim()) return result;
  if (result.interrupted === false && result.runId === null) return result;
  throw unconfirmed(response.status);
}

export async function deleteCueMeshLiveSession(callId: string, connection?: LiveCallConnection | string): Promise<void> {
  // Hang-up always releases local audio, even when the old server is no longer accessible.
  let origin: string;
  try { origin = callOrigin(connection); } catch { return; }
  const response = await fetch(`${origin}/api/v1/live/sessions/${encodeURIComponent(callId)}`, {
    method: 'DELETE',
    redirect: 'error',
    headers: authHeaders(),
  });
  if (!response.ok && response.status !== 404 && response.status !== 410) throw await parseError(response);
}

/**
 * Subscribe to CueMesh's sequenced live-call SSE stream using `fetch` so Bearer
 * auth headers work in both Tauri WebView and browser runtimes.
 */
export function subscribeCueMeshLiveEvents(
  callId: string,
  onEvent: (event: CueMeshLiveEvent) => void,
  options: {
    origin?: string;
    connection?: LiveCallConnection;
    after?: number;
    onError?: (err: unknown) => void;
    onResume?: () => void;
  } = {},
): () => void {
  const controller = new AbortController();
  const origin = options.connection?.origin ?? options.origin ?? resolveCueMeshOrigin();
  const initialBearer = readBearerToken();
  const connection = options.connection ?? { origin, sameAccount: () => initialBearer === readBearerToken() };
  let lastSeq = options.after ?? 0;
  let retries = 0;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;

  // CueMesh sends a keepalive every 15 seconds. A silent socket can remain
  // open indefinitely after a network change without delivering EOF.
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  const armWatchdog = () => {
    clearTimeout(watchdog);
    watchdog = setTimeout(() => {
      if (controller.signal.aborted) return;
      controller.abort();
      options.onError?.(new CueMeshLiveError('stream_timeout', 'Voice events timed out.', 0));
    }, 45_000);
  };
  const run = async () => {
    try {
      armWatchdog();
      callOrigin(connection);
      const sseHeaders = await resolveScopedCueMeshSseHeaders(origin, { Accept: 'text/event-stream' });
      if (controller.signal.aborted) return;
      callOrigin(connection);
      const url = `${origin}/api/v1/live/sessions/${encodeURIComponent(callId)}/events?after=${lastSeq}`;
      // Always use native streaming fetch for SSE (loopbackAwareFetch buffers full body).
      const response = await globalThis.fetch(url, {
        method: 'GET',
        redirect: 'error',
        headers: sseHeaders,
        signal: controller.signal,
      });
      if (!response.ok || !response.body) {
        throw await parseError(response);
      }
      callOrigin(connection);
      if (controller.signal.aborted) return;
      if (retries > 0) options.onResume?.();
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (!controller.signal.aborted) {
        const { value, done } = await reader.read();
        if (controller.signal.aborted) return;
        armWatchdog();
        callOrigin(connection);
        if (done) throw new Error('Live event stream ended before live.closed');
        buffer += decoder.decode(value, { stream: true });
        let boundary: RegExpExecArray | null;
        while (!controller.signal.aborted && (boundary = /\r?\n\r?\n/.exec(buffer))) {
          const chunk = buffer.slice(0, boundary.index);
          buffer = buffer.slice(boundary.index + boundary[0].length);
          let eventName = 'message';
          let eventId: number | undefined;
          const dataLines: string[] = [];
          for (const rawLine of chunk.split(/\r?\n/)) {
            if (rawLine.startsWith('event:')) {
              eventName = rawLine.slice(6).trim();
            } else if (rawLine.startsWith('id:')) {
              eventId = Number(rawLine.slice(3).trim());
            } else if (rawLine.startsWith('data:')) {
              dataLines.push(rawLine.slice(5).trim());
            }
          }
          if (!dataLines.length) continue;
          let data: Record<string, unknown>;
          try {
            const payload = dataLines.join('\n');
            data = JSON.parse(payload, /startProof/i.test(payload)
              ? (key, value) => /^(?:previous)?startProof$/i.test(key) ? undefined : value
              : undefined);
          } catch {
            continue;
          }
          if (!data || typeof data !== 'object' || Array.isArray(data)) continue;
          if (data.callId !== undefined && data.callId !== callId) continue;
          // The SSE id indexes this call's history. A forwarded payload can have its own seq.
          const seq = eventId ?? data.seq;
          if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq <= lastSeq) continue;
          lastSeq = seq;
          retries = 0;
          if (eventName === 'live.run.model') {
            const receipt = liveModelEvidence(data);
            if (!receipt) continue;
            data = { ...receipt };
          }
          onEvent({ seq, event: eventName, data });
          if (eventName === 'live.closed') {
            controller.abort();
            return;
          }
        }
      }
    } catch (err) {
      if (controller.signal.aborted) return;
      // Resume only the read stream. Never replay a transcript or an interrupt.
      if (retries < 3 && (!(err instanceof CueMeshLiveError) || err.status >= 500)) {
        retryTimer = setTimeout(run, 500 * 2 ** retries++);
      } else {
        controller.abort();
        options.onError?.(err);
      }
    } finally {
      clearTimeout(watchdog);
    }
  };

  void run();
  return () => {
    controller.abort();
    clearTimeout(retryTimer);
    clearTimeout(watchdog);
  };
}



