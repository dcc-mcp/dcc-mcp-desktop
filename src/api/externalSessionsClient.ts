import { isTauriRuntime } from './workbenchCommands';
import { cuemeshClient } from './cuemeshClient';
import { loopbackAwareFetch } from './tauriLoopbackFetch';
import { resolveCueMeshOrigin } from '../platform/platformAdapter';
import {
  externalSourceLabel,
  normalizeExternalSourceId,
} from '../components/ExternalSourceIcon';
import type {
  ExternalContinueErrorCode,
  ExternalContinueMode,
  ExternalContinueRequest,
  ExternalContinueResponse,
  ExternalProviderDescriptor,
  ExternalResumeReceipt,
  ExternalSessionDigest,
  LiveExternalSessionDetailResponse,
  LiveExternalSessionsResponse,
  LiveExternalSessionSummary,
  LiveExternalSource,
  ResolvedContinuePlan,
  ResolvedWorkspaceContext,
} from '../types/externalSessions';

async function tauriInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<T>(cmd, args);
}

/**
 * Providers with wired bidirectional native resume in CueMesh (#206).
 * CodeBuddy, WorkBuddy, Antigravity, OpenMausBot, Grok Bot, and DSH remain fork-only.
 */
const NATIVE_RESUME_PROVIDERS = new Set(['codex', 'claude-code']);

export const OFFLINE_EXTERNAL_PROVIDERS: readonly ExternalProviderDescriptor[] = [
  {
    id: 'codex',
    aliases: ['openai-codex'],
    display_name: 'Codex',
    icon_id: 'Codex',
    data_roots: ['.codex/sessions', '.codex'],
    available: true,
    capabilities: {
      can_list: true,
      can_read: true,
      can_search: true,
      can_digest: true,
      can_native_resume: true,
      can_fork: true,
      native_resume_mode: 'acp_thread_resume',
    },
  },
  {
    id: 'claude-code',
    aliases: ['claude'],
    display_name: 'Claude Code',
    icon_id: 'ClaudeCode',
    data_roots: ['.claude/projects', '.claude'],
    available: true,
    capabilities: {
      can_list: true,
      can_read: true,
      can_search: true,
      can_digest: true,
      can_native_resume: true,
      can_fork: true,
      native_resume_mode: 'cli_resume',
    },
  },
  {
    id: 'antigravity',
    aliases: ['agy', '反重力'],
    display_name: '反重力',
    icon_id: 'Antigravity',
    data_roots: ['.gemini/antigravity/brain'],
    available: true,
    capabilities: {
      can_list: true,
      can_read: true,
      can_search: true,
      can_digest: true,
      can_native_resume: false,
      can_fork: true,
      native_resume_mode: 'child_conversation',
    },
  },
  {
    id: 'codebuddy',
    aliases: ['codebuddy-code'],
    display_name: 'CodeBuddy',
    icon_id: 'CodeBuddy',
    data_roots: ['.codebuddy/projects', '.codebuddy'],
    available: true,
    capabilities: {
      can_list: true,
      can_read: true,
      can_search: true,
      can_digest: true,
      can_native_resume: false,
      can_fork: true,
      native_resume_mode: 'fork_only',
    },
  },
  {
    id: 'workbuddy',
    aliases: ['workbuddy-code'],
    display_name: 'WorkBuddy',
    icon_id: 'WorkBuddy',
    data_roots: ['.workbuddy/projects', '.workbuddy/workbuddy.db'],
    available: true,
    capabilities: {
      can_list: true,
      can_read: true,
      can_search: true,
      can_digest: true,
      can_native_resume: false,
      can_fork: true,
      native_resume_mode: 'fork_only',
    },
  },
  {
    id: 'openmausbot',
    aliases: ['mausbot'],
    display_name: 'OpenMausBot',
    icon_id: 'OpenClaw',
    data_roots: ['.openmausbot/registry.db', '.openmausbot'],
    available: true,
    capabilities: {
      can_list: true,
      can_read: true,
      can_search: true,
      can_digest: true,
      can_native_resume: false,
      can_fork: true,
      native_resume_mode: 'fork_only',
    },
  },
  {
    id: 'grok-bot',
    aliases: ['grok', 'grokbot'],
    display_name: 'Grok Bot',
    icon_id: 'GrokBot',
    data_roots: ['.grokbot', '.grok'],
    available: true,
    capabilities: {
      can_list: true,
      can_read: true,
      can_search: true,
      can_digest: true,
      can_native_resume: false,
      can_fork: true,
      native_resume_mode: 'fork_only',
    },
  },
  {
    id: 'dsh',
    aliases: ['deepseek-harness'],
    display_name: 'DeepSeek Harness',
    icon_id: 'DeepSeek',
    data_roots: ['.dsh/sessions', '.dsh'],
    available: true,
    capabilities: {
      can_list: true,
      can_read: true,
      can_search: true,
      can_digest: true,
      can_native_resume: false,
      can_fork: true,
      native_resume_mode: 'fork_only',
    },
  },
];

