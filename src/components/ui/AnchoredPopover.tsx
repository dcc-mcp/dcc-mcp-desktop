import {
  useEffect,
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
}

export interface ClampedPopoverPosition {
  left: number;
  top: number;
  resolvedSide: PopoverSide;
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
  const clampedHeight = Math.min(Math.max(0, panel.height), usableHeight);

  const horizontal = side === 'left' || side === 'right';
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
    horizontal ? main : cross, horizontal ? cross : main, panel, viewport, margin,
  );
  return { ...position, resolvedSide };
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
  estimatedWidth = 220,
  estimatedHeight = 200,
  className = '',
  style,
  role,
  dataTestId,
  children,
}: AnchoredPopoverProps) {
  useOverlayOcclusion(open);

  const panelRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    if (!open || role !== 'menu' || !panelRef.current) return;
    menuItems(panelRef.current).at(initialMenuFocus === 'last' ? -1 : 0)?.focus();
  }, [open, role, initialMenuFocus]);

  const handleMenuKey = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing) return;
    const { key, currentTarget } = event;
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

  useLayoutEffect(() => {
    if (!open || typeof window === 'undefined') {
      setPos(null);
      return undefined;
    }

    const update = () => {
      if (typeof window === 'undefined') return;
      const anchorEl = anchorRef.current;
      if (!anchorEl) return;
      const anchorRect = anchorEl.getBoundingClientRect();
      const panelEl = panelRef.current;
      const panelRect = panelEl?.getBoundingClientRect();
      const width = panelRect && panelRect.width > 0 ? panelRect.width : estimatedWidth;
      const height = panelRect && panelRect.height > 0 ? panelRect.height : estimatedHeight;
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
        { side, align, offset, margin },
      );
      setPos((prev) =>
        prev && prev.left === next.left && prev.top === next.top ? prev : { left: next.left, top: next.top },
      );
    };

    update();
    const rafId =
      typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function'
        ? window.requestAnimationFrame(update)
        : null;

    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && panelRef.current) {
      ro = new ResizeObserver(update);
      ro.observe(panelRef.current);
      if (anchorRef.current) ro.observe(anchorRef.current);
    }

    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
      ro?.disconnect();
    };
  }, [open, anchorRef, side, align, offset, margin, estimatedWidth, estimatedHeight]);

  useEffect(() => {
    if (!open || !onClose || typeof document === 'undefined') return undefined;
    const onPointerDown = (ev: PointerEvent) => {
      const target = ev.target as Node | null;
      if (!target) return;
      if (panelRef.current?.contains(target)) return;
      if (anchorRef.current?.contains(target)) return;
      onClose();
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && !ev.defaultPrevented && !ev.isComposing) {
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
  }, [open, onClose, anchorRef, role]);

  if (!open) return null;

  const canPortal = typeof document !== 'undefined' && Boolean(document.body);
  const inlineStyle: CSSProperties = {
    boxShadow: 'var(--dcc-shadow-pop)',
    ...style,
    ...(canPortal
      ? {
          position: 'fixed',
          left: pos?.left ?? margin,
          top: pos?.top ?? margin,
          maxWidth: `calc(100vw - ${margin * 2}px)`,
          maxHeight: `calc(100vh - ${margin * 2}px)`,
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
      data-testid={dataTestId}
      className={className}
      style={inlineStyle}
    >
      {children}
    </div>
  );

  return canPortal ? createPortal(panel, document.body) : panel;
}
