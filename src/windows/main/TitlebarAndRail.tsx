import { BUDDY_NAME } from '../../lib/buddyIdentity';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  BookOpen,
  CalendarCheck2,
  Compass,
  Copy,
  Layers,
  LayoutGrid,
  MessageCircle,
  Minus,
  Moon,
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

export function CustomTitlebar() {
  const { t } = useTranslation();
  const {
    railView,
    workspaceMode,
    rightPaneCollapsed,
    runtimeConfig,
    setRailView,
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
        className="flex min-w-0 items-center gap-2 text-[12px] font-medium text-[var(--dcc-secondary)]"
        data-tauri-drag-region
      >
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
    setRailView,
    theme,
    setTheme,
    feedItems,
    instances,
  } = useWorkbenchStore();
  const hasVisibleUpdate = useDesktopUpdaterStore((s) =>
    isDesktopUpdateIndicatorVisible(s),
  );

  const selectView = (view: RailViewId) => {
    setRailView(view);
  };

  const navBtnClass = (active: boolean) =>
    `relative grid h-[34px] w-[34px] place-items-center rounded-[9px] transition-colors ${
      active
        ? 'bg-[var(--dcc-rail-active)] text-[var(--dcc-rail-fg-active)]'
        : 'text-[var(--dcc-rail-fg)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
    }`;

  return (
    <aside className="relative z-20 flex w-[48px] shrink-0 flex-col items-center justify-between border-r border-[var(--dcc-divider)] bg-[var(--dcc-rail)] py-3 select-none">
      {/* Clean Monochrome Primary Rail (Zero DCC logo clutter — scales cleanly to 40+ DCCs) */}
      <div className="flex flex-col items-center gap-1.5">
        {/* #1 Chat */}
        <button
          type="button"
          onClick={() => selectView('home')}
          title="对话 (Chats)"
          aria-label="对话"
          className={navBtnClass(railView === 'home')}
        >
          <MessageCircle size={17.5} strokeWidth={1.75} />
        </button>

        {/* #2 Feed */}
        <button
          type="button"
          onClick={() => selectView('feed')}
          title="动态与热点 (Feed)"
          aria-label="动态与热点"
          className={navBtnClass(railView === 'feed')}
        >
          <Compass size={17.5} strokeWidth={1.75} />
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
          <BookOpen size={17} strokeWidth={1.75} />
        </button>

        {/* #4 Automations */}
        <button
          type="button"
          onClick={() => selectView('automations')}
          title="定时触发与自动化 (Automations)"
          aria-label="定时触发与自动化"
          className={navBtnClass(railView === 'automations')}
        >
          <CalendarCheck2 size={17} strokeWidth={1.75} />
        </button>

        {/* #5 Plugins & Gateway Center */}
        <button
          type="button"
          onClick={() => selectView('plugins')}
          title="插件：DCC-MCP 网关中心、插件目录与技能 (Plugins & Gateway)"
          aria-label="插件"
          className={navBtnClass(railView === 'plugins')}
        >
          <LayoutGrid size={17} strokeWidth={1.75} />
        </button>

        {/* #6 Codex+Dots Live DCC Scene Outliner & Files */}
        {workspaceMode === 'codex-dots' && (
          <button
            type="button"
            onClick={() => selectView('files')}
            title="DCC 实时场景大纲与工作区文件"
            aria-label="DCC 场景与文件"
            className={navBtnClass(railView === 'files')}
          >
            <Layers size={16.5} strokeWidth={1.75} />
            {instances.length > 0 && railView !== 'files' && (
              <span className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-[#22c55e]" />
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
            <Sun size={16.5} strokeWidth={1.75} />
          ) : (
            <Moon size={16.5} strokeWidth={1.75} />
          )}
        </button>

        <button
          type="button"
          onClick={() => selectView('settings')}
          title="设置 (Settings · Ctrl+,)"
          aria-label="设置"
          className={navBtnClass(railView === 'settings')}
        >
          <Settings size={16.5} strokeWidth={1.75} />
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
            <Power size={15.5} strokeWidth={1.75} />
          </button>
        )}
      </div>
    </aside>
  );
}
