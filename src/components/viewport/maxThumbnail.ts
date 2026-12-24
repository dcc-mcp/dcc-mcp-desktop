import type { PreviewSource } from './previewSource';

const END = 0xfffffffe;
const FREE = 0xffffffff;
const MAX_SUMMARY = 4 * 1024 * 1024;
const MAX_READ_BYTES = 8 * 1024 * 1024;

function check(valid: boolean): asserts valid {
  if (!valid) throw new Error('Invalid or unsupported .max thumbnail');
}

function u32(view: DataView, offset: number) {
  return view.getUint32(offset, true);
}

function part(view: DataView<ArrayBuffer>, offset: number, size = view.byteLength - offset) {
  check(offset >= 0 && size >= 0 && offset + size <= view.byteLength);
  return new DataView(view.buffer, view.byteOffset + offset, size);
}

type ReadTable = (offset: number, bytes: number) => Promise<DataView<ArrayBuffer>>;

// Only siblings in the root storage qualify. Ignore orphaned and nested previews.
async function findSummary(directory: ReadTable, first: number) {
  const pending = [first];
  const visited = new Set<number>();
  const names = new TextDecoder('utf-16le', { ignoreBOM: true });
  while (pending.length) {
    const id = pending.pop()!;
    if (id === FREE) continue;
    check(id !== 0 && !visited.has(id) && visited.size < 256);
    visited.add(id);
    const entry = await directory(id * 128, 128);
    const type = entry.getUint8(66);
    const size = entry.getUint16(64, true);
    check((type === 1 || type === 2) && size >= 2 && size <= 64 && size % 2 === 0);
    check(!entry.getUint16(size - 2, true));
    const name = names.decode(part(entry, 0, size - 2));
    if (type === 2 && name.toLowerCase() === '\x05summaryinformation') return entry;
    pending.push(u32(entry, 68), u32(entry, 72));
  }
  return null;
}

/** Follow only the CFB directory and allocation chains needed for SummaryInformation. */
async function readSummary(file: PreviewSource) {
  const header = new DataView(await file.slice(0, 512).arrayBuffer());
  check(header.byteLength === 512 && header.getBigUint64(0) === 0xd0cf11e0a1b11ae1n);
  const version = header.getUint16(26, true);
  const shift = header.getUint16(30, true);
  check((version === 3 && shift === 9) || (version === 4 && shift === 12));
  check(header.getUint16(28, true) === 0xfffe && header.getUint16(32, true) === 6);
  check(u32(header, 56) === 4096);
  const size = 2 ** shift;
  const sectors = Math.floor(file.size / size) - 1;
  const perPage = size / 4;
  let reads = 0;
  let budget = MAX_READ_BYTES - header.byteLength;
  const pages = new Map<number, DataView<ArrayBuffer>>();
  const used = new Set<number>();

  async function read(id: number, count = 1) {
    reads++;
    check(id < 0xfffffffa && id + count <= sectors && reads <= 1024);
    const start = (id + 1) * size;
    budget -= count * size;
    check(budget >= 0);
    const block = await file.slice(start, start + count * size).arrayBuffer();
    check(block.byteLength === count * size);
    return new DataView(block);
  }

  async function page(id: number, allocated = false) {
    check(used.has(id) === allocated);
    if (!pages.has(id)) pages.set(id, await read(id));
    return pages.get(id)!;
  }

  // The first 109 FAT sector IDs live in the header. Larger scenes use DIFAT pages.
  const difat: DataView[] = [];
  let nextDifat = u32(header, 68);
  async function next(id: number) {
    const index = Math.floor(id / perPage);
    check(index < u32(header, 44));
    let fatId: number;
    if (index < 109) {
      fatId = u32(header, 76 + index * 4);
    } else {
      const group = Math.floor((index - 109) / (perPage - 1));
      check(group < Math.min(u32(header, 72), 512));
      while (difat.length <= group) {
        const table = await page(nextDifat);
        check(!difat.includes(table));
        difat.push(table);
        nextDifat = u32(table, size - 4);
      }
      fatId = u32(difat[group], ((index - 109) % (perPage - 1)) * 4);
    }
    return u32(await page(fatId), (id % perPage) * 4);
  }

  // Directory, mini FAT and root mini stream are themselves regular sector chains.
  function claim(id: number) {
    check(id < sectors && !used.has(id) && !pages.has(id));
    used.add(id);
  }

  function table(first: number, length: number): ReadTable {
    const ids: number[] = [];
    let cursor = first;
    return async (offset: number, bytes: number) => {
      const index = Math.floor(offset / size);
      check(offset + bytes <= length && index < 8192);
      while (ids.length <= index) {
        claim(cursor);
        ids.push(cursor);
        cursor = await next(cursor);
        check(cursor === END || (cursor < sectors && !used.has(cursor)));
      }
      return part(await page(ids[index], true), offset % size, bytes);
    };
  }

  const directory = table(u32(header, 48), version === 4 ? u32(header, 40) * size : file.size);
  const root = await directory(0, 128);
  check(root.getUint8(66) === 5);
  const entry = await findSummary(directory, u32(root, 76));
  if (!entry) return null;
  const streamSize = (entry: DataView) =>
    version === 3 ? u32(entry, 120) : Number(entry.getBigUint64(120, true));
  const length = streamSize(entry);
  check(length > 0 && length <= MAX_SUMMARY);
  const data = new Uint8Array(length);
  let id = u32(entry, 116);
  if (length < 4096) {
    const miniFat = table(u32(header, 60), u32(header, 64) * size);
    const miniStream = table(u32(root, 116), streamSize(root));
    const seen = new Set<number>();
    for (let offset = 0; offset < length; offset += 64) {
      check(!seen.has(id));
      seen.add(id);
      const block = await miniStream(id * 64, 64);
      data.set(new Uint8Array(block.buffer, block.byteOffset, Math.min(64, length - offset)), offset);
      id = u32(await miniFat(id * 4, 4), 0);
    }
  } else {
    // Batch contiguous sectors so a thumbnail does not cost one file read per 512 bytes.
    let start = id;
    let offset = 0;
    for (let remaining = length; remaining > 0; remaining -= size) {
      claim(id);
      const following = await next(id);
      if (following !== id + 1 || remaining <= size) {
        const block = await read(start, id - start + 1);
        data.set(new Uint8Array(block.buffer, 0, Math.min(block.byteLength, length - offset)), offset);
        offset += block.byteLength;
        start = following;
      }
      id = following;
    }
  }
  check(id === END);
  return new DataView(data.buffer);
}

