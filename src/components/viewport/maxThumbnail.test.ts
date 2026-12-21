import { afterEach, describe, expect, it, vi } from 'vitest';
import { maxThumbnail } from './maxThumbnail';

const END = 0xfffffffe;
const FREE = 0xffffffff;
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAAANSURBVBhXY/jPwPAfAAUAAf+mXJtdAAAAAElFTkSuQmCC',
  'base64',
);
// One gray pixel, one quantization table and one symbol per Huffman table.
const jpeg = Buffer.from(
  'ffd8ffdb004300' + '01'.repeat(64) + 'ffc0000b080001000101011100' +
  'ffc400260001' + '00'.repeat(16) + '1001' + '00'.repeat(16) + 'ffda0008010100003f003fffd9',
  'hex',
);

function dib(width = 1, height = 1, depth = 24) {
  const palette = depth === 8 ? 256 * 4 : 0;
  const bytes = Buffer.alloc(40 + palette + Math.ceil(width * depth / 32) * 4 * Math.abs(height));
  bytes.writeUInt32LE(40, 0);
  bytes.writeInt32LE(width, 4);
  bytes.writeInt32LE(height, 8);
  bytes.writeUInt16LE(1, 12);
  bytes.writeUInt16LE(depth, 14);
  bytes.set([0x11, 0x22, 0x33, 0], 40);
  bytes[bytes.length - 2] = 0x33;
  return bytes;
}

// A 3ds Max clipboard picture containing a single unscaled RGB transfer.
function metafile(width: number, height: number) {
  const pixels = dib(width, height);
  const bytes = Buffer.alloc(54 + pixels.length + 6);
  bytes.writeUInt16LE(1, 0);
  bytes.writeUInt16LE(width, 2);
  bytes.writeUInt16LE(height, 4);
  bytes.writeUInt16LE(1, 8);
  bytes.writeUInt16LE(9, 10);
  bytes.writeUInt16LE(0x0300, 12);
  bytes.writeUInt32LE((bytes.length - 8) / 2, 14);
  const words = (28 + pixels.length) / 2;
  bytes.writeUInt32LE(words, 20);
  bytes.writeUInt32LE(words, 26);
  bytes.writeUInt16LE(0x0f43, 30);
  bytes.writeUInt32LE(0x00cc0020, 32);
  for (const offset of [38, 46]) {
    bytes.writeUInt16LE(height, offset);
    bytes.writeUInt16LE(width, offset + 2);
  }
  bytes.set(pixels, 54);
  bytes.writeUInt32LE(3, bytes.length - 6);
  return bytes;
}

function summary(image = dib(), format = 8) {
  // A second property follows the clipboard value, with its directory entry listed first.
  const bytes = Buffer.alloc(88 + Math.ceil(image.length / 4) * 4 + 8);
  bytes.writeUInt16LE(0xfffe, 0);
  bytes.writeUInt32LE(1, 24);
  bytes.set(Buffer.from('e0859ff2f94f6810ab9108002b27b3d9', 'hex'), 28);
  bytes.writeUInt32LE(48, 44);
  bytes.writeUInt32LE(bytes.length - 48, 48);
  bytes.writeUInt32LE(2, 52);
  bytes.writeUInt32LE(14, 56);
  bytes.writeUInt32LE(bytes.length - 56, 60);
  bytes.writeUInt32LE(17, 64);
  bytes.writeUInt32LE(24, 68);
  bytes.writeUInt32LE(0x47, 72);
  bytes.writeUInt32LE(image.length + 8, 76);
  bytes.writeInt32LE(-1, 80);
  bytes.writeUInt32LE(format, 84);
  bytes.set(image, 88);
  bytes.writeUInt32LE(3, bytes.length - 8);
  return bytes;
}

