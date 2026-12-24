import { rgbaBitmap } from './rgbaBitmap';
import type { PreviewSource } from './previewSource';

const MAX_PIXELS = 16 * 1024 * 1024;
const MAX_SIDE = 8192;
const MAX_READ = 1024 * 1024;
const MAX_RGB_BYTES = 64 * 1024 * 1024;
const MAX_RESOURCES = 256;
const MAX_THUMB_SIDE = 2048;

async function read(file: PreviewSource, start: number, length: number, end = file.size) {
  if (length > MAX_READ || start + length > end || end > file.size) {
    throw new RangeError('Invalid PSD range');
  }
  const buffer = await file.slice(start, start + length).arrayBuffer();
  if (buffer.byteLength !== length) throw new RangeError('Incomplete PSD range');
  return new DataView(buffer);
}

// PackBits packets cannot cross a scanline, even within a single channel.
function unpackRow(row: Uint8Array, pixels: Uint8Array, target: number, width: number) {
  const end = target + width * 4;
  let pos = 0;
  while (pos < row.length) {
    const code = row[pos++];
    if (code === 128) continue;
    const literal = code < 128;
    const count = literal ? code + 1 : 257 - code;
    if (target + count * 4 > end || pos + (literal ? count : 1) > row.length) {
      throw new RangeError('Invalid PackBits packet');
    }
    for (let i = 0; i < count; i++, target += 4) {
      pixels[target] = row[literal ? pos++ : pos];
    }
    if (!literal) pos++;
  }
  if (target !== end) throw new RangeError('Incomplete PackBits row');
}

async function composite(file: PreviewSource, start: number, width: number, height: number, channels: number) {
  const layerBytes = (await read(file, start, 4)).getUint32(0);
  let offset = start + 4 + layerBytes;
  const compression = (await read(file, offset, 2)).getUint16(0);
  if (compression > 1) return null;
  offset += 2;

  // The RLE table covers all planes. Extra channels may be saved selections.
  const lengths = compression === 1 ? await read(file, offset, channels * height * 2) : null;
  offset += lengths?.byteLength ?? 0;
  const rowSize = (row: number) => lengths?.getUint16(row * 2) ?? width;
  const rgbRows = height * 3;
  let total = 0;
  for (let row = 0; row < height * channels; row++) {
    const size = rowSize(row);
    if (!size) return null;
    total += size;
    if (row < rgbRows && total > MAX_RGB_BYTES) return null;
  }
  if (offset + total > file.size) return null;

  const pixels = new Uint8Array(width * height * 4).fill(255);
  for (let row = 0; row < rgbRows;) {
    // Read whole rows in bounded batches. PSD v1 row lengths fit in 16 bits.
    let next = row;
    let bytes = 0;
    while (next < rgbRows && bytes + rowSize(next) <= MAX_READ) bytes += rowSize(next++);
    const block = new Uint8Array((await read(file, offset, bytes)).buffer);
    offset += bytes;
    let pos = 0;
    for (; row < next; row++) {
      const target = (row % height) * width * 4 + Math.floor(row / height);
      const size = rowSize(row);
      if (lengths) {
        unpackRow(block.subarray(pos, pos + size), pixels, target, width);
      } else {
        for (let x = 0; x < width; x++) pixels[target + x * 4] = block[pos + x];
      }
      pos += size;
    }
  }
  return rgbaBitmap(width, height, pixels);
}

// Check the JPEG frame itself before handing it to an image decoder. The PSD
// resource dimensions alone cannot bound the decoded size of an embedded file.
function matchesJpegFrame(data: DataView, width: number, height: number) {
  const end = data.byteLength - 2;
  if (end < 2 || data.getUint16(0) !== 0xffd8 || data.getUint16(end) !== 0xffd9) return false;
  let pos = 2;
  let foundFrame = false;
  while (pos + 4 <= end) {
    if (data.getUint8(pos++) !== 0xff) return false;
    while (pos < end && data.getUint8(pos) === 0xff) pos++;
    if (pos + 3 > end) return false;
    const marker = data.getUint8(pos++);
    const length = data.getUint16(pos);
    if (length < 2 || pos + length > end) return false;
    if (marker === 0xda) {
      return foundFrame && length >= 8 && length === 6 + 2 * data.getUint8(pos + 2) && pos + length < end;
    }
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xcc) {
      if (foundFrame || marker > 0xc2 || length < 11 || length !== 8 + 3 * data.getUint8(pos + 7) ||
          data.getUint8(pos + 2) !== 8 ||
          data.getUint16(pos + 3) !== height || data.getUint16(pos + 5) !== width) return false;
      foundFrame = true;
    }
    pos += length;
  }
  return false;
}

async function thumbnail(file: PreviewSource, pos: number, end: number) {
  let remaining = MAX_READ;
  for (let index = 0; index < MAX_RESOURCES && pos < end; index++) {
    const resource = await read(file, pos, 7, end);
    if (resource.getUint32(0) !== 0x3842494d) return null; // 8BIM
    const id = resource.getUint16(4);
    // Both the Pascal name (including its length byte) and the data are even-padded.
    pos += 6 + ((resource.getUint8(6) + 2) & ~1);
    const size = (await read(file, pos, 4, end)).getUint32(0);
    pos += 4;
    const next = pos + size + (size & 1);
    if (next > end) return null;
    if ((id === 1036 || id === 1033) && size >= 28) {
      const header = await read(file, pos, 28, end);
      const width = header.getUint32(4);
      const height = header.getUint32(8);
      const bytes = header.getUint32(20);
      if (header.getUint32(0) === 1 && width && height && width <= MAX_THUMB_SIDE &&
          height <= MAX_THUMB_SIDE && bytes <= remaining && bytes <= size - 28) {
        remaining -= bytes;
        const jpeg = await read(file, pos + 28, bytes, end);
        if (matchesJpegFrame(jpeg, width, height)) {
          return new Blob([jpeg.buffer], { type: 'image/jpeg' });
        }
      }
    }
    pos = next;
  }
  return null;
}

export async function psdPreview(file: PreviewSource): Promise<{ image: Blob; kind: 'composite' | 'thumbnail' } | null> {
  try {
    const header = await read(file, 0, 30);
    if (header.getUint32(0) !== 0x38425053 || header.getUint16(4) !== 1) return null; // 8BPS
    const channels = header.getUint16(12);
    const height = header.getUint32(14);
    const width = header.getUint32(18);
    const depth = header.getUint16(22);
    const mode = header.getUint16(24);
    const resources = 30 + header.getUint32(26);
    const start = resources + 4;
    const end = start + (await read(file, resources, 4)).getUint32(0);

    if (mode === 3 && depth === 8 && channels >= 3 && channels <= 56 &&
        width && height && width <= MAX_SIDE && height <= MAX_SIDE && width * height <= MAX_PIXELS) {
      // A broken or missing layer section must not hide an earlier thumbnail.
      const image = await composite(file, end, width, height, channels).catch(() => null);
      if (image) return { image, kind: 'composite' };
    }
    const image = await thumbnail(file, start, end);
    return image ? { image, kind: 'thumbnail' } : null;
  } catch {
    return null;
  }
}