function thumbnailProperty(stream: DataView<ArrayBuffer>) {
  // FMTID_SummaryInformation (F29F85E0-4FF9-1068-AB91-08002B27B3D9).
  check(stream.getUint16(0, true) === 0xfffe && u32(stream, 24) === 1);
  check(stream.getBigUint64(28) === 0xe0859ff2f94f6810n && stream.getBigUint64(36) === 0xab9108002b27b3d9n);
  const start = u32(stream, 44);
  check(start >= 48 && start % 4 === 0);
  const section = part(stream, start, u32(stream, start));
  const count = u32(section, 4);
  check(count <= 1024 && 8 + count * 8 <= section.byteLength);
  let thumbnail = 0;
  const offsets = new Set<number>();
  for (let i = 0; i < count; i++) {
    const offset = u32(section, 12 + i * 8);
    check(offset >= 8 + count * 8 && offset % 4 === 0 && offset < section.byteLength && !offsets.has(offset));
    offsets.add(offset);
    if (u32(section, 8 + i * 8) === 17) { // PIDSI_THUMBNAIL
      check(!thumbnail);
      thumbnail = offset;
    }
  }
  if (!thumbnail) return null;
  let end = section.byteLength;
  for (const offset of offsets) if (offset > thumbnail) end = Math.min(end, offset);
  const property = part(section, thumbnail, end - thumbnail);
  check(u32(property, 0) === 0x47); // VT_CF
  const clip = part(property, 8, u32(property, 4));
  check(clip.getInt32(0, true) === -1); // Windows clipboard
  return { format: u32(clip, 4), data: part(clip, 8) };
}

function dimensions(width: number, height: number) {
  check(width > 0 && width <= 4096 && height > 0 && height <= 4096 && width * height <= 2048 ** 2);
}

/** Rebuild a standalone BMP using just the RGB header, palette and padded pixel rows. */
function bitmap(data: DataView<ArrayBuffer>) {
  const fileHeader = data.getUint16(0) === 0x424d ? 14 : 0;
  const dib = part(data, fileHeader);
  const headerSize = u32(dib, 0);
  const width = dib.getInt32(4, true);
  const height = Math.abs(dib.getInt32(8, true));
  dimensions(width, height);
  const depth = dib.getUint16(14, true);
  check([40, 108, 124].includes(headerSize) && dib.getUint16(12, true) === 1);
  check([1, 4, 8, 16, 24, 32].includes(depth) && u32(dib, 16) === 0);
  const colors = u32(dib, 32) || (depth <= 8 ? 2 ** depth : 0);
  check(colors <= Math.min(256, 2 ** depth));
  const pixels = Math.ceil(width * depth / 32) * 4 * height;
  const offset = headerSize + colors * 4;
  if (fileHeader) check(u32(data, 10) === fileHeader + offset && u32(data, 2) === data.byteLength);
  const rows = part(dib, headerSize, colors * 4 + pixels);
  const header = new DataView(new ArrayBuffer(54));
  header.setUint16(0, 0x424d);
  header.setUint32(2, 54 + rows.byteLength, true);
  header.setUint32(10, 54 + colors * 4, true);
  header.setUint32(14, 40, true);
  header.setInt32(18, width, true);
  header.setInt32(22, dib.getInt32(8, true), true);
  header.setUint16(26, 1, true);
  header.setUint16(28, depth, true);
  header.setUint32(34, pixels, true);
  header.setUint32(46, colors, true);
  return new Blob([header, rows], { type: 'image/bmp' });
}

