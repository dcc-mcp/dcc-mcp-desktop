import { decompress } from 'fzstd';
import { rgbaBitmap } from './rgbaBitmap';
import type { PreviewSource } from './previewSource';

// Blender stores TEST before the scene data. Do not expand a whole production scene.
const limit = 4 * 1024 * 1024;

function zstdHeaderFrame(bytes: Uint8Array): Uint8Array | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const descriptor = bytes[4];
  const singleSegment = Boolean(descriptor & 0x20);
  // Blender's header is written in a self-contained frame without a dictionary.
  if (!singleSegment || (descriptor & 0x0b) !== 0) return null;
  const sizeWidth = 1 << (descriptor >>> 6);
  if (bytes.length < 5 + sizeWidth) return null;
  const expected = sizeWidth === 1 ? bytes[5] : sizeWidth === 2 ? view.getUint16(5, true) + 256
    : sizeWidth === 4 ? view.getUint32(5, true) : Number(view.getBigUint64(5, true));
  if (expected < 12 || expected > limit) return null;
  let cursor = 5 + sizeWidth;
  while (cursor + 3 <= bytes.length) {
    const block = bytes[cursor] | bytes[cursor + 1] << 8 | bytes[cursor + 2] << 16;
    const type = (block >>> 1) & 3;
    if (type === 3) return null;
    cursor += 3 + (type === 1 ? 1 : block >>> 3);
    if (block & 1) {
      if (descriptor & 4) cursor += 4;
      if (cursor > bytes.length) return null;
      return decompress(bytes.subarray(0, cursor), new Uint8Array(expected));
    }
  }
  return null;
}

async function gzipPrefix(file: Blob): Promise<Uint8Array> {
  const reader = file.stream().pipeThrough(new DecompressionStream('gzip')).getReader();
  const prefix = new Uint8Array(limit);
  let offset = 0;
  try {
    while (offset < limit) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = value.subarray(0, limit - offset);
      prefix.set(chunk, offset);
      offset += chunk.length;
    }
  } finally {
    await reader.cancel();
  }
  return prefix.subarray(0, offset);
}

function thumbnail(bytes: Uint8Array): Blob | null {
  const ascii = new TextDecoder('ascii');
  const header = ascii.decode(bytes.subarray(0, 17));
  const modern = /^BLENDER17-01v\d{4}/.test(header);
  if (!modern && !/^BLENDER[-_][vV]\d{3}/.test(header)) return null;
  const little = modern || header[8] === 'v';
  const blockWidth = modern ? 32 : header[7] === '-' ? 24 : 20;
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  let offset = modern ? 17 : 12;
  while (offset + blockWidth <= bytes.length) {
    const code = ascii.decode(bytes.subarray(offset, offset + 4));
    const length = modern ? Number(data.getBigUint64(offset + 16, true))
      : data.getUint32(offset + 4, little);
    offset += blockWidth;
    if (length > bytes.length - offset) return null;
    if (code === 'TEST' && length >= 8) {
      const w = data.getUint32(offset, little);
      const h = data.getUint32(offset + 4, little);
      if (!w || !h || w > 2048 || h > 2048 || 8 + w * h * 4 !== length) return null;
      return rgbaBitmap(w, h, bytes.subarray(offset + 8, offset + length), true);
    }
    if (code !== 'REND') return null;
    offset += length;
  }
  return null;
}

export async function blendThumbnail(file: PreviewSource): Promise<Blob | null> {
  // Most compressed saves fit the entire thumbnail frame in the cached prefix.
  const prefix = new Uint8Array(await file.slice(0, Math.min(file.size, 65536)).arrayBuffer());
  if (prefix.length < 12) return null;
  const magic = new DataView(prefix.buffer).getUint32(0, true);
  const zstd = magic === 0xfd2fb528;
  const gzip = (magic & 0xffff) === 0x8b1f;
  if (zstd) {
    const frame = zstdHeaderFrame(prefix);
    if (frame) return thumbnail(frame);
  } else if (!gzip) {
    const image = thumbnail(prefix);
    if (image) return image;
  }
  const end = Math.min(file.size, limit);
  if (end <= prefix.length) return gzip ? thumbnail(await gzipPrefix(new Blob([prefix]))) : null;
  const bytes = new Uint8Array(end);
  bytes.set(prefix);
  bytes.set(new Uint8Array(await file.slice(prefix.length, end).arrayBuffer()), prefix.length);
  if (zstd) {
    const frame = zstdHeaderFrame(bytes);
    return frame && thumbnail(frame);
  }
  return thumbnail(gzip ? await gzipPrefix(new Blob([bytes])) : bytes);
}
