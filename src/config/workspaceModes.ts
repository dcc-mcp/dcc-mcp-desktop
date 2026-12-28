import type { ReasoningDisplayMode } from '../types/ecosystem';
import type { ChatSkinId, WorkbenchThread } from '../types/workbench';

export type WorkspaceModeId = 'muse' | 'grok-bots' | 'studio';

export type BotGeometricShape =
  | 'circle'
  | 'hexagon'
  | 'triangle'
  | 'diamond'
  | 'rounded-square';

export interface BotSectionGroup {
  id: string;
  name: string;
  botIds: string[];
  collapsed?: boolean;
}

export interface WorkspaceLayoutConfig {
  /** Show the leftmost slim monochrome icon rail (engineering: true; Muse & Grok Bots: false by default). */
  showIconRail: boolean;
  /** Expand the primary workspace sidebar on desktop viewports by default. */
  defaultSidebarOpen: boolean;
  /** Open the right split container (Spaces / Diff / Artifacts / Browser) by default on wide desktop. */
  defaultRightPaneOpen: boolean;
  /** Keep the top chat header ultra-calm (Muse personal stage without noisy telemetry pills). */
  minimalPersonalHeader: boolean;
  /** Render the Muse-style Spaces shelf (CueMesh Magpie Artifacts + Live DCC Workspaces). */
  showSpacesShelf: boolean;
  /** Render the Muse-style Side Chats breakout threads section. */
  showSideChats: boolean;
  /** Render federated cross-app conversations in the left sidebar (customizable). */
  showExternalSessions: boolean;
  /** Render the Codex-style Code Review (PR) entry in the left sidebar (customizable). */
  showCodeReview: boolean;
  /** Render the engineering docked Ongoing Goal bar directly above the composer. */
  showOngoingGoalBar: boolean;
  /** Render the Codex-style circular context/memory gauge ring in the composer footer. */
  showComposerContextGauge: boolean;
  /** Render a compact live DCC-MCP Gateway strip inside the workspace sidebar. */
  showDccGatewayStrip: boolean;
  /** Render Grok Bot-style geometric avatars & status dots for multi-bot rosters. */
  showBotGeometricAvatars: boolean;
  /** Curated default chat bubble/composer surface skin for this mode. */
  recommendedChatSkin: ChatSkinId;
  /** Curated default activity & reasoning disclosure policy. */
  recommendedReasoningMode: ReasoningDisplayMode;
  /** Sidebar pixel width on desktop viewports. */
  sidebarWidthPx: number;
}

type SidebarSection = 'showWork' | 'showFeed' | 'showSpacesShelf' | 'showSideChats'
  | 'showExternalSessions' | 'showCodeReview' | 'showDccGatewayStrip' | 'showUtilities';

const sidebarDestinations = ['work', 'feed', 'plugins', 'files', 'goals', 'memory', 'automations', 'assay'] as const;
export type SidebarDestination = typeof sidebarDestinations[number];
type SidebarProfile = 'standard' | 'minimal' | 'studio';
export interface SidebarNavigationPreference {
  order: SidebarDestination[];
  pinned: SidebarDestination[];
}

export type WorkspaceLayoutOverrides = Partial<WorkspaceLayoutConfig> & {
  minimalSidebar?: boolean;
  minimalSections?: Partial<Record<SidebarSection, boolean>>;
  sidebarNavigation?: Partial<Record<SidebarProfile, SidebarNavigationPreference>>;
  /** The chat layout is independent of workspace mode and sidebar section filters. */
  chatLayout?: 'standard' | 'minimal';
  showChatHeader?: boolean;
  minimalSidebarOpen?: boolean;
  minimalRightPaneOpen?: boolean;
  minimalHeaderOpen?: boolean;
  previewWidthPx?: number;
  widePreviewWidthPx?: number;
  stackedSidebarHeightPx?: number;
  stackedPreviewHeightPx?: number;
  composerHeightPx?: number;
};

export function chatChrome(layout: WorkspaceLayoutConfig, overrides: WorkspaceLayoutOverrides) {
  const minimal = overrides.chatLayout === 'minimal';
  return {
    minimal,
    sidebarOpen: minimal ? overrides.minimalSidebarOpen === true : layout.defaultSidebarOpen,
    rightPaneOpen: minimal ? overrides.minimalRightPaneOpen === true : layout.defaultRightPaneOpen,
    headerOpen: minimal ? overrides.minimalHeaderOpen === true : overrides.showChatHeader !== false,
  };
}