/**
 * 3ds Max can store its preview as CF_METAFILEPICT. Accept only a single
 * unscaled META_STRETCHDIB (MS-WMF 2.3.1.6) followed by EOF. Extract the
 * embedded bitmap directly, without replaying a metafile or scanning for magic.
 */
function metafileBitmap(data: DataView<ArrayBuffer>) {
  const width = data.getInt16(2, true);
  const height = data.getInt16(4, true);
  dimensions(width, height);
  check(data.getUint16(0, true) === 1 && data.getUint16(6, true) === 0);

  const wmf = part(data, 8);
  check(wmf.getUint16(0, true) === 1 && wmf.getUint16(2, true) === 9 && wmf.getUint16(4, true) === 0x300);
  check(u32(wmf, 6) * 2 === wmf.byteLength && wmf.getUint16(10, true) === 0 && wmf.getUint16(16, true) === 0);
  const record = part(wmf, 18, wmf.byteLength - 18 - 6);
  check(u32(record, 0) * 2 === record.byteLength && u32(wmf, 12) === u32(record, 0));
  check(u32(wmf, wmf.byteLength - 6) === 3 && wmf.getUint16(wmf.byteLength - 2, true) === 0);

  // SRCCOPY, RGB colors, and matching rectangles at the origin.
  check(record.getUint16(4, true) === 0x0f43 && u32(record, 6) === 0x00cc0020 && record.getUint16(10, true) === 0);
  for (const offset of [12, 20]) {
    check(record.getInt16(offset, true) === height && record.getInt16(offset + 2, true) === width);
    check(u32(record, offset + 4) === 0);
  }
  const dib = part(record, 28);
  check(u32(dib, 0) === 40 && u32(dib, 4) === width && u32(dib, 8) === height);
  const image = bitmap(dib);
  check(image.size === 14 + dib.byteLength);
  return image;
}

// Bound the decoded size before handing registered clipboard images to the WebView decoder.
function compressed(data: DataView<ArrayBuffer>) {
  if (data.getBigUint64(0) === 0x89504e470d0a1a0an) {
    check(data.getUint32(8) === 13 && data.getUint32(12) === 0x49484452);
    dimensions(data.getUint32(16), data.getUint32(20));
    check(data.getBigUint64(data.byteLength - 8) === 0x49454e44ae426082n);
    return new Blob([data], { type: 'image/png' });
  }
  check(data.getUint16(0) === 0xffd8 && data.getUint16(data.byteLength - 2) === 0xffd9);
  for (let offset = 2; offset < data.byteLength && offset < 65536;) {
    const marker = data.getUint16(offset);
    const size = data.getUint16(offset + 2);
    check(marker >= 0xff00 && marker !== 0xffda && size >= 2 && offset + 2 + size <= data.byteLength);
    if ([0xffc0, 0xffc1, 0xffc2].includes(marker)) {
      check(size >= 11 && size === 8 + 3 * data.getUint8(offset + 9));
      dimensions(data.getUint16(offset + 7), data.getUint16(offset + 5));
      return new Blob([data], { type: 'image/jpeg' });
    }
    offset += 2 + size;
  }
  return null;
}

export async function maxThumbnail(file: PreviewSource): Promise<Blob | null> {
  try {
    const summary = await readSummary(file);
    const clip = summary && thumbnailProperty(summary);
    if (!clip) return null;
    const { format, data } = clip;
    if (format === 3) return metafileBitmap(data);
    // CF_DIB, CF_DIBV5 or a CF_BITMAP already carrying a BMP file header.
    if (format === 8 || format === 17 || (format === 2 && data.getUint16(0) === 0x424d)) {
      return bitmap(data);
    }
    if (format < 0xc000 || format > 0xffff || typeof createImageBitmap !== 'function') return null;
    const image = compressed(data);
    if (!image) return null;
    const decoded = await createImageBitmap(image);
    decoded.close();
    return image;
  } catch {
    return null;
  }
}
