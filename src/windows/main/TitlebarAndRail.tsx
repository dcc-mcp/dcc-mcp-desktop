import { BUDDY_NAME } from '../../lib/buddyIdentity';
import { lazy, Suspense, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  BookOpen,
  CalendarCheck2,
  ChevronLeft,
  ChevronRight,
  Compass,
  Copy,
  FolderKanban,
  GitPullRequest,
  GraduationCap,
  Layers,
  LayoutGrid,
  MessageCircle,
  Minus,
  MonitorPlay,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRight,
  Power,
  Search,
  Settings,
  Square,
  Sun,
  X,
} from 'lucide-react';
import {
  isTauriRuntime,
  subscribeWindowMaximized,
  windowMinimize,
  windowToggleMaximize,
} from '../../api/workbenchCommands';
import {
  openDesktopQuitConfirm,
  requestDesktopWindowClose,
} from '../../components/shell/DesktopExitPrompt';
import { DesktopUpdateIndicator } from '../../components/updater/DesktopUpdateIndicator';
import { resolveWorkspaceModePreset } from '../../config/workspaceModes';
import {
  isDesktopUpdateIndicatorVisible,
  useDesktopUpdaterStore,
} from '../../services/desktopUpdater';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import type { RailViewId } from '../../types/workbench';

const DccOnboarding = lazy(() => import('../../components/teaching/DccOnboarding'));

export function CustomTitlebar() {
  const [guideOpen, setGuideOpen] = useState(false);
  const { t } = useTranslation();
  const {
    railView,
    workspaceMode,
    rightPaneCollapsed,
    runtimeConfig,
    navHistory,
    navHistoryIndex,
    setRailView,
    navigateBack,
    navigateForward,
    toggleRightPane,
    setFilePickerOpen,
  } = useWorkbenchStore();
  const nativeTauri = isTauriRuntime();
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    if (!nativeTauri) return;
    const unlistenPromise = subscribeWindowMaximized(setMaximized);
    return () => {
      void unlistenPromise.then((fn) => fn());
    };
  }, [nativeTauri]);

  if (!nativeTauri) {
    return null;
  }

  const modePreset = resolveWorkspaceModePreset(workspaceMode);

  return (
    <header
      className="flex h-[32px] shrink-0 items-center justify-between border-b border-[var(--dcc-divider)] bg-[var(--dcc-titlebar)] pl-3 pr-1 select-none"
      data-tauri-drag-region
      onDoubleClick={(ev) => {
        if ((ev.target as HTMLElement | null)?.closest('button')) return;
        void windowToggleMaximize();
      }}
    >
      <div
        className="flex min-w-0 items-center gap-1.5 text-[12px] font-medium text-[var(--dcc-secondary)]"
        data-tauri-drag-region
      >
        {workspaceMode === 'studio' && (
          <div className="mr-1 flex shrink-0 items-center gap-0.5">
            <button
              type="button"
              disabled={navHistoryIndex <= 0}
              onClick={() => void navigateBack()}
              title="返回上一视图 (Alt+←)"
              aria-label="返回上一视图"
              className="grid h-[22px] w-[22px] place-items-center rounded text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)] disabled:opacity-35"
            >
              <ChevronLeft size={13} />
            </button>
            <button
              type="button"
              disabled={navHistoryIndex >= navHistory.length - 1}
              onClick={() => void navigateForward()}
              title="前进下一视图 (Alt+→)"
              aria-label="前进下一视图"
              className="grid h-[22px] w-[22px] place-items-center rounded text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)] disabled:opacity-35"
            >
              <ChevronRight size={13} />
            </button>
          </div>
        )}
        <span className="truncate" data-tauri-drag-region>
          {runtimeConfig?.agentName || BUDDY_NAME} · Personal Agent
        </span>
        <button
          type="button"
          onClick={() => setRailView('settings')}
          title={`当前工作台模式：${modePreset.name}（点击前往设置切换）`}
          className="rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 py-[1px] font-mono-tabular text-[10px] text-[var(--dcc-muted)] transition-colors hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
        >
          {modePreset.shortName}
        </button>
      </div>

      <div className="flex shrink-0 items-center gap-0.5">
        <DesktopUpdateIndicator />
        <button
          type="button"
          onClick={() => setGuideOpen(true)}
          className="inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded px-2 text-xs text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
          title="连接创作软件或查看工作台导览"
          aria-haspopup="dialog"
        >
          <GraduationCap size={14} aria-hidden />
          新手引导
        </button>
        {guideOpen && (
          <Suspense fallback={null}>
            <DccOnboarding onClose={() => setGuideOpen(false)} />
          </Suspense>
        )}
        <button
          type="button"
          onClick={() => setFilePickerOpen(true)}
          className="grid h-[24px] w-[26px] place-items-center rounded text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
          title={`${t('filePicker.title')} (Ctrl+P)`}
        >
          <Search size={12.5} />
        </button>

        {railView === 'home' && (
          <button
            type="button"
            onClick={toggleRightPane}
            className={`grid h-[24px] w-[26px] place-items-center rounded transition-colors ${
              !rightPaneCollapsed
                ? 'bg-[var(--dcc-active)] text-[var(--dcc-text)]'
                : 'text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
            }`}
            title="切换右侧内置容器 (Ctrl+\)"
          >
            <PanelRight size={12.5} />
          </button>
        )}

        <button
          type="button"
          onClick={windowMinimize}
          aria-label={t('titlebar.minimize')}
          title={t('titlebar.minimize')}
          className="grid h-[26px] w-[34px] place-items-center rounded text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
        >
          <Minus size={12.5} />
        </button>
        <button
          type="button"
          onClick={windowToggleMaximize}
          aria-label={maximized ? '还原窗口' : t('titlebar.maximize')}
          title={maximized ? '还原窗口' : t('titlebar.maximize')}
          className="grid h-[26px] w-[34px] place-items-center rounded text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
        >
          {maximized ? <Copy size={10.5} /> : <Square size={10.5} />}
        </button>
        <button
          type="button"
          onClick={requestDesktopWindowClose}
          aria-label={t('titlebar.close')}
          title={t('titlebar.close')}
          className="grid h-[26px] w-[34px] place-items-center rounded text-[var(--dcc-muted)] hover:bg-[#ef4444] hover:text-white"
        >
          <X size={13.5} />
        </button>
      </div>
    </header>
  );
}

