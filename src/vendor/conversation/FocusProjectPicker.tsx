// Copyright (c) 2026 Long Hao. MIT. Extracted from ProjectContextBar in
// dcc-mcp/dcc-mcp-desktop@ec6796699ce98a121c0c20948356b16e0194ece6.
import {
  useCallback, useId, useLayoutEffect, useRef, useState,
  type ComponentType, type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Folder, FolderOpen, Search, X } from 'lucide-react';

export interface FocusProject {
  id: string;
  label: string;
}

export interface FocusProjectPickerProps {
  selected?: FocusProject | null;
  recent?: readonly FocusProject[] | null;
  disabled?: boolean;
  onSelect?: (id: string) => void;
  onBrowse?: () => void;
  onClear?: () => void;
}

type OpenAt = 'first' | 'last' | null;

export interface FocusProjectPanelProps {
  id: string;
  label: string;
  anchor: RefObject<HTMLButtonElement | null>;
  close: (restoreFocus?: boolean) => void;
  last: boolean;
  children: ReactNode;
}

const defaults = {
  choose: '选择项目', change: '更换工作区', search: '搜索项目', placeholder: '搜索项目…',
  browse: '添加本地文件夹…', recent: '最近项目', empty: '没有匹配的项目', clear: '取消选择',
  selectedFallback: '已选工作区',
};

/** Desktop owns its native overlay, translated labels, path form and workspace actions. */
interface DesktopPresentation {
  panel: ComponentType<FocusProjectPanelProps>;
  anchor: RefObject<HTMLButtonElement | null>;
  openAt: OpenAt;
  onOpenChange: (value: OpenAt) => void;
  compact: boolean;
  title: string;
  labels: Omit<typeof defaults, 'change' | 'empty'>;
  description: (project: FocusProject) => string;
  renderSearch: (field: ReactNode, query: string) => ReactNode;
  footer: ReactNode;
}

type PickerProps = FocusProjectPickerProps & { desktop?: DesktopPresentation };

function composing(event: KeyboardEvent) {
  return event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229;
}

/** All three Desktop context triggers share one active anchor and the same keyboard contract. */
export function focusPickerTrigger(
  anchor: FocusProjectPanelProps['anchor'],
  id: string,
  open: boolean,
  setOpen: (edge: OpenAt) => void,
) {
  return {
    'aria-haspopup': 'dialog' as const,
    'aria-expanded': open,
    'aria-controls': open ? id : undefined,
    onClick(event: MouseEvent<HTMLButtonElement>) {
      anchor.current = event.currentTarget;
      setOpen(open ? null : 'first');
    },
    onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
      if (composing(event) || event.defaultPrevented) return;
      if (event.key === 'Escape' && open) {
        event.preventDefault();
        event.stopPropagation();
        anchor.current?.focus({ preventScroll: true });
        setOpen(null);
      } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        event.preventDefault();
        event.stopPropagation();
        anchor.current = event.currentTarget;
        setOpen(event.key === 'ArrowUp' ? 'last' : 'first');
      }
    },
  };
}

/** Shared by the project, work location and branch panels. */
export function FocusPickerOptions({ last, close, children }: Pick<FocusProjectPanelProps, 'last' | 'close' | 'children'>) {
  const body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    // Desktop's portal stays hidden until its first measurement.
    const focus = () => {
      const panel = body.current;
      if (!panel) return;
      const items = Array.from(panel.querySelectorAll<HTMLElement>('input:enabled, button:enabled'));
      (items.at(last ? -1 : 0) ?? panel).focus();
    };
    if (typeof window === 'undefined' || !window.requestAnimationFrame) return focus();
    const frame = window.requestAnimationFrame(focus);
    return () => window.cancelAnimationFrame(frame);
  }, [last]);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (composing(event) || event.defaultPrevented) return;
    const { key, currentTarget, target } = event;
    if (key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close(true);
      return;
    }
    if (!['ArrowUp', 'ArrowDown', 'Home', 'End', 'Tab'].includes(key)) return;
    const items = Array.from(currentTarget.querySelectorAll<HTMLElement>('input:enabled, button:enabled'));
    const index = items.indexOf(target as HTMLElement);
    if (key === 'Tab') {
      if (!items.length || (event.shiftKey ? index <= 0 : index === items.length - 1)) close(true);
      return;
    }
    if ((key === 'Home' || key === 'End') && (target as HTMLElement).tagName === 'INPUT') return;
    if (!items.length) return;
    event.preventDefault();
    event.stopPropagation();
    const next = key === 'Home' ? 0 : key === 'End' ? items.length - 1
      : key === 'ArrowUp' ? (index <= 0 ? items.length - 1 : index - 1) : (index + 1) % items.length;
    items[next].focus();
  }

  return <div ref={body} tabIndex={-1} onKeyDown={onKeyDown} className="dcc-context-options">
    {children}
  </div>;
}

