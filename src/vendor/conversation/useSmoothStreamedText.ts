import {useEffect, useRef, useState} from 'react';
import {createSmoothRevealState, stepSmoothReveal, type RevealPace} from './streamReveal.js';

function isReducedMotionPreferred(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function isNonAnimatedEnvironment(): boolean {
  if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') return true;
  if (typeof document !== 'undefined' && document.hidden) return true;
  return isReducedMotionPreferred();
}

/** Coalesce appended text and return the exact text outside streaming. */
export function useSmoothStreamedText(text: string, streaming: boolean, pace?: RevealPace): string {
  const [revealedCount, setRevealedCount] = useState<number>(() => text.length);
  const stateRef = useRef(createSmoothRevealState(text.length));
  const emittedRef = useRef(text.length);
  const targetTextRef = useRef(text);
  const replacedRef = useRef(false);
  const frameRef = useRef<number | null>(null);

  useEffect(() => {
    if (!streaming || isNonAnimatedEnvironment()) {
      if (frameRef.current !== null) {
        window.cancelAnimationFrame(frameRef.current);
        frameRef.current = null;
      }
      stateRef.current = createSmoothRevealState(text.length);
      emittedRef.current = text.length;
      targetTextRef.current = text;
      replacedRef.current = false;
      setRevealedCount(text.length);
      return undefined;
    }
    // Compare before replacing the target. A shorter text or a divergent turn
    // is a replacement/retry and must snap to the real text, never replay a stale prefix.
    const replaced = text.length < targetTextRef.current.length ||
      !text.startsWith(targetTextRef.current);
    targetTextRef.current = text;
    replacedRef.current = replaced;
    if (replaced) {
      stateRef.current = createSmoothRevealState(text.length);
      emittedRef.current = text.length;
      setRevealedCount(text.length);
      return undefined;
    }
    if (text.length <= emittedRef.current) return undefined;

    const tick = (nowMs: number) => {
      frameRef.current = null;
      const latestText = targetTextRef.current;
      const step = stepSmoothReveal(stateRef.current, nowMs, latestText, emittedRef.current, pace);
      if (step.emitCount !== null && step.emitCount !== emittedRef.current) {
        emittedRef.current = step.emitCount;
        setRevealedCount(step.emitCount);
      }
      if (!step.done && emittedRef.current < latestText.length) {
        frameRef.current = window.requestAnimationFrame(tick);
      }
    };
    if (frameRef.current === null) frameRef.current = window.requestAnimationFrame(tick);
    return undefined;
  }, [text, streaming, pace]);

  useEffect(() => () => {
    if (frameRef.current !== null) {
      window.cancelAnimationFrame(frameRef.current);
      frameRef.current = null;
    }
  }, []);

  if (!streaming || !revealedCount || revealedCount >= text.length || !text.startsWith(targetTextRef.current) || replacedRef.current) {
    return text;
  }
  return text.slice(0, revealedCount);
}
