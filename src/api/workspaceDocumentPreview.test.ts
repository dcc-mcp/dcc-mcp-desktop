import { invoke } from '@tauri-apps/api/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CueMeshClient } from './cuemeshClient';
import { WorkspaceDocumentPreviewUnavailable } from './workspaceDocumentPreview';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

const origin = 'http://127.0.0.1:7474';
const path = 'P:\\qa\\备注 #1+50%.txt';
const send = vi.fn<typeof fetch>();
const missing = () => new Response(null, { status: 404 });
const streamUrl = (file: string) => origin + '/api/v1/files/stream?path=' + encodeURIComponent(file);

function range(body: BodyInit, type: string, span: string, length?: string) {
  const headers = new Headers({ 'Content-Type': type, 'Content-Range': 'bytes ' + span });
  if (length !== undefined) headers.set('Content-Length', length);
  return new Response(body, { status: 206, headers });
}

function preview(response: Response, file = path) {
  send.mockResolvedValueOnce(missing()).mockResolvedValueOnce(response);
  return new CueMeshClient(origin, origin).readWorkspaceFile(file, undefined, 'document-preview');
}

beforeEach(() => { vi.stubGlobal('fetch', send); });
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe('explicit workspace document previews', () => {
  it('requests one bounded range, preserves decoded native characters and counts UTF-8 bytes', async () => {
    const loaded = await preview(range('审核', 'text/plain; charset=utf-8', '0-5/6', '6'));
    expect(loaded).toMatchObject({
      path, name: '备注 #1+50%.txt', content: '审核', sizeBytes: 6, readOnly: true, exists: true,
    });
    expect(send).toHaveBeenNthCalledWith(1, origin + '/api/workspace/file?path=' + encodeURIComponent(path),
      expect.objectContaining({ redirect: 'error', method: 'GET' }));
    expect(send).toHaveBeenNthCalledWith(2, streamUrl(path), expect.objectContaining({
      method: 'GET', redirect: 'error', headers: { Range: 'bytes=0-1048575' },
    }));
    expect(send).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['.CSV', 'application/octet-stream', '列,值\r\n1,2', 'text'],
    ['.json', 'application/json', '{"title":"#1"}', 'json'],
    ['.md', 'text/plain; charset=utf-8', '# Notes\n<script>x</script>', 'text'],
  ])('keeps %s as inert read-only content', async (ext, type, content, language) => {
    const size = new TextEncoder().encode(content).length;
    const loaded = await preview(range(content, type, '0-' + (size - 1) + '/' + size), '/qa/report' + ext);
    expect(loaded).toMatchObject({ ext: ext.toLowerCase(), language, content, sizeBytes: size, readOnly: true });
    expect(loaded.mediaKind).toBeUndefined();
    expect(loaded.mediaUrl).toBeUndefined();
  });

  it('accepts the pinned empty-file response only with an explicit zero length', async () => {
    const empty = new Response(null, { headers: { 'Content-Type': 'text/plain', 'Content-Length': '0' } });
    await expect(preview(empty)).resolves.toMatchObject({ sizeBytes: 0, content: '', readOnly: true });
  });

  it.each([
    ['pdf', 'application/pdf', 'pdf'], ['mp3', 'audio/mpeg', 'audio'],
    ['wav', 'audio/wav', 'audio'], ['ogg', 'audio/ogg', 'audio'],
  ])('probes %s without buffering the asset', async (ext, type, mediaKind) => {
    const file = '/qa/sample.' + ext;
    const response = range('x', type, '0-0/9021104', '1');
    await expect(preview(response, file)).resolves.toMatchObject({
      sizeBytes: 9021104, mediaUrl: streamUrl(file), mediaKind, content: '', readOnly: true,
    });
    expect(send).toHaveBeenLastCalledWith(streamUrl(file), expect.objectContaining({ headers: { Range: 'bytes=0-0' } }));
    expect(response.bodyUsed).toBe(true);
  });

  it('uses the existing authenticated HTTP bridge and never asks for filesystem access', async () => {
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
    const native = vi.mocked(invoke);
    native.mockResolvedValueOnce({ status: 404, headers: { 'content-length': '0' }, body: '' })
      .mockResolvedValueOnce({ status: 206, body: 'ok', headers: {
        'content-range': 'bytes 0-1/2', 'content-type': 'text/plain; charset=utf-8', 'content-length': '2',
      } });
    await expect(new CueMeshClient(origin, origin).readWorkspaceFile(path, undefined, 'document-preview'))
      .resolves.toMatchObject({ content: 'ok', readOnly: true });
    expect(native.mock.calls.map(([command]) => command)).toEqual(['cuemesh_workbench_fetch', 'cuemesh_workbench_fetch']);
    expect(native).toHaveBeenLastCalledWith('cuemesh_workbench_fetch', {
      url: streamUrl(path), method: 'GET', headers: { Range: 'bytes=0-1048575' }, body: null,
    });
    expect(send).not.toHaveBeenCalled();
  });

  it('accepts a native replacement for a binary MP3 byte only with a one-byte receipt', async () => {
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
    const native = vi.mocked(invoke);
    const client = new CueMeshClient(origin, origin);
    for (const length of ['1', '3']) {
      native.mockResolvedValueOnce({ status: 404, headers: {}, body: '' })
        .mockResolvedValueOnce({ status: 206, body: '\ufffd', headers: {
          'content-range': 'bytes 0-0/20', 'content-type': 'audio/mpeg', 'content-length': length,
        } });
      const result = client.readWorkspaceFile('/qa/sound.mp3', undefined, 'document-preview');
      if (length === '1') await expect(result).resolves.toMatchObject({ mediaKind: 'audio', sizeBytes: 20 });
      else await expect(result).rejects.toMatchObject({ kind: 'unavailable' });
    }
  });

  it('leaves an ordinary workspace read and successful Studio metadata authoritative', async () => {
    const client = new CueMeshClient(origin, origin);
    const metadata = { name: 'report.md', path: '/qa/report.md', ext: '.md', content: 'editable' };
    send.mockResolvedValueOnce(missing()).mockResolvedValueOnce(Response.json(metadata));
    await expect(client.readWorkspaceFile(path)).rejects.toThrow('Read file HTTP 404');
    const loaded = await client.readWorkspaceFile(metadata.path, undefined, 'document-preview');
    expect(loaded).toMatchObject(metadata);
    expect(loaded.readOnly).toBeUndefined();
    expect(send).toHaveBeenCalledTimes(2);
  });
});

