import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cuemeshClient } from '../api/cuemeshClient';
import { parseFileReference } from '../lib/fileUri';
import type { LoadedWorkspaceFile, WorkbenchThread, WorkspaceFileItem } from '../types/workbench';
import { useWorkbenchStore } from './useWorkbenchStore';

const initial = useWorkbenchStore.getState();

function makeFile(path: string, relativePath: string): WorkspaceFileItem {
  return {
    path,
    relativePath,
    name: relativePath.split('/').pop() || relativePath,
    ext: '.mp4',
    language: 'binary',
    sizeBytes: 1024,
    updatedAt: '',
    source: 'workspace',
  };
}

function makeLoaded(path: string): LoadedWorkspaceFile {
  return {
    path,
    name: path.split('/').pop()!,
    ext: '.mp4',
    language: 'binary',
    sizeBytes: 1024,
    updatedAt: '',
    content: '',
    mediaKind: 'video',
    mediaUrl: `http://127.0.0.1:7474/api/media?path=${encodeURIComponent(path)}`,
    exists: true,
  };
}

function makeThread(id: string, projectDir: string): WorkbenchThread {
  return {
    id,
    title: 'Media Thread',
    agentId: 'voxy-lead',
    projectDir,
    turns: [],
    createdAt: '',
    updatedAt: '',
  } as unknown as WorkbenchThread;
}

beforeEach(() => {
  useWorkbenchStore.setState({
    rightTabs: [],
    activeRightTabId: '',
    loadedFiles: {},
    threads: [makeThread('thread-ws', 'P:/ws')],
    activeThreadId: 'thread-ws',
    draftProjectDir: '',
    toastMessage: null,
    workspaceFiles: [
      makeFile('P:/ws/another/renders/demo.mp4', 'another/renders/demo.mp4'),
      makeFile('P:/ws/renders/demo.mp4', 'renders/demo.mp4'),
    ],
  });
  vi.spyOn(cuemeshClient, 'postTraceLog').mockResolvedValue(undefined);
});

afterEach(() => {
  useWorkbenchStore.setState(initial, true);
  vi.restoreAllMocks();
});

