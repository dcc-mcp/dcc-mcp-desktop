import { describe, expect, it } from 'vitest';
import {
  clientPointToImageNormalized,
  computeRenderedImageRect,
  computeWheelZoom,
  formatChannelNumber,
  resolveMonitorGridLayout,
  VIEWPORT_MAX_ZOOM,
  VIEWPORT_MIN_ZOOM,
} from './viewportGeometry';

describe('viewportGeometry', () => {
  it('computes exact object-contain painted image rect for wide and tall letterboxed containers', () => {
    // 16:9 image inside square 400x400 container -> vertically centered 400x225
    const wide = computeRenderedImageRect(
      { left: 100, top: 50, width: 400, height: 400 },
      1920,
      1080,
    );
    expect(wide.left).toBeCloseTo(100, 1);
    expect(wide.width).toBeCloseTo(400, 1);
    expect(wide.height).toBeCloseTo(225, 1);
    expect(wide.top).toBeCloseTo(50 + 87.5, 1);

    // 4:3 image inside ultra-wide 800x300 container -> horizontally centered 400x300
    const tall = computeRenderedImageRect(
      { left: 0, top: 0, width: 800, height: 300 },
      1200,
      900,
    );
    expect(tall.top).toBe(0);
    expect(tall.height).toBe(300);
    expect(tall.width).toBeCloseTo(400, 1);
    expect(tall.left).toBeCloseTo(200, 1);
  });

  it('maps pointer clicks cleanly onto normalized image space without letterbox skew', () => {
    const painted = computeRenderedImageRect(
      { left: 100, top: 100, width: 400, height: 400 },
      1920,
      1080,
    );
    const center = clientPointToImageNormalized(300, 300, painted);
    expect(center?.nx).toBeCloseTo(0.5, 3);
    expect(center?.ny).toBeCloseTo(0.5, 3);

    // Top edge of painted 16:9 video is at y=187.5 (not container top y=100)
    const topEdge = clientPointToImageNormalized(100, 187.5, painted);
    expect(topEdge?.nx).toBeCloseTo(0, 3);
    expect(topEdge?.ny).toBeCloseTo(0, 3);
  });

  it('supports 1/2/4/8/16/24-channel monitor wall grids and auto-sizing with adaptive FPS budgets', () => {
    expect(resolveMonitorGridLayout('auto', 0)).toMatchObject({ slotCount: 1, cols: 1, rows: 1 });
    expect(resolveMonitorGridLayout('auto', 3)).toMatchObject({ slotCount: 4, cols: 2, rows: 2 });
    expect(resolveMonitorGridLayout('auto', 7)).toMatchObject({ slotCount: 8, cols: 4, rows: 2 });
    expect(resolveMonitorGridLayout('auto', 14)).toMatchObject({ slotCount: 16, cols: 4, rows: 4 });
    expect(resolveMonitorGridLayout('auto', 20)).toMatchObject({ slotCount: 24, cols: 6, rows: 4 });

    // Portrait orientation transposes 2, 8, and 24 grids cleanly
    expect(resolveMonitorGridLayout(8, 2, 600, 900)).toMatchObject({ cols: 2, rows: 4 });
    expect(resolveMonitorGridLayout(24, 2, 600, 900)).toMatchObject({ cols: 4, rows: 6, maxFps: 6 });
  });

  it('always zooms smoothly from 100% on wheel up/down and clamps bounds', () => {
    const zoomedIn = computeWheelZoom(1, -120);
    expect(zoomedIn).toBeGreaterThan(1.1);

    const zoomedOut = computeWheelZoom(1, 120);
    expect(zoomedOut).toBeLessThan(0.92);

    expect(computeWheelZoom(VIEWPORT_MAX_ZOOM, -500)).toBe(VIEWPORT_MAX_ZOOM);
    expect(computeWheelZoom(VIEWPORT_MIN_ZOOM, 500)).toBe(VIEWPORT_MIN_ZOOM);
  });

  it('formats zero-padded monitor channel labels', () => {
    expect(formatChannelNumber(0)).toBe('CH-01');
    expect(formatChannelNumber(23)).toBe('CH-24');
  });
});
