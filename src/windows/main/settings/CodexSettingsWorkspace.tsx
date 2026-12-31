import { BUDDY_NAME } from '../../../lib/buddyIdentity';
import { VOXY_SKINS } from '../../../types/workbench';
import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { cuaNavigation, CuaContentReady } from './cuaNavigation';
import { useTranslation } from 'react-i18next';
import { DownloadsGlyph } from '../../../components/ui/choiceIcons';
import {
  Activity,
  AppWindow,
  ArrowLeft,
  BookOpen,
  Bug,
  Copy,
  ExternalLink,
  FolderOpen,
  Globe,
  HardDrive,
  History,
  LayoutTemplate,
  MessageSquareShare,
  MonitorCog,
  Compass,
  Mic,
  Palette,
  Plug,
  RotateCcw,
  Search,
  Smartphone,
  Sparkles,
  TabletSmartphone,
  Timer,
  Workflow,
  X,
} from 'lucide-react';
import { openExternalUrl, pickProjectFolderNative } from '../../../api/workbenchCommands';
import { exportTelemetryJson, getTelemetryPerfSnapshot, getTelemetrySummary } from '../../../lib/telemetryLogger';
import { DesktopCloseBehaviorCard } from '../../../components/shell/DesktopExitPrompt';
import { AssistantAvatar } from '../../../components/AssistantAvatar';
import {
  ChecklistProgressRing,
  SettingsChecklistPage,
  useDerivedChecklistMilestones,
} from '../../../components/guidance/OnboardingChecklistCard';
import { DESKTOP_OFFICIAL_DOWNLOAD_URL } from '../../../config/platformDownloads';
import { getAvailableLocales } from '../../../i18n';
import { detectPlatformCapabilities, resolveCueMeshOrigin } from '../../../platform/platformAdapter';
import { useGuidanceStore } from '../../../stores/useGuidanceStore';
import { useWorkbenchStore } from '../../../stores/useWorkbenchStore';
import {
  CHAT_FONT_PRESETS,
  CHAT_SKIN_PRESETS,
  fontDesc,
  fontLabel,
  skinDesc,
  skinLabel,
} from '../HybridComposer';
import { DesktopUpdateCard } from '../DesktopUpdateCard';
import { ProactiveAgentSettingsCard } from '../../../components/guidance/ProactiveAgentSettingsCard';
import { PortraitMotionControl } from './PortraitMotionControl';
import { ConversationDisplayCard } from './ConversationDisplayCard';
import { DccMcpBindingCard } from './DccMcpBindingCard';
import { DevBridgeCard } from './DevBridgeCard';
import { EcosystemVersionsCard } from './EcosystemVersionsCard';
import { FeedSubscriptionSettingsCard } from './FeedSubscriptionSettingsCard';
import { MagpieMcpCard } from './MagpieMcpCard';
import { MobileHttpAccessCard } from './MobileHttpAccessCard';
import { RingtoneCard } from './RingtoneCard';
import { VoiceModelsConfigCard } from './VoiceModelsConfigCard';
import { LocalVoiceSetupCard } from './LocalVoiceSetupCard';
import { WorkspaceModeSettingsCard } from './WorkspaceModeSettingsCard';
import { HeadlessServiceHubCard } from './HeadlessServiceHubCard';
import { StudioDiscoveryAndDeployCard } from './StudioDiscoveryAndDeployCard';

const ComputerControlPage = lazy(() =>
  import('./ComputerControlSettings').then((m) => ({ default: m.ComputerControlPage })),
);
const BrowserSettingsPage = lazy(() =>
  import('./BrowserSettings').then((m) => ({ default: m.BrowserSettingsPage })),
);
const ScriptAutomationSettingsPage = lazy(() =>
  import('./ScriptAutomationSettings').then((m) => ({ default: m.ScriptAutomationSettings })),
);
const AssayUsageSettingsPage = lazy(() =>
  import('./AssayUsageSettingsPage').then((m) => ({ default: m.AssayUsageSettingsPage })),
);
const ExternalSessionsSettingsPage = lazy(() =>
  import('./ExternalSessionsSettingsPage').then((m) => ({
    default: m.ExternalSessionsSettingsPage,
  })),
);
const OrchestrationSettingsPage = lazy(() =>
  import('./OrchestrationSettingsPage').then((m) => ({ default: m.OrchestrationSettingsPage })),
);
const MobileEmulatorSettingsPage = lazy(() =>
  import('./MobileEmulatorSettingsPage').then((m) => ({ default: m.MobileEmulatorSettingsPage })),
);
import { consumePendingSettingsTab } from '../CodeReviewPrView';

const MemorySettings = lazy(() =>
  import('../PersonalMemoryView').then((module) => ({ default: module.PersonalMemoryView })),
);

export type CodexSettingsTabId =
  | 'memory'
  | 'general'
  | 'usage'
  | 'appearance'
  | 'language'
  | 'voice'
  | 'external-sessions'
  | 'orchestration'
  | 'mobile'
  | 'channels'
  | 'mcp'
  | 'computer'
  | 'browser'
  | 'automations'
  | 'emulator'
  | 'updates'
  | 'window'
  | 'debug'
  | 'checklist';

interface SettingsNavItem {
  id: CodexSettingsTabId;
  label: string;
  desc: string;
  keywords: string;
  icon: typeof LayoutTemplate;
  badge?: string;
}

interface SettingsNavGroup {
  id: string;
  title: string;
  items: SettingsNavItem[];
}

