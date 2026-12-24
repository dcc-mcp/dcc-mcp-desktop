import { describe, expect, it, vi } from 'vitest';
import { psdPreview } from './psdPreview';

const u16 = (n: number) => [n >>> 8, n & 255];
const u32 = (n: number) => [...u16(n >>> 16), ...u16(n & 65535)];
const even = (bytes: number[]) => bytes.length % 2 ? [...bytes, 0] : bytes;
const rgb = [1, 2, 3, 4, 10, 20, 30, 40, 100, 110, 120, 130];

function resource(id: number, data: number[], name: number[] = []) {
  return [56, 66, 73, 77, ...u16(id), ...even([name.length, ...name]), ...u32(data.length), ...even(data)];
}

// One gray 8x8 block clipped to a single pixel, with DC zero and end-of-block.
const jpeg = [
  255, 216,
  255, 219, 0, 67, 0, ...Array(64).fill(1),
  255, 192, 0, 11, 8, 0, 1, 0, 1, 1, 1, 17, 0,
  255, 196, 0, 38, 0, 1, ...Array(15).fill(0), 0, 16, 1, ...Array(15).fill(0), 0,
  255, 218, 0, 8, 1, 1, 0, 0, 63, 0, 63, 255, 217,
];

function thumbnail(data = jpeg, id = 1036, size = data.length) {
  return resource(id, [
    ...u32(1), ...u32(1), ...u32(1), ...u32(4), ...u32(4), ...u32(size),
    ...u16(24), ...u16(1), ...data,
  ]);
}

function fixture({
  width = 2, height = 2, channels = 3, depth = 8, mode = 3, version = 1,
  resources = [] as number[], layerSize = 0, compression = 0, data = rgb,
} = {}) {
  return new Blob([Uint8Array.from([
    56, 66, 80, 83, ...u16(version), 0, 0, 0, 0, 0, 0, ...u16(channels),
    ...u32(height), ...u32(width), ...u16(depth), ...u16(mode),
    ...u32(0), ...u32(resources.length), ...resources, ...u32(layerSize),
    ...u16(compression), ...data,
  ])]);
}

const pack = (...rows: number[][]) => [...rows.flatMap(row => u16(row.length)), ...rows.flat()];

async function bitmap(file: Blob) {
  const preview = await psdPreview(file);
  expect(preview?.kind).toBe('composite');
  expect(preview?.image.type).toBe('image/bmp');
  const buffer = await preview!.image.arrayBuffer();
  const header = new DataView(buffer);
  expect(header.getInt32(18, true)).toBe(2);
  expect(header.getInt32(22, true)).toBe(-2);
  return Array.from(new Uint8Array(buffer, header.getUint32(10, true)));
}