function compound(stream = summary(), size = 512) {
  const mini = stream.length < 4096;
  const unit = mini ? 64 : size;
  const count = Math.ceil(stream.length / unit);
  const start = mini ? 3 : 2;
  const file = Buffer.alloc((1 + start + Math.ceil(count * unit / size)) * size);
  file.set(Buffer.from('d0cf11e0a1b11ae1', 'hex'));
  file.writeUInt16LE(0x3e, 24);
  file.writeUInt16LE(size === 512 ? 3 : 4, 26);
  file.writeUInt16LE(0xfffe, 28);
  file.writeUInt16LE(size === 512 ? 9 : 12, 30);
  file.writeUInt16LE(6, 32);
  file.writeUInt32LE(size === 512 ? 0 : 1, 40);
  file.writeUInt32LE(1, 44);
  file.writeUInt32LE(1, 48);
  file.writeUInt32LE(4096, 56);
  file.writeUInt32LE(mini ? 2 : END, 60);
  file.writeUInt32LE(mini ? 1 : 0, 64);
  file.writeUInt32LE(END, 68);
  file.fill(0xff, 80, 512);

  const fat = file.subarray(size, 2 * size).fill(0xff);
  fat.writeUInt32LE(0xfffffffd, 0);
  fat.writeUInt32LE(END, 4);
  const directory = file.subarray(2 * size, 3 * size);
  function entry(id: number, name: string, type: number, first: number, length: number) {
    const row = directory.subarray(128 * id, 128 * (id + 1));
    row.write(name, 0, 'utf16le');
    row.writeUInt16LE((name.length + 1) * 2, 64);
    row[66] = type;
    row[67] = 1;
    row.fill(0xff, 68, 80);
    row.writeUInt32LE(first, 116);
    row.writeUInt32LE(length, 120);
    return row;
  }
  entry(0, 'Root Entry', 5, mini ? 3 : END, mini ? count * 64 : 0).writeUInt32LE(1, 76);
  entry(1, 'Scene', 2, END, 0).writeUInt32LE(2, 72);
  const preview = entry(2, '\x05SummaryInformation', 2, mini ? count - 1 : 2, stream.length);

  // Mini sectors run backwards. Ordinary streams skip their second sector until the end.
  const miniFat = file.subarray(3 * size, 4 * size);
  if (mini) {
    miniFat.fill(0xff);
    fat.writeUInt32LE(END, 8);
    for (let i = 0; i < Math.ceil(count * 64 / size); i++) {
      fat.writeUInt32LE((i + 1) * size >= count * 64 ? END : 4 + i, (3 + i) * 4);
    }
  }
  const ids = Array.from({ length: count }, (_, i) => mini ? count - 1 - i : 2 + i);
  if (!mini && count > 2) ids.push(...ids.splice(1, 1));
  ids.forEach((id, i) => {
    (mini ? miniFat : fat).writeUInt32LE(ids[i + 1] ?? END, id * 4);
    file.set(stream.subarray(i * unit, (i + 1) * unit), mini ? 4 * size + id * 64 : (id + 1) * size);
  });
  return { file, fat, directory, preview, miniFat, blob: () => new Blob([file]) };
}

afterEach(() => vi.unstubAllGlobals());

