import { invoke } from '@tauri-apps/api/core';
import {
  DISPLAY_TTL_MS,
  advanceScreenFrame,
  availableScreenActions,
  isCurrentScreen,
  resolveIsolatedScreenScope,
  sameScreenBinding,
} from '@dcc-mcp/agent-screen/protocol';
import type {
  ScreenChannelInfo,
  ScreenCommand,
  ScreenFrame,
  ScreenOwner,
  ScreenScope,
  ScreenTransport,
} from '@dcc-mcp/agent-screen/types';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

export function isX11ShowcaseEnabled(
  loc: Pick<Location, 'protocol' | 'hostname' | 'search'> | null =
    typeof window !== 'undefined' ? window.location : null,
  hasTauri: boolean = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window,
): boolean {
  if (hasTauri || !loc) return false;
  if (loc.protocol !== 'http:' || !LOOPBACK_HOSTS.has(loc.hostname)) return false;
  return new URLSearchParams(loc.search).get('dcc_buddy_x11') === '1';
}

async function x11Request<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(`/__dcc_buddy_x11${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body ?? {}),
    cache: 'no-store',
  });
  if (!response.ok) throw new Error(`X11 private display HTTP ${response.status}`);
  return (await response.json()) as T;
}

async function privateDisplayCall<T>(
  command: string,
  args: unknown,
  path: string,
): Promise<T> {
  if (isX11ShowcaseEnabled()) return x11Request<T>(path, args);
  return invoke<T>(command, args as Record<string, unknown>);
}

export type DisplayScope = ScreenScope;
export type DisplayOwner = ScreenOwner;
export type DisplayCommand = ScreenCommand;
export type DisplayInfo = ScreenChannelInfo;
export type DisplayFrame = ScreenFrame;

export { DISPLAY_TTL_MS };

export const privateDisplay = {
  showcaseEnabled: () => isX11ShowcaseEnabled()
    ? Promise.resolve(true)
    : (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
        ? invoke<boolean>('private_display_showcase').catch(() => false)
        : Promise.resolve(false)),
  scopes: () => privateDisplayCall<DisplayScope[]>('private_display_scopes', {}, '/scopes'),
  list: (scope: DisplayScope) => privateDisplayCall<DisplayInfo[]>(
    'private_display_list', { scope }, '/list',
  ),
  frame: (scope: DisplayScope, instance: string, after: number) =>
    privateDisplayCall<DisplayFrame>('private_display_frame', { scope, instance, after }, '/frame'),
  control: (scope: DisplayScope, instance: string, epoch: number, action: DisplayCommand) =>
    privateDisplayCall<string>('private_display_control', { scope, instance, epoch, action }, '/control'),
};

export function createPrivateDisplayTransport(
  api: Pick<typeof privateDisplay, 'list' | 'frame' | 'control'> = privateDisplay,
): ScreenTransport {
  return {
    list: (scope) => api.list(scope),
    frame: (scope, instance, after) => api.frame(scope, instance, after),
    control: (scope, instance, epoch, action) => api.control(scope, instance, epoch, action),
  };
}

export const resolveIsolatedMonitorScope = resolveIsolatedScreenScope;
export const sameBinding = sameScreenBinding;
export const currentDisplay = isCurrentScreen;
export const advanceDisplay = advanceScreenFrame;
export const availableActions = availableScreenActions;