/** Viewport coordinates are converted once to the mounted panel's logical CSS pixels. */
export function projectPopupPosition(
  anchor: Pick<DOMRect, 'top' | 'bottom' | 'left'>,
  bounds: Pick<DOMRect, 'top' | 'bottom' | 'left' | 'right'>,
  scale = 1,
) {
  const margin = 12, gap = 6;
  const left = bounds.left / scale + margin;
  const right = bounds.right / scale - margin;
  const width = Math.max(0, Math.min(312, right - left));
  const above = (anchor.top - bounds.top) / scale - margin - gap;
  const below = (bounds.bottom - anchor.bottom) / scale - margin - gap;
  const up = above >= 356 || above >= below;
  return {
    left: Math.max(left, Math.min(anchor.left / scale, right - width)),
    top: up ? anchor.top / scale - gap : anchor.bottom / scale + gap,
    width, maxHeight: Math.max(0, Math.min(356, up ? above : below)),
    translate: up ? '0 -100%' : 'none',
  };
}

function EmbeddedPanel({ id, label, anchor, close, last, children }: FocusProjectPanelProps) {
  const panel = useRef<HTMLDivElement>(null);
  const button = anchor.current;
  const doc = button?.ownerDocument;
  // Leave the message form and its clipping ancestors, retaining the local theme and Qt zoom.
  const host = button?.closest<HTMLElement>('.cm-workbench, [data-dcc-host]') ?? doc?.body;
  useLayoutEffect(() => {
    const node = panel.current;
    const win = doc?.defaultView;
    if (!node || !win || !host || !button) return;
    const viewport = win.visualViewport;
    const mount = button.closest('#root');
    const place = () => {
      const area = host.getBoundingClientRect();
      const rect = button.getBoundingClientRect();
      const left = viewport?.offsetLeft ?? 0, top = viewport?.offsetTop ?? 0;
      const bounds = {
        left: Math.max(left, area.left), top: Math.max(top, area.top),
        right: Math.min(left + (viewport?.width ?? win.innerWidth), area.right),
        bottom: Math.min(top + (viewport?.height ?? win.innerHeight), area.bottom),
      };
      if (!button.isConnected || rect.bottom <= bounds.top || rect.top >= bounds.bottom ||
          rect.right <= bounds.left || rect.left >= bounds.right) return close();
      const zoom = Number(win.getComputedStyle(button).getPropertyValue('--dc-qt-scale'));
      const box = projectPopupPosition(rect, bounds, zoom > 0 && Number.isFinite(zoom) ? zoom : 1);
      Object.assign(node.style, {
        left: box.left + 'px', top: box.top + 'px', width: box.width + 'px',
        maxHeight: box.maxHeight + 'px', translate: box.translate,
      });
    };
    const outside = (event: Event) => {
      const path = event.composedPath();
      if (!path.includes(button) && !path.includes(node)) close();
    };
    place();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place);
    observer?.observe(host);
    observer?.observe(button);
    mount?.addEventListener('dcc-buddy:reading-fit', place);
    win.addEventListener('resize', place);
    win.addEventListener('scroll', place, true);
    viewport?.addEventListener('resize', place);
    viewport?.addEventListener('scroll', place);
    doc.addEventListener('pointerdown', outside, true);
    doc.addEventListener('focusin', outside, true);
    return () => {
      observer?.disconnect();
      mount?.removeEventListener('dcc-buddy:reading-fit', place);
      win.removeEventListener('resize', place);
      win.removeEventListener('scroll', place, true);
      viewport?.removeEventListener('resize', place);
      viewport?.removeEventListener('scroll', place);
      doc.removeEventListener('pointerdown', outside, true);
      doc.removeEventListener('focusin', outside, true);
    };
  }, [button, host, doc, close]);
  if (!host) return null;
  return createPortal(
    <div ref={panel} className="dcc-context-popover dc-project-popup" role="dialog" id={id}
      aria-label={label} data-testid="project-context-popover">
      <FocusPickerOptions last={last} close={close}>{children}</FocusPickerOptions>
    </div>, host,
  );
}

// The embedded host supplies handles and public display names. Paths, including
// those copied into the search box, cannot become selectable project records.
function validProjectId(project: FocusProject | null | undefined): project is FocusProject {
  return !!project && typeof project.id === 'string' && !!project.id.trim() &&
    !/[\\/\u0000-\u001f\u007f]/u.test(project.id);
}

function publicLabel(label: unknown): label is string {
  return typeof label === 'string' && !!label.trim() && !/[\\/:\u0000-\u001f\u007f]/u.test(label);
}

function publicProject(project: FocusProject | null | undefined): project is FocusProject {
  return validProjectId(project) && publicLabel(project.label);
}

export function matchingProjects(recent: FocusProjectPickerProps['recent'], query: string) {
  const filter = query.trim().toLowerCase();
  const seen = new Set<string>();
  return (recent ?? []).filter(project => {
    if (!publicProject(project) || seen.has(project.id)) return false;
    seen.add(project.id);
    return project.label.toLowerCase().includes(filter);
  });
}

