import { act, createElement, StrictMode } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as tauri from '@tauri-apps/api/core';
import * as commands from '../api/workbenchCommands';
import * as platform from '../platform/platformAdapter';
import { CueMeshClient } from '../api/cuemeshClient';
import type { LoadedWorkspaceFile } from '../types/workbench';
import { UniversalAssetViewport } from './UniversalAssetViewport';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

const unsafe = 'javascript:window.untrusted()';
const page = '<h1>Lighting QA</h1><script>window.untrusted()</script>';
const original: LoadedWorkspaceFile = {
  path: 'reports/probe.html', name: 'unsafe-preview-probe.html', ext: '.html', language: 'html',
  updatedAt: 'one', mediaKind: 'html', content: '', mediaUrl: unsafe, exists: true, sizeBytes: 0,
};
const open = vi.fn();
const ask = vi.fn();
const pick = vi.fn();
const network = vi.fn(() => { throw new Error('No network in this test'); });
const pane = (file = original, isolatedHtml = false, studioOrigin = 'fixture') =>
  createElement(UniversalAssetViewport, {
    file, studioOrigin, isolatedHtml, onOpenFile: open, onAskAgentToGenerate: ask,
  });
let view: ReactTestRenderer;
const select = (id: string) => view.root.findByProps({ 'data-testid': id });
const frames = () => view.root.findAllByType('iframe');
const click = async (id: string) => act(async () => { await select(id).props.onClick(); });

function mount(file = original, isolated = false) {
  act(() => {
    view = create(pane(file, isolated), {
      createNodeMock: node => node.type === 'input' ? { click: pick } : null,
    });
  });
}

async function choose(file?: File) {
  const input = { files: file ? [file] : [], value: 'synthetic' };
  await act(async () => { await view.root.findByType('input').props.onChange({ currentTarget: input }); });
  expect(input.value).toBe('');
}

function expectInert() {
  expect(frames()).toHaveLength(1);
  const { props } = frames()[0];
  expect(props.sandbox).toBe('');
  expect(props.src).toBeUndefined();
  expect(props.referrerPolicy).toBe('no-referrer');
  expect(props.srcDoc).toContain('Lighting QA');
  expect(props.srcDoc).toContain("default-src 'none'");
  expect(props.srcDoc).not.toMatch(/untrusted|<script|javascript:/i);
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', network);
});

