import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';

export interface VirtualRangeInput {
  itemCount: number;
  threshold: number;
  scrollTop: number;
  viewportHeight: number;
  estimatedItemHeight: number;
  measuredHeights?: ReadonlyMap<number, number>;
  overscan?: number;
  /** Anchor the initial unmeasured window at the end of the list (e.g. chat conversations). */
  pinnedToEnd?: boolean;
  /** Optional index that must remain inside the mounted range (e.g. highlighted or active row). */
  alwaysIncludeIndex?: number | null;
}

export interface VirtualRangeResult {
  virtualized: boolean;
  startIndex: number;
  endIndex: number;
  topSpacerPx: number;
  bottomSpacerPx: number;
  totalHeightPx: number;
}

function buildPrefixOffsets(
  itemCount: number,
  estimatedItemHeight: number,
  measuredHeights?: ReadonlyMap<number, number>,
): Float64Array {
  const offsets = new Float64Array(itemCount + 1);
  const fallback = Math.max(16, estimatedItemHeight);
  let sum = 0;
  for (let i = 0; i < itemCount; i += 1) {
    offsets[i] = sum;
    const h = measuredHeights?.get(i);
    sum += typeof h === 'number' && Number.isFinite(h) && h > 0 ? h : fallback;
  }
  offsets[itemCount] = sum;
  return offsets;
}

