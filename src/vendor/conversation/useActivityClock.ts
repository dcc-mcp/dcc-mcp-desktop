import { useState, useSyncExternalStore } from 'react';

export interface ActivityClockOptions {
  active: boolean;
  durationSec?: number | string;
  sessionId?: string;
  runKey: string;
  attempt?: number;
}

function seconds(value: ActivityClockOptions['durationSec']) {
  const parsed = typeof value === 'string' ? Number.parseFloat(value) : value;
  return parsed !== undefined && Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}

// Each subscription owns one visible segment. Account for its final partial tick
// synchronously on visibilitychange, even when React cannot render in the background.
export function createActivityClock({sessionId, runKey, attempt, durationSec}: ActivityClockOptions) {
  const duration = seconds(durationSec);
  let accumulated = (duration ?? 0) * 1000;
  let snapshot = {busy: typeof document === 'undefined' || !document.hidden, elapsedSec: duration ?? 0};

  function subscribe(notify: () => void) {
    if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') {
      return () => {};
    }
    let start: number | undefined;
    let timer: ReturnType<typeof setInterval> | undefined;
    const tick = () => {
      if (start === undefined) return;
      snapshot = {busy: true, elapsedSec: (accumulated + (performance.now() - start)) / 1000};
      notify();
    };
    const pause = () => {
      if (start === undefined) return;
      accumulated += performance.now() - start;
      start = undefined;
      clearInterval(timer);
      snapshot = {busy: false, elapsedSec: accumulated / 1000};
    };
    const sync = () => {
      if (document.hidden) {
        pause();
        if (snapshot.busy) snapshot = {...snapshot, busy: false};
        notify();
      } else if (start === undefined) {
        start = performance.now();
        timer = setInterval(tick, 200);
        tick();
      }
    };
    document.addEventListener('visibilitychange', sync);
    sync();
    return () => {
      document.removeEventListener('visibilitychange', sync);
      pause();
    };
  }

  const matches = (next: ActivityClockOptions) => {
    const measured = seconds(next.durationSec);
    return sessionId === next.sessionId && runKey === next.runKey &&
      (next.attempt === undefined || Object.is(attempt, next.attempt)) &&
      (measured === undefined || measured === duration);
  };
  return {matches, subscribe, read: () => snapshot};
}

const inactive = () => () => {};

/** A missing duration is not a reset. A new host measurement supersedes the estimate. */
export function useActivityClock(options: ActivityClockOptions) {
  const [previous, setClock] = useState(() => createActivityClock(options));
  const clock = previous.matches(options) ? previous : createActivityClock(options);
  if (previous !== clock) setClock(clock);
  const current = useSyncExternalStore(options.active ? clock.subscribe : inactive, clock.read, clock.read);
  return {busy: options.active && current.busy, elapsedSec: current.elapsedSec};
}
