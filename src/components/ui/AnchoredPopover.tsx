import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { useOverlayOcclusion } from '../../lib/useOverlayOcclusion';

export interface AnchorRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
}

export interface ViewportBounds {
  width: number;
  height: number;
}

type PopoverSide = 'bottom' | 'top' | 'right' | 'left';

export interface PopoverLayoutOptions {
  side?: PopoverSide;
  align?: 'start' | 'end' | 'center';
  offset?: number;
  margin?: number;
  /** Limit a scrollable vertical sheet to the room above or below its trigger. */
  fitAvailable?: boolean;
}

export interface ClampedPopoverPosition {
  left: number;
  top: number;
  resolvedSide: PopoverSide;
  maxHeight?: number;
}

/**
 * Pure geometry helper that anchors a popover panel to a trigger rect and
 * flips it to the opposite side when that fits, then clamps both axes.
 */
export function computeClampedPopoverPosition(
  anchor: AnchorRect,
  panel: { width: number; height: number },
  viewport: ViewportBounds,
  options: PopoverLayoutOptions = {},
): ClampedPopoverPosition {
  const side = options.side ?? 'bottom';
  const align = options.align ?? 'start';
  const offset = options.offset ?? 6;
  const margin = options.margin ?? 8;

  const usableWidth = Math.max(0, viewport.width - margin * 2);
  const usableHeight = Math.max(0, viewport.height - margin * 2);
  const clampedWidth = Math.min(Math.max(0, panel.width), usableWidth);
  const horizontal = side === 'left' || side === 'right';
  const cap = options.fitAvailable && !horizontal
    ? Math.min(usableHeight, Math.max(0, Math.floor(Math.max(anchor.top, viewport.height - anchor.bottom) - margin - offset)))
    : undefined;
  const clampedHeight = Math.min(Math.max(0, panel.height), cap ?? usableHeight);
  const preferAfter = side === 'right' || side === 'bottom';
  const length = horizontal ? clampedWidth : clampedHeight;
  const before = (horizontal ? anchor.left : anchor.top) - offset - length;
  const after = (horizontal ? anchor.right : anchor.bottom) + offset;
  const fitsAfter = after + length <= (horizontal ? viewport.width : viewport.height) - margin;
  const fitsBefore = before >= margin;
  const useAfter = fitsAfter === fitsBefore ? preferAfter : fitsAfter;
  const resolvedSide = horizontal ? (useAfter ? 'right' : 'left') : (useAfter ? 'bottom' : 'top');
  const main = useAfter ? after : before;
  const start = horizontal ? anchor.top : anchor.left;
  const delta = horizontal ? anchor.height - clampedHeight : anchor.width - clampedWidth;
  const cross = start + (align === 'end' ? delta : align === 'center' ? delta / 2 : 0);
  const position = computeClampedPointPosition(
    horizontal ? main : cross, horizontal ? cross : main, { width: clampedWidth, height: clampedHeight }, viewport, margin,
  );
  return cap === undefined ? { ...position, resolvedSide } : { ...position, resolvedSide, maxHeight: cap };
}

/**
 * Clamp a pointer-anchored context menu (x, y) strictly inside viewport bounds.
 */
export function computeClampedPointPosition(
  x: number,
  y: number,
  panel: { width: number; height: number },
  viewport: ViewportBounds,
  margin = 8,
): { left: number; top: number } {
  const usableWidth = Math.max(0, viewport.width - margin * 2);
  const usableHeight = Math.max(0, viewport.height - margin * 2);
  const clampedWidth = Math.min(Math.max(0, panel.width), usableWidth);
  const clampedHeight = Math.min(Math.max(0, panel.height), usableHeight);

  const maxLeft = Math.max(margin, viewport.width - clampedWidth - margin);
  const maxTop = Math.max(margin, viewport.height - clampedHeight - margin);

  return {
    left: Math.round(Math.max(margin, Math.min(x, maxLeft))),
    top: Math.round(Math.max(margin, Math.min(y, maxTop))),
  };
}

export interface AnchoredPopoverProps extends PopoverLayoutOptions {
  open: boolean;
  onClose?: () => void;
  anchorRef: RefObject<HTMLElement | null>;
  id?: string;
  ariaLabel?: string;
  initialMenuFocus?: 'first' | 'last';
  estimatedWidth?: number;
  estimatedHeight?: number;
  className?: string;
  style?: CSSProperties;
  role?: string;
  dataTestId?: string;
  children: ReactNode;
}

function menuItems(panel: HTMLElement) {
  return Array.from(panel.querySelectorAll<HTMLElement>('[role^="menuitem"]:not(:disabled):not([aria-disabled="true"])'));
}

