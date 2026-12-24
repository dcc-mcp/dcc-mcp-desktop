/**
 * Frame math for the media preview stage. Only a host/source-declared constant
 * frame rate yields frame numbers; unknown or variable-rate media reports time.
 */
export interface VideoFrameReport {
  time: number;
  frame?: number;
  fps?: number;
}

export function resolveDeclaredFps(fps: unknown): number | undefined {
  return typeof fps === 'number' && Number.isFinite(fps) && fps > 0 ? fps : undefined;
}

export function mediaFrameAt(seconds: number, fps: unknown): VideoFrameReport {
  const time = Number.isFinite(seconds) && seconds >= 0 ? seconds : 0;
  const rate = resolveDeclaredFps(fps);
  return rate === undefined
    ? { time }
    : { time, fps: rate, frame: Math.floor(time * rate + 1e-9) + 1 };
}
