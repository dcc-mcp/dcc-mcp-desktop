import { afterEach, describe, expect, it, vi } from 'vitest';
import { workspaceSource } from './previewSource';

const file = {
  path: 'scene.max', name: 'scene.max', ext: '.max', sizeBytes: 3 * 1024 ** 3,
  mediaUrl: 'http://127.0.0.1:7777/api/media?path=scene.max',
  updatedAt: '', language: '', content: '',
};

afterEach(() => vi.unstubAllGlobals());

describe('Studio media ranges', () => {
  it('does not follow a substituted file, origin or endpoint', () => {
    for (const url of [
      'https://example.invalid/api/media?path=scene.max',
      'http://127.0.0.1:7777/api/media?path=other.max',
      'http://127.0.0.1:7778/api/media?path=scene.max',
      'http://127.0.0.1:7777/api/media?path=scene.max&other=1',
      'http://127.0.0.1:7777/api/media?path=scene.max&path=other.max',
      'http://127.0.0.1:7777/api/other?path=scene.max',
    ]) {
      expect(() => workspaceSource({ ...file, mediaUrl: url }, new AbortController().signal, 'http://127.0.0.1:7777')).toThrow();
    }
  });

  it('fetches only a bounded prefix, reuses it and stops on tab change', async () => {
    const controller = new AbortController();
    const fetch = vi.fn().mockResolvedValue(new Response(new Uint8Array(65536), {
      status: 206, headers: { 'Content-Length': '65536', 'Content-Range': 'bytes 0-65535/3221225472' },
    }));
    vi.stubGlobal('fetch', fetch);
    const source = workspaceSource(file, controller.signal, 'http://127.0.0.1:7777');
    expect((await source.slice(0, 512).arrayBuffer()).byteLength).toBe(512);
    expect((await source.slice(512, 1024).arrayBuffer()).byteLength).toBe(512);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][1]).toMatchObject({
      headers: { Range: 'bytes=0-65535' }, redirect: 'error', credentials: 'omit',
    });
    controller.abort();
    await expect(source.slice(0, 12).arrayBuffer()).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('rejects unbounded reads and ignores servers that return an entire document', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response('wrong'));
    vi.stubGlobal('fetch', fetch);
    const source = workspaceSource(file, new AbortController().signal, 'http://127.0.0.1:7777');
    await expect(source.slice(0, file.sizeBytes).arrayBuffer()).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
    await expect(source.slice(0, 512).arrayBuffer()).rejects.toThrow();
  });

  it('reads only missing bytes when a pixel range overlaps the cached header', async () => {
    const partial = (start: number, pixel: number) => new Response(new Uint8Array(65536).fill(pixel), {
      status: 206, headers: {
        'Content-Length': '65536', 'Content-Range': `bytes ${start}-${start + 65535}/3221225472`,
      },
    });
    const fetch = vi.fn().mockResolvedValueOnce(partial(0, 31)).mockResolvedValueOnce(partial(65536, 63));
    vi.stubGlobal('fetch', fetch);
    const source = workspaceSource(file, new AbortController().signal, 'http://127.0.0.1:7777');
    await source.slice(0, 40).arrayBuffer();
    expect([...new Uint8Array(await source.slice(65534, 65538).arrayBuffer())]).toEqual([31, 31, 63, 63]);
    expect(fetch.mock.calls[1][1].headers.Range).toBe('bytes=65536-131071');
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it.each([undefined, 'bytes 16-65551/3221225472', 'bytes 0-65535/65536'])(
    'rejects unconfirmed byte ranges even when the length matches (%s)', async (range) => {
      const headers = new Headers({ 'Content-Length': '65536' });
      if (range) headers.set('Content-Range', range);
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(new Uint8Array(65536), {
        status: 206, headers,
      })));
      const source = workspaceSource(file, new AbortController().signal, 'http://127.0.0.1:7777');
      await expect(source.slice(0, 512).arrayBuffer()).rejects.toThrow();
    });
});
