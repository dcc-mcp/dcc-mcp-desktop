import type { ReasoningDisplayMode } from '../types/ecosystem';
import type { ChatSkinId, WorkbenchThread } from '../types/workbench';

export type WorkspaceModeId = 'muse' | 'grok-bots' | 'codex-dots';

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
  /** Show the leftmost slim monochrome icon rail (Codex+Dots: true; Muse & Grok Bots: false by default). */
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
  /** Render the Codex+Dots docked Ongoing Goal bar directly above the composer. */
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

export type WorkspaceLayoutOverrides = Partial<WorkspaceLayoutConfig>;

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
    name: 'Muse 极简模式',
    shortName: 'Muse',
    badge: '默认 · 极简工作台',
    referenceLabel: '极简多对话布局',
    tagline: '自由多对话线程、置顶默认入口、Spaces 空间与目标追踪',
    description:
      '极简无干扰的 AI 助手工作台：所有对话线程平等呈现（默认入口可随时切换或重命名），支持自由新建/分叉/归档线程，共享全局助手信息、系统指令与长期记忆。',
    highlights: [
      '居中沉静头像与微状态，无冗余顶栏胶囊噪音',
      'Spaces 空间货架直连 CueMesh Artifacts 与在线 DCC 实例',
      '统一多对话线程（全局共享记忆 + 独立会话上下文 + 一键分叉）',
      '目标（Goals）与动态（Feed）直连自主任务引擎',
    ],
    cuemeshCapabilities: [
      '/api/v1/sessions (Unified Threads)',
      '/api/v1/artifacts (Spaces)',
      '/api/v1/personal/autonomy/tasks (Goals)',
      '/api/v1/personal/memory (Shared Memory)',
    ],
    layout: {
      showIconRail: false,
      defaultSidebarOpen: true,
      defaultRightPaneOpen: false,
      minimalPersonalHeader: true,
      showSpacesShelf: true,
      showSideChats: true,
      showOngoingGoalBar: false,
      showComposerContextGauge: false,
      showDccGatewayStrip: true,
      showBotGeometricAvatars: false,
      recommendedChatSkin: 'muse-calm',
      recommendedReasoningMode: 'minimal',
      sidebarWidthPx: 248,
    },
  },
  'grok-bots': {
    id: 'grok-bots',
    name: 'Grok Bots 多智能体名册',
    shortName: 'Grok Bots',
    badge: '多 Bot 协作 · Roster',
    referenceLabel: 'Grok Bot 交互范式',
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
      showOngoingGoalBar: false,
      showComposerContextGauge: false,
      showDccGatewayStrip: true,
      showBotGeometricAvatars: true,
      recommendedChatSkin: 'antigravity-studio',
      recommendedReasoningMode: 'minimal',
      sidebarWidthPx: 264,
    },
  },
  'codex-dots': {
    id: 'codex-dots',
    name: 'Codex + Dots 研发工作台',
    shortName: 'Codex + Dots',
    badge: '多会话 + 伴随体',
    referenceLabel: 'Codex & Dots 交互范式',
    tagline: '极细图标轨、新聊天 + Dots 入口、优先事项与底部进行中目标条',
    description:
      '复刻 Codex 带 Dots 伴随智能体的三栏工程工作台：最左极细图标轨 + 侧边会话树（顶部「新聊天」与「Dots 个人伴随体」入口 + 优先事项运行环 + 按时间分组会话）+ 输入框顶部吸附「进行中的目标」条与右侧多标签 Diff/预览分栏。',
    highlights: [
      '极细左侧图标轨 + 264px 会话侧栏（筛选胶囊、检索、新聊天、Dots 伴随体）',
      '优先事项（带实时旋转进度环）与按今天/昨天/本周/更早分组的历史线程',
      '输入框上方吸附「进行中的目标」进度条 + 右下角环形上下文用量表',
      '默认展开右侧多标签容器（Git Diff / Artifacts / 代码 / 浏览器 / DCC 视口）',
    ],
    cuemeshCapabilities: [
      '/api/v1/sessions (Multi-Thread)',
      '/api/v1/personal/lanes (Dots Companion)',
      '/api/v1/personal/autonomy/tasks (Ongoing Goals)',
      '/api/workspace/git-diff (Split Review)',
    ],
    layout: {
      showIconRail: true,
      defaultSidebarOpen: true,
      defaultRightPaneOpen: true,
      minimalPersonalHeader: false,
      showSpacesShelf: false,
      showSideChats: true,
      showOngoingGoalBar: true,
      showComposerContextGauge: true,
      showDccGatewayStrip: true,
      showBotGeometricAvatars: false,
      recommendedChatSkin: 'codex-minimal',
      recommendedReasoningMode: 'minimal',
      sidebarWidthPx: 264,
    },
  },
};

