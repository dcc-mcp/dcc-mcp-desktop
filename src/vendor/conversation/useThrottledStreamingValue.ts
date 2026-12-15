import {useEffect, useRef, useState} from 'react';
import {planThrottledCommit} from './streamReveal.js';

/** Rate-limit fast-changing values for expensive consumers with leading/trailing commits. */
export function useThrottledStreamingValue<T>(value: T, active: boolean, intervalMs = 48): T {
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
    if (timerRef.current !== null) return;
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      lastCommitAtRef.current = performance.now();
      setThrottled(latestRef.current);
    }, plan.delayMs);
  }, [active, intervalMs, value]);

  useEffect(() => () => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
  }, []);
  return active ? throttled : value;
}
