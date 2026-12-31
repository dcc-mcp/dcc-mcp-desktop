import { BUDDY_NAME } from '../../lib/buddyIdentity';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChatIcon, DockRightIcon, LayersIcon, ThemeMoonIcon, ThemeSunIcon } from '@auroraview/icons/ui';
import {
  CalendarCheck2,
  ChevronLeft,
  ChevronRight,
  Compass,
  Copy,
  Users,
  GitPullRequest,
  GraduationCap,
  LayoutGrid,
  Minus,
  MonitorPlay,
  PanelLeftClose,
  PanelLeftOpen,
  Power,
  Search,
  Settings,
  Square,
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
import { useNavigationLabels } from './navigationLabels';
import { LayoutMore } from './LayoutMore';
import type { ChatLayout } from './useChatLayout';
import { useExternalSessionsStore } from '../../stores/useExternalSessionsStore';
import { QuietUpdateCorner } from '../../components/updater/QuietUpdateCorner';
import { resolveWorkspaceModePreset } from '../../config/workspaceModes';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import type { RailViewId } from '../../types/workbench';

export function AgentIdentity({ name }: { name: string }) {
  const { t } = useTranslation();
  return (
    <span className="flex min-w-0 items-baseline gap-2" data-tauri-drag-region>
      <span className="min-w-0 truncate" data-tauri-drag-region>{name}</span>
      <span className="hidden shrink-0 whitespace-nowrap text-xs text-[var(--dcc-muted)] sm:inline" data-tauri-drag-region>
        {t('cards.personalAgent')}
      </span>
    </span>
  );
}

export function CustomTitlebar({ showUpdates = false, chat }: { showUpdates?: boolean; chat?: ChatLayout }) {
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

  const restoreButton = chat?.restoreInTitlebar && (
    <button type="button" data-sidebar-restore onClick={chat.toggleSidebar}
      aria-label={t('conversationNav.open')} title={t('conversationNav.open')}
      className="grid size-7 shrink-0 place-items-center rounded-md text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)]">
      <PanelLeftOpen size={16} aria-hidden />
    </button>
  );

  if (!nativeTauri) {
    return chat ? (
      <div className="flex min-h-8 shrink-0 items-center justify-between gap-2 px-2 text-xs text-[var(--dcc-secondary)]">
        {restoreButton}
        <span className="min-w-0 flex-1 truncate">{BUDDY_NAME}</span>
        <LayoutMore chat={chat} />
      </div>
    ) : null;
  }

  const modePreset = resolveWorkspaceModePreset(workspaceMode);
  const quiet = chat && (chat.minimal || !chat.headerOpen);
  const rightClosed = chat ? !chat.rightOpen : rightPaneCollapsed;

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
        {!quiet && workspaceMode === 'studio' && (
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
        {restoreButton}
        <AgentIdentity name={runtimeConfig?.agentName || BUDDY_NAME} />
        {!quiet && <button
          type="button"
          onClick={() => setRailView('settings')}
          title={`当前工作台模式：${modePreset.name}（点击前往设置切换）`}
          className="ml-1 min-w-0 shrink-0 whitespace-nowrap rounded-lg border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 py-0.5 text-[11px] text-[var(--dcc-muted)] transition-colors hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
        >
          {modePreset.shortName}
        </button>}
      </div>

      <div className="flex shrink-0 items-center gap-0.5">
        {showUpdates && <QuietUpdateCorner />}
        {!quiet && <div className={chat ? 'hidden items-center gap-0.5 sm:flex' : 'contents'}>
        <button
          type="button"
          onClick={() => window.dispatchEvent(new CustomEvent('dcc:toggle-teaching-flow'))}
          className="grid h-[24px] w-[26px] place-items-center rounded text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
          title="教学引导模式（灵动岛）"
          aria-label="教学引导模式"
        >
          <GraduationCap size={13} />
        </button>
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
            onClick={chat?.toggleRightPane ?? toggleRightPane}
            data-tour-anchor="split"
            className={`grid h-[24px] w-[26px] place-items-center rounded transition-colors ${
              !rightClosed
                ? 'bg-[var(--dcc-active)] text-[var(--dcc-text)]'
                : 'text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
            }`}
            title={t('chat.toggleRightPaneTitle')}
          >
            <DockRightIcon decorative size={12.5} />
          </button>
        )}
        </div>}
        {chat && <LayoutMore chat={chat} />}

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

export function ActivityRail({ showUpdates = false, collapsed, onToggle }: {
  showUpdates?: boolean;
  collapsed?: boolean;
  onToggle?: () => void;
}) {
  const {
    railView,
    workspaceMode,
    sidebarCollapsed: savedCollapsed,
    setRailView,
    toggleSidebar: toggleSavedSidebar,
    openDccLiveViewportTab,
    theme,
    setTheme,
    feedItems,
    instances,
    needsYouCount,
  } = useWorkbenchStore();
  const nav = useNavigationLabels();
  const sidebarCollapsed = collapsed ?? savedCollapsed;
  const toggleSidebar = onToggle ?? toggleSavedSidebar;
  const selectView = (view: RailViewId) => {
    if (view === 'work') useExternalSessionsStore.getState().closeExternalSession();
    setRailView(view);
  };

  const navBtnClass = (active: boolean) =>
    `relative grid h-[34px] w-[34px] place-items-center rounded-[9px] transition-all active:scale-[0.95] ${
      active
        ? 'bg-[var(--dcc-rail-active)] text-[var(--dcc-rail-fg-active)]'
        : 'text-[var(--dcc-rail-fg)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
    }`;

  return (
    <aside className="dcc-scroll-none relative z-20 flex w-[48px] overflow-x-hidden overflow-y-auto shrink-0 flex-col items-center justify-between border-r border-[var(--dcc-divider)] bg-[var(--dcc-rail)] py-3 select-none">
      {/* Clean Monochrome Primary Rail (Zero DCC logo clutter — scales cleanly to 40+ DCCs) */}
      <div className="flex flex-col items-center gap-1.5">
        {/* Sidebar expand / collapse toggle for instant narrow-rail preview focus */}
        <button
          type="button"
          data-testid="rail-toggle-sidebar"
          data-sidebar-toggle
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
          <ChatIcon decorative size={16} strokeWidth={1.65} />
        </button>

        {/* #1b WorkTrackers & Needs You Inbox */}
        <button
          type="button"
          data-testid="rail-work-btn"
          onClick={() => selectView('work')}
          title={nav.work}
          aria-label={nav.work}
          className={navBtnClass(railView === 'work')}
        >
          <Users size={16} strokeWidth={1.65} />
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
          data-testid="sidebar-nav-plugins"
          onClick={() => selectView('plugins')}
          title={nav.plugins}
          aria-label={nav.plugins}
          className={navBtnClass(railView === 'plugins')}
        >
          <LayoutGrid size={16} strokeWidth={1.65} />
        </button>

        {/* #6 Global Deliverable Library & Live DCC Scene Outliner (all workspace modes) */}
        <button
          type="button"
          data-testid="rail-files-btn"
          onClick={() => selectView('files')}
          title={nav.files}
          aria-label={nav.files}
          className={navBtnClass(railView === 'files')}
        >
          <LayersIcon decorative size={16} strokeWidth={1.65} />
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
            <ThemeSunIcon decorative size={16} strokeWidth={1.65} />
          ) : (
            <ThemeMoonIcon decorative size={16} strokeWidth={1.65} />
          )}
        </button>

        {showUpdates && <QuietUpdateCorner />}
        <button
          type="button"
          onClick={() => selectView('settings')}
          title="设置 (Settings · Ctrl+,)"
          aria-label="设置"
          className={navBtnClass(railView === 'settings')}
        >
          <Settings size={16} strokeWidth={1.65} />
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
