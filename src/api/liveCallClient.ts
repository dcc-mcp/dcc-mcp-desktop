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

export interface CueMeshLiveSessionResponse {
  callId: string;
  sessionId: string;
  agentId?: string;
  provider: string;
  model?: string | null;
  effort?: string | null;
  voiceModel?: string | null;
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
}

export interface CueMeshLiveUtteranceResponse {
  accepted: boolean;
  runId?: string;
  buffered?: boolean;
  approvalResolved?: boolean;
  requiresUi?: boolean;
  decision?: string;
  approvalId?: string;
  risk?: string;
}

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
  sessionId?: string | null;
  agentId?: string | null;
  voice?: string | null;
  voiceModel?: string | null;
  provider?: 'auto' | 'codex' | 'gemini' | 'openai';
  source?: string;
  context?: string | null;
  replaceExisting?: boolean;
  model?: string | null;
  effort?: string | null;
  permissionMode?: string | null;
}): Promise<CueMeshLiveSessionResponse> {
  const origin = await liveStartOrigin();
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
  const response = await fetch(`${origin}/api/v1/live/sessions`, {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      sdp: params.sdp,
      sessionId: params.sessionId ?? undefined,
      agentId: params.agentId ?? undefined,
      voice: params.voice ?? undefined,
      voiceModel: cleanVoiceModel,
      provider: params.provider ?? 'auto',
      source: params.source ?? 'desktop',
      context: params.context ?? undefined,
      replaceExisting: params.replaceExisting ?? false,
      model: cleanModel,
      effort: params.effort?.trim() || undefined,
      permissionMode: params.permissionMode?.trim() || undefined,
    }),
  }).catch(() => {
    throw runtimeUnavailable();
  });
  if (!response.ok) {
    throw await parseError(response);
  }
  return (await response.json()) as CueMeshLiveSessionResponse;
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
  },
): Promise<{
  callId: string;
  sessionId?: string | null;
  model?: string | null;
  effort?: string | null;
  permissionMode?: string | null;
  context?: string | null;
} | null> {
  const origin = resolveCueMeshOrigin();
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
  const response = await fetch(`${origin}/api/v1/live/sessions/${encodeURIComponent(callId)}`, {
    method: 'PATCH',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    throw await parseError(response);
  }
  return (await response.json()) as {
    callId: string;
    sessionId?: string | null;
    model?: string | null;
    effort?: string | null;
    permissionMode?: string | null;
    context?: string | null;
  };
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
): Promise<CueMeshLiveUtteranceResponse> {
  const origin = await liveStartOrigin();
  const cleanModel =
    params.model && params.model.trim() && params.model.trim().toLowerCase() !== 'default'
      ? params.model.trim()
      : undefined;
  const response = await fetch(`${origin}/api/v1/live/sessions/${encodeURIComponent(callId)}/utterances`, {
    method: 'POST',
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
  return (await response.json()) as CueMeshLiveUtteranceResponse;
}

export async function deleteCueMeshLiveSession(callId: string): Promise<void> {
  const origin = resolveCueMeshOrigin();
  await fetch(`${origin}/api/v1/live/sessions/${encodeURIComponent(callId)}`, {
    method: 'DELETE',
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
  options: { after?: number; onError?: (err: unknown) => void } = {},
): () => void {
  const controller = new AbortController();
  let lastSeq = options.after ?? 0;

  const run = async () => {
    const origin = resolveCueMeshOrigin();
    const url = `${origin}/api/v1/live/sessions/${encodeURIComponent(callId)}/events?after=${lastSeq}`;
    const sseHeaders = await resolveScopedCueMeshSseHeaders(origin, {
      Accept: 'text/event-stream',
    });
    try {
      // Always use native streaming fetch for SSE (loopbackAwareFetch buffers full body).
      const response = await globalThis.fetch(url, {
        method: 'GET',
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
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let boundary = buffer.indexOf('\n\n');
        while (boundary !== -1) {
          const chunk = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          let eventName = 'message';
          let eventId = lastSeq;
          const dataLines: string[] = [];
          for (const rawLine of chunk.split(/\r?\n/)) {
            if (rawLine.startsWith('event:')) {
              eventName = rawLine.slice(6).trim();
            } else if (rawLine.startsWith('id:')) {
              const parsed = Number.parseInt(rawLine.slice(3).trim(), 10);
              if (Number.isFinite(parsed)) eventId = parsed;
            } else if (rawLine.startsWith('data:')) {
              dataLines.push(rawLine.slice(5).trim());
            }
          }
          if (dataLines.length > 0) {
            try {
              const data = JSON.parse(dataLines.join('\n')) as Record<string, unknown>;
              const seq = typeof data.seq === 'number' ? data.seq : eventId;
              if (seq > lastSeq) {
                lastSeq = seq;
                onEvent({ seq, event: eventName, data });
              }
            } catch {
              // Ignore malformed heartbeat/comment frames.
            }
          }
          boundary = buffer.indexOf('\n\n');
        }
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        options.onError?.(err);
      }
    }
  };

  void run();
  return () => controller.abort();
}
