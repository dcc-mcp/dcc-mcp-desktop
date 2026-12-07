import { useTranslation } from 'react-i18next';
import {
  BookOpen,
  CalendarCheck2,
  Compass,
  LayoutGrid,
  MessageCircle,
  Minus,
  Moon,
  PanelRight,
  Search,
  Settings,
  Square,
  Sun,
  X,
} from 'lucide-react';
import {
  isTauriRuntime,
  windowClose,
  windowMinimize,
  windowToggleMaximize,
} from '../../api/workbenchCommands';
import { switchWorkbenchMode } from '../../platform/platformAdapter';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import type { RailViewId } from '../../types/workbench';

export function CustomTitlebar() {
  const { t } = useTranslation();
  const {
    railView,
    rightPaneCollapsed,
    runtimeConfig,
    toggleRightPane,
    setFilePickerOpen,
  } = useWorkbenchStore();
  const nativeTauri = isTauriRuntime();

  if (!nativeTauri) {
    return null;
  }

  return (
    <header
      className="flex h-[32px] shrink-0 items-center justify-between border-b border-[var(--dcc-divider)] bg-[var(--dcc-titlebar)] pl-3 pr-1 select-none"
      data-tauri-drag-region
    >
      <div
        className="flex items-center gap-2 text-[12px] font-medium text-[var(--dcc-secondary)]"
        data-tauri-drag-region
      >
        <span>{runtimeConfig?.agentName || 'Voxy'} · Personal Agent</span>
      </div>

      <div className="flex items-center gap-0.5">
        <button
          type="button"
          onClick={() => switchWorkbenchMode('gateway')}
          className="mr-1 flex h-[22px] items-center gap-1 rounded border border-[var(--dcc-divider)] bg-[var(--dcc-surface)] px-2 text-[11px] text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
          title="切换到 Gateway Center 网关中心"
        >
          <LayoutGrid size={11.5} />
          <span>网关中心</span>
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
            onClick={toggleRightPane}
            className={`grid h-[24px] w-[26px] place-items-center rounded transition-colors ${
              !rightPaneCollapsed
                ? 'bg-[var(--dcc-active)] text-[var(--dcc-text)]'
                : 'text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
            }`}
            title="切换右侧内置容器"
          >
            <PanelRight size={12.5} />
          </button>
        )}

        <button
          type="button"
          onClick={windowMinimize}
          aria-label={t('titlebar.minimize')}
          className="grid h-[26px] w-[34px] place-items-center rounded text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
        >
          <Minus size={12.5} />
        </button>
        <button
          type="button"
          onClick={windowToggleMaximize}
          aria-label={t('titlebar.maximize')}
          className="grid h-[26px] w-[34px] place-items-center rounded text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
        >
          <Square size={10.5} />
        </button>
        <button
          type="button"
          onClick={windowClose}
          aria-label={t('titlebar.close')}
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
    setRailView,
    theme,
    setTheme,
    feedItems,
  } = useWorkbenchStore();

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
      {/* Clean 5-Icon Monochrome Primary Rail (Zero DCC logo clutter — scales cleanly to 40+ DCCs) */}
      <div className="flex flex-col items-center gap-1.5">
        {/* #1 对话 (Chat) */}
        <button
          type="button"
          onClick={() => selectView('home')}
          title="对话 (Chats)"
          aria-label="对话"
          className={navBtnClass(railView === 'home')}
        >
          <MessageCircle size={17.5} strokeWidth={1.75} />
        </button>

        {/* #2 动态 / 热点 (Feed) */}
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

        {/* #3 互通记忆 (Memory) */}
        <button
          type="button"
          onClick={() => selectView('memory')}
          title="互通记忆 (Memory)"
          aria-label="互通记忆"
          className={navBtnClass(railView === 'memory')}
        >
          <BookOpen size={17} strokeWidth={1.75} />
        </button>

        {/* #4 自动化与定时触发 (Automations) */}
        <button
          type="button"
          onClick={() => selectView('automations')}
          title="定时触发与自动化 (Automations)"
          aria-label="定时触发与自动化"
          className={navBtnClass(railView === 'automations')}
        >
          <CalendarCheck2 size={17} strokeWidth={1.75} />
        </button>

        {/* #5 自定义：插件 / 技能 / MCP 与网关 (Customize) */}
        <button
          type="button"
          onClick={() => selectView('plugins')}
          title="自定义：插件、技能与 MCP 网关 (Customize)"
          aria-label="自定义"
          className={navBtnClass(railView === 'plugins')}
        >
          <LayoutGrid size={17} strokeWidth={1.75} />
        </button>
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
          title="设置 (Settings)"
          aria-label="设置"
          className={navBtnClass(railView === 'settings')}
        >
          <Settings size={16.5} strokeWidth={1.75} />
        </button>
      </div>
    </aside>
  );
}