function findFirstIndexAtOffset(offsets: Float64Array, targetOffset: number): number {
  const count = offsets.length - 1;
  if (count <= 0 || targetOffset <= 0) return 0;
  let lo = 0;
  let hi = count - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (offsets[mid + 1] <= targetOffset) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

/**
 * Pure O(log N) variable-height range calculation for virtualized lists.
 * Lists with `itemCount <= threshold` bypass virtualization completely so
 * short lists keep zero extra DOM spacers or overhead.
 */
export function computeVirtualRange({
  itemCount,
  threshold,
  scrollTop,
  viewportHeight,
  estimatedItemHeight,
  measuredHeights,
  overscan = 4,
  pinnedToEnd = false,
  alwaysIncludeIndex = null,
}: VirtualRangeInput): VirtualRangeResult {
  if (itemCount <= 0 || itemCount <= threshold) {
    return {
      virtualized: false,
      startIndex: 0,
      endIndex: Math.max(0, itemCount),
      topSpacerPx: 0,
      bottomSpacerPx: 0,
      totalHeightPx: 0,
    };
  }

  const offsets = buildPrefixOffsets(itemCount, estimatedItemHeight, measuredHeights);
  const totalHeightPx = offsets[itemCount];
  const safeViewport = Math.max(estimatedItemHeight * 4, viewportHeight || 640);
  const effectiveScrollTop =
    pinnedToEnd && scrollTop <= 0
      ? Math.max(0, totalHeightPx - safeViewport)
      : Math.max(0, Math.min(scrollTop, Math.max(0, totalHeightPx - safeViewport)));

  const firstVisible = findFirstIndexAtOffset(offsets, effectiveScrollTop);
  const lastVisible = findFirstIndexAtOffset(offsets, effectiveScrollTop + safeViewport);

  let startIndex = Math.max(0, firstVisible - overscan);
  let endIndex = Math.min(itemCount, lastVisible + 1 + overscan);

  if (
    typeof alwaysIncludeIndex === 'number' &&
    alwaysIncludeIndex >= 0 &&
    alwaysIncludeIndex < itemCount
  ) {
    if (alwaysIncludeIndex < startIndex) startIndex = alwaysIncludeIndex;
    if (alwaysIncludeIndex >= endIndex) endIndex = alwaysIncludeIndex + 1;
  }

  const topSpacerPx = Math.round(offsets[startIndex]);
  const bottomSpacerPx = Math.round(Math.max(0, totalHeightPx - offsets[endIndex]));

  return {
    virtualized: true,
    startIndex,
    endIndex,
    topSpacerPx,
    bottomSpacerPx,
    totalHeightPx: Math.round(totalHeightPx),
  };
}

export interface UseVirtualWindowOptions {
  scrollRef: RefObject<HTMLElement | null>;
  itemCount: number;
  estimatedItemHeight: number;
  threshold?: number;
  overscan?: number;
  pinnedToEnd?: boolean;
  resetKey?: string | number | null;
  alwaysIncludeIndex?: number | null;
}

export interface UseVirtualWindowHandle extends VirtualRangeResult {
  measureRow: (index: number, node: HTMLElement | null) => void;
}

/**
 * Variable-height DOM windowing hook for long conversation turns and sidebar lists.
 * Tracks container scroll position + viewport size and observes rendered row heights
 * via ResizeObserver so off-screen rows unmount while keeping scroll height accurate.
 */
export function useVirtualWindow({
  scrollRef,
  itemCount,
  estimatedItemHeight,
  threshold = 28,
  overscan = 5,
  pinnedToEnd = false,
  resetKey = null,
  alwaysIncludeIndex = null,
}: UseVirtualWindowOptions): UseVirtualWindowHandle {
  const heightsRef = useRef<Map<number, number>>(new Map());
  const observersRef = useRef<Map<number, ResizeObserver>>(new Map());
  const [scrollState, setScrollState] = useState<{ scrollTop: number; viewportHeight: number }>({
    scrollTop: 0,
    viewportHeight: 640,
  });
  const [hasScrolled, setHasScrolled] = useState(false);
  const [measureVersion, setMeasureVersion] = useState(0);

  // Reset cached row measurements when switching threads/lists.
  const prevResetKey = useRef(resetKey);
  if (prevResetKey.current !== resetKey) {
    prevResetKey.current = resetKey;
    heightsRef.current.clear();
  }

  useEffect(() => {
    setHasScrolled(false);
    const el = scrollRef.current;
    if (el) {
      setScrollState({
        scrollTop: el.scrollTop,
        viewportHeight: el.clientHeight || 640,
      });
    }
  }, [resetKey, scrollRef]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || itemCount <= threshold) return;

    const sync = () => {
      const nextTop = el.scrollTop;
      const nextHeight = el.clientHeight || 640;
      if (nextTop > 0) setHasScrolled(true);
      setScrollState((prev) =>
        Math.abs(prev.scrollTop - nextTop) > 4 || Math.abs(prev.viewportHeight - nextHeight) > 4
          ? { scrollTop: nextTop, viewportHeight: nextHeight }
          : prev,
      );
    };

    sync();
    el.addEventListener('scroll', sync, { passive: true });
    const resizeObs =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => sync());
    resizeObs?.observe(el);

    return () => {
      el.removeEventListener('scroll', sync);
      resizeObs?.disconnect();
    };
  }, [scrollRef, itemCount, threshold]);

  useEffect(() => {
    const map = observersRef.current;
    return () => {
      for (const obs of map.values()) obs.disconnect();
      map.clear();
    };
  }, []);

  const measureRow = useCallback((index: number, node: HTMLElement | null) => {
    const prevObs = observersRef.current.get(index);
    if (prevObs) {
      prevObs.disconnect();
      observersRef.current.delete(index);
    }
    if (!node) return;

    const record = () => {
      const h = node.getBoundingClientRect().height;
      if (h > 0) {
        const existing = heightsRef.current.get(index);
        if (existing === undefined || Math.abs(existing - h) > 2) {
          heightsRef.current.set(index, h);
          setMeasureVersion((v) => v + 1);
        }
      }
    };
    record();

    if (typeof ResizeObserver !== 'undefined') {
      const obs = new ResizeObserver(record);
      obs.observe(node);
      observersRef.current.set(index, obs);
    }
  }, []);

  const range = useMemo(
    () =>
      computeVirtualRange({
        itemCount,
        threshold,
        scrollTop: scrollState.scrollTop,
        viewportHeight: scrollState.viewportHeight,
        estimatedItemHeight,
        measuredHeights: heightsRef.current,
        overscan,
        pinnedToEnd: pinnedToEnd && !hasScrolled,
        alwaysIncludeIndex,
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      itemCount,
      threshold,
      scrollState.scrollTop,
      scrollState.viewportHeight,
      estimatedItemHeight,
      overscan,
      pinnedToEnd,
      hasScrolled,
      alwaysIncludeIndex,
      measureVersion,
    ],
  );

  return { ...range, measureRow };
}
