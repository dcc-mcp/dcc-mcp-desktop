import { useSyncExternalStore } from 'react';
import { localDay, nextDayDelay } from './calendar';

const today = () => localDay(new Date());

/** One shared clock. Sleep until the next civil day, and recheck after a suspend or time-zone change. */
const subscribers = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | undefined;

function refresh() {
  clearTimeout(timer);
  if (!subscribers.size) return;
  timer = setTimeout(refresh, Math.min(3_600_000, nextDayDelay(new Date())));
  for (const notify of subscribers) notify();
}

function subscribe(notify: () => void) {
  if (typeof window === 'undefined') return () => {};
  subscribers.add(notify);
  if (subscribers.size === 1) {
    window.addEventListener('focus', refresh);
    window.addEventListener('pageshow', refresh);
    globalThis.document?.addEventListener?.('visibilitychange', refresh);
    refresh();
  }
  return () => {
    subscribers.delete(notify);
    if (subscribers.size) return;
    clearTimeout(timer);
    window.removeEventListener('focus', refresh);
    window.removeEventListener('pageshow', refresh);
    globalThis.document?.removeEventListener?.('visibilitychange', refresh);
  };
}

export function useLocalDay() {
  return useSyncExternalStore(subscribe, today, today);
}
