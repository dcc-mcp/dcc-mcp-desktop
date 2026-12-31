import { useId, useLayoutEffect, useRef, useState } from 'react';
import { LayersGlyph } from '../../components/ui/choiceIcons';
import {
  BookOpen, CalendarClock, Check, CircleDot, Compass, GitPullRequest, GripVertical,
  LayoutGrid, Settings, Users, type LucideIcon,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  personalSidebar, sidebarNavigation, type SidebarDestination, type WorkspaceLayoutOverrides,
} from '../../config/workspaceModes';
import { useOverlayOcclusion } from '../../lib/useOverlayOcclusion';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import { useNavigationLabels } from './navigationLabels';
import { useSidebarReorder } from './useSidebarReorder';

export const shortcutIcons: Record<SidebarDestination, LucideIcon> = {
  work: Users, feed: Compass, plugins: LayoutGrid, files: LayersGlyph, goals: CircleDot,
  memory: BookOpen, automations: CalendarClock, assay: GitPullRequest,
};

function CheckCircle({ checked }: { checked: boolean }) {
  return <span aria-hidden className="dcc-sidebar-check">{checked && <Check size={12} strokeWidth={3} />}</span>;
}

export function SidebarShortcutEditor({ studio, sections, close, openSettings }: {
  studio: boolean;
  sections: boolean;
  close: () => void;
  openSettings: () => void;
}) {
  const nav = useNavigationLabels();
  const { t } = useTranslation();
  const overrides = useWorkbenchStore(state => state.layoutOverrides);
  const [draft, setDraft] = useState<WorkspaceLayoutOverrides>({});
  const done = useRef<HTMLButtonElement>(null);
  const moved = useRef<SidebarDestination | null>(null);
  const help = useId();
  const [announcement, announce] = useState('');
  useOverlayOcclusion(true);
  useLayoutEffect(() => { done.current?.focus(); }, []);

  const layout = {
    ...overrides, ...draft,
    minimalSections: { ...overrides.minimalSections, ...draft.minimalSections },
    sidebarNavigation: { ...overrides.sidebarNavigation, ...draft.sidebarNavigation },
  };
  const personal = personalSidebar(layout);
  const { order, enabled: visible, allPinned, profile } = studio ? sidebarNavigation(layout, true) : personal;
  const save = () => {
    if (Object.keys(draft).length) {
      const { updateLayoutOverride, layoutOverrides: current } = useWorkbenchStore.getState();
      updateLayoutOverride({
        ...draft,
        ...(draft.minimalSections && { minimalSections: { ...current.minimalSections, ...draft.minimalSections } }),
        ...(draft.sidebarNavigation && { sidebarNavigation: { ...current.sidebarNavigation, ...draft.sidebarNavigation } }),
      });
    }
    close();
  };
  const change = (nextOrder: SidebarDestination[], nextPinned: SidebarDestination[]) => {
    setDraft(prev => ({ ...prev, sidebarNavigation: {
      ...prev.sidebarNavigation, [profile]: { order: nextOrder, pinned: nextPinned },
    } }));
  };
  const move = (id: SidebarDestination, position: number) => {
    const from = visible.indexOf(id);
    if (from < 0 || position < 0 || position >= visible.length || position === from) return;
    const next = visible.filter(key => key !== id);
    next.splice(position, 0, id);
    moved.current = id;
    // Hidden entries keep their slots when visible rows are rearranged.
    change(order.map(key => next[visible.indexOf(key)] ?? key), allPinned);
    announce(t('sidebarCustomize.position', { name: nav[id], position: position + 1, total: visible.length,
      defaultValue: '{{name}}, position {{position}} of {{total}}' }));
  };
  const reorder = useSidebarReorder(profile + visible.join('/'), move);
  useLayoutEffect(() => {
    if (!moved.current) return;
    const grip = reorder.list.current?.querySelector<HTMLButtonElement>(`[data-sidebar-row="${moved.current}"] .dcc-sidebar-grip`);
    grip?.focus({ preventScroll: true });
    grip?.scrollIntoView({ block: 'nearest' });
    moved.current = null;
  });
  const hint = t('sidebarCustomize.help', { defaultValue: 'Drag or use the up and down arrows, Home or End.' });
  const options = [
    ['minimal', nav.minimal],
    ...(personal.minimal ? [['showUtilities', nav.utilities]] as const : []),
    ['showExternalSessions', nav.external],
    ['showCodeReview', t('sidebarCustomize.includeReview', { defaultValue: 'Include Code review' })],
    ['showSpacesShelf', nav.spaces],
    ['showSideChats', nav.chats],
    ['showDccGatewayStrip', nav.statusBar],
  ] as const;
  return (
    <section role="group" aria-label={nav.customize} data-testid="sidebar-customize-inline"
      className="dcc-sidebar-editor"
      onKeyDown={event => {
        if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        if (reorder.drop) reorder.cancel();
        else close();
      }}>
      <header className="dcc-sidebar-editor-heading dcc-sidebar-row flex items-center justify-between">
        <span className="min-w-0 truncate">{nav.customize}</span>
        <button type="button" ref={done} data-testid="sidebar-customize-done"
          className="shrink-0 whitespace-nowrap rounded-md px-1 font-medium text-[var(--dcc-link)]"
          onClick={save}>{t('chatLayout.done')}</button>
      </header>
      <div ref={reorder.list} data-testid="sidebar-shortcut-list"
        className="dcc-sidebar-editor-scroll dcc-scroll-thin min-h-0 overflow-x-hidden overflow-y-auto">
        <span className="sr-only" id={help}>{hint}</span>
        <span className="sr-only" role="status">{announcement}</span>
        {visible.map((id, index) => {
          const Icon = shortcutIcons[id];
          const checked = allPinned.includes(id);
          const grip = t('sidebarCustomize.drag', { name: nav[id], defaultValue: 'Reorder {{name}}' });
          return (
            <div key={id} data-sidebar-row={id} className="dcc-sidebar-edit-row flex min-w-0 items-center"
              data-dragging={reorder.drop?.from === index || undefined}
              data-drop={reorder.drop?.to === index && reorder.drop.from !== index
                ? reorder.drop.from < index ? 'after' : 'before' : undefined}>
              <button type="button" role="checkbox" aria-checked={checked} data-testid={`sidebar-pin-${id}`}
                aria-label={t('sidebarCustomize.pin', { name: nav[id], defaultValue: 'Pin {{name}} to the sidebar' })}
                className="dcc-sidebar-row flex min-w-0 flex-1 items-center text-left" title={nav[id]}
                onClick={() => change(order, checked ? allPinned.filter(key => key !== id) : [...allPinned, id])}>
                <CheckCircle checked={checked} />
                <Icon size={16} aria-hidden strokeWidth={1.7} />
                <span className="min-w-0 truncate">{nav[id]}</span>
              </button>
              <button type="button" data-testid={`sidebar-grip-${id}`} className="dcc-sidebar-grip"
                aria-label={grip} aria-keyshortcuts="ArrowUp ArrowDown Home End" aria-describedby={help}
                title={grip + ' · ' + hint} {...reorder.grip(id, index)}
                onKeyDown={event => {
                  if (reorder.drop || event.altKey || event.ctrlKey || event.metaKey) return;
                  const position = { ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: visible.length - 1 }[event.key];
                  if (typeof position !== 'number' || event.nativeEvent.isComposing) return;
                  event.preventDefault();
                  event.stopPropagation();
                  move(id, position);
                }}>
                <GripVertical aria-hidden size={15} />
              </button>
            </div>
          );
        })}
        {!studio && <details open={sections || undefined} className="dcc-sidebar-sections">
          <summary className="dcc-sidebar-row cursor-pointer truncate">
            {t('sidebarCustomize.sections', { defaultValue: 'Sidebar display options' })}
          </summary>
          {options.map(([key, label]) => (
            <button key={key} type="button" role="checkbox" aria-checked={personal[key]}
              data-testid={`sidebar-toggle-${key}`} className="dcc-sidebar-row flex w-full min-w-0 items-center"
              onClick={() => {
                if (key === 'minimal') setDraft(prev => ({ ...prev, minimalSidebar: !personal.minimal }));
                else if (personal.minimal) setDraft(prev => ({
                  ...prev, minimalSections: { ...prev.minimalSections, [key]: !personal[key] },
                }));
                else setDraft(prev => ({ ...prev, [key]: !personal[key] }));
              }}>
              <CheckCircle checked={personal[key]} />
              <span className="min-w-0 truncate">{label}</span>
            </button>
          ))}
          <button type="button" data-testid="sidebar-open-ext-settings"
            className="dcc-sidebar-row flex w-full min-w-0 items-center" onClick={() => { close(); openSettings(); }}>
            <Settings aria-hidden size={16} />
            <span className="min-w-0 truncate">{nav.externalSettings}</span>
          </button>
        </details>}
      </div>
    </section>
  );
}
