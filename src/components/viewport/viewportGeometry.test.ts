import { afterEach, describe, expect, it, vi } from 'vitest';
import * as shared from '@auroraview/agent-ui/live-viewport';
import {
  clientPointToImageNormalized,
  compositeMonitorWallToDataUrl,
  computeRenderedImageRect,
  computeWheelZoom,
  cropFrameToDataUrl,
  formatChannelNumber,
  resolveMonitorGridLayout,
  resolveViewportSnapshotToAttachment,
  VIEWPORT_MAX_ZOOM,
  VIEWPORT_MIN_ZOOM,
} from './viewportGeometry';

afterEach(() => {
  vi.unstubAllGlobals();
});

function captureFixture(contextAvailable = true) {
  const ctx = {
    drawImage: vi.fn(), fillRect: vi.fn(), fillText: vi.fn(), strokeRect: vi.fn(),
    beginPath: vi.fn(), arc: vi.fn(), fill: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), stroke: vi.fn(),
  };
  const canvas = { width: 0, height: 0, getContext: () => contextAvailable ? ctx : null,
    toDataURL: vi.fn(() => 'data:image/jpeg;base64,fixture') };
  vi.stubGlobal('document', { createElement: () => canvas });
  vi.stubGlobal('Image', class {
    naturalWidth = 400;
    naturalHeight = 400;
    onload?: () => void;
    onerror?: () => void;
    set src(value: string) {
      if (value === 'broken') this.onerror?.();
      else this.onload?.();
    }
  });
  return { ctx, canvas };
}

