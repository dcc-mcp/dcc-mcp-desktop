/**
 * Pure geometry, layout, wheel-zoom, and canvas-compositing utilities for
 * `DccLiveViewportSurface` (single screen & 1/2/4/8/16/24-channel monitor wall).
 */

export type ViewportGridPreset = 'auto' | 1 | 2 | 4 | 8 | 16 | 24;
export type ResolvedSlotCount = 1 | 2 | 4 | 8 | 16 | 24;

export interface BoxRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface NormalizedRegion {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface MonitorGridLayout {
  slotCount: ResolvedSlotCount;
  cols: number;
  rows: number;
  maxFps: number;
  captureMaxWidth: number;
}

export const VIEWPORT_MIN_ZOOM = 0.25;
export const VIEWPORT_MAX_ZOOM = 5.0;

/**
 * Computes the exact painted rectangle of an `object-contain` image inside its CSS layout box.
 * Prevents letterbox margins from skewing snip coordinates, click pass-through, or buddy overlays.
 */
export function computeRenderedImageRect(
  box: BoxRect,
  naturalWidth: number,
  naturalHeight: number,
): BoxRect {
  if (
    box.width <= 0 ||
    box.height <= 0 ||
    !Number.isFinite(naturalWidth) ||
    !Number.isFinite(naturalHeight) ||
    naturalWidth <= 0 ||
    naturalHeight <= 0
  ) {
    return { ...box };
  }
  const boxRatio = box.width / box.height;
  const imgRatio = naturalWidth / naturalHeight;
  if (imgRatio > boxRatio) {
    const renderedHeight = box.width / imgRatio;
    const offsetY = (box.height - renderedHeight) / 2;
    return {
      left: box.left,
      top: box.top + offsetY,
      width: box.width,
      height: renderedHeight,
    };
  }
  const renderedWidth = box.height * imgRatio;
  const offsetX = (box.width - renderedWidth) / 2;
  return {
    left: box.left + offsetX,
    top: box.top,
    width: renderedWidth,
    height: box.height,
  };
}

/**
 * Maps client pointer coordinates `(clientX, clientY)` onto normalized `[0..1]` image coordinates
 * using the exact painted content rectangle.
 */
export function clientPointToImageNormalized(
  clientX: number,
  clientY: number,
  imgRect: BoxRect,
): { nx: number; ny: number } | null {
  if (imgRect.width <= 0 || imgRect.height <= 0) return null;
  const nx = Math.min(1, Math.max(0, (clientX - imgRect.left) / imgRect.width));
  const ny = Math.min(1, Math.max(0, (clientY - imgRect.top) / imgRect.height));
  return { nx, ny };
}

/**
 * Resolves grid rows/cols and per-tile capture budgets for `auto | 1 | 2 | 4 | 8 | 16 | 24` monitor walls.
 */
export function resolveMonitorGridLayout(
  preset: ViewportGridPreset,
  connectedCount: number,
  containerWidth = 1280,
  containerHeight = 720,
): MonitorGridLayout {
  const slotCount: ResolvedSlotCount =
    preset === 'auto'
      ? connectedCount <= 1
        ? 1
        : connectedCount <= 2
          ? 2
          : connectedCount <= 4
            ? 4
            : connectedCount <= 8
              ? 8
              : connectedCount <= 16
                ? 16
                : 24
      : preset;

  const portrait = containerWidth > 0 && containerHeight > 0 && containerHeight > containerWidth * 1.15;

  switch (slotCount) {
    case 1:
      return { slotCount: 1, cols: 1, rows: 1, maxFps: 60, captureMaxWidth: 1080 };
    case 2:
      return portrait
        ? { slotCount: 2, cols: 1, rows: 2, maxFps: 30, captureMaxWidth: 960 }
        : { slotCount: 2, cols: 2, rows: 1, maxFps: 30, captureMaxWidth: 960 };
    case 4:
      return { slotCount: 4, cols: 2, rows: 2, maxFps: 20, captureMaxWidth: 680 };
    case 8:
      return portrait
        ? { slotCount: 8, cols: 2, rows: 4, maxFps: 12, captureMaxWidth: 480 }
        : { slotCount: 8, cols: 4, rows: 2, maxFps: 12, captureMaxWidth: 480 };
    case 16:
      return { slotCount: 16, cols: 4, rows: 4, maxFps: 8, captureMaxWidth: 360 };
    case 24:
      return portrait
        ? { slotCount: 24, cols: 4, rows: 6, maxFps: 6, captureMaxWidth: 300 }
        : { slotCount: 24, cols: 6, rows: 4, maxFps: 6, captureMaxWidth: 300 };
  }
}

/**
 * Computes smooth multiplicative zoom from mouse wheel delta.
 */
export function computeWheelZoom(
  currentZoom: number,
  deltaY: number,
  minZoom = VIEWPORT_MIN_ZOOM,
  maxZoom = VIEWPORT_MAX_ZOOM,
): number {
  if (!Number.isFinite(deltaY) || deltaY === 0) return currentZoom;
  // Scale gently for small trackpad deltas and crisply for notched mouse wheels
  const mag = Math.min(1.35, Math.max(0.45, Math.abs(deltaY) / 100));
  const factor = deltaY < 0 ? Math.pow(1.14, mag) : Math.pow(1 / 1.14, mag);
  const next = currentZoom * factor;
  const clamped = Math.min(maxZoom, Math.max(minZoom, next));
  // Snap softly to 1.00 when crossing right over 100%
  if (Math.abs(clamped - 1) < 0.03) return 1;
  return Math.round(clamped * 100) / 100;
}

export function normalizeRegion(roi: NormalizedRegion): NormalizedRegion {
  return {
    x1: Math.min(roi.x1, roi.x2),
    y1: Math.min(roi.y1, roi.y2),
    x2: Math.max(roi.x1, roi.x2),
    y2: Math.max(roi.y1, roi.y2),
  };
}

export function formatChannelNumber(index: number): string {
  return `CH-${String(index + 1).padStart(2, '0')}`;
}

export interface MonitorWallTileSnapshot {
  slotIndex: number;
  channelLabel: string;
  title: string;
  frameUrl: string | null;
  online: boolean;
}

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Image load failed'));
    img.src = src;
  });
}

