import { afterEach, describe, expect, it, vi } from 'vitest';
import { CueMeshClient } from './cuemeshClient';
import { probeWorkspaceMedia } from './workspaceStreamProbe';

const { send } = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock('./tauriLoopbackFetch', () => ({ loopbackAwareFetch: send }));

const base = 'http://127.0.0.1:7474';
const file = 'P:/project/renders/审片 #01.mp4';
const stream = (range = 'bytes 0-0/1291538', type = 'video/mp4', status = 206) =>
  new Response('x', { status, headers: { 'Content-Range': range, 'Content-Type': type } });

afterEach(() => send.mockReset());

describe('single-port media without the Studio metadata service', () => {
  it('preserves a JSON missing-file response without trying an alternative route', async () => {
    const client = new CueMeshClient(base, base);
    send.mockResolvedValueOnce(Response.json({ error: 'missing' }, { status: 404 }));
    await expect(client.readWorkspaceFile(file)).rejects.toMatchObject({ status: 404 });
    expect(send).toHaveBeenCalledOnce();
  });

  it('requires range and MIME evidence from the same service before opening a video', async () => {
    const client = new CueMeshClient(base, base);
    send.mockResolvedValueOnce(new Response(null, { status: 404 })).mockResolvedValueOnce(stream());
    const loaded = await client.readWorkspaceFile(file);
    const mediaUrl = base + '/api/v1/files/stream?path=' + encodeURIComponent(file);
    expect(send).toHaveBeenLastCalledWith(mediaUrl, expect.objectContaining({
      method: 'GET', headers: { Range: 'bytes=0-0' }, redirect: 'error',
    }));
    expect(loaded).toMatchObject({
      mediaKind: 'video', content: '', mediaUrl, path: file, name: '审片 #01.mp4',
      sizeBytes: 1291538, exists: true, ext: '.mp4',
    });
  });

  it('keeps a denied read, a separate bridge and a missing document authoritative', async () => {
    for (const [bridge, path, status] of [
      [base, file, 403], [base + '/other', file, 404], [base, '/docs/notes.txt', 404],
    ] as const) {
      send.mockResolvedValueOnce(new Response(null, { status }));
      await expect(new CueMeshClient(base, bridge).readWorkspaceFile(path)).rejects.toMatchObject({ status });
    }
    expect(send).toHaveBeenCalledTimes(3);
  });

  it('does not send a local path to other origins or follow unsafe paths', async () => {
    for (const origin of ['https://example.org', 'http://u@localhost', 'ftp://localhost', base + '?q=1', base + '#x']) {
      expect(await probeWorkspaceMedia(origin, file)).toBeUndefined();
    }
    for (const path of ['relative.mp4', '//host/file.mp4', '/project/../other.mp4', '/a\u0000.mp4']) {
      expect(await probeWorkspaceMedia(base, path)).toBeUndefined();
    }
    expect(send).not.toHaveBeenCalled();
  });

  it('rejects login pages, mismatched data, unbounded responses and invalid lengths', async () => {
    for (const response of [stream(undefined, 'text/html'), stream('', 'video/mp4', 200), stream(''),
      stream('bytes 0-0/0'), stream('bytes 0-0/999999999999999999999')]) {
      send.mockResolvedValueOnce(response);
      expect(await probeWorkspaceMedia(base, file)).toBeUndefined();
      expect(response.bodyUsed).toBe(true);
    }
    send.mockResolvedValueOnce(new Response(null, { status: 403 }));
    await expect(probeWorkspaceMedia(base, file)).rejects.toMatchObject({ status: 403 });
  });

  it('discards a late result from the previous connection', async () => {
    const client = new CueMeshClient(base, base);
    send.mockResolvedValueOnce(new Response(null, { status: 404 })).mockImplementationOnce(() => {
      client.setEndpoint('http://127.0.0.1:7475');
      return stream();
    });
    await expect(client.readWorkspaceFile(file)).rejects.toThrow('connection changed');
  });
});