// Keep a complete order, including unpinned entries. Personal tabs have their own registry.
export function sidebarNavigation(overrides: WorkspaceLayoutOverrides, studio = false) {
  const profile: SidebarProfile = studio ? 'studio' : overrides.minimalSidebar ? 'minimal' : 'standard';
  const minimal = profile === 'minimal';
  const preference = overrides.sidebarNavigation?.[profile];
  const defaults: SidebarDestination[] = studio
    ? ['work', 'feed', 'assay', 'plugins', 'files']
    : ['work', 'feed', 'plugins', 'files'];
  const initial = defaults.filter(id => {
    if (minimal && id === 'work') return overrides.minimalSections?.showWork === true;
    if (minimal && id === 'feed') return overrides.minimalSections?.showFeed === true;
    return true;
  });
  const known = (ids: SidebarDestination[] | undefined) =>
    Array.isArray(ids) ? ids.filter(id => sidebarDestinations.includes(id)) : [];
  const order = [...new Set([...known(preference?.order), ...defaults, ...sidebarDestinations])];
  const pins = known(preference?.pinned);
  const intentionalEmpty = Array.isArray(preference?.pinned) && preference.pinned.length === 0;
  const selected = new Set(pins.length || intentionalEmpty ? pins : initial);
  const showCodeReview = minimal ? overrides.minimalSections?.showCodeReview === true
    : overrides.showCodeReview ?? WORKSPACE_MODE_PRESETS[studio ? 'studio' : 'muse'].layout.showCodeReview;
  const enabled = order.filter(id => id !== 'assay' || showCodeReview);
  return {
    profile, order, enabled, showCodeReview,
    // Keep pin choices even when a separate display option hides the corresponding entry.
    allPinned: order.filter(id => selected.has(id)),
    pinned: enabled.filter(id => selected.has(id)),
    more: enabled.filter(id => !selected.has(id)),
  };
}

export function personalSidebar(overrides: WorkspaceLayoutOverrides) {
  const normal = resolveEffectiveLayoutConfig('muse', overrides);
  const navigation = sidebarNavigation(overrides);
  const minimal = overrides.minimalSidebar === true;
  const visible = (key: SidebarSection, fallback: boolean) =>
    minimal ? overrides.minimalSections?.[key] === true : fallback;
  return {
    ...navigation,
    minimal,
    showWork: navigation.pinned.includes('work'),
    showFeed: navigation.pinned.includes('feed'),
    showUtilities: visible('showUtilities', true),
    showSpacesShelf: visible('showSpacesShelf', normal.showSpacesShelf),
    showSideChats: visible('showSideChats', normal.showSideChats),
    showExternalSessions: visible('showExternalSessions', normal.showExternalSessions),
    showDccGatewayStrip: visible('showDccGatewayStrip', normal.showDccGatewayStrip),
  };
}

export interface WorkspaceModePreset {
  id: WorkspaceModeId;
  name: string;
  shortName: string;
  badge: string;
  referenceLabel: string;
  tagline: string;
  description: string;
  highlights: string[];
  cuemeshCapabilities: string[];
  layout: WorkspaceLayoutConfig;
}

export const DEFAULT_WORKSPACE_MODE: WorkspaceModeId = 'muse';