export function ActivityRail() {
  const {
    railView,
    workspaceMode,
    sidebarCollapsed,
    setRailView,
    toggleSidebar,
    openDccLiveViewportTab,
    theme,
    setTheme,
    feedItems,
    instances,
    needsYouCount,
  } = useWorkbenchStore();
  const hasVisibleUpdate = useDesktopUpdaterStore((s) =>
    isDesktopUpdateIndicatorVisible(s),
  );

  const selectView = (view: RailViewId) => {
    setRailView(view);
  };

  const navBtnClass = (active: boolean) =>
    `relative grid h-[34px] w-[34px] place-items-center rounded-[9px] transition-all active:scale-[0.95] ${
      active
        ? 'bg-[var(--dcc-rail-active)] text-[var(--dcc-rail-fg-active)]'
        : 'text-[var(--dcc-rail-fg)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
    }`;

  return (
    <aside className="relative z-20 flex w-[48px] shrink-0 flex-col items-center justify-between border-r border-[var(--dcc-divider)] bg-[var(--dcc-rail)] py-3 select-none">
      {/* Clean Monochrome Primary Rail (Zero DCC logo clutter — scales cleanly to 40+ DCCs) */}
      <div className="flex flex-col items-center gap-1.5">
        {/* Sidebar expand / collapse toggle for instant narrow-rail preview focus */}
        <button
          type="button"
          data-testid="rail-toggle-sidebar"
          onClick={toggleSidebar}
          title={sidebarCollapsed ? '展开侧边栏 (Ctrl+B)' : '收起为窄边栏以放大预览区 (Ctrl+B)'}
          aria-label={sidebarCollapsed ? '展开侧边栏' : '收起为窄边栏'}
          className={navBtnClass(!sidebarCollapsed)}
        >
          {sidebarCollapsed ? (
            <PanelLeftOpen size={16} strokeWidth={1.65} />
          ) : (
            <PanelLeftClose size={16} strokeWidth={1.65} />
          )}
        </button>

        {/* #1 Chat */}
        <button
          type="button"
          onClick={() => selectView('home')}
          title="对话 (Chats)"
          aria-label="对话"
          className={navBtnClass(railView === 'home')}
        >
          <MessageCircle size={16} strokeWidth={1.65} />
        </button>

        {/* #1b WorkTrackers & Needs You Inbox */}
        <button
          type="button"
          data-testid="rail-work-btn"
          onClick={() => selectView('work')}
          title="任务追踪与 Needs You 审批 (WorkTrackers)"
          aria-label="任务追踪与审批"
          className={navBtnClass(railView === 'work')}
        >
          <FolderKanban size={16} strokeWidth={1.65} />
          {needsYouCount > 0 && railView !== 'work' && (
            <span className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-[var(--dcc-deferred)]" />
          )}
        </button>

        {/* #2 Feed */}
        <button
          type="button"
          onClick={() => selectView('feed')}
          title="动态与热点 (Feed)"
          aria-label="动态与热点"
          className={navBtnClass(railView === 'feed')}
        >
          <Compass size={16} strokeWidth={1.65} />
          {feedItems.length > 0 && railView !== 'feed' && (
            <span className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-[var(--dcc-text)] opacity-55" />
          )}
        </button>

        {/* #3 Memory */}
        <button
          type="button"
          onClick={() => selectView('memory')}
          title="互通记忆 (Memory)"
          aria-label="互通记忆"
          className={navBtnClass(railView === 'memory')}
        >
          <BookOpen size={16} strokeWidth={1.65} />
        </button>

        {/* #4 Automations */}
        <button
          type="button"
          onClick={() => selectView('automations')}
          title="定时触发与自动化 (Automations)"
          aria-label="定时触发与自动化"
          className={navBtnClass(railView === 'automations')}
        >
          <CalendarCheck2 size={16} strokeWidth={1.65} />
        </button>

        {/* #4b Codex-style Code Review & PR Status */}
        <button
          type="button"
          data-testid="rail-nav-assay"
          onClick={() => selectView('assay')}
          title="代码审查：Pull Request 状态追踪与 StageCut Hook (Code Review)"
          aria-label="代码审查"
          className={navBtnClass(railView === 'assay')}
        >
          <GitPullRequest size={16} strokeWidth={1.65} />
          {railView !== 'assay' && (
            <span className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-[var(--dcc-pr-ready)]" />
          )}
        </button>

        {/* #5 Plugins & Gateway Center */}
        <button
          type="button"
          onClick={() => selectView('plugins')}
          title="插件：DCC-MCP 网关中心、插件目录与技能 (Plugins & Gateway)"
          aria-label="插件"
          className={navBtnClass(railView === 'plugins')}
        >
          <LayoutGrid size={16} strokeWidth={1.65} />
        </button>

        {/* #6 Global Deliverable Library & Live DCC Scene Outliner (all workspace modes) */}
        <button
          type="button"
          data-testid="rail-files-btn"
          onClick={() => selectView('files')}
          title="全局产物库 Library 与 DCC 实时场景"
          aria-label="全局产物库"
          className={navBtnClass(railView === 'files')}
        >
          <Layers size={16} strokeWidth={1.65} />
          {instances.length > 0 && railView !== 'files' && (
            <span className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-[var(--dcc-connected)]" />
          )}
        </button>

        {/* #7 Studio Quick Live DCC Viewport */}
        {workspaceMode === 'studio' && (
          <button
            type="button"
            data-testid="rail-open-dcc-viewport"
            onClick={() => {
              selectView('home');
              const firstOnline = instances.find((i) => i.online) ?? instances[0];
              const app = firstOnline?.dccApp || 'maya';
              const pidMatch = firstOnline?.name?.match(/\bpid\s+(\d+)\b/i);
              openDccLiveViewportTab(
                app,
                firstOnline ? `${firstOnline.name} 实时视口` : 'MAYA 实时视口',
                pidMatch ? Number(pidMatch[1]) : undefined,
              );
            }}
            title="打开右侧实时 DCC 视口预览"
            aria-label="实时 DCC 视口"
            className={navBtnClass(false)}
          >
            <MonitorPlay size={16} strokeWidth={1.65} />
            {instances.some((i) => i.online) && (
              <span className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-[var(--dcc-connected)]" />
            )}
          </button>
        )}
      </div>

      {/* Bottom: Theme Toggle + Settings */}
      <div className="flex flex-col items-center gap-1.5">
        <button
          type="button"
          onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
          title={theme === 'dark' ? '切换为浅色主题 (Daylight)' : '切换为哑光深色主题 (Dark)'}
          aria-label="切换浅色或深色主题"
          className={navBtnClass(false)}
        >
          {theme === 'dark' ? (
            <Sun size={16} strokeWidth={1.65} />
          ) : (
            <Moon size={16} strokeWidth={1.65} />
          )}
        </button>

        <button
          type="button"
          onClick={() => selectView('settings')}
          title="设置 (Settings · Ctrl+,)"
          aria-label="设置"
          className={navBtnClass(railView === 'settings')}
        >
          <Settings size={16} strokeWidth={1.65} />
          {hasVisibleUpdate && railView !== 'settings' && (
            <span
              data-testid="rail-update-dot"
              className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-[var(--dcc-text)]"
            />
          )}
        </button>

        {isTauriRuntime() && (
          <button
            type="button"
            onClick={openDesktopQuitConfirm}
            title="彻底退出 DCC Buddy 并关闭托管服务"
            aria-label="退出客户端"
            className={navBtnClass(false)}
          >
            <Power size={15.5} strokeWidth={1.65} />
          </button>
        )}
      </div>
    </aside>
  );
}
