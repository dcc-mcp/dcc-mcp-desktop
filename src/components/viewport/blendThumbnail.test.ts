import { gzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { blendThumbnail } from './blendThumbnail';

function fixture(header: string) {
  const width = header.length === 17 ? 32 : header[7] === '_' ? 20 : 24;
  const little = header.includes('v');
  const data = new Uint8Array(header.length + width * 2 + 16);
  const view = new DataView(data.buffer);
  data.set(new TextEncoder().encode(header + 'REND'));
  let pos = header.length + width;
  data.set(new TextEncoder().encode('TEST'), pos);
  view.setUint32(pos + (width === 32 ? 16 : 4), 16, little);
  pos += width;
  view.setUint32(pos, 1, little);
  view.setUint32(pos + 4, 2, little);
  // Red lower pixel, translucent blue upper pixel.
  data.set([255, 0, 0, 255, 0, 0, 255, 128], pos + 8);
  return data;
}

function rawFrame(data: Uint8Array) {
  const frame = new Uint8Array(9 + data.length);
  frame.set([0x28, 0xb5, 0x2f, 0xfd, 0x20, data.length]);
  new DataView(frame.buffer).setUint16(6, data.length * 8 + 1, true);
  frame.set(data, 9);
  return frame;
}

describe('Blender saved thumbnails', () => {
  it.each(['BLENDER_v280', 'BLENDER-V310', 'BLENDER-v402', 'BLENDER17-01v0501'])(
    'reads %s blocks without flipping the scene', async (header) => {
      const image = await blendThumbnail(new Blob([fixture(header)]));
      expect(image?.type).toBe('image/bmp');
      const bmp = new DataView(await image!.arrayBuffer());
      expect(bmp.getInt32(18, true)).toBe(1);
      expect(bmp.getInt32(22, true)).toBe(2);
      expect([...new Uint8Array(bmp.buffer, bmp.getUint32(10, true))])
        .toEqual([0, 0, 255, 255, 255, 0, 0, 128]);
    },
  );

  it('decodes only the leading Zstandard frame or a legacy gzip header', async () => {
    const data = fixture('BLENDER17-01v0501');
    const raw = await blendThumbnail(new Blob([data]));
    for (const file of [new Blob([rawFrame(data), new Uint8Array(32)]), new Blob([gzipSync(data)])]) {
      const decoded = await blendThumbnail(file);
      expect(await decoded?.arrayBuffer()).toEqual(await raw?.arrayBuffer());
    }
  });

  it('does not transfer the whole scene prefix for a small saved thumbnail', async () => {
    const file = new Blob([rawFrame(fixture('BLENDER17-01v0501')), new Uint8Array(8 * 1024 * 1024)]);
    const read = vi.spyOn(file, 'slice');
    expect((await blendThumbnail(file))?.type).toBe('image/bmp');
    expect(read.mock.calls).toEqual([[0, 65536]]);
  });

  it('continues from the prefix boundary for a larger uncompressed thumbnail', async () => {
    const header = fixture('BLENDER-v402').subarray(0, 60);
    const data = new Uint8Array(60 + 8 + 128 * 128 * 4);
    data.set(header);
    const view = new DataView(data.buffer);
    view.setUint32(40, data.length - 60, true);
    view.setUint32(60, 128, true);
    view.setUint32(64, 128, true);
    const file = new Blob([data]);
    const read = vi.spyOn(file, 'slice');
    expect((await blendThumbnail(file))?.size).toBe(122 + 128 * 128 * 4);
    expect(read.mock.calls).toEqual([[0, 65536], [65536, data.length]]);
  });

  it('rejects invalid lengths, fake signatures, oversized frames and absent thumbnails', async () => {
    const invalid = fixture('BLENDER-v402');
    invalid[invalid.length - 12] = 0xff;
    const huge = rawFrame(invalid);
    huge.set([0xa0, 0xff, 0xff, 0xff, 0x7f], 4);
    for (const part of [invalid, huge, invalid.slice(0, 23), 'BLENDER-v402GLOB....................TEST', 'TEST']) {
      expect(await blendThumbnail(new Blob([part]))).toBeNull();
    }
  });
});
