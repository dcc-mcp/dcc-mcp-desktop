import { useMemo, useState } from 'react';
import {
  Archive,
  ArchiveRestore,
  Bell,
  BookOpen,
  CalendarClock,
  Check,
  ChevronDown,
  ChevronRight,
  CircleDot,
  Compass,
  Eye,
  EyeOff,
  FolderPlus,
  GitBranch,
  Layers,
  LayoutGrid,
  Link2,
  Loader2,
  Moon,
  MoreHorizontal,
  PanelLeftClose,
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
  Star,
  Sun,
  Trash2,
  X,
} from 'lucide-react';
import { BotActivityDots, BotGeometricAvatar } from '../../components/BotGeometricAvatar';
import { DccBrandLogo } from '../../components/DccBrandLogo';
import { BuddyAvatar } from '../../components/BuddyMascot';
import {
  resolveBotEmblemStyle,
  resolveDefaultInboxThreadId,
  resolveEffectiveLayoutConfig,
  WORKSPACE_MODE_LIST,
  type WorkspaceModeId,
} from '../../config/workspaceModes';
import {
  resolveAgentDisplayName,
  useWorkbenchStore,
} from '../../stores/useWorkbenchStore';
import type { CueMeshAgentProfile, WorkbenchThread } from '../../types/workbench';
import { CANONICAL_LEAD_AGENT_ID, DEFAULT_BUDDY_NAME } from '../../utils/buddyIdentity';
import { bucketUnifiedThreads } from '../../utils/threadManager';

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

