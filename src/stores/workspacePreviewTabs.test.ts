import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cuemeshClient } from '../api/cuemeshClient';
import { useWorkbenchStore } from './useWorkbenchStore';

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
});

describe('workspace preview tab identity', () => {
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
