/**
 * Global DCC Buddy identity single-source-of-truth helpers.
 *
 * - Default unified name is `DCC Buddy` (migrating legacy untouched defaults `Voxy`, `Voxy Lead`, `光仔`).
 * - Internal storage/routing identifiers (`voxy-lead`, `personal_voxy-lead`) remain unchanged so
 *   existing chat timelines and personal memory directories are preserved across upgrades.
 * - Any user rename cascades across global UI state, local persistence, Tauri native shell/tray,
 *   CueMesh agent profile & instructions, Feed author/digest headers, and Personal Memory docs.
 */

export const DEFAULT_BUDDY_NAME = 'DCC Buddy';
export const DEFAULT_LEAD_AGENT_ID = 'voxy-lead';
export const LEGACY_BUDDY_NAMES = ['Voxy Lead', 'Voxy', '光仔'] as const;
export const BUDDY_IDENTITY_STORAGE_KEY = 'dcc_buddy_identity_v1';

export const DEFAULT_BUDDY_ROLE = '跨桌面端与 DCC 创作环境的个人 AI 伙伴 (Personal Agent)';
export const DEFAULT_BUDDY_CHARACTER = '沉稳、敏锐、懂制作管线与工程细节，先求证真实状态再给结论';
export const DEFAULT_BUDDY_VIBE = '简洁直接、无 AI 套话、结构化表达';

export interface BuddyIdentityConfig {
  name: string;
  previousNames: string[];
  customized: boolean;
  description: string;
  role: string;
  character: string;
  vibe: string;
  updatedAt: string;
}

export interface MemoryIdentityVerification {
  verified: boolean;
  workspacePath: string;
  identityMdName: string;
  soulMdSynced: boolean;
  memoryMdSynced: boolean;
  heartbeatMdSynced: boolean;
  manifestSynced: boolean;
  staleReferencesRemaining: number;
  checkedFiles: string[];
  issues: string[];
}

export interface BuddyIdentitySnapshot {
  config: BuddyIdentityConfig;
  verification: MemoryIdentityVerification;
}

export interface BuddyIdentitySyncReport {
  config: BuddyIdentityConfig;
  previousName: string;
  manifestUpdated: boolean;
  cuemeshProfileSynced: boolean;
  cuemeshIdentitySynced: boolean;
  memoryFilesUpdated: string[];
  verification: MemoryIdentityVerification;
}

export interface UpdateBuddyIdentityRequest {
  name?: string;
  description?: string;
  role?: string;
  character?: string;
  vibe?: string;
  resetToDefault?: boolean;
}

