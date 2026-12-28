import { useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { usePanelHeight } from './panelHeight';
import { PanelResizeHandle } from './PanelResizeHandle';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import type { ChatLayout } from './useChatLayout';
import { WorkspaceModeSidebar } from './WorkspaceModeSidebar';
import { ActivityRail } from './TitlebarAndRail';
import { InstanceSidebar } from './InstanceSidebar';

/** Animate the actual flex item. Keep the exiting drawer inert until its last visible frame. */
export function ChatNavigation({ chat, availableHeight = 0 }: { chat: ChatLayout; availableHeight?: number }) {
  const { t } = useTranslation();
  const height = usePanelHeight('stackedSidebarHeightPx', availableHeight);
  const { expanded, stacked, leftWidth, drawerWidth } = chat;
  const resize = stacked && expanded && height.max > height.min;
  const setup = useWorkbenchStore(state => state.dccSetupTargetId);
  const [retained, setRetained] = useState(expanded);
  const root = useRef<HTMLDivElement>(null);
  const focusToggle = useRef(false);

  useLayoutEffect(() => {
    if (focusToggle.current) {
      focusToggle.current = false;
      const target = root.current?.querySelector<HTMLButtonElement>(
        expanded ? '[data-chat-drawer] [data-sidebar-toggle]' : '[data-chat-rail] [data-sidebar-toggle]',
      );
      (target ?? globalThis.document?.querySelector<HTMLButtonElement>('[data-sidebar-restore], [data-layout-more]'))
        ?.focus({ preventScroll: true });
    }
    if (expanded || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      setRetained(expanded);
      return;
    }
    if (!retained) return;
    // A resize or a hidden window can cancel transitionend.
    const timer = window.setTimeout(() => setRetained(false), 260);
    return () => window.clearTimeout(timer);
  }, [expanded, retained]);

  const toggle = () => {
    focusToggle.current = !globalThis.document?.activeElement?.matches?.('.dcc-composer-box textarea');
    chat.toggleSidebar();
  };
  return (
    <div ref={root} className="dcc-chat-navigation relative min-h-0 shrink-0 overflow-clip"
      data-expanded={expanded} data-stacked={stacked || undefined}
      style={stacked ? {
        height: expanded && availableHeight ? height.value : undefined,
        transition: height.dragging ? 'none' : undefined,
      } : { width: leftWidth }}
      onMouseDownCapture={event => {
        if ((event.target as Element).closest('[data-sidebar-toggle]') &&
            event.currentTarget.ownerDocument.activeElement?.matches('.dcc-composer-box textarea')) {
          event.preventDefault();
        }
      }}
      onTransitionEnd={event => {
        if (event.target === event.currentTarget && !expanded) setRetained(false);
      }}>
      {(expanded || retained) && (
        <div data-chat-drawer inert={!expanded} aria-hidden={!expanded}
          className="dcc-scroll-thin absolute bottom-0 right-0 flex h-full min-h-0 overflow-x-hidden overflow-y-auto"
          style={{ width: stacked ? '100%' : drawerWidth }}>
          {setup
            ? <InstanceSidebar />
            : <WorkspaceModeSidebar collapsed={false} onToggle={toggle} width="100%" />}
        </div>
      )}
      {(chat.activityRail || chat.compactRail) && (
        <div className="absolute inset-y-0 left-0 flex" data-chat-rail>
          {chat.activityRail
            ? <ActivityRail showUpdates={!expanded} collapsed={!expanded} onToggle={toggle} />
            : <WorkspaceModeSidebar collapsed onToggle={toggle} />}
        </div>
      )}
      {resize && <div className="absolute inset-x-0 bottom-0 bg-[var(--dcc-sidebar)]">
        <PanelResizeHandle axis="y" label={t('panelSize.navigationHeight')} {...height.handle} />
      </div>}
    </div>
  );
}