describe('chat relative media link routing to right pane', () => {
  it.each([false, true])('keeps private filenames and locations out of preview traces (bridge=%s)', async distinct => {
    vi.spyOn(cuemeshClient, 'hasDistinctStudioBridge').mockReturnValue(distinct);
    vi.spyOn(cuemeshClient, 'readWorkspaceFile').mockImplementation(async path => makeLoaded(path));
    await useWorkbenchStore.getState().openFileInRightPane('private-take.mp4');
    expect(cuemeshClient.postTraceLog).toHaveBeenCalledWith(expect.objectContaining({
      action: 'file.opened_in_container', data: { mediaKind: 'video' },
    }));
    expect(JSON.stringify(vi.mocked(cuemeshClient.postTraceLog).mock.calls)).not.toMatch(/private-take|P:\/ws/);
  });

  it.each(['response', 'missing-route', 'denial'])('drops a late %s after the originating worktree changes', async phase => {
    vi.spyOn(cuemeshClient, 'hasDistinctStudioBridge').mockReturnValue(true);
    const read = vi.spyOn(cuemeshClient, 'readWorkspaceFile').mockImplementationOnce(async path => {
      useWorkbenchStore.setState({
        threads: [{ ...makeThread('thread-ws', 'P:/ws'), worktreePath: 'P:/other' }],
      });
      if (phase === 'response') return makeLoaded(path);
      throw Object.assign(new Error('Workspace read failed'), {
        status: phase === 'missing-route' ? 404 : 403, routeMissing: phase === 'missing-route',
      });
    });
    await useWorkbenchStore.getState().openFileInRightPane('renders/take.mp4');
    expect(read).toHaveBeenCalledWith('P:/ws/renders/take.mp4');
    expect(useWorkbenchStore.getState().rightTabs).toEqual([]);
    expect(useWorkbenchStore.getState().toastMessage).toBeNull();
  });

  it('never resolves an unbound thread using another draft worktree', async () => {
    useWorkbenchStore.setState({
      threads: [makeThread('existing', '')], activeThreadId: 'existing', workspaceFiles: [],
      draftProjectDir: 'P:/elsewhere', draftWorktreePath: 'P:/elsewhere/feature',
    });
    const read = vi.spyOn(cuemeshClient, 'readWorkspaceFile');
    await useWorkbenchStore.getState().openFileInRightPane('renders/take.mp4');
    expect(read).not.toHaveBeenCalled();
    expect(useWorkbenchStore.getState().rightTabs).toEqual([]);
  });

  it('does not guess the originating project from ambiguous or partial matches', async () => {
    useWorkbenchStore.setState({
      threads: [], activeThreadId: '', draftProjectDir: '',
      workspaceFiles: [makeFile('P:/a/take.mp4', 'take.mp4'), makeFile('P:/b/take.mp4', 'take.mp4')],
    });
    const read = vi.spyOn(cuemeshClient, 'readWorkspaceFile');
    for (const link of ['take.mp4', 'absent.mp4', 'renders/demo.mp4']) {
      await useWorkbenchStore.getState().openFileInRightPane(link);
    }
    expect(read).not.toHaveBeenCalled();
    expect(useWorkbenchStore.getState().rightTabs).toEqual([]);
  });

  it('recovers in place after a missing media response and a transport outage', async () => {
    const path = 'P:/ws/renders/demo.mp4';
    vi.spyOn(cuemeshClient, 'readWorkspaceFile')
      .mockResolvedValueOnce({ ...makeLoaded(path), exists: false })
      .mockRejectedValueOnce(new Error('Read file HTTP 503'))
      .mockResolvedValueOnce(makeLoaded(path))
      .mockRejectedValueOnce(new Error('Read file HTTP 403'));
    const { openFileInRightPane } = useWorkbenchStore.getState();
    await openFileInRightPane('renders/demo.mp4');
    const { activeRightTabId } = useWorkbenchStore.getState();
    expect(useWorkbenchStore.getState().rightTabs[0]?.mediaErrorStatus).toBe(404);
    await openFileInRightPane(path);
    expect(useWorkbenchStore.getState().rightTabs[0]?.mediaErrorStatus).toBe(503);
    await openFileInRightPane(path);
    const state = useWorkbenchStore.getState();
    expect(state.rightTabs).toHaveLength(1);
    expect(state.activeRightTabId).toBe(activeRightTabId);
    expect(state.rightTabs[0].url).toContain('/api/v1/files/stream?');
    expect(state.rightTabs[0].mediaErrorStatus).toBeUndefined();
    expect(state.rightTabs[0].mediaError).toBeUndefined();
    await openFileInRightPane(path);
    expect(useWorkbenchStore.getState().rightTabs).toHaveLength(1);
    expect(useWorkbenchStore.getState().rightTabs[0]).toMatchObject({
      id: activeRightTabId, mediaError: true, mediaErrorStatus: 403,
    });
  });

  it('resolves renders/demo.mp4 against the active workspace root instead of picking an earlier suffix match', async () => {
    const readSpy = vi
      .spyOn(cuemeshClient, 'readWorkspaceFile')
      .mockImplementation(async (path) => makeLoaded(path));

    await useWorkbenchStore.getState().openFileInRightPane('renders/demo.mp4');

    expect(readSpy).toHaveBeenCalledWith('P:/ws/renders/demo.mp4');
    const { rightTabs, activeRightTabId } = useWorkbenchStore.getState();
    const tab = rightTabs.find((t) => t.id === activeRightTabId);
    expect(tab?.kind).toBe('media');
    expect(tab?.mediaKind).toBe('video');
    expect(tab?.filePath).toBe('P:/ws/renders/demo.mp4');
    expect(tab?.url).toBe('http://127.0.0.1:7474/api/v1/files/stream?path=P%3A%2Fws%2Frenders%2Fdemo.mp4');
  });

  it('prefers exact relativePath match over an earlier suffix match even without a projectDir', async () => {
    useWorkbenchStore.setState({
      threads: [],
      activeThreadId: '',
      draftProjectDir: '',
    });
    const readSpy = vi
      .spyOn(cuemeshClient, 'readWorkspaceFile')
      .mockImplementation(async (path) => makeLoaded(path));

    await useWorkbenchStore.getState().openFileInRightPane('renders/demo.mp4');

    expect(readSpy).toHaveBeenCalledWith('P:/ws/renders/demo.mp4');
  });

  it('recovers the active session workspace binding before routing native CueMesh media', async () => {
    useWorkbenchStore.setState({
      threads: [{ ...makeThread('thread-ws', ''), cuemeshSessionId: 'session-media' }],
      activeThreadId: 'thread-ws',
      workspaceFiles: [],
    });
    vi.spyOn(cuemeshClient, 'getSessionMeta').mockResolvedValue({
      id: 'session-media', agent_id: 'voxy-lead', title: 'Media',
      project_dir: 'P:/resolved-workspace', worktree_path: null,
      updated_at: '',
    });
    vi.spyOn(cuemeshClient, 'hasDistinctStudioBridge').mockReturnValue(false);

    await useWorkbenchStore.getState().openFileInRightPane('renders/demo.mp4');

    expect(cuemeshClient.getSessionMeta).toHaveBeenCalledWith('session-media', expect.any(AbortSignal));
    expect(useWorkbenchStore.getState().rightTabs[0]?.filePath).toBe('P:/resolved-workspace/renders/demo.mp4');
  });

  it('drops media when getSessionMeta fails after switching threads', async () => {
    useWorkbenchStore.setState({
      threads: [
        { ...makeThread('thread-a', ''), cuemeshSessionId: 'session-a' },
        { ...makeThread('thread-b', 'P:/other-workspace'), cuemeshSessionId: 'session-b' },
      ],
      activeThreadId: 'thread-a',
      workspaceFiles: [],
    });
    vi.spyOn(cuemeshClient, 'getSessionMeta').mockImplementationOnce(async () => {
      useWorkbenchStore.setState({ activeThreadId: 'thread-b' });
      throw new Error('session meta timeout');
    });
    vi.spyOn(cuemeshClient, 'hasDistinctStudioBridge').mockReturnValue(false);

    await useWorkbenchStore.getState().openFileInRightPane('renders/demo.mp4');

    expect(useWorkbenchStore.getState().rightTabs).toEqual([]);
  });

  it('preserves concurrent workspace binding instead of overwriting with stale getSessionMeta', async () => {
    useWorkbenchStore.setState({
      threads: [{ ...makeThread('thread-ws', ''), cuemeshSessionId: 'session-media' }],
      activeThreadId: 'thread-ws',
      workspaceFiles: [],
    });
    vi.spyOn(cuemeshClient, 'getSessionMeta').mockImplementationOnce(async () => {
      useWorkbenchStore.setState({
        threads: [{ ...makeThread('thread-ws', 'P:/concurrent-project'), worktreePath: 'P:/concurrent-wt', cuemeshSessionId: 'session-media' }],
      });
      return {
        id: 'session-media', agent_id: 'voxy-lead', title: 'Media',
        project_dir: 'P:/stale-workspace', worktree_path: null,
        updated_at: '',
      };
    });
    vi.spyOn(cuemeshClient, 'hasDistinctStudioBridge').mockReturnValue(false);

    await useWorkbenchStore.getState().openFileInRightPane('renders/demo.mp4');

    const thread = useWorkbenchStore.getState().threads.find((t) => t.id === 'thread-ws');
    expect(thread?.projectDir).toBe('P:/concurrent-project');
    expect(thread?.worktreePath).toBe('P:/concurrent-wt');
    expect(useWorkbenchStore.getState().rightTabs[0]?.filePath).toBe('P:/concurrent-wt/renders/demo.mp4');
  });

  it('skips getSessionMeta for direct URLs and absolute paths even when workspace root is empty', async () => {
    useWorkbenchStore.setState({
      threads: [{ ...makeThread('thread-ws', ''), cuemeshSessionId: 'session-media' }],
      activeThreadId: 'thread-ws',
      workspaceFiles: [],
    });
    const metaSpy = vi.spyOn(cuemeshClient, 'getSessionMeta');
    vi.spyOn(cuemeshClient, 'hasDistinctStudioBridge').mockReturnValue(false);

    await useWorkbenchStore.getState().openFileInRightPane('http://127.0.0.1:7474/api/media?path=P%3A%2Fdirect%2Fdemo.mp4');
    await useWorkbenchStore.getState().openFileInRightPane('P:/direct/renders/demo.mp4');

    expect(metaSpy).not.toHaveBeenCalled();
    expect(useWorkbenchStore.getState().rightTabs.length).toBeGreaterThanOrEqual(2);
  });

  it('drops recovered session workspace binding if the active thread changed during lookup', async () => {
    useWorkbenchStore.setState({
      threads: [
        { ...makeThread('thread-a', ''), cuemeshSessionId: 'session-a' },
        { ...makeThread('thread-b', 'P:/other-workspace'), cuemeshSessionId: 'session-b' },
      ],
      activeThreadId: 'thread-a',
      workspaceFiles: [],
    });
    vi.spyOn(cuemeshClient, 'getSessionMeta').mockImplementationOnce(async () => {
      useWorkbenchStore.setState({ activeThreadId: 'thread-b' });
      return {
        id: 'session-a', agent_id: 'voxy-lead', title: 'Media A',
        project_dir: 'P:/resolved-a', worktree_path: null,
        updated_at: '',
      };
    });
    vi.spyOn(cuemeshClient, 'hasDistinctStudioBridge').mockReturnValue(false);

    await useWorkbenchStore.getState().openFileInRightPane('renders/demo.mp4');

    expect(useWorkbenchStore.getState().rightTabs).toEqual([]);
    expect(useWorkbenchStore.getState().threads.find((t) => t.id === 'thread-a')?.projectDir).toBe('');
  });

  it('rejects relative media traversal paths before calling readWorkspaceFile', async () => {
    const readSpy = vi.spyOn(cuemeshClient, 'readWorkspaceFile');

    for (const link of ['../../secret.mp4', '%2froot.mp4', 'C%3A%2fsecret.mp4', 'demo/%2e%2e/%2e%2e/secret.mp4']) {
      await useWorkbenchStore.getState().openFileInRightPane(link);
    }

    expect(readSpy).not.toHaveBeenCalled();
    expect(useWorkbenchStore.getState().rightTabs).toHaveLength(0);
    expect(useWorkbenchStore.getState().toastMessage).toBe('无效的媒体路径或超出工作区范围');
  });

  it('handles percent-encoded spaces and non-ASCII characters in relative media links', async () => {
    useWorkbenchStore.setState({ workspaceFiles: [] });
    const readSpy = vi
      .spyOn(cuemeshClient, 'readWorkspaceFile')
      .mockImplementation(async (path) => makeLoaded(path));

    await useWorkbenchStore.getState().openFileInRightPane('renders/my%20clip%20%E4%B8%AD%E6%96%87.mp4');

    expect(readSpy).toHaveBeenCalledWith('P:/ws/renders/my clip 中文.mp4');
  });

  it('keeps percent-encoded hash (%23) as part of the filename when resolving relative paths', async () => {
    useWorkbenchStore.setState({ workspaceFiles: [] });
    const readSpy = vi
      .spyOn(cuemeshClient, 'readWorkspaceFile')
      .mockImplementation(async (path) => makeLoaded(path));

    await useWorkbenchStore.getState().openFileInRightPane('renders/my%23clip.mp4');

    expect(readSpy).toHaveBeenCalledWith('P:/ws/renders/my#clip.mp4');
  });

  it('keeps already-decoded hash (#) as part of the filename with an empty file index', async () => {
    useWorkbenchStore.setState({ workspaceFiles: [] });
    const readSpy = vi
      .spyOn(cuemeshClient, 'readWorkspaceFile')
      .mockImplementation(async (path) => makeLoaded(path));

    await useWorkbenchStore.getState().openFileInRightPane('renders/my#clip.mp4');

    expect(readSpy).toHaveBeenCalledWith('P:/ws/renders/my#clip.mp4');
    const { rightTabs, activeRightTabId } = useWorkbenchStore.getState();
    const tab = rightTabs.find((t) => t.id === activeRightTabId);
    expect(tab?.kind).toBe('media');
    expect(tab?.filePath).toBe('P:/ws/renders/my#clip.mp4');
  });

  it('preserves a newly supplied filePath when reusing an existing media tab by URL', () => {
    const url = 'http://127.0.0.1:7474/api/v1/files/stream?path=P%3A%2Fws%2Fdemo.mp4';
    useWorkbenchStore.getState().openMediaInRightPane(url, 'demo.mp4', 'video');
    expect(useWorkbenchStore.getState().rightTabs[0]?.filePath).toBeUndefined();

    useWorkbenchStore.getState().openMediaInRightPane(url, 'demo.mp4', 'video', 'P:/ws/demo.mp4');
    const tabs = useWorkbenchStore.getState().rightTabs;
    expect(tabs).toHaveLength(1);
    expect(tabs[0]?.filePath).toBe('P:/ws/demo.mp4');
  });

  it('opens a classified media error tab when workspace pre-read fails with 403', async () => {
    const err = new Error('Read file HTTP 403') as Error & { status?: number };
    err.status = 403;
    vi.spyOn(cuemeshClient, 'readWorkspaceFile').mockRejectedValue(err);

    await useWorkbenchStore.getState().openFileInRightPane('renders/demo.mp4');

    const { rightTabs, activeRightTabId } = useWorkbenchStore.getState();
    const tab = rightTabs.find((t) => t.id === activeRightTabId);
    expect(tab?.kind).toBe('media');
    expect(tab?.mediaKind).toBe('video');
    expect(tab?.filePath).toBe('P:/ws/renders/demo.mp4');
    expect(tab?.mediaError).toBe(true);
    expect(tab?.mediaErrorStatus).toBe(403);
  });

  it('opens a media error tab even when workspace pre-read fails without an HTTP status', async () => {
    vi.spyOn(cuemeshClient, 'readWorkspaceFile').mockRejectedValue(new Error('IPC read failed'));

    await useWorkbenchStore.getState().openFileInRightPane('renders/demo.mp4');

    const { rightTabs, activeRightTabId } = useWorkbenchStore.getState();
    const tab = rightTabs.find((t) => t.id === activeRightTabId);
    expect(tab?.kind).toBe('media');
    expect(tab?.mediaKind).toBe('video');
    expect(tab?.filePath).toBe('P:/ws/renders/demo.mp4');
    expect(tab?.mediaError).toBe(true);
    expect(tab?.mediaErrorStatus).toBeUndefined();
  });

  it('preserves hash after an extension and literal %20 from chat link parse through pre-read 403 and retry', async () => {
    useWorkbenchStore.setState({ workspaceFiles: [] });
    const err = new Error('Read file HTTP 403') as Error & { status?: number };
    err.status = 403;
    const readSpy = vi.spyOn(cuemeshClient, 'readWorkspaceFile').mockRejectedValue(err);

    const cases = [
      { rawHref: 'renders/demo.mp4%232.mp4', expected: 'P:/ws/renders/demo.mp4#2.mp4' },
      { rawHref: 'renders/shot%2520A.mp4', expected: 'P:/ws/renders/shot%20A.mp4' },
    ];

    for (const { rawHref, expected } of cases) {
      readSpy.mockClear();
      const parsed = parseFileReference(rawHref);
      expect(parsed).not.toBeNull();

      await useWorkbenchStore
        .getState()
        .openFileInRightPane(parsed!.path, undefined, { isDecodedPath: true });

      expect(readSpy).toHaveBeenLastCalledWith(expected);
      const tab = useWorkbenchStore
        .getState()
        .rightTabs.find((t) => t.id === useWorkbenchStore.getState().activeRightTabId);
      expect(tab?.kind).toBe('media');
      expect(tab?.filePath).toBe(expected);
      expect(tab?.mediaError).toBe(true);
      expect(tab?.mediaErrorStatus).toBe(403);

      // Retry uses the persisted native filePath with isDecodedPath: true.
      await useWorkbenchStore
        .getState()
        .openFileInRightPane(tab!.filePath!, tab!.title, { isDecodedPath: true });
      expect(readSpy).toHaveBeenLastCalledWith(expected);
      expect(readSpy).toHaveBeenCalledTimes(2);
    }
  });

  it('strips time fragments on raw fallback relative media links from chat to read', async () => {
    useWorkbenchStore.setState({ workspaceFiles: [] });
    const readSpy = vi
      .spyOn(cuemeshClient, 'readWorkspaceFile')
      .mockImplementation(async (path) => makeLoaded(path));

    // Fallback relative links with non-line hash fragments (e.g. `#t=5`) are not decoded
    // by parseFileReference, so RichMarkdown forwards them with `{ isDecodedPath: false }`.
    await useWorkbenchStore
      .getState()
      .openFileInRightPane('renders/clip.mp4#t=5', undefined, { isDecodedPath: false });

    expect(readSpy).toHaveBeenCalledWith('P:/ws/renders/clip.mp4');
    const tab = useWorkbenchStore
      .getState()
      .rightTabs.find((t) => t.id === useWorkbenchStore.getState().activeRightTabId);
    expect(tab?.kind).toBe('media');
    expect(tab?.mediaKind).toBe('video');
    expect(tab?.filePath).toBe('P:/ws/renders/clip.mp4');
  });

  it('does not treat a single leading backslash path as relative to the workspace root', async () => {
    useWorkbenchStore.setState({ workspaceFiles: [] });
    const readSpy = vi
      .spyOn(cuemeshClient, 'readWorkspaceFile')
      .mockImplementation(async (path) => makeLoaded(path));

    await useWorkbenchStore.getState().openFileInRightPane('\\renders\\demo.mp4');

    expect(readSpy).toHaveBeenCalledWith('/renders/demo.mp4');
    expect(readSpy).not.toHaveBeenCalledWith('P:/ws/renders/demo.mp4');
  });

  it('prefers the active thread worktreePath over projectDir for same-named relative media', async () => {
    useWorkbenchStore.setState({
      threads: [
        {
          ...makeThread('thread-wt', 'P:/repo'),
          worktreePath: 'P:/repo-worktrees/feat-a',
        },
      ],
      activeThreadId: 'thread-wt',
      workspaceFiles: [
        makeFile('P:/repo/renders/demo.mp4', 'renders/demo.mp4'),
        makeFile('P:/repo-worktrees/feat-a/renders/demo.mp4', 'renders/demo.mp4'),
      ],
    });
    const readSpy = vi
      .spyOn(cuemeshClient, 'readWorkspaceFile')
      .mockImplementation(async (path) => makeLoaded(path));

    await useWorkbenchStore.getState().openFileInRightPane('renders/demo.mp4');

    expect(readSpy).toHaveBeenCalledWith('P:/repo-worktrees/feat-a/renders/demo.mp4');
    const tab = useWorkbenchStore
      .getState()
      .rightTabs.find((t) => t.id === useWorkbenchStore.getState().activeRightTabId);
    expect(tab?.filePath).toBe('P:/repo-worktrees/feat-a/renders/demo.mp4');
  });

  it('refuses to guess when multiple projects have the same relative media path and no active root', async () => {
    useWorkbenchStore.setState({
      threads: [],
      activeThreadId: '',
      draftProjectDir: '',
      draftWorktreePath: '',
      workspaceFiles: [
        makeFile('P:/proj-a/renders/demo.mp4', 'renders/demo.mp4'),
        makeFile('P:/proj-b/renders/demo.mp4', 'renders/demo.mp4'),
      ],
    });
    const readSpy = vi.spyOn(cuemeshClient, 'readWorkspaceFile');

    await useWorkbenchStore.getState().openFileInRightPane('renders/demo.mp4');

    expect(readSpy).not.toHaveBeenCalled();
    expect(useWorkbenchStore.getState().rightTabs).toHaveLength(0);
    expect(useWorkbenchStore.getState().toastMessage).toContain('同名媒体文件');
  });

  it('streams media directly via /api/v1/files/stream without calling /api/workspace/file on built-in CueMesh', async () => {
    vi.spyOn(cuemeshClient, 'hasDistinctStudioBridge').mockReturnValue(false);
    const readSpy = vi.spyOn(cuemeshClient, 'readWorkspaceFile');
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    await useWorkbenchStore.getState().openFileInRightPane('renders/demo.mp4');

    expect(readSpy).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    const tab = useWorkbenchStore
      .getState()
      .rightTabs.find((t) => t.id === useWorkbenchStore.getState().activeRightTabId);
    expect(tab?.kind).toBe('media');
    expect(tab?.mediaKind).toBe('video');
    expect(tab?.filePath).toBe('P:/ws/renders/demo.mp4');
    expect(tab?.url).toBe(
      'http://127.0.0.1:7474/api/v1/files/stream?path=P%3A%2Fws%2Frenders%2Fdemo.mp4',
    );
  });

  it('falls back to /api/v1/files/stream when /api/workspace/file returns an unmatched non-JSON 404', async () => {
    vi.spyOn(cuemeshClient, 'hasDistinctStudioBridge').mockReturnValue(true);
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('', { status: 404, headers: {} }),
    );

    await useWorkbenchStore.getState().openFileInRightPane('renders/demo.mp4');

    const tab = useWorkbenchStore
      .getState()
      .rightTabs.find((t) => t.id === useWorkbenchStore.getState().activeRightTabId);
    expect(tab?.kind).toBe('media');
    expect(tab?.mediaError).toBeUndefined();
    expect(tab?.url).toBe(
      'http://127.0.0.1:7474/api/v1/files/stream?path=P%3A%2Fws%2Frenders%2Fdemo.mp4',
    );
  });

  it('still shows a missing error tab when /api/workspace/file returns a JSON 404 file error', async () => {
    vi.spyOn(cuemeshClient, 'hasDistinctStudioBridge').mockReturnValue(true);
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'file not found' }), {
        status: 404,
        headers: { 'content-type': 'application/json' },
      }),
    );

    await useWorkbenchStore.getState().openFileInRightPane('renders/demo.mp4');

    const tab = useWorkbenchStore
      .getState()
      .rightTabs.find((t) => t.id === useWorkbenchStore.getState().activeRightTabId);
    expect(tab?.kind).toBe('media');
    expect(tab?.mediaError).toBe(true);
    expect(tab?.mediaErrorStatus).toBe(404);
  });

  it('keeps a recovered video when a previous retry fails late', async () => {
    const path = '/project/clip.mp4';
    const loaded = {
      path,
      name: 'clip.mp4',
      ext: '.mp4',
      exists: true,
      sizeBytes: 2000,
      mediaKind: 'video' as const,
      mediaUrl: 'http://localhost:7474/api/v1/files/stream?path=%2Fproject%2Fclip.mp4',
      updatedAt: '',
      content: '',
      language: 'binary',
    };
    let fail!: (err: Error) => void;
    const delayed = new Promise<typeof loaded>((_, reject) => {
      fail = reject;
    });
    const unavailable = Object.assign(new Error('HTTP 503'), { status: 503 });
    vi.spyOn(cuemeshClient, 'hasDistinctStudioBridge').mockReturnValue(true);
    vi.spyOn(cuemeshClient, 'readWorkspaceFile')
      .mockRejectedValueOnce(unavailable)
      .mockReturnValueOnce(delayed)
      .mockResolvedValueOnce(loaded);
    useWorkbenchStore.setState({
      activeThreadId: null,
      threads: [],
      draftWorktreePath: '',
      draftProjectDir: '/project',
      rightTabs: [],
      activeRightTabId: '',
    });

    const open = () =>
      useWorkbenchStore.getState().openFileInRightPane(path, undefined, { isDecodedPath: true });
    await open();
    expect(useWorkbenchStore.getState().rightTabs[0].mediaErrorStatus).toBe(503);

    const older = open();
    await open();
    const recovered = useWorkbenchStore.getState().rightTabs[0];
    expect(recovered.url).toBe(loaded.mediaUrl);
    expect(recovered.mediaError).toBeUndefined();

    fail(unavailable);
    await older;
    expect(useWorkbenchStore.getState().rightTabs).toEqual([recovered]);
  });

  it('ignores a stale getSessionMeta lookup that finishes after a newer media open', async () => {
    const resolvedPath = '/project/renders/clip.mp4';
    const loaded = {
      path: resolvedPath,
      name: 'clip.mp4',
      ext: '.mp4',
      exists: true,
      sizeBytes: 2000,
      mediaKind: 'video' as const,
      mediaUrl: 'http://localhost:7474/api/v1/files/stream?path=%2Fproject%2Frenders%2Fclip.mp4',
      updatedAt: '',
      content: '',
      language: 'binary',
    };
    let resolveFirstMeta!: (meta: { id: string; project_dir: string }) => void;
    let resolveSecondMeta!: (meta: { id: string; project_dir: string }) => void;
    const firstMeta = new Promise<{ id: string; project_dir: string }>((resolve) => {
      resolveFirstMeta = resolve;
    });
    const secondMeta = new Promise<{ id: string; project_dir: string }>((resolve) => {
      resolveSecondMeta = resolve;
    });

    vi.spyOn(cuemeshClient, 'hasDistinctStudioBridge').mockReturnValue(true);
    const metaSpy = vi
      .spyOn(cuemeshClient, 'getSessionMeta')
      .mockReturnValueOnce(firstMeta as never)
      .mockReturnValueOnce(secondMeta as never);
    const readSpy = vi
      .spyOn(cuemeshClient, 'readWorkspaceFile')
      .mockResolvedValueOnce(loaded)
      .mockRejectedValueOnce(Object.assign(new Error('HTTP 503'), { status: 503 }));

    useWorkbenchStore.setState({
      activeThreadId: 'thread-meta-race',
      activeAgentId: 'agent-1',
      threads: [
        {
          id: 'thread-meta-race',
          cuemeshSessionId: 'session-meta-race',
          title: 'Meta race',
          agentId: 'agent-1',
          updatedAt: '',
          running: false,
          eventCursor: -1,
          turns: [],
        },
      ],
      draftWorktreePath: '',
      draftProjectDir: '',
      rightTabs: [],
      activeRightTabId: '',
    });

    const older = useWorkbenchStore.getState().openFileInRightPane('renders/clip.mp4');
    const newer = useWorkbenchStore.getState().openFileInRightPane('renders/clip.mp4');

    resolveSecondMeta({ id: 'session-meta-race', project_dir: '/project' });
    await newer;
    const recovered = useWorkbenchStore.getState().rightTabs[0];
    expect(recovered?.url).toBe(loaded.mediaUrl);
    expect(recovered?.mediaError).toBeUndefined();

    resolveFirstMeta({ id: 'session-meta-race', project_dir: '/project' });
    await older;

    expect(metaSpy).toHaveBeenCalledTimes(2);
    expect(readSpy).toHaveBeenCalledTimes(1);
    expect(useWorkbenchStore.getState().rightTabs).toEqual([recovered]);
  });
});
