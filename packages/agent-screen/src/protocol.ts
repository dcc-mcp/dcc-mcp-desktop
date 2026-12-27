import type { ScreenChannelInfo, ScreenCommand, ScreenFrame, ScreenScope } from './types.js';

export const DISPLAY_TTL_MS = 3500;
export const MAX_CLOCK_SKEW_MS = 1000;
export const MAX_FRAME_WIDTH = 1600;
export const MAX_FRAME_HEIGHT = 1200;
export const MAX_JPEG_BASE64_LENGTH = 1_000_000;

export const ALLOWED_SCREEN_STAGES = new Set([
  'connecting',
  'ready',
  'opening',
  'listening',
  'upload',
  'whisper',
  'planning',
  'preview',
  'dispatch',
  'building',
  'verified',
  'cancelled',
  'failed',
  'clarify',
  'running',
]);

const INSTANCE_HEX_RE = /^[a-f0-9]{32}$/;

export function sameScreenScope(a: ScreenScope | null, b: ScreenScope | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.account === b.account && a.workspace === b.workspace && a.session === b.session;
}

export function resolveIsolatedScreenScope(search: string): ScreenScope | null {
  const session = new URLSearchParams(search).get('session') ?? '';
  if (!INSTANCE_HEX_RE.test(session)) return null;
  return { account: 'local', workspace: 'isolated', session };
}

export function sameScreenBinding(a: ScreenChannelInfo, b: ScreenChannelInfo): boolean {
  return (
    a.version === 1 &&
    b.version === 1 &&
    a.provider === 'dcc-cua' &&
    a.provider === b.provider &&
    a.instance === b.instance &&
    a.pid === b.pid &&
    a.hwnd === b.hwnd &&
    a.runtime === b.runtime &&
    a.application === b.application &&
    a.display === b.display
  );
}

export function isCurrentScreen(frame: ScreenChannelInfo, now = Date.now()): boolean {
  return (
    frame.provider === 'dcc-cua' &&
    frame.version === 1 &&
    INSTANCE_HEX_RE.test(frame.instance) &&
    frame.pid > 0 &&
    frame.hwnd > 0 &&
    Number.isSafeInteger(frame.epoch) &&
    frame.epoch > 0 &&
    Number.isSafeInteger(frame.seq) &&
    frame.seq > 0 &&
    frame.width > 0 &&
    frame.height > 0 &&
    frame.width <= MAX_FRAME_WIDTH &&
    frame.height <= MAX_FRAME_HEIGHT &&
    (frame.owner === 'agent' || frame.owner === 'paused' || frame.owner === 'human') &&
    frame.sentMs >= now - DISPLAY_TTL_MS &&
    frame.sentMs <= now + MAX_CLOCK_SKEW_MS
  );
}

export function advanceScreenFrame(
  binding: ScreenChannelInfo,
  prior: ScreenFrame | null,
  next: ScreenFrame,
  now = Date.now(),
): ScreenFrame {
  if (
    !sameScreenBinding(binding, next) ||
    !isCurrentScreen(next, now) ||
    next.seq < binding.seq ||
    (prior && (!sameScreenBinding(prior, next) || next.seq < prior.seq || next.epoch < prior.epoch))
  ) {
    throw new Error('Display changed or expired');
  }
  if (prior && next.seq === prior.seq) {
    if (prior.controls === next.controls && next.windows === undefined) {
      return prior;
    }
    return {
      ...prior,
      controls: next.controls,
      windows: next.windows !== undefined ? next.windows : prior.windows,
    };
  }
  if (!next.jpeg || !next.jpeg.startsWith('/9j/') || next.jpeg.length > MAX_JPEG_BASE64_LENGTH) {
    throw new Error('Missing private frame');
  }
  return next;
}

export function availableScreenActions(frame: ScreenChannelInfo, now = Date.now()): ScreenCommand[] {
  if (!isCurrentScreen(frame, now) || !frame.recording || !frame.controls) return [];
  if (frame.owner === 'agent') return ['pause'];
  if (frame.owner === 'paused') return ['take', 'resume'];
  return frame.stage === 'verified' && frame.application === 'Blender'
    ? ['front', 'side', 'perspective', 'resume']
    : ['resume'];
}

export function normalizeScreenStage(stage: string): string {
  return ALLOWED_SCREEN_STAGES.has(stage) ? stage : 'running';
}

export function needsHumanHandoff(frame: Pick<ScreenChannelInfo, 'owner' | 'stage'> | null): boolean {
  if (!frame) return false;
  return frame.owner === 'paused' || frame.owner === 'human' || frame.stage === 'clarify';
}