const SETTINGS_NAV_GROUPS: SettingsNavGroup[] = [
  {
    id: 'preferences',
    title: '偏好设置',
    items: [
      {
        id: 'general',
        label: '模式与布局',
        desc: '切换 研发工作台 / Muse / GrokBot 工作台布局与对话展示密度',
        keywords: 'mode layout codex studio muse grokbot sidebar reasoning display',
        icon: LayoutTemplate,
      },
      {
        id: 'memory',
        label: '记忆',
        desc: '跨端共享范围、核心索引、专题与历史归档',
        keywords: 'memory MEMORY.md recall search topics archive federation 互通记忆 共享 搜索 归档 記憶',
        icon: BookOpen,
      },
      {
        id: 'usage',
        label: '用量统计',
        desc: '查看 Token 消耗、模型分布、PR 快捷动作与命令保护',
        keywords: 'token usage cuemesh cost model heatmap stagecut pr hook guard',
        icon: Activity,
      },
      {
        id: 'appearance',
        label: '外观与皮肤',
        desc: '深浅主题、画布亮度、对话皮肤、字体字重与官方桌面伴侣形象',
        keywords: 'theme dark light brightness skin font typography voxy pet portrait motion animation 动效 アニメーション',
        icon: Palette,
      },
      {
        id: 'language',
        label: '语言与回复',
        desc: '界面显示语言与全局 Agent 思考/回复输出语言偏好',
        keywords: 'locale language zh en ja reply i18n',
        icon: Globe,
      },
      {
        id: 'voice',
        label: '语音与彩铃',
        desc: '实时语音通话引擎、Live API Key 与拨号彩铃音效配置',
        keywords: 'voice live call ringtone audio codex openai webspeech mic',
        icon: Mic,
      },
    ],
  },
  {
    id: 'capabilities',
    title: 'DCC 能力',
    items: [
      {
        id: 'orchestration',
        label: '多智能体编排',
        desc: '通过 CueMesh CLI 零 MCP 确认地协调多智能体工作树、交接上下文与后台终端',
        keywords: 'orchestration cuemesh cli subagent worktree handoff nesting workers skill stub',
        icon: Workflow,
        badge: 'NEW',
      },
      {
        id: 'mcp',
        label: 'DCC-MCP 与插件',
        desc: 'DCC-MCP 网关绑定策略、Magpie Artifact MCP 与本地插件生态',
        keywords: 'mcp gateway dcc maya blender houdini unreal speedtree magpie plugin',
        icon: Plug,
      },
      {
        id: 'computer',
        label: '电脑操控',
        desc: '管理 Agent 可操作的桌面应用、浏览器扩展通道与始终允许的应用',
        keywords: 'computer use control apps allowed browser extension chrome edge cua native messaging',
        icon: MonitorCog,
      },
    ],
  },
  {
    id: 'collab',
    title: '协作与连接',
    items: [
      {
        id: 'external-sessions',
        label: '跨端会话',
        desc: '浏览并原线续聊 Codex、Claude Code、Antigravity、CodeBuddy 与 WorkBuddy 会话',
        keywords: 'external sessions codex claude antigravity codebuddy workbuddy resume 跨端对话 续聊 引用',
        icon: History,
      },
      {
        id: 'mobile',
        label: '手机扫码配对',
        desc: '局域网 Wi-Fi 直连、4G/5G 云端中继与免密二维码配对',
        keywords: 'mobile qr pair lan wifi relay wechat phone http',
        icon: Smartphone,
      },
      {
        id: 'channels',
        label: '企微与消息通道',
        desc: '企业微信、微信、飞书、钉钉机器人绑定与动态流推送订阅',
        keywords: 'wecom wechat feishu dingtalk webhook feed subscription bot',
        icon: MessageSquareShare,
      },
    ],
  },
  {
    id: 'workflow',
    title: '工作流程',
    items: [
      {
        id: 'automations',
        label: '脚本自动化',
        desc: '零 Token 脚本轮询任务、状态面板与事件路由（日志 / 通知 / Webhook / 唤醒 Agent）',
        keywords: 'script automation watcher polling interval cron zero token webhook agent event',
        icon: Timer,
      },
      {
        id: 'browser',
        label: '浏览器',
        desc: '内置浏览器的地址栏显示、浏览数据与持久化配置文件',
        keywords: 'browser url address bar cookies cache clear data profile webview',
        icon: Compass,
      },
      {
        id: 'emulator',
        label: '手机模拟器',
        desc: '配置本地 Android SDK 与 CueMesh CLI 移动端模拟器操控技能',
        keywords: 'mobile emulator android sdk adb cuemesh cli phone simulator',
        icon: TabletSmartphone,
        badge: 'NEW',
      },
    ],
  },
  {
    id: 'system',
    title: '系统与远程',
    items: [
      {
        id: 'updates',
        label: '版本与更新',
        desc: '桌面客户端签名更新、本版新功能亮点与官网下载入口',
        keywords: 'update version upgrade stable nightly sidecar ecosystem whats new changelog download',
        icon: DownloadsGlyph,
      },
      {
        id: 'window',
        label: '窗口与托盘',
        desc: '最小化到后台托盘与优雅退出守护进程策略',
        keywords: 'window close tray minimize background quit',
        icon: AppWindow,
      },
      {
        id: 'debug',
        label: '调试与自动化',
        desc: 'WebView2 CDP 远程调试桥接开关（用于自动化测试与外部插件驱动）',
        keywords: 'debug cdp automation playwright cua bridge devtools',
        icon: Bug,
      },
    ],
  },
];

const ALL_NAV_ITEMS = SETTINGS_NAV_GROUPS.flatMap((g) => g.items);

const VALID_TAB_IDS = new Set<string>([...ALL_NAV_ITEMS.map((i) => i.id), 'checklist']);

/**
 * Codex-aligned two-column Settings workspace:
 * - Left categorized navigation sidebar with instant keyword search & distinct active pill.
 * - Right clean detail canvas displaying only the active settings section.
 */
