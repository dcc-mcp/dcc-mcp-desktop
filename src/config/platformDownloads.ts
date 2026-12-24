import type { AgentPlatformCatalogEntry, AgentPlatformId, LocalizedCopy } from '../types/guidance';

export const DESKTOP_OFFICIAL_DOWNLOAD_URL =
  'https://github.com/dcc-mcp/dcc-mcp-desktop/releases/latest';

export const ANDROID_STUDIO_DOWNLOAD_URL = 'https://developer.android.com/studio';

export const CUEMESH_DOCS_URL = 'https://github.com/dcc-mcp/dcc-mcp-desktop';

/**
 * Canonical catalog of multi-platform AI execution engines surfaced in the
 * Create Bot / Engine Picker, Onboarding discovery step, and Settings -> AI Accounts.
 * Missing local runtimes route cleanly to official download URLs (zero brittle migration).
 */
export const AGENT_PLATFORM_CATALOG: ReadonlyArray<AgentPlatformCatalogEntry> = [
  {
    id: 'cuemesh',
    short: 'V',
    name: 'CueMesh Default',
    accentColor: '#38bdf8',
    downloadUrl: DESKTOP_OFFICIAL_DOWNLOAD_URL,
    defaultModels: ['Voxy Lead (Default)', 'DCC Pipeline Router', 'Voice Live Bridge'],
    supportsTerminal: true,
    runtimeKeywords: ['cuemesh', 'voxy', 'dcc-main', 'local'],
  },
  {
    id: 'antigravity',
    short: 'A',
    name: 'Antigravity',
    accentColor: '#60a5fa',
    downloadUrl: 'https://antigravity.google',
    defaultModels: ['Gemini 4 Neon', 'Gemini 4 Carbon', 'Gemini 4 Hydrogen'],
    supportsTerminal: true,
    runtimeKeywords: ['antigravity', 'agy', 'gemini'],
  },
  {
    id: 'claude-code',
    short: '✳',
    name: 'Claude Code',
    accentColor: '#f59e0b',
    downloadUrl: 'https://claude.ai/download',
    defaultModels: ['Claude Opus 4.6', 'Claude Sonnet 4.6', 'Claude Haiku 4.5'],
    supportsTerminal: true,
    runtimeKeywords: ['claude', 'anthropic'],
  },
  {
    id: 'codex',
    short: '◎',
    name: 'Codex',
    accentColor: '#e4e4e7',
    downloadUrl: 'https://openai.com/codex',
    defaultModels: ['GPT-5.4 Codex', 'GPT-5.3 Codex Mini', 'o4-mini'],
    supportsTerminal: true,
    runtimeKeywords: ['codex', 'openai', 'gpt'],
  },
  {
    id: 'grok',
    short: 'Ø',
    name: 'Grok (xAI)',
    accentColor: '#c4b5fd',
    downloadUrl: 'https://x.ai',
    defaultModels: ['Grok 4 Fast', 'Grok Code'],
    supportsTerminal: true,
    runtimeKeywords: ['grok', 'xai'],
  },
  {
    id: 'deepseek',
    short: 'D',
    name: 'DeepSeek',
    accentColor: '#38bdf8',
    downloadUrl: 'https://www.deepseek.com',
    defaultModels: ['DeepSeek R2', 'DeepSeek V3.2'],
    supportsTerminal: true,
    runtimeKeywords: ['deepseek', 'dsh'],
  },
  {
    id: 'workbuddy',
    short: 'W',
    name: 'WorkBuddy / CodeBuddy',
    accentColor: '#34d399',
    downloadUrl: 'https://copilot.tencent.com',
    defaultModels: ['CodeBuddy Default', 'WorkBuddy ACP'],
    supportsTerminal: true,
    runtimeKeywords: ['workbuddy', 'codebuddy'],
  },
  {
    id: 'openclaw',
    short: '⚡',
    name: 'OpenClaw',
    accentColor: '#f87171',
    downloadUrl: 'https://openclaw.ai',
    defaultModels: ['OpenClaw Agent'],
    supportsTerminal: true,
    runtimeKeywords: ['openclaw', 'mausbot', 'openmausbot'],
  },
  {
    id: 'copilot',
    short: 'GH',
    name: 'GitHub Copilot CLI',
    accentColor: '#a1a1aa',
    downloadUrl: 'https://github.com/features/copilot',
    defaultModels: ['Copilot Default'],
    supportsTerminal: true,
    runtimeKeywords: ['copilot', 'gh-copilot'],
  },
  {
    id: 'cursor',
    short: 'C',
    name: 'Cursor Agent',
    accentColor: '#a1a1aa',
    downloadUrl: 'https://cursor.com/downloads',
    defaultModels: ['Cursor Agent CLI'],
    supportsTerminal: true,
    runtimeKeywords: ['cursor'],
  },
];

export function findPlatformCatalogEntry(id: AgentPlatformId): AgentPlatformCatalogEntry {
  return (
    AGENT_PLATFORM_CATALOG.find((entry) => entry.id === id) ?? AGENT_PLATFORM_CATALOG[0]!
  );
}

export function pickLocalizedText(copy: LocalizedCopy, locale?: string | null): string {
  const norm = (locale || 'en-US').toLowerCase();
  if (norm.startsWith('zh')) return copy['zh-CN'] || copy['en-US'];
  if (norm.startsWith('ja')) return copy['ja-JP'] || copy['en-US'];
  return copy['en-US'] || copy['zh-CN'];
}
