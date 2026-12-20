/**
 * CueMesh HTTP + SSE client for server-owned Live Calls.
 *
 * The frontend is strictly parameter pass-through: it negotiates local WebRTC
 * SDP, forwards final user utterances with an idempotent `utteranceId`, and
 * consumes sequenced SSE events (`live.*`) while CueMesh owns the upstream
 * voice provider and delegates every utterance into the existing session.
 */

import { resolveCueMeshOrigin } from '../platform/platformAdapter';
import { resolveScopedCueMeshSseHeaders } from './surfaceBridgeClient';
import { loopbackAwareFetch as fetch } from './tauriLoopbackFetch';
import type { LiveDccTarget } from '@dcc-mcp/live-call/types';

export interface CueMeshLiveSessionResponse {
  callId: string;
  dccTarget?: LiveDccTarget;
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

export async function startCueMeshLiveSession(params: {
  sdp: string;
  dccTarget?: LiveDccTarget;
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
  const { dccTarget: selected, sessionId, agentId } = params;
  if (selected !== undefined && (
    !targetIdentifier(selected.app) || !targetIdentifier(selected.instanceId) ||
    !Number.isSafeInteger(selected.pid) || selected.pid < 1 || selected.pid > 0xffff_ffff
  )) {
    throw new CueMeshLiveError('dcc_target_invalid', 'Select a valid DCC instance before calling.', 0);
  }
  // Snapshot before the request. Only the stable identity fields cross the wire.
  const dccTarget = selected && { app: selected.app, instanceId: selected.instanceId, pid: selected.pid };
  const origin = resolveCueMeshOrigin();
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
    }),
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
      // A foreign session ID is not authority to terminate another call.
      if (validCall && sameSession && sessionId) void deleteCueMeshLiveSession(receipt.callId);
      throw new CueMeshLiveError('dcc_target_unconfirmed', 'The DCC call target was not confirmed.', response.status);
    }
  }
  return receipt as CueMeshLiveSessionResponse;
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
  },
): Promise<{
  callId: string;
  model?: string | null;
  effort?: string | null;
  permissionMode?: string | null;
} | null> {
  const origin = resolveCueMeshOrigin();
  const response = await fetch(`${origin}/api/v1/live/sessions/${encodeURIComponent(callId)}`, {
    method: 'PATCH',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      model: params.model !== undefined ? (params.model?.trim() || 'default') : undefined,
      effort: params.effort?.trim() || undefined,
      permissionMode: params.permissionMode?.trim() || undefined,
    }),
  });
  if (!response.ok) {
    throw await parseError(response);
  }
  return (await response.json()) as {
    callId: string;
    model?: string | null;
    effort?: string | null;
    permissionMode?: string | null;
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
  const origin = resolveCueMeshOrigin();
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