export const WORKSPACE_MODE_PRESETS: Record<WorkspaceModeId, WorkspaceModePreset> = {
  muse: {
    id: 'muse',
    name: '极简个人助理',
    shortName: '专注助理',
    badge: '个人助手',
    referenceLabel: '极简专注范式',
    tagline: '单主线对话、支线讨论、Spaces 空间与目标追踪',
    description:
      '默认采用极简无干扰的个人助手交互：单一沉静主对话流居中呈现，左侧收拢主对话、目标、灵感动态、互通记忆、Spaces（交互微应用与在线 DCC 空间）与支线对话，右侧容器按需呼出。',
    highlights: [
      '居中沉静头像与微状态，无冗余顶栏胶囊噪音',
      'Spaces 空间货架直连 CueMesh Artifacts 与在线 DCC 实例',
      '主对话（长期共享记忆）+ 一键分叉支线对话（Side Chats）',
      '目标（Goals）与灵感（Ideas/Feed）直连 CueMesh 自主任务引擎',
    ],
    cuemeshCapabilities: [
      '/api/v1/personal/timeline',
      '/api/v1/artifacts (Spaces)',
      '/api/v1/personal/autonomy/tasks (Goals)',
      '/api/v1/sessions (Side Chats)',
    ],
    layout: {
      showIconRail: false,
      defaultSidebarOpen: true,
      defaultRightPaneOpen: false,
      minimalPersonalHeader: true,
      showSpacesShelf: true,
      showSideChats: true,
      showExternalSessions: false,
      showCodeReview: true,
      showOngoingGoalBar: false,
      showComposerContextGauge: true,
      showDccGatewayStrip: true,
      showBotGeometricAvatars: false,
      recommendedChatSkin: 'muse-calm',
      recommendedReasoningMode: 'hidden',
      sidebarWidthPx: 236,
    },
  },
  'grok-bots': {
    id: 'grok-bots',
    name: '多专员名册工作台',
    shortName: '专员名册',
    badge: '多 Bot 协作 · Roster',
    referenceLabel: '多角色协同范式',
    tagline: '几何徽标 Bot 名册、置顶与自定义分组、Ctrl+Shift+I 详情抽屉',
    description:
      '面向多角色 AI 同事协同：左侧以持久 Bot 名册为核心，支持几何图标区分角色、运行跳动点与未读蓝点、置顶与自定义分组、侧栏隐藏而不删历史、连接应用与频道，底部固定账户与全局设置入口。',
    highlights: [
      '一键创建真实 CueMesh 专项 Bot，支持置顶 / 分组 / 隐藏管理',
      '几何徽标区分多智能体身份，运行中动态点与未读状态提示',
      '点击顶栏 Bot 名称或按 Ctrl+Shift+I 展开角色详情与权限抽屉',
      'Connect Apps 直达 DCC-MCP 网关、MCP 插件与飞书/钉钉/企微通道',
    ],
    cuemeshCapabilities: [
      '/api/v1/agents (Bot Roster CRUD)',
      '/api/v1/channels (IM Ingress)',
      '/api/v1/bots (Autonomous Jobs)',
      '/api/v1/plugins (Connect Apps)',
    ],
    layout: {
      showIconRail: false,
      defaultSidebarOpen: true,
      defaultRightPaneOpen: false,
      minimalPersonalHeader: false,
      showSpacesShelf: false,
      showSideChats: false,
      showExternalSessions: false,
      showCodeReview: true,
      showOngoingGoalBar: false,
      showComposerContextGauge: true,
      showDccGatewayStrip: true,
      showBotGeometricAvatars: true,
      recommendedChatSkin: 'antigravity-studio',
      recommendedReasoningMode: 'hidden',
      sidebarWidthPx: 248,
    },
  },
  studio: {
    id: 'studio',
    name: 'Bots 与项目工作台',
    shortName: 'Bots 与项目',
    badge: 'Orca 统一视图 · Bots + 项目',
    referenceLabel: 'Orca Unified Studio',
    tagline: '上方管理专项 Bots 与主聊天，下方聚合多项目工作树与分屏审查',
    description:
      '融合原专员名册与研发工作台：左侧上方直达专项 Bots 名册与一键新建 Bot，下方按项目与工作树组织跨端会话、代码 Diff 与实时 DCC 视口。',
    highlights: [
      '上方 Bots 名册：支持一键创建多平台专项 Bot、主聊天切换与实时运行状态',
      '下方多项目工作树：按项目与 Git 分支分组，支持重命名别名与跨端会话联动',
      '个人对话与研发任务自动切换输入栏上下文，支持 /status /fast /persistent 斜杠指令',
      '右侧多标签容器对照代码变更 Diff / Artifacts / 实时 DCC 视口',
    ],
    cuemeshCapabilities: [
      '/api/v1/sessions (Multi-Thread)',
      '/api/v1/personal/lanes (Personal Assistant)',
      '/api/v1/personal/autonomy/tasks (Ongoing Goals)',
      '/api/workspace/git-diff (Split Review)',
    ],
    layout: {
      showIconRail: false,
      defaultSidebarOpen: true,
      defaultRightPaneOpen: true,
      minimalPersonalHeader: false,
      showSpacesShelf: false,
      showSideChats: true,
      showExternalSessions: false,
      showCodeReview: true,
      showOngoingGoalBar: true,
      showComposerContextGauge: true,
      showDccGatewayStrip: true,
      showBotGeometricAvatars: false,
      recommendedChatSkin: 'codex-minimal',
      recommendedReasoningMode: 'minimal',
      sidebarWidthPx: 244,
    },
  },
};

export const WORKSPACE_MODE_LIST: ReadonlyArray<WorkspaceModePreset> = [
  WORKSPACE_MODE_PRESETS.muse,
  WORKSPACE_MODE_PRESETS.studio,
];

export function isWorkspaceModeId(value: unknown): value is WorkspaceModeId {
  return value === 'muse' || value === 'grok-bots' || value === 'studio';
}

