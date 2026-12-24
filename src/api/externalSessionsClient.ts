import { isTauriRuntime } from './workbenchCommands';
import {
  externalSourceLabel,
  normalizeExternalSourceId,
} from '../components/ExternalSourceIcon';
import type {
  ExternalProviderDescriptor,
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
  return [
    {
      id: 'codex',
      aliases: ['openai-codex'],
      display_name: 'Codex',
      icon_id: 'Codex',
      data_roots: ['.codex/sessions'],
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
      data_roots: ['.claude/projects'],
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
      data_roots: ['.codebuddy/projects'],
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
      id: 'workbuddy',
      aliases: ['workbuddy-code'],
      display_name: 'WorkBuddy',
      icon_id: 'WorkBuddy',
      data_roots: ['.workbuddy/projects'],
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
      id: 'openmausbot',
      aliases: ['mausbot'],
      display_name: 'OpenMausBot',
      icon_id: 'OpenClaw',
      data_roots: ['.openmausbot/registry.db'],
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
    canNativeResume ??
    ['codex', 'claude-code', 'codebuddy', 'workbuddy'].includes(srcCanon);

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
      ? `${externalSourceLabel(srcCanon)} 仅支持只读同步，将在本端分叉（Fork）继续`
      : '跨引擎切换 · 分叉（Fork）为新分支继续，不回写原端',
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
  message: string;
}

/**
 * Resume an existing Codex, Claude Code, CodeBuddy, or WorkBuddy session directly via
 * the native local CLI / daemon so both the original desktop client and DCC Buddy stay synced.
 */
export async function resumeExternalSessionNative(params: {
  source: LiveExternalSource;
  externalId: string;
  prompt: string;
  projectDir?: string | null;
}): Promise<NativeExternalResumeResult | null> {
  if (!isTauriRuntime()) return null;
  return tauriInvoke<NativeExternalResumeResult>('resume_external_session', {
    source: params.source,
    externalId: params.externalId,
    prompt: params.prompt,
    projectDir: params.projectDir ?? null,
  });
}

export function sourceDisplayName(source: LiveExternalSource): string {
  return externalSourceLabel(source);
}
