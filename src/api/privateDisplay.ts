import { invoke } from '@tauri-apps/api/core';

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

export interface DisplayScope {
  account: string;
  workspace: string;
  session: string;
}

export type DisplayOwner = 'agent' | 'paused' | 'human';
export type DisplayCommand = 'pause' | 'take' | 'resume' | 'front' | 'side' | 'perspective';
export interface DisplayInfo {
  version: 1;
  provider: 'dcc-cua';
  application: string;
  runtime: string;
  instance: string;
  pid: number;
  hwnd: number;
  display: string;
  owner: DisplayOwner;
  recording: boolean;
  seq: number;
  epoch: number;
  sentMs: number;
  width: number;
  height: number;
  stage: string;
  progress: number;
  ack: string | null;
  controls: boolean;
}

export interface DisplayFrame extends DisplayInfo {
  jpeg: string | null;
}

export const DISPLAY_TTL_MS = 3500;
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

export function resolveIsolatedMonitorScope(search: string): DisplayScope | null {
  const session = new URLSearchParams(search).get('session') ?? '';
  if (!/^[a-f0-9]{32}$/.test(session)) return null;
  return { account: 'local', workspace: 'isolated', session };
}

export function sameBinding(a: DisplayInfo, b: DisplayInfo): boolean {
  return a.version === 1 && b.version === 1 && a.provider === 'dcc-cua' && a.provider === b.provider &&
    a.instance === b.instance && a.pid === b.pid && a.hwnd === b.hwnd && a.runtime === b.runtime &&
    a.application === b.application && a.display === b.display;
}

export function currentDisplay(frame: DisplayInfo, now = Date.now()): boolean {
  return frame.provider === 'dcc-cua' && frame.version === 1 &&
    /^[a-f0-9]{32}$/.test(frame.instance) && frame.pid > 0 && frame.hwnd > 0 &&
    Number.isSafeInteger(frame.epoch) && frame.epoch > 0 && Number.isSafeInteger(frame.seq) && frame.seq > 0 &&
    frame.width > 0 && frame.height > 0 && frame.width <= 1600 && frame.height <= 1200 &&
    ['agent', 'paused', 'human'].includes(frame.owner) &&
    frame.sentMs >= now - DISPLAY_TTL_MS && frame.sentMs <= now + 1000;
}

export function advanceDisplay(binding: DisplayInfo, prior: DisplayFrame | null, next: DisplayFrame, now = Date.now()) {
  if (!sameBinding(binding, next) || !currentDisplay(next, now) || next.seq < binding.seq ||
      (prior && (!sameBinding(prior, next) || next.seq < prior.seq || next.epoch < prior.epoch))) {
    throw new Error('Display changed or expired');
  }
  if (prior && next.seq === prior.seq) {
    return prior.controls === next.controls ? prior : { ...prior, controls: next.controls };
  }
  if (!next.jpeg || !next.jpeg.startsWith('/9j/') || next.jpeg.length > 1_000_000) {
    throw new Error('Missing private frame');
  }
  return next;
}

export function availableActions(frame: DisplayInfo, now = Date.now()): DisplayCommand[] {
  if (!currentDisplay(frame, now) || !frame.recording || !frame.controls) return [];
  if (frame.owner === 'agent') return ['pause'];
  if (frame.owner === 'paused') return ['take', 'resume'];
  return frame.stage === 'verified' && frame.application === 'Blender'
    ? ['front', 'side', 'perspective', 'resume'] : ['resume'];
}