export function sanitizeBuddyName(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw
    .replace(/[\x00-\x1f\x7f<>`"]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return null;
  return cleaned.slice(0, 48);
}

export function isLegacyBuddyName(raw: string | null | undefined): boolean {
  const trimmed = (raw || '').trim().toLowerCase();
  if (!trimmed) return false;
  return LEGACY_BUDDY_NAMES.some((legacy) => legacy.toLowerCase() === trimmed);
}

export function normalizeBuddyName(
  raw: string | null | undefined,
  customized = false,
): string {
  const clean = sanitizeBuddyName(raw);
  if (!clean) return DEFAULT_BUDDY_NAME;
  if (!customized && isLegacyBuddyName(clean)) {
    return DEFAULT_BUDDY_NAME;
  }
  return clean;
}

export function buildDefaultBuddyDescription(name: string): string {
  const clean = sanitizeBuddyName(name) || DEFAULT_BUDDY_NAME;
  return `${clean} 个人工作室主智能体（支持无限时间线、长期记忆、内置侧边栏浏览器与 DCC/CUA 协同）`;
}

export function createDefaultBuddyIdentity(
  name = DEFAULT_BUDDY_NAME,
  customized = false,
): BuddyIdentityConfig {
  const clean = normalizeBuddyName(name, customized);
  return {
    name: clean,
    previousNames: [],
    customized,
    description: buildDefaultBuddyDescription(clean),
    role: DEFAULT_BUDDY_ROLE,
    character: DEFAULT_BUDDY_CHARACTER,
    vibe: DEFAULT_BUDDY_VIBE,
    updatedAt: new Date().toISOString(),
  };
}

export function loadStoredBuddyIdentity(): BuddyIdentityConfig {
  if (typeof window === 'undefined') {
    return createDefaultBuddyIdentity();
  }
  try {
    const raw = window.localStorage.getItem(BUDDY_IDENTITY_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<BuddyIdentityConfig>;
      const customized = Boolean(parsed.customized);
      const name = normalizeBuddyName(parsed.name, customized);
      return {
        name,
        previousNames: Array.isArray(parsed.previousNames)
          ? parsed.previousNames.filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
          : [],
        customized,
        description:
          parsed.description?.trim() && !(!customized && isLegacyBuddyName(parsed.name))
            ? parsed.description.trim()
            : buildDefaultBuddyDescription(name),
        role: parsed.role?.trim() || DEFAULT_BUDDY_ROLE,
        character: parsed.character?.trim() || DEFAULT_BUDDY_CHARACTER,
        vibe: parsed.vibe?.trim() || DEFAULT_BUDDY_VIBE,
        updatedAt: parsed.updatedAt || new Date().toISOString(),
      };
    }
    // Migrate legacy runtime config agentName if user previously customized it away from Voxy/光仔
    const legacyRuntimeRaw = window.localStorage.getItem('dcc_buddy_runtime_config_v1');
    if (legacyRuntimeRaw) {
      const parsed = JSON.parse(legacyRuntimeRaw) as { agentName?: string };
      const clean = sanitizeBuddyName(parsed.agentName);
      if (clean && !isLegacyBuddyName(clean) && clean !== DEFAULT_BUDDY_NAME) {
        return createDefaultBuddyIdentity(clean, true);
      }
    }
  } catch {
    // Ignore storage read failures
  }
  return createDefaultBuddyIdentity();
}

export function saveStoredBuddyIdentity(config: BuddyIdentityConfig): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(BUDDY_IDENTITY_STORAGE_KEY, JSON.stringify(config));
    // Keep runtimeConfig localStorage mirror aligned so multi-window reads agree immediately
    const rtRaw = window.localStorage.getItem('dcc_buddy_runtime_config_v1');
    if (rtRaw) {
      const rt = JSON.parse(rtRaw) as Record<string, unknown>;
      rt.agentName = config.name;
      window.localStorage.setItem('dcc_buddy_runtime_config_v1', JSON.stringify(rt));
    }
  } catch {
    // Ignore storage quota errors
  }
}

export function resolveGlobalBuddyName(state: {
  buddyIdentity?: BuddyIdentityConfig | null;
  runtimeConfig?: { agentName?: string | null } | null;
  personalMemory?: { identity_name?: string | null } | null;
  cuemeshAgents?: Array<{ id: string; name?: string | null }>;
  leadAgentId?: string;
}): string {
  const fromGlobal = sanitizeBuddyName(state.buddyIdentity?.name);
  if (fromGlobal) {
    return normalizeBuddyName(fromGlobal, Boolean(state.buddyIdentity?.customized));
  }
  const fromRuntime = sanitizeBuddyName(state.runtimeConfig?.agentName);
  if (fromRuntime && !isLegacyBuddyName(fromRuntime)) {
    return fromRuntime;
  }
  const fromIdentity = sanitizeBuddyName(state.personalMemory?.identity_name);
  if (fromIdentity && !isLegacyBuddyName(fromIdentity)) {
    return fromIdentity;
  }
  const leadId = state.leadAgentId || DEFAULT_LEAD_AGENT_ID;
  const fromCatalog = sanitizeBuddyName(
    state.cuemeshAgents?.find((a) => a.id === leadId)?.name,
  );
  if (fromCatalog && !isLegacyBuddyName(fromCatalog)) {
    return fromCatalog;
  }
  return DEFAULT_BUDDY_NAME;
}

export function parseIdentityMdName(identityMd: string): string | null {
  for (const line of identityMd.split(/\r?\n/)) {
    const trimmed = line.trim();
    for (const prefix of ['- **Name**:', '- Name:', '**Name**:', 'Name:']) {
      if (trimmed.startsWith(prefix)) {
        const clean = sanitizeBuddyName(trimmed.slice(prefix.length));
        if (clean) return clean;
      }
    }
  }
  return null;
}

function isAsciiIdentChar(ch: string | undefined): boolean {
  if (!ch) return false;
  return /^[A-Za-z0-9_\-/.:]$/.test(ch);
}

/**
 * Safely rewrites stale self-name prose occurrences while preserving fenced code blocks,
 * inline backticks, URLs, and hyphenated/underscored technical IDs (`voxy-lead`, `dcc-buddy`).
 */
export function rewriteSelfNameInProse(
  text: string,
  oldNames: readonly string[],
  nextName: string,
): string {
  const cleanNext = sanitizeBuddyName(nextName);
  if (!cleanNext || oldNames.length === 0) return text;
  const nextLower = cleanNext.toLowerCase();
  const targets = Array.from(
    new Set(
      oldNames
        .map((n) => n.trim())
        .filter((n) => n.length > 0 && n.toLowerCase() !== nextLower && !nextLower.includes(n.toLowerCase())),
    ),
  ).sort((a, b) => b.length - a.length);
  if (targets.length === 0) return text;

  let inFence = false;
  return text
    .split('\n')
    .map((line) => {
      if (line.trimStart().startsWith('```')) {
        inFence = !inFence;
        return line;
      }
      if (inFence) return line;

      let out = '';
      let i = 0;
      let inCode = false;
      while (i < line.length) {
        if (line[i] === '`') {
          inCode = !inCode;
          out += '`';
          i += 1;
          continue;
        }
        if (inCode) {
          out += line[i];
          i += 1;
          continue;
        }
        const rest = line.slice(i);
        const urlMatch = rest.match(/^(?:https?|s3|dcc|dcc-sidebar-tab|cuemesh):\/\/[^\s)\]>'"]+/i);
        if (urlMatch) {
          out += urlMatch[0];
          i += urlMatch[0].length;
          continue;
        }
        if (rest.slice(0, cleanNext.length).toLowerCase() === nextLower) {
          const asciiToken = /^[\x20-\x7e]+$/.test(cleanNext);
          const boundaryOk =
            !asciiToken ||
            (!isAsciiIdentChar(line[i - 1]) && !isAsciiIdentChar(line[i + cleanNext.length]));
          if (boundaryOk) {
            out += rest.slice(0, cleanNext.length);
            i += cleanNext.length;
            continue;
          }
        }
        let replaced = false;
        for (const target of targets) {
          if (rest.slice(0, target.length).toLowerCase() === target.toLowerCase()) {
            const asciiToken = /^[\x20-\x7e]+$/.test(target);
            const boundaryOk =
              !asciiToken ||
              (!isAsciiIdentChar(line[i - 1]) && !isAsciiIdentChar(line[i + target.length]));
            if (boundaryOk) {
              out += cleanNext;
              i += target.length;
              replaced = true;
              break;
            }
          }
        }
        if (!replaced) {
          out += line[i];
          i += 1;
        }
      }
      return out;
    })
    .join('\n');
}

export function normalizeFeedProposalSource(
  rawSource: string | undefined | null,
  buddyName: string,
): string {
  const clean = sanitizeBuddyName(buddyName) || DEFAULT_BUDDY_NAME;
  const src = (rawSource || '').trim();
  if (!src || /\s+Proposal$/i.test(src)) {
    return `${clean} Proposal`;
  }
  return src.replace(/^(?:Voxy|光仔)\b/i, clean);
}

export function formatBuddyWindowTitle(name: string): string {
  const clean = sanitizeBuddyName(name) || DEFAULT_BUDDY_NAME;
  return clean === DEFAULT_BUDDY_NAME ? DEFAULT_BUDDY_NAME : `${clean} · ${DEFAULT_BUDDY_NAME}`;
}
