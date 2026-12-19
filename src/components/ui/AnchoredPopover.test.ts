import { describe, expect, it } from 'vitest';
import {
  computeClampedPointPosition,
  computeClampedPopoverPosition,
} from './AnchoredPopover';

describe('AnchoredPopover viewport clamping', () => {
  it('prevents left-edge clipping for end-aligned sidebar customizer popovers', () => {
    const pos = computeClampedPopoverPosition(
      { left: 155, right: 183, top: 12, bottom: 40, width: 28, height: 28 },
      { width: 206, height: 240 },
      { width: 960, height: 720 },
      { side: 'bottom', align: 'end', offset: 6, margin: 8 },
    );

    expect(pos.left).toBe(8);
    expect(pos.top).toBe(46);
    expect(pos.resolvedSide).toBe('bottom');
  });

  it('prevents right-edge clipping for start-aligned popovers on narrow viewports', () => {
    const pos = computeClampedPopoverPosition(
      { left: 320, right: 360, top: 600, bottom: 630, width: 40, height: 30 },
      { width: 320, height: 260 },
      { width: 480, height: 680 },
      { side: 'top', align: 'start', offset: 6, margin: 8 },
    );

    expect(pos.left).toBe(152);
    expect(pos.left + 320).toBeLessThanOrEqual(480 - 8);
    expect(pos.resolvedSide).toBe('top');
  });

  it('auto-flips vertically when the preferred bottom side overflows the viewport', () => {
    const pos = computeClampedPopoverPosition(
      { left: 20, right: 48, top: 640, bottom: 668, width: 28, height: 28 },
      { width: 204, height: 220 },
      { width: 1024, height: 700 },
      { side: 'bottom', align: 'end', offset: 6, margin: 8 },
    );

    expect(pos.resolvedSide).toBe('top');
    expect(pos.top).toBe(414);
    expect(pos.left).toBe(8);
  });

  it('clamps context menu point coordinates on all four edges', () => {
    expect(
      computeClampedPointPosition(
        -20,
        -10,
        { width: 216, height: 136 },
        { width: 800, height: 600 },
        8,
      ),
    ).toEqual({ left: 8, top: 8 });

    expect(
      computeClampedPointPosition(
        780,
        590,
        { width: 216, height: 136 },
        { width: 800, height: 600 },
        8,
      ),
    ).toEqual({ left: 576, top: 456 });
  });
});
