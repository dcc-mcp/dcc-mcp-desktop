import { invoke } from '@tauri-apps/api/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as commands from '../api/workbenchCommands';
import { workspaceHtmlReader } from '../api/workspaceHtmlPreview';
import * as platform from '../platform/platformAdapter';
import { cuemeshClient } from '../api/cuemeshClient';
import { useWorkbenchStore } from './useWorkbenchStore';

vi.mock('@tauri-apps/api/core', async importOriginal => ({
  ...await importOriginal<typeof import('@tauri-apps/api/core')>(), invoke: vi.fn(),
}));

const initial = useWorkbenchStore.getState();

beforeEach(() => {
  useWorkbenchStore.setState({ rightTabs: [], activeRightTabId: '', loadedFiles: {} });
  vi.spyOn(cuemeshClient, 'postTraceLog').mockResolvedValue(undefined);
  vi.spyOn(cuemeshClient, 'readWorkspaceFile').mockImplementation(async path => ({
    path,
    name: path.split('/').pop()!,
    ext: path.slice(path.lastIndexOf('.')),
    language: 'text',
    sizeBytes: 32,
    updatedAt: '',
    content: path,
    mediaKind: path.endsWith('.glb') ? 'model3d' : null,
  }));
});

afterEach(() => {
  useWorkbenchStore.setState(initial, true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.mocked(invoke).mockReset();
});

describe('workspace preview tab identity', () => {
  it('opens only the exact path through the private client and never stores or traces the source', async ({ onTestFinished }) => {
    const base = 'http://127.0.0.1:7474';
    const originalBridge = cuemeshClient.getStudioBridgeUrl();
    cuemeshClient.setEndpoint(base, undefined, base);
    onTestFinished(() => cuemeshClient.setEndpoint(base, undefined, originalBridge));
    const path = 'P:\\qa\\unsafe-preview-probe.html';
    const source = '<p>private test marker</p><script>window.untrusted()</script>';
    const network = vi.fn(() => { throw new Error('Unexpected browser request'); });
    vi.stubGlobal('fetch', network);
    vi.spyOn(platform, 'isTauriShell').mockReturnValue(true);
    vi.spyOn(platform, 'resolveCueMeshOrigin').mockReturnValue(base);
    vi.spyOn(platform, 'usesManagedCueMeshOrigin').mockImplementation(origin => origin === base);
    vi.spyOn(commands, 'getCueMeshHostStatus').mockResolvedValue({
      online: true, mode: 'inproc', port: 7474, loopback_url: base, bind: '127.0.0.1:7474',
      lan_enabled: false, token_required: false, home_dir: '', version: 'test', web_bundle_hosted: false,
    });
    const showToast = vi.fn();
    expect(cuemeshClient.canPreviewWorkspaceHtml()).toBe(true);
    const name = 'unsafe-preview-probe.html';
    useWorkbenchStore.setState({ showToast, draftProjectDir: 'P:/qa', workspaceFiles: [
      { path, relativePath: name, name, ext: '.html', language: 'html', sizeBytes: 128, updatedAt: '', source: 'workspace' },
    ] });
    for (const denied of [name, '.../' + name, 'file:///P:/qa/' + name, 'vscode://file/P:/qa/' + name,
      'javascript:/qa/' + name, 'P:/qa/%2e%2e/' + name, path + '#L1', 'P:/qa/report.htm?view=raw']) {
      await initial.openFileInRightPane(denied);
      expect(useWorkbenchStore.getState().rightTabs.length, denied).toBe(0);
    }
    expect(invoke).not.toHaveBeenCalled();
    expect(useWorkbenchStore.getState().rightTabs).toHaveLength(0);
    expect(JSON.stringify(showToast.mock.calls)).not.toContain(name);
    vi.mocked(invoke).mockResolvedValueOnce({ status: 404, headers: {}, body: '' })
      .mockResolvedValueOnce({ status: 200, body: source, headers: {
        'content-type': 'text/plain; charset=utf-8', 'content-length': String(source.length),
        'cache-control': 'no-store', 'content-disposition': 'attachment', 'x-content-type-options': 'nosniff',
        'content-security-policy': "default-src 'none'; sandbox",
      } });
    await initial.openFileInRightPane(path, 'QA');
    const file = useWorkbenchStore.getState().loadedFiles[path];
    const reader = workspaceHtmlReader(file, base)!;
    expect(await reader.read(new AbortController().signal)).toBe(source);
    const { loadedFiles, rightTabs } = useWorkbenchStore.getState();
    expect(loadedFiles[path].content).toBe('');
    expect(JSON.stringify({ loadedFiles, rightTabs })).not.toMatch(/private test marker|untrusted|html-source/);
    expect(vi.mocked(invoke).mock.calls.map(([, args]) => (args as { url: string }).url)).toEqual([
      base + '/api/workspace/file?path=' + encodeURIComponent(path),
      base + '/api/v1/files/html-source?path=' + encodeURIComponent(path),
    ]);
    useWorkbenchStore.setState({ activeAgentId: 'different' });
    await expect(reader.read(new AbortController().signal)).rejects.toThrow('HTML preview unavailable');
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(cuemeshClient.readWorkspaceFile).not.toHaveBeenCalled();
    expect(cuemeshClient.postTraceLog).not.toHaveBeenCalled();
    expect(network).not.toHaveBeenCalled();
  });

  it('opts in only for the original HTML request without guessing from the workspace', async () => {
    const path = 'P:\\qa\\report#1.htm';
    const file = { path, name: 'report#1.htm', ext: '.htm', mediaKind: 'html' as const,
      content: '', readOnly: true, language: 'html', sizeBytes: 0, updatedAt: '' };
    vi.spyOn(cuemeshClient, 'canPreviewWorkspaceHtml').mockReturnValue(true);
    const html = vi.spyOn(cuemeshClient, 'previewWorkspaceHtml').mockResolvedValue(file);
    await initial.openFileInRightPane(path, 'QA');
    const { activeRightTabId, rightTabs, loadedFiles } = useWorkbenchStore.getState();
    expect(html).toHaveBeenCalledWith(path, expect.any(Function));
    expect(cuemeshClient.readWorkspaceFile).not.toHaveBeenCalled();
    expect(loadedFiles[path] === file).toBe(true);
    expect(rightTabs).toMatchObject([{ id: activeRightTabId, kind: 'asset', filePath: path, mediaKind: 'html' }]);
    const isCurrent = html.mock.calls[0][1];
    expect(isCurrent()).toBe(true);
    useWorkbenchStore.setState({ activeRightTabId: 'different' });
    expect(isCurrent()).toBe(false);
    expect(cuemeshClient.postTraceLog).not.toHaveBeenCalled();
  });

  it('does not publish metadata after a newer open, owner change or failed request', async () => {
    const showToast = vi.fn();
    useWorkbenchStore.setState({ showToast, activeThreadId: null, draftProjectDir: 'P:/qa' });
    vi.spyOn(cuemeshClient, 'canPreviewWorkspaceHtml').mockReturnValue(true);
    const html = vi.spyOn(cuemeshClient, 'previewWorkspaceHtml');
    const file = { name: 'report.html', ext: '.html', mediaKind: 'html' as const,
      content: '', readOnly: true, language: 'html', sizeBytes: 0, updatedAt: '' };
    html.mockImplementationOnce(async path => {
      useWorkbenchStore.setState({ draftProjectDir: 'P:/different' });
      return { ...file, path };
    });
    await initial.openFileInRightPane('P:/qa/late.html');
    expect(useWorkbenchStore.getState().rightTabs).toHaveLength(0);
    html.mockRejectedValueOnce(new Error('private path + source'));
    await initial.openFileInRightPane('P:/qa/denied.html');
    expect(showToast).toHaveBeenCalledOnce();
    expect(JSON.stringify(showToast.mock.calls)).not.toMatch(/private|source|denied|\.html/);
    expect(useWorkbenchStore.getState().rightTabs).toHaveLength(0);
    html.mockImplementationOnce(async path => {
      await initial.openFileInRightPane('P:/qa/second.html');
      return { ...file, path };
    }).mockImplementationOnce(async path => ({ ...file, path }));
    await initial.openFileInRightPane('P:/qa/first.html');
    expect(Object.keys(useWorkbenchStore.getState().loadedFiles)).toEqual(['P:/qa/second.html']);
  });

  it('keeps the regular Studio path when the private listener is not in use', async () => {
    vi.spyOn(cuemeshClient, 'canPreviewWorkspaceHtml').mockReturnValue(false);
    const html = vi.spyOn(cuemeshClient, 'previewWorkspaceHtml');
    const path = 'P:/qa/report.html';
    await initial.openFileInRightPane(path);
    expect(cuemeshClient.readWorkspaceFile).toHaveBeenCalledWith(path);
    expect(html).not.toHaveBeenCalled();
  });

  it('keeps an authorized Markdown stream read-only and uses the conversation worktree', async () => {
    const path = 'P:/current/reports/review#2.md';
    const scope = { id: 'thread', agentId: 'lead', cuemeshSessionId: 'session',
      projectDir: 'P:/project', worktreePath: 'P:/current' };
    useWorkbenchStore.setState({ activeThreadId: scope.id,
      threads: [{ ...initial.threads[0], ...scope }] });
    const receipt = { ...await cuemeshClient.readWorkspaceFile(path), readOnly: true, content: 'Verified' };
    vi.mocked(cuemeshClient.readWorkspaceFile).mockResolvedValueOnce(receipt);
    await initial.openFileInRightPane('reports/review#2.md');
    const state = useWorkbenchStore.getState();
    expect(cuemeshClient.readWorkspaceFile).toHaveBeenCalledWith(path, undefined, 'document-preview');
    expect(state.rightTabs).toMatchObject([{ kind: 'code', filePath: path }]);
    expect(state.loadedFiles[path]).toMatchObject({ readOnly: true, content: 'Verified' });
    expect(JSON.stringify(vi.mocked(cuemeshClient.postTraceLog).mock.calls)).not.toContain('review#2');
  });

  it('does not choose a same-name document from a different workspace', async () => {
    const file = { relativePath: 'render.txt', name: 'render.txt', ext: '.txt', language: 'text',
      updatedAt: '', sizeBytes: 20, source: 'workspace' as const };
    const files = ['P:/one/render.txt', 'P:/two/render.txt'].map(path => ({ ...file, path }));
    const showToast = vi.fn();
    useWorkbenchStore.setState({ threads: [], draftProjectDir: '', draftWorktreePath: '', workspaceFiles: files, showToast });
    await initial.openFileInRightPane('render.txt');
    expect(cuemeshClient.readWorkspaceFile).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledOnce();
    useWorkbenchStore.setState({ workspaceFiles: files.slice(1) });
    await initial.openFileInRightPane('render.txt');
    expect(cuemeshClient.readWorkspaceFile).toHaveBeenCalledWith(files[1].path, undefined, 'document-preview');
    expect(useWorkbenchStore.getState().rightTabs[0].filePath).toBe(files[1].path);
  });

  it('does not show stale documents or errors after a scope change', async () => {
    const showToast = vi.fn();
    useWorkbenchStore.setState({ threads: [], draftProjectDir: 'P:/first', draftWorktreePath: '', showToast });
    const late = await cuemeshClient.readWorkspaceFile('P:/first/file.txt');
    vi.mocked(cuemeshClient.readWorkspaceFile).mockImplementationOnce(async () => {
      useWorkbenchStore.setState({ draftProjectDir: 'P:/second' });
      return late;
    }).mockImplementationOnce(async () => {
      useWorkbenchStore.setState({ activeThreadId: 'next' });
      throw new Error('P:/private/file.txt');
    });
    await initial.openFileInRightPane('file.txt');
    await initial.openFileInRightPane('file.txt');
    expect(useWorkbenchStore.getState().rightTabs).toHaveLength(0);
    expect(showToast).not.toHaveBeenCalled();
  });

  it('offers local selection for unsupported documents and does not leak raw file errors', async () => {
    const showToast = vi.fn();
    useWorkbenchStore.setState({ showToast });
    const preview = vi.mocked(cuemeshClient.readWorkspaceFile);
    preview.mockResolvedValueOnce({ ...await cuemeshClient.readWorkspaceFile('/private/scene.py'), exists: false });
    await initial.openFileInRightPane('/private/scene.py');
    expect(useWorkbenchStore.getState().loadedFiles['/private/scene.py']).toMatchObject({ exists: false });
    const before = useWorkbenchStore.getState().rightTabs;
    for (const reason of [{ kind: 'unavailable' }, { status: 403 }, { status: 404 }, { status: 503 }]) {
      preview.mockRejectedValueOnce(Object.assign(new Error('/private/scene.py'), reason));
      await initial.openFileInRightPane('/private/scene.py');
    }
    expect(showToast).toHaveBeenCalledTimes(5);
    expect(new Set(showToast.mock.calls.map(([message]) => message)).size).toBe(4);
    expect(JSON.stringify(showToast.mock.calls)).not.toMatch(/private|scene\.py|HTTP/);
    expect(useWorkbenchStore.getState().rightTabs).toBe(before);
  });

  it('keeps private resource details in the view and out of preview traces', async () => {
    initial.openMediaInRightPane('/artifacts/private-render.png', 'private-image', 'image');
    initial.openPresentationInRightPane('/artifacts/private-deck.pptx', 'private-deck');
    await initial.openFileInRightPane('/workspace/private-scene.py');
    await initial.openMarkdownEditorTab({ path: '/workspace/private-note.md', scope: 'workspace' });
    const tabs = useWorkbenchStore.getState().rightTabs;
    expect(tabs).toHaveLength(4);
    expect(tabs[0]).toMatchObject({ title: 'private-image', kind: 'media' });
    expect(tabs[1]).toMatchObject({ title: 'private-deck', kind: 'presentation' });
    const traces = vi.mocked(cuemeshClient.postTraceLog).mock.calls.map(([event]) => event);
    expect(traces.map(event => event.action)).toEqual(expect.arrayContaining([
      'media.preview_opened', 'presentation.preview_opened', 'file.opened_in_container', 'memory.editor_opened',
    ]));
    expect(JSON.stringify(traces)).not.toContain('private');
  });

  it.each(['.py', '.md', '.glb'])('reopens a %s file without replacing its namesake', async ext => {
    const name = 'asset' + ext;
    const paths = ['甲', '乙'].map(dir => '/workspace/' + dir + '/' + 'folder/'.repeat(8) + name);
    for (const path of [...paths, paths[0]]) await initial.openFileInRightPane(path, name);

    const { rightTabs, activeRightTabId } = useWorkbenchStore.getState();
    expect(rightTabs.map(tab => tab.filePath)).toEqual(paths);
    expect(activeRightTabId).toBe(rightTabs[0].id);
    expect(rightTabs[0].id).not.toBe(rightTabs[1].id);
  });

  it('keeps literal underscores and separators distinct in the Markdown editor', async () => {
    const paths = ['/workspace/a_b/notes.md', '/workspace/a/b/notes.md'];
    for (const path of paths) await initial.openMarkdownEditorTab({ path, scope: 'workspace' });
    await initial.openFileInRightPane(paths[0]);
    const { rightTabs, activeRightTabId } = useWorkbenchStore.getState();
    expect(rightTabs.map(tab => tab.editorPath)).toEqual(paths);
    expect(activeRightTabId).toBe(rightTabs[0].id);
  });
});