/** Migrate legacy persisted mode keys cleanly without dropping user preferences. */
export function normalizeWorkspaceModeId(value: unknown): WorkspaceModeId | null {
  if (value === 'muse' || value === 'studio') return value;
  if (value === 'grok-bots' || value === 'codex-dots') return 'studio';
  return null;
}

export function resolveWorkspaceModePreset(mode?: WorkspaceModeId | string | null): WorkspaceModePreset {
  const normalized = normalizeWorkspaceModeId(mode);
  if (normalized) {
    return WORKSPACE_MODE_PRESETS[normalized];
  }
  return WORKSPACE_MODE_PRESETS[DEFAULT_WORKSPACE_MODE];
}

export function resolveEffectiveLayoutConfig(
  mode: WorkspaceModeId,
  overrides?: WorkspaceLayoutOverrides | null,
): WorkspaceLayoutConfig {
  const base = resolveWorkspaceModePreset(mode).layout;
  if (!overrides) return { ...base };
  return {
    ...base,
    ...Object.fromEntries(
      Object.entries(overrides).filter(([, value]) => value !== undefined),
    ),
  } as WorkspaceLayoutConfig;
}

const BOT_SHAPES: readonly BotGeometricShape[] = [
  'hexagon',
  'circle',
  'diamond',
  'triangle',
  'rounded-square',
];

const BOT_MATTE_ACCENTS: readonly string[] = [
  '#38bdf8',
  '#34d399',
  '#fbbf24',
  '#a78bfa',
  '#fb7185',
  '#94a3b8',
];

export function resolveBotEmblemStyle(
  agentId: string,
  index = 0,
): { shape: BotGeometricShape; accent: string } {
  let hash = 0;
  for (let i = 0; i < agentId.length; i += 1) {
    hash = (hash * 31 + agentId.charCodeAt(i)) >>> 0;
  }
  const shape = BOT_SHAPES[(hash + index) % BOT_SHAPES.length]!;
  const accent = BOT_MATTE_ACCENTS[(hash + index) % BOT_MATTE_ACCENTS.length]!;
  return { shape, accent };
}

export function resolvePersonalSessionId(
  threads: ReadonlyArray<Pick<WorkbenchThread, 'id'>>,
  leadAgentId = 'voxy-lead',
): string {
  const preferred = `personal_${leadAgentId || 'voxy-lead'}`;
  const exact = threads.find((t) => t.id === preferred);
  if (exact) return exact.id;
  const anyPersonal = threads.find((t) => t.id.startsWith('personal_'));
  if (anyPersonal) return anyPersonal.id;
  return preferred;
}

export interface ThreadRecencyGroup {
  key: 'priority' | 'today' | 'yesterday' | 'week' | 'earlier';
  label: string;
  threads: WorkbenchThread[];
}

export function bucketThreadsByRecency(
  threads: WorkbenchThread[],
  now = new Date(),
  personalSessionId = 'personal_voxy-lead',
): ThreadRecencyGroup[] {
  const nonPersonal = threads.filter((t) => t.id !== personalSessionId);
  const priority: WorkbenchThread[] = [];
  const today: WorkbenchThread[] = [];
  const yesterday: WorkbenchThread[] = [];
  const week: WorkbenchThread[] = [];
  const earlier: WorkbenchThread[] = [];

  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfYesterday = startOfToday - 24 * 60 * 60 * 1000;
  const startOfWeek = startOfToday - 6 * 24 * 60 * 60 * 1000;

  const sorted = [...nonPersonal].sort(
    (a, b) => new Date(b.updatedAt || 0).getTime() - new Date(a.updatedAt || 0).getTime(),
  );

  for (const th of sorted) {
    if (th.pinned || th.running) {
      priority.push(th);
      continue;
    }
    const ts = new Date(th.updatedAt || 0).getTime();
    if (!Number.isFinite(ts) || ts >= startOfToday) {
      today.push(th);
    } else if (ts >= startOfYesterday) {
      yesterday.push(th);
    } else if (ts >= startOfWeek) {
      week.push(th);
    } else {
      earlier.push(th);
    }
  }

  const groups: ThreadRecencyGroup[] = [];
  if (priority.length > 0) groups.push({ key: 'priority', label: '优先事项', threads: priority });
  if (today.length > 0) groups.push({ key: 'today', label: '今天', threads: today });
  if (yesterday.length > 0) groups.push({ key: 'yesterday', label: '昨天', threads: yesterday });
  if (week.length > 0) groups.push({ key: 'week', label: '本周', threads: week });
  if (earlier.length > 0) groups.push({ key: 'earlier', label: '更早', threads: earlier });
  return groups;
}
