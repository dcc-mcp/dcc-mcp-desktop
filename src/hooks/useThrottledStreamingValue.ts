import { useEffect, useRef, useState } from 'react';
import { planThrottledCommit } from '../lib/streamReveal';

/**
 * Rate-limits fast-changing streamed values for expensive consumers (such as
 * syntax-highlighted code blocks or large tables) while guaranteeing the
 * leading change arrives immediately and the final settled value never lags.
 */
export function useThrottledStreamingValue<T>(
  value: T,
  active: boolean,
  intervalMs = 160,
): T {
  const [throttled, setThrottled] = useState<T>(value);
  const lastCommitAtRef = useRef(0);
  const timerRef = useRef<number | null>(null);
  const latestRef = useRef<T>(value);

  useEffect(() => {
    latestRef.current = value;
    const clearTimer = () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };

    if (!active || typeof window === 'undefined') {
      clearTimer();
      lastCommitAtRef.current = 0;
      setThrottled(value);
      return;
    }

    const now = performance.now();
    const plan = planThrottledCommit(lastCommitAtRef.current, now, intervalMs);
    if (plan.immediate || !('delayMs' in plan)) {
      clearTimer();
      lastCommitAtRef.current = now;
      setThrottled(value);
      return;
    }

    if (timerRef.current !== null) {
      return;
    }
    const waitMs = plan.delayMs;
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      lastCommitAtRef.current = performance.now();
      setThrottled(latestRef.current);
    }, waitMs);
  }, [active, intervalMs, value]);

  useEffect(
    () => () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    },
    [],
  );

  return active ? throttled : value;
}
