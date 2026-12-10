import { useLayoutEffect, type RefObject } from 'react';

/**
 * Align every CSS animation on `element` to the document timeline origin (`0`).
 *
 * Independently mounted running spinners otherwise advance out of phase and
 * trigger staggered repaints across sidebar surfaces. Pinning `startTime = 0`
 * keeps every spinner with the same keyframes/duration stepping in unison.
 */
export function syncAnimationsToTimelineOrigin(element: Element | null): void {
  if (!element || typeof element.getAnimations !== 'function') {
    return;
  }
  for (const animation of element.getAnimations()) {
    try {
      animation.startTime = 0;
    } catch {
      // Ignore detached or non-retimable animations.
    }
  }
}

/** Synchronize an element's CSS animations to the document timeline on mount. */
export function useTimelineSynchronizedAnimations(ref: RefObject<Element | null>): void {
  useLayoutEffect(() => {
    syncAnimationsToTimelineOrigin(ref.current);
  }, [ref]);
}