export const WORKSPACE_MODE_LIST: ReadonlyArray<WorkspaceModePreset> = [
  WORKSPACE_MODE_PRESETS.muse,
  WORKSPACE_MODE_PRESETS['grok-bots'],
  WORKSPACE_MODE_PRESETS['codex-dots'],
];

export function isWorkspaceModeId(value: unknown): value is WorkspaceModeId {
  return value === 'muse' || value === 'grok-bots' || value === 'codex-dots';
}

export function resolveWorkspaceModePreset(mode?: WorkspaceModeId | null): WorkspaceModePreset {
  if (mode && isWorkspaceModeId(mode)) {
    return WORKSPACE_MODE_PRESETS[mode];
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

export function resolveDefaultInboxThreadId(
  threads: ReadonlyArray<Pick<WorkbenchThread, 'id' | 'agentId' | 'isDefaultInbox' | 'archived'>>,
  leadAgentId = 'buddy',
): string | null {
  const active = threads.filter((t) => !t.archived && t.agentId === leadAgentId);
  const explicit = active.find((t) => t.isDefaultInbox);
  if (explicit) return explicit.id;
  if (active[0]) return active[0].id;
  const anyActive = threads.find((t) => !t.archived);
  return anyActive?.id ?? threads[0]?.id ?? null;
}

export interface ThreadRecencyGroup {
  key: 'priority' | 'today' | 'yesterday' | 'week' | 'earlier';
  label: string;
  threads: WorkbenchThread[];
}

export function bucketThreadsByRecency(
  threads: WorkbenchThread[],
  now = new Date(),
  excludeThreadId?: string | null,
): ThreadRecencyGroup[] {
  const visible = threads.filter((t) => !t.archived && (!excludeThreadId || t.id !== excludeThreadId));
  const priority: WorkbenchThread[] = [];
  const today: WorkbenchThread[] = [];
  const yesterday: WorkbenchThread[] = [];
  const week: WorkbenchThread[] = [];
  const earlier: WorkbenchThread[] = [];

  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfYesterday = startOfToday - 24 * 60 * 60 * 1000;
  const startOfWeek = startOfToday - 6 * 24 * 60 * 60 * 1000;

  const sorted = [...visible].sort(
    (a, b) =>
      Number(Boolean(b.isDefaultInbox)) - Number(Boolean(a.isDefaultInbox)) ||
      Number(Boolean(b.running)) - Number(Boolean(a.running)) ||
      Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) ||
      new Date(b.updatedAt || 0).getTime() - new Date(a.updatedAt || 0).getTime(),
  );

  for (const th of sorted) {
    if (th.isDefaultInbox || th.pinned || th.running) {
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
  if (priority.length > 0) groups.push({ key: 'priority', label: '置顶与默认', threads: priority });
  if (today.length > 0) groups.push({ key: 'today', label: '今天', threads: today });
  if (yesterday.length > 0) groups.push({ key: 'yesterday', label: '昨天', threads: yesterday });
  if (week.length > 0) groups.push({ key: 'week', label: '本周', threads: week });
  if (earlier.length > 0) groups.push({ key: 'earlier', label: '更早', threads: earlier });
  return groups;
}
