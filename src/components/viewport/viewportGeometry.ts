import {
  computeRenderedImageRect, normalizeRegion, resolveMonitorGridLayout as resolveSharedGrid,
  type AgentViewportGridPreset, type AgentViewportNormalizedRegion as NormalizedRegion,
} from '@auroraview/agent-ui/live-viewport';

export {
  AGENT_VIEWPORT_MAX_ZOOM as VIEWPORT_MAX_ZOOM,
  AGENT_VIEWPORT_MIN_ZOOM as VIEWPORT_MIN_ZOOM,
  clientPointToImageNormalized, computeRenderedImageRect, computeWheelZoom, formatChannelNumber,
  normalizeRegion, type AgentViewportBoxRect as BoxRect, type AgentViewportNormalizedRegion as NormalizedRegion,
} from '@auroraview/agent-ui/live-viewport';

// The host compositor requires a uniform grid for whole-wall capture and region selection.
export type ViewportGridPreset = Exclude<AgentViewportGridPreset, 5 | 6 | 7>;

export function resolveMonitorGridLayout(
  preset: ViewportGridPreset, connectedCount: number, width?: number, height?: number,
) {
  const uniform = preset === 'auto' && connectedCount >= 5 && connectedCount <= 7 ? 8 : preset;
  return resolveSharedGrid(uniform, connectedCount, width, height);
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

/** Round both edges once so the readout and canvas select exactly the same pixels. */
export function viewportCropBounds(roi: NormalizedRegion, width: number, height: number) {
  const { x1, x2, y1, y2 } = normalizeRegion(roi);
  if (![x1, x2, y1, y2].every(value => value >= 0 && value <= 1)
    || !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
  const x = Math.round(x1 * width);
  const y = Math.round(y1 * height);
  const w = Math.round(x2 * width) - x;
  const h = Math.round(y2 * height) - y;
  return w > 0 && h > 0 ? { x, y, width: w, height: h } : null;
}

/**
 * Crops a normalized `[0..1]` region out of a source frame URL via offscreen Canvas.
 */
export async function cropFrameToDataUrl(
  srcUrl: string,
  roi: NormalizedRegion,
): Promise<{ dataUrl: string; width: number; height: number } | null> {
  try {
    const img = await loadImageElement(srcUrl);
    const bounds = viewportCropBounds(roi, img.naturalWidth, img.naturalHeight);
    if (!bounds) return null;
    const { x: sx, y: sy, width: sw, height: sh } = bounds;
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
  region?: NormalizedRegion | null,
): Promise<ViewportImageAttachment | null> {
  const source = region ? (await cropFrameToDataUrl(frameUrl, region))?.dataUrl : frameUrl;
  if (!source) return null;
  const trimmed = source.trim();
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
