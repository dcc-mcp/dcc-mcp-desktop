import type { CueMeshAgentProfile, WorkbenchThread } from '../types/workbench';

const PROJECT_ALIAS_STORAGE_KEY = 'dcc_buddy_project_aliases_v1';

export type ProjectAliasMap = Record<string, string>;

export function normalizeProjectKey(rawPath?: string | null): string {
  if (!rawPath) return '';
  return rawPath
    .trim()
    .replace(/^\\\\\?\\/, '')
    .replace(/[\\/]+$/, '')
    .replace(/\\/g, '/')
    .toLowerCase();
}

export function defaultProjectLabel(rawPath?: string | null): string {
  if (!rawPath || !rawPath.trim()) return 'General';
  const cleaned = rawPath.trim().replace(/^\\\\\?\\/, '').replace(/[\\/]+$/, '');
  return cleaned.split(/[\\/]/).filter(Boolean).pop() || cleaned;
}

export function loadProjectAliases(): ProjectAliasMap {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(PROJECT_ALIAS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: ProjectAliasMap = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === 'string' && v.trim()) {
        out[k] = v.trim();
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function saveProjectAlias(
  rawPath: string,
  alias: string,
  current?: ProjectAliasMap,
): ProjectAliasMap {
  const key = normalizeProjectKey(rawPath);
  const base = current ? { ...current } : loadProjectAliases();
  if (!key) return base;
  const trimmed = alias.trim();
  const fallback = defaultProjectLabel(rawPath);
  if (!trimmed || trimmed === fallback) {
    delete base[key];
  } else {
    base[key] = trimmed.slice(0, 64);
  }
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(PROJECT_ALIAS_STORAGE_KEY, JSON.stringify(base));
    } catch {
      // Ignore storage quota errors.
    }
  }
  return base;
}

export function resolveProjectDisplayName(
  rawPath: string | undefined | null,
  aliases: ProjectAliasMap,
): string {
  if (!rawPath || !rawPath.trim()) return 'General';
  const key = normalizeProjectKey(rawPath);
  return aliases[key] || defaultProjectLabel(rawPath);
}

export interface ThreadPlatformBadgeMeta {
  id: string;
  short: string;
  label: string;
  color: string;
}

const PLATFORM_BADGES: Record<string, ThreadPlatformBadgeMeta> = {
  antigravity: { id: 'antigravity', short: 'A', label: 'Antigravity', color: '#60a5fa' },
  codex: { id: 'codex', short: '◎', label: 'Codex', color: '#e4e4e7' },
  claude: { id: 'claude', short: '✳', label: 'Claude Code', color: '#f59e0b' },
  cuemesh: { id: 'cuemesh', short: 'V', label: 'CueMesh / Voxy', color: '#38bdf8' },
  grok: { id: 'grok', short: 'Ø', label: 'Grok Bot', color: '#c4b5fd' },
  deepseek: { id: 'deepseek', short: 'D', label: 'DeepSeek', color: '#38bdf8' },
  openclaw: { id: 'openclaw', short: '⚡', label: 'OpenClaw', color: '#f87171' },
  workbuddy: { id: 'workbuddy', short: 'W', label: 'WorkBuddy', color: '#34d399' },
};

/**
 * Resolve the owning agent platform badge for a sidebar thread row.
 * Keeps worktree ownership tied to the specific agent thread (Antigravity, Codex, Claude, CueMesh, etc.).
 */
export function resolveThreadPlatformBadge(
  thread: Pick<WorkbenchThread, 'agentId' | 'importSource' | 'title'>,
  agents: readonly Pick<CueMeshAgentProfile, 'id' | 'name' | 'provider' | 'type'>[] = [],
): ThreadPlatformBadgeMeta {
  const matchedAgent = agents.find((a) => a.id === thread.agentId);
  const haystack = [
    thread.importSource,
    matchedAgent?.provider,
    matchedAgent?.type,
    matchedAgent?.id,
    matchedAgent?.name,
    thread.agentId,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  if (/antigravity|agy|gemini/.test(haystack)) return PLATFORM_BADGES.antigravity;
  if (/claude|anthropic/.test(haystack)) return PLATFORM_BADGES.claude;
  if (/codex|openai|gpt/.test(haystack)) return PLATFORM_BADGES.codex;
  if (/grok|xai/.test(haystack)) return PLATFORM_BADGES.grok;
  if (/deepseek|dsh/.test(haystack)) return PLATFORM_BADGES.deepseek;
  if (/openclaw|mausbot/.test(haystack)) return PLATFORM_BADGES.openclaw;
  if (/workbuddy|codebuddy/.test(haystack)) return PLATFORM_BADGES.workbuddy;
  return PLATFORM_BADGES.cuemesh;
}
