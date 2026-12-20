import { BUDDY_NAME } from '../../lib/buddyIdentity';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useVirtualWindow } from '../../hooks/useVirtualWindow';
import {
  AlertCircle,
  AudioLines,
  Bell,
  BookOpen,
  CalendarClock,
  Check,
  ChevronDown,
  ChevronRight,
  CircleDot,
  Compass,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileDiff,
  Folder,
  FolderKanban,
  FolderPlus,
  GitBranch,
  GitPullRequest,
  HelpCircle,
  History,
  Layers,
  LayoutGrid,
  Link2,
  Loader2,
  MessageCircle,
  MonitorPlay,
  Moon,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Search,
  Server,
  Settings,
  SlidersHorizontal,
  Sparkles,
  SquarePen,
  Sun,
  Trash2,
  X,
} from 'lucide-react';
import { BotActivityDots, BotGeometricAvatar } from '../../components/BotGeometricAvatar';
import { DccBrandLogo } from '../../components/DccBrandLogo';
import { QuietUpdateCorner } from '../../components/updater/QuietUpdateCorner';
import {
  ThreadContextMenu,
  type ThreadContextMenuTarget,
} from '../../components/ThreadContextMenu';
import { AssistantAvatar } from '../../components/AssistantAvatar';
import { resolveMuseMicroStatus } from '../../components/VoxyMascot';
import i18n from '../../i18n';
import { useShallow } from 'zustand/react/shallow';
import { isBusyActivity } from '../../lib/assistantExecution';
import { WorkbenchAvatar, selectPersonalAppearance, selectThreadActivity } from '../../components/WorkbenchAvatar';
import { cuemeshClient } from '../../api/cuemeshClient';
import { isLiveCallActive } from '@dcc-mcp/live-call/types';
import { useLiveCallStore } from '../../stores/useLiveCallStore';
import { useOverlayOcclusion } from '../../lib/useOverlayOcclusion';
import {
  bucketThreadsByRecency,
  resolveBotEmblemStyle,
  resolveEffectiveLayoutConfig,
  resolvePersonalSessionId,
  WORKSPACE_MODE_LIST,
  type WorkspaceModeId,
} from '../../config/workspaceModes';
import {
  resolveAgentDisplayName,
  useWorkbenchStore,
} from '../../stores/useWorkbenchStore';
import { isProactiveThread } from '../../lib/autonomy';
import { isOrphanEmptySideThread } from '../../lib/threadLifecycle';
import { resolveThreadStatusGlyph } from '../../lib/workbenchNavigation';
import { useTimelineSynchronizedAnimations } from '../../lib/animationTimelineSync';
import {
  groupSpacesDccEntries,
} from '../../lib/dccTopology';
import {
  resolveExternalRefDraftKey,
  useExternalSessionsStore,
} from '../../stores/useExternalSessionsStore';
import {
  ExternalSourceIcon,
  externalSourceLabel,
  normalizeExternalSourceId,
} from '../../components/ExternalSourceIcon';
import { SourceMiniBadge } from './ExternalSessionLiveView';
import type { LiveExternalSource } from '../../types/externalSessions';
import {
  AgentProjectSessionTree,
  type AgentProjectSessionItem,
} from '@auroraview/agent-ui/session-tree';
import { AnchoredPopover } from '../../components/ui/AnchoredPopover';
import { requestOpenSettingsTab } from './CodeReviewPrView';
import {
  loadProjectAliases,
  normalizeProjectKey,
  resolveProjectDisplayName,
  resolveThreadPlatformBadge,
  saveProjectAlias,
  type ProjectAliasMap,
} from '../../lib/projectAliases';
import { openExternalUrl } from '../../api/workbenchCommands';
import { DESKTOP_OFFICIAL_DOWNLOAD_URL } from '../../config/platformDownloads';
import { executeGuidanceAction } from '../../lib/guidanceActions';
import { getBundledAppVersion } from '../../services/showcaseRegistry';
import { useGuidanceStore } from '../../stores/useGuidanceStore';
import {
  ChecklistProgressRing,
  SidebarOnboardingChecklistCard,
  useDerivedChecklistMilestones,
} from '../../components/guidance/OnboardingChecklistCard';
import type { CueMeshAgentProfile } from '../../types/workbench';

function isUserBotRosterAgent(agent: { id: string; isLead?: boolean; profile?: string; type?: string; templateId?: string; tags?: string[] }, leadAgentId: string): boolean {
  return Boolean(
    agent.id === leadAgentId ||
      agent.isLead ||
      agent.profile === 'specialist' ||
      agent.type === 'specialist' ||
      agent.templateId ||
      agent.tags?.some((tag) => /user[-_ ]?created|specialist|custom/i.test(tag)),
  );
}

const ICON_FILTER_ORDER: LiveExternalSource[] = [
  'codex',
  'claude-code',
  'antigravity',
  'codebuddy',
  'workbuddy',
  'openmausbot',
  'grok-bot',
  'dsh',
];

/**
 * Codex-style inline Sidebar Customizer popover.
 * Lets the user show/hide Cross-App Conversations, Code Review, Spaces, Side Chats,
 * and Footer Status directly from the sidebar header (persisted via layoutOverrides).
 */
function SidebarCustomizeButton() {
  const { workspaceMode, layoutOverrides, updateLayoutOverride, setRailView } = useWorkbenchStore();
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const effective = resolveEffectiveLayoutConfig(workspaceMode, layoutOverrides);

  const items: Array<{
    key: 'showExternalSessions' | 'showCodeReview' | 'showSpacesShelf' | 'showSideChats' | 'showDccGatewayStrip';
    label: string;
    checked: boolean;
  }> = [
    { key: 'showExternalSessions', label: '跨端对话', checked: effective.showExternalSessions },
    { key: 'showCodeReview', label: '代码审查 (PR)', checked: effective.showCodeReview },
    { key: 'showSpacesShelf', label: 'Spaces 空间', checked: effective.showSpacesShelf },
    { key: 'showSideChats', label: '支线对话', checked: effective.showSideChats },
    { key: 'showDccGatewayStrip', label: '底部状态条', checked: effective.showDccGatewayStrip },
  ];

  return (
    <div className="relative shrink-0">
      <button
        ref={triggerRef}
        type="button"
        data-testid="sidebar-customize-trigger"
        onClick={() => setOpen((v) => !v)}
        title="自定义侧边栏显示项"
        aria-label="自定义侧边栏"
        aria-expanded={open}
        className={`grid h-7 w-7 place-items-center rounded-[8px] transition-colors ${
          open
            ? 'bg-[var(--dcc-active)] text-[var(--dcc-text)]'
            : 'text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
        }`}
      >
        <SlidersHorizontal size={13.5} />
      </button>

      <AnchoredPopover
        open={open}
        onClose={() => setOpen(false)}
        anchorRef={triggerRef}
        side="bottom"
        align="end"
        estimatedWidth={206}
        estimatedHeight={240}
        dataTestId="sidebar-customize-popover"
        className="w-[206px] overflow-y-auto rounded-[12px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-popover)] p-2 text-[12px]"
      >
        <div className="px-2 pb-1.5 pt-0.5 text-[10.5px] font-medium text-[var(--dcc-muted)]">
          自定义侧边栏
        </div>
        <div className="space-y-0.5">
          {items.map((item) => (
            <button
              key={item.key}
              type="button"
              data-testid={`sidebar-toggle-${item.key}`}
              onClick={() => updateLayoutOverride({ [item.key]: !item.checked })}
              className="flex w-full items-center justify-between gap-2 rounded-[7px] px-2 py-1.5 text-left text-[var(--dcc-secondary)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
            >
              <span className="truncate">{item.label}</span>
              <span
                className={`inline-flex h-4 w-7 shrink-0 items-center rounded-full p-0.5 transition-colors ${
                  item.checked ? 'bg-[var(--dcc-pr-ready)]' : 'bg-[var(--dcc-divider)]'
                }`}
              >
                <span
                  className={`h-3 w-3 rounded-full bg-[var(--dcc-canvas)] transition-transform ${
                    item.checked ? 'translate-x-3' : 'translate-x-0'
                  }`}
                />
              </span>
            </button>
          ))}
        </div>
        <div className="mt-1.5 space-y-1.5 border-t border-[var(--dcc-divider)] px-2 pt-1.5 text-[11px] leading-[1.45] text-[var(--dcc-muted)]">
          <div>
            跨端会话默认收纳在设置中，主对话打 <span className="font-mono-tabular text-[var(--dcc-secondary)]">@</span> 即可引用
          </div>
          <button
            type="button"
            data-testid="sidebar-open-ext-settings"
            onClick={() => {
              setOpen(false);
              requestOpenSettingsTab('external-sessions');
              setRailView('settings');
            }}
            className="text-[11px] font-medium text-[var(--dcc-link)] hover:underline"
          >
            打开「设置 → 跨端会话」→
          </button>
        </div>
      </AnchoredPopover>
    </div>
  );
}

/**
 * Orca-style quiet `?` Help & New Features popover anchored in the sidebar footer.
 * Gives persistent replay access to Onboarding, Micro-Tour, Checklist, What's New, and Official Downloads.
 */
