import { invoke } from '@tauri-apps/api/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as platform from '../platform/platformAdapter';
import { MAX_LOCAL_HTML_BYTES } from '../lib/localHtmlPreview';
import { CueMeshClient } from './cuemeshClient';
import * as commands from './workbenchCommands';
import { workspaceHtmlReader } from './workspaceHtmlPreview';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

const base = 'http://127.0.0.1:7474';
const path = 'P:\\qa\\备注 #1+50%.HTM';
const host = {
  online: true, mode: 'inproc', port: 7474, loopback_url: base, bind: '127.0.0.1:7474',
  lan_enabled: false, token_required: false, home_dir: '', version: 'test', web_bundle_hosted: false,
};
const missing = { status: 404, headers: { 'Content-Length': '0' }, body: '' };
const source = '<h1>审核 #1</h1><script>untrusted()</script>';
function success(body = source) {
  return {
    status: 200, body,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': String(new TextEncoder().encode(body).length),
      'Cache-Control': 'no-store', 'Content-Disposition': 'attachment', 'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    },
  };
}

const native = vi.mocked(invoke);
const network = vi.fn(() => { throw new Error('Unexpected browser request'); });
const client = () => new CueMeshClient(base, base);
const current = () => true;
const open = (api = client(), file = path) => api.previewWorkspaceHtml(file, current);
async function prepare(api = client(), active = current) {
  native.mockResolvedValueOnce(missing);
  const file = await api.previewWorkspaceHtml(path, active);
  return workspaceHtmlReader(file, base)!;
}
const read = (reader: NonNullable<ReturnType<typeof workspaceHtmlReader>>) => reader.read(new AbortController().signal);

beforeEach(() => {
  vi.stubGlobal('fetch', network);
  vi.spyOn(platform, 'isTauriShell').mockReturnValue(true);
  vi.spyOn(platform, 'usesManagedCueMeshOrigin').mockImplementation(origin => origin === base);
  vi.spyOn(platform, 'resolveCueMeshOrigin').mockReturnValue(base);
  vi.spyOn(commands, 'getCueMeshHostStatus').mockResolvedValue(host);
});