afterEach(() => {
  act(() => view?.unmount());
  vi.unstubAllGlobals();
  expect(open).not.toHaveBeenCalled();
  expect(ask).not.toHaveBeenCalled();
  expect(network).not.toHaveBeenCalled();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe('explicit HTML recovery in the asset pane', () => {
  it.each([unsafe, 'file:///private.html', '//untrusted.invalid/report', '/\\untrusted.invalid',
    'https://user@untrusted.invalid/report', 'data:text/plain,test', '', null, undefined])(
    'never binds an unsafe or absent link and offers a local picker (%#)', async mediaUrl => {
      mount({ ...original, mediaUrl });
      expect(select('html-preview-blocked')).toBeTruthy();
      expect(frames()).toHaveLength(0);
      expect(view.root.findByType('input').props).toMatchObject({ type: 'file', accept: '.html,.htm' });
      expect(view.root.findAllByProps({ 'data-testid': 'html-preview-inline' })).toHaveLength(0);
      expect(JSON.stringify(view.toJSON())).not.toContain('untrusted.invalid');
      await click('html-preview-choose');
      expect(pick).toHaveBeenCalledOnce();
      await choose();
      expect(frames()).toHaveLength(0);
    });

  it('preserves the planned output inspector for a document that has never been created', () => {
    mount({ ...original, exists: false, mediaUrl: null });
    expect(view.root.findAllByProps({ 'data-testid': 'html-preview-blocked' })).toHaveLength(0);
    expect(frames()).toHaveLength(0);
    expect(JSON.stringify(view.toJSON())).toContain('待导出');
  });

  it('unsafe-preview-probe.html never loads the rejected URL and safely previews only the selected local file', async () => {
    mount();
    expect(select('html-preview-blocked')).toBeTruthy();
    expect(frames()).toHaveLength(0);
    expect(JSON.stringify(view.toJSON())).not.toContain(unsafe);
    await click('html-preview-choose');
    await choose(new File([page], 'local.HTM'));
    expectInert();
    await click('html-preview-source');
    expect(frames()).toHaveLength(0);
    const pre = view.root.findByType('pre');
    expect(pre.props.children).toBe(page);
    expect(pre.props.dangerouslySetInnerHTML).toBeUndefined();
    expect(renderToStaticMarkup(createElement('pre', pre.props))).toContain('&lt;script&gt;');
    await click('html-preview-source');
    expectInert();
    await click('html-preview-close');
    expect(frames()).toHaveLength(0);
    expect(JSON.stringify(view.toJSON())).not.toContain('Lighting QA');
  });

  it.each(['data:text/html;charset=UTF-8,' + encodeURIComponent(page),
    'data:text/html;base64,' + btoa(page)])('requires consent even for embedded HTML (%#)', async mediaUrl => {
      mount({ ...original, mediaUrl }, true);
      expect(frames()).toHaveLength(0);
      expect(JSON.stringify(view.toJSON())).not.toContain(mediaUrl);
      await click('html-preview-inline');
      expectInert();
    });

  it.each(['javascript:<script>untrusted()</script>', 'file:///sample.html', 'data:text/plain,<script>bad()</script>'])(
    'never promotes an echoed rejected URL to executable markup (%#)', async mediaUrl => {
      mount({ ...original, mediaUrl, content: mediaUrl });
      expect(frames()).toHaveLength(0);
      expect(view.root.findAllByProps({ 'data-testid': 'html-preview-inline' })).toHaveLength(0);
      await choose(new File([page], 'report.html'));
      expectInert();
    });

  it('keeps the styled report in a unique sandbox and restores the exact source on demand', async () => {
    const sample = '<!doctype html><meta charset="utf-8"><style>body{font:16px system-ui;padding:32px;color:#293741}h1{font-size:28px}article{border-top:2px solid #43938c;padding:15px 0}</style><h1>DCC Buddy · 本地预览</h1><article>灯光检查 · 12 个镜头</article><article>相机轨迹 · 288 帧</article>';
    const outer = { clientWidth: 720 };
    let resized!: () => void;
    const disconnect = vi.fn();
    vi.stubGlobal('ResizeObserver', class {
      constructor(update: () => void) { resized = update; }
      observe = vi.fn();
      disconnect = disconnect;
    });
    act(() => {
      view = create(pane(), { createNodeMock: node => node.type === 'iframe' ? outer : null });
    });
    const file = new File([sample], 'unsafe-preview-probe.html');
    const slice = vi.spyOn(file, 'slice');
    await choose(file);
    const frame = () => frames()[0].props;
    expect(frame()).toMatchObject({ sandbox: '', referrerPolicy: 'no-referrer' });
    expect(frame().src).toBeUndefined();
    expect(frame().allow).toBeUndefined();
    expect(frame().srcDoc).toContain("style-src 'none'");
    expect(frame().srcDoc).toContain('width="640" height="2" fill="#43938c"');
    expect(frame().srcDoc).toContain('font-size="28"');
    expect(frame().srcDoc).not.toMatch(/<style|<script|<img|<iframe|<form|<foreignObject| style=| nonce=/i);
    expect(view.root.findAllByType('style')).toHaveLength(0);
    expect(view.root.findAllByType('article')).toHaveLength(0);
    expect(view.root.findAllByType('text')).toHaveLength(0);
    act(() => { outer.clientWidth = 300; resized(); });
    expect(frame().srcDoc).toContain('width="220" height="2" fill="#43938c"');
    expect(slice).toHaveBeenCalledOnce();
    await click('html-preview-source');
    expect(disconnect).toHaveBeenCalled();
    expect(frames()).toHaveLength(0);
    expect(view.root.findByType('pre').props.children).toBe(sample);
    await click('html-preview-source');
    expect(frame().sandbox).toBe('');
    expect(frame().srcDoc).toContain('font-size="28"');
    expect(slice).toHaveBeenCalledOnce();
  });

  it('resets a recovered file when the original report becomes available', async () => {
    mount();
    await choose(new File([page], 'report.html'));
    expectInert();
    const fresh = { ...original, updatedAt: 'two', mediaUrl: '/verified/report.html', content: '<h1>New</h1>' };
    act(() => view.update(pane(fresh)));
    expect(frames()[0].props).toMatchObject({ sandbox: 'allow-scripts', src: fresh.mediaUrl });
    expect(frames()[0].props.srcDoc).toBeUndefined();
    act(() => view.update(pane()));
    expect(frames()).toHaveLength(0);
    expect(JSON.stringify(view.toJSON())).not.toContain('Lighting QA');
  });

  it('explains invalid files and failed reads, then retries the same selection', async () => {
    mount();
    await choose(new File(['bad'], 'unrelated.txt'));
    expect(view.root.findByProps({ role: 'alert' }).children.join('')).toContain('.html');
    expect(frames()).toHaveLength(0);
    const file = new File([page], 'local.html');
    const slice = vi.spyOn(file, 'slice').mockImplementationOnce(() => { throw new Error('private IO detail'); });
    await choose(file);
    expect(view.root.findByProps({ role: 'alert' })).toBeTruthy();
    expect(JSON.stringify(view.toJSON())).not.toContain('private IO detail');
    await click('html-preview-retry');
    expect(slice).toHaveBeenCalledTimes(2);
    expectInert();
  });

  it('re-reads the selected File after a source switch and does not retain it after cancellation', async () => {
    mount();
    const local = new File([page], 'report.html');
    const slices = vi.spyOn(local, 'slice');
    await choose(local);
    await click('html-preview-source');
    await click('html-preview-refresh');
    expect(slices).toHaveBeenCalledTimes(2);
    expectInert();
    const slow = deferredFile();
    await startRead(slow.file);
    await click('html-preview-close');
    await act(async () => { slow.finish(); });
    expect(frames()).toHaveLength(0);
    expect(view.root.findAllByType('pre')).toHaveLength(0);
    expect(JSON.stringify(view.toJSON())).not.toContain('obsolete');
  });

  it('does not let embedded content supplied as the source text bypass consent', async () => {
    const data = 'data:text/html,' + page;
    mount({ ...original, mediaUrl: data, content: data });
    expect(frames()).toHaveLength(0);
    await click('html-preview-inline');
    expectInert();
    act(() => view.update(pane({ ...original, mediaUrl: null, content: data })));
    expect(frames()).toHaveLength(0);
    await click('html-preview-inline');
    expectInert();
    act(() => view.update(pane({ ...original, mediaUrl: '/report.html', content: data })));
    expect(frames()[0].props.src).toBe('/report.html');
    expect(frames()[0].props.srcDoc).toBeUndefined();
  });

  it('handles missing files, invalid data and unmount during a pending read', async () => {
    mount({ ...original, exists: false, mediaUrl: 'data:text/html;base64,!!' });
    await click('html-preview-inline');
    expect(view.root.findByProps({ role: 'alert' })).toBeTruthy();
    expect(frames()).toHaveLength(0);
    const slow = deferredFile();
    await startRead(slow.file);
    act(() => view.unmount());
    await act(async () => { slow.finish(); });
    expect(view.toJSON()).toBeNull();
  });

  it('does not render active-only input as a mysteriously blank frame', async () => {
    mount();
    await choose(new File(['<script>window.untrusted()</script>'], 'script-only.html'));
    expect(frames()).toHaveLength(0);
    expect(view.root.findByType('pre').props.children).toContain('window.untrusted');
    expect(select('html-sandbox-badge').children.join('')).toContain('没有可显示的静态内容');
  });

  it.each([false, true])('ignores a superseded file read, including rejection (%s)', async failed => {
    mount();
    const slow = deferredFile();
    await startRead(slow.file);
    await choose(new File([page], 'second.html'));
    await act(async () => { slow.finish(failed); });
    expectInert();
    expect(JSON.stringify(view.toJSON())).not.toContain('obsolete');
  });

  it.each([
    ['other tab', { path: 'other.html' }], ['refresh', { updatedAt: 'two' }],
    ['replaced link', { mediaUrl: 'file:///changed.html' }], ['new origin', {}], ['protected context', {}],
  ] as const)('discards a late file after %s', async (event, changes) => {
    mount();
    const slow = deferredFile();
    await startRead(slow.file);
    act(() => view.update(pane({ ...original, ...changes }, event === 'protected context',
      event === 'new origin' ? 'different' : 'fixture')));
    await act(async () => { slow.finish(); });
    expect(frames()).toHaveLength(0);
    expect(select('html-preview-blocked')).toBeTruthy();
    expect(JSON.stringify(view.toJSON())).not.toContain('obsolete');
  });

  it('replaces the existing frame when changing isolation in either direction', () => {
    const report = { ...original, mediaUrl: '/reports/same.html', content: page };
    mount(report);
    const interactive = frames()[0];
    expect(interactive.props.sandbox).toBe('allow-scripts');
    act(() => view.update(pane(report, true)));
    const isolated = frames()[0];
    expect(isolated === interactive).toBe(false);
    expect(isolated.props.sandbox).toBe('');
    expect(isolated.props.src).toBe(report.mediaUrl);
    expect(isolated.props.srcDoc).toBeUndefined();
    act(() => view.update(pane(report)));
    expect(frames()[0] === isolated).toBe(false);
    expect(frames()[0].props.sandbox).toBe('allow-scripts');
  });

  it('does not carry source mode or local content across tab switches and validated refreshes', async () => {
    mount();
    await choose(new File([page], 'local.html'));
    await click('html-preview-source');
    act(() => view.update(pane({ ...original, path: 'other.html' })));
    expect(view.root.findAllByType('pre')).toHaveLength(0);
    expect(frames()).toHaveLength(0);
    act(() => view.update(pane({ ...original, content: '<p>fallback</p>', mediaUrl: '/report.html' }, true)));
    expect(frames()[0].props).toMatchObject({ sandbox: '', src: '/report.html', referrerPolicy: 'no-referrer' });
    expect(frames()[0].props.srcDoc).toBeUndefined();
    act(() => view.update(pane({ ...original, content: page, mediaUrl: null }, true)));
    expect(frames()[0].props).toMatchObject({ sandbox: '', srcDoc: page });
    act(() => view.update(pane()));
    expect(frames()).toHaveLength(0);
    expect(JSON.stringify(view.toJSON())).not.toContain('Lighting QA');
  });
});

function deferredFile() {
  let finish!: (failed?: boolean) => void;
  const file = new File(['obsolete'], 'old.html');
  const pending = new Promise<ArrayBuffer>((resolve, reject) => {
    finish = failed => failed ? reject(new Error('obsolete')) : resolve(new TextEncoder().encode('obsolete').buffer);
  });
  vi.spyOn(file, 'slice').mockReturnValue({ arrayBuffer: () => pending } as Blob);
  return { file, finish };
}

async function startRead(file: File) {
  await act(async () => { void view.root.findByType('input').props.onChange({ currentTarget: { files: [file], value: '' } }); });
  expect(view.root.findByProps({ role: 'status' })).toBeTruthy();
}

describe('private workspace HTML in the right pane', () => {
  const base = 'http://127.0.0.1:7474';
  const path = '/qa/unsafe-preview-probe.html';
  const missing = { status: 404, headers: {}, body: '' };
  const reply = (body: string) => ({
    status: 200, body, headers: {
      'content-type': 'text/plain; charset=utf-8', 'content-length': String(new TextEncoder().encode(body).length),
      'cache-control': 'no-store', 'content-disposition': 'attachment', 'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; sandbox",
    },
  });

  async function request() {
    vi.spyOn(platform, 'isTauriShell').mockReturnValue(true);
    vi.spyOn(platform, 'usesManagedCueMeshOrigin').mockReturnValue(true);
    vi.spyOn(platform, 'resolveCueMeshOrigin').mockReturnValue(base);
    vi.spyOn(commands, 'getCueMeshHostStatus').mockResolvedValue({
      online: true, mode: 'inproc', port: 7474, loopback_url: base, bind: '127.0.0.1:7474',
      lan_enabled: false, token_required: false, home_dir: '', version: 'test', web_bundle_hosted: false,
    });
    const send = vi.mocked(tauri.invoke).mockReset().mockResolvedValueOnce(missing)
      .mockImplementation(async () => { throw new Error('Unexpected native request'); });
    const file = await new CueMeshClient(base, base).previewWorkspaceHtml(path, () => true);
    return { file, send };
  }

  it.each([false, true])('renders only inert HTML and refreshes through new authorization (isolated=%s)', async isolated => {
    const { file, send } = await request();
    send.mockResolvedValueOnce(reply(page));
    await act(async () => { view = create(createElement(StrictMode, null, pane(file, isolated, base))); });
    await vi.waitFor(() => expect(frames().length).toBe(1));
    expectInert();
    expect(send).toHaveBeenCalledTimes(2);
    expect(file.content).toBe('');
    await click('html-preview-source');
    expect(view.root.findByType('pre').children).toEqual([page]);
    expect(frames()).toHaveLength(0);
    send.mockResolvedValueOnce(missing).mockResolvedValueOnce(reply('<h1>Updated</h1>'));
    await click('html-preview-refresh');
    expect(frames()[0].props.srcDoc).toContain('Updated');
    expect(frames()[0].props.sandbox).toBe('');
    expect(JSON.stringify(file)).not.toMatch(/Updated|untrusted|Lighting QA/);
    send.mockResolvedValueOnce({ status: 403, headers: {}, body: 'private reason' });
    await click('html-preview-refresh');
    expect(send).toHaveBeenCalledTimes(5);
    expect(frames()).toHaveLength(0);
    expect(JSON.stringify(view.toJSON())).not.toMatch(/private reason|Updated|untrusted|Lighting QA/);
    expect(select('html-preview-choose')).toBeTruthy();
    send.mockResolvedValueOnce(missing).mockResolvedValueOnce(reply(page));
    await click('html-preview-retry');
    expectInert();
  });

  it('does not render or expose a source denial, and preserves the explicit local picker', async () => {
    const { file, send } = await request();
    send.mockResolvedValueOnce({ status: 403, headers: {}, body: page });
    await act(async () => { view = create(pane(file, false, base)); });
    expect(send).toHaveBeenCalledTimes(2);
    expect(frames()).toHaveLength(0);
    expect(view.root.findAllByType('pre')).toHaveLength(0);
    expect(view.root.findByProps({ role: 'alert' })).toBeTruthy();
    expect(JSON.stringify(view.toJSON())).not.toMatch(/Lighting QA|untrusted|html-source/);
    await choose(new File([page], 'local.html'));
    expectInert();
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('does not read for copied metadata or a different origin, and drops late replies on tab change', async () => {
    const { file, send } = await request();
    await act(async () => { view = create(pane({ ...file }, false, base)); });
    await act(async () => { view.update(pane(file, false, 'different')); });
    expect(send).toHaveBeenCalledOnce();
    let finish!: () => void;
    send.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve(reply(page)); }));
    await act(async () => { view.update(pane(file, false, base)); });
    expect(send).toHaveBeenCalledTimes(2);
    await act(async () => { view.update(pane(original)); finish(); });
    expect(frames()).toHaveLength(0);
    expect(JSON.stringify(view.toJSON())).not.toContain('Lighting QA');
    await act(async () => { view.update(pane(file, false, base)); });
    expect(send).toHaveBeenCalledTimes(2);
    send.mockResolvedValueOnce(missing).mockResolvedValueOnce(reply(page));
    await click('html-preview-retry');
    expectInert();
  });

  it('keeps source-only inspection available when a blocked URL still has content', async () => {
    const blocked: LoadedWorkspaceFile = {
      ...original,
      mediaUrl: undefined,
      content: 'file:///report.html',
    };
    await act(async () => { view = create(pane(blocked)); });
    expect(frames()).toHaveLength(0);
    await click('html-preview-raw-source');
    expect(frames()).toHaveLength(0);
    expect(view.root.findByType('pre').children).toEqual(['file:///report.html']);
  });
});
