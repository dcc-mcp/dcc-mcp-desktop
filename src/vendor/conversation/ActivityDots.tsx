import { useSyncExternalStore } from 'react';

function subscribe(notify: () => void) {
  document.addEventListener('visibilitychange', notify);
  return () => document.removeEventListener('visibilitychange', notify);
}

const visible = () => typeof document === 'undefined' || !document.hidden;
const inactive = () => () => {};

/** A hidden document must not animate or advance an activity timer. */
export function useVisibleActivity(active: boolean) {
  const shown = useSyncExternalStore(active && typeof document !== 'undefined' ? subscribe : inactive, visible, visible);
  return active && shown;
}

/** Decorative. The surrounding status or control owns the accessible text. */
export function ActivityDots({ size = 'regular' }: { size?: 'compact' | 'regular' | 'typing' }) {
  return <span className="dc-activity-dots" data-size={size} aria-hidden="true">
    <span /><span /><span />
  </span>;
}
