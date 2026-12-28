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

export interface CueMeshLiveSessionResponse {
  callId: string;
  dccTarget?: LiveDccTarget;
  /** Captured locally at negotiation, never selected by the server. */
  origin?: string;
  connection?: LiveCallConnection;
  sessionId: string;
  agentId?: string;
  provider: string;
  model?: string | null;
  effort?: string | null;
  voiceModel?: string | null;
  sdp: string;
  eventsUrl: string;
  voice: string;
  liveVideo?: CueMeshLiveVideoAccepted | null;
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
  runId?: string;
  interrupted?: boolean;
  cancelledRunId?: string | null;
  buffered?: boolean;
  approvalResolved?: boolean;
  requiresUi?: boolean;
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

async function parseError(response: Response): Promise<CueMeshLiveError> {
  try {
    const body = (await response.json()) as { code?: unknown; error?: unknown };
    const code = typeof body.code === 'string' && body.code ? body.code : `http_${response.status}`;
    const message =
      typeof body.error === 'string' && body.error
        ? body.error
        : `CueMesh live request failed (${response.status})`;
    return new CueMeshLiveError(code, message, response.status);
  } catch {
    return new CueMeshLiveError(
      `http_${response.status}`,
      `CueMesh live request failed (${response.status})`,
      response.status,
    );
  }
}

let preparingLocalVoice: Promise<string> | undefined;

function runtimeUnavailable(): CueMeshLiveError {
  return new CueMeshLiveError('runtime_unreachable', '当前 CueMesh 地址不可用。请等本地服务就绪后重试。', 0);
}

async function liveStartOrigin(): Promise<string> {
  const selected = resolveCueMeshOrigin();
  if (!usesManagedCueMeshOrigin(selected)) return selected;

  // Share only listener preparation. Never retry or coalesce an SDP POST.
  if (!preparingLocalVoice) {
    preparingLocalVoice = (async () => {
      let host = await getCueMeshHostStatus();
      if (!host?.online) {
        await startEcosystemService('cuemesh');
        host = await getCueMeshHostStatus();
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
  if (!usesManagedCueMeshOrigin(current) || (current !== selected && current !== actual)) {
    throw new CueMeshLiveError('runtime_changed', 'CueMesh 连接已切换，请重新发起通话。', 0);
  }
  if (!setDesktopCueMeshOrigin(actual)) throw runtimeUnavailable();
  return actual;
}

export async function startCueMeshLiveSession(params: {
  sdp: string;
  dccTarget?: LiveDccTarget;
  sessionId?: string | null;
  agentId?: string | null;
  voice?: string | null;
  voiceModel?: string | null;
  provider?: 'auto' | 'codex' | 'gemini' | 'openai' | 'local-webrtc';
  source?: string;
  context?: string | null;
  replaceExisting?: boolean;
  model?: string | null;
  effort?: string | null;
  permissionMode?: string | null;
  liveVideo?: CueMeshLiveVideoRequest | null;
}): Promise<CueMeshLiveSessionResponse> {
  const { dccTarget: selected, sessionId, agentId } = params;
  if (selected !== undefined && (
    !targetIdentifier(selected?.app) || !targetIdentifier(selected.instanceId) ||
    !Number.isSafeInteger(selected.pid) || selected.pid < 1 || selected.pid > 0xffff_ffff
  )) {
    throw new CueMeshLiveError('dcc_target_invalid', 'Select a valid DCC instance before calling.', 0);
  }
  // Snapshot before listener preparation. Only these three fields cross the wire.
  const dccTarget = selected && { app: selected.app, instanceId: selected.instanceId, pid: selected.pid };
  const initialBearer = readBearerToken();
  const origin = await liveStartOrigin();
  const connection = { origin, sameAccount: () => initialBearer === readBearerToken() };
  callOrigin(connection);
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
  const route = dccTarget ? 'dcc-sessions' : 'sessions';
  const response = await fetch(`${origin}/api/v1/live/${route}`, {
    method: 'POST',
    redirect: 'error',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      sdp: params.sdp,
      sessionId: sessionId ?? undefined,
      dccTarget,
      agentId: agentId ?? undefined,
      voice: params.voice ?? undefined,
      voiceModel: cleanVoiceModel,
      provider: params.provider ?? 'auto',
      source: params.source ?? 'desktop',
      context: dccTarget ? undefined : params.context ?? undefined,
      replaceExisting: params.replaceExisting ?? false,
      model: cleanModel,
      effort: params.effort?.trim() || undefined,
      permissionMode: params.permissionMode?.trim() || undefined,
      liveVideo: params.liveVideo ?? undefined,
    }),
  }).catch(() => {
    throw runtimeUnavailable();
  });
  if (!response.ok) {
    const error = await parseError(response);
    if (dccTarget && ((response.status === 404 && error.code === 'http_404')
      || response.status === 405 || response.status === 501)) {
      throw new CueMeshLiveError('dcc_live_unsupported', 'This service does not support DCC calls.', response.status);
    }
    throw error;
  }
  const receipt = await response.json().catch((error) => {
    if (!dccTarget) throw error;
    throw new CueMeshLiveError('dcc_target_unconfirmed', 'The DCC call target was not confirmed.', response.status);
  });
  callOrigin(connection);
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
      if (validCall && sameSession && sessionId) void deleteCueMeshLiveSession(receipt.callId, connection);
      throw new CueMeshLiveError('dcc_target_unconfirmed', 'The DCC call target was not confirmed.', response.status);
    }
  }
  return { ...receipt, origin, connection };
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

export async function updateCueMeshLiveSession(
  callId: string,
  params: {
    model?: string | null;
    effort?: string | null;
    permissionMode?: string | null;
    sessionId?: string | null;
    context?: string | null;
    liveVideo?: CueMeshLiveVideoControl | null;
  },
  connection?: LiveCallConnection | string,
): Promise<{
  callId: string;
  sessionId?: string | null;
  model?: string | null;
  effort?: string | null;
  permissionMode?: string | null;
  context?: string | null;
  liveVideo?: CueMeshLiveVideoControlResult | CueMeshLiveVideoAccepted | null;
} | null> {
  const origin = callOrigin(connection);
  const payload: Record<string, unknown> = {
    model: params.model !== undefined ? (params.model?.trim() || 'default') : undefined,
    effort: params.effort?.trim() || undefined,
    permissionMode: params.permissionMode?.trim() || undefined,
  };
  if (params.sessionId !== undefined && params.sessionId?.trim()) {
    payload.sessionId = params.sessionId.trim();
  }
  if (params.context !== undefined && params.context?.trim()) {
    payload.context = params.context.trim();
  }
  if (params.liveVideo !== undefined) {
    payload.liveVideo = params.liveVideo ?? undefined;
  }
  const response = await fetch(`${origin}/api/v1/live/sessions/${encodeURIComponent(callId)}`, {
    method: 'PATCH',
    redirect: 'error',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    throw await parseError(response);
  }
  const result = await response.json();
  callOrigin(connection);
  return result as {
    callId: string;
    sessionId?: string | null;
    model?: string | null;
    effort?: string | null;
    permissionMode?: string | null;
    context?: string | null;
    liveVideo?: CueMeshLiveVideoControlResult | CueMeshLiveVideoAccepted | null;
  };
}

/**
 * Stop or revoke a share without interrupting the audio call or its run.
 *
 * This is a transport helper only. The caller must obtain and validate the
 * liveVideoV1 capability, local consent, and the accepted call binding.
 */
export async function controlCueMeshLiveVideo(
  callId: string,
  control: CueMeshLiveVideoControl,
  connection?: LiveCallConnection | string,
): Promise<CueMeshLiveVideoControlResult | null> {
  const result = await updateCueMeshLiveSession(callId, { liveVideo: control }, connection);
  if (!result?.liveVideo || !('accepted' in result.liveVideo)) return null;
  return result.liveVideo;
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
      permissionMode: params.permissionMode?.trim() || undefined,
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
  await fetch(`${origin}/api/v1/live/sessions/${encodeURIComponent(callId)}`, {
    method: 'DELETE',
    redirect: 'error',
    headers: authHeaders(),
  }).catch(() => undefined);
}

/**
 * Subscribe to CueMesh's sequenced live-call SSE stream using `fetch` so Bearer
 * auth headers work in both Tauri WebView and browser runtimes.
 */
export function subscribeCueMeshLiveEvents(
  callId: string,
  onEvent: (event: CueMeshLiveEvent) => void,
  options: { origin?: string; connection?: LiveCallConnection; after?: number; onError?: (err: unknown) => void } = {},
): () => void {
  const controller = new AbortController();
  const origin = options.connection?.origin ?? options.origin ?? resolveCueMeshOrigin();
  const initialBearer = readBearerToken();
  const connection = options.connection ?? { origin, sameAccount: () => initialBearer === readBearerToken() };
  let lastSeq = options.after ?? 0;
  let retries = 0;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;

  const run = async () => {
    try {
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
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (!controller.signal.aborted) {
        const { value, done } = await reader.read();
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
            data = JSON.parse(dataLines.join('\n'));
          } catch {
            continue;
          }
          if (!data || typeof data !== 'object' || Array.isArray(data)) continue;
          // The SSE id indexes this call's history. A forwarded payload can have its own seq.
          const seq = eventId ?? data.seq;
          if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq <= lastSeq) continue;
          lastSeq = seq;
          retries = 0;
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
    }
  };

  void run();
  return () => {
    controller.abort();
    clearTimeout(retryTimer);
  };
}