function SidebarGuidanceHelpButton() {
  const [open, setOpen] = useState(false);
  const { lastSeenShowcaseVersion, openWizard, openWhatsNew } = useGuidanceStore();
  const checklist = useDerivedChecklistMilestones();
  const bundledVersion = getBundledAppVersion();
  const hasUnreadWhatsNew = lastSeenShowcaseVersion !== bundledVersion;

  useOverlayOcclusion(open);

  return (
    <div className="relative shrink-0">
      <button
        type="button"
        data-testid="sidebar-guidance-help-btn"
        aria-expanded={open}
        aria-label="帮助、入门引导与本版新功能"
        title={`帮助与 v${bundledVersion} 新功能`}
        onClick={() => setOpen((v) => !v)}
        className={`relative grid h-7 w-7 shrink-0 place-items-center rounded-[7px] transition-colors ${
          open
            ? 'bg-[var(--dcc-active)] text-[var(--dcc-text)]'
            : 'text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
        }`}
      >
        <HelpCircle size={13.5} />
        {hasUnreadWhatsNew && (
          <span
            aria-hidden="true"
            className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-[var(--dcc-link)]"
          />
        )}
      </button>

      {open && (
        <div
          data-testid="sidebar-guidance-menu"
          className="absolute bottom-[34px] right-0 z-50 w-[214px] rounded-[12px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-popover)] p-1.5 text-[12px] text-[var(--dcc-secondary)]"
          style={{ boxShadow: 'var(--dcc-shadow-pop)' }}
        >
          <button
            type="button"
            data-testid="guidance-menu-checklist"
            onClick={() => {
              setOpen(false);
              executeGuidanceAction({ type: 'open_settings', tab: 'checklist' });
            }}
            className="flex w-full items-center justify-between gap-2 rounded-[7px] px-2.5 py-1.5 text-left transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
          >
            <span className="flex min-w-0 items-center gap-2">
              <ChecklistProgressRing
                completed={checklist.completedCount}
                total={checklist.totalCount}
                size={13}
              />
              <span className="truncate">里程碑与入门清单</span>
            </span>
            <span className="shrink-0 rounded-full bg-[var(--dcc-card)] px-1.5 py-0.5 font-mono-tabular text-[10px] text-[var(--dcc-muted)]">
              {checklist.completedCount}/{checklist.totalCount}
            </span>
          </button>

          <button
            type="button"
            data-testid="guidance-menu-whats-new"
            onClick={() => {
              setOpen(false);
              openWhatsNew(bundledVersion);
            }}
            className="flex w-full items-center justify-between gap-2 rounded-[7px] px-2.5 py-1.5 text-left transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
          >
            <span className="flex min-w-0 items-center gap-2">
              <Sparkles size={13} className="shrink-0 text-[var(--dcc-link)]" />
              <span className="truncate">v{bundledVersion} 新功能亮点</span>
            </span>
            {hasUnreadWhatsNew && (
              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--dcc-link)]" />
            )}
          </button>

          <div className="my-1 border-t border-[var(--dcc-divider)]" />

          <button
            type="button"
            data-testid="guidance-menu-wizard"
            onClick={() => {
              setOpen(false);
              openWizard(1);
            }}
            className="flex w-full items-center gap-2 rounded-[7px] px-2.5 py-1.5 text-left transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
          >
            <Compass size={13} className="shrink-0 text-[var(--dcc-muted)]" />
            <span className="truncate">重新运行入门向导</span>
          </button>

          <button
            type="button"
            data-testid="guidance-menu-tour"
            onClick={() => {
              setOpen(false);
              executeGuidanceAction({ type: 'start_micro_tour' });
            }}
            className="flex w-full items-center gap-2 rounded-[7px] px-2.5 py-1.5 text-left transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
          >
            <CircleDot size={13} className="shrink-0 text-[var(--dcc-muted)]" />
            <span className="truncate">界面快速微导览 (3 步)</span>
          </button>

          <div className="my-1 border-t border-[var(--dcc-divider)]" />

          <button
            type="button"
            data-testid="guidance-menu-github-issue"
            onClick={() => {
              setOpen(false);
              const url = `https://github.com/dcc-mcp/dcc-mcp-desktop/issues/new?labels=feedback&title=${encodeURIComponent(`[v${bundledVersion}] `)}`;
              void openExternalUrl(url);
            }}
            className="flex w-full items-center justify-between gap-2 rounded-[7px] px-2.5 py-1.5 text-left text-[var(--dcc-muted)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
          >
            <span className="truncate">反馈问题 / 提 GitHub Issue</span>
            <ExternalLink size={11.5} className="shrink-0" />
          </button>

          <button
            type="button"
            onClick={() => {
              setOpen(false);
              void openExternalUrl(DESKTOP_OFFICIAL_DOWNLOAD_URL);
            }}
            className="flex w-full items-center justify-between gap-2 rounded-[7px] px-2.5 py-1.5 text-left text-[var(--dcc-muted)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
          >
            <span className="truncate">前往官网下载最新版</span>
            <ExternalLink size={11.5} className="shrink-0" />
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * Icon-first live federated cross-app conversation stream
 * (Codex / Claude Code / Antigravity / CodeBuddy / WorkBuddy / OpenMausBot).
 */
function UnifiedExternalTimeline({
  onOpened,
}: {
  onOpened: () => void;
}) {
  const {
    sessions,
    counts,
    loading,
    sourceFilter,
    activeSession,
    setSourceFilter,
    refreshSessions,
    openExternalSession,
    attachExternalRef,
  } = useExternalSessionsStore();
  const showToast = useWorkbenchStore((s) => s.showToast);
  const [collapsed, setCollapsed] = useState(false);
  const [showAll, setShowAll] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    void refreshSessions();
    const timer = window.setInterval(() => {
      void refreshSessions();
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [refreshSessions]);

  const activeProviderIds = useMemo(() => {
    const present = new Set(sessions.map((s) => normalizeExternalSourceId(s.source)));
    const ordered = ICON_FILTER_ORDER.filter((id) => present.has(id));
    if (ordered.length > 0) return ordered;
    return ['codex', 'claude-code', 'antigravity', 'codebuddy', 'workbuddy'] as LiveExternalSource[];
  }, [sessions]);

  const filtered = useMemo(() => {
    if (sourceFilter === 'all') return sessions;
    const normFilter = normalizeExternalSourceId(sourceFilter);
    return sessions.filter((s) => normalizeExternalSourceId(s.source) === normFilter);
  }, [sessions, sourceFilter]);

  const treeItems = useMemo<AgentProjectSessionItem[]>(() => {
    const capped = showAll ? filtered.slice(0, 64) : filtered.slice(0, 32);
    return capped.map((sess) => {
      const branch = sess.git_branch || undefined;
      return {
        id: sess.id,
        externalId: sess.external_id,
        title: sess.title,
        provider: normalizeExternalSourceId(sess.source),
        projectDir: sess.project_dir,
        projectName: sess.space_name,
        branch,
        parentId: sess.parent_session_id,
        agentNickname: sess.agent_nickname,
        agentRole: sess.agent_role,
        isSubagent: Boolean(sess.is_subagent),
        updatedAt: sess.updated_at,
        updatedEpoch: sess.updated_epoch,
        updatedLabel: formatShortThreadTime(sess.updated_at),
        messageCount: sess.message_count,
        isMainBranch: branch === 'main' || branch === 'master',
      };
    });
  }, [filtered, showAll]);

  const sessionById = useMemo(() => {
    const map = new Map<string, (typeof filtered)[number]>();
    for (const s of filtered) map.set(s.id, s);
    return map;
  }, [filtered]);

  return (
    <section data-testid="unified-external-timeline" className="space-y-1.5">
      <div className="flex items-center justify-between gap-1 px-2">
        <button
          type="button"
          onClick={() => setCollapsed((v) => !v)}
          className="flex min-w-0 items-center gap-1 text-[11px] font-medium tracking-[0.02em] text-[var(--dcc-muted)] hover:text-[var(--dcc-secondary)]"
        >
          {collapsed ? <ChevronRight size={11} /> : <ChevronDown size={11} />}
          <span className="truncate">跨端对话</span>
          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--dcc-pr-ready)]" />
          {sessions.length > 0 && (
            <span className="font-mono-tabular text-[10px] opacity-75">{filtered.length}</span>
          )}
        </button>
      </div>

      {!collapsed && (
        <>
          {/* Compact Icon-Only Brand Filter Bar */}
          <div
            data-testid="ext-icon-filter-bar"
            className="flex flex-wrap items-center gap-1 px-1.5"
          >
            <button
              type="button"
              data-testid="ext-filter-all"
              title={`全部来源 (${sessions.length})`}
              aria-label="全部跨端来源"
              onClick={() => setSourceFilter('all')}
              className={`grid h-[24px] w-[24px] place-items-center rounded-[7px] transition-colors ${
                sourceFilter === 'all'
                  ? 'bg-[var(--dcc-active)] text-[var(--dcc-text)] ring-1 ring-[var(--dcc-border-strong)]'
                  : 'text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
              }`}
            >
              <Layers size={12.5} />
            </button>

            {activeProviderIds.map((pid) => {
              const active = normalizeExternalSourceId(sourceFilter) === pid;
              const cnt = counts[pid] ?? sessions.filter((s) => normalizeExternalSourceId(s.source) === pid).length;
              return (
                <button
                  key={pid}
                  type="button"
                  data-testid={`ext-filter-${pid}`}
                  title={`${externalSourceLabel(pid)} (${cnt})`}
                  aria-label={`${externalSourceLabel(pid)} (${cnt})`}
                  onClick={() => setSourceFilter(active ? 'all' : pid)}
                  className={`grid h-[24px] w-[24px] place-items-center rounded-[7px] transition-all ${
                    active
                      ? 'bg-[var(--dcc-active)] ring-1 ring-[var(--dcc-border-strong)]'
                      : 'opacity-75 hover:bg-[var(--dcc-hover)] hover:opacity-100'
                  }`}
                >
                  <ExternalSourceIcon source={pid} size={14} />
                </button>
              );
            })}
          </div>

          {loading && sessions.length === 0 ? (
            <div className="flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] text-[var(--dcc-muted)]">
              <Loader2 size={11} className="animate-spin" />
              <span>正在同步本机对话…</span>
            </div>
          ) : treeItems.length === 0 ? (
            <div className="px-2.5 py-1.5 text-[11px] text-[var(--dcc-muted)]">
              暂未发现该来源的近期对话
            </div>
          ) : (
            <div className="space-y-1">
              <AgentProjectSessionTree
                items={treeItems}
                activeId={activeSession?.id ?? null}
                initialExpandedProjects={4}
                initialVisibleChildren={5}
                renderProviderIcon={(provider, sz) => (
                  <ExternalSourceIcon source={provider} size={sz ?? 13} />
                )}
                onSelectSession={(item) => {
                  const target = sessionById.get(item.id);
                  if (!target) return;
                  onOpened();
                  void openExternalSession(target);
                }}
                renderRowActions={(item) => {
                  const target = sessionById.get(item.id);
                  if (!target) return null;
                  return (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        const draftKey = resolveExternalRefDraftKey(
                          useWorkbenchStore.getState().activeThreadId,
                        );
                        void attachExternalRef(target, draftKey);
                        showToast(
                          `已引用 @${externalSourceLabel(target.source)}: ${target.title.slice(0, 22)}`,
                        );
                      }}
                      title="压缩为 @ 上下文引用到主对话"
                      aria-label="引用到主对话"
                      className="grid h-5 w-5 shrink-0 place-items-center rounded font-mono-tabular text-[10.5px] font-semibold text-[var(--dcc-muted)] hover:bg-[var(--dcc-card)] hover:text-[var(--dcc-text)]"
                    >
                      @
                    </button>
                  );
                }}
              />

              {filtered.length > 32 && (
                <button
                  type="button"
                  onClick={() => setShowAll((v) => !v)}
                  className="w-full rounded-[7px] px-2.5 py-1 text-left text-[11px] text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
                >
                  {showAll ? '收起' : `展开更多 (${filtered.length - 32})`}
                </button>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}

/**
 * Orca-style inline discovery card for empty Bots state ("Your AI Teammates [+ Create bot] Skip").
 */
function SidebarBotsPromoCard({ onCreate }: { onCreate: () => void }) {
  const { botPromoDismissed, dismissBotPromo } = useGuidanceStore();
  if (botPromoDismissed) {
    return (
      <button
        type="button"
        onClick={onCreate}
        className="mt-1.5 flex w-full items-center gap-2 rounded-[9px] border border-dashed border-[var(--dcc-divider)] px-2.5 py-2 text-left text-[11.5px] text-[var(--dcc-muted)] transition-colors hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
      >
        <Plus size={13} className="shrink-0" />
        <span>添加专项 Bot（绑定 / 灯光 / 审片）</span>
      </button>
    );
  }

  return (
    <div
      data-testid="sidebar-bots-promo-card"
      className="mt-1.5 space-y-2 rounded-[10px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-2.5"
    >
      <div className="flex items-center gap-2">
        <div className="flex -space-x-1.5">
          {(['fold', 'rig', 'param'] as const).map((sk) => (
            <span
              key={sk}
              className="grid h-5 w-5 place-items-center rounded-full border border-[var(--dcc-popover)] bg-[var(--dcc-canvas)]"
            >
              <AssistantAvatar skin={sk} size={15} animate={false} />
            </span>
          ))}
        </div>
        <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-[var(--dcc-text)]">
          你的 AI 队友
        </span>
      </div>
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={onCreate}
          className="inline-flex h-[26px] items-center gap-1 whitespace-nowrap rounded-[7px] bg-[var(--dcc-ink-btn)] px-2.5 text-[11.5px] font-semibold text-[var(--dcc-ink-btn-fg)] transition-opacity hover:opacity-90"
        >
          <Plus size={11.5} />
          <span>创建 bot</span>
        </button>
        <button
          type="button"
          onClick={dismissBotPromo}
          className="h-[26px] whitespace-nowrap rounded-[7px] px-2 text-[11.5px] text-[var(--dcc-muted)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
        >
          跳过
        </button>
      </div>
    </div>
  );
}

function useBusyThreads() {
  return useWorkbenchStore(useShallow(state => new Set(state.threads
    .filter(thread => thread.running && isBusyActivity(selectThreadActivity(state, thread)))
    .map(thread => thread.id))));
}

/** Synchronized running spinner so all active sidebar rows step in phase. */
function SyncedSpinner({ size, className }: { size: number; className: string }) {
  const ref = useRef<SVGSVGElement | null>(null);
  useTimelineSynchronizedAnimations(ref);
  return <Loader2 ref={ref} size={size} className={className} />;
}

function formatShortThreadTime(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) {
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

/**
 * Mode-Aware Primary Workspace Sidebar.
 * Renders the authentic sidebar architecture for the active workspace mode:
 * - `muse`: Meta Muse calm personal agent navigation + Spaces shelf + Side Chats
 * - `grok-bots`: xAI Grok Bot persistent multi-bot roster + geometric avatars + Pin/Sections/Hide + Connect Apps
 * - `studio`: Engineering workspace with a persistent personal conversation
 */
export function WorkspaceModeSidebar() {
  const {
    workspaceMode,
    layoutOverrides,
    railView,
    sidebarCollapsed,
    rightPaneCollapsed,
    dccSetupTargetId,
    setRailView,
    toggleSidebar,
    setWorkspaceMode,
  } = useWorkbenchStore();

  // Full-width workspaces (`work` Tasks/PRs & `files` Library), `settings`, `plugins`, and
  // explicit DCC-setup defer to their own full-canvas layouts without a 260px chat sidebar.
  if (
    railView === 'settings' ||
    railView === 'plugins' ||
    railView === 'work' ||
    railView === 'files' ||
    Boolean(dccSetupTargetId)
  ) {
    return null;
  }

  const effectiveLayout = resolveEffectiveLayoutConfig(workspaceMode, layoutOverrides);

  // When collapsed, shrink into a narrow 52-56px icon rail when the separate ActivityRail is not mounted
  // so users keep 1-click navigation while maximizing preview canvas area.
  if (sidebarCollapsed) {
    if (workspaceMode === 'grok-bots') {
      return <GrokBotsMiniRail onExpand={toggleSidebar} />;
    }
    if (workspaceMode === 'muse' && !effectiveLayout.showIconRail) {
      return <MuseCompactRail onExpand={toggleSidebar} />;
    }
    return null;
  }

  // Auto-slim the expanded sidebar gently while the right split preview pane is open to maximize preview room.
  const effectiveWidthPx = !rightPaneCollapsed
    ? Math.max(198, effectiveLayout.sidebarWidthPx - 28)
    : effectiveLayout.sidebarWidthPx;
  const widthStyle = { width: `min(${effectiveWidthPx}px, calc(100vw - 56px))` };

  if (workspaceMode === 'grok-bots') {
    return (
      <GrokBotsSidebar
        widthStyle={widthStyle}
        showGatewayStrip={effectiveLayout.showDccGatewayStrip}
        showGeometricAvatars={effectiveLayout.showBotGeometricAvatars}
        onCollapse={toggleSidebar}
      />
    );
  }

  if (workspaceMode === 'studio') {
    return (
      <EngineeringSidebar
        widthStyle={widthStyle}
        showGatewayStrip={effectiveLayout.showDccGatewayStrip}
        showExternalSessions={effectiveLayout.showExternalSessions}
        showCodeReview={effectiveLayout.showCodeReview}
        onCollapse={toggleSidebar}
        onSelectMode={(mode) => setWorkspaceMode(mode)}
        onOpenSettings={() => setRailView('settings')}
      />
    );
  }

  return (
    <MuseSidebar
      widthStyle={widthStyle}
      showSpacesShelf={effectiveLayout.showSpacesShelf}
      showSideChats={effectiveLayout.showSideChats}
      showExternalSessions={effectiveLayout.showExternalSessions}
      showCodeReview={effectiveLayout.showCodeReview}
      showGatewayStrip={effectiveLayout.showDccGatewayStrip}
      onCollapse={toggleSidebar}
    />
  );
}

/* ────────────────────────────────────────────────────────────────────────── */
/* 1. MUSE SIDEBAR (`muse.ai` calm personal agent + Spaces + Side Chats)      */
/* ────────────────────────────────────────────────────────────────────────── */

function MuseSidebar({
  widthStyle,
  showSpacesShelf,
  showSideChats,
  showExternalSessions,
  showCodeReview,
  showGatewayStrip,
  onCollapse,
}: {
  widthStyle: { width: string };
  showSpacesShelf: boolean;
  showSideChats: boolean;
  showExternalSessions: boolean;
  showCodeReview: boolean;
  showGatewayStrip: boolean;
  onCollapse: () => void;
}) {
  const {
    railView,
    theme,
    runtimeConfig,
    personalMemory,
    personalMemoryGauge,
    cuemeshAgents,
    leadAgentId,
    threads,
    activeThreadId,
    instances,
    runningDccWindows,
    spacesArtifacts,
    spacesLoading,
    feedItems,
    goalsPanelOpen,
    needsYouCount,
    setTheme,
    setRailView,
    selectThread,
    prefetchThread,
    cancelPrefetchThread,
    createNewThread,
    togglePinThread,
    renameThread,
    deleteThread,
    archiveThread,
    forkThread,
    startFreshSession,
    attachThreadRef,
    setGoalsPanelOpen,
    openArtifactTab,
    openDccLiveViewportTab,
    refreshSpacesArtifacts,
    setAgentProfileOpen,
  } = useWorkbenchStore();

  const [ctxMenu, setCtxMenu] = useState<ThreadContextMenuTarget | null>(null);
  const [museMoreOpen, setMuseMoreOpen] = useState(false);
  const activeExternalSession = useExternalSessionsStore((s) => s.activeSession);
  const closeExternalSession = useExternalSessionsStore((s) => s.closeExternalSession);
  const [expandedDccGroups, setExpandedDccGroups] = useState<Record<string, boolean>>({});
  const livePhase = useLiveCallStore((s) => s.phase);
  const liveSessionId = useLiveCallStore((s) => s.activeSessionId);

  const groupedSpacesDccs = useMemo(
    () => groupSpacesDccEntries(instances, runningDccWindows),
    [instances, runningDccWindows],
  );

  const toggleDccGroup = (dccApp: string) => {
    setExpandedDccGroups((prev) => ({ ...prev, [dccApp]: !(prev[dccApp] ?? true) }));
  };

  const agentName = resolveAgentDisplayName({
    runtimeConfig,
    personalMemory,
    cuemeshAgents,
    leadAgentId,
  });

  const personalSessionId = useMemo(
    () => resolvePersonalSessionId(threads, leadAgentId),
    [threads, leadAgentId],
  );
  const busyThreads = useBusyThreads();
  const isPersonalSelected =
    railView === 'home' &&
    !activeExternalSession &&
    (!activeThreadId || activeThreadId === personalSessionId);

  const sideChats = useMemo(
    () =>
      threads
        .filter(
          (t) =>
            t.id !== personalSessionId &&
            !t.isDraft &&
            !isOrphanEmptySideThread(t, activeThreadId),
        )
        .sort(
          (a, b) =>
            Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) ||
            new Date(b.updatedAt || 0).getTime() - new Date(a.updatedAt || 0).getTime(),
        ),
    [threads, personalSessionId, activeThreadId],
  );

  const activeGoalsCount = (personalMemory?.autonomy_tasks ?? []).filter(
    (t) => t.status !== 'completed',
  ).length;

  const navBtn = (active: boolean) =>
    `flex w-full items-center justify-between gap-2 rounded-[9px] px-2.5 py-[7px] text-left text-[13px] transition-colors ${
      active
        ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
        : 'text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
    }`;

  return (
    <aside
      style={widthStyle}
      aria-label="Muse Personal Agent Sidebar"
      className="flex h-full shrink-0 flex-col border-r border-[var(--dcc-divider)] bg-[var(--dcc-sidebar)] select-none"
    >
      {/* Calm Personal Brand Header */}
      <div className="flex h-[48px] shrink-0 items-center justify-between px-3">
        <button
          type="button"
          onClick={() => setAgentProfileOpen(true)}
          title={`打开 ${agentName} 个人档案与主动巡检配置`}
          className="flex min-w-0 items-center gap-2 rounded-[8px] px-1.5 py-1 transition-colors hover:bg-[var(--dcc-hover)]"
        >
          <span className="relative grid h-[26px] w-[26px] shrink-0 place-items-center rounded-full bg-[var(--dcc-card)]">
            <WorkbenchAvatar size={24} animate />
          </span>
          <span className="truncate text-[13px] font-medium tracking-[-0.01em] text-[var(--dcc-text)]">
            {agentName}
          </span>
        </button>

        <div className="flex items-center gap-0.5">
          <SidebarCustomizeButton />
          <button
            type="button"
            onClick={onCollapse}
            title="收起侧边栏 (Ctrl+B)"
            aria-label="收起侧边栏"
            className="grid h-7 w-7 shrink-0 place-items-center rounded-[8px] text-[var(--dcc-muted)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
          >
            <PanelLeftClose size={14.5} />
          </button>
        </div>
      </div>

      {/* Scrollable Navigation + Spaces + Side Chats */}
      <div className="dcc-scroll-thin flex-1 space-y-4 overflow-y-auto px-2.5 pb-3 pt-1">
        <SidebarOnboardingChecklistCard />

        {/* Streamlined Primary Destinations (Unified Calm Shell) */}
        <nav className="space-y-0.5">
          <button
            type="button"
            onClick={() => {
              closeExternalSession();
              setRailView('home');
              void selectThread(personalSessionId);
            }}
            className={navBtn(isPersonalSelected)}
          >
            <span className="flex items-center gap-2.5">
              <MessageCircle size={14.5} strokeWidth={1.7} />
              <span>主对话</span>
            </span>
            {busyThreads.has(personalSessionId) && (
              <span className="dcc-pulse h-1.5 w-1.5 rounded-full bg-[var(--dcc-running)]" />
            )}
          </button>

          {showCodeReview && (
            <button
              type="button"
              data-testid="sidebar-nav-assay"
              onClick={() => {
                closeExternalSession();
                setRailView('assay');
              }}
              className={navBtn(railView === 'assay')}
            >
              <span className="flex items-center gap-2.5">
                <GitPullRequest size={14.5} strokeWidth={1.7} />
                <span>代码审查</span>
              </span>
            </button>
          )}

          <button
            type="button"
            data-testid="sidebar-work-nav-btn"
            onClick={() => {
              closeExternalSession();
              setRailView('work');
            }}
            className={navBtn(railView === 'work')}
          >
            <span className="flex items-center gap-2.5">
              <FolderKanban size={14.5} strokeWidth={1.7} />
              <span>任务</span>
            </span>
            {needsYouCount > 0 && (
              <span className="rounded-full bg-[color-mix(in_srgb,var(--dcc-warning)_18%,transparent)] px-1.5 py-0.5 font-mono-tabular text-[11px] font-medium text-[var(--dcc-warning)]">
                {needsYouCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => {
              closeExternalSession();
              setRailView('files');
            }}
            className={navBtn(railView === 'files')}
          >
            <span className="flex items-center gap-2.5">
              <Layers size={14.5} strokeWidth={1.7} />
              <span>资源库</span>
            </span>
          </button>

          <button
            type="button"
            onClick={() => setMuseMoreOpen((v) => !v)}
            aria-expanded={museMoreOpen}
            className={navBtn(
              museMoreOpen ||
                goalsPanelOpen ||
                railView === 'feed' ||
                railView === 'memory' ||
                railView === 'automations' ||
                railView === 'plugins',
            )}
          >
            <span className="flex items-center gap-2.5">
              <MoreHorizontal size={15} strokeWidth={1.75} />
              <span>更多</span>
            </span>
            <ChevronRight
              size={11.5}
              className={`shrink-0 text-[var(--dcc-muted)] transition-transform ${
                museMoreOpen ? 'rotate-90' : ''
              }`}
            />
          </button>

          {museMoreOpen && (
            <div className="mt-0.5 space-y-0.5 rounded-[10px] border border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] p-1 text-[12px]">
              <button
                type="button"
                onClick={() => {
                  setMuseMoreOpen(false);
                  setGoalsPanelOpen(!goalsPanelOpen);
                }}
                className={navBtn(goalsPanelOpen)}
              >
                <span className="flex items-center gap-2">
                  <CircleDot size={13.5} strokeWidth={1.75} />
                  <span>目标</span>
                </span>
                {activeGoalsCount > 0 && (
                  <span className="rounded-full bg-[var(--dcc-card)] px-1.5 py-0.5 font-mono-tabular text-[10px] text-[var(--dcc-secondary)]">
                    {activeGoalsCount}
                  </span>
                )}
              </button>

              <button
                type="button"
                onClick={() => {
                  setMuseMoreOpen(false);
                  closeExternalSession();
                  setRailView('feed');
                }}
                className={navBtn(railView === 'feed')}
              >
                <span className="flex items-center gap-2">
                  <Compass size={13.5} strokeWidth={1.75} />
                  <span>灵感动态</span>
                </span>
                {feedItems.length > 0 && (
                  <span className="font-mono-tabular text-[10px] text-[var(--dcc-muted)]">
                    {feedItems.length}
                  </span>
                )}
              </button>

              <button
                type="button"
                onClick={() => {
                  setMuseMoreOpen(false);
                  closeExternalSession();
                  setRailView('memory');
                }}
                className={navBtn(railView === 'memory')}
              >
                <span className="flex items-center gap-2">
                  <BookOpen size={13.5} strokeWidth={1.75} />
                  <span>互通记忆</span>
                </span>
                {personalMemoryGauge && (
                  <span className="font-mono-tabular text-[10px] text-[var(--dcc-muted)]">
                    {personalMemoryGauge.lines}/200
                  </span>
                )}
              </button>

              <button
                type="button"
                onClick={() => {
                  setMuseMoreOpen(false);
                  closeExternalSession();
                  setRailView('automations');
                }}
                className={navBtn(railView === 'automations')}
              >
                <span className="flex items-center gap-2">
                  <CalendarClock size={13.5} strokeWidth={1.75} />
                  <span>日程与触发</span>
                </span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setMuseMoreOpen(false);
                  closeExternalSession();
                  setRailView('plugins');
                }}
                className={navBtn(railView === 'plugins')}
              >
                <span className="flex items-center gap-2">
                  <LayoutGrid size={13.5} strokeWidth={1.75} />
                  <span>工具与插件</span>
                </span>
              </button>
            </div>
          )}
        </nav>

        {/* Live Unified External Conversation Stream (customizable via sidebar settings) */}
        {showExternalSessions && (
          <UnifiedExternalTimeline onOpened={() => setRailView('home')} />
        )}

        {/* Muse Spaces Shelf (CueMesh Magpie Artifacts + Live DCC Workspaces) */}
        {showSpacesShelf && (
          <section className="space-y-1.5">
            <div className="flex items-center justify-between px-2">
              <span className="text-[11px] font-medium tracking-[0.02em] text-[var(--dcc-muted)]">
                Spaces 空间
              </span>
              <div className="flex items-center gap-0.5">
                <button
                  type="button"
                  onClick={() => {
                    void refreshSpacesArtifacts();
                    openArtifactTab();
                    setRailView('home');
                  }}
                  title="打开或新建交互 Space 空间"
                  className="grid h-5 w-5 place-items-center rounded text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
                >
                  <Plus size={12.5} />
                </button>
              </div>
            </div>

            <div className="space-y-0.5">
              {groupedSpacesDccs.slice(0, 10).map((group) => {
                if (group.items.length === 1) {
                  const item = group.items[0]!;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      data-testid={`spaces-dcc-group-${group.dccApp}`}
                      onClick={() => {
                        setRailView('home');
                        openDccLiveViewportTab(item.dccApp, item.rawName, item.pid);
                      }}
                      title={`${group.displayName} · ${item.label}${item.subtitle ? ` (${item.subtitle})` : ''}`}
                      className={`flex w-full items-center justify-between gap-2 rounded-[8px] px-2.5 py-1.5 text-left text-[12.5px] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)] ${
                        item.connected ? 'text-[var(--dcc-secondary)]' : 'text-[var(--dcc-muted)]'
                      }`}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <DccBrandLogo dccApp={group.dccApp} size={13.5} />
                        <span className="truncate">{group.displayName}</span>
                        {item.badge && (
                          <span className="shrink-0 rounded border border-[var(--dcc-divider)] px-1 font-mono-tabular text-[9px] text-[var(--dcc-muted)]">
                            {item.badge}
                          </span>
                        )}
                      </span>
                      <span
                        title={item.connected ? '已接入网关' : '本地运行中（未接入当前网关）'}
                        className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                          item.connected ? 'bg-[var(--dcc-connected)]' : 'bg-[var(--dcc-deferred)]'
                        }`}
                      />
                    </button>
                  );
                }

                const isExpanded = expandedDccGroups[group.dccApp] ?? true;
                return (
                  <div
                    key={group.dccApp}
                    data-testid={`spaces-dcc-group-${group.dccApp}`}
                    className="space-y-0.5"
                  >
                    <button
                      type="button"
                      aria-expanded={isExpanded}
                      onClick={() => toggleDccGroup(group.dccApp)}
                      title={`${group.displayName} (${group.items.length} 个运行实例)`}
                      className={`flex w-full items-center justify-between gap-2 rounded-[8px] px-2 py-1.5 text-left text-[12.5px] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)] ${
                        group.hasConnected
                          ? 'text-[var(--dcc-secondary)]'
                          : 'text-[var(--dcc-muted)]'
                      }`}
                    >
                      <span className="flex min-w-0 items-center gap-1.5">
                        {isExpanded ? (
                          <ChevronDown size={11.5} className="shrink-0 opacity-75" />
                        ) : (
                          <ChevronRight size={11.5} className="shrink-0 opacity-75" />
                        )}
                        <DccBrandLogo dccApp={group.dccApp} size={13.5} />
                        <span className="truncate font-medium">{group.displayName}</span>
                        <span className="shrink-0 rounded-full border border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] px-1.5 font-mono-tabular text-[9.5px] text-[var(--dcc-muted)]">
                          {group.items.length}
                        </span>
                      </span>
                      <span
                        title={group.hasConnected ? '包含已接入网关的实例' : '本地运行中实例组'}
                        className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                          group.hasConnected
                            ? 'bg-[var(--dcc-connected)]'
                            : 'bg-[var(--dcc-deferred)]'
                        }`}
                      />
                    </button>

                    {isExpanded &&
                      group.items.slice(0, 8).map((child) => (
                        <button
                          key={child.id}
                          type="button"
                          onClick={() => {
                            setRailView('home');
                            openDccLiveViewportTab(child.dccApp, child.rawName, child.pid);
                          }}
                          title={`${group.displayName} · ${child.label}${child.subtitle ? ` (${child.subtitle})` : ''}`}
                          className="ml-4 flex w-[calc(100%-16px)] items-center justify-between gap-1.5 rounded-[7px] border-l border-[var(--dcc-divider)] px-2 py-1 text-left text-[11.5px] text-[var(--dcc-muted)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
                        >
                          <span className="flex min-w-0 flex-1 items-center gap-1.5">
                            {child.badge && (
                              <span className="shrink-0 font-mono-tabular text-[9px] uppercase opacity-80">
                                {child.badge}
                              </span>
                            )}
                            <span className="truncate">{child.label}</span>
                          </span>
                          <span className="flex shrink-0 items-center gap-1.5">
                            {child.subtitle && (
                              <span className="font-mono-tabular text-[9.5px] opacity-75">
                                {child.subtitle}
                              </span>
                            )}
                            <span
                              className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                                child.connected
                                  ? 'bg-[var(--dcc-connected)]'
                                  : 'bg-[var(--dcc-deferred)]'
                              }`}
                            />
                          </span>
                        </button>
                      ))}
                  </div>
                );
              })}

              {spacesArtifacts.slice(0, 5).map((art) => (
                <button
                  key={art.id}
                  type="button"
                  onClick={() => {
                    setRailView('home');
                    openArtifactTab({ artifactId: art.id, title: art.title || 'Space' });
                  }}
                  title={art.description || art.title}
                  className="flex w-full items-center justify-between gap-2 rounded-[8px] px-2.5 py-1.5 text-left text-[12.5px] text-[var(--dcc-secondary)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <Sparkles size={13} className="shrink-0 text-[var(--dcc-muted)]" />
                    <span className="truncate">{art.title || art.id.slice(0, 12)}</span>
                  </span>
                  <span className="shrink-0 font-mono-tabular text-[10px] text-[var(--dcc-muted)]">
                    v{art.version ?? 1}
                  </span>
                </button>
              ))}

              {instances.length === 0 &&
                runningDccWindows.length === 0 &&
                spacesArtifacts.length === 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setRailView('home');
                    openArtifactTab();
                  }}
                  className="flex w-full items-center gap-2 rounded-[8px] border border-dashed border-[var(--dcc-divider)] px-2.5 py-2 text-left text-[11.5px] text-[var(--dcc-muted)] transition-colors hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
                >
                  <Sparkles size={12.5} className="shrink-0" />
                  <span className="truncate">
                    {spacesLoading ? '正在载入 Spaces…' : '浏览或创建交互 Space'}
                  </span>
                </button>
              )}
            </div>
          </section>
        )}

        {/* Muse Side Chats (Independent Breakout Threads) */}
        {showSideChats && (
          <section className="space-y-1.5">
            <div className="flex items-center justify-between px-2">
              <span className="text-[11px] font-medium tracking-[0.02em] text-[var(--dcc-muted)]">
                支线对话
              </span>
              <button
                type="button"
                onClick={() => {
                  setRailView('home');
                  void createNewThread(leadAgentId);
                }}
                title="新建独立支线对话 (Side Chat)"
                className="grid h-5 w-5 place-items-center rounded text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
              >
                <Plus size={12.5} />
              </button>
            </div>

            {sideChats.length === 0 ? (
              <button
                type="button"
                onClick={() => {
                  setRailView('home');
                  void createNewThread(leadAgentId);
                }}
                className="flex w-full items-center gap-2 rounded-[8px] px-2.5 py-1.5 text-left text-[12px] text-[var(--dcc-muted)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
              >
                <SquarePen size={12.5} className="shrink-0" />
                <span className="truncate">开启新支线讨论…</span>
              </button>
            ) : (
              <div className="space-y-0.5">
                {sideChats.slice(0, 12).map((th) => {
                  const active = railView === 'home' && !activeExternalSession && activeThreadId === th.id;
                  const isLiveNow =
                    isLiveCallActive(livePhase) && liveSessionId === th.cuemeshSessionId;
                  const isVoice =
                    isLiveNow || th.threadKind === 'voice' || Boolean(th.hasVoice);
                  const isBranch = Boolean(th.worktreePath || th.forkedFrom);
                  return (
                    <div
                      key={th.id}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        setCtxMenu({ thread: th, x: e.clientX, y: e.clientY });
                      }}
                      className={`group flex items-center gap-1 rounded-[8px] px-2.5 py-1.5 text-[12.5px] transition-colors ${
                        active
                          ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                          : 'text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          closeExternalSession();
                          setRailView('home');
                          void selectThread(th.id);
                        }}
                        onMouseEnter={() => prefetchThread(th.id)}
                        onFocus={() => prefetchThread(th.id)}
                        onMouseLeave={() => cancelPrefetchThread(th.id)}
                        onBlur={() => cancelPrefetchThread(th.id)}
                        title={th.updatedAt ? `${th.title} · ${formatShortThreadTime(th.updatedAt)}` : th.title}
                        className="flex min-w-0 flex-1 items-center gap-2 text-left"
                      >
                        {busyThreads.has(th.id) ? (
                          <SyncedSpinner size={12} className="shrink-0 animate-spin text-[#3b82f6]" />
                        ) : isLiveNow ? (
                          <AudioLines size={12.5} className="shrink-0 animate-pulse text-[#22c55e]" />
                        ) : isVoice ? (
                          <AudioLines size={12.5} className="shrink-0 text-[#38bdf8]" />
                        ) : isBranch ? (
                          <GitBranch size={11.5} className="shrink-0 text-[#a78bfa]" />
                        ) : th.pinned ? (
                          <Pin size={11} className="shrink-0 text-[var(--dcc-muted)]" />
                        ) : null}
                        <span className="truncate">{th.title}</span>
                      </button>
                      {th.updatedAt && (
                        <span className="shrink-0 font-mono-tabular text-[10px] text-[var(--dcc-muted)] transition-opacity group-hover:hidden">
                          {formatShortThreadTime(th.updatedAt)}
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          togglePinThread(th.id);
                        }}
                        title={th.pinned ? '取消置顶' : '置顶支线'}
                        aria-label={th.pinned ? '取消置顶' : '置顶支线'}
                        className="hidden h-5 w-5 shrink-0 place-items-center rounded text-[var(--dcc-muted)] transition-colors hover:bg-[var(--dcc-card)] hover:text-[var(--dcc-text)] group-hover:grid"
                      >
                        {th.pinned ? <PinOff size={11} /> : <Pin size={11} />}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        )}
      </div>

      <ThreadContextMenu
        target={ctxMenu}
        onClose={() => setCtxMenu(null)}
        onRename={(id, title) => void renameThread(id, title)}
        onTogglePin={togglePinThread}
        onReference={(th) => void attachThreadRef(th.cuemeshSessionId, th.title)}
        onFork={(id) => void forkThread(id)}
        onStartFresh={(id) => void startFreshSession(id)}
        onArchive={(id) => void archiveThread(id)}
        onDelete={(id) => void deleteThread(id)}
      />

      {/* Orca-style Quiet Update Corner */}
      <QuietUpdateCorner />

      {/* Bottom Quiet Status & Utilities */}
      <div className="shrink-0 border-t border-[var(--dcc-divider)] p-2.5">
        {showGatewayStrip && (
          <button
            type="button"
            onClick={() => {
              closeExternalSession();
              setRailView('files');
            }}
            className="mb-2 flex w-full items-center justify-between rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 py-1.5 text-[11.5px] text-[var(--dcc-secondary)] transition-colors hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
          >
            <span className="flex items-center gap-1.5">
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  instances.length > 0 ? 'bg-[var(--dcc-connected)]' : 'bg-[var(--dcc-pr-ready)]'
                }`}
              />
              <span>空间与设备</span>
            </span>
            <span className="font-mono-tabular text-[10.5px] text-[var(--dcc-muted)]">
              {instances.length > 0 ? `${instances.length} 已连接` : '就绪'}
            </span>
          </button>
        )}

        <div className="flex items-center justify-between gap-1">
          <button
            type="button"
            data-testid="sidebar-footer-settings-btn"
            onClick={() => {
              closeExternalSession();
              setRailView('settings');
            }}
            className={`flex flex-1 items-center gap-2 rounded-[8px] px-2 py-1.5 text-[12px] transition-colors ${
              railView === 'settings'
                ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                : 'text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
            }`}
          >
            <Settings size={13.5} />
            <span>设置</span>
          </button>

          <button
            type="button"
            onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
            title={theme === 'dark' ? '切换浅色外观' : '切换深色外观'}
            className="grid h-7 w-7 shrink-0 place-items-center rounded-[8px] text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
          >
            {theme === 'dark' ? <Sun size={13.5} /> : <Moon size={13.5} />}
          </button>

          <SidebarGuidanceHelpButton />
        </div>
      </div>
    </aside>
  );
}

/**
 * Slim 52px narrow-edge rail for collapsed Muse / Personal Agent workspaces,
 * maximizing right-pane DCC preview and conversation canvas space while keeping
 * one-click access to personal chat, live DCC viewport, feed, memory, and expand.
 */
function MuseCompactRail({ onExpand }: { onExpand: () => void }) {
  const {
    railView,
    theme,
    leadAgentId,
    threads,
    instances,
    setTheme,
    setRailView,
    selectThread,
    createNewThread,
    openDccLiveViewportTab,
  } = useWorkbenchStore();

  const personalSessionId = useMemo(
    () => resolvePersonalSessionId(threads, leadAgentId),
    [threads, leadAgentId],
  );
  const hasOnlineDcc = instances.some((i) => i.online);

  const railBtn = (active: boolean) =>
    `relative grid h-[34px] w-[34px] shrink-0 place-items-center rounded-[9px] transition-colors ${
      active
        ? 'bg-[var(--dcc-active)] text-[var(--dcc-text)]'
        : 'text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
    }`;

  return (
    <aside
      aria-label="Compact Personal Agent Rail"
      data-testid="muse-compact-rail"
      className="flex h-full w-[52px] shrink-0 flex-col items-center justify-between border-r border-[var(--dcc-divider)] bg-[var(--dcc-sidebar)] py-2.5 select-none"
    >
      <div className="flex flex-col items-center gap-1.5">
        <button
          type="button"
          onClick={() => {
            setRailView('home');
            void selectThread(personalSessionId);
          }}
          title="主对话 (Personal Agent)"
          aria-label="主对话"
          className={`relative grid h-[38px] w-[38px] shrink-0 place-items-center rounded-[10px] transition-colors ${
            railView === 'home'
              ? 'bg-[var(--dcc-active)] ring-1 ring-[var(--dcc-border-strong)]'
              : 'hover:bg-[var(--dcc-hover)]'
          }`}
        >
          <WorkbenchAvatar size={32} animate />
        </button>

        <button
          type="button"
          onClick={onExpand}
          title="展开侧边栏 (Ctrl+B)"
          aria-label="展开侧边栏"
          className={railBtn(false)}
        >
          <PanelLeftOpen size={15} />
        </button>

        <button
          type="button"
          onClick={() => {
            setRailView('home');
            void createNewThread(leadAgentId);
          }}
          title="新建支线对话"
          aria-label="新建支线对话"
          className={railBtn(false)}
        >
          <SquarePen size={15} />
        </button>

        <div className="my-0.5 h-[1px] w-5 bg-[var(--dcc-divider)]" />

        <button
          type="button"
          data-testid="compact-rail-dcc-viewport"
          onClick={() => {
            setRailView('home');
            const firstOnline = instances.find((i) => i.online) ?? instances[0];
            const app = firstOnline?.dccApp || 'maya';
            const pidMatch = firstOnline?.name?.match(/\bpid\s+(\d+)\b/i);
            openDccLiveViewportTab(
              app,
              firstOnline ? `${firstOnline.name} 实时视口` : 'MAYA 实时视口',
              pidMatch ? Number(pidMatch[1]) : undefined,
            );
          }}
          title="打开实时 DCC 视口预览"
          aria-label="实时 DCC 视口"
          className={railBtn(false)}
        >
          <MonitorPlay size={15.5} />
          {hasOnlineDcc && (
            <span className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-[var(--dcc-connected)]" />
          )}
        </button>

        <button
          type="button"
          data-testid="compact-rail-assay"
          onClick={() => setRailView('assay')}
          title="代码审查 (Pull Requests)"
          aria-label="代码审查"
          className={railBtn(railView === 'assay')}
        >
          <GitPullRequest size={15.5} />
          {railView !== 'assay' && (
            <span className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-[var(--dcc-pr-ready)]" />
          )}
        </button>

        <button
          type="button"
          onClick={() => setRailView('feed')}
          title="灵感动态"
          aria-label="灵感动态"
          className={railBtn(railView === 'feed')}
        >
          <Compass size={15.5} />
        </button>

        <button
          type="button"
          onClick={() => setRailView('memory')}
          title="互通记忆"
          aria-label="互通记忆"
          className={railBtn(railView === 'memory')}
        >
          <BookOpen size={15} />
        </button>

        <button
          type="button"
          onClick={() => setRailView('plugins')}
          title="工具与插件"
          aria-label="工具与插件"
          className={railBtn(railView === 'plugins')}
        >
          <LayoutGrid size={15} />
        </button>
      </div>

      <div className="flex flex-col items-center gap-1.5 border-t border-[var(--dcc-divider)] pt-2">
        <button
          type="button"
          onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
          title={theme === 'dark' ? '切换浅色外观' : '切换深色外观'}
          aria-label="切换主题"
          className={railBtn(false)}
        >
          {theme === 'dark' ? <Sun size={14.5} /> : <Moon size={14.5} />}
        </button>
        <button
          type="button"
          onClick={() => setRailView('settings')}
          title="模式与设置 (Ctrl+,)"
          aria-label="模式与设置"
          className={railBtn(railView === 'settings')}
        >
          <Settings size={14.5} />
        </button>
      </div>
    </aside>
  );
}

/* ────────────────────────────────────────────────────────────────────────── */
/* 2. GROK BOTS SIDEBAR (Persistent Multi-Bot Roster + Sections + Connect)    */
/* ────────────────────────────────────────────────────────────────────────── */

function GrokBotsSidebar({
  widthStyle,
  showGatewayStrip,
  showGeometricAvatars,
  onCollapse,
}: {
  widthStyle: { width: string };
  showGatewayStrip: boolean;
  showGeometricAvatars: boolean;
  onCollapse: () => void;
}) {
  const {
    railView,
    skin,
    theme,
    cuemeshOnline,
    cuemeshAgents,
    leadAgentId,
    activeAgentId,
    runtimeConfig,
    personalMemory,
    threads,
    instances,
    pinnedBotIds,
    hiddenBotIds,
    botSections,
    setTheme,
    setRailView,
    setCustomizeSection,
    selectAgent,
    setSpecialistModalOpen,
    setBotDrawerAgentId,
    setAgentProfileOpen,
    togglePinBot,
    toggleHideBot,
    createBotSection,
    moveBotToSection,
    toggleBotSectionCollapsed,
    deleteBotSection,
  } = useWorkbenchStore();

  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [menuBotId, setMenuBotId] = useState<string | null>(null);
  const botMenuAnchorRef = useRef<HTMLButtonElement | null>(null);
  const [addingSection, setAddingSection] = useState(false);
  const [sectionDraft, setSectionDraft] = useState('');
  const [hiddenExpanded, setHiddenExpanded] = useState(false);

  const leadName = resolveAgentDisplayName({
    runtimeConfig,
    personalMemory,
    cuemeshAgents,
    leadAgentId,
  });

  // Always guarantee at least the primary lead bot is represented even if CueMesh is starting up
  const roster = useMemo<CueMeshAgentProfile[]>(() => {
    if (cuemeshAgents.length > 0) {
      return cuemeshAgents.filter((agent) => isUserBotRosterAgent(agent, leadAgentId)).map((a) =>
        a.id === leadAgentId ? { ...a, name: leadName || a.name } : a,
      );
    }
    return [
      {
        id: leadAgentId || 'voxy-lead',
        name: leadName || BUDDY_NAME,
        avatar: skin,
        role: 'lead',
        description: '个人主智能体 · 共享记忆与跨端调度',
        instructions: '',
        online: cuemeshOnline,
        provider: runtimeConfig?.backend || 'claude-code',
        model: '',
      },
    ];
  }, [cuemeshAgents, leadAgentId, leadName, skin, cuemeshOnline, runtimeConfig?.backend]);

  const hiddenSet = useMemo(() => new Set(hiddenBotIds), [hiddenBotIds]);
  const pinnedSet = useMemo(() => new Set(pinnedBotIds), [pinnedBotIds]);

  const busyThreads = useBusyThreads();
  const runningByAgent = useMemo(() => {
    const map = new Set<string>();
    for (const th of threads) {
      if (busyThreads.has(th.id) && th.agentId) map.add(th.agentId);
    }
    return map;
  }, [threads, busyThreads]);

  const filteredVisible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return roster.filter((bot) => {
      if (hiddenSet.has(bot.id)) return false;
      if (!q) return true;
      return (
        bot.name.toLowerCase().includes(q) ||
        bot.id.toLowerCase().includes(q) ||
        (bot.description || '').toLowerCase().includes(q)
      );
    });
  }, [roster, hiddenSet, query]);

  const pinnedBots = filteredVisible.filter((b) => pinnedSet.has(b.id));
  const sectionAssignedIds = useMemo(() => {
    const s = new Set<string>();
    for (const sec of botSections) {
      for (const id of sec.botIds) s.add(id);
    }
    return s;
  }, [botSections]);

  const ungroupedBots = filteredVisible.filter(
    (b) => !pinnedSet.has(b.id) && !sectionAssignedIds.has(b.id),
  );
  const botRosterScrollRef = useRef<HTMLDivElement>(null);
  const activeUngroupedBotIdx = ungroupedBots.findIndex((b) => b.id === activeAgentId);
  const ungroupedBotsWindow = useVirtualWindow({
    scrollRef: botRosterScrollRef,
    itemCount: ungroupedBots.length,
    estimatedItemHeight: 44,
    threshold: 28,
    overscan: 5,
    resetKey: query,
    alwaysIncludeIndex: activeUngroupedBotIdx >= 0 ? activeUngroupedBotIdx : null,
  });
  const hiddenBots = roster.filter((b) => hiddenSet.has(b.id));

  const handleCreateSection = (ev: React.FormEvent) => {
    ev.preventDefault();
    if (!sectionDraft.trim()) return;
    createBotSection(sectionDraft.trim());
    setSectionDraft('');
    setAddingSection(false);
  };

  const renderBotRow = (bot: CueMeshAgentProfile, idx: number) => {
    const isLead = bot.id === leadAgentId;
    const active = railView === 'home' && activeAgentId === bot.id;
    const isRunning = runningByAgent.has(bot.id);
    const isPinned = pinnedSet.has(bot.id);
    const emblem = resolveBotEmblemStyle(bot.id, idx);
    const menuOpen = menuBotId === bot.id;

    return (
      <div key={bot.id} className="relative">
        <div
          className={`group flex items-center gap-2 rounded-[9px] px-2 py-1.5 transition-colors ${
            active
              ? 'bg-[var(--dcc-active)] text-[var(--dcc-text)]'
              : 'text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
          }`}
        >
          <button
            type="button"
            onClick={() => {
              setRailView('home');
              void selectAgent(bot.id);
            }}
            className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
          >
            {isLead || bot.avatar || !showGeometricAvatars ? (
              <span className="grid h-[24px] w-[24px] shrink-0 place-items-center rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)]">
                <WorkbenchAvatar agentId={bot.id} size={22} />
              </span>
            ) : (
              <BotGeometricAvatar
                agentId={bot.id}
                name={bot.name}
                shape={emblem.shape}
                accent={emblem.accent}
                size={24}
                active={active}
                running={isRunning}
              />
            )}

            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5">
                <span className="truncate text-[12.5px] font-medium text-[var(--dcc-text)]">
                  {bot.name}
                </span>
                {isLead && (
                  <span className="shrink-0 rounded bg-[var(--dcc-card)] px-1 py-[0.5px] text-[9.5px] text-[var(--dcc-muted)]">
                    Lead
                  </span>
                )}
              </div>
              {bot.description && (
                <div className="truncate text-[10.5px] text-[var(--dcc-muted)]">
                  {bot.description}
                </div>
              )}
            </div>
          </button>

          <div className="flex shrink-0 items-center gap-1">
            {isRunning && <BotActivityDots />}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                botMenuAnchorRef.current = e.currentTarget;
                setMenuBotId(menuOpen ? null : bot.id);
              }}
              aria-label={`${bot.name} 操作菜单`}
              className={`grid h-6 w-6 place-items-center rounded-md text-[var(--dcc-muted)] transition-opacity hover:bg-[var(--dcc-card)] hover:text-[var(--dcc-text)] ${
                menuOpen ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
              }`}
            >
              <MoreHorizontal size={13.5} />
            </button>
          </div>
        </div>

        <AnchoredPopover
          open={menuOpen}
          onClose={() => setMenuBotId(null)}
          anchorRef={botMenuAnchorRef}
          side="bottom"
          align="end"
          estimatedWidth={204}
          estimatedHeight={220}
          className="w-[204px] overflow-y-auto rounded-[11px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-popover)] p-1 text-[12px]"
        >
            <button
              type="button"
              onClick={() => {
                togglePinBot(bot.id);
                setMenuBotId(null);
              }}
              className="flex w-full items-center gap-2 rounded-[7px] px-2.5 py-1.5 text-left text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
            >
              {isPinned ? <PinOff size={12.5} /> : <Pin size={12.5} />}
              <span>{isPinned ? '取消置顶' : '置顶到顶部'}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setRailView('home');
                void selectAgent(bot.id);
                setAgentProfileOpen(true);
                setMenuBotId(null);
              }}
              className="flex w-full items-center justify-between gap-2 rounded-[7px] px-2.5 py-1.5 text-left text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
            >
              <span className="flex items-center gap-2">
                <SlidersHorizontal size={12.5} />
                <span>Bot 详情与指令</span>
              </span>
              <span className="font-mono-tabular text-[9.5px] text-[var(--dcc-muted)]">
                ^⇧I
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                setBotDrawerAgentId(bot.id);
                setMenuBotId(null);
              }}
              className="flex w-full items-center gap-2 rounded-[7px] px-2.5 py-1.5 text-left text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
            >
              <Link2 size={12.5} />
              <span>绑定飞书 / 钉钉 / 企微</span>
            </button>

            {botSections.length > 0 && (
              <div className="my-1 border-t border-[var(--dcc-divider)] pt-1">
                <div className="px-2.5 py-0.5 text-[10px] text-[var(--dcc-muted)]">
                  移动到分组
                </div>
                {botSections.map((sec) => (
                  <button
                    key={sec.id}
                    type="button"
                    onClick={() => {
                      moveBotToSection(bot.id, sec.id);
                      setMenuBotId(null);
                    }}
                    className="flex w-full items-center justify-between rounded-[7px] px-2.5 py-1 text-left text-[11.5px] text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
                  >
                    <span className="truncate">{sec.name}</span>
                    {sec.botIds.includes(bot.id) && (
                      <span className="text-[10px] text-[#22c55e]">●</span>
                    )}
                  </button>
                ))}
                {sectionAssignedIds.has(bot.id) && (
                  <button
                    type="button"
                    onClick={() => {
                      moveBotToSection(bot.id, null);
                      setMenuBotId(null);
                    }}
                    className="flex w-full items-center gap-2 rounded-[7px] px-2.5 py-1 text-left text-[11.5px] text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
                  >
                    移出自定义分组
                  </button>
                )}
              </div>
            )}

            {filteredVisible.length > 1 && (
              <button
                type="button"
                onClick={() => {
                  toggleHideBot(bot.id);
                  setMenuBotId(null);
                }}
                className="mt-0.5 flex w-full items-center gap-2 border-t border-[var(--dcc-divider)] px-2.5 pb-1.5 pt-2 text-left text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
              >
                <EyeOff size={12.5} />
                <span>从侧栏隐藏（保留历史）</span>
              </button>
            )}
        </AnchoredPopover>
      </div>
    );
  };

  return (
    <aside
      style={widthStyle}
      aria-label="Grok Bots Roster Sidebar"
      className="flex h-full shrink-0 flex-col border-r border-[var(--dcc-divider)] bg-[var(--dcc-sidebar)] select-none"
    >
      {/* Top Bar: Bots + New Bot + Search */}
      <div className="flex h-[52px] shrink-0 items-center justify-between border-b border-[var(--dcc-divider)] px-3">
        <div className="flex items-center gap-2">
          <span className="text-[14px] font-semibold tracking-[-0.015em] text-[var(--dcc-text)]">
            Bots
          </span>
          <span className="rounded-full bg-[var(--dcc-card)] px-1.5 py-0.5 font-mono-tabular text-[10px] text-[var(--dcc-muted)]">
            {filteredVisible.length}
          </span>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setSearchOpen((v) => !v)}
            title="搜索 Bot"
            className={`grid h-7 w-7 place-items-center rounded-[8px] transition-colors ${
              searchOpen
                ? 'bg-[var(--dcc-active)] text-[var(--dcc-text)]'
                : 'text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
            }`}
          >
            <Search size={13.5} />
          </button>

          <button
            type="button"
            onClick={() => setSpecialistModalOpen(true)}
            title="新建专项 Bot（接入 CueMesh Agents）"
            className="inline-flex h-7 items-center gap-1 rounded-[8px] bg-[var(--dcc-ink-btn)] px-2 text-[11.5px] font-medium text-[var(--dcc-ink-btn-fg)] hover:opacity-90"
          >
            <Plus size={12.5} />
            <span>新建</span>
          </button>

          <button
            type="button"
            onClick={onCollapse}
            title="收起侧边栏 (Ctrl+B)"
            className="grid h-7 w-7 place-items-center rounded-[8px] text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
          >
            <PanelLeftClose size={14} />
          </button>
        </div>
      </div>

      {searchOpen && (
        <div className="border-b border-[var(--dcc-divider)] px-2.5 py-2">
          <div className="relative">
            <Search
              size={12}
              className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--dcc-muted)]"
            />
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="筛选 Bot 名称或职责…"
              className="h-[30px] w-full rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] pl-7 pr-7 text-[12px] text-[var(--dcc-text)]"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]"
              >
                <X size={12} />
              </button>
            )}
          </div>
        </div>
      )}

      {/* Bot Roster Body */}
      <div
        ref={botRosterScrollRef}
        className="dcc-scroll-thin flex-1 space-y-4 overflow-y-auto px-2 py-2.5"
      >
        <SidebarOnboardingChecklistCard />

        {/* Pinned Bots */}
        {pinnedBots.length > 0 && (
          <section className="space-y-0.5">
            <div className="flex items-center gap-1 px-2 pb-0.5 text-[10.5px] font-medium text-[var(--dcc-muted)]">
              <Pin size={10} />
              <span>已置顶</span>
            </div>
            {pinnedBots.map((bot, idx) => renderBotRow(bot, idx))}
          </section>
        )}

        {/* Custom Collapsible Sections */}
        {botSections.map((sec) => {
          const secBots = filteredVisible.filter(
            (b) => sec.botIds.includes(b.id) && !pinnedSet.has(b.id),
          );
          return (
            <section key={sec.id} className="space-y-0.5">
              <div className="group flex items-center justify-between px-2 py-0.5">
                <button
                  type="button"
                  onClick={() => toggleBotSectionCollapsed(sec.id)}
                  className="flex min-w-0 items-center gap-1 text-[10.5px] font-medium text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]"
                >
                  {sec.collapsed ? <ChevronRight size={11} /> : <ChevronDown size={11} />}
                  <span className="truncate">{sec.name}</span>
                  <span className="font-mono-tabular text-[9.5px] opacity-75">
                    {secBots.length}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => deleteBotSection(sec.id)}
                  title="删除分组（不会删除 Bot）"
                  className="rounded p-0.5 text-[var(--dcc-muted)] opacity-0 hover:text-[#ef4444] group-hover:opacity-100"
                >
                  <Trash2 size={11} />
                </button>
              </div>
              {!sec.collapsed && (
                <div className="space-y-0.5">
                  {secBots.length > 0 ? (
                    secBots.map((bot, idx) => renderBotRow(bot, idx))
                  ) : (
                    <div className="px-2.5 py-1 text-[11px] text-[var(--dcc-muted)]">
                      通过 Bot 右侧 ⋯ 移入此分组
                    </div>
                  )}
                </div>
              )}
            </section>
          );
        })}

        {/* All Bots */}
        <section className="space-y-0.5">
          <div className="flex items-center justify-between px-2 pb-0.5">
            <span className="text-[10.5px] font-medium text-[var(--dcc-muted)]">
              全部 Bots
            </span>
            <button
              type="button"
              onClick={() => setAddingSection((v) => !v)}
              title="新建自定义分组 (Section)"
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
            >
              <FolderPlus size={11} />
              <span>分组</span>
            </button>
          </div>

          {addingSection && (
            <form onSubmit={handleCreateSection} className="mb-1.5 flex items-center gap-1 px-1">
              <input
                autoFocus
                value={sectionDraft}
                onChange={(e) => setSectionDraft(e.target.value)}
                placeholder="分组名称（如 资产组 / 巡检组）"
                className="h-[28px] min-w-0 flex-1 rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2 text-[11.5px] text-[var(--dcc-text)]"
              />
              <button
                type="submit"
                className="h-[28px] rounded-[7px] bg-[var(--dcc-ink-btn)] px-2 text-[11px] font-medium text-[var(--dcc-ink-btn-fg)]"
              >
                创建
              </button>
            </form>
          )}

          {ungroupedBotsWindow.virtualized && ungroupedBotsWindow.topSpacerPx > 0 && (
            <div style={{ height: ungroupedBotsWindow.topSpacerPx }} aria-hidden="true" />
          )}
          {ungroupedBots
            .slice(ungroupedBotsWindow.startIndex, ungroupedBotsWindow.endIndex)
            .map((bot, sliceIdx) => renderBotRow(bot, ungroupedBotsWindow.startIndex + sliceIdx))}
          {ungroupedBotsWindow.virtualized && ungroupedBotsWindow.bottomSpacerPx > 0 && (
            <div style={{ height: ungroupedBotsWindow.bottomSpacerPx }} aria-hidden="true" />
          )}

          {roster.length <= 1 && (
            <SidebarBotsPromoCard onCreate={() => setSpecialistModalOpen(true)} />
          )}
        </section>

        {/* Hidden Bots Restore Shelf */}
        {hiddenBots.length > 0 && (
          <section className="space-y-1 border-t border-[var(--dcc-divider)] pt-2">
            <button
              type="button"
              onClick={() => setHiddenExpanded((v) => !v)}
              className="flex w-full items-center justify-between px-2 py-0.5 text-[10.5px] text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]"
            >
              <span className="flex items-center gap-1">
                {hiddenExpanded ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                <span>已隐藏 ({hiddenBots.length})</span>
              </span>
            </button>
            {hiddenExpanded && (
              <div className="space-y-0.5">
                {hiddenBots.map((bot) => (
                  <div
                    key={bot.id}
                    className="flex items-center justify-between rounded-[7px] px-2.5 py-1 text-[11.5px] text-[var(--dcc-muted)]"
                  >
                    <span className="truncate">{bot.name}</span>
                    <button
                      type="button"
                      onClick={() => toggleHideBot(bot.id)}
                      className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
                    >
                      <Eye size={11} />
                      <span>恢复</span>
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        {/* Connect Apps & Channels Section */}
        <section className="space-y-0.5 border-t border-[var(--dcc-divider)] pt-3">
          <div className="px-2 pb-1 text-[10.5px] font-medium text-[var(--dcc-muted)]">
            连接应用与工作区
          </div>

          {showGatewayStrip && (
            <button
              type="button"
              onClick={() => setRailView('files')}
              className="flex w-full items-center justify-between rounded-[8px] px-2.5 py-1.5 text-left text-[12px] text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
            >
              <span className="flex items-center gap-2">
                <Server size={13.5} />
                <span>DCC-MCP 网关</span>
              </span>
              <span className="inline-flex items-center gap-1 font-mono-tabular text-[10.5px] text-[var(--dcc-muted)]">
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    instances.length > 0 ? 'bg-[#22c55e]' : 'bg-[var(--dcc-muted)]'
                  }`}
                />
                {instances.length}
              </span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setBotDrawerAgentId(activeAgentId || leadAgentId)}
            className="flex w-full items-center gap-2 rounded-[8px] px-2.5 py-1.5 text-left text-[12px] text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
          >
            <Link2 size={13.5} />
            <span>连接飞书 / 钉钉 / 企微</span>
          </button>

          <button
            type="button"
            data-testid="grok-nav-assay"
            onClick={() => setRailView('assay')}
            className={`flex w-full items-center justify-between rounded-[8px] px-2.5 py-1.5 text-left text-[12px] ${
              railView === 'assay'
                ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                : 'text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
            }`}
          >
            <span className="flex items-center gap-2">
              <GitPullRequest size={13.5} className="text-[var(--dcc-pr-ready)]" />
              <span>代码审查</span>
            </span>
            <span className="h-1.5 w-1.5 rounded-full bg-[var(--dcc-pr-ready)]" />
          </button>

          <button
            type="button"
            onClick={() => {
              setCustomizeSection('plugins');
              setRailView('plugins');
            }}
            className="flex w-full items-center gap-2 rounded-[8px] px-2.5 py-1.5 text-left text-[12px] text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
          >
            <LayoutGrid size={13.5} />
            <span>Connect Apps & 插件</span>
          </button>

          <div className="grid grid-cols-3 gap-1 pt-1">
            <button
              type="button"
              onClick={() => setRailView('feed')}
              className={`flex flex-col items-center gap-1 rounded-[8px] py-1.5 text-[10.5px] transition-colors ${
                railView === 'feed'
                  ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                  : 'text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
              }`}
            >
              <Compass size={13} />
              <span>动态</span>
            </button>
            <button
              type="button"
              onClick={() => setRailView('memory')}
              className={`flex flex-col items-center gap-1 rounded-[8px] py-1.5 text-[10.5px] transition-colors ${
                railView === 'memory'
                  ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                  : 'text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
              }`}
            >
              <BookOpen size={13} />
              <span>记忆</span>
            </button>
            <button
              type="button"
              onClick={() => setRailView('automations')}
              className={`flex flex-col items-center gap-1 rounded-[8px] py-1.5 text-[10.5px] transition-colors ${
                railView === 'automations'
                  ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                  : 'text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
              }`}
            >
              <CalendarClock size={13} />
              <span>定时</span>
            </button>
          </div>
        </section>
      </div>

      {/* Bottom-Left Account & Global Settings Bar */}
      <div className="flex shrink-0 items-center justify-between gap-1.5 border-t border-[var(--dcc-divider)] px-2.5 py-2">
        <button
          type="button"
          onClick={() => setRailView('settings')}
          className={`flex min-w-0 flex-1 items-center gap-2 rounded-[8px] px-2 py-1.5 text-left transition-colors ${
            railView === 'settings'
              ? 'bg-[var(--dcc-active)] text-[var(--dcc-text)]'
              : 'hover:bg-[var(--dcc-hover)]'
          }`}
        >
          <span
            className={`h-2 w-2 shrink-0 rounded-full ${
              cuemeshOnline ? 'bg-[#22c55e]' : 'bg-[#f59e0b]'
            }`}
          />
          <div className="min-w-0">
            <div className="truncate text-[12px] font-medium text-[var(--dcc-text)]">
              CueMesh Studio
            </div>
            <div className="truncate font-mono-tabular text-[10px] text-[var(--dcc-muted)]">
              {cuemeshOnline ? 'Grok Bots 模式 · 在线' : '连接中…'}
            </div>
          </div>
        </button>

        <button
          type="button"
          onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
          title={theme === 'dark' ? '浅色主题' : '深色主题'}
          className="grid h-7 w-7 shrink-0 place-items-center rounded-[8px] text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
        >
          {theme === 'dark' ? <Sun size={13.5} /> : <Moon size={13.5} />}
        </button>

        <button
          type="button"
          onClick={() => setRailView('settings')}
          title="全局设置 (Ctrl+,)"
          className="grid h-7 w-7 shrink-0 place-items-center rounded-[8px] text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
        >
          <Settings size={13.5} />
        </button>

        <SidebarGuidanceHelpButton />
      </div>
    </aside>
  );
}

/* ────────────────────────────────────────────────────────────────────────── */
/* 2b. GROK BOT COLLAPSED MINI AVATAR RAIL (56px compact vertical strip)      */
/* ────────────────────────────────────────────────────────────────────────── */

function GrokBotsMiniRail({ onExpand }: { onExpand: () => void }) {
  const {
    railView,
    skin,
    cuemeshAgents,
    leadAgentId,
    activeAgentId,
    hiddenBotIds,
    threads,
    setRailView,
    selectAgent,
    setSpecialistModalOpen,
  } = useWorkbenchStore();

  const hiddenSet = useMemo(() => new Set(hiddenBotIds), [hiddenBotIds]);
  const busyThreads = useBusyThreads();
  const runningByAgent = useMemo(() => {
    const map = new Set<string>();
    for (const th of threads) {
      if (busyThreads.has(th.id) && th.agentId) map.add(th.agentId);
    }
    return map;
  }, [threads, busyThreads]);

  const visibleBots = useMemo(() => {
    if (cuemeshAgents.length > 0) {
      return cuemeshAgents.filter((b) => isUserBotRosterAgent(b, leadAgentId) && !hiddenSet.has(b.id));
    }
    return [
      {
        id: leadAgentId || 'voxy-lead',
        name: BUDDY_NAME,
        avatar: skin,
        provider: null,
        description: '',
        instructions: '',
        model: null,
      } as CueMeshAgentProfile,
    ];
  }, [cuemeshAgents, hiddenSet, leadAgentId, skin]);

  return (
    <aside
      aria-label="Grok Bots Compact Rail"
      data-testid="grok-bots-mini-rail"
      className="flex h-full w-[56px] shrink-0 flex-col items-center border-r border-[var(--dcc-divider)] bg-[var(--dcc-sidebar)] py-2.5 select-none"
    >
      <div className="dcc-scroll-none flex flex-1 flex-col items-center gap-2 overflow-y-auto px-1">
        {visibleBots.map((bot, idx) => {
          const active = railView === 'home' && activeAgentId === bot.id;
          const running = runningByAgent.has(bot.id);
          const emblem = resolveBotEmblemStyle(bot.id, idx);
          return (
            <button
              key={bot.id}
              type="button"
              onClick={() => {
                setRailView('home');
                void selectAgent(bot.id);
              }}
              title={bot.name}
              aria-label={bot.name}
              className={`relative grid h-[38px] w-[38px] shrink-0 place-items-center rounded-[11px] transition-all duration-150 active:scale-[0.95] ${
                active
                  ? 'bg-[var(--dcc-active)] ring-1 ring-[var(--dcc-border-strong)]'
                  : 'hover:scale-[1.03] hover:bg-[var(--dcc-hover)]'
              }`}
            >
              {bot.id === leadAgentId || bot.avatar ? (
                <WorkbenchAvatar agentId={bot.id} size={28} />
              ) : (
                <BotGeometricAvatar
                  agentId={bot.id}
                  name={bot.name}
                  shape={emblem.shape}
                  accent={emblem.accent}
                  size={26}
                  active={active}
                  running={running}
                />
              )}
            </button>
          );
        })}
      </div>

      <div className="mt-2 flex shrink-0 flex-col items-center gap-1.5 border-t border-[var(--dcc-divider)] pt-2">
        <button
          type="button"
          onClick={() => setSpecialistModalOpen(true)}
          title="新建 Bot"
          aria-label="新建 Bot"
          className="grid h-8 w-8 place-items-center rounded-[9px] text-[var(--dcc-muted)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
        >
          <Plus size={15} />
        </button>
        <button
          type="button"
          onClick={onExpand}
          title="展开 Bot 列表 (Ctrl+B)"
          aria-label="展开 Bot 列表"
          className="grid h-8 w-8 place-items-center rounded-[9px] text-[var(--dcc-muted)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
        >
          <PanelLeftOpen size={15} />
        </button>
      </div>
    </aside>
  );
}

/* ────────────────────────────────────────────────────────────────────────── */
/* 3. ENGINEERING SIDEBAR*/
/* ────────────────────────────────────────────────────────────────────────── */

function readCollapsedGroups(): Record<string, boolean> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem('dcc.sidebar.collapsedGroups');
    return raw ? (JSON.parse(raw) as Record<string, boolean>) : {};
  } catch {
    return {};
  }
}

function EngineeringSidebar({
  widthStyle,
  showGatewayStrip,
  showExternalSessions,
  showCodeReview,
  onCollapse,
  onSelectMode,
  onOpenSettings,
}: {
  widthStyle: { width: string };
  showGatewayStrip: boolean;
  showExternalSessions: boolean;
  showCodeReview: boolean;
  onCollapse: () => void;
  onSelectMode: (mode: WorkspaceModeId) => void;
  onOpenSettings: () => void;
}) {
  const workbench = useWorkbenchStore();
  const busyThreads = useBusyThreads();
  const {
    railView,
    runtimeConfig,
    personalMemory,
    cuemeshAgents,
    leadAgentId,
    threads,
    activeThreadId,
    sidebarQuery,
    instances,
    activeLanes,
    needsYouCount,
    setRailView,
    setSidebarQuery,
    selectThread,
    prefetchThread,
    cancelPrefetchThread,
    createNewThread,
    togglePinThread,
    renameThread,
    deleteThread,
    archiveThread,
    forkThread,
    startFreshSession,
    cleanupEmptyThreads,
    attachThreadRef,
    setGoalsPanelOpen,
    setImportModalOpen,
    setSpecialistModalOpen,
    selectAgent,
    activeAgentId,
    openCodeReviewDiffTab,
    openDccLiveViewportTab,
    gitDiff,
    theme,
    setTheme,
  } = workbench;

  const livePhase = useLiveCallStore((s) => s.phase);
  const liveSessionId = useLiveCallStore((s) => s.activeSessionId);
  const activeExternalSession = useExternalSessionsStore((s) => s.activeSession);
  const closeExternalSession = useExternalSessionsStore((s) => s.closeExternalSession);

  const [modeMenuOpen, setModeMenuOpen] = useState(false);
  const modeMenuBtnRef = useRef<HTMLButtonElement | null>(null);
  const [moreNavOpen, setMoreNavOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [priorityOnly, setPriorityOnly] = useState(false);
  const [showPrioritySection, setShowPrioritySection] = useState(true);
  const [showPersonalDispatched, setShowPersonalDispatched] = useState(true);
  const [onlyScheduled, setOnlyScheduled] = useState(false);
  const [voiceFilter, setVoiceFilter] = useState<'all' | 'voice' | 'chat'>('all');
  const [groupBy, setGroupBy] = useState<'time' | 'project' | 'status' | 'type'>('project');
  const [botsCollapsed, setBotsCollapsed] = useState(false);
  const [sortBy, setSortBy] = useState<'updated' | 'title'>('updated');
  const [filterMenuOpen, setFilterMenuOpen] = useState(false);
  const filterMenuBtnRef = useRef<HTMLButtonElement | null>(null);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>(readCollapsedGroups);
  const [projectAliases, setProjectAliases] = useState<ProjectAliasMap>(() => loadProjectAliases());
  const [renamingProjectKey, setRenamingProjectKey] = useState<string | null>(null);
  const [projectRenameDraft, setProjectRenameDraft] = useState('');
  const [ctxMenu, setCtxMenu] = useState<ThreadContextMenuTarget | null>(null);
  const [searchHits, setSearchHits] = useState<
    Array<{
      session_id: string;
      title: string;
      thread_kind?: string | null;
      has_voice?: boolean;
      updated_at: string;
      matched_snippets: Array<{ role: string; snippet: string }>;
    }>
  >([]);
  const [searchingServer, setSearchingServer] = useState(false);

  useOverlayOcclusion(modeMenuOpen || filterMenuOpen || moreNavOpen);

  const toggleGroupCollapsed = (groupKey: string) => {
    setCollapsedGroups((prev) => {
      const next = { ...prev, [groupKey]: !prev[groupKey] };
      if (typeof window !== 'undefined') {
        try {
          window.localStorage.setItem('dcc.sidebar.collapsedGroups', JSON.stringify(next));
        } catch {
          // Ignore quota errors.
        }
      }
      return next;
    });
  };

  // Debounced full-text cross-thread search backed by CueMesh `/api/v1/sessions/search`.
  useEffect(() => {
    const q = sidebarQuery.trim();
    if (!searchOpen || q.length < 2) {
      setSearchHits([]);
      setSearchingServer(false);
      return undefined;
    }
    let cancelled = false;
    setSearchingServer(true);
    const timer = window.setTimeout(() => {
      void cuemeshClient
        .searchSessions({ query: q, limit: 12 })
        .then((hits) => {
          if (!cancelled) {
            setSearchHits(hits);
            setSearchingServer(false);
          }
        })
        .catch(() => {
          if (!cancelled) setSearchingServer(false);
        });
    }, 240);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [sidebarQuery, searchOpen]);

  const agentName = resolveAgentDisplayName({
    runtimeConfig,
    personalMemory,
    cuemeshAgents,
    leadAgentId,
  });

  const personalSessionId = useMemo(
    () => resolvePersonalSessionId(threads, leadAgentId),
    [threads, leadAgentId],
  );
  const appearance = selectPersonalAppearance(workbench, personalSessionId);
  const status = resolveMuseMicroStatus(appearance.state, activeLanes.length);
  const isPersonalSelected =
    railView === 'home' &&
    !activeExternalSession &&
    (!activeThreadId || activeThreadId === personalSessionId);

  const ongoingGoalsCount = (personalMemory?.autonomy_tasks ?? []).filter(
    (t) => t.status !== 'completed',
  ).length;

  const filteredThreads = useMemo(() => {
    const q = sidebarQuery.trim().toLowerCase();
    return threads.filter((t) => {
      if (t.id === personalSessionId) return false;
      if (t.isDraft || isOrphanEmptySideThread(t, activeThreadId)) return false;
      if (isProactiveThread(t)) return false;
      if (priorityOnly && !t.pinned && !t.running) return false;
      if (!showPersonalDispatched && t.createdByPersonal) return false;
      if (onlyScheduled && !t.scheduledJobId) return false;
      const isVoice =
        t.threadKind === 'voice' ||
        Boolean(t.hasVoice) ||
        (isLiveCallActive(livePhase) && liveSessionId === t.cuemeshSessionId);
      if (voiceFilter === 'voice' && !isVoice) return false;
      if (voiceFilter === 'chat' && isVoice) return false;
      if (!q) return true;
      return (
        t.title.toLowerCase().includes(q) ||
        (t.projectDir || '').toLowerCase().includes(q)
      );
    });
  }, [
    threads,
    activeThreadId,
    sidebarQuery,
    priorityOnly,
    showPersonalDispatched,
    onlyScheduled,
    voiceFilter,
    livePhase,
    liveSessionId,
    personalSessionId,
  ]);

  const groupedThreads = useMemo(() => {
    const ordered = [...filteredThreads].sort((a, b) =>
      sortBy === 'title'
        ? a.title.localeCompare(b.title)
        : Date.parse(b.updatedAt) - Date.parse(a.updatedAt),
    );
    if (groupBy === 'time') {
      const buckets = bucketThreadsByRecency(ordered, new Date(), personalSessionId);
      return showPrioritySection ? buckets : buckets.filter((b) => b.key !== 'priority');
    }
    if (groupBy === 'type') {
      const pinned = ordered.filter((t) => t.pinned);
      const voice = ordered.filter(
        (t) =>
          !t.pinned &&
          (t.threadKind === 'voice' ||
            Boolean(t.hasVoice) ||
            (isLiveCallActive(livePhase) && liveSessionId === t.cuemeshSessionId)),
      );
      const voiceIds = new Set(voice.map((t) => t.id));
      const chat = ordered.filter((t) => !t.pinned && !voiceIds.has(t.id));
      const buckets: Array<{ key: string; label: string; threads: typeof ordered }> = [];
      if (pinned.length > 0) buckets.push({ key: 'pinned', label: '优先事项', threads: pinned });
      if (voice.length > 0) buckets.push({ key: 'voice', label: '语音通话', threads: voice });
      if (chat.length > 0) buckets.push({ key: 'chat', label: '普通对话', threads: chat });
      return buckets;
    }
    if (groupBy === 'status') {
      const pinned = ordered.filter((t) => t.pinned);
      const running = ordered.filter((t) => !t.pinned && t.running);
      const idle = ordered.filter((t) => !t.pinned && !t.running);
      const buckets: Array<{ key: string; label: string; threads: typeof ordered }> = [];
      if (pinned.length > 0) buckets.push({ key: 'pinned', label: 'Pinned', threads: pinned });
      if (running.length > 0) buckets.push({ key: 'running', label: 'Running', threads: running });
      if (idle.length > 0) buckets.push({ key: 'idle', label: 'Idle', threads: idle });
      return buckets;
    }
    const pinned = ordered.filter((t) => t.pinned);
    const rest = ordered.filter((t) => !t.pinned);
    const byProject = new Map<string, { rawDir: string; threads: typeof ordered }>();
    for (const thread of rest) {
      const raw = thread.projectDir?.trim() || '';
      const normKey = raw ? normalizeProjectKey(raw) : '__general__';
      const existing = byProject.get(normKey);
      if (existing) {
        existing.threads.push(thread);
      } else {
        byProject.set(normKey, { rawDir: raw, threads: [thread] });
      }
    }
    const buckets: Array<{
      key: string;
      label: string;
      rawProjectDir?: string;
      threads: typeof ordered;
    }> = [];
    if (pinned.length > 0) {
      buckets.push({ key: 'pinned', label: 'Pinned', threads: pinned });
    }
    for (const [normKey, entry] of byProject.entries()) {
      const displayLabel = entry.rawDir
        ? resolveProjectDisplayName(entry.rawDir, projectAliases)
        : 'General';
      buckets.push({
        key: `proj:${normKey}`,
        label: displayLabel,
        rawProjectDir: entry.rawDir || undefined,
        threads: entry.threads,
      });
    }
    return buckets;
  }, [
    filteredThreads,
    groupBy,
    sortBy,
    livePhase,
    liveSessionId,
    personalSessionId,
    showPrioritySection,
    projectAliases,
  ]);

  return (
    <aside
      style={widthStyle}
      aria-label="DCC Buddy Threads Sidebar"
      className="flex h-full shrink-0 flex-col border-r border-[var(--dcc-divider)] bg-[var(--dcc-sidebar)] select-none"
    >
      {/* Workspace menu and filters */}
      <div className="relative flex h-[48px] shrink-0 items-center justify-between px-3">
        <button
          ref={modeMenuBtnRef}
          type="button"
          onClick={() => setModeMenuOpen((v) => !v)}
          className="inline-flex items-center gap-1 rounded-[8px] px-2 py-1 text-[13.5px] font-semibold tracking-[-0.015em] text-[var(--dcc-text)] transition-colors hover:bg-[var(--dcc-hover)]"
        >
          <span className="min-w-0 truncate">研发工作台</span>
          <ChevronDown size={13} className="text-[var(--dcc-muted)]" />
        </button>

        <AnchoredPopover
          open={modeMenuOpen}
          onClose={() => setModeMenuOpen(false)}
          anchorRef={modeMenuBtnRef}
          side="bottom"
          align="start"
          estimatedWidth={216}
          estimatedHeight={220}
          className="w-[216px] overflow-y-auto rounded-[11px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-popover)] p-1.5 text-[12px]"
        >
            <div className="px-2 py-1 text-[10.5px] font-medium text-[var(--dcc-muted)]">
              切换交互模式
            </div>
            {WORKSPACE_MODE_LIST.map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => {
                  onSelectMode(preset.id);
                  setModeMenuOpen(false);
                }}
                className={`flex w-full items-center justify-between rounded-[7px] px-2 py-1.5 text-left transition-colors ${
                  preset.id === 'studio'
                    ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                    : 'text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
                }`}
              >
                <span>{preset.shortName}</span>
                {preset.id === 'studio' && (
                  <span className="h-1.5 w-1.5 rounded-full bg-[#3b82f6]" />
                )}
              </button>
            ))}
            <button
              type="button"
              onClick={() => {
                setModeMenuOpen(false);
                onOpenSettings();
              }}
              className="mt-1 flex w-full items-center gap-1.5 border-t border-[var(--dcc-divider)] px-2 pb-1 pt-2 text-[11.5px] text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]"
            >
              <Settings size={12} />
              <span>自定义侧边栏与布局…</span>
            </button>
        </AnchoredPopover>

        <div className="relative flex items-center gap-1">
          <button
            ref={filterMenuBtnRef}
            type="button"
            onClick={() => setFilterMenuOpen((v) => !v)}
            title="分组与排序 (Group By / Sort By)"
            aria-expanded={filterMenuOpen}
            className={`grid h-7 w-7 place-items-center rounded-[8px] transition-colors ${
              filterMenuOpen || groupBy !== 'time'
                ? 'bg-[var(--dcc-active)] text-[var(--dcc-text)]'
                : 'text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
            }`}
          >
            <SlidersHorizontal size={13} />
          </button>

          <AnchoredPopover
            open={filterMenuOpen}
            onClose={() => setFilterMenuOpen(false)}
            anchorRef={filterMenuBtnRef}
            side="bottom"
            align="end"
            estimatedWidth={204}
            estimatedHeight={380}
            className="w-[204px] overflow-y-auto rounded-[12px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-popover)] p-2 text-[11.5px] text-[var(--dcc-secondary)]"
          >
              <div className="px-2 py-1 text-[10px] font-medium uppercase tracking-wide text-[var(--dcc-muted)]">
                显示
              </div>
              {([
                {
                  key: 'priority-section',
                  label: '优先事项部分',
                  checked: showPrioritySection,
                  toggle: () => setShowPrioritySection((v) => !v),
                },
                {
                  key: 'pinned-only',
                  label: '仅看置顶',
                  checked: priorityOnly,
                  toggle: () => setPriorityOnly((v) => !v),
                },
                {
                  key: 'scheduled-only',
                  label: '定时任务',
                  checked: onlyScheduled,
                  toggle: () => setOnlyScheduled((v) => !v),
                },
                {
                  key: 'personal-dispatched',
                  label: `由 ${agentName} 创建的聊天`,
                  checked: showPersonalDispatched,
                  toggle: () => setShowPersonalDispatched((v) => !v),
                },
              ] as const).map((item) => (
                <button
                  key={item.key}
                  type="button"
                  data-testid={`sidebar-filter-${item.key}`}
                  onClick={item.toggle}
                  className="flex w-full items-center justify-between gap-2 rounded-[7px] px-2 py-1.5 text-left transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
                >
                  <span className="truncate">{item.label}</span>
                  {item.checked && <Check size={12} className="shrink-0 text-[var(--dcc-text)]" />}
                </button>
              ))}
              <div className="mt-1.5 border-t border-[var(--dcc-divider)] px-2 pb-1 pt-2 text-[10px] font-medium uppercase tracking-wide text-[var(--dcc-muted)]">
                Group By
              </div>
              {([
                ['time', 'Time'],
                ['type', 'Type (Voice / Chat)'],
                ['project', 'Project'],
                ['status', 'Status (Running / Idle)'],
              ] as const).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => {
                    setGroupBy(key);
                    setFilterMenuOpen(false);
                  }}
                  className={`flex w-full items-center justify-between rounded-[7px] px-2 py-1.5 text-left transition-colors ${
                    groupBy === key
                      ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                      : 'hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
                  }`}
                >
                  <span>{label}</span>
                  {groupBy === key && <span className="h-1.5 w-1.5 rounded-full bg-[#3b82f6]" />}
                </button>
              ))}
              <div className="mt-1.5 border-t border-[var(--dcc-divider)] px-2 pb-1 pt-2 text-[10px] font-medium uppercase tracking-wide text-[var(--dcc-muted)]">
                Thread Filter
              </div>
              <div className="grid grid-cols-3 gap-1 px-1 pb-1">
                {([
                  ['all', 'All'],
                  ['voice', 'Voice'],
                  ['chat', 'Chat'],
                ] as const).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setVoiceFilter(key)}
                    className={`rounded-[6px] py-1 text-center text-[11px] transition-colors ${
                      voiceFilter === key
                        ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                        : 'text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className="mt-1.5 border-t border-[var(--dcc-divider)] px-2 pb-1 pt-2 text-[10px] font-medium uppercase tracking-wide text-[var(--dcc-muted)]">
                Sort By
              </div>
              {([
                ['updated', 'Last Updated'],
                ['title', 'Title (A-Z)'],
              ] as const).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => {
                    setSortBy(key);
                    setFilterMenuOpen(false);
                  }}
                  className={`flex w-full items-center justify-between rounded-[7px] px-2 py-1.5 text-left transition-colors ${
                    sortBy === key
                      ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                      : 'hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
                  }`}
                >
                  <span>{label}</span>
                  {sortBy === key && <span className="h-1.5 w-1.5 rounded-full bg-[#3b82f6]" />}
                </button>
              ))}
              <div className="mt-1.5 border-t border-[var(--dcc-divider)] pt-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setFilterMenuOpen(false);
                    void cleanupEmptyThreads();
                  }}
                  className="flex w-full items-center gap-1.5 whitespace-nowrap rounded-[7px] px-2 py-1.5 text-left text-[11.5px] text-[var(--dcc-muted)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
                >
                  <Trash2 size={12} className="shrink-0" />
                  <span className="truncate">清理空对话与临时线程</span>
                </button>
              </div>
          </AnchoredPopover>

          <button
            type="button"
            onClick={() => setPriorityOnly((v) => !v)}
            title={priorityOnly ? '显示全部会话' : '仅筛选优先事项与运行中会话'}
            aria-pressed={priorityOnly}
            className={`grid h-7 w-7 place-items-center rounded-full transition-colors ${
              priorityOnly
                ? 'bg-[#2563eb] text-white'
                : 'text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
            }`}
          >
            <Bell size={13} />
          </button>

          <button
            type="button"
            onClick={() => setSearchOpen((v) => !v)}
            title="搜索历史会话"
            className={`grid h-7 w-7 place-items-center rounded-[8px] transition-colors ${
              searchOpen || sidebarQuery
                ? 'bg-[var(--dcc-active)] text-[var(--dcc-text)]'
                : 'text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
            }`}
          >
            <Search size={13.5} />
          </button>

          <button
            type="button"
            onClick={onCollapse}
            title="收起会话侧栏 (Ctrl+B)"
            className="grid h-7 w-7 place-items-center rounded-[8px] text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
          >
            <PanelLeftClose size={14} />
          </button>
        </div>
      </div>

      {searchOpen && (
        <div className="space-y-1.5 px-2.5 pb-2">
          <div className="relative">
            <Search
              size={12}
              className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--dcc-muted)]"
            />
            <input
              autoFocus
              value={sidebarQuery}
              onChange={(e) => setSidebarQuery(e.target.value)}
              placeholder="搜索线程标题与历史对话内容…"
              className="h-[30px] w-full rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] pl-7 pr-7 text-[12px] text-[var(--dcc-text)]"
            />
            {sidebarQuery && (
              <button
                type="button"
                onClick={() => setSidebarQuery('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]"
              >
                <X size={12} />
              </button>
            )}
          </div>

          {sidebarQuery.trim().length >= 2 && (searchingServer || searchHits.length > 0) && (
            <div className="max-h-[188px] space-y-1 overflow-y-auto rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] p-1.5 text-[11px]">
              {searchingServer && searchHits.length === 0 ? (
                <div className="flex items-center gap-1.5 px-2 py-1 text-[var(--dcc-muted)]">
                  <Loader2 size={11} className="animate-spin" />
                  <span>正在检索历史记录…</span>
                </div>
              ) : (
                searchHits.map((hit) => (
                  <div
                    key={hit.session_id}
                    className="flex items-start justify-between gap-1.5 rounded-[7px] px-2 py-1 hover:bg-[var(--dcc-hover)]"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setRailView('home');
                        void selectThread(hit.session_id);
                      }}
                      className="min-w-0 flex-1 text-left"
                    >
                      <div className="flex items-center gap-1 truncate font-medium text-[var(--dcc-text)]">
                        {(hit.thread_kind === 'voice' || hit.has_voice) && (
                          <AudioLines size={11} className="shrink-0 text-[#38bdf8]" />
                        )}
                        <span className="truncate">{hit.title}</span>
                      </div>
                      {hit.matched_snippets[0]?.snippet && (
                        <div className="mt-0.5 line-clamp-1 text-[10px] text-[var(--dcc-muted)]">
                          {hit.matched_snippets[0].snippet}
                        </div>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => void attachThreadRef(hit.session_id, hit.title)}
                      title="引用到当前对话供 Agent 参考"
                      className="inline-flex h-[22px] shrink-0 items-center gap-0.5 whitespace-nowrap rounded-[6px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-1.5 text-[10px] text-[var(--dcc-secondary)] hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
                    >
                      <History size={10} />
                      <span>引用</span>
                    </button>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      )}

      {/* Quick Actions: New Chat + Import + Personal Companion Entry */}
      <div className="shrink-0 space-y-0.5 px-2 pb-2">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => {
              closeExternalSession();
              setRailView('home');
              void createNewThread(leadAgentId);
            }}
            className="flex h-[34px] flex-1 items-center gap-2.5 rounded-[9px] px-2.5 text-left text-[13px] text-[var(--dcc-secondary)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)] active:scale-[0.99]"
          >
            <SquarePen size={15} strokeWidth={1.65} className="shrink-0 opacity-85" />
            <span>新聊天</span>
          </button>
          <button
            type="button"
            onClick={() => setImportModalOpen(true)}
            title="从本地外部工具手动导入历史"
            className="grid h-[34px] w-[34px] shrink-0 place-items-center rounded-[9px] text-[var(--dcc-muted)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)] active:scale-[0.95]"
          >
            <Download size={15} strokeWidth={1.65} />
          </button>
        </div>

        <div
          className={`group flex items-center justify-between gap-1.5 rounded-[11px] px-2 py-1.5 transition-colors ${
            isPersonalSelected
              ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
              : 'text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
          }`}
        >
          <button
            type="button"
            onClick={() => {
              closeExternalSession();
              setRailView('home');
              void selectThread(personalSessionId);
            }}
            aria-current={isPersonalSelected ? 'page' : undefined}
            className="flex min-h-11 min-w-0 flex-1 items-center gap-2.5 rounded-lg text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--dcc-focus)]"
          >
            <span className="grid h-[44px] w-[44px] shrink-0 place-items-center rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)]">
              <AssistantAvatar {...appearance} animate size={38} />
            </span>
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-[13.5px] font-semibold leading-5 tracking-[-0.01em]">{agentName}</span>
              <span role="status" data-dcc-status={appearance.state} className="truncate text-[11.5px] leading-4 text-[var(--dcc-secondary)]">
                {status?.label ?? i18n.t('personaStatus.idle')}
              </span>
            </span>
          </button>

          <button
            type="button"
            onClick={() => setGoalsPanelOpen(true)}
            title="查看进行中的目标"
            aria-label={`查看目标，${ongoingGoalsCount} 项进行中`}
            className={`inline-flex h-[28px] shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-full px-2 font-mono-tabular text-[11.5px] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)] ${
              ongoingGoalsCount > 0
                ? 'border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-[var(--dcc-text)]'
                : 'text-[var(--dcc-muted)] opacity-55 hover:opacity-100'
            }`}
          >
            <CircleDot size={11} strokeWidth={1.75} />
            {ongoingGoalsCount > 0 && <span>{ongoingGoalsCount}</span>}
          </button>
        </div>

        {/* Streamlined Calm Primary Destinations */}
        <div className="relative space-y-0.5 pt-1">
          {showCodeReview && (
            <button
              type="button"
              data-testid="studio-nav-assay"
              onClick={() => {
                closeExternalSession();
                setRailView('assay');
              }}
              className={`flex h-[34px] w-full items-center justify-between gap-2 rounded-[9px] px-2.5 text-[13px] transition-colors ${
                railView === 'assay'
                  ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                  : 'text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
              }`}
            >
              <span className="flex min-w-0 items-center gap-2.5">
                <GitPullRequest size={15} strokeWidth={1.65} className="shrink-0 text-[var(--dcc-pr-ready)]" />
                <span className="truncate">代码审查</span>
              </span>
              <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--dcc-pr-ready-bg)] px-1.5 py-[0.5px] font-mono-tabular text-[9.5px] font-medium text-[var(--dcc-pr-ready-fg)]">
                PR
              </span>
            </button>
          )}

          <button
            type="button"
            data-testid="studio-sidebar-work-btn"
            onClick={() => {
              closeExternalSession();
              setRailView('work');
            }}
            className={`flex h-[34px] w-full items-center justify-between gap-2 rounded-[9px] px-2.5 text-[13px] transition-colors ${
              railView === 'work'
                ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                : 'text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
            }`}
          >
            <span className="flex min-w-0 items-center gap-2.5">
              <FolderKanban size={15} strokeWidth={1.65} className="shrink-0 opacity-85" />
              <span className="truncate">任务工单与审批</span>
            </span>
            {needsYouCount > 0 && (
              <span className="shrink-0 rounded-full bg-[color-mix(in_srgb,var(--dcc-warning)_18%,transparent)] px-1.5 py-[1px] font-mono-tabular text-[10px] font-semibold text-[var(--dcc-warning)]">
                {needsYouCount}
              </span>
            )}
          </button>
          <div className="flex items-center gap-0.5">
            <button
              type="button"
              onClick={() => {
                closeExternalSession();
                setRailView('files');
              }}
              className={`flex h-[34px] min-w-0 flex-1 items-center justify-between gap-2 rounded-[9px] px-2.5 text-[13px] transition-colors ${
                railView === 'files'
                  ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                  : 'text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
              }`}
            >
              <span className="flex min-w-0 items-center gap-2.5">
                <Layers size={15} strokeWidth={1.65} className="shrink-0 opacity-85" />
                <span className="truncate">资源库 (Library)</span>
              </span>
              {instances.length > 0 && (
                <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--dcc-card)] px-1.5 py-[1px] font-mono-tabular text-[10px] text-[var(--dcc-connected)]">
                  <span className="h-1.5 w-1.5 rounded-full bg-[var(--dcc-connected)]" />
                  {instances.length}
                </span>
              )}
            </button>
            <button
              type="button"
              data-testid="sidebar-open-dcc-viewport"
              onClick={() => {
                closeExternalSession();
                setRailView('home');
                const firstOnline = instances.find((i) => i.online) ?? instances[0];
                const app = firstOnline?.dccApp || 'maya';
                const pidMatch = firstOnline?.name?.match(/\bpid\s+(\d+)\b/i);
                openDccLiveViewportTab(
                  app,
                  firstOnline ? `${firstOnline.name} 实时视口` : 'MAYA 实时视口',
                  pidMatch ? Number(pidMatch[1]) : undefined,
                );
              }}
              title="一键打开右侧实时视口"
              aria-label="打开实时视口"
              className="grid h-[34px] w-[30px] shrink-0 place-items-center rounded-[9px] text-[var(--dcc-muted)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)] active:scale-[0.95]"
            >
              <MonitorPlay size={14.5} strokeWidth={1.65} />
            </button>
          </div>

          <button
            type="button"
            onClick={() => setMoreNavOpen((v) => !v)}
            aria-expanded={moreNavOpen}
            className={`flex h-[34px] w-full items-center justify-between gap-2 rounded-[9px] px-2.5 text-[13px] transition-colors ${
              moreNavOpen ||
              railView === 'feed' ||
              railView === 'plugins' ||
              railView === 'memory' ||
              railView === 'automations'
                ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                : 'text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
            }`}
          >
            <span className="flex min-w-0 items-center gap-2.5">
              <MoreHorizontal size={15} strokeWidth={1.65} className="shrink-0 opacity-85" />
              <span className="truncate">更多</span>
            </span>
            <ChevronRight
              size={11.5}
              className={`shrink-0 text-[var(--dcc-muted)] transition-transform ${
                moreNavOpen ? 'rotate-90' : ''
              }`}
            />
          </button>

          {moreNavOpen && (
            <div
              data-testid="engineering-more-nav-menu"
              className="mt-0.5 space-y-0.5 rounded-[10px] border border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] p-1 text-[12px]"
            >
              <button
                type="button"
                data-testid="sidebar-code-review-btn"
                onClick={() => {
                  setMoreNavOpen(false);
                  openCodeReviewDiffTab();
                }}
                className="flex w-full items-center justify-between gap-2 rounded-[7px] px-2 py-1.5 text-left text-[var(--dcc-secondary)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <FileDiff size={12.5} className="shrink-0" />
                  <span className="truncate">变更 Diff</span>
                </span>
                {gitDiff && Array.isArray(gitDiff.files) && gitDiff.files.length > 0 && (
                  <span className="inline-flex shrink-0 items-center gap-1 font-mono-tabular text-[10px]">
                    <span className="text-[var(--dcc-connected)]">+{gitDiff.totalAdded}</span>
                    <span className="text-[var(--dcc-failed)]">-{gitDiff.totalRemoved}</span>
                  </span>
                )}
              </button>
              <button
                type="button"
                onClick={() => {
                  setMoreNavOpen(false);
                  closeExternalSession();
                  setRailView('feed');
                }}
                className={`flex w-full items-center gap-2 rounded-[7px] px-2 py-1.5 text-left transition-colors ${
                  railView === 'feed'
                    ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                    : 'text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
                }`}
              >
                <Compass size={12.5} className="shrink-0" />
                <span className="truncate">灵感动态</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setMoreNavOpen(false);
                  closeExternalSession();
                  setRailView('plugins');
                }}
                className={`flex w-full items-center gap-2 rounded-[7px] px-2 py-1.5 text-left transition-colors ${
                  railView === 'plugins'
                    ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                    : 'text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
                }`}
              >
                <LayoutGrid size={12.5} className="shrink-0" />
                <span className="truncate">扩展与插件</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setMoreNavOpen(false);
                  closeExternalSession();
                  setRailView('memory');
                }}
                className={`flex w-full items-center gap-2 rounded-[7px] px-2 py-1.5 text-left transition-colors ${
                  railView === 'memory'
                    ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                    : 'text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
                }`}
              >
                <BookOpen size={12.5} className="shrink-0" />
                <span className="truncate">互通记忆</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setMoreNavOpen(false);
                  closeExternalSession();
                  setRailView('automations');
                }}
                className={`flex w-full items-center gap-2 rounded-[7px] px-2 py-1.5 text-left transition-colors ${
                  railView === 'automations'
                    ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                    : 'text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
                }`}
              >
                <CalendarClock size={12.5} className="shrink-0" />
                <span className="truncate">日程与触发</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setMoreNavOpen(false);
                  setGoalsPanelOpen(true);
                }}
                className="flex w-full items-center justify-between gap-2 rounded-[7px] px-2 py-1.5 text-left text-[var(--dcc-secondary)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <CircleDot size={12.5} className="shrink-0" />
                  <span className="truncate">目标</span>
                </span>
                <span className="shrink-0 font-mono-tabular text-[10.5px] text-[var(--dcc-muted)]">
                  {ongoingGoalsCount}
                </span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setMoreNavOpen(false);
                  closeExternalSession();
                  onOpenSettings();
                }}
                className="flex w-full items-center gap-2 rounded-[7px] px-2 py-1.5 text-left text-[var(--dcc-secondary)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
              >
                <Settings size={12.5} className="shrink-0" />
                <span className="truncate">外观与偏好设置</span>
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Unified Orca Layout: Onboarding Checklist -> Bots (Top) -> Projects & Cross-App Threads (Bottom) */}
      <div
        className="dcc-scroll-thin flex-1 space-y-3 overflow-y-auto px-2 pb-3 pt-1"
        onContextMenu={(e) => e.preventDefault()}
      >
        <SidebarOnboardingChecklistCard />

        {/* Orca-Style Top Bots Roster Section */}
        <section data-testid="studio-orca-bots-section" className="space-y-1">
          <div className="flex items-center justify-between gap-1 px-2">
            <button
              type="button"
              onClick={() => setBotsCollapsed((v) => !v)}
              className="flex min-w-0 items-center gap-1 text-[11px] font-medium tracking-[0.02em] text-[var(--dcc-muted)] hover:text-[var(--dcc-secondary)]"
            >
              {botsCollapsed ? <ChevronRight size={11} /> : <ChevronDown size={11} />}
              <span className="truncate">Bots</span>
              {cuemeshAgents.filter((a) => isUserBotRosterAgent(a, leadAgentId) && a.id !== leadAgentId).length > 0 && (
                <span className="font-mono-tabular text-[10px] opacity-75">
                  {cuemeshAgents.filter((a) => isUserBotRosterAgent(a, leadAgentId) && a.id !== leadAgentId).length}
                </span>
              )}
            </button>
            <button
              type="button"
              data-testid="studio-create-bot-btn"
              onClick={() => setSpecialistModalOpen(true)}
              title="新建专项 Bot"
              aria-label="新建专项 Bot"
              className="grid h-5 w-5 shrink-0 place-items-center rounded-[5px] text-[var(--dcc-muted)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
            >
              <Plus size={12.5} />
            </button>
          </div>

          {!botsCollapsed && (() => {
            const specialistBots = cuemeshAgents.filter((a) => isUserBotRosterAgent(a, leadAgentId) && a.id !== leadAgentId);
            if (specialistBots.length === 0) {
              return (
                <div className="px-1">
                  <SidebarBotsPromoCard onCreate={() => setSpecialistModalOpen(true)} />
                </div>
              );
            }
            return (
              <div className="space-y-0.5">
                {specialistBots.slice(0, 8).map((bot, idx) => {
                  const selected =
                    railView === 'home' && !activeExternalSession && activeAgentId === bot.id;
                  const botBusy = threads.some(
                    (th) => th.agentId === bot.id && busyThreads.has(th.id),
                  );
                  const emblem = resolveBotEmblemStyle(bot.id, idx);
                  return (
                    <div key={bot.id} className="space-y-0.5">
                      <button
                        type="button"
                        data-testid={`studio-bot-row-${bot.id}`}
                        onClick={() => {
                          closeExternalSession();
                          setRailView('home');
                          void selectAgent(bot.id);
                        }}
                        className={`flex w-full items-center gap-2 rounded-[8px] px-2 py-1.5 text-left transition-colors ${
                          selected
                            ? 'bg-[var(--dcc-active)] text-[var(--dcc-text)]'
                            : 'text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
                        }`}
                      >
                        <BotGeometricAvatar
                          agentId={bot.id}
                          name={bot.name}
                          shape={emblem.shape}
                          accent={emblem.accent}
                          active={selected}
                          running={botBusy}
                          size={22}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-1.5">
                            <span className="truncate text-[12.5px] font-medium text-[var(--dcc-text)]">
                              {bot.name}
                            </span>
                            {botBusy ? (
                              <SyncedSpinner size={11} className="shrink-0 text-[var(--dcc-running)]" />
                            ) : (
                              <span className="shrink-0 text-[10px] text-[var(--dcc-muted)]">
                                {bot.can_chat !== false ? '就绪' : '只读'}
                              </span>
                            )}
                          </div>
                          <div className="truncate text-[11px] text-[var(--dcc-muted)]">
                            {botBusy ? '正在回复…' : bot.description || bot.model || '专项智能体'}
                          </div>
                        </div>
                      </button>
                      {selected && (
                        <div className="ml-6 flex items-center gap-1.5 rounded-[7px] bg-[var(--dcc-card)]/70 px-2 py-1 text-[11.5px] text-[var(--dcc-secondary)]">
                          <MessageCircle size={11.5} className="shrink-0 text-[var(--dcc-muted)]" />
                          <span className="truncate">主聊天</span>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            );
          })()}
        </section>

        <div className="border-t border-[var(--dcc-divider)]/60 pt-2">
          <div className="mb-1 flex items-center justify-between gap-1 px-2 text-[11px] font-medium tracking-[0.02em] text-[var(--dcc-muted)]">
            <span>项目</span>
            <button
              type="button"
              onClick={() => void createNewThread()}
              title="新建项目线程"
              aria-label="新建项目线程"
              className="grid h-5 w-5 shrink-0 place-items-center rounded-[5px] text-[var(--dcc-muted)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
            >
              <Plus size={12.5} />
            </button>
          </div>
        </div>

        {showExternalSessions && (
          <UnifiedExternalTimeline onOpened={() => setRailView('home')} />
        )}

        {groupedThreads.length === 0 ? (
          <div className="px-2.5 py-2 text-[11px] leading-[1.55] text-[var(--dcc-muted)]">
            {priorityOnly
              ? '暂无置顶或进行中的本机对话'
              : '上方可直接查看并接着聊本机跨端对话，或点「新聊天」开启新会话。'}
          </div>
        ) : (
          groupedThreads.map((group) => {
            const isCollapsed = Boolean(collapsedGroups[group.key]);
            const rawProjectDir =
              'rawProjectDir' in group && typeof group.rawProjectDir === 'string'
                ? group.rawProjectDir
                : undefined;
            const isProjectGroup = groupBy === 'project' && Boolean(rawProjectDir);
            const isRenamingThisProject = isProjectGroup && renamingProjectKey === group.key;

            const commitProjectAlias = () => {
              if (!rawProjectDir) {
                setRenamingProjectKey(null);
                return;
              }
              const nextMap = saveProjectAlias(rawProjectDir, projectRenameDraft, projectAliases);
              setProjectAliases(nextMap);
              setRenamingProjectKey(null);
            };

            return (
              <section key={group.key} className="space-y-0.5">
                {isRenamingThisProject ? (
                  <div className="flex items-center gap-1 px-1.5 py-0.5">
                    <Folder size={11.5} className="shrink-0 text-[var(--dcc-muted)]" />
                    <input
                      autoFocus
                      data-testid="project-alias-rename-input"
                      value={projectRenameDraft}
                      onChange={(e) => setProjectRenameDraft(e.target.value)}
                      onBlur={commitProjectAlias}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          commitProjectAlias();
                        } else if (e.key === 'Escape') {
                          e.preventDefault();
                          setRenamingProjectKey(null);
                        }
                      }}
                      className="h-[22px] min-w-0 flex-1 rounded-[5px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-canvas)] px-1.5 text-[11px] text-[var(--dcc-text)] focus:outline-none"
                    />
                  </div>
                ) : (
                  <div className="group/proj flex items-center gap-1 rounded-[6px] px-2 py-0.5 text-[11px] font-medium text-[var(--dcc-muted)] transition-colors hover:bg-[var(--dcc-hover)]/60 hover:text-[var(--dcc-secondary)]">
                    <button
                      type="button"
                      onClick={() => toggleGroupCollapsed(group.key)}
                      aria-expanded={!isCollapsed}
                      className="flex min-w-0 flex-1 items-center gap-1 text-left"
                    >
                      {isCollapsed ? (
                        <ChevronRight size={11} className="shrink-0 opacity-75" />
                      ) : (
                        <ChevronDown size={11} className="shrink-0 opacity-75" />
                      )}
                      {isProjectGroup && <Folder size={11.5} className="shrink-0 opacity-85" />}
                      <span className="truncate" title={rawProjectDir || group.label}>
                        {group.label}
                      </span>
                    </button>
                    {isProjectGroup && (
                      <button
                        type="button"
                        data-testid={`project-rename-btn-${group.key}`}
                        title="重命名项目显示名称（不修改磁盘目录）"
                        aria-label={`重命名 ${group.label}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          setRenamingProjectKey(group.key);
                          setProjectRenameDraft(group.label);
                        }}
                        className="grid h-4 w-4 shrink-0 place-items-center rounded text-[var(--dcc-muted)] opacity-0 transition-opacity hover:bg-[var(--dcc-card)] hover:text-[var(--dcc-text)] group-hover/proj:opacity-100"
                      >
                        <Pencil size={10} />
                      </button>
                    )}
                    <span className="shrink-0 font-mono-tabular text-[10px] opacity-70">
                      {group.threads.length}
                    </span>
                  </div>
                )}

                {!isCollapsed &&
                  group.threads.map((th) => {
                    const active = railView === 'home' && !activeExternalSession && activeThreadId === th.id;
                    const timeLabel = formatShortThreadTime(th.updatedAt);
                    const isLiveNow =
                      isLiveCallActive(livePhase) && liveSessionId === th.cuemeshSessionId;
                    const isVoice =
                      isLiveNow || th.threadKind === 'voice' || Boolean(th.hasVoice);
                    const isBranch = Boolean(th.worktreePath || th.forkedFrom);
                    const platformBadge = resolveThreadPlatformBadge(th, cuemeshAgents);
                    const statusGlyph = resolveThreadStatusGlyph(th, {
                      isBusy: busyThreads.has(th.id),
                      isLiveCall: isLiveNow,
                    });
                    return (
                      <div
                        key={th.id}
                        data-testid={`thread-row-${th.id}`}
                        data-thread-status={statusGlyph}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          setCtxMenu({ thread: th, x: e.clientX, y: e.clientY });
                        }}
                        className={`group flex items-center gap-1.5 rounded-[8px] px-2.5 py-[6.5px] text-[12.5px] transition-colors ${
                          active
                            ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                            : 'text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            closeExternalSession();
                            setRailView('home');
                            void selectThread(th.id);
                          }}
                          onMouseEnter={() => prefetchThread(th.id)}
                          onFocus={() => prefetchThread(th.id)}
                          onMouseLeave={() => cancelPrefetchThread(th.id)}
                          onBlur={() => cancelPrefetchThread(th.id)}
                          className="flex min-w-0 flex-1 items-center gap-2 text-left"
                        >
                          {statusGlyph === 'running' ? (
                            <SyncedSpinner
                              size={12.5}
                              className="shrink-0 animate-spin text-[var(--dcc-running)]"
                            />
                          ) : statusGlyph === 'live-call' ? (
                            <AudioLines
                              size={13}
                              className="shrink-0 animate-pulse text-[var(--dcc-connected)]"
                            />
                          ) : isVoice ? (
                            <AudioLines
                              size={12.5}
                              className="shrink-0 text-[var(--dcc-brand-cyan)]"
                            />
                          ) : platformBadge.id !== 'cuemesh' || isProjectGroup ? (
                            <span
                              title={platformBadge.label}
                              className="grid h-4 w-4 shrink-0 place-items-center rounded-[4px] font-mono-tabular text-[9.5px] font-semibold"
                              style={{
                                backgroundColor: `${platformBadge.color}1e`,
                                color: platformBadge.color,
                              }}
                            >
                              {platformBadge.short}
                            </span>
                          ) : th.createdByPersonal ? (
                            <Sparkles
                              size={11.5}
                              className="shrink-0 text-[var(--dcc-link)]"
                            />
                          ) : null}
                          <span className="truncate">{th.title}</span>
                        </button>

                        <div className="flex shrink-0 items-center gap-1">
                          {isBranch && (
                            <span
                              title={
                                th.worktreePath
                                  ? `Worktree · ${th.worktreePath}`
                                  : '分支线程'
                              }
                              className="inline-flex shrink-0 items-center text-[var(--dcc-link)] group-hover:hidden"
                            >
                              <GitBranch size={11.5} />
                            </span>
                          )}
                          {statusGlyph === 'error' && (
                            <AlertCircle
                              size={13}
                              aria-label="需要关注或上次执行失败"
                              className="shrink-0 text-[var(--dcc-failed)] group-hover:hidden"
                            />
                          )}
                          {statusGlyph === 'branch-error' && (
                            <span
                              aria-label="分支线程失败"
                              className="inline-flex shrink-0 items-center text-[var(--dcc-failed)] group-hover:hidden"
                            >
                              <GitBranch size={12} />
                            </span>
                          )}
                          {statusGlyph === 'branch-done' && (
                            <span
                              aria-label="分支线程已完成"
                              className="inline-flex shrink-0 items-center gap-0.5 text-[var(--dcc-connected)] group-hover:hidden"
                            >
                              <Check size={11.5} />
                            </span>
                          )}
                          {statusGlyph === 'done' && (
                            <Check
                              size={11.5}
                              aria-label="已完成"
                              className="shrink-0 text-[var(--dcc-connected)] opacity-75 group-hover:hidden"
                            />
                          )}
                          {isLiveNow && (
                            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--dcc-connected)] group-hover:hidden" />
                          )}
                          {!isLiveNow && isVoice && (
                            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--dcc-brand-cyan)] group-hover:hidden" />
                          )}
                          {timeLabel && statusGlyph !== 'error' && (
                            <span className="font-mono-tabular text-[10px] text-[var(--dcc-muted)] group-hover:hidden">
                              {timeLabel}
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void attachThreadRef(th.cuemeshSessionId, th.title);
                            }}
                            title="引用到当前对话"
                            className="hidden h-5 w-5 place-items-center rounded text-[var(--dcc-muted)] hover:bg-[var(--dcc-card)] hover:text-[var(--dcc-text)] group-hover:grid"
                          >
                            <History size={11} />
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              togglePinThread(th.id);
                            }}
                            title={th.pinned ? '移出优先事项' : '置顶为优先事项'}
                            className="hidden h-5 w-5 place-items-center rounded text-[var(--dcc-muted)] hover:bg-[var(--dcc-card)] hover:text-[var(--dcc-text)] group-hover:grid"
                          >
                            {th.pinned ? <PinOff size={11} /> : <Pin size={11} />}
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              const rect = e.currentTarget.getBoundingClientRect();
                              setCtxMenu({ thread: th, x: rect.right - 180, y: rect.bottom + 4 });
                            }}
                            title="更多操作（重命名 / 归档 / 删除）"
                            className="hidden h-5 w-5 place-items-center rounded text-[var(--dcc-muted)] hover:bg-[var(--dcc-card)] hover:text-[var(--dcc-text)] group-hover:grid"
                          >
                            <MoreHorizontal size={11.5} />
                          </button>
                        </div>
                      </div>
                    );
                  })}
              </section>
            );
          })
        )}
      </div>

      <ThreadContextMenu
        target={ctxMenu}
        onClose={() => setCtxMenu(null)}
        onRename={(id, title) => void renameThread(id, title)}
        onTogglePin={togglePinThread}
        onReference={(th) => void attachThreadRef(th.cuemeshSessionId, th.title)}
        onFork={(id) => void forkThread(id)}
        onStartFresh={(id) => void startFreshSession(id)}
        onArchive={(id) => void archiveThread(id)}
        onDelete={(id) => void deleteThread(id)}
      />

      {/* Orca-style Quiet Update Corner */}
      <QuietUpdateCorner />

      {/* Bottom Quiet Workspace Footer */}
      {showGatewayStrip && (
        <div className="flex shrink-0 items-center justify-between gap-1.5 border-t border-[var(--dcc-divider)] px-2.5 py-2">
          <button
            type="button"
            onClick={() => {
              closeExternalSession();
              setRailView('plugins');
            }}
            title="管理扩展插件与在线创作软件"
            className="flex min-w-0 flex-1 items-center gap-2 rounded-[8px] px-1.5 py-1 text-left text-[11.5px] text-[var(--dcc-secondary)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
          >
            <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] font-mono-tabular text-[10px] font-semibold text-[var(--dcc-text)]">
              {(agentName || 'DB').slice(0, 2).toUpperCase()}
            </span>
            <span className="min-w-0 flex-1 truncate font-medium text-[var(--dcc-text)]">
              空间与设备
            </span>
            <span className="inline-flex shrink-0 items-center gap-1 font-mono-tabular text-[10.5px] text-[var(--dcc-muted)]">
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  instances.length > 0 ? 'bg-[var(--dcc-connected)]' : 'bg-[var(--dcc-pr-ready)]'
                }`}
              />
              {instances.length > 0 ? instances.length : '就绪'}
            </span>
          </button>

          <div className="flex shrink-0 items-center gap-0.5">
            <button
              type="button"
              onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
              title={theme === 'dark' ? '切换浅色外观' : '切换深色外观'}
              aria-label="切换明暗主题"
              className="grid h-7 w-7 shrink-0 place-items-center rounded-[7px] text-[var(--dcc-muted)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
            >
              {theme === 'dark' ? <Sun size={13} /> : <Moon size={13} />}
            </button>
            <button
              type="button"
              data-testid="sidebar-footer-settings-btn"
              onClick={() => {
                closeExternalSession();
                onOpenSettings();
              }}
              title="设置 (Ctrl+,)"
              aria-label="打开设置"
              className="grid h-7 w-7 shrink-0 place-items-center rounded-[7px] text-[var(--dcc-muted)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
            >
              <Settings size={13} />
            </button>
            <SidebarGuidanceHelpButton />
          </div>
        </div>
      )}
    </aside>
  );
}
