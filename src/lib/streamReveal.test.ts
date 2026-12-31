import { describe, expect, it } from 'vitest';
import {
  MIN_EMIT_INTERVAL_MS,
  STALE_FRAME_MS,
  alignRevealBoundary,
  createSmoothRevealState,
  planThrottledCommit,
  stepSmoothReveal,
} from '../vendor/conversation/streamReveal';

describe('streamReveal', () => {
  it('flushes small steady deltas immediately without waiting for extra frames', () => {
    const state = createSmoothRevealState(0);
    const step = stepSmoothReveal(state, 100, 'Hello world!', 0);
    expect(step.emitCount).toBe(12);
    expect(step.done).toBe(true);
  });

  it('bounds a high-frequency sequence of single-character appends', () => {
    const state = createSmoothRevealState();
    let published = 0;
    let commits = 0;
    for (let i = 1; i <= 125; i += 1) {
      const step = stepSmoothReveal(state, 8 * i, 'a'.repeat(i), published);
      if (step.emitCount === null) continue;
      published = step.emitCount;
      commits++;
    }
    expect(commits).toBeLessThanOrEqual(20);
    expect(stepSmoothReveal(state, 1100, 'a'.repeat(125), published).emitCount).toBe(125);
  });

  it('paces large bursts smoothly and quantizes React commits to >= MIN_EMIT_INTERVAL_MS', () => {
    const text =
      'The Maya scene inspection completed cleanly with zero missing textures, zero non-manifold faces, and validated Arnold AOV light groups across all render layers.';
    const state = createSmoothRevealState(0);

    let now = 1000;
    let emitted = 0;
    const emitTimes: number[] = [];
    const emitCounts: number[] = [];

    for (let i = 0; i < 120; i++) {
      now += 8; // 120Hz frame interval
      const res = stepSmoothReveal(state, now, text, emitted);
      if (res.emitCount !== null) {
        emitTimes.push(now);
        emitCounts.push(res.emitCount);
        emitted = res.emitCount;
      }
      if (res.done) break;
    }

    expect(emitted).toBe(text.length);
    expect(emitCounts.length).toBeGreaterThan(2);
    expect(emitCounts.length).toBeLessThan(35);
    // Intermediate commits (excluding final catch-up) respect MIN_EMIT_INTERVAL_MS.
    for (let i = 1; i < emitTimes.length - 1; i++) {
      expect(emitTimes[i]! - emitTimes[i - 1]!).toBeGreaterThanOrEqual(MIN_EMIT_INTERVAL_MS);
    }
  });

  it('flushes backlog immediately after a backgrounded stale frame gap', () => {
    const text = 'A'.repeat(200);
    const state = createSmoothRevealState(10);
    state.lastFrameAt = 1000;
    state.velocity = 120;

    const step = stepSmoothReveal(state, 1000 + STALE_FRAME_MS + 50, text, 10);
    expect(step.emitCount).toBe(200);
    expect(step.done).toBe(true);
  });

  it('never slices through UTF-16 surrogate emoji pairs or mid-word boundaries', () => {
    const emojiText = 'Hi 😀 world';
    // Index 4 falls right between the high and low surrogate of 😀
    const aligned = alignRevealBoundary(emojiText, 4, emojiText.length, false);
    expect(aligned).toBe(5);
    expect(emojiText.slice(0, aligned)).toBe('Hi 😀');

    const words = 'Render pipeline verified';
    const wordAligned = alignRevealBoundary(words, 10, words.length, true);
    expect(words.slice(0, wordAligned)).toBe('Render pipeline ');

    // Astral combining mark (\u{1D165}, 2 UTF-16 code units) must never split into a lone high surrogate.
    const astralCombining = `a\u{1D165}bcdef`;
    const astralAligned = alignRevealBoundary(astralCombining, 1, astralCombining.length, false);
    expect(astralAligned).toBe(3);
    expect(astralCombining.slice(0, astralAligned)).toBe('a\u{1D165}');
  });

  it('schedules leading immediate and trailing delayed commits for expensive consumers', () => {
    expect(planThrottledCommit(0, 500, 160)).toEqual({ immediate: true });
    expect(planThrottledCommit(500, 540, 160)).toEqual({ immediate: false, delayMs: 120 });
    expect(planThrottledCommit(500, 660, 160)).toEqual({ immediate: true });
  });
});
