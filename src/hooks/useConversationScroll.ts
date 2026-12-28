import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';

function isNearBottom(el: HTMLElement) {
  return el.scrollHeight - el.clientHeight - el.scrollTop <= 88;
}

function visibleAnchor(scroller: HTMLElement) {
  const top = scroller.getBoundingClientRect().top;
  const rows = scroller.querySelectorAll<HTMLElement>('[data-turn-anchor]');
  for (const row of rows) {
    const rect = row.getBoundingClientRect();
    if (rect.bottom > top) return { key: row.dataset.turnAnchor, offset: rect.top - top };
  }
  return null;
}

function restoreAnchor(el: HTMLElement, anchor: ReturnType<typeof visibleAnchor>) {
  if (!anchor) return false;
  const row = Array.from(el.querySelectorAll<HTMLElement>('[data-turn-anchor]'))
    .find(node => node.dataset.turnAnchor === anchor.key);
  if (!row) return false;
  const drift = row.getBoundingClientRect().top - el.getBoundingClientRect().top - anchor.offset;
  if (Math.abs(drift) >= 1) el.scrollTop += drift;
  return true;
}

/** Only follow a growing reply while the reader is already at the bottom. */
export function useConversationScroll(
  threadId: string | undefined,
  firstId: string | undefined,
  count: number,
  replyLength: number,
  approvals: number,
  loadingOlder: boolean,
) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const reading = useRef<ReturnType<typeof visibleAnchor>>(null);
  const previousThread = useRef(threadId);
  const pending = useRef<{
    firstId?: string;
    anchor: ReturnType<typeof visibleAnchor>;
    height: number;
    scrollTop: number;
  } | null>(null);

  const beforePrepend = useCallback(() => {
    const el = scrollRef.current;
    if (!el || pending.current) return;
    pinned.current = false;
    pending.current = { firstId, anchor: visibleAnchor(el), height: el.scrollHeight, scrollTop: el.scrollTop };
  }, [firstId]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    let previousWidth = el.clientWidth;
    const onScroll = () => {
      if (pending.current) {
        pending.current.anchor = visibleAnchor(el);
        pending.current.scrollTop = el.scrollTop;
        pending.current.height = el.scrollHeight;
      } else {
        pinned.current = isNearBottom(el);
        reading.current = pinned.current ? null : visibleAnchor(el);
      }
    };
    let foldFrame: number | undefined;
    const onDetailClick = (event: Event) => {
      if (pending.current) return;
      const target = event.target as Element | null;
      const control = target?.closest?.(
        '[data-turn-fold], [data-output-toggle], .dcc-activity-trace button[aria-expanded]',
      );
      if (!control) return;
      // Pause following before React grows the card. Otherwise a resize at the
      // bottom can scroll its header and the first screen of detail out of view.
      pinned.current = false;
      reading.current = visibleAnchor(el);
      const thread = previousThread.current;
      const top = control.getBoundingClientRect().top;
      if (foldFrame !== undefined) cancelAnimationFrame(foldFrame);
      foldFrame = requestAnimationFrame(() => {
        foldFrame = undefined;
        if (previousThread.current !== thread || pending.current) return;
        if (el.contains(control)) {
          const drift = control.getBoundingClientRect().top - top;
          if (Math.abs(drift) >= 1) el.scrollTop += drift;
        }
        pinned.current = el.scrollHeight - el.clientHeight - el.scrollTop <= 1;
        reading.current = pinned.current ? null : visibleAnchor(el);
      });
    };
    el.addEventListener('click', onDetailClick, true);
    el.addEventListener('scroll', onScroll, { passive: true });
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => {
      // A sliding drawer reflows every wrapped line above the reader. Preserve the
      // same visible turn, including with virtual spacers or native scroll anchoring.
      const reflow = previousWidth !== el.clientWidth;
      previousWidth = el.clientWidth;
      if (pinned.current) el.scrollTop = el.scrollHeight;
      else if (reflow && !pending.current) restoreAnchor(el, reading.current);
    });
    observer?.observe(el);
    if (contentRef.current) observer?.observe(contentRef.current);
    return () => {
      observer?.disconnect();
      if (foldFrame !== undefined) cancelAnimationFrame(foldFrame);
      el.removeEventListener('click', onDetailClick, true);
      el.removeEventListener('scroll', onScroll);
    };
  }, []);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (previousThread.current !== threadId) {
      previousThread.current = threadId;
      pinned.current = true;
      reading.current = null;
      pending.current = null;
    }
    const saved = pending.current;
    if (saved && (saved.firstId !== firstId || !loadingOlder)) {
      pending.current = null;
      if (!restoreAnchor(el, saved.anchor) && saved.firstId !== firstId) {
        el.scrollTop = saved.scrollTop + el.scrollHeight - saved.height;
      }
      pinned.current = isNearBottom(el);
      reading.current = pinned.current ? null : visibleAnchor(el);
    } else if (pinned.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [threadId, firstId, count, replyLength, approvals, loadingOlder]);

  return { scrollRef, contentRef, beforePrepend };
}
