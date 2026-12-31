import { lazy, Suspense, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { DockRightIcon, MoreIcon } from '@auroraview/icons/ui';
import {
  ArrowLeft, Check, ChevronRight, FileSearch, History, Inbox, LayoutPanelLeft, PanelTop, Plus, RotateCcw, Settings, SlidersHorizontal,
} from 'lucide-react';
import { AnchoredPopover } from '../../components/ui/AnchoredPopover';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import { useNavigationLabels } from './navigationLabels';
import type { ChatLayout } from './useChatLayout';

const HomePreferencesDialog = lazy(() => import('./HomePreferencesDialog'));

export function LayoutMore({ chat }: { chat: ChatLayout }) {
  const nav = useNavigationLabels();
  const { t } = useTranslation();
  const id = useId();
  const anchor = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const [page, setPage] = useState<'more' | 'layout' | 'home' | null>(null);
  const open = page === 'more' || page === 'layout';
  const needsYou = useWorkbenchStore(state => state.needsYouCount);
  const pending = useWorkbenchStore(state => {
    const session = state.threads.find(thread => thread.id === state.activeThreadId)?.cuemeshSessionId;
    return session ? state.pendingApprovalsBySession[session]?.length ?? 0 : 0;
  });

  function close() {
    setPage(null);
    const target = returnFocus.current;
    returnFocus.current = null;
    (target?.isConnected ? target : anchor.current)?.focus({ preventScroll: true });
  }

  function action(run: () => void) {
    return () => {
      close();
      run();
    };
  }

  const title = page === 'layout' ? t('chatLayout.customize') : nav.more;
  const options = [
    { key: 'sidebar', checked: chat.expanded,
      change: () => chat.setPanels({ sidebarCollapsed: chat.expanded }, true) },
    { key: 'header', checked: chat.headerOpen, change: chat.toggleHeader },
    { key: 'right', checked: chat.rightOpen,
      change: () => chat.setPanels({ rightPaneCollapsed: chat.rightOpen }, true) },
  ];

  return <>
    <button ref={anchor} type="button" data-layout-more aria-label={nav.more} title={nav.more}
      aria-expanded={open} aria-haspopup="menu" aria-controls={open ? id : undefined}
      className="relative inline-flex h-7 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-lg px-2 text-xs text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
      onMouseDown={event => {
        const current = event.currentTarget.ownerDocument.activeElement;
        if (current instanceof HTMLTextAreaElement) {
          returnFocus.current = current;
          event.preventDefault();
        }
      }}
      onKeyDown={event => {
        if (event.key === 'ArrowDown') {
          event.preventDefault();
          setPage('more');
        }
      }}
      onClick={() => open ? close() : setPage('more')}>
      <MoreIcon decorative size={16} />
      <span className="hidden sm:inline">{nav.more}</span>
      {needsYou + pending > 0 && <span className="size-1.5 shrink-0 rounded-full bg-[var(--dcc-warning)]" />}
    </button>
    <AnchoredPopover key={page} open={open} id={id} role="menu" ariaLabel={title}
      anchorRef={anchor} side="bottom" align="end" margin={16} onClose={close}
      estimatedWidth={264} estimatedHeight={352} dataTestId="layout-more-menu"
      className="dcc-layout-menu dcc-scroll-thin dcc-picker-panel w-[min(264px,calc(100vw-32px))] overflow-y-auto rounded-xl border border-[var(--dcc-border-strong)] bg-[var(--dcc-popover)] p-1.5 text-sm">
      {page === 'layout' ? <>
        <button type="button" role="menuitem" onClick={() => setPage('more')}>
          <ArrowLeft size={15} />{nav.more}
        </button>
        {(['standard', 'minimal'] as const).map(mode => {
          const active = (mode === 'minimal') === chat.minimal;
          return <button type="button" key={mode} role="menuitemradio" aria-checked={active}
            data-layout-mode={mode} onClick={() => { if (!active) chat.selectLayout(mode); }}>
            <span>{t('chatLayout.' + mode)}</span>{active && <Check size={15} />}
          </button>;
        })}
        <hr />
        {options.map(option => (
          <button key={option.key} type="button" role="menuitemcheckbox" aria-checked={option.checked}
            data-layout-panel={option.key} onClick={option.change}>
            <span>{t('chatLayout.' + option.key)}</span>{option.checked && <Check size={15} />}
          </button>
        ))}
        <hr />
        <button type="button" role="menuitem" onClick={chat.resetLayout} data-layout-reset>
          <RotateCcw size={15} />{t('chatLayout.reset')}
        </button>
      </> : <>
        <button type="button" role="menuitem" onClick={action(chat.toggleSidebar)} aria-keyshortcuts="Control+B">
          <History size={15} />{t(chat.expanded ? 'conversationNav.close' : 'conversationNav.open')}
        </button>
        <button type="button" role="menuitem" onClick={action(() => {
          const state = useWorkbenchStore.getState();
          void state.createNewThread(state.activeAgentId || state.leadAgentId);
        })}>
          <Plus size={15} />{nav.newChat}
        </button>
        {pending > 0 && <button type="button" role="menuitem" data-layout-approvals onClick={action(() => {
          const decisions = document.getElementById('pending-approvals-anchor');
          decisions?.scrollIntoView({ block: 'nearest' });
          decisions?.querySelector('button')?.focus();
        })}><Inbox size={15} />{nav.waiting} ({pending})</button>}
        {needsYou > 0 && <button type="button" role="menuitem" onClick={action(() =>
          useWorkbenchStore.getState().setRailView('work'))}>
          <Inbox size={15} />{nav.needs_you} ({needsYou})
        </button>}
        <hr />
        <button type="button" role="menuitem" onClick={action(chat.toggleHeader)} data-layout-header>
          <PanelTop size={15} />{t(chat.headerOpen ? 'chatLayout.hideHeader' : 'chatLayout.showHeader')}
        </button>
        <button type="button" role="menuitem" onClick={action(chat.toggleRightPane)} aria-keyshortcuts={'Control+\\'}>
          <DockRightIcon decorative size={15} />{t(chat.rightOpen ? 'chatLayout.hideRight' : 'chatLayout.showRight')}
        </button>
        <button type="button" role="menuitem" aria-controls={id} data-layout-customize onClick={() => setPage('layout')}>
          <LayoutPanelLeft size={15} /><span>{t('chatLayout.customize')}</span><ChevronRight size={14} />
        </button>
        {!chat.minimal && <button type="button" role="menuitem" data-home-customize
          onClick={() => setPage('home')}>
          <SlidersHorizontal size={15} />{t('chatLayout.home')}<span aria-hidden>…</span>
        </button>}
        <hr />
        <button type="button" role="menuitem" onClick={action(() => useWorkbenchStore.getState().setFilePickerOpen(true))}>
          <FileSearch size={15} /><span>{t('filePicker.title')}</span>
        </button>
        <button type="button" role="menuitem" onClick={action(() => useWorkbenchStore.getState().setRailView('settings'))}>
          <Settings size={15} />{nav.settings}
        </button>
      </>}
    </AnchoredPopover>
    {page === 'home' && <Suspense fallback={null}><HomePreferencesDialog close={close} /></Suspense>}
  </>;
}