export class ExternalContinueError extends Error {
  readonly code: ExternalContinueErrorCode;
  readonly uncertain: boolean;
  readonly status?: number;
  readonly idempotencyKey?: string;

  constructor(
    message: string,
    opts: {
      code: ExternalContinueErrorCode;
      uncertain?: boolean;
      status?: number;
      idempotencyKey?: string;
    },
  ) {
    super(message);
    this.name = 'ExternalContinueError';
    this.code = opts.code;
    this.uncertain = Boolean(opts.uncertain);
    this.status = opts.status;
    this.idempotencyKey = opts.idempotencyKey;
  }
}

export function createContinuationIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `ext-cont-${crypto.randomUUID()}`;
  }
  return `ext-cont-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function supportsNativeResumeProvider(source: LiveExternalSource): boolean {
  return NATIVE_RESUME_PROVIDERS.has(normalizeExternalSourceId(source));
}

export async function fetchExternalProviders(): Promise<ExternalProviderDescriptor[]> {
  try {
    const resp = await fetch('/__external/providers', { cache: 'no-store' });
    if (resp.ok) {
      const data = (await resp.json()) as { providers?: ExternalProviderDescriptor[] };
      if (Array.isArray(data.providers) && data.providers.length > 0) return data.providers;
    }
  } catch {
    // Fallback static catalog when running offline in Tauri
  }
  return OFFLINE_EXTERNAL_PROVIDERS.map((provider) => ({
    ...provider,
    aliases: [...provider.aliases],
    data_roots: [...provider.data_roots],
    capabilities: { ...provider.capabilities },
  }));
}

export async function fetchLiveExternalSessions(
  limit = 40,
  opts?: { source?: string; q?: string; space?: string },
): Promise<LiveExternalSessionsResponse> {
  if (isTauriRuntime()) {
    return tauriInvoke<LiveExternalSessionsResponse>('list_live_external_sessions', { limit });
  }
  const params = new URLSearchParams({ limit: String(limit) });
  if (opts?.source && opts.source !== 'all') params.set('source', opts.source);
  if (opts?.q) params.set('q', opts.q);
  if (opts?.space) params.set('space', opts.space);
  const resp = await fetch(`/__external/sessions?${params.toString()}`, { cache: 'no-store' });
  if (!resp.ok) {
    throw new Error(`external sessions HTTP ${resp.status}`);
  }
  return (await resp.json()) as LiveExternalSessionsResponse;
}

export async function fetchLiveExternalSessionDetail(params: {
  source: LiveExternalSource;
  externalId: string;
  filePath: string;
}): Promise<LiveExternalSessionDetailResponse> {
  if (isTauriRuntime()) {
    return tauriInvoke<LiveExternalSessionDetailResponse>('read_live_external_session', {
      source: params.source,
      externalId: params.externalId,
      filePath: params.filePath,
    });
  }
  const qs = new URLSearchParams({
    source: params.source,
    external_id: params.externalId,
    file_path: params.filePath,
  });
  const resp = await fetch(`/__external/session?${qs.toString()}`, { cache: 'no-store' });
  if (!resp.ok) {
    throw new Error(`external session detail HTTP ${resp.status}`);
  }
  return (await resp.json()) as LiveExternalSessionDetailResponse;
}

/**
 * Strictly read-only digest builder for `@` citations and fork previews.
 * Never calls `/continue` or any native resume command.
 */
export async function fetchExternalSessionDigest(
  session: LiveExternalSessionSummary,
  maxChars = 4200,
): Promise<ExternalSessionDigest> {
  if (!isTauriRuntime()) {
    try {
      const resp = await fetch('/__external/digest', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source: session.source,
          external_id: session.external_id,
          file_path: session.file_path,
          max_chars: maxChars,
        }),
      });
      if (resp.ok) {
        const data = (await resp.json()) as { digest?: ExternalSessionDigest };
        if (data.digest) return data.digest;
      }
    } catch {
      // Fall back to client-side digest from read detail
    }
  }
  const detail = await fetchLiveExternalSessionDetail({
    source: session.source,
    externalId: session.external_id,
    filePath: session.file_path,
  });
  const recent = (detail.messages ?? []).slice(-6);
  const header = `[跨端会话摘要 · 来源: ${externalSourceLabel(session.source)} | 标题: ${session.title}${
    session.space_name ? ` | 空间: ${session.space_name}` : ''
  }]`;
  const lines = recent.map(
    (m) => `- ${m.role === 'user' ? '用户' : '助手'}: ${m.text.replace(/\s+/g, ' ').slice(0, 260)}`,
  );
  const promptContext = `${header}\n${lines.join('\n')}`.slice(0, maxChars);
  return {
    source: normalizeExternalSourceId(session.source),
    icon_id: session.icon_id || 'Codex',
    external_id: session.external_id,
    title: session.title,
    space_name: session.space_name,
    project_dir: session.project_dir,
    git_branch: session.git_branch,
    summary: session.preview || session.title,
    recent_turns: recent,
    prompt_context: promptContext,
    message_count: session.message_count,
    estimated_tokens: Math.max(1, Math.round(promptContext.length / 2)),
  };
}

export function resolveContinuePlanLocal(
  source: LiveExternalSource,
  targetBackend: string,
  canNativeResume?: boolean,
): ResolvedContinuePlan {
  const srcCanon = normalizeExternalSourceId(source);
  const tgtCanon =
    targetBackend === 'native'
      ? srcCanon
      : targetBackend === 'cuemesh'
        ? 'cuemesh'
        : normalizeExternalSourceId(targetBackend);
  const sameEngine = tgtCanon === srcCanon;
  const supportsResume =
    canNativeResume === undefined
      ? supportsNativeResumeProvider(srcCanon)
      : canNativeResume && supportsNativeResumeProvider(srcCanon);

  if (sameEngine && supportsResume) {
    return {
      mode: 'resume',
      bidirectional: true,
      source: srcCanon,
      target_backend: tgtCanon,
      reason: `原线续聊 · 双向同步回 ${externalSourceLabel(srcCanon)}`,
    };
  }
  return {
    mode: 'fork',
    bidirectional: false,
    source: srcCanon,
    target_backend: tgtCanon,
    reason: sameEngine
      ? `${externalSourceLabel(srcCanon)} 当前仅支持只读引用与分叉（Fork）继续，不支持原线续聊`
      : '跨引擎切换 · 分叉（Fork）为新分支继续，不回写原端',
  };
}

/**
 * Strict continuation plan check mirroring CueMesh's `resolve_continue_plan_checked`.
 * Refuses silent forks whenever explicit `mode: 'resume'` cannot run natively.
 */
export function resolveContinuePlanChecked(
  source: LiveExternalSource,
  targetBackend: string,
  requestedMode?: ExternalContinueMode,
  canNativeResume?: boolean,
): ResolvedContinuePlan {
  const plan = resolveContinuePlanLocal(source, targetBackend, canNativeResume);
  const srcCanon = normalizeExternalSourceId(source);
  const tgtCanon =
    targetBackend === 'native'
      ? srcCanon
      : targetBackend === 'cuemesh'
        ? 'cuemesh'
        : normalizeExternalSourceId(targetBackend);

  if (requestedMode === 'fork') {
    return {
      mode: 'fork',
      bidirectional: false,
      source: srcCanon,
      target_backend: tgtCanon,
      reason:
        tgtCanon === srcCanon
          ? `显式分叉（Fork）继续 · 不回写原 ${externalSourceLabel(srcCanon)} 会话`
          : '跨引擎切换 · 分叉（Fork）为新分支继续，不回写原端',
    };
  }
  if (requestedMode === 'resume' && plan.mode !== 'resume') {
    if (tgtCanon !== srcCanon) {
      throw new ExternalContinueError(
        `provider mismatch: cannot resume '${srcCanon}' session on '${tgtCanon}'; refusing silent fork (source remains read-only)`,
        { code: 'provider_mismatch' },
      );
    }
    throw new ExternalContinueError(
      `native resume unsupported for '${srcCanon}'; refusing silent fork (source remains read-only)`,
      { code: 'unsupported_resume' },
    );
  }
  return plan;
}

function normalizeOriginOrEmpty(raw?: string): string {
  const clean = (raw || '').trim();
  if (!clean) return '';
  try {
    return new URL(clean).origin;
  } catch {
    return '';
  }
}

/**
 * Call CueMesh `POST /api/v1/external-sessions/{source}/{external_id}/continue`.
 * Preserves unmodified parameters by omitting unset fields, propagates `Idempotency-Key`,
 * reuses `cuemeshClient` Bearer auth only for matching origin, and marks ambiguous failures
 * (timeout / network / 5xx) as `uncertain: true` without auto-retry.
 */
export async function continueExternalSessionViaCueMesh(params: {
  source: LiveExternalSource;
  externalId: string;
  request: ExternalContinueRequest;
  idempotencyKey?: string;
  baseUrl?: string;
  headers?: Record<string, string>;
  signal?: AbortSignal;
}): Promise<ExternalContinueResponse> {
  const srcCanon = normalizeExternalSourceId(params.source);
  const extId = params.externalId.trim();
  const prompt = params.request.prompt.trim();
  if (!extId) {
    throw new ExternalContinueError('missing external session id', { code: 'invalid_request' });
  }
  if (!prompt) {
    throw new ExternalContinueError('prompt must not be empty', { code: 'invalid_request' });
  }

  const effectiveTarget = params.request.target_backend ?? srcCanon;
  if (params.request.mode === 'resume') {
    resolveContinuePlanChecked(srcCanon, effectiveTarget, 'resume');
  }

  const clientBaseUrl = (cuemeshClient.getBaseUrl() || '').replace(/\/$/, '');
  const baseUrl = (params.baseUrl || clientBaseUrl || resolveCueMeshOrigin()).replace(
    /\/$/,
    '',
  );
  const path = `/api/v1/external-sessions/${encodeURIComponent(srcCanon)}/${encodeURIComponent(extId)}/continue`;
  const idempotencyKey = params.idempotencyKey || createContinuationIdempotencyKey();

  const body: ExternalContinueRequest = { prompt };
  if (params.request.target_backend !== undefined) {
    body.target_backend = params.request.target_backend;
  }
  if (params.request.mode !== undefined) {
    body.mode = params.request.mode;
  }
  if (params.request.file_path !== undefined) {
    body.file_path = params.request.file_path;
  }
  if (params.request.agent_id !== undefined) {
    body.agent_id = params.request.agent_id;
  }
  if (params.request.plan_only !== undefined) {
    body.plan_only = params.request.plan_only;
  }

  const hasExplicitAuth = Object.keys(params.headers ?? {}).some(
    (k) => k.toLowerCase() === 'authorization',
  );
  const targetOrigin = normalizeOriginOrEmpty(baseUrl);
  const clientOrigin = normalizeOriginOrEmpty(clientBaseUrl);
  const authHeaders =
    !hasExplicitAuth &&
    targetOrigin &&
    clientOrigin &&
    targetOrigin === clientOrigin &&
    typeof cuemeshClient.getAuthHeaders === 'function'
      ? cuemeshClient.getAuthHeaders()
      : {};

  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    'Idempotency-Key': idempotencyKey,
    ...authHeaders,
    ...(params.headers ?? {}),
  };

  let resp: Response;
  try {
    resp = await loopbackAwareFetch(`${baseUrl}${path}`, {
      method: 'POST',
      credentials: 'include',
      headers,
      body: JSON.stringify(body),
      signal: params.signal,
    });
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new ExternalContinueError(
      `CueMesh continuation delivery uncertain (${detail}); refusing automatic resend. Idempotency-Key: ${idempotencyKey}`,
      { code: 'uncertain', uncertain: true, idempotencyKey },
    );
  }

  if (!resp.ok) {
    let detail = '';
    try {
      const errBody = (await resp.json()) as { error?: string; message?: string };
      detail = (errBody?.error || errBody?.message || '').trim();
    } catch {
      // Ignore non-JSON error body
    }
    const suffix = detail ? `: ${detail}` : '';
    if (resp.status === 409) {
      throw new ExternalContinueError(
        `Idempotency-Key conflict (HTTP 409)${suffix}`,
        { code: 'idempotency_conflict', status: 409, idempotencyKey },
      );
    }
    if (/provider mismatch/i.test(detail)) {
      throw new ExternalContinueError(
        `CueMesh rejected continuation (HTTP ${resp.status})${suffix}`,
        { code: 'provider_mismatch', status: resp.status, idempotencyKey },
      );
    }
    if (/native resume unsupported|refusing silent fork/i.test(detail)) {
      throw new ExternalContinueError(
        `CueMesh rejected continuation (HTTP ${resp.status})${suffix}`,
        { code: 'unsupported_resume', status: resp.status, idempotencyKey },
      );
    }
    if (resp.status >= 500 || resp.status === 408) {
      throw new ExternalContinueError(
        `CueMesh continuation outcome uncertain (HTTP ${resp.status})${suffix}; refusing automatic resend. Idempotency-Key: ${idempotencyKey}`,
        { code: 'uncertain', uncertain: true, status: resp.status, idempotencyKey },
      );
    }
    throw new ExternalContinueError(
      `CueMesh HTTP ${resp.status} (${path})${suffix}`,
      { code: 'http_error', status: resp.status, idempotencyKey },
    );
  }

  let parsed: ExternalContinueResponse | null = null;
  try {
    const text = await resp.text();
    parsed = (text ? JSON.parse(text) : null) as ExternalContinueResponse | null;
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new ExternalContinueError(
      `CueMesh continuation response could not be parsed (${detail}); refusing automatic resend. Idempotency-Key: ${idempotencyKey}`,
      { code: 'uncertain', uncertain: true, status: resp.status, idempotencyKey },
    );
  }
  if (!parsed || typeof parsed !== 'object' || !parsed.plan || typeof parsed.plan !== 'object') {
    throw new ExternalContinueError(
      `CueMesh returned an invalid continuation receipt; refusing automatic resend. Idempotency-Key: ${idempotencyKey}`,
      { code: 'uncertain', uncertain: true, status: resp.status, idempotencyKey },
    );
  }
  return parsed;
}

/**
 * Parse runtime-confirmed effective options from a `prompt.options.accepted` event
 * emitted by Codex (`thread/resume`) or Claude Code (`system/init`).
 */
export function parsePromptOptionsAcceptedReceipt(event: {
  event_type: string;
  data?: object | null;
}): ExternalResumeReceipt | null {
  if (event.event_type !== 'prompt.options.accepted' || !event.data) return null;
  const raw = event.data as Record<string, unknown>;
  const str = (key: string): string | undefined => {
    const val = raw[key];
    return typeof val === 'string' && val.trim().length > 0 ? val.trim() : undefined;
  };
  return {
    provider: str('provider') || 'unknown',
    run_id: str('run_id'),
    model: str('model'),
    effort: str('effort') ?? str('reasoning_effort'),
    cwd: str('cwd'),
    sandbox: str('sandbox'),
    approval_policy: str('approval_policy'),
    permission_mode: str('permission_mode'),
    thread_id: str('thread_id'),
    session_id: str('session_id'),
    turn_id: str('turn_id'),
    resumed: typeof raw.resumed === 'boolean' ? raw.resumed : undefined,
  };
}

export async function resolveWorkspaceContextApi(
  prompt: string,
  recentPaths: string[] = [],
): Promise<ResolvedWorkspaceContext> {
  if (prompt.trim().length < 3) return { matched: false };
  try {
    if (isTauriRuntime()) {
      return await tauriInvoke<ResolvedWorkspaceContext>('resolve_workspace_context', {
        prompt,
        recentPaths,
      });
    }
    const resp = await fetch('/__external/resolve-context', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt, recentPaths }),
    });
    if (!resp.ok) return { matched: false };
    return (await resp.json()) as ResolvedWorkspaceContext;
  } catch {
    return { matched: false };
  }
}

export interface NativeExternalResumeResult {
  dispatched: boolean;
  bidirectional: boolean;
  transport: string;
  sessionId: string;
  runId?: string | null;
  replayed?: boolean;
  message: string;
}

/**
 * Resume an existing Codex or Claude Code session.
 * When `cuemeshEndpoint` is supplied, routes through CueMesh's
 * `POST /api/v1/external-sessions/{source}/{external_id}/continue` contract.
 * Refuses unsupported providers (CodeBuddy, WorkBuddy, Antigravity, OpenMausBot)
 * and mismatched `targetBackend` values instead of silently forking.
 */
export async function resumeExternalSessionNative(params: {
  source: LiveExternalSource;
  externalId: string;
  prompt: string;
  projectDir?: string | null;
  targetBackend?: string | null;
  mode?: ExternalContinueMode;
  filePath?: string | null;
  agentId?: string | null;
  planOnly?: boolean;
  idempotencyKey?: string;
  cuemeshEndpoint?: string | null;
}): Promise<NativeExternalResumeResult | null> {
  resolveContinuePlanChecked(
    params.source,
    params.targetBackend ?? params.source,
    params.mode ?? 'resume',
  );
  if (!isTauriRuntime()) return null;
  return tauriInvoke<NativeExternalResumeResult>('resume_external_session', {
    source: params.source,
    externalId: params.externalId,
    prompt: params.prompt,
    projectDir: params.projectDir ?? null,
    targetBackend: params.targetBackend ?? null,
    mode: params.mode ?? null,
    filePath: params.filePath ?? null,
    agentId: params.agentId ?? null,
    planOnly: params.planOnly ?? null,
    idempotencyKey: params.idempotencyKey ?? null,
    cuemeshEndpoint: params.cuemeshEndpoint ?? null,
  });
}

export function sourceDisplayName(source: LiveExternalSource): string {
  return externalSourceLabel(source);
}
