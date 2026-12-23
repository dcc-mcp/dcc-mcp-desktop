import { describe, expect, it } from 'vitest';
import { BrowserSwarmOverlay } from '../../vendor/cua/swarm-overlay';

function makeSizedContainer(width: number, height: number): HTMLElement {
  return {
    clientWidth: width,
    clientHeight: height,
    getBoundingClientRect: () => ({
      width,
      height,
      left: 0,
      top: 0,
      right: width,
      bottom: height,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }),
  } as unknown as HTMLElement;
}

describe('BrowserSwarmOverlay multi-DPI & multi-resolution scaling', () => {
  it('shrinks cleanly on dense 16-up / 24-up monitor tiles so Voxy never blocks tiny viewports', () => {
    const tinyTile = makeSizedContainer(240, 140);
    const overlay = new BrowserSwarmOverlay({ container: tinyTile, useLightDom: true });
    overlay.configure({ cursor_scale: 0.52, font_scale: 0.72, adaptive_resolution: true, reference_height: 820 });
    const scales = overlay.computeAdaptiveScales();
    expect(scales.cursorScale).toBeGreaterThanOrEqual(0.34);
    expect(scales.cursorScale).toBeLessThanOrEqual(0.55);
  });

  it('caps scale safely on 4K high-DPI viewports and never balloons across DPI changes', () => {
    const originalDpr = (globalThis as { window?: { devicePixelRatio?: number } }).window?.devicePixelRatio;
    try {
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: {
          innerWidth: 3840,
          innerHeight: 2160,
          devicePixelRatio: 2.0,
        },
      });
      const uhdStage = makeSizedContainer(1800, 1100);
      const overlay = new BrowserSwarmOverlay({ container: uhdStage, useLightDom: true });
      overlay.configure({ cursor_scale: 0.88, font_scale: 0.92, adaptive_resolution: true, reference_height: 820 });
      const scales = overlay.computeAdaptiveScales();
      expect(scales.cursorScale).toBeLessThanOrEqual(1.1);
      expect(scales.cursorScale).toBeGreaterThan(0.7);
      expect(scales.fontScale).toBeLessThanOrEqual(1.1);
    } finally {
      if (originalDpr !== undefined && (globalThis as { window?: { devicePixelRatio?: number } }).window) {
        (globalThis as { window?: { devicePixelRatio?: number } }).window!.devicePixelRatio = originalDpr;
      }
    }
  });
});
