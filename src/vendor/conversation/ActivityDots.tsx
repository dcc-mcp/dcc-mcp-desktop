import { useSyncExternalStore } from 'react';
export { AgentActivityDots as ActivityDots } from '@auroraview/agent-ui/streaming-cards';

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
