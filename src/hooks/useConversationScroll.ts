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
    const onScroll = () => {
      if (pending.current) {
        pending.current.anchor = visibleAnchor(el);
        pending.current.scrollTop = el.scrollTop;
        pending.current.height = el.scrollHeight;
      } else {
        pinned.current = isNearBottom(el);
      }
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => {
      if (pinned.current) el.scrollTop = el.scrollHeight;
    });
    if (contentRef.current) observer?.observe(contentRef.current);
    return () => {
      observer?.disconnect();
      el.removeEventListener('scroll', onScroll);
    };
  }, []);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (previousThread.current !== threadId) {
      previousThread.current = threadId;
      pinned.current = true;
      pending.current = null;
    }
    const saved = pending.current;
    if (saved && (saved.firstId !== firstId || !loadingOlder)) {
      pending.current = null;
      const row = saved.anchor && Array.from(el.querySelectorAll<HTMLElement>('[data-turn-anchor]'))
        .find(node => node.dataset.turnAnchor === saved.anchor?.key);
      if (row && saved.anchor) {
        el.scrollTop += row.getBoundingClientRect().top - el.getBoundingClientRect().top - saved.anchor.offset;
      } else if (saved.firstId !== firstId) {
        el.scrollTop = saved.scrollTop + el.scrollHeight - saved.height;
      }
      pinned.current = isNearBottom(el);
    } else if (pinned.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [threadId, firstId, count, replyLength, approvals, loadingOlder]);

  return { scrollRef, contentRef, beforePrepend };
}