describe('viewportGeometry', () => {
  it('never enlarges a narrow crop beyond the selected pixels or the image edge', async () => {
    const { ctx } = captureFixture();
    const roi = { x1: 0.98, x2: 1, y1: 0.1, y2: 0.13 };
    const result = await cropFrameToDataUrl('source', roi);
    expect(result).toMatchObject({ width: 8, height: 12 });
    expect(ctx.drawImage).toHaveBeenCalledWith(expect.anything(), 392, 40, 8, 12, 0, 0, 8, 12);
    for (const x1 of [1, 0.9999, NaN, -0.2]) {
      expect(await cropFrameToDataUrl('source', { ...roi, x1 })).toBeNull();
    }
    expect(ctx.drawImage).toHaveBeenCalledOnce();
  });

  it('attaches only the crop and never substitutes the original snapshot on failure', async () => {
    const { ctx } = captureFixture();
    const roi = { x1: 0.98, x2: 1, y1: 0.1, y2: 0.13 };
    const original = 'data:image/jpeg;base64,T1JJR0lOQUw=';
    expect(await resolveViewportSnapshotToAttachment(original, roi)).toEqual({
      dataUrl: 'data:image/jpeg;base64,fixture', base64Data: 'fixture', mimeType: 'image/jpeg',
    });
    expect(ctx.drawImage).toHaveBeenCalledWith(expect.anything(), 392, 40, 8, 12, 0, 0, 8, 12);
    expect(await resolveViewportSnapshotToAttachment(original, { ...roi, x1: 1 })).toBeNull();
    expect(await resolveViewportSnapshotToAttachment(original, null)).toMatchObject({ dataUrl: original });
  });

  it('maps reversed drag coordinates through the SDK before cropping the requested region', async () => {
    const { ctx, canvas } = captureFixture();
    const result = await cropFrameToDataUrl('source', { x1: 0.75, x2: 0.25, y1: 0.9, y2: 0.5 });
    expect(result).toEqual({ dataUrl: 'data:image/jpeg;base64,fixture', width: 200, height: 160 });
    expect(ctx.drawImage).toHaveBeenCalledWith(expect.anything(), 100, 200, 200, 160, 0, 0, 200, 160);
    expect(canvas.toDataURL).toHaveBeenCalledWith('image/jpeg', 0.9);
  });

  it.each([[2, 640], [4, 420], [6, 320]])('preserves every tile and its aspect ratio in a %i-column capture', async (cols, width) => {
    const { ctx, canvas } = captureFixture();
    const result = await compositeMonitorWallToDataUrl(['source', null, 'broken'].map((frameUrl, slotIndex) => ({
      slotIndex, frameUrl, title: 'Review', channelLabel: formatChannelNumber(slotIndex), online: slotIndex === 0,
    })), cols, 2);
    expect(result).toBe('data:image/jpeg;base64,fixture');
    expect(canvas.width).toBe(cols * width + 8 * (cols + 1));
    expect(ctx.drawImage).toHaveBeenCalledTimes(1);
    const [, x, y, w, h] = ctx.drawImage.mock.calls[0];
    expect(w).toBe(h);
    expect(x + w / 2).toBeCloseTo(8 + width / 2);
    expect(y).toBe(30);
    expect(ctx.fillText.mock.calls.map(([text]) => text)).toEqual([
      'CH-01 · Review', 'CH-02 · Review', 'NO SIGNAL · STANDBY', 'CH-03 · Review', 'NO SIGNAL · STANDBY',
    ]);
  });

  it('returns no substitute image when the capture canvas is unavailable', async () => {
    captureFixture(false);
    expect(await compositeMonitorWallToDataUrl([], 2, 2)).toBe('');
    expect(await cropFrameToDataUrl('source', { x1: 0, x2: 0.5, y1: 0, y2: 0.5 })).toBeNull();
  });

  it('uses SDK coordinates and only projects asymmetric presets for the uniform capture canvas', () => {
    expect(computeRenderedImageRect).toBe(shared.computeRenderedImageRect);
    expect(computeWheelZoom).toBe(shared.computeWheelZoom);
    expect(clientPointToImageNormalized).toBe(shared.clientPointToImageNormalized);
    for (const count of [5, 6, 7]) {
      const actual = resolveMonitorGridLayout('auto', count, 400, 800);
      expect(actual).toEqual(shared.resolveMonitorGridLayout(8, count, 400, 800));
      expect(actual.cols * actual.rows).toBe(actual.slotCount);
    }
  });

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

  it('fails a region crop instead of falling back to the full frame when image loading fails', async () => {
    class FailingImage {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_value: string) {
        setTimeout(() => this.onerror?.(), 0);
      }
    }
    vi.stubGlobal('Image', FailingImage);
    const result = await cropFrameToDataUrl('http://example.test/frame.jpg', {
      x1: 0.1, y1: 0.1, x2: 0.5, y2: 0.5,
    });
    expect(result).toBeNull();
  });

  it('fails a region crop when the 2D canvas context is unavailable', async () => {
    class OkImage {
      naturalWidth = 1920;
      naturalHeight = 1080;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_value: string) {
        setTimeout(() => this.onload?.(), 0);
      }
    }
    vi.stubGlobal('Image', OkImage);
    vi.stubGlobal('document', {
      createElement: () => ({ width: 0, height: 0, getContext: () => null }),
    });
    const result = await cropFrameToDataUrl('http://example.test/frame.jpg', {
      x1: 0.1, y1: 0.1, x2: 0.5, y2: 0.5,
    });
    expect(result).toBeNull();
  });

  it('resolves a data URL snapshot directly without fetching', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const dataUrl = 'data:image/jpeg;base64,QUJD';
    const result = await resolveViewportSnapshotToAttachment(dataUrl);
    expect(result).toEqual({ dataUrl, base64Data: 'QUJD', mimeType: 'image/jpeg' });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('reads an HTTP snapshot URL into bytes before attaching', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      blob: async () => ({ type: 'image/png' }),
    })));
    vi.stubGlobal('FileReader', class {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      readAsDataURL() {
        setTimeout(() => {
          (this as { result?: string }).result = 'data:image/png;base64,UE5H';
          this.onload?.();
        }, 0);
      }
    });
    const result = await resolveViewportSnapshotToAttachment('http://example.test/snapshot');
    expect(result).toEqual({
      dataUrl: 'data:image/png;base64,UE5H',
      base64Data: 'UE5H',
      mimeType: 'image/png',
    });
  });

  it('returns null when an HTTP snapshot cannot be read', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false })));
    const result = await resolveViewportSnapshotToAttachment('http://example.test/missing');
    expect(result).toBeNull();
  });
});
