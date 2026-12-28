import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { useOverlayOcclusion } from '../../lib/useOverlayOcclusion';
import { clampSize, HANDLE_SIZE } from './panelSizing';

export interface PanelResizeHandleProps {
  /** Axis of travel. Use -1 when the pane is on the right or bottom. */
  axis: 'x' | 'y';
  direction?: 1 | -1;
  label: string;
  value: number;
  /** Read the displayed size when the pane is partway through a transition. */
  measure?: (handle: HTMLDivElement) => number | undefined;
  min: number;
  max: number;
  onChange: (pixels: number) => void;
  onCommit?: (pixels: number) => void;
  onReset: () => void;
  onDraggingChange?: (dragging: boolean) => void;
  className?: string;
}

type Point = Pick<PointerEvent, 'clientX' | 'clientY' | 'pointerId'>;
interface Drag {
  move: (event: Point) => void;
  end: (commit: boolean, id?: number) => void;
}

/** Work in the parent's logical pixels and preserve the exact point grabbed on the handle. */
function offset(node: HTMLElement, x: boolean, direction: number, event: Point) {
  const box = node.parentElement;
  const rect = box?.getBoundingClientRect();
  const client = x ? event.clientX : event.clientY;
  if (!box || !rect) return client * direction;
  const size = x ? rect.width : rect.height;
  const logical = x ? box.clientWidth : box.clientHeight;
  const start = x ? rect.left : rect.top;
  const end = x ? rect.right : rect.bottom;
  return (direction > 0 ? client - start : end - client) * (size && logical ? logical / size : 1);
}

