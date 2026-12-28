import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cuemeshClient as client } from '../api/cuemeshClient';
import type { LoadedWorkspaceFile } from '../types/workbench';
import { useWorkbenchStore as store } from './useWorkbenchStore';

const get = store.getState;
const initial = get();
const activeTab = () => get().rightTabs.find(tab => tab.id === get().activeRightTabId);
function resource(path: string, mediaKind: LoadedWorkspaceFile['mediaKind'], mediaUrl?: string): LoadedWorkspaceFile {
  const name = path.split('/').at(-1)!;
  return {
    path, name, ext: name.match(/\.\w+$/)?.[0] ?? '', mediaKind, mediaUrl,
    language: 'binary', sizeBytes: 256, updatedAt: '', content: '', exists: true,
  };
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Offline fixture')));
  vi.spyOn(client, 'postTraceLog').mockResolvedValue(undefined);
  store.setState({
    rightTabs: [], activeRightTabId: '', rightPaneCollapsed: true, railView: 'files',
    loadedFiles: {}, workspaceFiles: [], activeThreadId: null, threads: [], showToast: vi.fn(),
  });
});

afterEach(() => {
  store.setState(initial, true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('workspace resource routing', () => {
  it('recovers an image in its original tab without replacing the open video or the chat draft', async () => {
    store.setState({ draftProjectDir: 'P:\\Review Space\\', composerText: 'Check the lighting', railView: 'feed' });
    const shot = 'P:/Review Space/renders/shot #2.png';
    const clip = 'P:/Review Space/renders/review.mp4';
    const read = vi.spyOn(client, 'readWorkspaceFile')
      .mockResolvedValueOnce(resource(clip, 'video', '/api/media?path=' + encodeURIComponent(clip)))
      .mockRejectedValueOnce(Object.assign(new Error('Access denied'), { status: 403 }))
      .mockResolvedValueOnce(resource(shot, 'image', '/api/image-preview?path=' + encodeURIComponent(shot)));

    await get().openFileInRightPane('renders/review.mp4#t=3');
    const video = activeTab();
    expect(video).toMatchObject({ kind: 'media', mediaKind: 'video', filePath: clip });
    await get().openFileInRightPane('./renders/shot%20%232.png', 'Lighting reference');
    const denied = activeTab();
    expect(denied).toMatchObject({
      title: 'Lighting reference', mediaKind: 'image', filePath: shot, mediaError: true, mediaErrorStatus: 403,
    });
    expect(denied.url).toBeUndefined();
    await get().openFileInRightPane(shot);
    expect(read.mock.calls.map(([path]) => path)).toEqual([clip, shot, shot]);
    expect(activeTab()).toMatchObject({ id: denied.id, filePath: shot, mediaKind: 'image' });
    expect(activeTab().mediaError).toBeUndefined();
    expect(new URL(activeTab().url).searchParams.get('path')).toBe(shot);
    expect(get().rightTabs).toEqual([video, activeTab()]);
    expect(get()).toMatchObject({ railView: 'feed', composerText: 'Check the lighting', rightPaneCollapsed: false });
  });

  it('resolves a truncated deck link via the file index and reuses the presentation on reopen', async () => {
    const path = 'P:/studio/shots/exports/Review Deck.pptx';
    const url = 'https://example.test/review.pptx?version=2';
    const deck = resource(path, 'presentation', url);
    store.setState({ workspaceFiles: [{ ...deck, source: 'workspace', relativePath: 'shots\\exports\\Review Deck.pptx' }] });
    const read = vi.spyOn(client, 'readWorkspaceFile').mockResolvedValue(deck);
    await get().openFileInRightPane('.../exports/Review%20Deck.pptx');
    expect(read).toHaveBeenCalledWith(path);
    const tab = activeTab();
    expect(tab).toMatchObject({ kind: 'presentation', presentationUrl: url, title: 'Review Deck.pptx' });
    get().toggleRightPane();
    await get().openFileInRightPane(url);
    expect(read).toHaveBeenCalledOnce();
    expect(get().rightTabs).toEqual([tab]);
    expect(get()).toMatchObject({ activeRightTabId: tab.id, rightPaneCollapsed: false, railView: 'files' });
  });

  it.each([
    ['studio.exr', 'hdr_image'], ['archive', 'directory'], ['mix.wav', 'audio'], ['report.pdf', 'pdf'],
    ['scene.blend', 'dcc_scene'], ['report.html', 'html'], ['slides.pptx', 'presentation'],
  ] as const)('keeps %s available to the asset viewer without a direct preview URL', async (name, kind) => {
    const path = 'P:/studio/' + name;
    const loaded = resource(path, kind);
    vi.spyOn(client, 'readWorkspaceFile').mockResolvedValue(loaded);
    await get().openFileInRightPane(path);
    expect(activeTab()).toMatchObject({ title: name, filePath: path, kind: 'asset', mediaKind: kind });
    expect(activeTab().url).toBeUndefined();
    expect(get().loadedFiles[path]).toEqual(loaded);
  });

  it('keeps workspace and personal Markdown separate and preserves the last confirmed hash on refusal', async () => {
    const path = 'memory/review.md';
    const workspace = { ...resource('P:/studio/' + path, null), content: 'Project notes' };
    const read = vi.spyOn(client, 'readWorkspaceFile').mockResolvedValue(workspace);
    const personal = vi.spyOn(client, 'readPersonalMemoryFile')
      .mockResolvedValueOnce({ path, content: 'My notes', hash: 'revision-1', bytes: 8 })
      .mockRejectedValueOnce(new Error('Read denied'));
    await get().openFileInRightPane(workspace.path);
    await get().openFileInRightPane(path);
    await get().openFileInRightPane(path);
    expect(read).toHaveBeenCalledOnce();
    expect(personal).toHaveBeenCalledWith(path, 'voxy-lead');
    expect(get().showToast).toHaveBeenCalledWith('Read denied');
    expect(get().rightTabs).toMatchObject([
      { editorScope: 'workspace', editorPath: workspace.path, markdown: 'Project notes' },
      { editorScope: 'personal-memory', editorPath: path, markdown: 'My notes', editorHash: 'revision-1' },
    ]);
  });
});
