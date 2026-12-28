import { useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { SidebarDestination } from '../../config/workspaceModes';

type Point = Pick<PointerEvent, 'pointerId' | 'clientY'>;
interface Drag {
  move: (point: Point) => void;
  end: (commit: boolean, pointerId?: number) => void;
}

/** Keep the captured grip in place until release, marking the insertion edge as the list scrolls. */
export function useSidebarReorder(scope: string, moveItem: (id: SidebarDestination, index: number) => void) {
  const list = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const [drop, setDrop] = useState<{ from: number; to: number } | null>(null);
  const latest = useRef(moveItem);
  useLayoutEffect(() => { latest.current = moveItem; });
  useLayoutEffect(() => () => drag.current?.end(false), [scope]);

  function start(event: ReactPointerEvent<HTMLButtonElement>, id: SidebarDestination, from: number) {
    if (drag.current || event.button !== 0 || event.isPrimary === false) return;
    const node = event.currentTarget;
    const host = node.ownerDocument.defaultView;
    const scroller = list.current;
    if (!host || !scroller) return;
    const rows = Array.from(scroller.querySelectorAll<HTMLElement>('[data-sidebar-row]'));
    const row = rows[from]?.getBoundingClientRect();
    if (!row || !row.height) return;
    event.preventDefault();
    event.stopPropagation();
    node.focus({ preventScroll: true });
    const pointer = event.pointerId;
    const offset = event.clientY - row.top - row.height / 2;
    let y = event.clientY;
    let to = from;
    let frame: number | undefined;

    function measure() {
      const position = y - offset;
      const next = rows.filter((item, index) => {
        if (index === from) return false;
        const bounds = item.getBoundingClientRect();
        const center = bounds.top + bounds.height / 2;
        // A drop directly on the next grip must cross it in either direction.
        return index < from ? position > center : position >= center;
      }).length;
      if (to === next) return;
      to = next;
      setDrop({ from, to });
    }

    function scroll() {
      frame = undefined;
      if (drag.current?.end !== end) return;
      const bounds = scroller.getBoundingClientRect();
      const step = y < bounds.top + 20 ? -8 : y > bounds.bottom - 20 ? 8 : 0;
      if (!step) return;
      const previous = scroller.scrollTop;
      scroller.scrollTop = Math.max(0, Math.min(scroller.scrollHeight - scroller.clientHeight, previous + step));
      if (scroller.scrollTop === previous) return;
      measure();
      frame = host.requestAnimationFrame(scroll);
    }
    function move(point: Point) {
      if (point.pointerId !== pointer || !Number.isFinite(point.clientY)) return;
      y = point.clientY;
      measure();
      if (frame === undefined && host.requestAnimationFrame) frame = host.requestAnimationFrame(scroll);
    }
    const up = (point: Point) => { move(point); end(true, point.pointerId); };
    const cancel = (point: Point) => end(false, point.pointerId);
    const blur = () => end(false);
    function end(commit: boolean, pointerId = pointer) {
      if (pointer !== pointerId || drag.current?.end !== end) return;
      drag.current = null;
      if (frame !== undefined) host.cancelAnimationFrame?.(frame);
      host.removeEventListener('blur', blur);
      host.removeEventListener('pointermove', move);
      host.removeEventListener('pointerup', up);
      host.removeEventListener('pointercancel', cancel);
      if (node.hasPointerCapture?.(pointer)) node.releasePointerCapture(pointer);
      setDrop(null);
      if (commit && to !== from) latest.current(id, to);
    }
    drag.current = { move, end };
    setDrop({ from, to });
    host.addEventListener('blur', blur);
    try {
      node.setPointerCapture(pointer);
    } catch {
      // An embedded surface may decline capture. Keep a bounded fallback until release or blur.
      host.addEventListener('pointermove', move);
      host.addEventListener('pointerup', up);
      host.addEventListener('pointercancel', cancel);
    }
  }

  return {
    list, drop,
    cancel: () => drag.current?.end(false),
    grip: (id: SidebarDestination, index: number) => ({
      onPointerDown: (event: ReactPointerEvent<HTMLButtonElement>) => start(event, id, index),
      onPointerMove: (event: Point) => drag.current?.move(event),
      onPointerUp: (event: Point) => {
        drag.current?.move(event);
        drag.current?.end(true, event.pointerId);
      },
      onPointerCancel: (event: Point) => drag.current?.end(false, event.pointerId),
      onLostPointerCapture: (event: Point) => drag.current?.end(false, event.pointerId),
      onBlur: () => drag.current?.end(false),
    }),
  };
}
