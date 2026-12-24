/**
 * Zero-dependency PNG decoder, encoder, and visual baseline pixel-diff comparator (#95).
 *
 * Supports 8-bit RGB (colorType 2) and RGBA (colorType 6) non-interlaced PNGs produced
 * by Chromium CDP `Page.captureScreenshot`, using Node's built-in `node:zlib`.
 */

import fs from 'node:fs';
import zlib from 'node:zlib';

const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/** Decode an 8-bit RGB/RGBA PNG buffer into `{ width, height, rgba: Uint8Array }`. */
export function decodePng(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 33 || !buf.subarray(0, 8).equals(PNG_SIG)) {
    throw new Error('Invalid PNG signature');
  }
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idatChunks = [];

  while (offset + 8 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buf.length) break;

    if (type === 'IHDR') {
      width = buf.readUInt32BE(dataStart);
      height = buf.readUInt32BE(dataStart + 4);
      bitDepth = buf[dataStart + 8];
      colorType = buf[dataStart + 9];
      const interlace = buf[dataStart + 12];
      if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6) || interlace !== 0) {
        throw new Error(
          `Unsupported PNG format (bitDepth=${bitDepth}, colorType=${colorType}, interlace=${interlace})`,
        );
      }
    } else if (type === 'IDAT') {
      idatChunks.push(buf.subarray(dataStart, dataEnd));
    } else if (type === 'IEND') {
      break;
    }
    offset = dataEnd + 4;
  }

  if (width <= 0 || height <= 0 || idatChunks.length === 0) {
    throw new Error('Malformed PNG: missing IHDR or IDAT');
  }

  const raw = zlib.inflateSync(Buffer.concat(idatChunks));
  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const recon = new Uint8Array(height * stride);

  let inPos = 0;
  for (let y = 0; y < height; y += 1) {
    const filter = raw[inPos++];
    const rowStart = y * stride;
    const prevRowStart = (y - 1) * stride;
    for (let x = 0; x < stride; x += 1) {
      const byte = raw[inPos++];
      const a = x >= bpp ? recon[rowStart + x - bpp] : 0;
      const b = y > 0 ? recon[prevRowStart + x] : 0;
      const c = x >= bpp && y > 0 ? recon[prevRowStart + x - bpp] : 0;
      let val = byte;
      if (filter === 1) val = (byte + a) & 0xff;
      else if (filter === 2) val = (byte + b) & 0xff;
      else if (filter === 3) val = (byte + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) val = (byte + paeth(a, b, c)) & 0xff;
      else if (filter !== 0) throw new Error(`Unsupported PNG scanline filter ${filter}`);
      recon[rowStart + x] = val;
    }
  }

  if (bpp === 4) {
    return { width, height, rgba: recon };
  }
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0, j = 0; i < recon.length; i += 3, j += 4) {
    rgba[j] = recon[i];
    rgba[j + 1] = recon[i + 1];
    rgba[j + 2] = recon[i + 2];
    rgba[j + 3] = 255;
  }
  return { width, height, rgba };
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i];
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

/** Encode an RGBA Uint8Array into a valid PNG Buffer (filter 0). */
export function encodeRgbaPng(width, height, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc(height * (1 + stride));
  for (let y = 0; y < height; y += 1) {
    const dst = y * (1 + stride);
    raw[dst] = 0; // filter None
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), dst + 1);
  }
  const compressed = zlib.deflateSync(raw);
  return Buffer.concat([
    PNG_SIG,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', compressed),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * Compare two PNG buffers and return pixel-diff metrics plus optional diff image.
 *
 * @param {Buffer} actualBuf
 * @param {Buffer} baselineBuf
 * @param {{ channelTolerance?: number, maxDiffRatio?: number }} [options]
 */
export function comparePngBuffers(actualBuf, baselineBuf, options = {}) {
  const channelTolerance = options.channelTolerance ?? 10;
  const maxDiffRatio = options.maxDiffRatio ?? 0.015; // 1.5% default pixel diff threshold

  const actual = decodePng(actualBuf);
  const baseline = decodePng(baselineBuf);

  if (actual.width !== baseline.width || actual.height !== baseline.height) {
    return {
      passed: false,
      dimensionMismatch: true,
      actualSize: `${actual.width}x${actual.height}`,
      baselineSize: `${baseline.width}x${baseline.height}`,
      totalPixels: actual.width * actual.height,
      diffPixels: actual.width * actual.height,
      diffRatio: 1,
      maxDiffRatio,
      diffPng: null,
    };
  }

  const totalPixels = actual.width * actual.height;
  const diffRgba = new Uint8Array(totalPixels * 4);
  let diffPixels = 0;

  for (let i = 0; i < totalPixels; i += 1) {
    const off = i * 4;
    const dr = Math.abs(actual.rgba[off] - baseline.rgba[off]);
    const dg = Math.abs(actual.rgba[off + 1] - baseline.rgba[off + 1]);
    const db = Math.abs(actual.rgba[off + 2] - baseline.rgba[off + 2]);
    const da = Math.abs(actual.rgba[off + 3] - baseline.rgba[off + 3]);
    if (dr > channelTolerance || dg > channelTolerance || db > channelTolerance || da > channelTolerance) {
      diffPixels += 1;
      diffRgba[off] = 255;
      diffRgba[off + 1] = 45;
      diffRgba[off + 2] = 85;
      diffRgba[off + 3] = 255;
    } else {
      // Dim unchanged pixels so diffs pop clearly in artifacts.
      diffRgba[off] = actual.rgba[off] >> 2;
      diffRgba[off + 1] = actual.rgba[off + 1] >> 2;
      diffRgba[off + 2] = actual.rgba[off + 2] >> 2;
      diffRgba[off + 3] = 255;
    }
  }

  const diffRatio = totalPixels > 0 ? diffPixels / totalPixels : 0;
  const passed = diffRatio <= maxDiffRatio;
  return {
    passed,
    dimensionMismatch: false,
    actualSize: `${actual.width}x${actual.height}`,
    baselineSize: `${baseline.width}x${baseline.height}`,
    totalPixels,
    diffPixels,
    diffRatio: Number(diffRatio.toFixed(6)),
    maxDiffRatio,
    diffPng: passed ? null : encodeRgbaPng(actual.width, actual.height, diffRgba),
  };
}

export function comparePngFiles(actualPath, baselinePath, options = {}) {
  return comparePngBuffers(fs.readFileSync(actualPath), fs.readFileSync(baselinePath), options);
}