describe('PSD composite preview', () => {
  it('prefers planar RGB over a thumbnail and preserves top-down pixel order', async () => {
    expect(await bitmap(fixture({ resources: thumbnail() }))).toEqual([
      100, 10, 1, 255, 110, 20, 2, 255,
      120, 30, 3, 255, 130, 40, 4, 255,
    ]);
  });

  it('reads every channel length and decodes literal, repeat and no-op packets per row', async () => {
    const data = pack(
      [128, 1, 1, 2], [255, 3], [0, 10, 0, 20], [1, 30, 40, 128],
      [255, 100], [1, 120, 130], [255, 0], [255, 0],
    );
    expect(await bitmap(fixture({ compression: 1, channels: 4, data }))).toEqual([
      100, 10, 1, 255, 100, 20, 2, 255,
      120, 30, 3, 255, 130, 40, 3, 255,
    ]);
  });

  it('seeks past a 3 GiB layer section without reading its contents', async () => {
    const layerSize = 3 * 1024 ** 3;
    const source = fixture({ layerSize });
    const file = new Blob();
    Object.defineProperty(file, 'size', { value: source.size + layerSize });
    const slice = vi.spyOn(file, 'slice').mockImplementation((start = 0, end = file.size) => {
      if (end <= 38) return source.slice(start, end);
      if (start >= 38 + layerSize) return source.slice(start - layerSize, end - layerSize);
      throw new Error('Unexpected layer read');
    });
    expect(await bitmap(file)).toEqual(await bitmap(fixture()));
    expect(slice).toHaveBeenCalledWith(38 + layerSize, 40 + layerSize);
  });

  it('splits a large plane into bounded reads without losing the last row', async () => {
    const width = 1025;
    const height = 342;
    const plane = width * height;
    const data = new Uint8Array(3 * plane);
    data[plane - 1] = 1;
    data[2 * plane - 1] = 2;
    data[3 * plane - 1] = 3;
    const file = new Blob([fixture({ width, height, data: [] }), data]);
    const slice = vi.spyOn(file, 'slice');
    const preview = await psdPreview(file);
    expect(preview?.kind).toBe('composite');
    expect(new Uint8Array(await preview!.image.slice(-4).arrayBuffer())).toEqual(Uint8Array.of(3, 2, 1, 255));
    for (const [start, end] of slice.mock.calls) expect(end! - start!).toBeLessThanOrEqual(1024 ** 2);
  });

  it.each([
    { name: 'short literal', row: [1, 42] },
    { name: 'missing repeated byte', row: [255] },
    { name: 'overrun', row: [254, 42] },
    { name: 'underfill', row: [0, 42] },
    { name: 'extra packet', row: [255, 42, 0, 1] },
    { name: 'empty row', row: [] },
  ])('rejects a PackBits $name without consuming the next row', async ({ row }) => {
    const good = [255, 42];
    const data = pack(row, good, good, good, good, good);
    expect(await psdPreview(fixture({ compression: 1, data }))).toBeNull();
  });

  it('rejects invalid signatures, unknown versions, incomplete data and read failures', async () => {
    const file = fixture();
    for (const invalid of [
      new Blob(), new Blob([new Uint8Array(40)]), fixture({ version: 2 }),
      file.slice(0, -1), fixture({ compression: 1, data: [0, 2] }),
      fixture({ channels: 2 }), fixture({ height: 0 }), fixture({ layerSize: 0xffffffff }),
    ]) expect(await psdPreview(invalid)).toBeNull();
    vi.spyOn(file, 'slice').mockImplementation(() => { throw new Error('Read failed'); });
    await expect(psdPreview(file)).resolves.toBeNull();
  });
});

describe('PSD embedded thumbnail', () => {
  it.each([
    { compression: 2 }, { mode: 4 }, { depth: 16 }, { width: 8193 },
    { width: 8192, height: 8192 }, { layerSize: 0xffffffff }, { data: [1] },
    { compression: 1, data: pack([254, 1], ...Array(5).fill([255, 0])) },
  ])('falls back to JPEG for %j', async options => {
    const resources = [...resource(1000, [1, 2, 3], [65, 66]), ...thumbnail()];
    const preview = await psdPreview(fixture({ ...options, resources }));
    expect(preview?.kind).toBe('thumbnail');
    expect(preview?.image.type).toBe('image/jpeg');
    expect(Array.from(new Uint8Array(await preview!.image.arrayBuffer()))).toEqual(jpeg);
  });

  it('recognizes a legacy thumbnail even if the layer length is missing', async () => {
    const file = fixture({ resources: thumbnail(jpeg, 1033) });
    expect((await psdPreview(file.slice(0, -18)))?.kind).toBe('thumbnail');
  });

  it('shares the JPEG read budget across repeated corrupt resources', async () => {
    const size = 1024 ** 2;
    const header = Uint8Array.from(thumbnail([], 1036, size));
    header.set(u32(28 + size), 8);
    const bad = new Blob([header, new Uint8Array(size)]);
    const file = new Blob([
      fixture({ depth: 16 }).slice(0, 30), Uint8Array.from(u32(2 * bad.size)), bad, bad,
    ]);
    const slice = vi.spyOn(file, 'slice');
    expect(await psdPreview(file)).toBeNull();
    expect(slice.mock.calls.filter(([start, end]) => end! - start! === size)).toHaveLength(1);
  });

  it('rejects oversized, mislabeled and truncated resources', async () => {
    const wrongSize = [...jpeg];
    wrongSize[wrongSize.indexOf(192) + 6] = 255;
    for (const resources of [
      thumbnail(wrongSize), thumbnail([255, 216, 255, 217]), thumbnail(jpeg.slice(0, -2)),
      thumbnail(jpeg, 1036, 0xffffffff), thumbnail().slice(0, -2), resource(1036, jpeg),
    ]) expect(await psdPreview(fixture({ compression: 3, resources }))).toBeNull();
  });
});