function UnifiedThreadRow({
  thread,
  active,
  menuOpen,
  onToggleMenu,
  onSelect,
  onRename,
  onTogglePin,
  onSetDefaultInbox,
  onFork,
  onArchive,
  onDelete,
}: {
  thread: WorkbenchThread;
  active: boolean;
  menuOpen: boolean;
  onToggleMenu: () => void;
  onSelect: () => void;
  onRename: (nextTitle: string) => void;
  onTogglePin: () => void;
  onSetDefaultInbox: () => void;
  onFork: () => void;
  onArchive: () => void;
  onDelete: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(thread.title);
  const timeLabel = formatShortThreadTime(thread.updatedAt);

  const commitRename = () => {
    const clean = draft.trim();
    if (clean && clean !== thread.title) {
      onRename(clean);
    }
    setEditing(false);
  };

  if (editing) {
    return (
      <form
        onSubmit={(e) => {
          e.preventDefault();
          commitRename();
        }}
        className="flex items-center gap-1 rounded-[8px] bg-[var(--dcc-active)] px-2 py-1"
      >
        <input
          autoFocus
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commitRename}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              setDraft(thread.title);
              setEditing(false);
            }
          }}
          className="h-[24px] min-w-0 flex-1 rounded bg-[var(--dcc-canvas)] px-1.5 text-[12px] text-[var(--dcc-text)]"
        />
        <button
          type="submit"
          title="保存线程标题"
          className="grid h-5 w-5 shrink-0 place-items-center rounded text-[var(--dcc-text)] hover:bg-[var(--dcc-card)]"
        >
          <Check size={11.5} />
        </button>
      </form>
    );
  }

  return (
    <div className="relative">
      <div
        className={`group flex items-center gap-1 rounded-[8px] px-2.5 py-[6px] text-[12.5px] transition-colors ${
          active
            ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
            : 'text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
        }`}
      >
        <button
          type="button"
          onClick={onSelect}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
        >
          {thread.running ? (
            <Loader2 size={12} className="shrink-0 animate-spin text-[#3b82f6]" />
          ) : thread.isDefaultInbox ? (
            <Star size={11} className="shrink-0 text-[var(--dcc-secondary)]" />
          ) : thread.pinned ? (
            <Pin size={11} className="shrink-0 text-[var(--dcc-muted)]" />
          ) : null}
          <span className="truncate">{thread.title}</span>
          {thread.isDefaultInbox && (
            <span className="shrink-0 rounded bg-[var(--dcc-card)] px-1 py-[0.5px] text-[9.5px] text-[var(--dcc-muted)]">
              默认
            </span>
          )}
        </button>

        <div className="flex shrink-0 items-center gap-0.5">
          {timeLabel && !menuOpen && (
            <span className="font-mono-tabular text-[10px] text-[var(--dcc-muted)] group-hover:hidden">
              {timeLabel}
            </span>
          )}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onToggleMenu();
            }}
            title="线程操作"
            aria-label="线程操作"
            className={`grid h-5 w-5 place-items-center rounded text-[var(--dcc-muted)] hover:bg-[var(--dcc-card)] hover:text-[var(--dcc-text)] ${
              menuOpen ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
            }`}
          >
            <MoreHorizontal size={12} />
          </button>
        </div>
      </div>

      {menuOpen && (
        <div
          className="absolute right-1 top-[32px] z-40 w-[164px] rounded-[10px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-popover)] p-1 text-[11.5px]"
          style={{ boxShadow: 'var(--dcc-shadow-pop)' }}
        >
          <button
            type="button"
            onClick={() => {
              setDraft(thread.title);
              setEditing(true);
              onToggleMenu();
            }}
            className="flex w-full items-center gap-2 rounded-[6px] px-2 py-1.5 text-left text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
          >
            <Pencil size={11.5} />
            <span>重命名</span>
          </button>
          <button
            type="button"
            onClick={() => {
              onTogglePin();
              onToggleMenu();
            }}
            className="flex w-full items-center gap-2 rounded-[6px] px-2 py-1.5 text-left text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
          >
            {thread.pinned ? <PinOff size={11.5} /> : <Pin size={11.5} />}
            <span>{thread.pinned ? '取消置顶' : '置顶对话'}</span>
          </button>
          {!thread.isDefaultInbox && (
            <button
              type="button"
              onClick={() => {
                onSetDefaultInbox();
                onToggleMenu();
              }}
              className="flex w-full items-center gap-2 rounded-[6px] px-2 py-1.5 text-left text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
            >
              <Star size={11.5} />
              <span>设为默认入口</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              onFork();
              onToggleMenu();
            }}
            className="flex w-full items-center gap-2 rounded-[6px] px-2 py-1.5 text-left text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
          >
            <GitBranch size={11.5} />
            <span>分叉新线程</span>
          </button>
          <button
            type="button"
            onClick={() => {
              onArchive();
              onToggleMenu();
            }}
            className="flex w-full items-center gap-2 rounded-[6px] px-2 py-1.5 text-left text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
          >
            <Archive size={11.5} />
            <span>归档对话</span>
          </button>
          <button
            type="button"
            onClick={() => {
              onDelete();
              onToggleMenu();
            }}
            className="mt-0.5 flex w-full items-center gap-2 border-t border-[var(--dcc-divider)] px-2 pb-1 pt-1.5 text-left text-[#ef4444] hover:bg-[var(--dcc-hover)]"
          >
            <Trash2 size={11.5} />
            <span>删除对话</span>
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * Mode-Aware Primary Workspace Sidebar.
 * Renders the authentic sidebar architecture for the active workspace mode:
 * - `muse`: Meta Muse calm personal agent navigation + Spaces shelf + Side Chats
 * - `grok-bots`: xAI Grok Bot persistent multi-bot roster + geometric avatars + Pin/Sections/Hide + Connect Apps
 * - `codex-dots`: OpenAI Codex + Dots thread tree (`新聊天` + `Dots` companion + `优先事项` + recency buckets)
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

  // Plugins, DCC Scene Outliner (`files`), and active DCC setup cards defer to InstanceSidebar
  if (
    sidebarCollapsed ||
    railView === 'plugins' ||
    railView === 'files' ||
    Boolean(dccSetupTargetId)
  ) {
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
      <CodexDotsSidebar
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
    skin,
    theme,
    oraPhase,
    buddyIdentity,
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
    createThread,
    renameThread,
    togglePinThread,
    setDefaultInboxThread,
    archiveThread,
    deleteThread,
    forkThread,
    setGoalsPanelOpen,
    openArtifactTab,
    openDccLiveViewportTab,
    refreshSpacesArtifacts,
    setAgentProfileOpen,
  } = useWorkbenchStore();

  const [menuThreadId, setMenuThreadId] = useState<string | null>(null);
  const [archivedOpen, setArchivedOpen] = useState(false);

  const agentName = resolveAgentDisplayName({
    buddyIdentity,
    runtimeConfig,
    personalMemory,
    cuemeshAgents,
    leadAgentId,
  });

  const { activeBuckets, archivedThreads } = useMemo(
    () => bucketUnifiedThreads(threads),
    [threads],
  );
  const anyRunning = threads.some((t) => t.running);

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
      aria-label="DCC Buddy Workspace Sidebar"
      className="flex h-full shrink-0 flex-col border-r border-[var(--dcc-divider)] bg-[var(--dcc-sidebar)] select-none"
    >
      {/* Calm Brand Header */}
      <div className="flex h-[52px] shrink-0 items-center justify-between px-3">
        <button
          type="button"
          onClick={() => setAgentProfileOpen(true)}
          title={`打开 ${agentName} 助手信息、系统指令与定时任务`}
          className="flex min-w-0 items-center gap-2 rounded-[9px] px-1.5 py-1 transition-colors hover:bg-[var(--dcc-hover)]"
        >
          <span className="relative grid h-[26px] w-[26px] shrink-0 place-items-center rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)]">
            <BuddyAvatar
              skin={skin}
              size={19}
              animated
              active={Boolean(anyRunning || oraPhase !== 'idle')}
            />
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

      {/* Primary Action: New Thread (Mode 2 Claude-Bot style) */}
      <div className="shrink-0 px-2.5 pb-2">
        <button
          type="button"
          onClick={() => {
            setRailView('home');
            void createThread(leadAgentId);
          }}
          title="新建对话线程 (Ctrl+N)"
          className="flex w-full items-center justify-between rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 py-[7px] text-[12.5px] font-medium text-[var(--dcc-text)] transition-colors hover:border-[var(--dcc-border-strong)] hover:bg-[var(--dcc-hover)]"
        >
          <span className="flex items-center gap-2">
            <SquarePen size={14} strokeWidth={1.8} />
            <span>新建对话</span>
          </span>
          <span className="font-mono-tabular text-[10px] text-[var(--dcc-muted)]">Ctrl+N</span>
        </button>
      </div>

      {/* Scrollable Navigation + Unified Threads + Spaces */}
      <div className="flex-1 space-y-4 overflow-y-auto px-2.5 pb-3 pt-0.5">
        <nav className="space-y-0.5">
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
              <span>动态</span>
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
              <span>记忆</span>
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
              <span>定时任务</span>
            </span>
          </button>

          <button
            type="button"
            onClick={() => setRailView('plugins')}
            className={navBtn(railView === 'plugins')}
          >
            <span className="flex items-center gap-2.5">
              <LayoutGrid size={15} strokeWidth={1.75} />
              <span>插件与工具</span>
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

        {/* Unified Multi-Thread List (Mode 2 Claude-Bot Style) */}
        {showSideChats && (
          <section className="space-y-2.5" data-testid="unified-threads-section">
            <div className="flex items-center justify-between px-2">
              <span className="text-[11px] font-medium tracking-[0.02em] text-[var(--dcc-muted)]">
                对话线程
              </span>
              <button
                type="button"
                onClick={() => {
                  setRailView('home');
                  void createThread(leadAgentId);
                }}
                title="新建对话线程 (Ctrl+N)"
                className="grid h-5 w-5 place-items-center rounded text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
              >
                <Plus size={12.5} />
              </button>
            </div>

            {activeBuckets.length === 0 ? (
              <button
                type="button"
                onClick={() => {
                  setRailView('home');
                  void createThread(leadAgentId);
                }}
                className="flex w-full items-center gap-2 rounded-[8px] px-2.5 py-1.5 text-left text-[12px] text-[var(--dcc-muted)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
              >
                <SquarePen size={12.5} className="shrink-0" />
                <span className="truncate">开始新对话…</span>
              </button>
            ) : (
              <div className="space-y-2.5">
                {activeBuckets.map((bucket) => (
                  <div key={bucket.key} className="space-y-0.5">
                    <div className="px-2 text-[10px] font-medium text-[var(--dcc-subtle)]">
                      {bucket.label}
                    </div>
                    {bucket.threads.map((th) => (
                      <UnifiedThreadRow
                        key={th.id}
                        thread={th}
                        active={railView === 'home' && activeThreadId === th.id}
                        menuOpen={menuThreadId === th.id}
                        onToggleMenu={() =>
                          setMenuThreadId((cur) => (cur === th.id ? null : th.id))
                        }
                        onSelect={() => {
                          setMenuThreadId(null);
                          setRailView('home');
                          void selectThread(th.id);
                        }}
                        onRename={(nextTitle) => void renameThread(th.id, nextTitle)}
                        onTogglePin={() => togglePinThread(th.id)}
                        onSetDefaultInbox={() => void setDefaultInboxThread(th.id)}
                        onFork={() => void forkThread(th.id)}
                        onArchive={() => void archiveThread(th.id, true)}
                        onDelete={() => void deleteThread(th.id)}
                      />
                    ))}
                  </div>
                ))}
              </div>
            )}

            {archivedThreads.length > 0 && (
              <div className="border-t border-[var(--dcc-divider)] pt-2">
                <button
                  type="button"
                  onClick={() => setArchivedOpen((v) => !v)}
                  className="flex w-full items-center justify-between px-2 py-1 text-[10.5px] text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]"
                >
                  <span className="flex items-center gap-1">
                    {archivedOpen ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                    <span>已归档 ({archivedThreads.length})</span>
                  </span>
                </button>
                {archivedOpen && (
                  <div className="mt-1 space-y-0.5">
                    {archivedThreads.map((th) => (
                      <div
                        key={th.id}
                        className="flex items-center justify-between gap-1 rounded-[7px] px-2 py-1 text-[11.5px] text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)]"
                      >
                        <span className="truncate">{th.title}</span>
                        <div className="flex shrink-0 items-center gap-0.5">
                          <button
                            type="button"
                            onClick={() => void archiveThread(th.id, false)}
                            title="恢复对话"
                            className="grid h-5 w-5 place-items-center rounded hover:text-[var(--dcc-text)]"
                          >
                            <ArchiveRestore size={11} />
                          </button>
                          <button
                            type="button"
                            onClick={() => void deleteThread(th.id)}
                            title="永久删除"
                            className="grid h-5 w-5 place-items-center rounded hover:text-[#ef4444]"
                          >
                            <Trash2 size={11} />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </section>
        )}
      </div>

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
        id: leadAgentId || CANONICAL_LEAD_AGENT_ID,
        name: leadName || DEFAULT_BUDDY_NAME,
        avatar: skin,
        role: 'lead',
        description: `${leadName || DEFAULT_BUDDY_NAME} · 共享记忆与跨端调度`,
        instructions: '',
        online: cuemeshOnline,
        provider: runtimeConfig?.backend || 'claude-code',
        model: '',
      },
    ];
  }, [cuemeshAgents, leadAgentId, leadName, skin, cuemeshOnline, runtimeConfig?.backend]);

  const hiddenSet = useMemo(() => new Set(hiddenBotIds), [hiddenBotIds]);
  const pinnedSet = useMemo(() => new Set(pinnedBotIds), [pinnedBotIds]);

  const runningByAgent = useMemo(() => {
    const map = new Set<string>();
    for (const th of threads) {
      if (th.running && th.agentId) map.add(th.agentId);
    }
    return map;
  }, [threads]);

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
            {isLead && !showGeometricAvatars ? (
              <span className="grid h-[24px] w-[24px] shrink-0 place-items-center rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)]">
                <BuddyAvatar skin={skin} size={18} animated active={isRunning} />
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
/* 3. CODEX + DOTS SIDEBAR (Observed from OpenAI Codex + Dots desktop app)    */
/* ────────────────────────────────────────────────────────────────────────── */

function CodexDotsSidebar({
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
  const {
    railView,
    skin,
    oraPhase,
    buddyIdentity,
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
    createThread,
    renameThread,
    togglePinThread,
    setDefaultInboxThread,
    archiveThread,
    deleteThread,
    forkThread,
    setGoalsPanelOpen,
  } = useWorkbenchStore();

  const [modeMenuOpen, setModeMenuOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [priorityOnly, setPriorityOnly] = useState(false);
  const [menuThreadId, setMenuThreadId] = useState<string | null>(null);
  const [archivedOpen, setArchivedOpen] = useState(false);

  const agentName = resolveAgentDisplayName({
    buddyIdentity,
    runtimeConfig,
    personalMemory,
    cuemeshAgents,
    leadAgentId,
  });

  const defaultInboxId = useMemo(
    () => resolveDefaultInboxThreadId(threads, leadAgentId),
    [threads, leadAgentId],
  );
  const defaultInboxThread = threads.find((t) => t.id === defaultInboxId) ?? null;
  const isDefaultInboxSelected =
    railView === 'home' && Boolean(defaultInboxId) && activeThreadId === defaultInboxId;

  const ongoingGoalsCount = (personalMemory?.autonomy_tasks ?? []).filter(
    (t) => t.status !== 'completed',
  ).length;

  const { activeBuckets: groupedThreads, archivedThreads } = useMemo(
    () =>
      bucketUnifiedThreads(threads, {
        query: sidebarQuery,
        priorityOnly,
      }),
    [threads, sidebarQuery, priorityOnly],
  );

  return (
    <aside
      style={widthStyle}
      aria-label="Codex + Dots Threads Sidebar"
      className="flex h-full shrink-0 flex-col border-r border-[var(--dcc-divider)] bg-[var(--dcc-sidebar)] select-none"
    >
      {/* Top Bar: `Codex ⌄` + Blue Priority Filter + Search + Collapse */}
      <div className="relative flex h-[48px] shrink-0 items-center justify-between px-3">
        <button
          type="button"
          onClick={() => setModeMenuOpen((v) => !v)}
          className="inline-flex items-center gap-1 rounded-[8px] px-2 py-1 text-[13.5px] font-semibold tracking-[-0.015em] text-[var(--dcc-text)] transition-colors hover:bg-[var(--dcc-hover)]"
        >
          <span>Codex</span>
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

        <div className="flex items-center gap-1">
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
        <div className="px-2.5 pb-2">
          <div className="relative">
            <Search
              size={12}
              className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--dcc-muted)]"
            />
            <input
              autoFocus
              value={sidebarQuery}
              onChange={(e) => setSidebarQuery(e.target.value)}
              placeholder="搜索线程标题…"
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
        </div>
      )}

      {/* Quick Actions: `✎ 新建对话` + Default Inbox Quick Entry */}
      <div className="shrink-0 space-y-0.5 px-2 pb-2">
        <button
          type="button"
          onClick={() => {
            setRailView('home');
            void createThread(leadAgentId);
          }}
          className="flex w-full items-center gap-2.5 rounded-[9px] px-2.5 py-[7px] text-left text-[13px] text-[var(--dcc-secondary)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
        >
          <SquarePen size={14.5} strokeWidth={1.8} />
          <span>新建对话</span>
        </button>

        {defaultInboxThread && (
          <div
            className={`group flex items-center justify-between gap-1 rounded-[9px] px-2 py-[6px] transition-colors ${
              isDefaultInboxSelected
                ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                : 'text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
            }`}
          >
            <button
              type="button"
              onClick={() => {
                setRailView('home');
                void selectThread(defaultInboxThread.id);
              }}
              className="flex min-w-0 flex-1 items-center gap-2 text-left text-[13px]"
            >
              <span className="relative grid h-[22px] w-[22px] shrink-0 place-items-center rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)]">
                <BuddyAvatar
                  skin={skin}
                  size={16}
                  animated
                  active={Boolean(defaultInboxThread.running || oraPhase !== 'idle')}
                />
                <span
                  className={`absolute -bottom-0.5 -right-0.5 h-2 w-2 rounded-full border border-[var(--dcc-sidebar)] ${
                    defaultInboxThread.running || activeLanes.length > 0
                      ? 'dcc-pulse bg-[#3b82f6]'
                      : 'bg-[#22c55e]'
                  }`}
                />
              </span>
              <span className="truncate">{agentName} · 默认入口</span>
            </button>

            <button
              type="button"
              onClick={() => setGoalsPanelOpen(true)}
              title="查看进行中的目标"
              className="inline-flex h-[20px] shrink-0 items-center gap-1 rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-1.5 font-mono-tabular text-[10px] text-[var(--dcc-secondary)] hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
            >
              <CircleDot size={10} />
              <span>{ongoingGoalsCount}</span>
            </button>
          </div>
        )}
      </div>

      {/* Priority & Recency-Bucketed Unified Thread History */}
      <div className="flex-1 space-y-4 overflow-y-auto px-2 pb-3 pt-1">
        {groupedThreads.length === 0 ? (
          <div className="px-2.5 py-4 text-center text-[11.5px] leading-[1.6] text-[var(--dcc-muted)]">
            {priorityOnly
              ? '暂无置顶或运行中的对话线程'
              : '点击上方「新建对话」开启多任务并行线程，所有线程共享同一份记忆与系统指令。'}
          </div>
        ) : (
          groupedThreads.map((group) => (
            <section key={group.key} className="space-y-0.5">
              <div className="px-2.5 pb-1 text-[11px] font-medium text-[var(--dcc-muted)]">
                {group.label}
              </div>

              {group.threads.map((th) => (
                <UnifiedThreadRow
                  key={th.id}
                  thread={th}
                  active={railView === 'home' && activeThreadId === th.id}
                  menuOpen={menuThreadId === th.id}
                  onToggleMenu={() => setMenuThreadId((cur) => (cur === th.id ? null : th.id))}
                  onSelect={() => {
                    setMenuThreadId(null);
                    setRailView('home');
                    void selectThread(th.id);
                  }}
                  onRename={(nextTitle) => void renameThread(th.id, nextTitle)}
                  onTogglePin={() => togglePinThread(th.id)}
                  onSetDefaultInbox={() => void setDefaultInboxThread(th.id)}
                  onFork={() => void forkThread(th.id)}
                  onArchive={() => void archiveThread(th.id, true)}
                  onDelete={() => void deleteThread(th.id)}
                />
              ))}
            </section>
          ))
        )}

        {archivedThreads.length > 0 && (
          <section className="border-t border-[var(--dcc-divider)] pt-2">
            <button
              type="button"
              onClick={() => setArchivedOpen((v) => !v)}
              className="flex w-full items-center justify-between px-2 py-1 text-[10.5px] text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]"
            >
              <span className="flex items-center gap-1">
                {archivedOpen ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                <span>已归档 ({archivedThreads.length})</span>
              </span>
            </button>
            {archivedOpen && (
              <div className="mt-1 space-y-0.5">
                {archivedThreads.map((th) => (
                  <div
                    key={th.id}
                    className="flex items-center justify-between gap-1 rounded-[7px] px-2 py-1 text-[11.5px] text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)]"
                  >
                    <span className="truncate">{th.title}</span>
                    <div className="flex shrink-0 items-center gap-0.5">
                      <button
                        type="button"
                        onClick={() => void archiveThread(th.id, false)}
                        title="恢复对话"
                        className="grid h-5 w-5 place-items-center rounded hover:text-[var(--dcc-text)]"
                      >
                        <ArchiveRestore size={11} />
                      </button>
                      <button
                        type="button"
                        onClick={() => void deleteThread(th.id)}
                        title="永久删除"
                        className="grid h-5 w-5 place-items-center rounded hover:text-[#ef4444]"
                      >
                        <Trash2 size={11} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}
      </div>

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