describe('workspace authorization and ambiguity', () => {
  it('never retries a denial, an ambiguous missing file, a redirect or a server error', async () => {
    const failures = [
      ...[301, 401, 403, 405, 500].map(status => new Response(null, { status })),
      Response.json({ error: 'missing file' }, { status: 404 }),
      new Response('{"error":"denied"}', { status: 404 }),
      new Response('Not permitted', { status: 404 }),
      ...['application/problem+json', 'text/html'].map(type =>
        new Response(null, { status: 404, headers: { 'Content-Type': type } })),
      new Response(null, { status: 404, headers: { 'WWW-Authenticate': 'Basic' } }),
    ];
    for (const response of failures) {
      send.mockResolvedValueOnce(response);
      await expect(new CueMeshClient(origin, origin).readWorkspaceFile(path, undefined, 'document-preview'))
        .rejects.toMatchObject({ status: response.status });
    }
    expect(send).toHaveBeenCalledTimes(failures.length);
  });

  it('does not move the lookup between services or stream from a non-local or non-root endpoint', async () => {
    for (const bridge of ['http://localhost:7475', 'https://example.invalid', origin + '/relay', 'http://user@localhost']) {
      const base = bridge === 'http://localhost:7475' ? origin : bridge;
      send.mockResolvedValueOnce(missing());
      await expect(new CueMeshClient(base, bridge).readWorkspaceFile(path, undefined, 'document-preview')).rejects.toMatchObject({ status: 404 });
    }
    expect(send).toHaveBeenCalledTimes(4);
  });

  it('keeps active formats, unsupported extensions, images, video and ambiguous paths off the stream', async () => {
    const files = [
      '/qa/a.mjs', '/qa/a.xml', '/qa/a.html', '/qa/a.svg', '/qa/a.mdx', '/qa/a.flac', '/qa/a.png', '/qa/a.mp4',
      'notes.txt', 'file:///qa/notes.txt', 'C:notes.txt', '//server/notes.txt', '\\\\server\\notes.txt',
      'C:/qa/.. /notes.txt', '/qa/../notes.txt', 'C:/qa/notes.txt:alt.txt', '/qa/x\u0000.txt',
    ];
    for (const file of files) {
      send.mockResolvedValueOnce(missing());
      await expect(new CueMeshClient(origin, origin).readWorkspaceFile(file, undefined, 'document-preview'))
        .rejects.toBeInstanceOf(WorkspaceDocumentPreviewUnavailable);
    }
    expect(send).toHaveBeenCalledTimes(files.length);
  });

  it('does not follow redirects or expose a transport error containing the requested path', async () => {
    const redirected = Object.defineProperty(missing(), 'redirected', { value: true });
    const swapped = Object.defineProperty(range('x', 'text/plain', '0-0/1'), 'url', { value: origin + '/other' });
    const client = new CueMeshClient(origin, origin);
    send.mockResolvedValueOnce(redirected);
    await expect(client.readWorkspaceFile(path, undefined, 'document-preview')).rejects.toThrow('Unexpected workspace preview redirect');
    await expect(preview(swapped)).rejects.toThrow('Unexpected workspace preview redirect');
    send.mockRejectedValueOnce(new Error('Request failed: ' + streamUrl(path)));
    await expect(client.readWorkspaceFile(path, undefined, 'document-preview')).rejects.toThrow(/^Workspace preview request failed$/);
    expect(send).toHaveBeenCalledTimes(4);
  });

  it('rejects an empty 404 that advertises a body or a partial result', async () => {
    for (const headers of [{ 'Content-Length': '80' }, { 'Content-Range': 'bytes 0-0/1' }]) {
      send.mockResolvedValueOnce(new Response(null, { status: 404, headers }));
      await expect(new CueMeshClient(origin, origin).readWorkspaceFile(path, undefined, 'document-preview'))
        .rejects.toMatchObject({ status: 404 });
    }
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('requires a real one-byte range probe for binary previews', async () => {
    const headers = { 'Content-Type': 'application/pdf', 'Content-Range': 'bytes 0-0/2', 'Content-Length': '1' };
    for (const body of [null, '', 'xx']) {
      await expect(preview(new Response(body, { status: 206, headers }), '/qa/report.pdf'))
        .rejects.toMatchObject({ kind: 'unavailable' });
    }
  });

  it('cancels the body as soon as it exceeds the advertised size', async () => {
    const cancel = vi.fn();
    const data = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array([65]));
        controller.enqueue(new Uint8Array([66]));
      },
      cancel,
    });
    await expect(preview(range(data, 'text/plain', '0-0/1'))).rejects.toMatchObject({ kind: 'unavailable' });
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('discards text if the connection changes while the body is being read', async () => {
    const client = new CueMeshClient(origin, origin);
    const content = new ReadableStream({
      pull(controller) {
        client.setEndpoint('http://localhost:7475');
        controller.enqueue(new Uint8Array([65]));
        controller.close();
      },
    }, { highWaterMark: 0 });
    send.mockResolvedValueOnce(missing()).mockResolvedValueOnce(range(content, 'text/plain', '0-0/1'));
    await expect(client.readWorkspaceFile(path, undefined, 'document-preview')).rejects.toThrow('connection changed');
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('retains stream HTTP failures without an alternative route or a selection prompt', async () => {
    for (const status of [401, 403, 404, 416, 500]) {
      await expect(preview(Response.json({ error: path }, { status }))).rejects.toMatchObject({
        status, message: 'Read file HTTP ' + status,
      });
    }
    expect(send).toHaveBeenCalledTimes(10);
  });

  it('rejects ignored, partial, oversized, malformed or inconsistent byte ranges', async () => {
    for (const response of [
      new Response('ok'), new Response(null, { status: 206 }),
      range('ok', 'text/plain', '1-2/3'), range('ok', 'text/plain', '0-1/3'),
      range('ok', 'text/plain', '0-1/*'), range('ok', 'text/plain', '0-1/2', '1'),
      range('ok', 'text/plain', '0-1048576/1048577'), range('ok', 'text/plain', '0-0/1'),
      range('ok', 'text/plain', '0-2/3'), range('ok', 'text/plain', '0-0/9007199254740993'),
    ]) {
      await expect(preview(response)).rejects.toMatchObject({ kind: 'unavailable' });
    }
  });

  it('checks each exact MIME and rejects binary, invalid or lossy text', async () => {
    for (const [ext, mime] of [
      ['.txt', 'text/html'], ['.txt', 'text/plain; charset=latin1'], ['.txt', 'application/octet-stream'],
      ['.json', 'application/problem+json'], ['.csv', 'application/json'], ['.pdf', 'text/html'], ['.wav', 'audio/mpeg'],
    ]) {
      await expect(preview(range('x', mime, '0-0/1'), '/qa/item' + ext)).rejects.toMatchObject({ kind: 'unavailable' });
    }
    for (const bytes of [new Uint8Array([0xff]), new Uint8Array([0]), new TextEncoder().encode('\ufffd')]) {
      await expect(preview(range(bytes, 'text/plain', '0-' + (bytes.length - 1) + '/' + bytes.length)))
        .rejects.toMatchObject({ kind: 'unavailable' });
    }
  });

  it('drops a stale route miss, a changed bridge and a late stream response', async () => {
    for (const step of ['metadata', 'bridge', 'stream']) {
      const client = new CueMeshClient(origin, origin);
      if (step === 'stream') send.mockResolvedValueOnce(missing());
      send.mockImplementationOnce(async () => {
        if (step === 'bridge') client.setEndpoint(origin, undefined, 'http://localhost:7475');
        else client.setEndpoint('http://localhost:7475');
        return step === 'stream' ? range('x', 'text/plain', '0-0/1') : missing();
      });
      await expect(client.readWorkspaceFile(path, undefined, 'document-preview')).rejects.toThrow('connection changed');
    }
    expect(send).toHaveBeenCalledTimes(4);
  });

  it('honors cancellation even when the HTTP transport ignores the signal', async () => {
    const controller = new AbortController();
    const client = new CueMeshClient(origin, origin);
    send.mockImplementationOnce(async () => {
      controller.abort();
      return missing();
    });
    await expect(client.readWorkspaceFile(path, controller.signal, 'document-preview')).rejects.toMatchObject({ name: 'AbortError' });
    await expect(client.readWorkspaceFile(path, controller.signal, 'document-preview')).rejects.toMatchObject({ name: 'AbortError' });
    expect(send).toHaveBeenCalledOnce();
  });
});
