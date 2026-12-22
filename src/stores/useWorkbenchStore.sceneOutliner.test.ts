import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cuemeshClient } from '../api/cuemeshClient';
import type { BuddyInstance, DccDeepLinkResult, DccSceneObjectItem } from '../types/workbench';
import { useWorkbenchStore } from './useWorkbenchStore';

const initial = useWorkbenchStore.getState();
const refresh = initial.refreshSceneOutliner;
const client = vi.mocked(cuemeshClient);

function node(dcc: string, name: string, selected = true): DccSceneObjectItem {
  return { name, path: name, type: 'mesh', uri: `dcc://${dcc}/select/${name}`, selected };
}

const maya = node('maya', 'Cube');
const blender = node('blender', 'Sphere');

const host: BuddyInstance = {
  id: 'left', dccApp: 'maya', name: 'Local', online: true, version: '', scene: '',
  protocol: 'mcp', port: '1010', nodes: [], loadedSkills: [], pid: 10,
};
const selected: DccDeepLinkResult = { ok: true, dcc: 'maya', selected: ['Cube'], detail: 'Cube' };

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((accept, fail) => {
    resolve = accept;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function expectScene(dcc: string, objects: DccSceneObjectItem[], uri: string | null, loading = false) {
  const state = useWorkbenchStore.getState();
  expect(state.sceneOutlinerDcc).toBe(dcc);
  expect(state.sceneOutlinerObjects).toEqual(objects);
  expect(state.activeSelectedSceneUri).toBe(uri);
  expect(state.sceneOutlinerLoading).toBe(loading);
}

beforeEach(() => {
  vi.spyOn(cuemeshClient, 'getConnectionRevision').mockReturnValue(1);
  vi.spyOn(cuemeshClient, 'getStudioBridgeUrl').mockReturnValue('bridge-a');
  vi.spyOn(cuemeshClient, 'listDccSceneObjects').mockResolvedValue([]);
  vi.spyOn(cuemeshClient, 'executeDccDeepLink').mockResolvedValue(selected);
  vi.spyOn(cuemeshClient, 'refreshDccScene').mockImplementation(async dcc => ({
    ok: true, dcc, objects: [],
  }));
  useWorkbenchStore.setState({
    showToast: vi.fn(),
    instances: [host],
    sceneOutlinerDcc: 'maya',
    sceneOutlinerObjects: [maya],
    activeSelectedSceneUri: maya.uri,
  });
});

afterEach(() => {
  useWorkbenchStore.setState(initial, true);
  vi.restoreAllMocks();
});

describe('scene object selection receipts', () => {
  const select = initial.triggerDccDeepLink;

  it.each(['selected', 'stale', 'failed'])('ignores a late %s receipt after a host switch', async result => {
    const delayed = deferred<DccDeepLinkResult>();
    client.executeDccDeepLink.mockReturnValueOnce(delayed.promise);
    const pending = select(maya.uri);
    client.listDccSceneObjects.mockResolvedValueOnce([blender]);
    await refresh('blender');
    if (result === 'failed') delayed.reject(new Error('disconnected'));
    else delayed.resolve(result === 'selected' ? selected : {
      ...selected, ok: false, staleScene: true, freshObjects: [maya],
    });
    await pending;
    expectScene('blender', [blender], blender.uri);
    expect(useWorkbenchStore.getState().selectingSceneUri).toBeNull();
    expect(useWorkbenchStore.getState().showToast).not.toHaveBeenCalled();
  });

  it('keeps the latest selection when another object resolves last', async () => {
    const delayed = deferred<DccDeepLinkResult>();
    const other = node('maya', 'Cone');
    useWorkbenchStore.setState({ sceneOutlinerObjects: [maya, { ...other, selected: false }] });
    client.executeDccDeepLink.mockReturnValueOnce(delayed.promise)
      .mockResolvedValueOnce({ ...selected, selected: ['Cone'] });
    const old = select(maya.uri);
    await select(other.uri);
    delayed.resolve(selected);
    await old;
    expectScene('maya', [{ ...maya, selected: false }, other], other.uri);
    expect(useWorkbenchStore.getState().showToast).toHaveBeenCalledTimes(1);
  });

  it('does not rebind to the first instance of a shared app', async () => {
    useWorkbenchStore.setState({
      instances: [host, { ...host, id: 'right', pid: 12 }], activeBoundDccId: 'right',
    });
    await select(maya.uri);
    expect(useWorkbenchStore.getState().activeBoundDccId).toBe('right');
    expect(client.executeDccDeepLink).not.toHaveBeenCalled();
  });

  it('keeps the conversation target when inspecting a different app', async () => {
    useWorkbenchStore.setState({
      instances: [host, { ...host, dccApp: 'blender', id: 'right', pid: 12 }],
      activeBoundDccId: 'right',
    });
    const result = await select(maya.uri);
    expect(result?.ok).toBe(true);
    expect(useWorkbenchStore.getState().activeBoundDccId).toBe('right');
    expectScene('maya', [maya], maya.uri);
  });

  it('does not mark a different scene when selecting from a conversation link', async () => {
    useWorkbenchStore.setState({ sceneOutlinerDcc: 'blender',
      sceneOutlinerObjects: [blender], activeSelectedSceneUri: blender.uri });
    await select(maya.uri);
    expectScene('blender', [blender], blender.uri);
  });

  it('does not report success for the wrong app', async () => {
    client.executeDccDeepLink.mockResolvedValueOnce({ ...selected, dcc: 'blender' });
    const result = await select(maya.uri);
    expect(result?.ok).not.toBe(true);
    expectScene('maya', [maya], maya.uri);
  });

  it('drops a read if a process is replaced with the same name and port', async () => {
    client.listDccSceneObjects.mockResolvedValueOnce([maya]);
    const pending = refresh('maya');
    useWorkbenchStore.setState({ instances: [{ ...host, pid: 11 }] });
    await pending;
    expectScene('maya', [], null);
  });
});

describe('scene outliner readback', () => {
  it('ignores a slow Maya list after a faster Blender refresh', async () => {
    const slow = deferred<DccSceneObjectItem[]>();
    client.listDccSceneObjects.mockReturnValueOnce(slow.promise);
    client.refreshDccScene.mockResolvedValueOnce({ ok: true, dcc: 'blender', objects: [blender] });
    const first = refresh('maya');
    await refresh('Blender', true);
    slow.resolve([maya]);
    await first;
    expectScene('blender', [blender], blender.uri);
  });

  it('keeps the newest read even for two refreshes of the same app', async () => {
    const slow = deferred<Awaited<ReturnType<typeof cuemeshClient.refreshDccScene>>>();
    const current = node('maya', 'Cone');
    client.refreshDccScene.mockReturnValueOnce(slow.promise)
      .mockResolvedValueOnce({ ok: true, dcc: 'maya', objects: [current] });
    const first = refresh('maya', true);
    await refresh(undefined, true);
    slow.resolve({ ok: true, dcc: 'maya', objects: [maya] });
    await first;
    expectScene('maya', [current], current.uri);
  });

  it('ignores the original host reply after switching away and back', async () => {
    const old = deferred<DccSceneObjectItem[]>();
    const current = node('maya', 'NewCube');
    client.listDccSceneObjects.mockReturnValueOnce(old.promise)
      .mockResolvedValueOnce([blender]).mockResolvedValueOnce([current]);
    const pending = refresh('maya');
    await refresh('blender');
    await refresh('maya');
    old.resolve([maya]);
    await pending;
    expectScene('maya', [current], current.uri);
  });

  it('does not finish a newer load when a superseded request rejects', async () => {
    const first = deferred<DccSceneObjectItem[]>();
    const second = deferred<DccSceneObjectItem[]>();
    client.listDccSceneObjects.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const old = refresh('maya');
    const current = refresh('blender');
    first.reject(new Error('offline'));
    await old;
    expectScene('blender', [], null, true);
    second.resolve([blender]);
    await current;
    expectScene('blender', [blender], blender.uri);
  });

  it('clears the previous host immediately and stays empty after a failed switch', async () => {
    client.refreshDccScene.mockRejectedValueOnce(new Error('offline'));
    const pending = refresh('blender', true);
    expectScene('blender', [], null, true);
    await pending;
    expectScene('blender', [], null);
  });

  it('keeps the current scene view when a same-app refresh fails or requests an unknown instance', async () => {
    client.refreshDccScene.mockResolvedValueOnce({ ok: false, dcc: 'maya', objects: [] });
    expect(await refresh('maya', true, 'left')).toBe(false);
    expectScene('maya', [maya], maya.uri);

    client.refreshDccScene.mockRejectedValueOnce(new Error('offline'));
    expect(await refresh('maya', true, 'left')).toBe(false);
    expectScene('maya', [maya], maya.uri);

    expect(await refresh('maya', true, 'unknown')).toBe(false);
    expect(client.refreshDccScene).toHaveBeenCalledTimes(2);
    expectScene('maya', [maya], maya.uri);
  });

  it('resolves scoped instance aliases and never rebinds the conversation target', async () => {
    const left = { ...node('maya', 'LeftCube'), uri: 'dcc://maya/select/LeftCube?instance=left' };
    const right = { ...node('maya', 'RightCube'), uri: 'dcc://maya/select/RightCube?instance=right' };
    useWorkbenchStore.setState({
      instances: [host, { ...host, id: 'right', pid: 12 }],
      activeBoundDccId: 'right',
      sceneOutlinerObjects: [left, right],
      activeSelectedSceneUri: right.uri,
    });
    client.executeDccDeepLink.mockResolvedValueOnce({
      ok: true, dcc: 'maya', instance: 'left', selected: ['LeftCube'], detail: 'LeftCube',
    });
    const result = await initial.triggerDccDeepLink('dcc://maya/select/LeftCube?instance=left');
    expect(result?.ok).toBe(true);
    expect(client.executeDccDeepLink).toHaveBeenCalledWith(expect.objectContaining({
      uri: 'dcc://maya/select/LeftCube?instance=left',
    }));
    expect(useWorkbenchStore.getState().activeBoundDccId).toBe('right');
    expect(useWorkbenchStore.getState().sceneOutlinerObjects).toEqual([
      { ...left, selected: true },
      { ...right, selected: false },
    ]);
  });

  it('discards a reply from a previous connection and releases loading', async () => {
    client.listDccSceneObjects.mockResolvedValueOnce([maya]);
    const pending = refresh('maya');
    client.getConnectionRevision.mockReturnValue(2);
    await pending;
    expectScene('maya', [], null);
  });

  it('discards a reply when only the Studio Bridge changed', async () => {
    client.refreshDccScene.mockResolvedValueOnce({ ok: true, dcc: 'maya', objects: [maya] });
    const pending = refresh('maya', true);
    client.getStudioBridgeUrl.mockReturnValue('bridge-b');
    await pending;
    expectScene('maya', [], null);
  });

  it.each([false, true])('clears selection on unselected and empty reads (force=%s)', async force => {
    const unselected = { ...maya, selected: false };
    client.listDccSceneObjects.mockResolvedValueOnce([unselected]);
    client.refreshDccScene.mockResolvedValueOnce({ ok: true, dcc: 'maya', objects: [unselected] });
    await refresh('maya', force);
    expectScene('maya', [unselected], null);
    useWorkbenchStore.setState({ activeSelectedSceneUri: maya.uri });
    await refresh('maya', force);
    expectScene('maya', [], null);
  });

  it('rejects failed or mismatched refresh payloads and foreign object URIs', async () => {
    client.refreshDccScene.mockResolvedValueOnce({ ok: false, dcc: 'blender', objects: [blender] })
      .mockResolvedValueOnce({ ok: true, dcc: 'maya', objects: [blender] });
    await refresh('blender', true);
    expectScene('blender', [], null);
    await refresh('blender', true);
    expectScene('blender', [], null);
    client.listDccSceneObjects.mockResolvedValueOnce([maya, blender]);
    await refresh('blender');
    expectScene('blender', [blender], blender.uri);
  });
});
