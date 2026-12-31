import { BUDDY_NAME } from '../../lib/buddyIdentity';
import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import './conversationHistory.css';
import './workspaceSidebar.css';
import { isDeciding } from '../../lib/approvalDecision';
import { useVirtualWindow } from '../../hooks/useVirtualWindow';
import { ChatIcon, DiffCodeIcon, DownloadsIcon, LayersIcon, MoreIcon, PinIcon, QuestionSparkIcon, ThemeMoonIcon, ThemeSunIcon, TimelineBranchIcon } from '@auroraview/icons/ui';
import {
  AlertCircle,
  AudioLines,
  Bell,
  CalendarClock,
  Check,
  ChevronDown,
  ChevronRight,
  CircleDot,
  Clock3,
  Compass,
  ExternalLink,
  Eye,
  EyeOff,
  FolderPlus,
  GitPullRequest,
  History,
  LayoutGrid,
  Link2,
  Loader2,
  MonitorPlay,
  PanelLeftClose,
  PanelLeftOpen,
  PinOff,
  Plus,
  Search,
  Server,
  Settings,
  SlidersHorizontal,
  Sparkles,
  SquarePen,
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
import { personalSidebar, sidebarNavigation, type SidebarDestination } from '../../config/workspaceModes';
import { SidebarShortcutEditor, shortcutIcons } from './SidebarShortcutEditor';
import { useNavigationLabels } from './navigationLabels';
import { useShallow } from 'zustand/react/shallow';
import { isBusyActivity } from '../../lib/assistantExecution';
import { WorkbenchAvatar, selectPersonalAppearance, selectThreadActivity } from '../../components/WorkbenchAvatar';
import { cuemeshClient } from '../../api/cuemeshClient';
import { PersonalSidebarTabs } from './PersonalSidebarTabs';
import { isProjectThread, SidebarProjects } from './projects/SidebarProjects';
import { isLocalProjectDirectory, subscribeProjectRegistry } from '../../api/projectRegistry';
import { attachPersonalSidebar } from '../../api/manageSidebar';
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
import { isOrphanEmptySideThread, isRawSessionIdTitle } from '../../lib/threadLifecycle';
import { resolveThreadStatusGlyph } from '../../lib/workbenchNavigation';
import { useTimelineSynchronizedAnimations } from '../../lib/animationTimelineSync';
import {
  groupSpacesDccEntries,
  type SpacesDccAppGroup,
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
  resolveThreadPlatformBadge,
  saveProjectAlias,
  type ProjectAliasMap,
} from '../../lib/projectAliases';
import { openExternalUrl } from '../../api/workbenchCommands';
import { resolveExternalProjectName } from '../../lib/externalSessionProject';
import { DESKTOP_OFFICIAL_DOWNLOAD_URL } from '../../config/platformDownloads';
import { executeGuidanceAction } from '../../lib/guidanceActions';
import { getBundledAppVersion } from '../../services/showcaseRegistry';
import { useGuidanceStore } from '../../stores/useGuidanceStore';
import {
  ChecklistProgressRing,
  SidebarOnboardingChecklistCard,
  useDerivedChecklistMilestones,
} from '../../components/guidance/OnboardingChecklistCard';
import type { CueMeshAgentProfile, RailViewId, WorkbenchThread } from '../../types/workbench';

type BotRosterCandidate = Parameters<typeof isUserBotRosterAgent>[0];

export function isUserBotRosterAgent(
  agent: {
    id: string;
    isLead?: boolean;
    role?: string;
    profile?: string;
    type?: string;
    templateId?: string;
    tags?: string[];
  },
  leadAgentId: string,
): boolean {
  return Boolean(
    agent.id === leadAgentId ||
      agent.isLead ||
      agent.role === 'lead' ||
      agent.role === 'specialist' ||
      agent.profile === 'specialist' ||
      agent.type === 'specialist' ||
      agent.templateId ||
      agent.tags?.some((tag) => /user[-_ ]?created|specialist|custom/i.test(tag)),
  );
}

// Bot mode starts empty until a specialist is created: exclude every
// lead-marked agent, not just the currently selected lead id.
export function filterBotRosterAgents<T extends BotRosterCandidate>(
  agents: T[],
  leadAgentId: string,
  workspaceMode: string,
): T[] {
  const users = agents.filter((agent) => isUserBotRosterAgent(agent, leadAgentId));
  if (workspaceMode !== 'grok-bots') return users;
  return users.filter(
    (agent) => agent.id !== leadAgentId && !agent.isLead && agent.role !== 'lead',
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

const museFocus = 'focus-visible:ring-2 focus-visible:ring-[var(--dcc-link)] focus-visible:ring-inset';
const museIconButton = `dcc-sidebar-tool grid shrink-0 place-items-center rounded-lg text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)] ${museFocus}`;

function museRow(active = false) {
  return `dcc-sidebar-row flex w-full min-w-0 shrink-0 items-center whitespace-nowrap rounded-lg text-left transition-colors ${museFocus} ${
    active
      ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
      : 'text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
  }`;
}

function MuseCount({ children }: { children: ReactNode }) {
  return <span className="dcc-sidebar-caption shrink-0 font-mono-tabular text-[var(--dcc-muted)]">{children}</span>;
}

// ChatNavigation mounts the rail and the drawer as different React children.
// Scope the one-shot handoff to that navigation container, never a session or a saved preference.
const pendingEditors = new WeakSet<Element>();

function useSidebarEditor(collapsed = false) {
  const [source, setSource] = useState<'more' | 'footer' | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const footer = useRef<HTMLButtonElement>(null);
  const pending = useRef(false);
  const restore = useRef<typeof source>(null);
  useLayoutEffect(() => {
    if (collapsed) {
      if (source) setSource(null);
      return;
    }
    if (source) return;
    const container = trigger.current?.closest?.('.dcc-chat-navigation');
    if (pending.current || (container && pendingEditors.delete(container))) {
      pending.current = false;
      setSource('more');
    } else if (restore.current) {
      const destination = restore.current === 'footer' ? footer.current ?? trigger.current : trigger.current;
      restore.current = null;
      destination?.focus();
    }
  });
  const close = () => {
    restore.current = source;
    setSource(null);
  };
  const customize = (expand?: () => void) => {
    if (!expand) {
      setSource('more');
      return;
    }
    const container = trigger.current?.closest?.('.dcc-chat-navigation');
    if (container) pendingEditors.add(container);
    else pending.current = true;
    expand();
  };
  return { trigger, footer, source, close, customize, settings: () => setSource('footer') };
}

type SidebarEditor = ReturnType<typeof useSidebarEditor>;

function railBtn(active: boolean) {
  return `dcc-sidebar-rail-button relative grid size-[34px] shrink-0 place-items-center rounded-[9px] transition-colors ${museFocus} ${
    active ? 'bg-[var(--dcc-active)] text-[var(--dcc-text)]'
      : 'text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
  }`;
}

function SidebarNavigation({ editor, studio = false, expand, children }: {
  editor: SidebarEditor;
  studio?: boolean;
  expand?: () => void;
  children?: ReactNode;
}) {
  const nav = useNavigationLabels();
  const menuId = useId();
  const [open, setOpen] = useState(false);
  const [initialFocus, setInitialFocus] = useState<'first' | 'last'>('first');
  const {
    layoutOverrides, railView, personalMemory, personalMemoryGauge, goalsPanelOpen, setGoalsPanelOpen,
    setRailView, automations, gitDiff, openCodeReviewDiffTab, needsYouCount, feedItems,
  } = useWorkbenchStore();
  const { profile, pinned, more } = sidebarNavigation(layoutOverrides, studio);
  const compact = !!expand;
  const closeExternalSession = useExternalSessionsStore(s => s.closeExternalSession);
  const dismiss = () => setOpen(false);
  const finish = () => {
    dismiss();
    editor.trigger.current?.focus({ preventScroll: true });
  };
  const customize = () => {
    dismiss();
    editor.customize(expand);
  };
  const settings = () => {
    closeExternalSession();
    setRailView('settings');
  };
  if (!compact && editor.source) {
    return <SidebarShortcutEditor studio={studio} sections={editor.source === 'footer'} close={editor.close}
      openSettings={() => { requestOpenSettingsTab('external-sessions'); setRailView('settings'); }} />;
  }

  const counts: Partial<Record<SidebarDestination, string | number>> = {
    work: needsYouCount,
    feed: feedItems.length,
    goals: (personalMemory?.autonomy_tasks ?? []).filter(task => task.status !== 'completed').length,
    memory: personalMemoryGauge && `${personalMemoryGauge.lines}/${personalMemoryGauge.max_lines}`,
    automations: automations.length,
  };
  const active = (view: SidebarDestination) => view === 'goals' ? goalsPanelOpen : railView === view;
  const destination = (view: SidebarDestination, inMenu: boolean) => {
    const Icon = shortcutIcons[view];
    const iconOnly = compact && !inMenu;
    const count = counts[view];
    const label = nav[view];
    const id = iconOnly ? 'compact-rail-' + view
      : view === 'work' ? studio ? 'studio-sidebar-work-btn' : 'sidebar-work-nav-btn'
      : studio && (view === 'feed' || view === 'assay') ? 'studio-nav-' + view : 'sidebar-nav-' + view;
    return (
      <button key={view} type="button" role={inMenu ? 'menuitem' : undefined} tabIndex={inMenu ? -1 : undefined}
        data-testid={id} data-sidebar-destination={view}
        title={iconOnly && count ? `${label} · ${count}` : label} aria-label={iconOnly ? label : undefined}
        aria-current={active(view) ? 'page' : undefined}
        className={iconOnly ? railBtn(active(view)) : museRow(active(view))}
        onClick={() => {
          if (inMenu) finish();
          if (view === 'goals') setGoalsPanelOpen(studio || !goalsPanelOpen);
          else if (view === 'work') openCollaboration();
          else { closeExternalSession(); setRailView(view); }
        }}>
        <Icon size={16} strokeWidth={1.7} className="shrink-0" />
        {!iconOnly && <span className="min-w-0 flex-1 truncate">{label}</span>}
        {!!count && (iconOnly
          ? <span className="absolute right-1 top-1 size-1.5 rounded-full bg-[var(--dcc-deferred)]" />
          : <MuseCount>{count}</MuseCount>)}
      </button>
    );
  };

  const highlighted = open || more.some(active);
  const trigger = (
    <button ref={editor.trigger} type="button" data-testid={compact ? 'compact-rail-more' : 'sidebar-more-trigger'}
      title={nav.more} aria-label={nav.more} aria-haspopup="menu"
      aria-expanded={open} aria-controls={open ? menuId : undefined}
      onClick={() => { setInitialFocus('first'); setOpen(!open); }}
      onKeyDown={event => {
        if (['ArrowDown', 'ArrowUp', 'ArrowRight'].includes(event.key)) {
          event.preventDefault();
          setInitialFocus(event.key === 'ArrowUp' ? 'last' : 'first');
          setOpen(true);
        }
      }}
      className={compact ? railBtn(highlighted) : museRow(highlighted)}>
      <MoreIcon decorative size={16} className="shrink-0" />
      {!compact && <>
        <span className="min-w-0 flex-1 truncate">{nav.more}</span>
        <ChevronRight size={13} className="shrink-0 text-[var(--dcc-muted)]" />
      </>}
    </button>
  );
  return (
    <>
      {pinned.map(view => destination(view, false))}
      {children ? <div className="flex min-w-0 items-center gap-1">
        <div className="min-w-0 flex-1">{trigger}</div>{children}
      </div> : trigger}
      <AnchoredPopover id={menuId} role="menu" ariaLabel={nav.more} initialMenuFocus={initialFocus}
        open={open} onClose={dismiss} anchorRef={editor.trigger}
        side="right" offset={16} margin={16} estimatedWidth={224} estimatedHeight={268}
        dataTestId={studio ? 'engineering-more-nav-menu' : 'sidebar-more-popover'}
        className="dcc-scroll-thin w-56 overflow-x-hidden overflow-y-auto rounded-xl border border-[var(--dcc-border-strong)] bg-[var(--dcc-popover)] p-1.5">
        {studio && (
          <button type="button" role="menuitem" tabIndex={-1} data-testid="sidebar-code-review-btn"
            onClick={() => { finish(); openCodeReviewDiffTab(); }} className={museRow()}>
            <DiffCodeIcon decorative size={15} className="shrink-0" />
            <span className="min-w-0 flex-1 truncate">{nav.changes}</span>
            {!!gitDiff?.files?.length && <MuseCount>+${gitDiff.totalAdded} −${gitDiff.totalRemoved}</MuseCount>}
          </button>
        )}
        {more.map(view => destination(view, true))}
        {(studio || profile === 'minimal') && (
          <button type="button" role="menuitem" tabIndex={-1} data-testid={studio ? 'studio-more-settings' : 'sidebar-nav-settings'}
            onClick={() => { finish(); settings(); }} className={museRow()}>
            <Settings size={15} className="shrink-0" />
            <span className="min-w-0 flex-1 truncate">{nav.settings}</span>
          </button>
        )}
        {(more.length > 0 || studio || profile === 'minimal') &&
          <div className="my-1 border-t border-[var(--dcc-divider)]" role="separator" />}
        <button type="button" role="menuitem" tabIndex={-1} data-testid="sidebar-more-customize"
          onClick={customize}
          onKeyDown={event => {
            if (event.key === 'ArrowRight') { event.preventDefault(); customize(); }
          }} className={museRow()}>
          <SlidersHorizontal size={15} className="shrink-0" />
          <span className="min-w-0 flex-1 truncate">{nav.customize}</span>
        </button>
      </AnchoredPopover>
    </>
  );
}

/**
 * Orca-style quiet `?` Help & New Features popover anchored in the sidebar footer.
 * Gives persistent replay access to Onboarding, Micro-Tour, Checklist, What's New, and Official Downloads.
 */
function SidebarGuidanceHelpButton() {
  const nav = useNavigationLabels();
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
        aria-label={nav.help}
        title={`帮助与 v${bundledVersion} 新功能`}
        onClick={() => setOpen((v) => !v)}
        className={`dcc-sidebar-tool relative grid shrink-0 place-items-center rounded-[7px] transition-colors ${
          open
            ? 'bg-[var(--dcc-active)] text-[var(--dcc-text)]'
            : 'text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
        }`}
      >
        <QuestionSparkIcon decorative size={13.5} />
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
          className="dcc-sidebar-help absolute bottom-full right-0 z-50 mb-2 w-[214px] rounded-[12px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-popover)] p-1.5 text-[12px] text-[var(--dcc-secondary)]"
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
        projectName: resolveExternalProjectName(sess.space_name, sess.project_dir),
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
          className="dcc-sidebar-caption flex min-w-0 items-center gap-1 font-medium tracking-[0.02em] text-[var(--dcc-muted)] hover:text-[var(--dcc-secondary)]"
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
              className={`dcc-sidebar-tool grid shrink-0 place-items-center rounded-[7px] transition-colors ${
                sourceFilter === 'all'
                  ? 'bg-[var(--dcc-active)] text-[var(--dcc-text)] ring-1 ring-[var(--dcc-border-strong)]'
                  : 'text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
              }`}
            >
              <LayersIcon decorative size={12.5} />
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
                  className={`dcc-sidebar-tool grid shrink-0 place-items-center rounded-[7px] transition-all ${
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
export function WorkspaceModeSidebar({ collapsed, onToggle, width }: {
  collapsed?: boolean;
  onToggle?: () => void;
  width?: string;
} = {}) {
  useEffect(attachPersonalSidebar, []);
  const {
    workspaceMode,
    layoutOverrides,
    railView,
    sidebarCollapsed: savedCollapsed,
    rightPaneCollapsed,
    dccSetupTargetId,
    setRailView,
    toggleSidebar: toggleSavedSidebar,
    setWorkspaceMode,
  } = useWorkbenchStore();
  const sidebarCollapsed = collapsed ?? savedCollapsed;
  const toggleSidebar = onToggle ?? toggleSavedSidebar;

  // Full-width workspaces (`work` Tasks/PRs & `files` Library), `settings`, `plugins`, and
  // explicit DCC-setup defer to their own full-canvas layouts without a 260px chat sidebar.
  const fullCanvas =
    railView === 'settings' ||
    railView === 'plugins' ||
    railView === 'work' ||
    railView === 'files' ||
    Boolean(dccSetupTargetId);
  const editor = useSidebarEditor(sidebarCollapsed || fullCanvas || workspaceMode !== 'muse');
  if (fullCanvas) return null;

  const effectiveLayout = resolveEffectiveLayoutConfig(workspaceMode, layoutOverrides);
  const sidebar = personalSidebar(layoutOverrides);

  // When collapsed, shrink into a narrow 52-56px icon rail when the separate ActivityRail is not mounted
  // so users keep 1-click navigation while maximizing preview canvas area.
  if (sidebarCollapsed) {
    if (workspaceMode === 'grok-bots') {
      return <GrokBotsMiniRail onExpand={toggleSidebar} />;
    }
    if (workspaceMode === 'muse' && !effectiveLayout.showIconRail) {
      return <MuseCompactRail onExpand={toggleSidebar} sidebar={sidebar} editor={editor} />;
    }
    return null;
  }

  // Auto-slim the expanded sidebar gently while the right split preview pane is open to maximize preview room.
  const effectiveWidthPx = !rightPaneCollapsed
    ? Math.max(198, effectiveLayout.sidebarWidthPx - 28)
    : effectiveLayout.sidebarWidthPx;
  const widthStyle = { width: width ?? `min(${effectiveWidthPx}px, calc(100vw - 56px))` };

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
        onCollapse={toggleSidebar}
        onSelectMode={(mode) => setWorkspaceMode(mode)}
        onOpenSettings={() => setRailView('settings')}
      />
    );
  }

  return (
    <MuseSidebar
      widthStyle={widthStyle}
      sidebar={sidebar}
      editor={editor}
      onCollapse={toggleSidebar}
    />
  );
}

/* ────────────────────────────────────────────────────────────────────────── */
/* 1. MUSE SIDEBAR (`muse.ai` calm personal agent + Spaces + Side Chats)      */
/* ────────────────────────────────────────────────────────────────────────── */

function museSceneLabels(group: SpacesDccAppGroup, untitled: string) {
  const duplicates = new Map<string, number>();
  return group.items.map(({ label, pid }, index) => {
    const cleaned = label
      .replace(/\bpid\s*[:=#]?\s*\d+\b/gi, '')
      .replace(/\(\s*\)|\[\s*\]/g, '')
      .replace(/[\s·|:–—-]+$/, '')
      .trim();
    const name = !cleaned || /^Instance #\d+/.test(cleaned) || cleaned === String(pid)
      ? `${untitled} ${index + 1}`
      : cleaned;
    const count = (duplicates.get(name) ?? 0) + 1;
    duplicates.set(name, count);
    return count === 1 ? name : `${name} (${count})`;
  });
}

function MuseDccGroup({ group }: { group: SpacesDccAppGroup }) {
  const nav = useNavigationLabels();
  const [expanded, setExpanded] = useState(false);
  const openViewport = useWorkbenchStore((s) => s.openDccLiveViewportTab);
  const closeExternalSession = useExternalSessionsStore((s) => s.closeExternalSession);
  const names = museSceneLabels(group, nav.untitledScene);
  return (
    <div data-testid={`spaces-dcc-group-${group.dccApp}`}>
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((value) => !value)}
        title={`${group.displayName} · ${group.items.length}`}
        className={museRow()}
      >
        {expanded ? <ChevronDown size={12} className="shrink-0" /> : <ChevronRight size={12} className="shrink-0" />}
        <DccBrandLogo dccApp={group.dccApp} size={16} className="shrink-0" />
        <span className="min-w-0 flex-1 truncate">{group.displayName}</span>
        <MuseCount>{group.items.length}</MuseCount>
        <span
          title={group.hasConnected ? nav.connected : nav.local}
          className={`size-1.5 shrink-0 rounded-full ${group.hasConnected ? 'bg-[var(--dcc-connected)]' : 'bg-[var(--dcc-deferred)]'}`}
        />
      </button>
      {expanded && (
        <div className="ml-7 border-l border-[var(--dcc-divider)]">
          {group.items.map((child, index) => {
            const title = `${group.displayName} · ${names[index]}`;
            const status = child.connected ? nav.connected : nav.offline;
            return (
              <button
                key={child.id}
                type="button"
                onClick={() => {
                  closeExternalSession();
                  openViewport(child.dccApp, title, child.pid);
                }}
                title={`${title} · ${status}`}
                className={museRow()}
              >
                <span className="min-w-0 flex-1 truncate">{names[index]}</span>
                {child.badge && <MuseCount>{child.badge}</MuseCount>}
                <span
                  role="img"
                  aria-label={status}
                  className={`size-1.5 shrink-0 rounded-full ${child.connected ? 'bg-[var(--dcc-connected)]' : 'bg-[var(--dcc-deferred)]'}`}
                />
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

function MuseSpaces() {
  const nav = useNavigationLabels();
  const [expanded, setExpanded] = useState(false);
  const { instances, runningDccWindows, spacesArtifacts, spacesLoading, refreshSpacesArtifacts, openArtifactTab, setRailView } = useWorkbenchStore();
  const closeExternalSession = useExternalSessionsStore((s) => s.closeExternalSession);
  const groups = useMemo(
    () => expanded ? groupSpacesDccEntries(instances, runningDccWindows) : [],
    [expanded, instances, runningDccWindows],
  );

  return (
    <section aria-label={nav.spaces}>
      <div className="flex items-center">
        <button
          type="button"
          aria-expanded={expanded}
          data-testid="sidebar-spaces-trigger"
          onClick={() => setExpanded((value) => !value)}
          title={nav.spaces}
          className={`dcc-sidebar-row dcc-sidebar-caption flex min-w-0 flex-1 items-center rounded-lg font-medium text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] ${museFocus}`}
        >
          <span className="min-w-0 flex-1 truncate text-left">{nav.spaces}</span>
          {expanded ? <ChevronDown size={13} className="shrink-0" /> : <ChevronRight size={13} className="shrink-0" />}
        </button>
        {expanded && (
          <button
            type="button"
            onClick={() => {
              closeExternalSession();
              void refreshSpacesArtifacts();
              openArtifactTab();
              setRailView('home');
            }}
            title={nav.artifacts}
            aria-label={nav.artifacts}
            className={museIconButton}
          >
            <LayersIcon decorative size={14} />
          </button>
        )}
      </div>
      {expanded && (
        <>
          {groups.map((group) => <MuseDccGroup key={group.dccApp} group={group} />)}
          {spacesArtifacts.map((art) => (
            <button
              key={art.id}
              type="button"
              onClick={() => {
                closeExternalSession();
                setRailView('home');
                openArtifactTab({ artifactId: art.id, title: art.title || 'Space' });
              }}
              title={art.description || art.title}
              className={museRow()}
            >
              <Sparkles size={14} className="shrink-0 text-[var(--dcc-muted)]" />
              <span className="min-w-0 flex-1 truncate">{art.title || art.id.slice(0, 12)}</span>
              <MuseCount>v{art.version ?? 1}</MuseCount>
            </button>
          ))}
          {!groups.length && !spacesArtifacts.length && (
            <button
              type="button"
              onClick={() => {
                closeExternalSession();
                setRailView('home');
                openArtifactTab();
              }}
              className={museRow()}
            >
              <Sparkles size={14} className="shrink-0" />
              <span className="min-w-0 truncate">{spacesLoading ? nav.loading : nav.artifacts}</span>
            </button>
          )}
        </>
      )}
    </section>
  );
}

// Calendar days in the user's timezone, including weeks with a daylight-saving transition.
function localDay(date: Date) {
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000;
}

function groupMuseHistory(threads: WorkbenchThread[], today: number, pinned: string) {
  const groups = new Map<string, WorkbenchThread[]>();
  const sorted = threads
    .map((thread) => ({ thread, date: new Date(thread.updatedAt) }))
    .sort((a, b) => Number(!!b.thread.pinned) - Number(!!a.thread.pinned) ||
      (b.date.getTime() || 0) - (a.date.getTime() || 0));
  for (const { thread, date } of sorted) {
    const days = today - localDay(date);
    const label = thread.pinned ? pinned : days <= 0 ? i18n.t('conversationNav.today')
      : days === 1 ? i18n.t('conversationNav.yesterday')
      : days < 7 ? date.toLocaleDateString(i18n.language, { weekday: 'long' }) : i18n.t('conversationNav.earlier');
    const group = groups.get(label);
    if (group) group.push(thread);
    else groups.set(label, [thread]);
  }
  return groups;
}

function openCollaboration() {
  useExternalSessionsStore.getState().closeExternalSession();
  useWorkbenchStore.getState().setRailView('work');
}

function openMuseThread(threadId: string) {
  useExternalSessionsStore.getState().closeExternalSession();
  const { setRailView, selectThread } = useWorkbenchStore.getState();
  setRailView('home');
  useWorkbenchStore.setState((s) => ({ composerFocusSeq: s.composerFocusSeq + 1 }));
  void selectThread(threadId);
}

const projectActions = {
  onOpenThread: openMuseThread,
  onStart: async (agentId: string, projectDir: string, revision: number) => {
    if (!isLocalProjectDirectory(projectDir)) return null;
    return useWorkbenchStore.getState().createProjectThread(agentId, projectDir, revision);
  },
};

// Assign each session to exactly one renderer. Hidden projects remain ordinary history.
function useSidebarSessions(
  threads: readonly WorkbenchThread[], personalSessionId: string, activeThreadId: string | null,
  groupByProject = true,
) {
  const showProjects = useWorkbenchStore(s =>
    !('showProjects' in s.layoutOverrides) || s.layoutOverrides.showProjects !== false);
  // A connection can change before the replacement roster reaches the store.
  // Protect project chats shown in ordinary history as well as in the project tree.
  const revisionOf = cuemeshClient.projectRegistry.getConnectionRevision;
  const revision = useSyncExternalStore(subscribeProjectRegistry, revisionOf, revisionOf);
  const stale = useWorkbenchStore(s => s.liveRosterRevision !== revision &&
    (s.liveRosterRevision !== undefined || s.cuemeshOnline));
  const current = useMemo(() => threads.filter(thread =>
    !('archived' in thread && thread.archived) && !(stale && thread.projectDir),
  ), [threads, stale]);
  return useMemo(() => {
    const projectThreads: WorkbenchThread[] = [];
    const history: WorkbenchThread[] = [];
    const sessions = new Set<string>();
    for (const thread of current) {
      if (isProjectThread(thread, personalSessionId, activeThreadId)) {
        const session = thread.cuemeshSessionId || thread.id;
        if (sessions.has(session)) continue;
        sessions.add(session);
        if (showProjects) projectThreads.push(thread);
        if (showProjects && groupByProject) continue;
      }
      history.push(thread);
    }
    return { showProjects, projectThreads, history, current, revision, stale };
  }, [current, personalSessionId, activeThreadId, groupByProject, showProjects, revision, stale]);
}

function openMuseApproval(threadId: string, approvalId: string) {
  openMuseThread(threadId);
  if (typeof window === 'undefined') return;
  window.requestAnimationFrame(() => {
    const { railView, activeThreadId } = useWorkbenchStore.getState();
    if (railView !== 'home' || activeThreadId !== threadId) return;
    const cards = document.querySelectorAll<HTMLElement>('#pending-approvals-anchor [data-approval-id]');
    const target = Array.from(cards).find((card) => card.dataset.approvalId === approvalId);
    target?.scrollIntoView({ block: 'nearest' });
  });
}

function startMuseChat() {
  useExternalSessionsStore.getState().closeExternalSession();
  const { setRailView, createNewThread, leadAgentId } = useWorkbenchStore.getState();
  setRailView('home');
  void createNewThread(leadAgentId);
}

function museThreadStatus(thread: WorkbenchThread, busy: boolean, live: boolean, nav: ReturnType<typeof useNavigationLabels>) {
  if (busy) return <BotActivityDots />;
  const status = resolveThreadStatusGlyph(thread, { isBusy: busy, isLiveCall: live });
  if (status === 'error' || status === 'branch-error') {
    return <AlertCircle role="img" size={14} aria-label={i18n.t('personaStatus.failed')} className="text-[var(--dcc-failed)]" />;
  }
  if (live || thread.hasVoice || thread.threadKind === 'voice') {
    return (
      <AudioLines
        role="img"
        aria-label={live ? nav.live : nav.voice}
        size={14}
        className={live ? 'text-[var(--dcc-connected)]' : 'text-[var(--dcc-link)]'}
      />
    );
  }
  if (thread.worktreePath || thread.forkedFrom) return <TimelineBranchIcon title={nav.branch} size={13} />;
  if (thread.pinned) return <PinIcon title={nav.pinned} size={13} />;
  return null;
}

type MuseThreadMenuTarget = ThreadContextMenuTarget & { keyboardTrigger?: HTMLButtonElement };

function useSidebarThreadMenu({ revision, stale }: ReturnType<typeof useSidebarSessions>) {
  const [ctxMenu, setCtxMenu] = useState<MuseThreadMenuTarget | null>(null);
  const sidebarRef = useRef<HTMLElement>(null);
  useLayoutEffect(() => { setCtxMenu(null); }, [revision, stale]);
  useEffect(() => {
    if (ctxMenu?.keyboardTrigger) {
      sidebarRef.current?.querySelector<HTMLElement>('[role="menu"] [role="menuitem"]')?.focus();
    }
  }, [ctxMenu]);
  const closeMenu = () => {
    ctxMenu?.keyboardTrigger?.focus({ preventScroll: true });
    setCtxMenu(null);
  };
  return { ctxMenu, setCtxMenu, sidebarRef, closeMenu };
}

const MuseHistoryRow = memo(function MuseHistoryRow({
  thread, active, busy, live, onMenu, nav,
}: {
  nav: ReturnType<typeof useNavigationLabels>;
  thread: WorkbenchThread;
  active: boolean;
  busy: boolean;
  live: boolean;
  onMenu: (target: MuseThreadMenuTarget) => void;
}) {
  const title = isRawSessionIdTitle(thread.title) ? i18n.t('sidebar.newConversation') : thread.title;
  const time = formatShortThreadTime(thread.updatedAt);
  const prefetch = () => useWorkbenchStore.getState().prefetchThread(thread.id);
  const cancel = () => useWorkbenchStore.getState().cancelPrefetchThread(thread.id);

  return (
    <div
      data-active={active || undefined}
      className="dcc-history-row dcc-history-item dcc-sidebar-history relative flex min-w-0 gap-1 rounded-lg [content-visibility:auto]"
      onContextMenu={(event) => {
        event.preventDefault();
        onMenu({ thread, x: event.clientX, y: event.clientY });
      }}
    >
      <button
        type="button"
        aria-current={active ? 'page' : undefined}
        data-testid="muse-history-thread"
        aria-keyshortcuts="Shift+F10"
        data-session-id={thread.cuemeshSessionId}
        title={time ? `${title} · ${time}` : title}
        className={`dcc-sidebar-item flex min-w-0 flex-1 items-center gap-2 whitespace-nowrap rounded-lg px-2 text-left ${museFocus}`}
        onClick={() => openMuseThread(thread.id)}
        onMouseEnter={prefetch}
        onMouseLeave={cancel}
        onFocus={prefetch}
        onBlur={cancel}
        onKeyDown={(event) => {
          if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
            event.preventDefault();
            const { left, bottom } = event.currentTarget.getBoundingClientRect();
            onMenu({ thread, x: left, y: bottom, keyboardTrigger: event.currentTarget });
          }
        }}
      >
        <span className="min-w-0 flex-1 truncate">{title}</span>
        <span className="dcc-history-status pointer-events-none grid w-4 shrink-0 place-items-center text-[var(--dcc-muted)]">
          {museThreadStatus(thread, busy, live, nav)}
        </span>
      </button>
      <button
        type="button"
        data-testid="muse-history-pin"
        title={thread.pinned ? nav.unpin : nav.pin}
        aria-label={`${thread.pinned ? nav.unpin : nav.pin} · ${title}`}
        className={`dcc-history-pin grid w-[28px] shrink-0 place-items-center rounded-lg text-[var(--dcc-muted)] hover:text-[var(--dcc-text)] [@media(pointer:coarse)]:w-[44px] ${museFocus}`}
        onClick={() => useWorkbenchStore.getState().togglePinThread(thread.id)}
      >
        {thread.pinned ? <PinOff size={13} /> : <PinIcon decorative size={13} />}
      </button>
    </div>
  );
});

const MuseHistory = memo(function MuseHistory({
  personalSessionId, showSideChats, query, onMenu, sessions,
}: {
  sessions: ReturnType<typeof useSidebarSessions>;
  personalSessionId: string;
  showSideChats: boolean;
  query: string;
  onMenu: (target: MuseThreadMenuTarget) => void;
}) {
  const nav = useNavigationLabels();
  const {
    activeThreadId, leadAgentId, railView, pendingApprovalsBySession, resolvingApprovalIds,
  } = useWorkbenchStore(useShallow((s) => ({
    activeThreadId: s.activeThreadId,
    leadAgentId: s.leadAgentId,
    railView: s.railView,
    pendingApprovalsBySession: s.pendingApprovalsBySession,
    resolvingApprovalIds: s.resolvingApprovalIds,
  })));
  const external = useExternalSessionsStore((s) => s.activeSession);
  const livePhase = useLiveCallStore((s) => s.phase);
  const liveSessionId = useLiveCallStore((s) => s.activeSessionId);
  const busy = useBusyThreads();
  const [now, setNow] = useState(Date.now);
  const today = localDay(new Date(now));
  const { showProjects, projectThreads, history, current } = sessions;
  const groups = useMemo(() => {
    if (!showSideChats) return new Map<string, WorkbenchThread[]>();
    const search = query.trim().toLocaleLowerCase();
    const chats = history.filter((thread) =>
      thread.id !== personalSessionId &&
      !isOrphanEmptySideThread(thread, activeThreadId) &&
      (!search || thread.title?.toLocaleLowerCase().includes(search)),
    );
    return groupMuseHistory(chats, today, nav.pinned);
  }, [history, activeThreadId, personalSessionId, query, today, showSideChats, nav]);

  // Only actionable requests from the personal agent belong above history.
  const approvals = useMemo(() => {
    const time = Date.now();
    const seen = new Set<string>();
    return current.flatMap((thread) => {
      if (thread.isDraft || thread.agentId !== leadAgentId) return [];
      const session = thread.cuemeshSessionId;
      const pending = pendingApprovalsBySession[session];
      if (!Array.isArray(pending) || seen.has(session)) return [];
      seen.add(session);
      return pending
        .filter((approval) => approval.session_id === session && approval.approval_id &&
          !isDeciding(resolvingApprovalIds, approval) &&
          !(approval.expires_at && Date.parse(approval.expires_at) <= time))
        .map((approval) => ({ thread, approval }));
    });
  }, [current, leadAgentId, pendingApprovalsBySession, resolvingApprovalIds, now]);

  // Wake only at a calendar boundary or when the next outstanding request expires.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const midnight = new Date(now);
    let next = midnight.setHours(24, 0, 0, 0);
    for (const { approval } of approvals) {
      const expires = Date.parse(approval.expires_at ?? '');
      if (Number.isFinite(expires)) next = Math.min(next, expires);
    }
    const timer = window.setTimeout(() => setNow(Date.now()), Math.max(1, next - Date.now()));
    return () => window.clearTimeout(timer);
  }, [now, approvals]);

  const heading = 'dcc-sidebar-caption flex min-h-[24px] items-center px-2 font-medium text-[var(--dcc-muted)]';
  const renderThread = (thread: WorkbenchThread) => (
    <MuseHistoryRow
      key={thread.id}
      nav={nav}
      thread={thread}
      active={railView === 'home' && !external && activeThreadId === thread.id}
      busy={busy.has(thread.id)}
      live={isLiveCallActive(livePhase) && liveSessionId === thread.cuemeshSessionId}
      onMenu={onMenu}
    />
  );
  return (
    <>
      {approvals.length > 0 && (
        <section aria-label={i18n.t('conversationNav.priority')} data-testid="muse-priorities">
          <h3 className={heading}>{i18n.t('conversationNav.priority')}</h3>
          {approvals.map(({ thread, approval }) => (
            <button
              key={`${approval.session_id}:${approval.approval_id}`}
              type="button"
              className={museRow()}
              onClick={() => openMuseApproval(thread.id, approval.approval_id)}
              title={`${isRawSessionIdTitle(thread.title) ? i18n.t('sidebar.newConversation') : thread.title} · ${approval.title}`}
            >
              <span className="min-w-0 flex-1 truncate">{approval.title || thread.title}</span>
              <Clock3 role="img" aria-label={nav.waiting} size={13} className="shrink-0 text-[var(--dcc-deferred)]" />
            </button>
          ))}
        </section>
      )}
      {showProjects && (
        <SidebarProjects {...projectActions} mode="muse" registry={cuemeshClient.projectRegistry}
          threads={projectThreads} query={query} renderThread={renderThread} />
      )}
      {showSideChats && (
        <section aria-label={nav.chats} data-testid="muse-history" className="space-y-2 pt-1">
          {Array.from(groups, ([label, items]) => (
            <section key={label} aria-label={label}>
              <h3 className={heading}>{label}</h3>
              {items.map(renderThread)}
            </section>
          ))}
          {groups.size === 0 && projectThreads.length === 0 && (
            <div className="dcc-sidebar-caption px-2 py-2 text-[var(--dcc-muted)]">
              {query ? i18n.t('conversationNav.noMatch') : nav.noChats}
            </div>
          )}
        </section>
      )}
    </>
  );
});

// Keep scrolling out of React's render loop, including during thumb drags.
function useHistoryScroll() {
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return (event: React.UIEvent<HTMLDivElement>) => {
    const list = event.currentTarget;
    if (!list.hasAttribute('data-scrolling')) list.setAttribute('data-scrolling', '');
    clearTimeout(timer.current);
    timer.current = setTimeout(() => list.removeAttribute('data-scrolling'), 700);
  };
}

function MuseSidebar({ widthStyle, sidebar, onCollapse, editor }: {
  editor: SidebarEditor;
  widthStyle: { width: string };
  sidebar: ReturnType<typeof personalSidebar>;
  onCollapse: () => void;
}) {
  const { showSpacesShelf, showSideChats, showExternalSessions, showDccGatewayStrip: showGatewayStrip } = sidebar;
  const nav = useNavigationLabels();
  const {
    railView, theme, runtimeConfig, personalMemory, cuemeshAgents, leadAgentId, threads,
    activeThreadId, instances, setTheme, setRailView, togglePinThread,
    renameThread, deleteThread, archiveThread, forkThread, startFreshSession, attachThreadRef, setAgentProfileOpen,
  } = useWorkbenchStore();
  const onHistoryScroll = useHistoryScroll();
  const [query, setQuery] = useState<string | null>(null);
  const searchTrigger = useRef<HTMLButtonElement>(null);
  const activeExternalSession = useExternalSessionsStore((s) => s.activeSession);
  const closeExternalSession = useExternalSessionsStore((s) => s.closeExternalSession);
  const agentName = resolveAgentDisplayName({ runtimeConfig, personalMemory, cuemeshAgents, leadAgentId });
  const personalSessionId = useMemo(
    () => resolvePersonalSessionId(threads, leadAgentId),
    [threads, leadAgentId],
  );
  const sessions = useSidebarSessions(threads, personalSessionId, activeThreadId);
  const { ctxMenu, setCtxMenu, sidebarRef, closeMenu } = useSidebarThreadMenu(sessions);
  const personalBusy = useWorkbenchStore((s) => {
    const personal = s.threads.find((thread) => thread.id === personalSessionId);
    return personal?.running && isBusyActivity(selectThreadActivity(s, personal));
  });
  const isPersonalSelected = railView === 'home' && !activeExternalSession &&
    (!activeThreadId || activeThreadId === personalSessionId);
  const connected = instances.filter((instance) => instance.online !== false).length;
  const navigate = (view: RailViewId) => {
    closeExternalSession();
    setRailView(view);
  };
  const closeSearch = () => {
    setQuery(null);
    searchTrigger.current?.focus();
  };

  return (
    <aside
      ref={sidebarRef}
      style={widthStyle}
      data-testid="muse-sidebar"
      aria-label={nav.assistant}
      className="dcc-sidebar-pane flex h-full shrink-0 select-none flex-col border-r border-[var(--dcc-divider)] bg-[var(--dcc-sidebar)]"
    >
      <div className="dcc-sidebar-header flex shrink-0 items-center">
        <button
          type="button"
          onClick={() => setAgentProfileOpen(true)}
          data-testid="sidebar-profile"
          title={`${nav.profile} · ${agentName}`}
          aria-label={`${nav.profile} · ${agentName}`}
          className={`dcc-sidebar-identity flex min-w-0 flex-1 items-center whitespace-nowrap rounded-lg hover:bg-[var(--dcc-hover)] ${museFocus}`}
        >
          <span className="grid size-[26px] shrink-0 place-items-center rounded-full bg-[var(--dcc-card)]">
            <WorkbenchAvatar size={24} animate />
          </span>
          <span className="dcc-sidebar-label min-w-0 flex-1 truncate text-left font-medium text-[var(--dcc-text)]" title={agentName || BUDDY_NAME}>{agentName || BUDDY_NAME}</span>
          <ChevronDown size={13} className="dcc-sidebar-profile-chevron shrink-0 text-[var(--dcc-muted)]" />
        </button>
        <button
          type="button"
          data-testid="sidebar-main-chat"
          onClick={() => openMuseThread(personalSessionId)}
          title={nav.mainChat}
          aria-label={nav.mainChat}
          aria-current={isPersonalSelected ? 'page' : undefined}
          className={`relative ${museIconButton} ${isPersonalSelected ? 'bg-[var(--dcc-active)]' : ''}`}
        >
          <ChatIcon decorative size={15} />
          {personalBusy && <span role="img" aria-label={i18n.t('sidebar.running')} className="absolute right-1 top-1 size-1.5 rounded-full bg-[var(--dcc-running)]" />}
        </button>
        {showSideChats && (
          <button
            type="button"
            ref={searchTrigger}
            title={nav.search}
            data-testid="sidebar-chat-search"
            aria-label={nav.search}
            aria-expanded={query !== null}
            onClick={() => setQuery(query === null ? '' : null)}
            className={museIconButton}
          >
            <Search size={15} />
          </button>
        )}
        <button
          type="button"
          data-sidebar-toggle
          onClick={onCollapse}
          title={`${nav.collapse} (Ctrl+B)`}
          aria-label={nav.collapse}
          className={museIconButton}
        >
          <PanelLeftClose size={15} />
        </button>
      </div>

      <nav aria-label={nav.assistant} className="dcc-sidebar-inset dcc-sidebar-navigation dcc-scroll-thin">
        <button type="button" data-testid="sidebar-new-chat" title={nav.newChat} onClick={startMuseChat} className={museRow()}>
          <SquarePen size={16} strokeWidth={1.7} className="shrink-0" />
          <span className="min-w-0 flex-1 truncate">{nav.newChat}</span>
        </button>
        <SidebarNavigation editor={editor} />
      </nav>

      {showSideChats && query !== null && (
        <div className="mx-2 my-1 flex items-center rounded-lg bg-[var(--dcc-card)] px-1.5 focus-within:ring-2 focus-within:ring-[var(--dcc-link)]">
          <input
            autoFocus
            data-testid="sidebar-chat-query"
            aria-label={nav.search}
            placeholder={nav.search}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
                event.stopPropagation();
                closeSearch();
              }
            }}
            className="dcc-sidebar-action dcc-sidebar-label min-h-[30px] min-w-0 flex-1 bg-transparent text-[var(--dcc-text)]"
          />
          <button type="button" title={nav.closeSearch} aria-label={nav.closeSearch} onClick={closeSearch} className={museIconButton}>
            <X size={14} />
          </button>
        </div>
      )}

      <div data-testid="muse-sidebar-scroll" onScroll={onHistoryScroll}
        className="dcc-history-scroll min-h-0 flex-1 overflow-y-auto pb-2 pl-2">
        <PersonalSidebarTabs onThread={openMuseThread} onApproval={openMuseApproval} />
        {!sidebar.minimal && <SidebarOnboardingChecklistCard />}
        {showExternalSessions && <UnifiedExternalTimeline onOpened={() => setRailView('home')} />}
        {showSpacesShelf && <MuseSpaces />}
        <MuseHistory
          sessions={sessions}
          personalSessionId={personalSessionId}
          showSideChats={showSideChats}
          query={query ?? ''}
          onMenu={setCtxMenu}
        />
      </div>

      <ThreadContextMenu
        target={ctxMenu}
        onClose={closeMenu}
        onRename={(id, title) => void renameThread(id, title)}
        onTogglePin={togglePinThread}
        onReference={(th) => void attachThreadRef(th.cuemeshSessionId, th.title)}
        onFork={(id) => void forkThread(id)}
        onStartFresh={(id) => void startFreshSession(id)}
        onArchive={(id) => void archiveThread(id)}
        onDelete={(id) => void deleteThread(id)}
      />

      {sidebar.showUtilities && <QuietUpdateCorner expanded />}
      {(showGatewayStrip || sidebar.showUtilities) && <div className="dcc-sidebar-inset flex min-h-[44px] shrink-0 items-center gap-0.5 border-t border-[var(--dcc-divider)]">
        {showGatewayStrip ? (
          <button
            type="button"
            onClick={() => navigate('files')}
            title={`${nav.devices} · v${getBundledAppVersion()}`}
            aria-label={`${nav.devices} · ${nav.connected} ${connected}`}
            className={`dcc-sidebar-caption dcc-sidebar-action flex min-h-[24px] min-w-0 flex-1 items-center gap-1 rounded-lg px-1 text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] ${museFocus}`}
          >
            <span className={`size-1.5 shrink-0 rounded-full ${connected ? 'bg-[var(--dcc-connected)]' : 'bg-[var(--dcc-muted)]'}`} />
            <span className="min-w-0 truncate">{connected ? `${nav.connected} ${connected}` : nav.devices}</span>
          </button>
        ) : (
          <span className="dcc-sidebar-caption min-w-0 flex-1 truncate px-1.5 text-[var(--dcc-muted)]" title={getBundledAppVersion()}>v{getBundledAppVersion()}</span>
        )}
        {sidebar.showUtilities && <>
        <button type="button" ref={editor.footer} data-testid="sidebar-customize-trigger"
          title={nav.customize} aria-label={nav.customize} aria-expanded={!!editor.source}
          className={`${museIconButton} [@media(pointer:coarse)]:hidden`}
          onClick={editor.source ? editor.close : editor.settings}>
          <SlidersHorizontal size={14} />
        </button>
        <button
          type="button"
          data-testid="sidebar-footer-settings-btn"
          onClick={() => navigate('settings')}
          title={nav.settings}
          aria-label={nav.settings}
          className={museIconButton}
        >
          <Settings size={15} />
        </button>
        <button
          type="button"
          onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
          title={theme === 'dark' ? nav.light : nav.dark}
          aria-label={theme === 'dark' ? nav.light : nav.dark}
          className={museIconButton}
        >
          {theme === 'dark' ? <ThemeSunIcon decorative size={15} /> : <ThemeMoonIcon decorative size={15} />}
        </button>
        <SidebarGuidanceHelpButton />
        </>}
      </div>}
    </aside>
  );
}

/**
 * Slim 52px narrow-edge rail for collapsed Muse / Personal Agent workspaces,
 * maximizing right-pane DCC preview and conversation canvas space while keeping
 * one-click access to personal chat, live DCC viewport, feed, and expand.
 */
function MuseCompactRail({ onExpand, sidebar, editor }: {
  onExpand: () => void;
  sidebar: ReturnType<typeof personalSidebar>;
  editor: SidebarEditor;
}) {
  const nav = useNavigationLabels();
  const {
    railView,
    theme,
    activeThreadId,
    leadAgentId,
    threads,
    instances,
    runningDccWindows,
    setTheme,
    setRailView,
    openDccLiveViewportTab,
  } = useWorkbenchStore();

  const closeExternalSession = useExternalSessionsStore((s) => s.closeExternalSession);
  const navigate = (view: RailViewId) => {
    closeExternalSession();
    setRailView(view);
  };
  const personalSessionId = useMemo(
    () => resolvePersonalSessionId(threads, leadAgentId),
    [threads, leadAgentId],
  );
  const hasOnlineDcc = instances.some((i) => i.online);

  return (
    <aside
      aria-label={nav.assistant}
      data-testid="muse-compact-rail"
      className="dcc-scroll-none flex h-full w-[52px] shrink-0 flex-col items-center justify-between overflow-x-hidden overflow-y-auto border-r border-[var(--dcc-divider)] bg-[var(--dcc-sidebar)] py-2.5 select-none"
    >
      <div className="flex shrink-0 flex-col items-center gap-1.5">
        <button
          type="button"
          data-sidebar-toggle="avatar"
          onClick={onExpand}
          title={`${BUDDY_NAME} · ${nav.expand}`}
          data-testid="compact-rail-avatar"
          aria-label={`${BUDDY_NAME} · ${nav.expand}`}
          className={`dcc-sidebar-rail-button relative grid size-[38px] shrink-0 place-items-center rounded-[10px] transition-colors ${museFocus} ${
            railView === 'home'
              ? 'bg-[var(--dcc-active)] ring-1 ring-[var(--dcc-border-strong)]'
              : 'hover:bg-[var(--dcc-hover)]'
          }`}
        >
          <WorkbenchAvatar size={32} animate />
        </button>

        <button
          type="button"
          data-sidebar-toggle
          onClick={onExpand}
          title={`${nav.expand} (Ctrl+B)`}
          aria-label={nav.expand}
          className={railBtn(false)}
        >
          <PanelLeftOpen size={15} />
        </button>

        <button type="button" data-testid="compact-rail-main-chat" title={nav.mainChat}
          aria-label={nav.mainChat} className={railBtn(railView === 'home' && activeThreadId === personalSessionId)}
          onClick={() => openMuseThread(personalSessionId)}>
          <ChatIcon decorative size={16} />
        </button>

        <button
          type="button"
          onClick={startMuseChat}
          title={nav.newChat}
          data-testid="compact-rail-new-chat"
          aria-label={nav.newChat}
          className={railBtn(false)}
        >
          <SquarePen size={16} strokeWidth={1.7} />
        </button>

        <SidebarNavigation editor={editor} expand={onExpand} />

        {sidebar.showDccGatewayStrip && (instances.length > 0 || runningDccWindows.length > 0) && <button
          type="button"
          data-testid="compact-rail-dcc-viewport"
          onClick={() => {
            const groups = groupSpacesDccEntries(instances, runningDccWindows);
            const [group] = groups;
            if (groups.length !== 1 || group.items.length !== 1) {
              navigate('files');
              return;
            }
            const item = group.items.find((child) => child.connected) ?? group.items[0];
            const name = museSceneLabels(group, nav.untitledScene)[group.items.indexOf(item)];
            closeExternalSession();
            openDccLiveViewportTab(item.dccApp, `${group.displayName} · ${name}`, item.pid);
          }}
          title={instances.length || runningDccWindows.length ? nav.viewport : nav.devices}
          aria-label={instances.length || runningDccWindows.length ? nav.viewport : nav.devices}
          className={railBtn(false)}
        >
          <MonitorPlay size={15.5} />
          {hasOnlineDcc && (
            <span className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-[var(--dcc-connected)]" />
          )}
        </button>}
      </div>

      {sidebar.showUtilities && <div className="flex shrink-0 flex-col items-center gap-1.5 border-t border-[var(--dcc-divider)] pt-2">
        <button
          type="button"
          onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
          title={theme === 'dark' ? nav.light : nav.dark}
          aria-label={theme === 'dark' ? nav.light : nav.dark}
          className={railBtn(false)}
        >
          {theme === 'dark' ? <ThemeSunIcon decorative size={14.5} /> : <ThemeMoonIcon decorative size={14.5} />}
        </button>
        <QuietUpdateCorner />
        <button
          type="button"
          onClick={() => navigate('settings')}
          title={`${nav.settings} (Ctrl+,)`}
          data-testid="compact-rail-settings"
          aria-label={nav.settings}
          className={railBtn(railView === 'settings')}
        >
          <Settings size={14.5} />
        </button>
      </div>}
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
    workspaceMode,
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
    activeThreadId,
  } = useWorkbenchStore();
  const { showProjects, projectThreads } = useSidebarSessions(
    threads, resolvePersonalSessionId(threads, leadAgentId), activeThreadId,
  );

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

  // Bot mode starts with an empty roster. The personal lead belongs to Muse and
  // should enter this shelf only after a specialist Bot is created.
  const roster = useMemo<CueMeshAgentProfile[]>(() => {
    if (cuemeshAgents.length > 0) {
      const users = filterBotRosterAgents(cuemeshAgents, leadAgentId, workspaceMode);
      return users.map((a) =>
        a.id === leadAgentId ? { ...a, name: leadName || a.name } : a,
      );
    }
    if (workspaceMode === 'grok-bots') return [];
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
  }, [cuemeshAgents, leadAgentId, leadName, skin, cuemeshOnline, runtimeConfig?.backend, workspaceMode]);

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
              <MoreIcon decorative size={13.5} />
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
              {isPinned ? <PinOff size={12.5} /> : <PinIcon decorative size={12.5} />}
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
                      <span className="text-[10px] text-[var(--dcc-connected)]">●</span>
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
            data-sidebar-toggle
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
          <div className="flex h-[30px] min-w-0 items-center gap-2 rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] pl-2.5 focus-within:border-[var(--dcc-border-strong)]">
            <Search
              size={12}
              className="pointer-events-none shrink-0 text-[var(--dcc-muted)]"
            />
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="筛选 Bot 名称或职责…"
              className="h-full min-w-0 flex-1 bg-transparent pr-1 text-[12px] text-[var(--dcc-text)]"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                aria-label="清除搜索" className="grid h-7 w-7 shrink-0 place-items-center whitespace-nowrap rounded-[6px] text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]"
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
        className="dcc-scroll-thin min-h-0 min-w-0 flex-1 space-y-4 overflow-x-hidden overflow-y-auto px-2 py-2.5"
      >
        <SidebarOnboardingChecklistCard />

        {/* Pinned Bots */}
        {pinnedBots.length > 0 && (
          <section className="space-y-0.5">
            <div className="flex items-center gap-1 px-2 pb-0.5 text-[10.5px] font-medium text-[var(--dcc-muted)]">
              <PinIcon decorative size={10} />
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
                  <span className="max-w-16 truncate font-mono-tabular text-[9.5px] opacity-75">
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

          <div className="grid grid-cols-2 gap-1 pt-1">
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
        {showProjects && (
          <SidebarProjects {...projectActions} mode="grok-bots" registry={cuemeshClient.projectRegistry}
            threads={projectThreads} />
        )}
        <PersonalSidebarTabs onThread={openMuseThread} onApproval={openMuseApproval} />
      </div>

      {/* Bottom-Left Account & Global Settings Bar */}
      <QuietUpdateCorner expanded />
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
          {theme === 'dark' ? <ThemeSunIcon decorative size={13.5} /> : <ThemeMoonIcon decorative size={13.5} />}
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
  const nav = useNavigationLabels();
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
      <div className="dcc-scroll-none flex min-h-0 flex-1 flex-col items-center gap-2 overflow-x-hidden overflow-y-auto px-1">
        {visibleBots.map((bot, idx) => {
          const active = railView === 'home' && activeAgentId === bot.id;
          const running = runningByAgent.has(bot.id);
          const emblem = resolveBotEmblemStyle(bot.id, idx);
          return (
            <button
              key={bot.id}
              type="button"
              onClick={bot.id === leadAgentId ? onExpand : () => {
                setRailView('home');
                void selectAgent(bot.id);
              }}
              title={bot.id === leadAgentId ? `${bot.name} · ${nav.expand}` : bot.name}
              aria-label={bot.id === leadAgentId ? `${bot.name} · ${nav.expand}` : bot.name}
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
        <QuietUpdateCorner />
        <button
          type="button"
          data-sidebar-toggle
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
  onCollapse,
  onSelectMode,
  onOpenSettings,
}: {
  widthStyle: { width: string };
  showGatewayStrip: boolean;
  showExternalSessions: boolean;
  onCollapse: () => void;
  onSelectMode: (mode: WorkspaceModeId) => void;
  onOpenSettings: () => void;
}) {
  const nav = useNavigationLabels();
  const newChatLabel = i18n.isInitialized ? i18n.t('sidebar.newConversation') : '新聊天';
  const onHistoryScroll = useHistoryScroll();
  const editor = useSidebarEditor();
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
    openDccLiveViewportTab,
    theme,
    setTheme,
  } = workbench;

  const livePhase = useLiveCallStore((s) => s.phase);
  const liveSessionId = useLiveCallStore((s) => s.activeSessionId);
  const activeExternalSession = useExternalSessionsStore((s) => s.activeSession);
  const closeExternalSession = useExternalSessionsStore((s) => s.closeExternalSession);

  const [modeMenuOpen, setModeMenuOpen] = useState(false);
  const modeMenuBtnRef = useRef<HTMLButtonElement | null>(null);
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

  useOverlayOcclusion(modeMenuOpen || filterMenuOpen);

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
      return true;
    });
  }, [
    threads,
    activeThreadId,
    priorityOnly,
    showPersonalDispatched,
    onlyScheduled,
    voiceFilter,
    livePhase,
    liveSessionId,
    personalSessionId,
  ]);

  const sessions = useSidebarSessions(
    filteredThreads, personalSessionId, activeThreadId, groupBy === 'project',
  );
  const { showProjects, projectThreads, history } = sessions;
  const { ctxMenu, setCtxMenu, sidebarRef, closeMenu } = useSidebarThreadMenu(sessions);
  const groupedThreads = useMemo(() => {
    const q = sidebarQuery.trim().toLowerCase();
    const ordered = history.filter(thread => !q || thread.title.toLowerCase().includes(q) ||
      (isLocalProjectDirectory(thread.projectDir) && thread.projectDir.toLowerCase().includes(q)));
    ordered.sort((a, b) =>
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
    const buckets: Array<{ key: string; label: string; threads: typeof ordered }> = [];
    if (pinned.length) buckets.push({ key: 'pinned', label: nav.pinned, threads: pinned });
    if (rest.length) buckets.push({ key: 'proj:__general__', label: nav.chats, threads: rest });
    return buckets;
  }, [history, sidebarQuery, groupBy, sortBy, livePhase, liveSessionId, personalSessionId, showPrioritySection, nav]);

  function renderThread(th: WorkbenchThread, isProjectGroup: boolean) {
    const title = isRawSessionIdTitle(th.title) ? i18n.t('sidebar.newConversation') : th.title;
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
        data-project-chat={isProjectGroup || undefined}
        data-active={active || undefined}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setCtxMenu({ thread: th, x: e.clientX, y: e.clientY });
        }}
        className={`dcc-history-item dcc-sidebar-history dcc-sidebar-item group flex min-w-0 items-center gap-1.5 rounded-lg px-2 py-1 transition-colors ${
          active
            ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
            : 'text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
        }`}
      >
        <button
          type="button"
          onClick={() => openMuseThread(th.id)}
          aria-keyshortcuts="Shift+F10"
          onKeyDown={event => {
            if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
            event.preventDefault();
            event.stopPropagation();
            const rect = event.currentTarget.getBoundingClientRect();
            setCtxMenu({ thread: th, x: rect.left, y: rect.bottom, keyboardTrigger: event.currentTarget });
          }}
          onMouseEnter={() => prefetchThread(th.id)}
          onFocus={() => prefetchThread(th.id)}
          onMouseLeave={() => cancelPrefetchThread(th.id)}
          onBlur={() => cancelPrefetchThread(th.id)}
          title={title}
          aria-current={active ? 'page' : undefined}
          className={`flex min-w-0 flex-1 items-center gap-2 rounded-md text-left ${museFocus}`}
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
              className="grid size-[16px] shrink-0 place-items-center rounded-[4px] bg-[var(--dcc-active)] font-mono-tabular text-[10px] font-semibold leading-none text-[var(--dcc-text)]"
            >
              {platformBadge.short}
            </span>
          ) : th.createdByPersonal ? (
            <Sparkles
              size={11.5}
              className="shrink-0 text-[var(--dcc-link)]"
            />
          ) : null}
          <span className="min-w-0 flex-1 truncate" dir="auto">{title}</span>
          {isProjectGroup && th.pinned && <PinIcon size={12} title={nav.pinned} className="shrink-0" />}
        </button>

        <div className="dcc-sidebar-thread-actions flex shrink-0 items-center gap-1">
          {isBranch && (
            <span
              title={
                isLocalProjectDirectory(th.worktreePath)
                  ? `Worktree · ${th.worktreePath}`
                  : nav.branch
              }
              className="inline-flex shrink-0 items-center text-[var(--dcc-link)] group-hover:hidden group-focus-within:hidden [@media(pointer:coarse)]:hidden"
            >
              <TimelineBranchIcon decorative size={11.5} />
            </span>
          )}
          {statusGlyph === 'error' && (
            <AlertCircle
              size={13}
              aria-label="需要关注或上次执行失败"
              className="shrink-0 text-[var(--dcc-failed)]"
            />
          )}
          {statusGlyph === 'branch-error' && (
            <span
              aria-label="分支线程失败"
              className="inline-flex shrink-0 items-center text-[var(--dcc-failed)]"
            >
              <TimelineBranchIcon decorative size={12} />
            </span>
          )}
          {statusGlyph === 'branch-done' && (
            <span
              aria-label="分支线程已完成"
              className="inline-flex shrink-0 items-center gap-0.5 text-[var(--dcc-connected)] group-hover:hidden group-focus-within:hidden [@media(pointer:coarse)]:hidden"
            >
              <Check size={11.5} />
            </span>
          )}
          {statusGlyph === 'done' && (
            <Check
              size={11.5}
              aria-label="已完成"
              className="shrink-0 text-[var(--dcc-connected)] opacity-75 group-hover:hidden group-focus-within:hidden [@media(pointer:coarse)]:hidden"
            />
          )}
          {isLiveNow && (
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--dcc-connected)] group-hover:hidden group-focus-within:hidden [@media(pointer:coarse)]:hidden" />
          )}
          {!isLiveNow && isVoice && (
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--dcc-brand-cyan)] group-hover:hidden group-focus-within:hidden [@media(pointer:coarse)]:hidden" />
          )}
          {timeLabel && statusGlyph !== 'error' && (
            <span className="font-mono-tabular text-[10px] text-[var(--dcc-muted)] group-hover:hidden group-focus-within:hidden [@media(pointer:coarse)]:hidden">
              {timeLabel}
            </span>
          )}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              void attachThreadRef(th.cuemeshSessionId, title);
            }}
            title={i18n.t('threadMenu.reference')}
            className="hidden h-5 w-5 place-items-center rounded text-[var(--dcc-muted)] hover:bg-[var(--dcc-card)] hover:text-[var(--dcc-text)] group-hover:grid group-focus-within:grid [@media(pointer:coarse)]:grid"
          >
            <History size={11} />
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              togglePinThread(th.id);
            }}
            title={th.pinned ? nav.unpin : nav.pin}
            className="hidden h-5 w-5 place-items-center rounded text-[var(--dcc-muted)] hover:bg-[var(--dcc-card)] hover:text-[var(--dcc-text)] group-hover:grid group-focus-within:grid [@media(pointer:coarse)]:grid"
          >
            {th.pinned ? <PinOff size={11} /> : <PinIcon decorative size={11} />}
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              const rect = e.currentTarget.getBoundingClientRect();
              setCtxMenu({ thread: th, x: Math.max(8, rect.right - 180), y: rect.bottom + 4,
                keyboardTrigger: e.detail === 0 ? e.currentTarget : undefined });
            }}
            title={nav.more}
            aria-label={`${nav.more} · ${title}`}
            aria-haspopup="menu"
            className="hidden h-5 w-5 place-items-center rounded text-[var(--dcc-muted)] hover:bg-[var(--dcc-card)] hover:text-[var(--dcc-text)] group-hover:grid group-focus-within:grid [@media(pointer:coarse)]:grid"
          >
            <MoreIcon decorative size={11.5} />
          </button>
        </div>
      </div>
    );
  }

  return (
    <aside
      ref={sidebarRef}
      style={widthStyle}
      aria-label="DCC Buddy Threads Sidebar"
      className="dcc-sidebar-pane flex h-full shrink-0 flex-col border-r border-[var(--dcc-divider)] bg-[var(--dcc-sidebar)] select-none"
    >
      {/* Workspace menu and filters */}
      <div className="dcc-sidebar-header relative flex shrink-0 items-center justify-between">
        <button
          ref={modeMenuBtnRef}
          type="button"
          onClick={() => setModeMenuOpen((v) => !v)}
          title="研发工作台"
          aria-expanded={modeMenuOpen}
          className="dcc-sidebar-identity dcc-sidebar-label inline-flex min-w-0 items-center whitespace-nowrap rounded-[8px] font-semibold text-[var(--dcc-text)] transition-colors hover:bg-[var(--dcc-hover)]"
        >
          <span className="min-w-0 flex-1 truncate">研发工作台</span>
          <ChevronDown size={13} className="shrink-0 text-[var(--dcc-muted)]" />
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

        <div className="dcc-sidebar-controls relative flex shrink-0 items-center">
          <button
            ref={filterMenuBtnRef}
            type="button"
            onClick={() => setFilterMenuOpen((v) => !v)}
            title="分组与排序 (Group By / Sort By)"
            aria-expanded={filterMenuOpen}
            className={`dcc-sidebar-tool grid shrink-0 place-items-center rounded-[8px] transition-colors ${
              filterMenuOpen || priorityOnly || groupBy !== 'time'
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
                  aria-pressed={item.checked}
                  title={item.label}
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
            data-testid="studio-priority-toggle"
            aria-pressed={priorityOnly}
            className={`dcc-sidebar-tool dcc-sidebar-priority grid shrink-0 place-items-center rounded-full transition-colors ${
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
            aria-label={nav.search}
            className={`dcc-sidebar-tool grid shrink-0 place-items-center rounded-[8px] transition-colors ${
              searchOpen || sidebarQuery
                ? 'bg-[var(--dcc-active)] text-[var(--dcc-text)]'
                : 'text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
            }`}
          >
            <Search size={13.5} />
          </button>

          <button
            type="button"
            data-sidebar-toggle
            onClick={onCollapse}
            title="收起会话侧栏 (Ctrl+B)"
            aria-label={nav.collapse}
            className={museIconButton}
          >
            <PanelLeftClose size={14} />
          </button>
        </div>
      </div>

      {searchOpen && (
        <div className="space-y-1.5 px-2.5 pb-2">
          <div className="dcc-sidebar-action flex min-h-[30px] min-w-0 items-center gap-2 rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] pl-2.5 focus-within:border-[var(--dcc-border-strong)]">
            <Search
              size={12}
              className="pointer-events-none shrink-0 text-[var(--dcc-muted)]"
            />
            <input
              autoFocus
              value={sidebarQuery}
              onChange={(e) => setSidebarQuery(e.target.value)}
              placeholder="搜索线程标题与历史对话内容…"
              className="dcc-sidebar-label min-w-0 flex-1 bg-transparent pr-1 text-[var(--dcc-text)]"
            />
            {sidebarQuery && (
              <button
                type="button"
                onClick={() => setSidebarQuery('')}
                aria-label="清除搜索" className="grid h-7 w-7 shrink-0 place-items-center whitespace-nowrap rounded-[6px] text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]"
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
                          <AudioLines size={11} className="shrink-0 text-[var(--dcc-brand-cyan)]" />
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
      <div className="dcc-sidebar-inset dcc-sidebar-navigation dcc-scroll-thin space-y-0.5 pb-2">
        <div className="flex items-center gap-1">
          <button
            data-tour-anchor="new"
            type="button"
            onClick={() => {
              closeExternalSession();
              setRailView('home');
              void createNewThread(leadAgentId);
            }}
            title={newChatLabel}
            className="dcc-sidebar-row flex min-w-0 flex-1 items-center whitespace-nowrap rounded-[9px] text-left text-[var(--dcc-secondary)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
          >
            <SquarePen size={16} strokeWidth={1.7} className="shrink-0" />
            <span className="min-w-0 flex-1 truncate">{newChatLabel}</span>
          </button>
          <button
            type="button"
            onClick={() => setImportModalOpen(true)}
            title="从本地外部工具手动导入历史"
            className="dcc-sidebar-square grid size-[30px] shrink-0 place-items-center rounded-[9px] text-[var(--dcc-muted)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)] active:scale-[0.95]"
          >
            <DownloadsIcon decorative size={15} strokeWidth={1.65} />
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
            title={agentName}
            className="flex min-h-[44px] min-w-0 flex-1 items-center gap-2 rounded-lg text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--dcc-focus)]"
          >
            <span className="grid h-[44px] w-[44px] shrink-0 place-items-center rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)]">
              <AssistantAvatar {...appearance} animate size={38} />
            </span>
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="dcc-sidebar-label truncate font-semibold">{agentName}</span>
              <span role="status" data-dcc-status={appearance.state} className="dcc-sidebar-caption truncate text-[var(--dcc-secondary)]">
                {status?.label ?? i18n.t('personaStatus.idle')}
              </span>
            </span>
          </button>

          <button
            type="button"
            onClick={() => setGoalsPanelOpen(true)}
            title="查看进行中的目标"
            aria-label={`查看目标，${ongoingGoalsCount} 项进行中`}
            className={`dcc-sidebar-caption dcc-sidebar-action inline-flex min-h-[28px] shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-full px-2 font-mono-tabular transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)] ${
              ongoingGoalsCount > 0
                ? 'border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-[var(--dcc-text)]'
                : 'text-[var(--dcc-muted)] opacity-55 hover:opacity-100'
            }`}
          >
            <CircleDot size={11} strokeWidth={1.75} />
            {ongoingGoalsCount > 0 && <span>{ongoingGoalsCount}</span>}
          </button>
        </div>

        <nav className="space-y-0.5 pt-1" aria-label={nav.studio}>
          <SidebarNavigation studio editor={editor}>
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
                  `${app.toUpperCase()} · ${nav.viewport}`,
                  pidMatch ? Number(pidMatch[1]) : undefined,
                );
              }}
              title={nav.viewport}
              aria-label={nav.viewport}
              className={museIconButton}
            >
              <MonitorPlay size={15} />
            </button>
          </SidebarNavigation>
        </nav>
      </div>

      {/* Unified Orca Layout: Onboarding Checklist -> Bots (Top) -> Projects & Cross-App Threads (Bottom) */}
      <div
        data-testid="studio-projects"
        onScroll={onHistoryScroll}
        className="dcc-history-scroll min-h-0 flex-1 space-y-2 overflow-y-auto pb-3 pl-2 pt-1"
        onContextMenu={(e) => e.preventDefault()}
      >
        <PersonalSidebarTabs onThread={openMuseThread} onApproval={openMuseApproval} />
        <SidebarOnboardingChecklistCard />

        {/* Orca-Style Top Bots Roster Section */}
        <section data-testid="studio-orca-bots-section" className="space-y-1">
          <div className="flex items-center justify-between gap-1 px-2">
            <button
              type="button"
              aria-expanded={!botsCollapsed}
              onClick={() => setBotsCollapsed((v) => !v)}
              className="dcc-sidebar-caption flex min-w-0 items-center gap-1 font-medium tracking-[0.02em] text-[var(--dcc-muted)] hover:text-[var(--dcc-secondary)]"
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
                        title={bot.name}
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
                            <span className="dcc-sidebar-item min-w-0 flex-1 truncate font-medium text-[var(--dcc-text)]">
                              {bot.name}
                            </span>
                            {botBusy ? (
                              <SyncedSpinner size={11} className="shrink-0 text-[var(--dcc-running)]" />
                            ) : (
                              <span className="dcc-sidebar-caption shrink-0 text-[var(--dcc-muted)]">
                                {bot.can_chat !== false ? '就绪' : '只读'}
                              </span>
                            )}
                          </div>
                          <div className="dcc-sidebar-caption truncate text-[var(--dcc-muted)]">
                            {botBusy ? '正在回复…' : bot.description || bot.model || '专项智能体'}
                          </div>
                        </div>
                      </button>
                      {selected && (
                        <div className="ml-6 flex items-center gap-1.5 rounded-[7px] bg-[var(--dcc-card)]/70 px-2 py-1 text-[11.5px] text-[var(--dcc-secondary)]">
                          <ChatIcon decorative size={11.5} className="shrink-0 text-[var(--dcc-muted)]" />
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

        {showProjects && (
          <SidebarProjects
            {...projectActions}
            mode="studio"
            registry={cuemeshClient.projectRegistry}
            threads={projectThreads}
            query={sidebarQuery}
            sortBy={sortBy}
            list={groupBy === 'project'}
            aliases={projectAliases}
            collapsedGroups={collapsedGroups}
            onToggleGroup={toggleGroupCollapsed}
            onRename={(dir, name) => setProjectAliases(saveProjectAlias(dir, name, projectAliases))}
            renderThread={thread => renderThread(thread, true)}
          />
        )}

        {showExternalSessions && (
          <UnifiedExternalTimeline onOpened={() => setRailView('home')} />
        )}

        {groupedThreads.length === 0 && (!showProjects || groupBy !== 'project') && (
          <div className="dcc-sidebar-caption px-2 py-2 text-[var(--dcc-muted)]">
            {sidebarQuery.trim() ? i18n.t('conversationNav.noMatch') : nav.noChats}
          </div>
        )}
        {groupedThreads.map(group => {
          const isCollapsed = Boolean(collapsedGroups[group.key]);
          return (
            <section key={group.key} className="space-y-0.5">
              <button type="button" aria-expanded={!isCollapsed} onClick={() => toggleGroupCollapsed(group.key)}
                className={`dcc-sidebar-row dcc-sidebar-caption flex w-full min-w-0 items-center rounded-lg text-left font-medium text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] ${museFocus}`}>
                {isCollapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
                <span className="min-w-0 flex-1 truncate">{group.label}</span>
                <MuseCount>{group.threads.length}</MuseCount>
              </button>
              {!isCollapsed && group.threads.map(thread => renderThread(thread, false))}
            </section>
          );
        })}
      </div>

      <ThreadContextMenu
        target={ctxMenu}
        onClose={closeMenu}
        onRename={(id, title) => void renameThread(id, title)}
        onTogglePin={togglePinThread}
        onReference={(th) => void attachThreadRef(th.cuemeshSessionId, th.title)}
        onFork={(id) => void forkThread(id)}
        onStartFresh={(id) => void startFreshSession(id)}
        onArchive={(id) => void archiveThread(id)}
        onDelete={(id) => void deleteThread(id)}
      />

      {/* Keep updates accessible even when the device strip is disabled. */}
      <QuietUpdateCorner expanded />
      {showGatewayStrip && (
        <div className="dcc-sidebar-inset flex shrink-0 items-center justify-between gap-1 border-t border-[var(--dcc-divider)] py-2">
          <button
            type="button"
            onClick={() => {
              closeExternalSession();
              setRailView('plugins');
            }}
            title="管理扩展插件与在线创作软件"
            aria-label={`空间与设备 · ${instances.length || '就绪'}`}
            className="dcc-sidebar-action dcc-sidebar-caption flex min-w-0 flex-1 items-center gap-1 whitespace-nowrap rounded-[8px] px-1 py-1 text-left text-[var(--dcc-secondary)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
          >
            <span aria-hidden="true" className="grid size-[24px] shrink-0 place-items-center rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] font-mono-tabular text-[10px] font-semibold leading-none text-[var(--dcc-text)]">
              {Array.from((agentName || 'DB').toUpperCase()).slice(0, 2).join('')}
            </span>
            <span className="min-w-0 flex-1 truncate font-medium text-[var(--dcc-text)]">
              空间与设备
            </span>
            <span className="dcc-sidebar-gateway-status inline-flex shrink-0 items-center gap-1 font-mono-tabular text-[var(--dcc-muted)]">
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  instances.length > 0 ? 'bg-[var(--dcc-connected)]' : 'bg-[var(--dcc-pr-ready)]'
                }`}
              />
              <span>{instances.length > 0 ? instances.length : '就绪'}</span>
            </span>
          </button>

          <div className="flex shrink-0 items-center gap-0.5">
            <button
              type="button"
              onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
              title={theme === 'dark' ? '切换浅色外观' : '切换深色外观'}
              aria-label="切换明暗主题"
              className={museIconButton}
            >
              {theme === 'dark' ? <ThemeSunIcon decorative size={13} /> : <ThemeMoonIcon decorative size={13} />}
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
              className={museIconButton}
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
