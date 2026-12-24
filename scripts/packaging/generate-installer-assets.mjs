/**
 * Deterministically generates branded installer artwork for:
 * - Windows NSIS: headerImage (150x57, 24-bit BMP) & sidebarImage (164x314, 24-bit BMP)
 * - Windows WiX MSI: bannerPath (493x58, 24-bit BMP) & dialogImagePath (493x312, 24-bit BMP)
 * - macOS DMG: background (660x400, RGBA PNG)
 *
 * Uses zero external dependencies — reads `src-tauri/icons/512x512.png` directly via Node `zlib`.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync, inflateSync } from 'node:zlib';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '../..');
const ICON_PATH = resolve(ROOT, 'src-tauri/icons/512x512.png');
const OUT_DIR = resolve(ROOT, 'src-tauri/installer');

// --- Minimal PNG decoder (8-bit RGB / RGBA) ---
function decodePng(buffer) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (!buffer.subarray(0, 8).equals(sig)) throw new Error('Invalid PNG signature');
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idatChunks = [];
  let offset = 8;
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.subarray(offset + 4, offset + 8).toString('ascii');
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    offset += 12 + length;
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === 'IDAT') {
      idatChunks.push(data);
    } else if (type === 'IEND') {
      break;
    }
  }
  if (bitDepth !== 8 || (colorType !== 6 && colorType !== 2)) {
    throw new Error(`Unsupported PNG format: depth=${bitDepth}, colorType=${colorType}`);
  }
  const bpp = colorType === 6 ? 4 : 3;
  const raw = inflateSync(Buffer.concat(idatChunks));
  const stride = width * bpp;
  const recon = new Uint8Array(height * stride);
  const paeth = (a, b, c) => {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const rowStart = y * (stride + 1) + 1;
    const outStart = y * stride;
    for (let x = 0; x < stride; x++) {
      const val = raw[rowStart + x];
      const a = x >= bpp ? recon[outStart + x - bpp] : 0;
      const b = y > 0 ? recon[outStart - stride + x] : 0;
      const c = x >= bpp && y > 0 ? recon[outStart - stride + x - bpp] : 0;
      let v = val;
      if (filter === 1) v = (val + a) & 0xff;
      else if (filter === 2) v = (val + b) & 0xff;
      else if (filter === 3) v = (val + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) v = (val + paeth(a, b, c)) & 0xff;
      recon[outStart + x] = v;
    }
  }
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0, j = 0; i < width * height; i++, j += bpp) {
    rgba[i * 4] = recon[j];
    rgba[i * 4 + 1] = recon[j + 1];
    rgba[i * 4 + 2] = recon[j + 2];
    rgba[i * 4 + 3] = bpp === 4 ? recon[j + 3] : 255;
  }
  return { width, height, data: rgba };
}

// --- Minimal PNG encoder (32-bit RGBA) ---
const CRC_TABLE = (() => {
  const tbl = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    tbl[n] = c >>> 0;
  }
  return tbl;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 4, 'ascii');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

function encodePng(width, height, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc(height * (width * 4 + 1));
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0; // filter None
    Buffer.from(rgba.buffer, y * width * 4, width * 4).copy(raw, y * (width * 4 + 1) + 1);
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// --- 24-bit uncompressed Windows BMP encoder (NSIS / WiX compliant) ---
function encodeBmp24(width, height, rgba) {
  const rowStride = Math.ceil((width * 3) / 4) * 4;
  const pixelBytes = rowStride * height;
  const fileSize = 54 + pixelBytes;
  const buf = Buffer.alloc(fileSize);
  // BITMAPFILEHEADER
  buf.write('BM', 0, 2, 'ascii');
  buf.writeUInt32LE(fileSize, 2);
  buf.writeUInt32LE(54, 10);
  // BITMAPINFOHEADER
  buf.writeUInt32LE(40, 14);
  buf.writeInt32LE(width, 18);
  buf.writeInt32LE(height, 22); // positive => bottom-up
  buf.writeUInt16LE(1, 26); // planes
  buf.writeUInt16LE(24, 28); // 24-bit RGB
  buf.writeUInt32LE(0, 30); // BI_RGB (uncompressed)
  buf.writeUInt32LE(pixelBytes, 34);
  buf.writeInt32LE(2835, 38); // 72 DPI
  buf.writeInt32LE(2835, 42);
  for (let y = 0; y < height; y++) {
    const srcY = height - 1 - y;
    const dstRow = 54 + y * rowStride;
    for (let x = 0; x < width; x++) {
      const idx = (srcY * width + x) * 4;
      buf[dstRow + x * 3] = rgba[idx + 2]; // B
      buf[dstRow + x * 3 + 1] = rgba[idx + 1]; // G
      buf[dstRow + x * 3 + 2] = rgba[idx]; // R
    }
  }
  return buf;
}

// --- Canvas drawing helpers ---
function createCanvas(width, height, bg) {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    data[i * 4] = bg[0];
    data[i * 4 + 1] = bg[1];
    data[i * 4 + 2] = bg[2];
    data[i * 4 + 3] = bg[3] ?? 255;
  }
  return { width, height, data };
}

function blendPixel(canvas, x, y, r, g, b, a) {
  if (x < 0 || y < 0 || x >= canvas.width || y >= canvas.height || a <= 0) return;
  const idx = (y * canvas.width + x) * 4;
  const alpha = a / 255;
  const inv = 1 - alpha;
  canvas.data[idx] = Math.round(r * alpha + canvas.data[idx] * inv);
  canvas.data[idx + 1] = Math.round(g * alpha + canvas.data[idx + 1] * inv);
  canvas.data[idx + 2] = Math.round(b * alpha + canvas.data[idx + 2] * inv);
  canvas.data[idx + 3] = 255;
}

function fillRect(canvas, x0, y0, w, h, color) {
  const [r, g, b, a = 255] = color;
  for (let y = Math.max(0, y0); y < Math.min(canvas.height, y0 + h); y++) {
    for (let x = Math.max(0, x0); x < Math.min(canvas.width, x0 + w); x++) {
      blendPixel(canvas, x, y, r, g, b, a);
    }
  }
}

function fillVerticalGradient(canvas, x0, y0, w, h, top, bottom) {
  for (let y = 0; y < h; y++) {
    const t = h > 1 ? y / (h - 1) : 0;
    const r = Math.round(top[0] + (bottom[0] - top[0]) * t);
    const g = Math.round(top[1] + (bottom[1] - top[1]) * t);
    const b = Math.round(top[2] + (bottom[2] - top[2]) * t);
    fillRect(canvas, x0, y0 + y, w, 1, [r, g, b, 255]);
  }
}

function drawRoundedRectOutline(canvas, x0, y0, w, h, radius, color, fillColor = null) {
  const [r, g, b, a = 255] = color;
  for (let y = y0; y < y0 + h; y++) {
    for (let x = x0; x < x0 + w; x++) {
      const dx = Math.max(x0 + radius - x, 0, x - (x0 + w - 1 - radius));
      const dy = Math.max(y0 + radius - y, 0, y - (y0 + h - 1 - radius));
      const dist = Math.hypot(dx, dy);
      if (dist <= radius + 0.5) {
        if (dist >= radius - 1.1) {
          const edgeAlpha = Math.max(0, Math.min(1, 1 - Math.abs(dist - (radius - 0.3)) * 1.1));
          blendPixel(canvas, x, y, r, g, b, Math.round(a * edgeAlpha));
        } else if (fillColor) {
          blendPixel(canvas, x, y, fillColor[0], fillColor[1], fillColor[2], fillColor[3] ?? 255);
        }
      }
    }
  }
}

function drawSubtleGrid(canvas, x0, y0, w, h, step, color) {
  for (let x = x0 + step; x < x0 + w; x += step) {
    fillRect(canvas, x, y0, 1, h, color);
  }
  for (let y = y0 + step; y < y0 + h; y += step) {
    fillRect(canvas, x0, y, w, 1, color);
  }
}

function resizeRgba(src, dstW, dstH) {
  const out = new Uint8Array(dstW * dstH * 4);
  const scaleX = src.width / dstW;
  const scaleY = src.height / dstH;
  for (let y = 0; y < dstH; y++) {
    const sy0 = Math.floor(y * scaleY);
    const sy1 = Math.min(src.height, Math.max(sy0 + 1, Math.ceil((y + 1) * scaleY)));
    for (let x = 0; x < dstW; x++) {
      const sx0 = Math.floor(x * scaleX);
      const sx1 = Math.min(src.width, Math.max(sx0 + 1, Math.ceil((x + 1) * scaleX)));
      let r = 0, g = 0, b = 0, a = 0, count = 0;
      for (let sy = sy0; sy < sy1; sy++) {
        for (let sx = sx0; sx < sx1; sx++) {
          const idx = (sy * src.width + sx) * 4;
          const pa = src.data[idx + 3];
          r += src.data[idx] * pa;
          g += src.data[idx + 1] * pa;
          b += src.data[idx + 2] * pa;
          a += pa;
          count++;
        }
      }
      const dstIdx = (y * dstW + x) * 4;
      const avgA = a / count;
      if (avgA > 0) {
        out[dstIdx] = Math.round(r / a);
        out[dstIdx + 1] = Math.round(g / a);
        out[dstIdx + 2] = Math.round(b / a);
      }
      out[dstIdx + 3] = Math.round(avgA);
    }
  }
  return { width: dstW, height: dstH, data: out };
}

function composite(canvas, sprite, dx, dy) {
  for (let y = 0; y < sprite.height; y++) {
    for (let x = 0; x < sprite.width; x++) {
      const idx = (y * sprite.width + x) * 4;
      blendPixel(
        canvas,
        dx + x,
        dy + y,
        sprite.data[idx],
        sprite.data[idx + 1],
        sprite.data[idx + 2],
        sprite.data[idx + 3],
      );
    }
  }
}

function drawLine(canvas, x0, y0, x1, y1, thickness, color) {
  const [r, g, b, a = 255] = color;
  const minX = Math.max(0, Math.floor(Math.min(x0, x1) - thickness - 2));
  const maxX = Math.min(canvas.width - 1, Math.ceil(Math.max(x0, x1) + thickness + 2));
  const minY = Math.max(0, Math.floor(Math.min(y0, y1) - thickness - 2));
  const maxY = Math.min(canvas.height - 1, Math.ceil(Math.max(y0, y1) + thickness + 2));
  const vx = x1 - x0;
  const vy = y1 - y0;
  const lenSq = vx * vx + vy * vy || 1;
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const t = Math.max(0, Math.min(1, ((x - x0) * vx + (y - y0) * vy) / lenSq));
      const dist = Math.hypot(x - (x0 + t * vx), y - (y0 + t * vy));
      if (dist <= thickness + 0.8) {
        const cov = Math.max(0, Math.min(1, thickness + 0.8 - dist));
        blendPixel(canvas, x, y, r, g, b, Math.round(a * cov));
      }
    }
  }
}

// Studio palette (aligned with DCC Buddy brand + Magpie matte dark tokens)
const NAVY_TOP = [16, 37, 68];       // #102544
const NAVY_BOTTOM = [12, 18, 30];    // #0C121E
const MATTE_DARK = [20, 21, 24];     // #141518
const CYAN = [22, 185, 230];         // #16B9E6
const IVORY = [255, 254, 248];       // #FFFEF8

// Clean 5x7 geometric pixel-vector font for crisp DPI-independent "DCC BUDDY" lockup
const GLYPHS = {
  D: ['11110', '10001', '10001', '10001', '10001', '10001', '11110'],
  C: ['01111', '10000', '10000', '10000', '10000', '10000', '01111'],
  B: ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  U: ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
  Y: ['10001', '10001', '01010', '00100', '00100', '00100', '00100'],
  ' ': ['000', '000', '000', '000', '000', '000', '000'],
};

function drawWordmark(canvas, text, centerX, topY, scale, color) {
  const gap = scale * 2;
  let totalW = 0;
  for (let i = 0; i < text.length; i++) {
    const g = GLYPHS[text[i]];
    if (!g) continue;
    totalW += g[0].length * scale + (i < text.length - 1 ? gap : 0);
  }
  let cursorX = Math.round(centerX - totalW / 2);
  for (const ch of text) {
    const g = GLYPHS[ch];
    if (!g) continue;
    for (let row = 0; row < g.length; row++) {
      for (let col = 0; col < g[row].length; col++) {
        if (g[row][col] === '1') {
          fillRect(canvas, cursorX + col * scale, topY + row * scale, scale, scale, color);
        }
      }
    }
    cursorX += g[0].length * scale + gap;
  }
}

function drawSidebarPanel(canvas, panelWidth, panelHeight, icon) {
  fillVerticalGradient(canvas, 0, 0, panelWidth, panelHeight, NAVY_TOP, NAVY_BOTTOM);
  drawSubtleGrid(canvas, 0, 0, panelWidth, panelHeight, 24, [255, 255, 255, 11]);
  // Right subtle border + top cyan accent bar
  fillRect(canvas, 0, 0, panelWidth, 3, [...CYAN, 230]);
  fillRect(canvas, panelWidth - 1, 0, 1, panelHeight, [255, 255, 255, 24]);

  // Framed DCC Buddy emblem
  const iconSize = 76;
  const iconX = Math.round((panelWidth - iconSize) / 2);
  const iconY = 58;
  drawRoundedRectOutline(
    canvas,
    iconX - 8,
    iconY - 8,
    iconSize + 16,
    iconSize + 16,
    22,
    [255, 255, 255, 34],
    [10, 18, 34, 140],
  );
  composite(canvas, resizeRgba(icon, iconSize, iconSize), iconX, iconY);

  // Crisp "DCC BUDDY" studio wordmark + cyan accent rule
  drawWordmark(canvas, 'DCC BUDDY', Math.round(panelWidth / 2), iconY + iconSize + 24, 2, [...IVORY, 235]);
  fillRect(canvas, Math.round(panelWidth / 2) - 18, iconY + iconSize + 48, 36, 2, [...CYAN, 210]);
  fillRect(canvas, 28, panelHeight - 44, panelWidth - 56, 1, [255, 255, 255, 26]);
  // Three subtle studio node indicators (representing connected DCC hosts)
  const dotY = panelHeight - 26;
  const cx = Math.round(panelWidth / 2);
  for (const offset of [-18, 0, 18]) {
    fillRect(canvas, cx + offset - 2, dotY - 2, 5, 5, offset === 0 ? [...CYAN, 220] : [...IVORY, 90]);
  }
}

function generate() {
  mkdirSync(OUT_DIR, { recursive: true });
  const icon = decodePng(readFileSync(ICON_PATH));

  // 1. NSIS Header (150 x 57, 24-bit BMP)
  const nsisHeader = createCanvas(150, 57, [248, 250, 252, 255]);
  fillVerticalGradient(nsisHeader, 0, 0, 150, 57, [248, 250, 252], [238, 242, 247]);
  fillRect(nsisHeader, 0, 56, 150, 1, [203, 213, 225, 255]);
  fillRect(nsisHeader, 96, 0, 54, 56, [...NAVY_TOP, 255]);
  fillRect(nsisHeader, 96, 0, 2, 56, [...CYAN, 255]);
  composite(nsisHeader, resizeRgba(icon, 38, 38), 105, 9);
  writeFileSync(resolve(OUT_DIR, 'nsis-header.bmp'), encodeBmp24(150, 57, nsisHeader.data));

  // 2. NSIS Welcome/Finish Sidebar (164 x 314, 24-bit BMP)
  const nsisSidebar = createCanvas(164, 314, [...NAVY_BOTTOM, 255]);
  drawSidebarPanel(nsisSidebar, 164, 314, icon);
  writeFileSync(resolve(OUT_DIR, 'nsis-sidebar.bmp'), encodeBmp24(164, 314, nsisSidebar.data));

  // 3. WiX MSI Banner (493 x 58, 24-bit BMP)
  const wixBanner = createCanvas(493, 58, [255, 255, 255, 255]);
  fillRect(wixBanner, 0, 57, 493, 1, [226, 232, 240, 255]);
  fillRect(wixBanner, 430, 0, 63, 57, [...NAVY_TOP, 255]);
  fillRect(wixBanner, 430, 0, 2, 57, [...CYAN, 255]);
  composite(wixBanner, resizeRgba(icon, 40, 40), 442, 8);
  writeFileSync(resolve(OUT_DIR, 'wix-banner.bmp'), encodeBmp24(493, 58, wixBanner.data));

  // 4. WiX MSI Welcome/Finish Dialog (493 x 312, 24-bit BMP)
  const wixDialog = createCanvas(493, 312, [255, 255, 255, 255]);
  drawSidebarPanel(wixDialog, 164, 312, icon);
  writeFileSync(resolve(OUT_DIR, 'wix-dialog.bmp'), encodeBmp24(493, 312, wixDialog.data));

  // 5. macOS DMG Background (660 x 400, RGBA PNG)
  const dmg = createCanvas(660, 400, [...MATTE_DARK, 255]);
  fillVerticalGradient(dmg, 0, 0, 660, 400, [24, 26, 32], [16, 17, 21]);
  drawSubtleGrid(dmg, 0, 0, 660, 400, 32, [255, 255, 255, 7]);
  fillRect(dmg, 0, 0, 660, 3, [...CYAN, 210]);
  // Top-center subtle studio badge + DCC BUDDY wordmark
  composite(dmg, resizeRgba(icon, 36, 36), 312, 26);
  drawWordmark(dmg, 'DCC BUDDY', 330, 74, 2, [...IVORY, 220]);
  // Drop-zone frames aligned to appPosition (180, 210) and applicationFolderPosition (480, 210)
  drawRoundedRectOutline(dmg, 114, 144, 132, 132, 24, [255, 255, 255, 28], [255, 255, 255, 8]);
  drawRoundedRectOutline(dmg, 414, 144, 132, 132, 24, [22, 185, 230, 88], [22, 185, 230, 14]);
  // Clean arrow from app icon to Applications folder
  drawLine(dmg, 276, 210, 382, 210, 2.2, [...CYAN, 220]);
  drawLine(dmg, 368, 196, 384, 210, 2.2, [...CYAN, 220]);
  drawLine(dmg, 368, 224, 384, 210, 2.2, [...CYAN, 220]);
  writeFileSync(resolve(OUT_DIR, 'dmg-background.png'), encodePng(660, 400, dmg.data));

  console.log('Generated installer branding assets in src-tauri/installer/:');
  console.log('  - nsis-header.bmp (150x57, 24-bit BMP)');
  console.log('  - nsis-sidebar.bmp (164x314, 24-bit BMP)');
  console.log('  - wix-banner.bmp (493x58, 24-bit BMP)');
  console.log('  - wix-dialog.bmp (493x312, 24-bit BMP)');
  console.log('  - dmg-background.png (660x400, RGBA PNG)');
}

generate();