function coveredByModal(panel: HTMLElement | null) {
  const doc = panel?.ownerDocument;
  // With stacked dialogs, focus identifies the active one regardless of DOM order.
  const modal = doc?.activeElement?.closest?.('dialog:modal') ?? doc?.querySelector?.('dialog:modal');
  return !!modal && !modal.contains(panel);
}

function shouldIgnoreKey(event: KeyboardEvent, panel: HTMLElement | null) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return true;
  // Stop at our own panel. A menu inside a dialog still handles its own keys,
  // but Escape from a child dialog must reach the browser's native cancel step.
  for (const entry of event.composedPath?.() ?? []) {
    if (entry === panel) break;
    const element = entry as HTMLElement;
    if (element.tagName === 'DIALOG' || element.getAttribute?.('aria-modal') === 'true' ||
        element.hasAttribute?.('data-anchored-popover')) return true;
  }
  return coveredByModal(panel);
}

/**
 * Viewport-clamped fixed-position portal popover that never clips against
 * narrow sidebars, scroll containers, or window edges, and automatically
 * occludes native WebView2 child surfaces while open.
 */
export function AnchoredPopover({
  open,
  onClose,
  anchorRef,
  id,
  ariaLabel,
  initialMenuFocus = 'first',
  side = 'bottom',
  align = 'start',
  offset = 6,
  margin = 8,
  fitAvailable = false,
  estimatedWidth = 220,
  estimatedHeight = 200,
  className = '',
  style,
  role,
  dataTestId,
  children,
}: AnchoredPopoverProps) {
  const canPortal = typeof document !== 'undefined' && Boolean(document.body);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<ClampedPopoverPosition | null>(null);
  const visible = open && (!canPortal || pos !== null);
  useOverlayOcclusion(visible);

  useLayoutEffect(() => {
    if (!visible || role !== 'menu' || !panelRef.current || coveredByModal(panelRef.current)) return;
    menuItems(panelRef.current).at(initialMenuFocus === 'last' ? -1 : 0)?.focus();
  }, [visible, role, initialMenuFocus]);

  const handleMenuKey = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const { key, currentTarget } = event;
    if (!visible || event.defaultPrevented || event.keyCode === 229 || shouldIgnoreKey(event.nativeEvent, currentTarget)) return;
    if (key === 'Escape' || key === 'ArrowLeft' || key === 'Tab') {
      // Return to the anchor before native Tab traversal leaves this portal.
      if (key !== 'Tab') event.preventDefault();
      event.stopPropagation();
      anchorRef.current?.focus({ preventScroll: true });
      onClose?.();
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(key)) return;
    event.preventDefault();
    event.stopPropagation();
    const items = menuItems(currentTarget);
    if (!items.length) return;
    const index = items.indexOf(currentTarget.ownerDocument.activeElement as HTMLElement);
    const next = key === 'Home' ? 0 : key === 'End' ? items.length - 1 :
      (index + (key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items[next]?.focus();
  };

  const placed = useRef(false);
  const syncAnchor = useRef<(() => void) | null>(null);
  const onAnchorLost = useEffectEvent(() => onClose?.());

  useLayoutEffect(() => {
    if (!open || typeof window === 'undefined') {
      placed.current = false;
      setPos(null);
      return undefined;
    }

    const panelEl = panelRef.current;
    const doc = panelEl?.ownerDocument;
    const ro = panelEl && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null;
    if (panelEl) ro?.observe(panelEl);
    let observed: HTMLElement | null = null;
    let disposed = false;
    let lossFrame: number | null = null;

    function attachedAnchor() {
      const anchor = anchorRef.current;
      return anchor?.isConnected === false ? null : anchor;
    }

    function confirmLoss() {
      lossFrame = null;
      if (disposed || coveredByModal(panelEl)) return;
      if (attachedAnchor()) return update();
      placed.current = false;
      onAnchorLost();
    }

    function update() {
      if (disposed || coveredByModal(panelEl)) return;
      const anchorEl = attachedAnchor();
      if (!anchorEl) {
        setPos(null);
        // A responsive switch can detach the old button before attaching its replacement.
        if (placed.current && lossFrame === null) {
          if (typeof window.requestAnimationFrame === 'function') lossFrame = window.requestAnimationFrame(confirmLoss);
          else confirmLoss();
        }
        return;
      }
      if (lossFrame !== null) {
        window.cancelAnimationFrame(lossFrame);
        lossFrame = null;
      }
      if (anchorEl !== observed) {
        if (observed) {
          ro?.disconnect();
          if (panelEl) ro?.observe(panelEl);
        }
        observed = anchorEl;
        ro?.observe(anchorEl);
        if (ro && fitAvailable) {
          for (let parent = anchorEl.parentElement; parent; parent = parent.parentElement) ro.observe(parent);
        }
      }
      placed.current = true;
      const anchorRect = anchorEl.getBoundingClientRect();
      const panelRect = panelEl?.getBoundingClientRect();
      const width = panelRect && panelRect.width > 0 ? panelRect.width : estimatedWidth;
      const height = fitAvailable ? Math.max(estimatedHeight, panelRect?.height ?? 0)
        : panelRect && panelRect.height > 0 ? panelRect.height : estimatedHeight;
      const next = computeClampedPopoverPosition(
        {
          left: anchorRect.left,
          right: anchorRect.right,
          top: anchorRect.top,
          bottom: anchorRect.bottom,
          width: anchorRect.width,
          height: anchorRect.height,
        },
        { width, height },
        { width: window.innerWidth, height: window.innerHeight },
        { side, align, offset, margin, fitAvailable },
      );
      // Place by the near edge. A lazy sheet can grow from a single loading row
      // to its full height without covering the trigger or spilling offscreen.
      if (next.maxHeight !== undefined && next.resolvedSide === 'top') {
        next.top = Math.floor(anchorRect.top - offset);
      }
      setPos((prev) =>
        prev && prev.left === next.left && prev.top === next.top && prev.maxHeight === next.maxHeight &&
          prev.resolvedSide === next.resolvedSide ? prev : next,
      );
    }

    syncAnchor.current = () => {
      if (attachedAnchor() !== observed || lossFrame !== null) update();
    };
    update();
    const rafId = typeof window.requestAnimationFrame === 'function' ? window.requestAnimationFrame(update) : null;

    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    doc?.addEventListener('close', update, true);

    return () => {
      disposed = true;
      syncAnchor.current = null;
      if (lossFrame !== null) window.cancelAnimationFrame(lossFrame);
      doc?.removeEventListener('close', update, true);
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
      ro?.disconnect();
    };
  }, [open, anchorRef, side, align, offset, margin, estimatedWidth, estimatedHeight, fitAvailable]);

  // Some menus reuse the same ref object for several different trigger buttons.
  useLayoutEffect(() => { syncAnchor.current?.(); });

  useEffect(() => {
    if (!visible || !onClose || typeof document === 'undefined') return undefined;
    const onPointerDown = (ev: PointerEvent) => {
      const target = ev.target as Node | null;
      if (!target || coveredByModal(panelRef.current)) return;
      const path = ev.composedPath();
      if ([panelRef.current, anchorRef.current].some(el => el && (path.includes(el) || el.contains(target)))) return;
      onClose();
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && !shouldIgnoreKey(ev, panelRef.current)) {
        ev.preventDefault();
        if (role === 'menu') anchorRef.current?.focus({ preventScroll: true });
        onClose();
      }
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [visible, onClose, anchorRef, role]);

  if (!open) return null;

  const guard = pos?.maxHeight !== undefined;
  const above = guard && pos?.resolvedSide === 'top';
  const edge = `clamp(${margin}px, ${pos?.top ?? margin}px, 100dvh - ${margin}px)`;
  const available = above ? `calc(${edge} - ${margin}px)` : `calc(100dvh - ${edge} - ${margin}px)`;
  const inlineStyle: CSSProperties = {
    boxShadow: 'var(--dcc-shadow-pop)',
    ...style,
    ...(canPortal
      ? {
          position: 'fixed',
          left: guard
            ? `clamp(${margin}px, ${pos.left}px, 100dvw - ${margin}px - min(${estimatedWidth}px, 100dvw - ${margin * 2}px))`
            : pos?.left ?? margin,
          top: guard ? edge : pos?.top ?? margin,
          ...(above && { translate: '0 -100%' }),
          maxWidth: `calc(100vw - ${margin * 2}px)`,
          maxHeight: guard ? `max(0px, min(${pos.maxHeight}px, ${available}))` : `calc(100vh - ${margin * 2}px)`,
          ...(!pos && { visibility: 'hidden' as const }),
          zIndex: 60,
        }
      : {}),
  };

  const panel = (
    <div
      ref={panelRef}
      id={id}
      role={role}
      aria-label={ariaLabel}
      onKeyDown={role === 'menu' ? handleMenuKey : undefined}
      data-anchored-popover=""
      data-testid={dataTestId}
      className={className}
      style={inlineStyle}
    >
      {children}
    </div>
  );

  return canPortal ? createPortal(panel, document.body) : panel;
}