export function CodexSettingsWorkspace({ onReturnToChat }: { onReturnToChat?: () => void }) {
  const { t } = useTranslation();
  const {
    skin,
    setSkin,
    themePreference,
    setThemePreference,
    brightness,
    setBrightness,
    chatSkin,
    setChatSkin,
    chatFont,
    setChatFont,
    chatTextSize,
    setChatTextSize,
    reasoningDisplayMode,
    setReasoningDisplayMode,
    locale,
    setLocale,
    setReplyLanguage,
    voiceEngine,
    setVoiceEngine,
    openAiApiKey,
    setOpenAiApiKey,
    runtimeConfig,
    setBotDrawerAgentId,
    setCustomizeSection,
    setRailView,
    openMagpieTab,
    openStandalonePet,
  } = useWorkbenchStore();

  const [activeTab, setActiveTab] = useState<CodexSettingsTabId>(() => {
    const pending = consumePendingSettingsTab();
    if (cuaNavigation.initialTab) return cuaNavigation.initialTab;
    if (pending === 'memory' || pending === 'usage' || pending === 'external-sessions') return pending;
    if (typeof window !== 'undefined') {
      const qTab = new URLSearchParams(window.location.search).get('tab');
      if (qTab === 'memory' || qTab === 'usage' || qTab === 'external-sessions') return qTab;
    }
    return 'general';
  });
  const [searchQuery, setSearchQuery] = useState('');
  const lastSettingsTab = useRef<CodexSettingsTabId>('general');
  const [memoryVisited, setMemoryVisited] = useState(activeTab === 'memory');
  useEffect(() => {
    if (activeTab === 'memory') setMemoryVisited(true);
    else lastSettingsTab.current = activeTab;
  }, [activeTab]);
  const requestedSettingsTab = useGuidanceStore((s) => s.requestedSettingsTab);
  const requestSettingsTab = useGuidanceStore((s) => s.requestSettingsTab);
  useLayoutEffect(() => {
    // Do not acknowledge a tab that the pending guided step will replace.
    if (requestedSettingsTab && VALID_TAB_IDS.has(requestedSettingsTab) && requestedSettingsTab !== activeTab) return;
    return cuaNavigation.commitTab(activeTab, setActiveTab);
  }, [activeTab, requestedSettingsTab]);
  const openWhatsNew = useGuidanceStore((s) => s.openWhatsNew);
  const openWizard = useGuidanceStore((s) => s.openWizard);
  const checklist = useDerivedChecklistMilestones();

  useEffect(() => {
    if (!requestedSettingsTab) return;
    if (VALID_TAB_IDS.has(requestedSettingsTab)) {
      setActiveTab(requestedSettingsTab as CodexSettingsTabId);
    }
    requestSettingsTab(null);
  }, [requestedSettingsTab, requestSettingsTab]);

  const filteredGroups = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return SETTINGS_NAV_GROUPS;
    return SETTINGS_NAV_GROUPS.map((group) => ({
      ...group,
      items: group.items.filter(
        (item) =>
          (item.id === 'memory' && t('conversationNav.memory').toLowerCase().includes(q)) ||
          item.label.toLowerCase().includes(q) ||
          item.desc.toLowerCase().includes(q) ||
          item.keywords.toLowerCase().includes(q),
      ),
    })).filter((g) => g.items.length > 0);
  }, [searchQuery, t]);

  const currentTabMeta =
    activeTab === 'checklist'
      ? {
          id: 'checklist' as const,
          label: t('guidance.checklist.title'),
          desc: t('guidance.checklist.settingsHint'),
        }
      : (ALL_NAV_ITEMS.find((item) => item.id === activeTab) ?? ALL_NAV_ITEMS[0]!);

  return (
    <div
      data-testid="codex-settings-workspace"
      data-memory-active={activeTab === 'memory' || undefined}
      style={{ containerType: 'inline-size', containerName: 'settings-workspace' }}
      className="flex min-h-0 min-w-0 flex-1 overflow-hidden bg-[var(--dcc-canvas)]"
    >
      {/* Left Categorized Navigation Column (matches Codex desktop settings rail) */}
      <aside className="dcc-settings-rail flex w-[232px] shrink-0 flex-col border-r border-[var(--dcc-divider)] bg-[var(--dcc-sidebar)] select-none">
        <div className="dcc-settings-tools space-y-2.5 px-3 pb-2.5 pt-4">
          <div className="flex items-center justify-between gap-2 px-1">
            <div className="text-[14px] font-semibold tracking-[-0.015em] text-[var(--dcc-text)]">
              {t('views.settingsTitle')}
            </div>
            <button
              type="button"
              data-testid="settings-back-to-chat"
              onClick={onReturnToChat ?? (() => setRailView('home'))}
              title="返回对话"
              className="inline-flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[7px] px-2 text-[11px] text-[var(--dcc-muted)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
            >
              <ArrowLeft size={12} />
              <span>返回</span>
            </button>
          </div>
          <div className="flex h-[30px] items-center gap-1.5 rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 focus-within:border-[var(--dcc-border-strong)]">
            <Search
              size={12.5}
              className="shrink-0 text-[var(--dcc-muted)]"
            />
            <input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="搜索设置…"
              data-testid="settings-search-input"
              className="h-full min-w-0 flex-1 bg-transparent text-[12px] text-[var(--dcc-text)] placeholder:text-[var(--dcc-muted)] focus:outline-none"
            />
            {searchQuery && (
              <button
                type="button"
                aria-label="清除搜索"
                onClick={() => setSearchQuery('')}
                className="grid h-5 w-5 shrink-0 place-items-center rounded text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
              >
                <X size={12} />
              </button>
            )}
          </div>
        </div>

        <nav
          className="dcc-scroll-thin flex-1 space-y-4 overflow-y-auto px-2 pb-4 pt-1"
          aria-label="Settings sections"
        >
          {filteredGroups.map((group) => (
            <div key={group.id} className="dcc-settings-group space-y-0.5">
              <div className="px-2.5 pb-1 text-[10.5px] font-medium text-[var(--dcc-muted)]">
                {group.title}
              </div>
              {group.items.map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    data-testid={`settings-tab-${item.id}`}
                    aria-current={active ? 'page' : undefined}
                    onClick={() => setActiveTab(item.id)}
                    className={`flex w-full items-center gap-2.5 whitespace-nowrap rounded-[8px] px-2.5 py-[7px] text-left text-[12.5px] transition-colors ${
                      active
                        ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                        : 'text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
                    }`}
                  >
                    <Icon
                      size={14}
                      strokeWidth={active ? 2 : 1.75}
                      className={`shrink-0 ${active ? 'text-[var(--dcc-text)]' : 'text-[var(--dcc-muted)]'}`}
                    />
                    <span className="min-w-0 flex-1 truncate">{item.id === 'memory' ? t('conversationNav.memory') : item.label}</span>
                    {item.badge && (
                      <span className="shrink-0 rounded-[5px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-1.5 py-0.5 font-mono-tabular text-[9.5px] font-medium text-[var(--dcc-muted)]">
                        {item.badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          ))}

          {filteredGroups.length === 0 && (
            <div className="px-3 py-4 text-center text-[11.5px] text-[var(--dcc-muted)]">
              未匹配到相关设置项
            </div>
          )}
        </nav>

        {/* Permanent Settings Footer Anchor: Getting Started Checklist (survives sidebar dismissal) */}
        <div className="border-t border-[var(--dcc-divider)] p-2">
          <button
            type="button"
            data-testid="settings-tab-checklist"
            aria-current={activeTab === 'checklist' ? 'page' : undefined}
            onClick={() => setActiveTab('checklist')}
            className={`flex w-full items-center gap-2.5 whitespace-nowrap rounded-[8px] px-2.5 py-[7px] text-left text-[12.5px] transition-colors ${
              activeTab === 'checklist'
                ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                : 'text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
            }`}
          >
            <ChecklistProgressRing
              completed={checklist.completedCount}
              total={checklist.totalCount}
              size={15}
            />
            <span className="min-w-0 flex-1 truncate">{t('guidance.checklist.title')}</span>
            <span className="shrink-0 font-mono-tabular text-[11px] text-[var(--dcc-muted)]">
              {checklist.completedCount}/{checklist.totalCount}
            </span>
          </button>
        </div>
      </aside>

      {/* Right Clean Detail Canvas */}
      {(activeTab === 'memory' || memoryVisited) && (
        <div hidden={activeTab !== 'memory'} className="min-h-0 min-w-0 flex-1 data-[active=true]:flex"
          data-active={activeTab === 'memory'}>
          <Suspense fallback={<span role="status" className="p-4">{t('memoryPage.loading')}</span>}>
            <MemorySettings onBack={() => {
              setSearchQuery('');
              setActiveTab(lastSettingsTab.current);
              requestAnimationFrame(() => document.querySelector<HTMLButtonElement>('[data-testid="settings-tab-memory"]')?.focus());
            }} />
          </Suspense>
        </div>
      )}
      {activeTab === 'memory' ? null : activeTab === 'external-sessions' ? (
        <main className="flex min-h-0 min-w-0 flex-1 overflow-hidden bg-[var(--dcc-canvas)]">
          <Suspense
            fallback={
              <div className="flex flex-1 items-center justify-center text-[13px] text-[var(--dcc-muted)]">
                加载跨端会话…
              </div>
            }
          >
            <ExternalSessionsSettingsPage />
          </Suspense>
        </main>
      ) : (
      <main className="min-w-0 flex-1 overflow-y-auto overflow-x-hidden bg-[var(--dcc-canvas)] px-5 py-6 sm:px-9 sm:py-8">
        <div
          className={`mx-auto space-y-5 pb-12 ${
            activeTab === 'usage'
              ? 'max-w-[980px]'
              : 'max-w-[740px]'
          }`}
        >
          <header className="border-b border-[var(--dcc-divider)] pb-4">
            <h1 className="text-[20px] font-semibold tracking-[-0.02em] text-[var(--dcc-text)]">
              {currentTabMeta.label}
            </h1>
            <p className="mt-1 text-[12.5px] text-[var(--dcc-muted)]">
              {currentTabMeta.desc}
            </p>
          </header>

          {activeTab === 'general' && (
            <div className="space-y-5">
              <WorkspaceModeSettingsCard />
              <PersonalAgentStorageCard />
              <HeadlessServiceHubCard />
              <ConversationDisplayCard
                mode={reasoningDisplayMode}
                onChange={setReasoningDisplayMode}
              />
            </div>
          )}

          {activeTab === 'appearance' && (
            <div className="space-y-5">
              {/* Theme & Brightness */}
              <section className="space-y-4 rounded-[15px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-4">
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <div className="text-[12.5px] font-medium text-[var(--dcc-text)]">
                      {t('views.appearanceTheme')}
                    </div>
                    <div className="grid grid-cols-3 gap-2">
                      {(['system', 'dark', 'light'] as const).map((th) => (
                        <button
                          key={th}
                          type="button"
                          data-testid={`settings-theme-${th}`}
                          onClick={() => setThemePreference(th)}
                          className={`h-[34px] rounded-[9px] border text-[12px] whitespace-nowrap shrink-0 transition-colors ${
                            themePreference === th
                              ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                              : 'border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]'
                          }`}
                        >
                          {th === 'system'
                            ? t('guidance.wizard.themeSystem')
                            : th === 'dark'
                              ? t('views.darkTheme')
                              : t('views.lightTheme')}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <div className="text-[12.5px] font-medium text-[var(--dcc-text)]">
                      {t('views.canvasBrightness', { pct: Math.round(brightness * 100) })}
                    </div>
                    <input
                      type="range"
                      min={0.85}
                      max={1.15}
                      step={0.02}
                      value={brightness}
                      onInput={(e) => {
                        const parsed = Number.parseFloat((e.target as HTMLInputElement).value);
                        if (!Number.isNaN(parsed)) setBrightness(parsed);
                      }}
                      onChange={(e) => {
                        const parsed = Number.parseFloat(e.target.value);
                        if (!Number.isNaN(parsed)) setBrightness(parsed);
                      }}
                      onPointerDown={(e) => {
                        const rect = e.currentTarget.getBoundingClientRect();
                        if (rect.width <= 0) return;
                        const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
                        const stepped = Math.round((0.85 + ratio * 0.3) / 0.02) * 0.02;
                        setBrightness(Number(stepped.toFixed(2)));
                      }}
                      onPointerMove={(e) => {
                        if ((e.buttons & 1) === 0) return;
                        const rect = e.currentTarget.getBoundingClientRect();
                        if (rect.width <= 0) return;
                        const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
                        const stepped = Math.round((0.85 + ratio * 0.3) / 0.02) * 0.02;
                        setBrightness(Number(stepped.toFixed(2)));
                      }}
                      className="mt-2 w-full accent-[var(--dcc-text)]"
                    />
                  </div>
                </div>
              </section>

              {/* Chat Skins & Typography */}
              <section className="space-y-4 rounded-[15px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-4">
                <div>
                  <h2 className="text-[13.5px] font-semibold text-[var(--dcc-text)]">
                    对话框自定义皮肤与排版字体
                  </h2>
                  <p className="mt-0.5 text-[11.5px] text-[var(--dcc-muted)]">
                    融合 Antigravity 工坊卡片、简洁的对话布局与 DCC 视口质感；也可在对话框左下角调色板一键切换。
                  </p>
                </div>

                <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                  {CHAT_SKIN_PRESETS.map((preset) => {
                    const active = chatSkin === preset.id;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => setChatSkin(preset.id)}
                        className={`flex flex-col justify-between gap-2 rounded-[12px] border p-3 text-left transition-colors ${
                          active
                            ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)]'
                            : 'border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] hover:bg-[var(--dcc-hover)]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[12.5px] font-semibold text-[var(--dcc-text)]">
                            {skinLabel(t, preset)}
                          </span>
                          <span
                            className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full border border-[var(--dcc-border-strong)]"
                            style={{ backgroundColor: preset.swatchBg }}
                          >
                            <span
                              className="h-1.5 w-1.5 rounded-full"
                              style={{ backgroundColor: preset.swatchAccent }}
                            />
                          </span>
                        </div>
                        <p className="text-[11px] leading-[1.5] text-[var(--dcc-muted)]">
                          {skinDesc(t, preset)}
                        </p>
                      </button>
                    );
                  })}
                </div>

                <div className="space-y-2 border-t border-[var(--dcc-divider)] pt-3">
                  <div className="text-[12.5px] font-medium text-[var(--dcc-text)]">
                    对话与正文统一字体字重 (Chat Typography)
                  </div>
                  <div className="grid gap-2 sm:grid-cols-3">
                    {CHAT_FONT_PRESETS.map((fp) => {
                      const active = chatFont === fp.id;
                      return (
                        <button
                          key={fp.id}
                          type="button"
                          onClick={() => setChatFont(fp.id)}
                          className={`rounded-[10px] border p-2.5 text-left transition-colors ${
                            active
                              ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)]'
                              : 'border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] hover:bg-[var(--dcc-hover)]'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[12px] font-semibold text-[var(--dcc-text)]">
                              {fontLabel(t, fp)}
                            </span>
                            <span className="rounded bg-[var(--dcc-hover)] px-1.5 py-0.5 font-mono-tabular text-[10px] text-[var(--dcc-secondary)]">
                              W{fp.weightTag}
                            </span>
                          </div>
                          <div className="mt-1 text-[11px] leading-[1.45] text-[var(--dcc-muted)]">
                            {fontDesc(t, fp)}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
                <div className="space-y-2 border-t border-[var(--dcc-divider)] pt-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h3 id="chat-text-size-heading" className="text-[12.5px] font-medium text-[var(--dcc-text)]">
                        {t('chatTextSize.title')}
                      </h3>
                      <p className="mt-0.5 text-[11px] leading-relaxed text-[var(--dcc-muted)]">
                        {t('chatTextSize.description')}
                      </p>
                    </div>
                    <button
                      type="button"
                      data-testid="chat-text-size-reset"
                      onClick={() => setChatTextSize('standard')}
                      disabled={chatTextSize === 'standard'}
                      aria-label={t('chatTextSize.reset')}
                      title={t('chatTextSize.reset')}
                      className="grid h-8 w-8 shrink-0 place-items-center rounded-[8px] text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] disabled:opacity-40"
                    >
                      <RotateCcw size={14} aria-hidden="true" />
                    </button>
                  </div>
                  <div role="group" aria-labelledby="chat-text-size-heading" className="grid grid-cols-3 gap-2">
                    {(['compact', 'standard', 'comfortable'] as const).map((size) => (
                      <button
                        key={size}
                        type="button"
                        data-testid={`chat-text-size-${size}`}
                        aria-pressed={chatTextSize === size}
                        onClick={() => setChatTextSize(size)}
                        className={`flex min-h-[44px] min-w-0 flex-col items-center justify-center gap-0.5 rounded-[10px] border px-1 py-1.5 text-center transition-colors ${
                          chatTextSize === size
                            ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)]'
                            : 'border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] hover:bg-[var(--dcc-hover)]'
                        }`}
                      >
                        <span className="max-w-full truncate text-[12px] font-medium text-[var(--dcc-text)]">
                          {t(`chatTextSize.${size}`)}
                        </span>
                        <span className="font-mono-tabular text-[11px] text-[var(--dcc-muted)]">
                          {size === 'compact' ? 12 : size === 'comfortable' ? 16 : 14}px
                        </span>
                      </button>
                    ))}
                  </div>
                  <div data-testid="chat-text-size-preview" data-chat-text-size={chatTextSize} className="rounded-[11px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] p-3">
                    <div className="mb-1.5 text-[11px] text-[var(--dcc-muted)]">{t('chatTextSize.preview')}</div>
                    <div className="dcc-prose dc-prose">
                      <h3>{t('chatTextSize.previewHeading')}</h3>
                      <p>{t('chatTextSize.previewBody')}</p>
                    </div>
                  </div>
                </div>
              </section>

              {/* Official Companion Personas */}
              <section className="space-y-3 rounded-[15px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-4">
                <div className="flex flex-col items-start justify-between gap-3 sm:flex-row sm:items-center">
                  <h2 className="min-w-0 truncate text-[14px] font-semibold text-[var(--dcc-text)]">
                    {t('views.officialPersonasHeader')}
                  </h2>
                  {detectPlatformCapabilities().canManageNativeTrayAndPet && (
                    <button
                      type="button"
                      onClick={() => void openStandalonePet()}
                      className="inline-flex h-[30px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-[var(--dcc-ink-btn)] px-3.5 text-[12px] font-medium text-[var(--dcc-ink-btn-fg)] hover:opacity-90"
                    >
                      <Sparkles size={13} />
                      <span>{t('views.togglePetBtn')}</span>
                    </button>
                  )}
                </div>

                <PortraitMotionControl />
                <p className="text-[12px] text-[var(--dcc-secondary)]">{t('views.settingsDesc')}</p>
                <div className="grid gap-3 sm:grid-cols-2">
                  {VOXY_SKINS.map((sk) => (
                    <button
                      key={sk}
                      aria-pressed={skin === sk}
                      type="button"
                      onClick={() => setSkin(sk)}
                      className={`flex min-h-[44px] min-w-0 items-center gap-3 rounded-[12px] border p-3 text-left transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--dcc-link)] ${
                        skin === sk
                          ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)]'
                          : 'border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] hover:bg-[var(--dcc-hover)]'
                      }`}
                    >
                      <AssistantAvatar skin={sk} size={40} animate={skin === sk} />
                      <div className="min-w-0">
                        <div className="truncate text-[13px] font-semibold text-[var(--dcc-text)]">
                          {t(`personas.${sk}`)}
                        </div>
                        <div className="text-[11.5px] text-[var(--dcc-muted)]">
                          {t(`personas.${sk}Desc`)}
                        </div>
                      </div>
                    </button>
                  ))}
                </div>
              </section>
            </div>
          )}

          {activeTab === 'language' && (
            <section className="space-y-4 rounded-[15px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-4">
              <div className="space-y-1.5">
                <div className="text-[12.5px] font-medium text-[var(--dcc-text)]">
                  {t('views.uiLanguage')}
                </div>
                <p className="text-[11.5px] text-[var(--dcc-muted)]">
                  {t('views.uiLanguageHint')}
                </p>
                <div className="flex flex-wrap gap-2 pt-1">
                  {getAvailableLocales().map((loc) => (
                    <button
                      key={loc.code}
                      type="button"
                      onClick={() => setLocale(loc.code)}
                      className={`whitespace-nowrap rounded-[9px] border px-3 py-1.5 text-[12px] transition-colors ${
                        locale === loc.code
                          ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                          : 'border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]'
                      }`}
                    >
                      {loc.nativeName} ({loc.code})
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5 border-t border-[var(--dcc-divider)] pt-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="text-[12.5px] font-medium text-[var(--dcc-text)]">
                    全局智能体回复语言 (Agent Reply Language)
                  </div>
                  <span className="font-mono-tabular text-[11px] text-[var(--dcc-muted)]">
                    与 Agent 及 MCP 工具实时同步
                  </span>
                </div>
                <p className="text-[11.5px] text-[var(--dcc-muted)]">
                  统一约束 {runtimeConfig?.agentName || BUDDY_NAME} 在思考推理回执与正式回复中的输出语言。
                </p>
                <div className="flex flex-wrap gap-2 pt-1">
                  {(
                    [
                      { code: 'zh-CN' as const, label: '简体中文 (zh-CN)' },
                      { code: 'en-US' as const, label: 'English (en-US)' },
                      { code: 'ja-JP' as const, label: '日本語 (ja-JP)' },
                      { code: 'auto' as const, label: '跟随提问语言 (Auto)' },
                    ] as const
                  ).map((item) => {
                    const activeLang = runtimeConfig?.replyLanguage || 'zh-CN';
                    const isSelected = activeLang === item.code;
                    return (
                      <button
                        key={item.code}
                        type="button"
                        onClick={() => void setReplyLanguage(item.code)}
                        className={`whitespace-nowrap rounded-[9px] border px-3 py-1.5 text-[12px] transition-colors ${
                          isSelected
                            ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                            : 'border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]'
                        }`}
                      >
                        {item.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </section>
          )}

          {activeTab === 'voice' && (
            <div className="space-y-5">
              <section className="space-y-3 rounded-[15px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-4">
                <h2 className="text-[13.5px] font-semibold text-[var(--dcc-text)]">
                  {t('views.voiceSectionHeader')}
                </h2>
                <div className="grid gap-2 sm:grid-cols-2">
                  {(
                    [
                      ['codex-openai', t('views.voiceCodexOption')],
                      ['webspeech', t('views.voiceWebSpeechOption')],
                    ] as const
                  ).map(([eng, label]) => (
                    <button
                      key={eng}
                      type="button"
                      onClick={() => setVoiceEngine(eng)}
                      className={`h-[36px] rounded-[9px] border px-3 text-left text-[12px] transition-colors ${
                        voiceEngine === eng
                          ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                          : 'border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <label className="block space-y-1 text-[11.5px]">
                  <span className="text-[var(--dcc-muted)]">{t('views.apiKeyLabel')}</span>
                  <input
                    type="password"
                    value={openAiApiKey}
                    onChange={(e) => setOpenAiApiKey(e.target.value)}
                    placeholder="sk-..."
                    className="h-[34px] w-full rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 font-mono-tabular text-[12px] text-[var(--dcc-text)]"
                  />
                </label>
              </section>

              <VoiceModelsConfigCard />

              <LocalVoiceSetupCard />

              <RingtoneCard />
            </div>
          )}

          {activeTab === 'mobile' && <MobileHttpAccessCard />}

          {activeTab === 'channels' && (
            <div className="space-y-5">
              <section className="flex flex-wrap items-center justify-between gap-3 rounded-[15px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-4">
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="text-[13.5px] font-semibold text-[var(--dcc-text)]">
                    企业微信 / 微信 / 飞书 / 钉钉机器人通道
                  </div>
                  <p className="text-[11.5px] text-[var(--dcc-muted)]">
                    为主智能体绑定企业微信智能机器人（长连接免公网 IP）、飞书、钉钉或 Webhook 通道。
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setBotDrawerAgentId(useWorkbenchStore.getState().leadAgentId)}
                  className="inline-flex h-[32px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-[var(--dcc-ink-btn)] px-3.5 text-[12px] font-medium text-[var(--dcc-ink-btn-fg)] hover:opacity-90"
                >
                  <span>配置 IM 机器人通道 →</span>
                </button>
              </section>

              <FeedSubscriptionSettingsCard />
            </div>
          )}

          {activeTab === 'mcp' && (
            <div className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-[15px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-4">
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="text-[13px] font-semibold text-[var(--dcc-text)]">
                    独立 MCP 与插件市场
                  </div>
                  <p className="text-[11.5px] text-[var(--dcc-muted)]">
                    管理已安装的 Skills、外部 MCP 服务与 DCC 适配器。
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setCustomizeSection('mcp');
                    setRailView('plugins');
                  }}
                  className="inline-flex h-[30px] shrink-0 items-center whitespace-nowrap rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 text-[12px] font-medium text-[var(--dcc-text)] hover:border-[var(--dcc-border-strong)]"
                >
                  打开 MCP 与插件市场 →
                </button>
              </div>
              <DccMcpBindingCard />
              <StudioDiscoveryAndDeployCard />
              <MagpieMcpCard
                onOpenMagpie={openMagpieTab}
                onBindLeadAgent={async () => {
                  const store = useWorkbenchStore.getState();
                  const saved = await store.savePluginConfiguration('cuemesh-magpie-artifacts', {
                    endpoint: resolveCueMeshOrigin().replace(/\/$/, '') + '/mcp',
                    boundAgentIds: [store.leadAgentId],
                  });
                  if (saved) {
                    store.showToast('已保存当前主 Agent 的 Magpie 绑定配置');
                  }
                }}
              />
            </div>
          )}

          {activeTab === 'orchestration' && (
            <Suspense fallback={<div className="text-[12px] text-[var(--dcc-muted)]">加载中…</div>}>
              <OrchestrationSettingsPage />
            </Suspense>
          )}

          {activeTab === 'emulator' && (
            <Suspense fallback={<div className="text-[12px] text-[var(--dcc-muted)]">加载中…</div>}>
              <MobileEmulatorSettingsPage />
            </Suspense>
          )}

          {activeTab === 'checklist' && <SettingsChecklistPage />}

          {activeTab === 'updates' && (
            <div className="space-y-5">
              <section className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-4">
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="text-[13.5px] font-semibold text-[var(--dcc-text)]">
                    {t('guidance.updates.quickShowcaseTitle')}
                  </div>
                  <p className="text-[12px] text-[var(--dcc-muted)]">
                    {t('guidance.updates.quickShowcaseDesc')}
                  </p>
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  <button
                    type="button"
                    data-testid="settings-open-whats-new-btn"
                    onClick={() => openWhatsNew()}
                    className="inline-flex h-[32px] items-center gap-1.5 whitespace-nowrap rounded-[8px] bg-[var(--dcc-ink-btn)] px-3 text-[12px] font-semibold text-[var(--dcc-ink-btn-fg)] transition-opacity hover:opacity-90"
                  >
                    <Sparkles size={12.5} />
                    <span>{t('guidance.checklist.openWhatsNew')}</span>
                  </button>
                  <button
                    type="button"
                    data-testid="settings-replay-wizard-btn"
                    onClick={() => openWizard(1)}
                    className="inline-flex h-[32px] items-center gap-1.5 whitespace-nowrap rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 text-[12px] font-medium text-[var(--dcc-secondary)] hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
                  >
                    <RotateCcw size={12} />
                    <span>{t('guidance.checklist.replayWizard')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void openExternalUrl(DESKTOP_OFFICIAL_DOWNLOAD_URL)}
                    className="inline-flex h-[32px] items-center gap-1.5 whitespace-nowrap rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 text-[12px] font-medium text-[var(--dcc-secondary)] hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
                  >
                    <span>{t('guidance.common.officialDownload')}</span>
                    <ExternalLink size={11.5} />
                  </button>
                </div>
              </section>
              <ProactiveAgentSettingsCard />
              <DesktopUpdateCard />
              <EcosystemVersionsCard />
            </div>
          )}

          {activeTab === 'window' && <DesktopCloseBehaviorCard />}

          {activeTab === 'computer' && (
            <Suspense fallback={<div className="text-[12px] text-[var(--dcc-muted)]">加载中…</div>}>
              <ComputerControlPage />
              <CuaContentReady page="computer" />
            </Suspense>
          )}

          {activeTab === 'browser' && (
            <Suspense fallback={<div className="text-[12px] text-[var(--dcc-muted)]">加载中…</div>}>
              <BrowserSettingsPage />
            </Suspense>
          )}

          {activeTab === 'automations' && (
            <Suspense fallback={<div className="text-[12px] text-[var(--dcc-muted)]">加载中…</div>}>
              <ScriptAutomationSettingsPage />
              <CuaContentReady page="automations" />
            </Suspense>
          )}

          {activeTab === 'usage' && (
            <Suspense fallback={<div className="text-[12px] text-[var(--dcc-muted)]">加载中…</div>}>
              <AssayUsageSettingsPage />
            </Suspense>
          )}

          {activeTab === 'debug' && <DevBridgeCard />}
        </div>
      </main>
      )}
    </div>
  );
}

function PersonalAgentStorageCard() {
  const { runtimeConfig, saveRuntimeConfig, showToast } = useWorkbenchStore();
  const [homeDraft, setHomeDraft] = useState(
    () => runtimeConfig?.personalAgentHomeDir || '~/.dcc-buddy',
  );
  const [saving, setSaving] = useState(false);

  const summary = getTelemetrySummary();
  const perf = getTelemetryPerfSnapshot();

  const handleSave = async (nextDir: string) => {
    const clean = nextDir.trim() || '~/.dcc-buddy';
    setHomeDraft(clean);
    setSaving(true);
    try {
      await saveRuntimeConfig({ personalAgentHomeDir: clean });
      showToast(`已更新 Personal Agent 数据主目录 (DCC_BUDDY_HOME): ${clean}`);
    } finally {
      setSaving(false);
    }
  };

  const handleBrowse = async () => {
    const picked = await pickProjectFolderNative();
    if (picked) {
      await handleSave(picked);
    }
  };

  const handleCopyTraceBundle = async () => {
    const json = exportTelemetryJson();
    await navigator.clipboard.writeText(json).catch(() => undefined);
    showToast(`已复制客户端链路追踪包 (${summary.buffered} 条日志 · P95 ${perf.p95SpanMs}ms)`);
  };

  return (
    <section
      data-testid="personal-agent-storage-card"
      className="space-y-4 rounded-[15px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 text-[13.5px] font-semibold text-[var(--dcc-text)]">
            <HardDrive size={15} className="shrink-0 text-[var(--dcc-link)]" />
            <span>Personal Agent 数据主目录 (DCC_BUDDY_HOME)</span>
          </div>
          <p className="mt-1 text-[12px] leading-[1.55] text-[var(--dcc-muted)]">
            参照独立主目录规范，将数据按职责分层存储并支持自定义路径或环境变量 <code className="font-mono-tabular text-[var(--dcc-secondary)]">DCC_BUDDY_HOME</code> 覆盖。
          </p>
        </div>

        <button
          type="button"
          data-testid="copy-trace-bundle-btn"
          onClick={() => void handleCopyTraceBundle()}
          className="inline-flex h-[30px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 text-[11.5px] text-[var(--dcc-secondary)] transition-colors hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
        >
          <Copy size={12} className="shrink-0" />
          <span>复制 Trace 诊断包</span>
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <input
          value={homeDraft}
          onChange={(e) => setHomeDraft(e.target.value)}
          placeholder="~/.dcc-buddy 或自定义磁盘目录"
          className="h-[34px] min-w-[220px] flex-1 rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 font-mono-tabular text-[12px] text-[var(--dcc-text)]"
        />
        <button
          type="button"
          onClick={() => void handleBrowse()}
          className="inline-flex h-[34px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 text-[12px] text-[var(--dcc-secondary)] hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
        >
          <FolderOpen size={13} className="shrink-0" />
          <span>选择目录</span>
        </button>
        <button
          type="button"
          disabled={saving}
          onClick={() => void handleSave(homeDraft)}
          className="inline-flex h-[34px] shrink-0 items-center whitespace-nowrap rounded-[9px] bg-[var(--dcc-ink-btn)] px-3.5 text-[12px] font-medium text-[var(--dcc-ink-btn-fg)] hover:opacity-90 disabled:opacity-45"
        >
          保存路径
        </button>
        <button
          type="button"
          onClick={() => void handleSave('~/.dcc-buddy')}
          title="恢复默认路径 ~/.dcc-buddy"
          aria-label="恢复默认路径"
          className="grid h-[34px] w-[34px] shrink-0 place-items-center rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]"
        >
          <RotateCcw size={13} />
        </button>
      </div>

      <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
        {[
          { dir: 'cuemesh/', role: '会话、记忆与目标' },
          { dir: 'feed/', role: '动态热点与标签缓存' },
          { dir: 'profiles/', role: '内置浏览器隔离配置' },
          { dir: 'logs/', role: '脱敏接口与 Trace 日志' },
          { dir: 'artifacts/', role: '工作台生成产物与渲染' },
          {
            dir: `Trace · ${summary.buffered}`,
            role: `DOM ${perf.domNodes} · P95 ${perf.p95SpanMs}ms`,
          },
        ].map((slot) => (
          <div
            key={slot.dir}
            className="rounded-[9px] border border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] px-2.5 py-2"
          >
            <div className="truncate font-mono-tabular text-[11px] font-medium text-[var(--dcc-text)]">
              {slot.dir}
            </div>
            <div className="truncate text-[10.5px] text-[var(--dcc-muted)]">{slot.role}</div>
          </div>
        ))}
      </div>
    </section>
  );
}
