import { describe, expect, it } from 'vitest';
import { computeVirtualRange } from './useVirtualWindow';

describe('computeVirtualRange (#89)', () => {
  it('bypasses virtualization for short lists below threshold', () => {
    const res = computeVirtualRange({
      itemCount: 12,
      threshold: 24,
      scrollTop: 0,
      viewportHeight: 600,
      estimatedItemHeight: 100,
    });
    expect(res).toEqual({
      virtualized: false,
      startIndex: 0,
      endIndex: 12,
      topSpacerPx: 0,
      bottomSpacerPx: 0,
      totalHeightPx: 0,
    });
  });

  it('mounts only visible rows plus overscan for large variable-height conversation lists', () => {
    const measured = new Map<number, number>([
      [0, 240],
      [1, 320],
      [2, 120],
      [40, 480],
    ]);
    const res = computeVirtualRange({
      itemCount: 200,
      threshold: 24,
      scrollTop: 4000,
      viewportHeight: 600,
      estimatedItemHeight: 100,
      measuredHeights: measured,
      overscan: 3,
    });
    expect(res.virtualized).toBe(true);
    expect(res.endIndex - res.startIndex).toBeLessThan(20);
    expect(res.topSpacerPx).toBeGreaterThan(3000);
    expect(res.bottomSpacerPx).toBeGreaterThan(10000);
  });

  it('pins initial unmeasured conversation window to the end so streaming bottom turns mount first', () => {
    const res = computeVirtualRange({
      itemCount: 150,
      threshold: 24,
      scrollTop: 0,
      viewportHeight: 600,
      estimatedItemHeight: 150,
      overscan: 4,
      pinnedToEnd: true,
    });
    expect(res.virtualized).toBe(true);
    expect(res.endIndex).toBe(150);
    expect(res.startIndex).toBeGreaterThan(130);
    expect(res.bottomSpacerPx).toBe(0);
    expect(res.topSpacerPx).toBeGreaterThan(0);
  });

  it('always keeps an off-screen highlighted/selected index inside the mounted window when requested', () => {
    const res = computeVirtualRange({
      itemCount: 120,
      threshold: 24,
      scrollTop: 0,
      viewportHeight: 400,
      estimatedItemHeight: 40,
      overscan: 2,
      alwaysIncludeIndex: 85,
    });
    expect(res.virtualized).toBe(true);
    expect(res.startIndex).toBe(0);
    expect(res.endIndex).toBe(86);
  });
});
