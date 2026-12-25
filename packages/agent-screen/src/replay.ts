import { MAX_JPEG_BASE64_LENGTH } from './protocol.js';
import type { ScreenFrame, ScreenReplayEntry } from './types.js';

export const DEFAULT_MAX_REPLAY_FRAMES = 24;

export interface ReplayAppendResult {
  history: ScreenReplayEntry[];
  shiftedCount: number;
}

export function appendReplayFrame(
  history: ScreenReplayEntry[],
  frame: ScreenFrame,
  maxFrames: number = DEFAULT_MAX_REPLAY_FRAMES,
): ReplayAppendResult {
  const limit = Math.max(1, Math.floor(maxFrames));
  if (!frame.jpeg || !frame.jpeg.startsWith('/9j/') || frame.jpeg.length > MAX_JPEG_BASE64_LENGTH) {
    return { history, shiftedCount: 0 };
  }
  if (history.some((entry) => entry.seq === frame.seq)) {
    return { history, shiftedCount: 0 };
  }

  const entry: ScreenReplayEntry = {
    seq: frame.seq,
    epoch: frame.epoch,
    owner: frame.owner,
    stage: frame.stage,
    progress: frame.progress,
    sentMs: frame.sentMs,
    jpeg: frame.jpeg,
  };

  const next = [...history, entry];
  if (next.length <= limit) {
    return { history: next, shiftedCount: 0 };
  }
  const shiftedCount = next.length - limit;
  return { history: next.slice(shiftedCount), shiftedCount };
}

export function clampReplayIndex(index: number, length: number): number {
  if (length <= 0) return 0;
  if (!Number.isFinite(index)) return length - 1;
  return Math.max(0, Math.min(length - 1, Math.round(index)));
}

export function resolveDisplayedFrame(
  liveFrame: ScreenFrame | null,
  replayFrames: ScreenReplayEntry[],
  replayIndex: number | null,
): ScreenFrame | null {
  if (replayIndex === null || replayFrames.length === 0) {
    return liveFrame;
  }
  const idx = clampReplayIndex(replayIndex, replayFrames.length);
  const entry = replayFrames[idx];
  if (!entry) return liveFrame;
  if (!liveFrame) return null;
  return {
    ...liveFrame,
    seq: entry.seq,
    epoch: entry.epoch,
    owner: entry.owner,
    stage: entry.stage,
    progress: entry.progress,
    sentMs: entry.sentMs,
    jpeg: entry.jpeg,
  };
}