function ProjectChoices({ selected, recent, onSelect, onBrowse, onClear, desktop, close }:
  PickerProps & { close: (restoreFocus?: boolean) => void }) {
  const [query, setQuery] = useState('');
  const ime = useRef(false);
  const labels = desktop?.labels ?? defaults;
  const filter = query.trim().toLowerCase();
  const matches = !onSelect ? [] : desktop
    ? (recent ?? []).filter(item => desktop.description(item).toLowerCase().includes(filter))
    : matchingProjects(recent, query);
  const choose = (project: FocusProject) => {
    close(true);
    onSelect?.(project.id);
  };
  const field = <>
    <Search size={14} aria-hidden />
    <input value={query} onChange={event => setQuery(event.target.value)}
      aria-label={labels.search} placeholder={labels.placeholder} autoComplete="off"
      onCompositionStart={() => { ime.current = true; }}
      onCompositionEnd={() => { ime.current = false; }}
      onKeyDown={event => {
        if (ime.current || composing(event)) {
          event.stopPropagation();
          return;
        }
        if (desktop || event.key !== 'Enter' || event.defaultPrevented) return;
        event.preventDefault();
        event.stopPropagation();
        if (filter && matches.length === 1) choose(matches[0]);
      }} />
  </>;
  return <>
    {desktop ? desktop.renderSearch(field, query) : <div className="dcc-context-search">{field}</div>}
    {onBrowse && <button type="button" onClick={() => { close(true); onBrowse(); }}>
      <FolderOpen size={16} aria-hidden />
      <span className="dcc-context-name">{labels.browse}</span>
    </button>}
    {matches.length > 0 && <p>{labels.recent}</p>}
    {matches.map(project => {
      const active = project.id === selected?.id;
      const detail = desktop?.description(project);
      return <button key={project.id} type="button" aria-pressed={active} title={detail || project.label}
        onClick={() => choose(project)}>
        <Folder size={16} aria-hidden />
        <span className="dcc-context-description">
          <span>{project.label}</span>{detail && <small>{detail}</small>}
        </span>
        {active && <Check size={14} aria-hidden />}
      </button>;
    })}
    {!desktop && !matches.length && filter && <p role="status">{defaults.empty}</p>}
    {selected && onClear && <button type="button" title={desktop?.title || selected.label}
      onClick={() => { close(true); onClear(); }}>
      <X size={15} aria-hidden /><span className="dcc-context-name">{labels.clear}</span>
    </button>}
    {desktop?.footer}
  </>;
}

/** The selection is controlled by the host. No optimistic project change or automatic browsing. */
export function FocusProjectPicker(props: PickerProps) {
  const { desktop, disabled, onSelect, onBrowse, onClear } = props;
  const selected = desktop ? props.selected
    : !validProjectId(props.selected) ? null
    : publicLabel(props.selected.label) ? props.selected
    : { id: props.selected.id, label: defaults.selectedFallback };
  const labels = desktop?.labels ?? defaults;
  const localAnchor = useRef<HTMLButtonElement>(null);
  const anchor = desktop?.anchor ?? localAnchor;
  const id = useId();
  const [local, setLocal] = useState<OpenAt>(null);
  const setOpen = desktop?.onOpenChange ?? setLocal;
  const openAt = desktop ? desktop.openAt : local;
  const close = useCallback((restoreFocus = false) => {
    if (restoreFocus) anchor.current?.focus({ preventScroll: true });
    setOpen(null);
  }, [anchor, setOpen]);
  const locked = !!disabled || (!desktop && !onBrowse && !(selected && onClear) &&
    !(onSelect && props.recent?.some(publicProject)));
  useLayoutEffect(() => { setLocal(null); }, [locked, selected?.id]);
  const open = !locked && openAt !== null;
  const label = selected ? defaults.change : labels.choose;
  const title = desktop?.title ?? selected?.label ?? label;
  const Panel = desktop?.panel ?? EmbeddedPanel;
  const trigger = <button ref={desktop ? undefined : localAnchor} type="button"
    className="dcc-context-trigger dc-project-trigger" data-context-trigger="project"
    {...focusPickerTrigger(anchor, id, open, setOpen)}
    aria-label={desktop ? labels.search + ' · ' + title : label}
    aria-description={desktop ? undefined : selected?.label} title={title} disabled={locked}>
    <Folder size={desktop && !desktop.compact ? 13 : 16} aria-hidden />
    <span className="dcc-context-name av-agent-project-label">{selected?.label ?? labels.choose}</span>
    <ChevronDown className="dcc-context-chevron" size={12} aria-hidden />
  </button>;
  return <>
    {desktop ? trigger : <span className="av-agent-project dc-project-picker" data-dcc-slot="workspace">
      {trigger}
      {selected && onClear && <button type="button" className="av-agent-project-clear"
        aria-label="移除工作区" title={labels.clear} disabled={locked}
        onClick={() => { close(true); onClear(); }}><X size={14} aria-hidden /></button>}
    </span>}
    {open && <Panel id={id} label={labels.search} anchor={anchor} last={openAt === 'last'} close={close}>
      <ProjectChoices {...props} selected={selected} close={close} />
    </Panel>}
  </>;
}