/**
 * Crops a normalized `[0..1]` region out of a source frame URL via offscreen Canvas.
 */
export async function cropFrameToDataUrl(
  srcUrl: string,
  roi: NormalizedRegion,
): Promise<{ dataUrl: string; width: number; height: number } | null> {
  const norm = normalizeRegion(roi);
  try {
    const img = await loadImageElement(srcUrl);
    const sx = Math.max(0, Math.round(norm.x1 * img.naturalWidth));
    const sy = Math.max(0, Math.round(norm.y1 * img.naturalHeight));
    const sw = Math.max(24, Math.min(img.naturalWidth - sx, Math.round((norm.x2 - norm.x1) * img.naturalWidth)));
    const sh = Math.max(24, Math.min(img.naturalHeight - sy, Math.round((norm.y2 - norm.y1) * img.naturalHeight)));
    const canvas = document.createElement('canvas');
    canvas.width = sw;
    canvas.height = sh;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
    return { dataUrl: canvas.toDataURL('image/jpeg', 0.9), width: sw, height: sh };
  } catch {
    // A failed crop must never fall back to the full frame: the user selected a
    // region, and sending the whole image would leak content outside it.
    return null;
  }
}

/**
 * Stitches a multi-channel studio monitor wall into a single high-resolution composite JPEG
 * so users can capture or region-snip across 2/4/8/16/24 screens cleanly.
 */
