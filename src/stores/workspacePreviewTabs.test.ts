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
