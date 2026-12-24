import { describe, expect, it } from 'vitest';
import { syncAnimationsToTimelineOrigin } from './animationTimelineSync';

describe('animationTimelineSync', () => {
  it('sets startTime = 0 on all animations and safely ignores null or throwers', () => {
    const a1 = { startTime: 420 as number | null };
    const a2 = { startTime: 980 as number | null };
    const throwingAnim = {
      set startTime(_v: number) {
        throw new Error('detached');
      },
    };
    const fakeEl = {
      getAnimations: () => [a1, throwingAnim, a2],
    } as unknown as Element;

    syncAnimationsToTimelineOrigin(null);
    syncAnimationsToTimelineOrigin(fakeEl);

    expect(a1.startTime).toBe(0);
    expect(a2.startTime).toBe(0);
  });
});