afterEach(() => {
  expect(network).not.toHaveBeenCalled();
  expect(native.mock.calls.some(([, args]) => String((args as { url: string })?.url).includes('/files/stream'))).toBe(false);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

describe('explicit Desktop HTML preview', () => {
  it('preserves the exact input and grants an ephemeral reader only to the issued file', async () => {
    native.mockResolvedValueOnce(missing).mockResolvedValueOnce(success());
    const file = await open();
    expect(file).toMatchObject({ path, name: '备注 #1+50%.HTM', content: '', readOnly: true, mediaKind: 'html' });
    expect(file.mediaUrl).toBeUndefined();
    expect(native).toHaveBeenCalledOnce();
    expect(workspaceHtmlReader({ ...file }, base)).toBeUndefined();
    expect(workspaceHtmlReader(file, base + '/other')).toBeUndefined();
    const reader = workspaceHtmlReader(file, base)!;
    await expect(read(reader)).resolves.toBe(source);
    expect(JSON.stringify(file)).not.toContain('untrusted');
    expect(native.mock.calls).toEqual([
      [
        'cuemesh_workbench_fetch',
        { url: base + '/api/workspace/file?path=' + encodeURIComponent(path), method: 'GET', headers: { 'x-dcc-html-preview': '1' }, body: null },
      ],
      [
        'cuemesh_workbench_fetch',
        { url: base + '/api/v1/files/html-source?path=' + encodeURIComponent(path), method: 'GET', headers: {}, body: null },
      ],
    ]);
    native.mockResolvedValueOnce({ ...missing, status: 403 });
    await expect(read(reader)).rejects.toThrow('HTML preview unavailable');
    native.mockResolvedValueOnce({ status: 200, body: JSON.stringify({ path, name: 'regular.htm', mediaKind: 'html', content: source }), headers: {} });
    await expect(read(reader)).rejects.toThrow('workspace-html-changed');
    expect(native).toHaveBeenCalledTimes(4);
  });

  it('leaves ordinary file reads on the legacy route even for the same path and bare 404', async () => {
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
    native.mockResolvedValueOnce(missing);
    await expect(client().readWorkspaceFile(path)).rejects.toMatchObject({ status: 404 });
    expect(native).toHaveBeenCalledOnce();
    expect(commands.getCueMeshHostStatus).not.toHaveBeenCalled();
  });

  it('preserves normal Studio metadata when available', async () => {
    const file = { path, name: 'regular.htm', mediaKind: 'html', mediaUrl: 'https://studio.invalid/report', content: source };
    native.mockResolvedValueOnce({ status: 200, body: JSON.stringify(file), headers: {} });
    const loaded = await open();
    expect(loaded).toMatchObject(file);
    expect(workspaceHtmlReader(loaded, base)).toBeUndefined();
    expect(native).toHaveBeenCalledOnce();
  });

  it.each([
    '/report.htm', 'P:/report.html', 'file:///C:/qa/a.html', 'javascript:/a.html', 'vscode://file/C:/a.html', 'https://example.invalid/a.html',
    '//server/share/a.html', '\\\\?\\C:\\a.html', '\\\\.\\C:\\a.html', 'C:local.html', '/C:/qa/a.html',
    'C:/../a.html', 'C:/./a.html', 'C://a.html', 'C:/.git/a.html', '/qa/.a.html', '/work/dir. /a.htm',
    '/work/%2e%2e/a.html', '/work/%252f/a.html', '/work/a.html:stream.htm', '/work/CON.htm', '/work/lpt1/a.htm',
    '/work/a.htm?b.html', '/work\\outside.htm', '/work/\u0000a.html', '.../a.html', 'report.htm', '/work/a.xhtml',
    '/work/a.html.txt', '/work/a.html ', '/work/a.html\n', '/work/\ud800.html',
  ])('does not reinterpret unsupported paths (%#)', async file => {
    await expect(open(client(), file)).rejects.toThrow('HTML preview unavailable');
    expect(native).not.toHaveBeenCalled();
  });

  it.each([
    { status: 200, body: '{}' }, { status: 200, body: 'null' }, { status: 401 }, { status: 403 }, { status: 410 }, { status: 302 }, { status: 500 }, { body: ' ' },
    { headers: { 'WWW-Authenticate': '' } }, { headers: { 'Content-Range': 'bytes 0-0/1' } },
    { headers: { 'Content-Type': 'application/json' } }, { headers: { 'Content-Type': 'text/html' } },
    { headers: { 'Content-Length': '1' } }, { headers: { Location: '/other' } },
    { headers: { 'Content-Disposition': 'attachment' } }, { headers: { 'Transfer-Encoding': 'chunked' } },
    { headers: new Headers({ 'WWW-Authenticate': 'challenge' }) },
    { redirected: true }, { url: base + '/wrong' }, { body: undefined }, { headers: undefined },
  ])('does not infer route absence on a denial or ambiguous response (%#)', async patch => {
    native.mockResolvedValueOnce({ ...missing, ...patch });
    await expect(open()).rejects.toThrow('HTML preview unavailable');
    expect(native).toHaveBeenCalledOnce();
  });
});

describe('Desktop HTML source security contract', () => {
  it.each([
    { online: false }, { lan_enabled: true }, { token_required: true }, { mode: 'remote' },
    { loopback_url: base + '/relay' }, { bind: '0.0.0.0:7474' }, { port: 9999 },
  ])('requires the same active private in-process listener (%#)', async patch => {
    vi.mocked(commands.getCueMeshHostStatus).mockResolvedValue({ ...host, ...patch });
    await expect(open()).rejects.toThrow('HTML preview unavailable');
    expect(native).not.toHaveBeenCalled();
  });

  it('rejects distinct bridges, overrides, non-Desktop and authenticated connections', async () => {
    for (const api of [new CueMeshClient(base, base + '/other'), new CueMeshClient(base, base, 'fixture'),
      new CueMeshClient('https://relay.invalid', 'https://relay.invalid')]) {
      await expect(open(api)).rejects.toThrow('HTML preview unavailable');
    }
    vi.mocked(platform.isTauriShell).mockReturnValueOnce(false);
    await expect(open()).rejects.toThrow('HTML preview unavailable');
    vi.mocked(platform.usesManagedCueMeshOrigin).mockReturnValueOnce(false);
    await expect(open()).rejects.toThrow('HTML preview unavailable');
    vi.mocked(platform.resolveCueMeshOrigin).mockReturnValueOnce(base + '/mismatch');
    await expect(open()).rejects.toThrow('HTML preview unavailable');
    expect(native).not.toHaveBeenCalled();
  });

  it('requires exact headers and actual bounded UTF-8 bytes, including multibyte content', async () => {
    const valid = success();
    for (const name of Object.keys(valid.headers)) {
      const headers: Record<string, string> = { ...valid.headers };
      delete headers[name];
      const reader = await prepare();
      native.mockResolvedValueOnce({ ...valid, headers });
      await expect(read(reader)).rejects.toThrow('HTML preview unavailable');
    }
    for (const patch of [
      { 'Content-Type': 'text/html' }, { 'Content-Length': String(source.length) }, { 'Cache-Control': 'public' },
      { 'Content-Disposition': 'inline' }, { 'Content-Security-Policy': "default-src 'none'; sandbox allow-scripts" },
      { 'X-Content-Type-Options': 'off' }, { 'Content-Range': 'bytes 0-3/5' }, { 'Content-Encoding': 'gzip' },
      { Location: '/redirect' }, { 'content-type': 'text/plain; charset=utf-8' },
    ]) {
      const reader = await prepare();
      native.mockResolvedValueOnce({ ...valid, headers: { ...valid.headers, ...patch } });
      await expect(read(reader)).rejects.toThrow('HTML preview unavailable');
    }
    const full = '字'.repeat(Math.floor(MAX_LOCAL_HTML_BYTES / 3)) + 'ab';
    for (const malformed of [success(''), success('\0'), success('\ud800'), success(full + 'x'),
      { ...valid, body: full }, { ...valid, status: 403 }, { ...valid, status: 206 },
      { ...valid, redirected: true }, { ...valid, url: base + '/other' }]) {
      const reader = await prepare();
      native.mockResolvedValueOnce(malformed);
      await expect(read(reader)).rejects.toThrow('HTML preview unavailable');
    }
    const reader = await prepare();
    native.mockResolvedValueOnce(success(full));
    expect((await read(reader)).length).toBe(full.length);
  });

  it('drops stale results after metadata, after the source response and on abort', async () => {
    const api = client();
    native.mockImplementationOnce(async () => {
      api.setEndpoint(base, undefined, base + '/other');
      api.setEndpoint(base, undefined, base);
      return missing;
    });
    await expect(open(api)).rejects.toThrow('HTML preview unavailable');
    let live = true;
    const first = await prepare(client(), () => live);
    native.mockImplementationOnce(async () => { live = false; return success(); });
    await expect(read(first)).rejects.toThrow('HTML preview unavailable');
    const other = client();
    const second = await prepare(other);
    native.mockImplementationOnce(async () => {
      other.setEndpoint(base + '/other');
      other.setEndpoint(base);
      return success();
    });
    await expect(read(second)).rejects.toThrow('HTML preview unavailable');
    const last = await prepare();
    const abort = new AbortController();
    native.mockImplementationOnce(async () => { abort.abort(); return success(); });
    await expect(last.read(abort.signal)).rejects.toThrow('HTML preview unavailable');
  });

  it('rechecks the host before and after reading and scrubs native failures', async () => {
    const reader = await prepare();
    vi.mocked(commands.getCueMeshHostStatus).mockResolvedValueOnce(null);
    await expect(read(reader)).rejects.toThrow('HTML preview unavailable');
    expect(native).toHaveBeenCalledOnce();
    const next = await prepare();
    native.mockImplementationOnce(async () => {
      vi.mocked(commands.getCueMeshHostStatus).mockResolvedValueOnce(null);
      return success();
    });
    await expect(read(next)).rejects.toThrow('HTML preview unavailable');
    const last = await prepare();
    native.mockRejectedValueOnce(new Error('sensitive fixture ' + source));
    await expect(read(last)).rejects.toThrow(/^HTML preview unavailable$/);
  });
});
