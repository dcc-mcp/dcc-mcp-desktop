import type {
  BuddyIdentityConfig,
  CueMeshAgentProfile,
  PersonalMemoryOverview,
  StudioRuntimeConfig,
} from '../types/workbench';

export const DEFAULT_BUDDY_NAME = 'DCC Buddy';
export const CANONICAL_LEAD_AGENT_ID = 'buddy';

const BUDDY_IDENTITY_CACHE_KEY = 'dcc_buddy_identity_cache_v1';

export function sanitizeBuddyName(raw?: string | null): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const compact = raw
    .replace(/[\u0000-\u001f\u007f<>`"]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!compact) return null;
  return compact.slice(0, 48);
}

export function buildDefaultBuddyDescription(name = DEFAULT_BUDDY_NAME): string {
  const clean = sanitizeBuddyName(name) || DEFAULT_BUDDY_NAME;
  return `${clean} 全局智能助手（支持多对话线程、跨端共享记忆与 DCC-MCP / CUA 协同）`;
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isAsciiIdentChar(ch: string): boolean {
  return /[A-Za-z0-9_\-/.:]/.test(ch);
}

/**
 * Rewrites previous companion self-names inside prose while preserving fenced code blocks,
 * inline backtick spans, URLs, and hyphenated/underscored technical identifiers (`buddy`,
 * `dcc-buddy`, etc.).
 */
export function rewriteCompanionNameInProse(
  text: string,
  oldNames: readonly string[],
  newName: string,
): string {
  const cleanNew = sanitizeBuddyName(newName);
  if (!text || !cleanNew || oldNames.length === 0) return text;
  const newLow = cleanNew.toLowerCase();
  const targets = [...new Set(oldNames.map((n) => n.trim()).filter(Boolean))]
    .filter((n) => n.toLowerCase() !== newLow && !newLow.includes(n.toLowerCase()))
    .sort((a, b) => b.length - a.length);
  if (targets.length === 0) return text;

  const lines = text.split('\n');
  let inFence = false;
  const out = lines.map((line) => {
    if (line.trimStart().startsWith('```')) {
      inFence = !inFence;
      return line;
    }
    if (inFence) return line;
    const segments = line.split(/(`[^`]*`|https?:\/\/\S+|s3:\/\/\S+|dcc:\/\/\S+|cuemesh:\/\/\S+)/g);
    return segments
      .map((seg) => {
        if (
          !seg ||
          seg.startsWith('`') ||
          /^(?:https?|s3|dcc|cuemesh):\/\//i.test(seg)
        ) {
          return seg;
        }
        let next = seg;
        for (const target of targets) {
          const isAscii = /^[\x00-\x7f]+$/.test(target);
          const re = new RegExp(escapeRegExp(target), 'gi');
          next = next.replace(re, (match, offset: number, full: string) => {
            if (!isAscii) return cleanNew;
            const prev = offset > 0 ? full[offset - 1]! : '';
            const after = offset + match.length < full.length ? full[offset + match.length]! : '';
            if ((prev && isAsciiIdentChar(prev)) || (after && isAsciiIdentChar(after))) {
              return match;
            }
            return cleanNew;
          });
        }
        return next;
      })
      .join('');
  });
  return out.join('\n');
}

export function normalizeBuddyDescription(
  description: string | null | undefined,
  activeName: string,
  previousNames: readonly string[] = [],
): string {
  const cleanName = sanitizeBuddyName(activeName) || DEFAULT_BUDDY_NAME;
  const trimmed = (description || '').trim();
  if (!trimmed) {
    return buildDefaultBuddyDescription(cleanName);
  }
  return rewriteCompanionNameInProse(trimmed, previousNames, cleanName);
}

export function resolveGlobalBuddyName(sources: {
  buddyIdentity?: BuddyIdentityConfig | null;
  runtimeConfig?: Pick<StudioRuntimeConfig, 'agentName'> | null;
  personalMemory?: Pick<PersonalMemoryOverview, 'identity_name'> | null;
  cuemeshAgents?: ReadonlyArray<Pick<CueMeshAgentProfile, 'id' | 'name'>>;
  leadAgentId?: string | null;
}): string {
  const leadId = sources.leadAgentId || CANONICAL_LEAD_AGENT_ID;
  const leadAgent = (sources.cuemeshAgents ?? []).find((a) => a.id === leadId);
  const candidates = [
    sources.buddyIdentity?.name,
    sources.personalMemory?.identity_name,
    sources.runtimeConfig?.agentName,
    leadAgent?.name,
  ];
  for (const raw of candidates) {
    const clean = sanitizeBuddyName(raw);
    if (clean) return clean;
  }
  return DEFAULT_BUDDY_NAME;
}

export function readBuddyIdentityCache(): BuddyIdentityConfig | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const raw = window.localStorage.getItem(BUDDY_IDENTITY_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<BuddyIdentityConfig>;
    const name = sanitizeBuddyName(parsed.name);
    if (!name) return null;
    return {
      name,
      previousNames: Array.isArray(parsed.previousNames)
        ? parsed.previousNames.filter((s): s is string => typeof s === 'string')
        : [],
      customized: Boolean(parsed.customized),
      description: normalizeBuddyDescription(parsed.description, name),
      role: parsed.role || '跨桌面端与 DCC 创作环境的智能助手 (DCC Buddy)',
      character: parsed.character || '沉稳、敏锐、懂制作管线与工程细节，先求证真实状态再给结论',
      vibe: parsed.vibe || '简洁直接、无套话、结构化表达',
      updatedAt: parsed.updatedAt || new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

export function persistBuddyIdentityCache(config: BuddyIdentityConfig): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(BUDDY_IDENTITY_CACHE_KEY, JSON.stringify(config));
  } catch {
    // Ignore storage quota errors
  }
}
