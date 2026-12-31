/**
 * Adaptive, quantized smooth text reveal stepper for live streaming replies.
 *
 * Separates visual reveal cadence from React commit frequency:
 * - Advances the virtual cursor smoothly each animation frame using a
 *   low-pass filtered velocity proportional to remaining backlog.
 * - Quantizes React state commits to `MIN_EMIT_INTERVAL_MS` (20 commits/s)
 *   so 120Hz displays do not re-render growing markdown trees every 8ms.
 * - Snaps cuts cleanly to word / grapheme boundaries so words, URLs, and
 *   combining characters never tear mid-frame.
 * - Flushes immediately when returning from a backgrounded tab (`> STALE_FRAME_MS`)
 *   or once the burst catches up to the delivered target.
 */

export const DRAIN_WINDOW_SECONDS = 0.16;
export const MAX_CHARS_PER_SECOND = 2000;
export const VELOCITY_LERP = 0.15;
export const MAX_FRAME_SECONDS = 0.05;
export const MIN_EMIT_INTERVAL_MS = 50;
export const STALE_FRAME_MS = 250;
export const SMALL_DELTA_CHARS = 24;

export interface RevealPace {
  drainWindowSeconds: number;
  maxCharsPerSecond: number;
}
const defaultPace: RevealPace = {
  drainWindowSeconds: DRAIN_WINDOW_SECONDS,
  maxCharsPerSecond: MAX_CHARS_PER_SECOND,
};

const SPACE_RE = /[ \t\n]/;
const JOINS_PREVIOUS_RE = /^(?:\p{M}|\u200d|\ufe0f)/u;

export interface SmoothRevealState {
  shown: number;
  velocity: number;
  lastFrameAt: number;
  lastEmitAt: number;
}

export interface SmoothRevealStep {
  emitCount: number | null;
  done: boolean;
}

export function createSmoothRevealState(shown = 0): SmoothRevealState {
  return {
    shown: Math.max(0, shown),
    velocity: 0,
    lastFrameAt: 0,
    lastEmitAt: Number.NEGATIVE_INFINITY,
  };
}

/** Clamp a reveal cursor to a valid Unicode boundary. */
export function alignRevealBoundary(
  text: string,
  candidate: number,
  goal: number,
  preferWordBoundary = true,
): number {
  let idx = Math.min(Math.max(0, Math.floor(candidate)), goal);
  if (idx >= goal || idx <= 0) return idx;

  const prevCode = text.charCodeAt(idx - 1);
  if (prevCode >= 0xd800 && prevCode <= 0xdbff && idx < goal) {
    idx += 1;
  }
  while (idx < goal && JOINS_PREVIOUS_RE.test(text.slice(idx, idx + 2))) {
    const cp = text.codePointAt(idx) ?? 0;
    const width = cp > 0xffff ? 2 : 1;
    idx += width;
    if (idx < goal && cp === 0x200d) {
      const joined = text.codePointAt(idx) ?? 0;
      idx += joined > 0xffff ? 2 : 1;
    }
  }
  if (!preferWordBoundary || idx >= goal) return Math.min(idx, goal);

  const maxLookahead = Math.min(goal, idx + 12);
  if (!SPACE_RE.test(text[idx - 1] ?? '') && /[A-Za-z0-9_'-]/.test(text[idx - 1] ?? '')) {
    for (let at = idx; at < maxLookahead; at++) {
      if (SPACE_RE.test(text[at] ?? '')) {
        return at + 1;
      }
    }
  }
  return Math.min(idx, goal);
}

/** Advance the reveal state by one frame. Mutates `state` to avoid per-frame allocations. */
export function stepSmoothReveal(
  state: SmoothRevealState,
  nowMs: number,
  text: string,
  emittedCount: number,
  pace: RevealPace = defaultPace,
): SmoothRevealStep {
  const targetLength = text.length;
  const previousFrameAt = state.lastFrameAt;
  const rawDeltaMs = previousFrameAt > 0 ? nowMs - previousFrameAt : 0;
  state.lastFrameAt = nowMs;

  if (state.shown > targetLength) state.shown = targetLength;
  const backlog = targetLength - state.shown;
  if (backlog <= 0) {
    state.velocity = 0;
    state.lastFrameAt = 0;
    const caughtUp = emittedCount < targetLength ? targetLength : null;
    if (caughtUp !== null) state.lastEmitAt = nowMs;
    return {emitCount: caughtUp, done: true};
  }
  // A burst that was fully displayed still owns the current presentation slot.
  // Queue later single-character arrivals for the next slot, including at time zero.
  if (state.velocity === 0 && nowMs - state.lastEmitAt < MIN_EMIT_INTERVAL_MS) {
    return {emitCount: null, done: false};
  }
  if (rawDeltaMs > STALE_FRAME_MS || (backlog <= SMALL_DELTA_CHARS && state.velocity === 0)) {
    state.shown = targetLength;
    state.velocity = 0;
    state.lastFrameAt = 0;
    state.lastEmitAt = nowMs;
    return {emitCount: targetLength, done: true};
  }

  const dt = previousFrameAt > 0 ? Math.min(Math.max(rawDeltaMs, 0) / 1000, MAX_FRAME_SECONDS) : 1 / 60;
  const targetVelocity = Math.min(pace.maxCharsPerSecond, backlog / pace.drainWindowSeconds);
  state.velocity += (targetVelocity - state.velocity) * VELOCITY_LERP;
  state.shown = Math.min(targetLength, state.shown + state.velocity * dt);
  if (targetLength - state.shown < 0.001) state.shown = targetLength;

  const caughtUp = state.shown >= targetLength;
  const candidateCount = caughtUp ? targetLength
    : alignRevealBoundary(text, Math.floor(state.shown), targetLength, true);
  const shouldEmit = candidateCount > emittedCount &&
    (caughtUp || nowMs - state.lastEmitAt >= MIN_EMIT_INTERVAL_MS);
  if (caughtUp) {
    state.velocity = 0;
    state.lastFrameAt = 0;
  }
  if (shouldEmit) state.lastEmitAt = nowMs;
  return {emitCount: shouldEmit ? candidateCount : null, done: caughtUp};
}

export type ThrottledCommitPlan =
  | { readonly immediate: true }
  | { readonly immediate: false; readonly delayMs: number };

/** Leading + trailing edge commit scheduler for expensive streaming consumers. */
export function planThrottledCommit(
  lastCommitAtMs: number,
  nowMs: number,
  intervalMs: number,
): ThrottledCommitPlan {
  const elapsed = lastCommitAtMs === 0 ? Number.POSITIVE_INFINITY : nowMs - lastCommitAtMs;
  return elapsed >= intervalMs
    ? {immediate: true}
    : {immediate: false, delayMs: Math.max(0, intervalMs - elapsed)};
}