export async function compositeMonitorWallToDataUrl(
  tiles: readonly MonitorWallTileSnapshot[],
  cols: number,
  rows: number,
): Promise<string> {
  const cellW = cols >= 6 ? 320 : cols >= 4 ? 420 : 640;
  const cellH = Math.round((cellW * 9) / 16);
  const gap = 8;
  const headerH = 22;
  const totalW = cols * cellW + (cols + 1) * gap;
  const totalH = rows * (cellH + headerH) + (rows + 1) * gap;

  const canvas = document.createElement('canvas');
  canvas.width = totalW;
  canvas.height = totalH;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  ctx.fillStyle = '#121316';
  ctx.fillRect(0, 0, totalW, totalH);

  const loadedImages = await Promise.all(
    tiles.map(async (tile) => {
      if (!tile.frameUrl) return null;
      try {
        return await loadImageElement(tile.frameUrl);
      } catch {
        return null;
      }
    }),
  );

  for (let i = 0; i < tiles.length; i += 1) {
    const tile = tiles[i]!;
    const col = i % cols;
    const row = Math.floor(i / cols);
    const x = gap + col * (cellW + gap);
    const y = gap + row * (cellH + headerH + gap);

    // Tile frame & header bar
    ctx.fillStyle = '#1b1d22';
    ctx.fillRect(x, y, cellW, headerH + cellH);
    ctx.strokeStyle = '#2d313a';
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 0.5, y + 0.5, cellW - 1, headerH + cellH - 1);

    // Header dot & label
    ctx.fillStyle = tile.online ? '#22c55e' : '#525866';
    ctx.beginPath();
    ctx.arc(x + 10, y + headerH / 2, 3, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#d4d8e1';
    ctx.font = '600 11px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textBaseline = 'middle';
    const caption = `${tile.channelLabel} · ${tile.title}`.slice(0, 34);
    ctx.fillText(caption, x + 20, y + headerH / 2);

    const img = loadedImages[i];
    const bodyY = y + headerH;
    ctx.fillStyle = '#0e0f12';
    ctx.fillRect(x + 1, bodyY, cellW - 2, cellH - 1);

    if (img && img.naturalWidth > 0 && img.naturalHeight > 0) {
      const fit = computeRenderedImageRect(
        { left: x + 1, top: bodyY, width: cellW - 2, height: cellH - 1 },
        img.naturalWidth,
        img.naturalHeight,
      );
      ctx.drawImage(img, fit.left, fit.top, fit.width, fit.height);
    } else {
      ctx.strokeStyle = '#242730';
      ctx.beginPath();
      ctx.moveTo(x + cellW / 2 - 14, bodyY + cellH / 2);
      ctx.lineTo(x + cellW / 2 + 14, bodyY + cellH / 2);
      ctx.moveTo(x + cellW / 2, bodyY + cellH / 2 - 14);
      ctx.lineTo(x + cellW / 2, bodyY + cellH / 2 + 14);
      ctx.stroke();

      ctx.fillStyle = '#6c7382';
      ctx.font = '500 11px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.textAlign = 'center';
      ctx.fillText('NO SIGNAL · STANDBY', x + cellW / 2, bodyY + cellH / 2 + 24);
      ctx.textAlign = 'left';
    }
  }

  return canvas.toDataURL('image/jpeg', 0.9);
}

export interface ViewportImageAttachment {
  dataUrl: string;
  base64Data: string;
  mimeType: string;
}

/**
 * Resolve a captured viewport frame into the attachment shape consumed by the
 * composer. The upload loop only forwards images with `base64Data`, so an HTTP
 * snapshot URL must be read into bytes before queueing; otherwise the capture
 * appears in the composer but is silently omitted from the request.
 */
export async function resolveViewportSnapshotToAttachment(
  frameUrl: string,
): Promise<ViewportImageAttachment | null> {
  const trimmed = frameUrl.trim();
  if (trimmed.startsWith('data:') && trimmed.includes(',')) {
    return {
      dataUrl: trimmed,
      base64Data: trimmed.slice(trimmed.indexOf(',') + 1),
      mimeType: /^data:image\/[^;]+/i.test(trimmed)
        ? trimmed.slice(5, trimmed.indexOf(';'))
        : 'image/jpeg',
    };
  }
  try {
    const resp = await fetch(trimmed);
    if (!resp.ok) return null;
    const blob = await resp.blob();
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('Failed to read image blob'));
      reader.readAsDataURL(blob);
    });
    const commaIdx = dataUrl.indexOf(',');
    if (commaIdx < 0 || !dataUrl.slice(commaIdx + 1)) return null;
    return {
      dataUrl,
      base64Data: dataUrl.slice(commaIdx + 1),
      mimeType: blob.type || 'image/jpeg',
    };
  } catch {
    return null;
  }
}
