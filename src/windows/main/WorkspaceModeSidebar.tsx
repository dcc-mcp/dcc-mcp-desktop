import { BUDDY_NAME } from '../../lib/buddyIdentity';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AudioLines,
  Bell,
  BookOpen,
  CalendarClock,
  ChevronDown,
  ChevronRight,
  CircleDot,
  Compass,
  Download,
  Eye,
  EyeOff,
  FolderPlus,
  GitBranch,
  History,
  Layers,
  LayoutGrid,
  Link2,
  Loader2,
  MessageCircle,
  Moon,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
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
import { useTimelineSynchronizedAnimations } from '../../lib/animationTimelineSync';
import type { CueMeshAgentProfile } from '../../types/workbench';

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
 * - `codex-dots`: Engineering workspace with a persistent personal conversation
 */
export function WorkspaceModeSidebar() {
  const {
    workspaceMode,
    layoutOverrides,
    railView,
    sidebarCollapsed,
    dccSetupTargetId,
    setRailView,
    toggleSidebar,
    setWorkspaceMode,
  } = useWorkbenchStore();

  // Settings renders its own Codex two-column nav rail; plugins/files/DCC-setup defer to InstanceSidebar
  if (
    railView === 'settings' ||
    railView === 'plugins' ||
    railView === 'files' ||
    Boolean(dccSetupTargetId)
  ) {
    return null;
  }

  // In GrokBot mode, collapsing the full roster shrinks cleanly into a 56px mascot icon rail.
  if (sidebarCollapsed) {
    if (workspaceMode === 'grok-bots') {
      return <GrokBotsMiniRail onExpand={toggleSidebar} />;
    }
    return null;
  }

  const effectiveLayout = resolveEffectiveLayoutConfig(workspaceMode, layoutOverrides);
  const widthStyle = { width: `min(${effectiveLayout.sidebarWidthPx}px, calc(100vw - 56px))` };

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

  if (workspaceMode === 'codex-dots') {
    return (
      <EngineeringSidebar
        widthStyle={widthStyle}
        showGatewayStrip={effectiveLayout.showDccGatewayStrip}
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
  showGatewayStrip,
  onCollapse,
}: {
  widthStyle: { width: string };
  showSpacesShelf: boolean;
  showSideChats: boolean;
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
    spacesArtifacts,
    spacesLoading,
    feedItems,
    goalsPanelOpen,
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
  const livePhase = useLiveCallStore((s) => s.phase);
  const liveSessionId = useLiveCallStore((s) => s.activeSessionId);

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
    railView === 'home' && (!activeThreadId || activeThreadId === personalSessionId);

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
      <div className="flex h-[52px] shrink-0 items-center justify-between px-3">
        <button
          type="button"
          onClick={() => setAgentProfileOpen(true)}
          title={`打开 ${agentName} 个人档案与主动巡检配置`}
          className="flex min-w-0 items-center gap-2 rounded-[9px] px-1.5 py-1 transition-colors hover:bg-[var(--dcc-hover)]"
        >
          <span className="relative grid h-[26px] w-[26px] shrink-0 place-items-center rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)]">
            <WorkbenchAvatar size={24} />
          </span>
          <span className="truncate text-[13.5px] font-semibold tracking-[-0.015em] text-[var(--dcc-text)]">
            {agentName}
          </span>
        </button>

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

      {/* Scrollable Navigation + Spaces + Side Chats */}
      <div className="flex-1 space-y-5 overflow-y-auto px-2.5 pb-3 pt-1">
        {/* Core Muse Destinations */}
        <nav className="space-y-0.5">
          <button
            type="button"
            onClick={() => {
              setRailView('home');
              void selectThread(personalSessionId);
            }}
            className={navBtn(isPersonalSelected)}
          >
            <span className="flex items-center gap-2.5">
              <MessageCircle size={15} strokeWidth={1.75} />
              <span>主对话</span>
            </span>
            {busyThreads.has(personalSessionId) && (
              <span className="dcc-pulse h-1.5 w-1.5 rounded-full bg-[#3b82f6]" />
            )}
          </button>

          <button
            type="button"
            onClick={() => setGoalsPanelOpen(!goalsPanelOpen)}
            className={navBtn(goalsPanelOpen)}
          >
            <span className="flex items-center gap-2.5">
              <CircleDot size={15} strokeWidth={1.75} />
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
            onClick={() => setRailView('feed')}
            className={navBtn(railView === 'feed')}
          >
            <span className="flex items-center gap-2.5">
              <Compass size={15} strokeWidth={1.75} />
              <span>灵感动态</span>
            </span>
            {feedItems.length > 0 && (
              <span className="font-mono-tabular text-[10.5px] text-[var(--dcc-muted)]">
                {feedItems.length}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setRailView('memory')}
            className={navBtn(railView === 'memory')}
          >
            <span className="flex items-center gap-2.5">
              <BookOpen size={15} strokeWidth={1.75} />
              <span>互通记忆</span>
            </span>
            {personalMemoryGauge && (
              <span className="font-mono-tabular text-[10.5px] text-[var(--dcc-muted)]">
                {personalMemoryGauge.lines}/200
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setRailView('automations')}
            className={navBtn(railView === 'automations')}
          >
            <span className="flex items-center gap-2.5">
              <CalendarClock size={15} strokeWidth={1.75} />
              <span>日程与触发</span>
            </span>
          </button>

          <button
            type="button"
            onClick={() => setRailView('plugins')}
            className={navBtn(railView === 'plugins')}
          >
            <span className="flex items-center gap-2.5">
              <LayoutGrid size={15} strokeWidth={1.75} />
              <span>工具与插件</span>
            </span>
          </button>
        </nav>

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
              {instances.slice(0, 4).map((inst) => (
                <button
                  key={inst.id}
                  type="button"
                  onClick={() => {
                    setRailView('home');
                    openDccLiveViewportTab(inst.dccApp, inst.name);
                  }}
                  title={`${inst.name} · ${inst.scene || '在线工作区'}`}
                  className="flex w-full items-center justify-between gap-2 rounded-[8px] px-2.5 py-1.5 text-left text-[12.5px] text-[var(--dcc-secondary)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <DccBrandLogo dccApp={inst.dccApp} size={13.5} />
                    <span className="truncate">{inst.name}</span>
                  </span>
                  <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#22c55e]" />
                </button>
              ))}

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

              {instances.length === 0 && spacesArtifacts.length === 0 && (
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
                  const active = railView === 'home' && activeThreadId === th.id;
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
                          setRailView('home');
                          void selectThread(th.id);
                        }}
                        onMouseEnter={() => prefetchThread(th.id)}
                        onFocus={() => prefetchThread(th.id)}
                        onMouseLeave={() => cancelPrefetchThread(th.id)}
                        onBlur={() => cancelPrefetchThread(th.id)}
                        className="flex min-w-0 flex-1 items-center gap-2 text-left"
                      >
                        {busyThreads.has(th.id) ? (
                          <SyncedSpinner size={12} className="shrink-0 animate-spin text-[#3b82f6]" />
                        ) : isLiveNow ? (
                          <AudioLines size={12.5} className="shrink-0 animate-pulse text-[#22c55e]" />
                        ) : isVoice ? (
                          <AudioLines size={12} className="shrink-0 text-[#38bdf8]" />
                        ) : isBranch ? (
                          <GitBranch size={11.5} className="shrink-0 text-[#a78bfa]" />
                        ) : th.pinned ? (
                          <Pin size={11} className="shrink-0 text-[var(--dcc-muted)]" />
                        ) : null}
                        <span className="truncate">{th.title}</span>
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          togglePinThread(th.id);
                        }}
                        title={th.pinned ? '取消置顶' : '置顶支线'}
                        className="grid h-5 w-5 shrink-0 place-items-center rounded text-[var(--dcc-muted)] opacity-0 transition-opacity hover:bg-[var(--dcc-card)] hover:text-[var(--dcc-text)] group-hover:opacity-100"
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

      {/* Bottom Compact Gateway Strip + Quiet Utilities */}
      <div className="shrink-0 border-t border-[var(--dcc-divider)] p-2.5">
        {showGatewayStrip && (
          <button
            type="button"
            onClick={() => setRailView('files')}
            className="mb-2 flex w-full items-center justify-between rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 py-1.5 text-[11.5px] text-[var(--dcc-secondary)] transition-colors hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
          >
            <span className="flex items-center gap-1.5">
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  instances.length > 0 ? 'bg-[#22c55e]' : 'bg-[var(--dcc-muted)]'
                }`}
              />
              <span>DCC-MCP 网关</span>
            </span>
            <span className="font-mono-tabular text-[10.5px] text-[var(--dcc-muted)]">
              {instances.length} 在线
            </span>
          </button>
        )}

        <div className="flex items-center justify-between gap-1">
          <button
            type="button"
            onClick={() => setRailView('settings')}
            className={`flex flex-1 items-center gap-2 rounded-[8px] px-2 py-1.5 text-[12px] transition-colors ${
              railView === 'settings'
                ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                : 'text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
            }`}
          >
            <Settings size={13.5} />
            <span>模式与设置</span>
          </button>

          <button
            type="button"
            onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
            title={theme === 'dark' ? '切换浅色外观' : '切换深色外观'}
            className="grid h-7 w-7 place-items-center rounded-[8px] text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
          >
            {theme === 'dark' ? <Sun size={13.5} /> : <Moon size={13.5} />}
          </button>
        </div>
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
      return cuemeshAgents.map((a) =>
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

        {menuOpen && (
          <div
            className="absolute right-1 top-full z-40 mt-1 w-[204px] rounded-[11px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-popover)] p-1 text-[12px]"
            style={{ boxShadow: 'var(--dcc-shadow-pop)' }}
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
          </div>
        )}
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
      <div className="flex-1 space-y-4 overflow-y-auto px-2 py-2.5">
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

          {ungroupedBots.map((bot, idx) => renderBotRow(bot, idx))}

          {roster.length <= 1 && (
            <button
              type="button"
              onClick={() => setSpecialistModalOpen(true)}
              className="mt-1.5 flex w-full items-center gap-2 rounded-[9px] border border-dashed border-[var(--dcc-divider)] px-2.5 py-2 text-left text-[11.5px] text-[var(--dcc-muted)] transition-colors hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
            >
              <Plus size={13} className="shrink-0" />
              <span>添加专项 Bot（绑定 / 灯光 / 审片）</span>
            </button>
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
      return cuemeshAgents.filter((b) => !hiddenSet.has(b.id));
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
      <div className="flex flex-1 flex-col items-center gap-2 overflow-y-auto px-1">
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
              className={`relative grid h-[38px] w-[38px] shrink-0 place-items-center rounded-[11px] transition-colors ${
                active
                  ? 'bg-[var(--dcc-active)] ring-1 ring-[var(--dcc-border-strong)]'
                  : 'hover:bg-[var(--dcc-hover)]'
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
  onCollapse,
  onSelectMode,
  onOpenSettings,
}: {
  widthStyle: { width: string };
  showGatewayStrip: boolean;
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
  } = workbench;

  const livePhase = useLiveCallStore((s) => s.phase);
  const liveSessionId = useLiveCallStore((s) => s.activeSessionId);

  const [modeMenuOpen, setModeMenuOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [priorityOnly, setPriorityOnly] = useState(false);
  const [voiceFilter, setVoiceFilter] = useState<'all' | 'voice' | 'chat'>('all');
  const [groupBy, setGroupBy] = useState<'time' | 'project' | 'status' | 'type'>('time');
  const [sortBy, setSortBy] = useState<'updated' | 'title'>('updated');
  const [filterMenuOpen, setFilterMenuOpen] = useState(false);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>(readCollapsedGroups);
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
    railView === 'home' && (!activeThreadId || activeThreadId === personalSessionId);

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
      return bucketThreadsByRecency(ordered, new Date(), personalSessionId);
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
    const byProject = new Map<string, typeof ordered>();
    for (const thread of rest) {
      const raw = thread.projectDir?.trim();
      const label = raw
        ? raw.replace(/[\\/]+$/, '').split(/[\\/]/).filter(Boolean).pop() || raw
        : 'General';
      const list = byProject.get(label) ?? [];
      list.push(thread);
      byProject.set(label, list);
    }
    const buckets: Array<{ key: string; label: string; threads: typeof ordered }> = [];
    if (pinned.length > 0) {
      buckets.push({ key: 'pinned', label: 'Pinned', threads: pinned });
    }
    for (const [label, list] of byProject.entries()) {
      buckets.push({ key: `proj:${label}`, label, threads: list });
    }
    return buckets;
  }, [filteredThreads, groupBy, sortBy, livePhase, liveSessionId, personalSessionId]);

  return (
    <aside
      style={widthStyle}
      aria-label="DCC Buddy Threads Sidebar"
      className="flex h-full shrink-0 flex-col border-r border-[var(--dcc-divider)] bg-[var(--dcc-sidebar)] select-none"
    >
      {/* Workspace menu and filters */}
      <div className="relative flex h-[48px] shrink-0 items-center justify-between px-3">
        <button
          type="button"
          onClick={() => setModeMenuOpen((v) => !v)}
          className="inline-flex items-center gap-1 rounded-[8px] px-2 py-1 text-[13.5px] font-semibold tracking-[-0.015em] text-[var(--dcc-text)] transition-colors hover:bg-[var(--dcc-hover)]"
        >
          <span className="min-w-0 truncate">研发工作台</span>
          <ChevronDown size={13} className="text-[var(--dcc-muted)]" />
        </button>

        {modeMenuOpen && (
          <div
            className="absolute left-3 top-[44px] z-40 w-[216px] rounded-[11px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-popover)] p-1.5 text-[12px]"
            style={{ boxShadow: 'var(--dcc-shadow-pop)' }}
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
                  preset.id === 'codex-dots'
                    ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                    : 'text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
                }`}
              >
                <span>{preset.shortName}</span>
                {preset.id === 'codex-dots' && (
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
          </div>
        )}

        <div className="relative flex items-center gap-1">
          <button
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

          {filterMenuOpen && (
            <div
              className="absolute right-0 top-[34px] z-40 w-[204px] rounded-[12px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-popover)] p-2 text-[11.5px] text-[var(--dcc-secondary)]"
              style={{ boxShadow: 'var(--dcc-shadow-pop)' }}
            >
              <div className="px-2 py-1 text-[10px] font-medium uppercase tracking-wide text-[var(--dcc-muted)]">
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
            </div>
          )}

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
              setRailView('home');
              void createNewThread(leadAgentId);
            }}
            className="flex flex-1 items-center gap-2.5 rounded-[9px] px-2.5 py-[7px] text-left text-[13px] text-[var(--dcc-secondary)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
          >
            <SquarePen size={14.5} strokeWidth={1.8} />
            <span>新聊天</span>
          </button>
          <button
            type="button"
            onClick={() => setImportModalOpen(true)}
            title="Import from Codex, Claude Code, or Antigravity"
            className="grid h-[32px] w-[32px] shrink-0 place-items-center rounded-[9px] text-[var(--dcc-muted)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
          >
            <Download size={14} />
          </button>
        </div>

        <div
          className={`group flex items-center justify-between gap-1 rounded-[9px] px-2 py-[6px] transition-colors ${
            isPersonalSelected
              ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
              : 'text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
          }`}
        >
          <button
            type="button"
            onClick={() => {
              setRailView('home');
              void selectThread(personalSessionId);
            }}
            aria-current={isPersonalSelected ? 'page' : undefined}
            className="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-lg text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--dcc-focus)]"
          >
            <AssistantAvatar {...appearance} animate size={44} />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-[14px] font-semibold leading-5">{agentName}</span>
              <span role="status" data-dcc-status={appearance.state} className="truncate text-[12px] leading-4 text-[var(--dcc-secondary)]">
                {status?.label ?? i18n.t('personaStatus.idle')}
              </span>
            </span>
          </button>

          <button
            type="button"
            onClick={() => setGoalsPanelOpen(true)}
            title="查看进行中的目标"
            aria-label={`查看目标，${ongoingGoalsCount} 项进行中`}
            className="inline-flex h-11 min-w-11 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-lg px-1.5 font-mono-tabular text-[12px] text-[var(--dcc-secondary)] hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
          >
            <CircleDot size={10} />
            <span>{ongoingGoalsCount}</span>
          </button>
        </div>
      </div>

      {/* Priority & Recency-Bucketed Multi-Level Collapsible Thread History */}
      <div
        className="flex-1 space-y-3 overflow-y-auto px-2 pb-3 pt-1"
        onContextMenu={(e) => e.preventDefault()}
      >
        {groupedThreads.length === 0 ? (
          <div className="px-2.5 py-4 text-center text-[11.5px] leading-[1.6] text-[var(--dcc-muted)]">
            {priorityOnly
              ? '暂无优先事项或运行中的线程'
              : '选择「新聊天」开始独立任务，或点击助理头像继续个人对话。'}
          </div>
        ) : (
          groupedThreads.map((group) => {
            const isCollapsed = Boolean(collapsedGroups[group.key]);
            return (
              <section key={group.key} className="space-y-0.5">
                <button
                  type="button"
                  onClick={() => toggleGroupCollapsed(group.key)}
                  aria-expanded={!isCollapsed}
                  className="flex w-full items-center justify-between gap-1 rounded-[6px] px-2 py-0.5 text-[11px] font-medium text-[var(--dcc-muted)] transition-colors hover:bg-[var(--dcc-hover)]/60 hover:text-[var(--dcc-secondary)]"
                >
                  <span className="flex min-w-0 items-center gap-1">
                    {isCollapsed ? (
                      <ChevronRight size={11} className="shrink-0 opacity-75" />
                    ) : (
                      <ChevronDown size={11} className="shrink-0 opacity-75" />
                    )}
                    <span className="truncate">{group.label}</span>
                  </span>
                  <span className="shrink-0 font-mono-tabular text-[10px] opacity-70">
                    {group.threads.length}
                  </span>
                </button>

                {!isCollapsed &&
                  group.threads.map((th) => {
                    const active = railView === 'home' && activeThreadId === th.id;
                    const timeLabel = formatShortThreadTime(th.updatedAt);
                    const isLiveNow =
                      isLiveCallActive(livePhase) && liveSessionId === th.cuemeshSessionId;
                    const isVoice =
                      isLiveNow || th.threadKind === 'voice' || Boolean(th.hasVoice);
                    const isBranch = Boolean(th.worktreePath || th.forkedFrom);
                    return (
                      <div
                        key={th.id}
                        data-testid={`thread-row-${th.id}`}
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
                            setRailView('home');
                            void selectThread(th.id);
                          }}
                          onMouseEnter={() => prefetchThread(th.id)}
                          onFocus={() => prefetchThread(th.id)}
                          onMouseLeave={() => cancelPrefetchThread(th.id)}
                          onBlur={() => cancelPrefetchThread(th.id)}
                          className="flex min-w-0 flex-1 items-center gap-2 text-left"
                        >
                          {busyThreads.has(th.id) ? (
                            <SyncedSpinner
                              size={12.5}
                              className="shrink-0 animate-spin text-[#3b82f6]"
                            />
                          ) : isLiveNow ? (
                            <AudioLines
                              size={13}
                              className="shrink-0 animate-pulse text-[#22c55e]"
                            />
                          ) : isVoice ? (
                            <AudioLines
                              size={12.5}
                              className="shrink-0 text-[#38bdf8]"
                            />
                          ) : isBranch ? (
                            <GitBranch
                              size={12}
                              className="shrink-0 text-[#a78bfa]"
                            />
                          ) : null}
                          <span className="truncate">{th.title}</span>
                        </button>

                        <div className="flex shrink-0 items-center gap-0.5">
                          {isLiveNow && (
                            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#22c55e] group-hover:hidden" />
                          )}
                          {!isLiveNow && isVoice && (
                            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#38bdf8] group-hover:hidden" />
                          )}
                          {timeLabel && (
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

      {/* Bottom Compact DCC Gateway Quick Strip */}
      {showGatewayStrip && (
        <div className="shrink-0 border-t border-[var(--dcc-divider)] p-2">
          <button
            type="button"
            onClick={() => setRailView('files')}
            className="flex w-full items-center justify-between rounded-[8px] px-2.5 py-1.5 text-[11.5px] text-[var(--dcc-secondary)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
          >
            <span className="flex items-center gap-2">
              <Layers size={13} className="text-[var(--dcc-muted)]" />
              <span>DCC 场景与网关</span>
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
        </div>
      )}
    </aside>
  );
}