export function PanelResizeHandle(props: PanelResizeHandleProps) {
  const { axis, direction = 1, value, min, max, label, className = '' } = props;
  const x = axis === 'x';
  const [dragging, setDragging] = useState(false);
  const drag = useRef<Drag | null>(null);
  const latest = useRef(props);
  useLayoutEffect(() => { latest.current = props; });
  useLayoutEffect(() => () => drag.current?.end(false), [axis, direction]);
  useOverlayOcclusion(dragging);

  function start(event: PointerEvent<HTMLDivElement>) {
    if (drag.current || event.button !== 0 || event.isPrimary === false || max <= min) return;
    event.preventDefault();
    event.stopPropagation();
    const node = event.currentTarget;
    const host = node.ownerDocument.defaultView;
    if (!host) return;
    const id = event.pointerId;
    const initial = clampSize(value, min, max);
    const grabbed = x ? event.clientX : event.clientY;
    let position = offset(node, x, direction, event);
    let size = clampSize(props.measure?.(node) ?? initial, min, max);
    let moved = false;
    let displayed = initial;
    let frame: number | undefined;

    function paint() {
      frame = undefined;
      const { min, max, onChange } = latest.current;
      const next = clampSize(size, min, max);
      if (displayed !== next) {
        displayed = next;
        onChange(next);
      }
    }
    function move(point: Point) {
      if (point.pointerId !== id) return;
      if (!moved && (x ? point.clientX : point.clientY) === grabbed) return;
      const next = offset(node, x, direction, point);
      if (!Number.isFinite(next)) return;
      moved = true;
      const { min, max } = latest.current;
      // Discard excess travel at each bound so a reversal takes effect immediately.
      size = Math.min(max, Math.max(min, size + next - position));
      position = next;
      if (frame !== undefined) return;
      if (host.requestAnimationFrame) {
        frame = host.requestAnimationFrame(() => {
          if (drag.current?.end === end) paint();
        });
      } else paint();
    }
    const cancel = () => end(false);
    const pointerCancel = (e: Point) => end(false, e.pointerId);
    const up = (e: Point) => { move(e); end(true, e.pointerId); };
    function end(commit: boolean, pointerId = id) {
      if (pointerId !== id || drag.current?.end !== end) return;
      drag.current = null;
      host.removeEventListener('blur', cancel);
      host.removeEventListener('pointermove', move);
      host.removeEventListener('pointerup', up);
      host.removeEventListener('pointercancel', pointerCancel);
      if (frame !== undefined) host.cancelAnimationFrame?.(frame);
      if (node.hasPointerCapture?.(id)) node.releasePointerCapture(id);
      const current = latest.current;
      if (commit && moved) {
        paint();
        if (displayed !== initial) current.onCommit?.(displayed);
      } else if (displayed !== initial) {
        current.onChange(initial);
      }
      setDragging(false);
      current.onDraggingChange?.(false);
    }

    node.focus({ preventScroll: true });
    drag.current = { move, end };
    host.addEventListener('blur', cancel);
    try {
      node.setPointerCapture(id);
    } catch {
      // Some embedded renderers expose capture but reject it during a surface change.
      host.addEventListener('pointermove', move);
      host.addEventListener('pointerup', up);
      host.addEventListener('pointercancel', pointerCancel);
    }
    setDragging(true);
    props.onDraggingChange?.(true);
    if (size !== initial) paint();
  }

  function keyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const step = (event.shiftKey ? 32 : 8) * direction;
    const key = event.key;
    if (key === 'Escape' && drag.current) drag.current.end(false);
    else if (drag.current) return;
    else if (key === 'Enter') props.onReset();
    else {
      let next: number;
      if (key === 'Home') next = min;
      else if (key === 'End') next = max;
      else if (key === (x ? 'ArrowLeft' : 'ArrowUp')) next = value - step;
      else if (key === (x ? 'ArrowRight' : 'ArrowDown')) next = value + step;
      else return;
      next = clampSize(next, min, max);
      if (next !== value) {
        props.onChange(next);
        props.onCommit?.(next);
      }
    }
    event.preventDefault();
    event.stopPropagation();
  }

  return (
    <div role="separator" tabIndex={0} aria-label={label} title={label}
      aria-orientation={x ? 'vertical' : 'horizontal'}
      aria-keyshortcuts={x ? 'ArrowLeft ArrowRight Home End Enter' : 'ArrowUp ArrowDown Home End Enter'}
      aria-valuemin={min} aria-valuemax={max} aria-valuenow={value} aria-valuetext={`${value} px`}
      data-panel-resize={axis} data-dragging={dragging || undefined}
      className={`group relative z-10 flex shrink-0 touch-none select-none items-center justify-center self-stretch
        focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--dcc-focus-border)]
        ${x ? 'cursor-col-resize' : 'cursor-row-resize'} ${className}`}
      style={x ? { width: HANDLE_SIZE } : { height: HANDLE_SIZE }}
      onPointerDown={start}
      onPointerMove={event => drag.current?.move(event)}
      onPointerUp={event => {
        drag.current?.move(event);
        drag.current?.end(true, event.pointerId);
      }}
      onPointerCancel={event => drag.current?.end(false, event.pointerId)}
      onLostPointerCapture={event => drag.current?.end(false, event.pointerId)}
      onBlur={() => drag.current?.end(false)}
      onDoubleClick={event => { event.preventDefault(); event.stopPropagation(); props.onReset(); }}
      onKeyDown={keyDown}>
      <span aria-hidden className="absolute hidden size-11 [@media(pointer:coarse)]:block" />
      <span data-resize-grip className={`pointer-events-none ${x ? 'h-full w-px' : 'h-px w-full'} bg-[var(--dcc-splitter)]
        group-hover:bg-[var(--dcc-splitter-hover)] group-data-[dragging]:bg-[var(--dcc-splitter-hover)]`} />
      {dragging && <span aria-hidden className="pointer-events-none absolute whitespace-nowrap rounded bg-[var(--dcc-elevated)] px-2 py-1 text-xs tabular-nums text-[var(--dcc-text)]">
        {value} px
      </span>}
    </div>
  );
}