describe('maxThumbnail', () => {
  it.each([[3, 2], [128, 69], [512, 275]])('extracts the %i x %i bitmap without playing clipboard commands', async (w, h) => {
    const picture = metafile(w, h);
    const source = compound(summary(picture, 3), 4096);
    const preview = await maxThumbnail(source.blob());
    expect(preview?.type).toBe('image/bmp');
    const image = Buffer.from(await preview!.arrayBuffer());
    expect(image.readInt32LE(18)).toBe(w);
    expect(image.readInt32LE(22)).toBe(h);
    expect(image.subarray(54)).toEqual(picture.subarray(94, -6));
  });

  it('rejects other drawing commands, corrupt sizes, cropping and trailing records', async () => {
    const decode = vi.fn();
    vi.stubGlobal('createImageBitmap', decode);
    for (const offset of [0, 2, 4, 6, 8, 10, 12, 14, 18, 20, 24, 26, 30, 32, 36, 38, 40, 42, 46, 48, 50, 54, 58, 62]) {
      const picture = metafile(5, 7);
      picture[offset] ^= 1;
      expect(await maxThumbnail(compound(summary(picture, 3)).blob()), String(offset)).toBeNull();
    }
    const picture = metafile(5, 7);
    picture[picture.length - 2] = 1;
    expect(await maxThumbnail(compound(summary(picture, 3)).blob())).toBeNull();
    expect(await maxThumbnail(compound(summary(Buffer.concat([metafile(5, 7), picture]), 3)).blob())).toBeNull();
    expect(decode).not.toHaveBeenCalled();
  });

  it('wraps the root CF_DIB in a BMP with exact offsets, padded rows and BGR pixels', async () => {
    const result = await maxThumbnail(compound().blob());
    expect(result?.type).toBe('image/bmp');
    const bmp = Buffer.from(await result!.arrayBuffer());
    expect(bmp.toString('ascii', 0, 2)).toBe('BM');
    expect(bmp.readUInt32LE(2)).toBe(58);
    expect(bmp.readUInt32LE(10)).toBe(54);
    expect(bmp.readUInt32LE(34)).toBe(4);
    expect(bmp.subarray(54)).toEqual(Buffer.from([0x11, 0x22, 0x33, 0]));
  });

  it.each([512, 4096])('reads a fragmented %i-byte sector chain without loading the scene', async (size) => {
    const image = dib(57, -51);
    const { file } = compound(summary(image), size);
    const scene = new Blob([file, new Uint8Array(2 ** 20)]);
    const whole = vi.spyOn(scene, 'arrayBuffer');
    const reads = vi.spyOn(scene, 'slice');
    const result = await maxThumbnail(scene);
    const bmp = Buffer.from(await result!.arrayBuffer());
    expect(bmp.readInt32LE(22)).toBe(-51);
    expect(bmp.subarray(54)).toEqual(image.subarray(40));
    expect(whole).not.toHaveBeenCalled();
    expect(reads.mock.calls.length).toBeLessThanOrEqual(6);
    expect(reads.mock.calls.every(([, end]) => end! <= file.length)).toBe(true);
  });

  it('looks up a distant sector through the DIFAT without reading intervening data', async () => {
    const { file, preview, fat } = compound(summary(dib(40, 40)));
    const distant = 109 * 128;
    const scene = Buffer.alloc((distant + 2) * 512, 0xff);
    // Relocate the first stream sector, using its old slot (2) for the last FAT page.
    file.copy(scene, (distant + 1) * 512, 3 * 512, 4 * 512);
    preview.writeUInt32LE(distant, 116);
    file.writeUInt32LE(110, 44);
    file.writeUInt32LE(13, 68);
    file.writeUInt32LE(1, 72);
    for (let i = 1; i < 109; i++) {
      file.writeUInt32LE(13 + i, 76 + i * 4);
      fat.writeUInt32LE(0xfffffffd, (13 + i) * 4);
    }
    const lastFat = file.subarray(3 * 512, 4 * 512).fill(0xff);
    lastFat.writeUInt32LE(fat.readUInt32LE(8), 0);
    fat.writeUInt32LE(0xfffffffd, 8);
    fat.writeUInt32LE(0xfffffffc, 13 * 4);
    file.copy(scene);
    scene.writeUInt32LE(2, 14 * 512);
    scene.writeUInt32LE(END, 15 * 512 - 4);
    const blob = new Blob([scene]);
    const reads = vi.spyOn(blob, 'slice');
    expect((await maxThumbnail(blob))?.size).toBe(54 + 40 * 40 * 3);
    expect(reads.mock.calls.length).toBeLessThan(10);
  });

  it('follows a mini FAT chain across root stream sectors and preserves its palette', async () => {
    const image = dib(3, 1, 8);
    const result = await maxThumbnail(compound(summary(image)).blob());
    const bmp = Buffer.from(await result!.arrayBuffer());
    expect(bmp.readUInt32LE(10)).toBe(54 + 1024);
    expect(bmp.subarray(54)).toEqual(image.subarray(40));
  });

  it('ignores orphaned and nested thumbnails, raw images and unrelated streams', async () => {
    const { directory, blob } = compound();
    directory.writeUInt32LE(FREE, 128 + 72);
    expect(await maxThumbnail(blob())).toBeNull();
    directory[128 + 66] = 1;
    directory.writeUInt32LE(2, 128 + 76);
    expect(await maxThumbnail(blob())).toBeNull();
    expect(await maxThumbnail(new Blob([png, summary()]))).toBeNull();
  });

  it.each([
    ['wrong property set', 28, 0], ['wrong PID', 64, 18], ['wrong type', 72, 65],
    ['offset into table', 68, 8], ['overlapping properties', 76, 56], ['non-Windows clipboard', 80, 0],
    ['text clipboard', 84, 1], ['huge width', 92, 0x7fffffff], ['truncated pixels', 96, 2],
    ['unsupported compression', 104, 1],
  ] as const)('rejects %s', async (_, offset, value) => {
    const stream = summary();
    stream.writeUInt32LE(value, offset);
    expect(await maxThumbnail(compound(stream).blob())).toBeNull();
  });

  it('rejects cyclic chains, invalid sector IDs, oversized streams and short reads', async () => {
    const small = compound();
    small.miniFat.writeUInt32LE(2, 8);
    expect(await maxThumbnail(small.blob())).toBeNull();
    const normal = compound(summary(dib(40, 40)));
    normal.fat.writeUInt32LE(2, 8);
    expect(await maxThumbnail(normal.blob())).toBeNull();
    const invalid = compound();
    invalid.directory.writeUInt32LE(1, 128 + 72);
    expect(await maxThumbnail(invalid.blob())).toBeNull();
    const bad = compound();
    bad.preview.writeUInt32LE(0x7fffffff, 116);
    expect(await maxThumbnail(bad.blob())).toBeNull();
    const huge = compound();
    huge.preview.writeUInt32LE(0xffffffff, 120);
    expect(await maxThumbnail(huge.blob())).toBeNull();
    expect(await maxThumbnail(compound().blob().slice(0, -1))).toBeNull();
  });

  it.each([['image/png', png], ['image/jpeg', jpeg]] as const)('checks %s with the decoder before returning it', async (type, bytes) => {
    const close = vi.fn();
    const decode = vi.fn().mockResolvedValue({ close });
    vi.stubGlobal('createImageBitmap', decode);
    const { blob } = compound(summary(bytes, 0xc001));
    const image = await maxThumbnail(blob());
    expect(image?.type).toBe(type);
    expect(Buffer.from(await image!.arrayBuffer())).toEqual(bytes);
    expect(close).toHaveBeenCalledOnce();
    decode.mockRejectedValueOnce(new Error('Invalid image'));
    expect(await maxThumbnail(blob())).toBeNull();
  });

  it('rejects scripts and oversized images before decoding', async () => {
    const decode = vi.fn();
    vi.stubGlobal('createImageBitmap', decode);
    const registered = (bytes: Buffer<ArrayBuffer>) => compound(summary(bytes, 0xc001)).blob();
    const huge = Buffer.from(png);
    huge.writeUInt32BE(65535, 16);
    expect(await maxThumbnail(registered(huge))).toBeNull();
    expect(await maxThumbnail(registered(Buffer.from('<svg onload="alert(1)"/>')))).toBeNull();
    expect(await maxThumbnail(registered(Buffer.concat([Buffer.from('script'), png])))).toBeNull();
    expect(decode).not.toHaveBeenCalled();
  });
});
