import { useSyncExternalStore } from 'react';

export const portraitMotionOptions = ['system', 'on', 'off'] as const;
export type PortraitMotion = typeof portraitMotionOptions[number];
export const PORTRAIT_MOTION_KEY = 'dcc_buddy_portrait_motion_v1';

const listeners = new Set<() => void>();
let sessionOnly: PortraitMotion | undefined;

export function readPortraitMotion(): PortraitMotion {
  if (sessionOnly) return sessionOnly;
  try {
    const value = localStorage.getItem(PORTRAIT_MOTION_KEY);
    if (value === 'on' || value === 'off') return value;
  } catch {
    // Embedded hosts may disable storage.
  }
  return 'system';
}

function notify() {
  for (const listener of listeners) listener();
}

export function setPortraitMotion(value: PortraitMotion) {
  if (!portraitMotionOptions.includes(value)) return;
  try {
    localStorage.setItem(PORTRAIT_MOTION_KEY, value);
    sessionOnly = undefined;
  } catch {
    sessionOnly = value;
  }
  notify();
}

function onStorage(event: StorageEvent) {
  if (event.key !== PORTRAIT_MOTION_KEY && event.key !== null) return;
  sessionOnly = undefined;
  notify();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1 && typeof window !== 'undefined') window.addEventListener?.('storage', onStorage);
  return () => {
    listeners.delete(listener);
    if (!listeners.size && typeof window !== 'undefined') window.removeEventListener?.('storage', onStorage);
  };
}

export function usePortraitMotion() {
  return useSyncExternalStore(subscribe, readPortraitMotion, readPortraitMotion);
}
