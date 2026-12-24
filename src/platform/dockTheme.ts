import { useEffect, useMemo, useState } from 'react';
import {
  hostComposerKey,
  hostFields,
  hostPolicy,
  hostSubmitMode,
  hostTheme,
  nativeHostStyle,
  type HostAppearance,
  type HostKey,
  type HostPolicy,
} from '../vendor/conversation/HostTheme';

export type SubmitMode = HostPolicy['submitMode'];

// Theme data is presentation-only. The mounted dock owns its host identity.
export function resolveDockTheme(id?: string, appearance?: HostAppearance) {
  const profile = hostTheme(id);
  const policy = hostPolicy(id);
  if (!profile || !policy) return undefined;
  const native = appearance && hostPolicy(appearance.id)?.id === profile.id ? appearance : undefined;
  const theme = native?.theme === 'light' || native?.theme === 'dark' ? native.theme : policy.defaultTheme;
  const submitMode = hostSubmitMode(policy, native?.submitMode);
  return {
    policy,
    fields: hostFields(native),
    submitMode,
    attributes: {
      'data-dcc-host': profile.id,
      'data-dcc-specialty': policy.specialty,
      'data-dcc-density': profile.density,
      'data-dcc-surface': profile.surface,
      'data-dcc-input': profile.input,
      'data-dcc-theme': theme,
      'data-dcc-dock': policy.dock,
      'data-dcc-submit': submitMode,
      style: native ? { ...profile.style, ...nativeHostStyle(native) } : profile.style,
    },
  };
}

declare global {
  interface Window {
    __DCC_BUDDY_HOST_APPEARANCE__?: HostAppearance;
  }
}

export function useDockTheme(id?: string) {
  const [appearance, setAppearance] = useState<HostAppearance | undefined>(() =>
    id && typeof window !== 'undefined' ? window.__DCC_BUDDY_HOST_APPEARANCE__ : undefined);
  useEffect(() => {
    const policy = hostPolicy(id);
    if (!policy) return;
    const update = (event: Event) => {
      const next = (event as CustomEvent<HostAppearance>).detail;
      if (hostPolicy(next?.id)?.id === policy.id) setAppearance(next);
    };
    window.addEventListener('dcc-buddy:host-appearance', update);
    return () => window.removeEventListener('dcc-buddy:host-appearance', update);
  }, [id]);
  return useMemo(() => resolveDockTheme(id, appearance), [id, appearance]);
}

export function submitAction(event: HostKey, mode?: SubmitMode) {
  // Standalone Desktop accepts both Enter and modified Enter. Docks reserve
  // the other chord for the host. No native focus handoff is bound here.
  const action = hostComposerKey(event, mode ?? (event.ctrlKey || event.metaKey ? 'ctrlEnter' : 'enter'));
  return action === 'return' ? undefined : action;
}

export function submitShortcut(mode?: SubmitMode) {
  return mode === 'ctrlEnter' ? 'Ctrl / ⌘ + Enter' : 'Enter';
}
