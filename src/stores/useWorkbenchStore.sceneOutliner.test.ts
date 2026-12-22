import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cuemeshClient } from '../api/cuemeshClient';
import i18n from '../i18n';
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

describe('scoped Blender chat links', () => {
  const first = { ...host, dccApp: 'blender', id: 'first', pid: 11, scene: 'Scene' };
  const second = { ...first, id: 'second', pid: 12 };
  const name = '灯 / arm (2)?# +%';
  const link = (id: string) => 'dcc://blender/select/' + encodeURIComponent(name)
    + '?instance=' + id + '&ref=' + 'a'.repeat(64);
  const left = { ...node('blender', name, false), uri: link(first.id) };
  const right = { ...left, uri: link(second.id) };
  const receipt = { ...selected, dcc: 'blender', instanceId: second.id, selected: [name], framed: true };
  const select = initial.triggerDccDeepLink;

  beforeEach(() => {
    client.executeDccDeepLink.mockResolvedValue(receipt);
    useWorkbenchStore.setState({
      instances: [first, second], activeBoundDccId: first.id, sceneOutlinerDcc: 'blender',
      sceneOutlinerObjects: [left, right], activeSelectedSceneUri: null,
    });
  });

  it('updates the exact row without rebinding the next prompt or highlighting a namesake', async () => {
    expect(await select(right.uri)).toEqual(receipt);
    expect(client.executeDccDeepLink).toHaveBeenCalledWith({ uri: right.uri, focusWindow: true });
    expectScene('blender', [left, { ...right, selected: true }], right.uri);
    expect(useWorkbenchStore.getState().activeBoundDccId).toBe(first.id);
  });

  it.each(['dcc://blender/select/Cube', link('unknown'), right.uri + '&instance=first',
    right.uri.slice(0, -1), right.uri + '&scope=' + 'b'.repeat(64), right.uri + '#extra',
    right.uri.replace('/select/', '/execute/'), right.uri.replace('/select/', '/select/%ZZ'),
  ])('rejects incomplete, invalid or expired identity before transport: %s', async uri => {
    expect(await select(uri)).toBeNull();
    expect(client.executeDccDeepLink).not.toHaveBeenCalled();
    expectScene('blender', [left, right], null);
  });

  it('rejects duplicate registrations and never forwards an expired link to the survivor', async () => {
    for (const instances of [[first, second, { ...second, pid: 13 }], [first], []]) {
      useWorkbenchStore.setState({ instances });
      expect(await select(right.uri)).toBeNull();
    }
    expect(client.executeDccDeepLink).not.toHaveBeenCalled();
  });

  it.each([{ instanceId: first.id }, { selected: ['Other'] }, { selected: [name, name] }])(
    'ignores a conflicting receipt %o', async patch => {
      client.executeDccDeepLink.mockResolvedValueOnce({ ...receipt, ...patch });
      expect(await select(right.uri)).toBeNull();
      expectScene('blender', [left, right], null);
      expect(client.listDccSceneObjects).not.toHaveBeenCalled();
    },
  );

  it('refreshes the exact instance and reports a stale scene for a stale Blender receipt', async () => {
    const refreshed = { ...right, name: 'Lamp' };
    client.refreshDccScene.mockResolvedValueOnce({ ok: true, dcc: 'blender', objects: [refreshed] });
    client.executeDccDeepLink.mockResolvedValueOnce({
      ...receipt, ok: false, staleScene: true, selected: [],
    });
    expect(await select(right.uri)).toBeNull();
    expect(client.refreshDccScene).toHaveBeenCalledWith('blender', second.id);
    expect(useWorkbenchStore.getState().sceneOutlinerObjects).toEqual([refreshed]);
    expect(useWorkbenchStore.getState().showToast).toHaveBeenCalledWith(
      i18n.t('sidebar.outliner.staleBlenderScene'),
    );
  });

  it('preserves the displayed outliner when a Blender link expires in another app', async () => {
    useWorkbenchStore.setState({sceneOutlinerDcc: 'maya', sceneOutlinerObjects: [maya], activeSelectedSceneUri: maya.uri});
    client.executeDccDeepLink.mockResolvedValueOnce({ ...receipt, ok: false, staleScene: true, selected: [] });
    expect(await select(right.uri)).toBeNull();
    expectScene('maya', [maya], maya.uri);
    expect(client.refreshDccScene).not.toHaveBeenCalled();
  });

  it('rechecks thread ownership before posting to a newly resolved native target', async () => {
    const commands = await import('../api/workbenchCommands');
    const pendingCheck = deferred<boolean>();
    vi.spyOn(commands, 'isTauriRuntime').mockReturnValue(true);
    vi.spyOn(commands, 'hasNativeBlenderTarget').mockReturnValueOnce(pendingCheck.promise);
    useWorkbenchStore.setState({activeThreadId:'one'});
    const pending = select(right.uri);
    useWorkbenchStore.setState({activeThreadId:'two'});
    pendingCheck.resolve(true);
    expect(await pending).toBeNull();
    expect(client.executeDccDeepLink).not.toHaveBeenCalled();
    expect(client.refreshDccScene).not.toHaveBeenCalled();
    expectScene('blender', [left, right], null);
  });

  it('discards a stale receipt from a different registration without refreshing', async () => {
    client.executeDccDeepLink.mockResolvedValueOnce({ ...receipt, instanceId: first.id, ok: false, staleScene: true });
    expect(await select(right.uri)).toBeNull();
    expectScene('blender', [left, right], null);
  });

  it.each(['thread', 'session', 'agent'])('ignores late acknowledgements after a %s switch', async kind => {
    const thread = { id: 'one', cuemeshSessionId: 's1', title: '', agentId: 'orbit',
      turns: [], running: false, eventCursor: 0, updatedAt: '' };
    useWorkbenchStore.setState({ activeThreadId: thread.id, activeAgentId: thread.agentId, threads: [thread] });
    const delayed = deferred<DccDeepLinkResult>();
    client.executeDccDeepLink.mockReturnValueOnce(delayed.promise);
    const pending = select(right.uri);
    if (kind === 'thread') useWorkbenchStore.setState({activeThreadId: 'two'});
    if (kind === 'session') useWorkbenchStore.setState({threads: [{...thread, cuemeshSessionId:'s2'}]});
    if (kind === 'agent') useWorkbenchStore.setState({activeAgentId:'other'});
    delayed.resolve(receipt);
    expect(await pending).toBeNull();
    expectScene('blender', [left, right], null);
    expect(useWorkbenchStore.getState().showToast).not.toHaveBeenCalled();
    expect(useWorkbenchStore.getState().selectingSceneUri).toBeNull();
  });

  it('refreshes scene rows for the exact instance when a valid receipt has no exact matching row', async () => {
    const scopeLink = right.uri.split('&ref=')[0] + '&scope=' + 'a'.repeat(64);
    const scopeRow = { ...right, uri: scopeLink };
    const fresh = deferred<Awaited<ReturnType<typeof cuemeshClient.refreshDccScene>>>();
    client.refreshDccScene.mockReturnValueOnce(fresh.promise);
    expect(await select(scopeLink)).toEqual(receipt);
    expect(client.refreshDccScene).toHaveBeenCalledWith('blender', second.id);
    expect(useWorkbenchStore.getState().sceneOutlinerObjects).toEqual([left, right]);
    expect(useWorkbenchStore.getState().sceneOutlinerLoading).toBe(true);
    fresh.resolve({ ok: true, dcc: 'blender', objects: [scopeRow] });
    await Promise.resolve();
    expect(useWorkbenchStore.getState().sceneOutlinerObjects).toEqual([scopeRow]);
    expect(useWorkbenchStore.getState().sceneOutlinerLoading).toBe(false);
  });

  it('preserves the displayed outliner when a stale Blender receipt refreshes in the background', async () => {
    const refreshed = { ...right, name: 'Lamp' };
    const fresh = deferred<Awaited<ReturnType<typeof cuemeshClient.refreshDccScene>>>();
    client.refreshDccScene.mockReturnValueOnce(fresh.promise);
    client.executeDccDeepLink.mockResolvedValueOnce({
      ...receipt, ok: false, staleScene: true, selected: [],
    });
    expect(await select(right.uri)).toBeNull();
    expect(client.refreshDccScene).toHaveBeenCalledWith('blender', second.id);
    expect(useWorkbenchStore.getState().sceneOutlinerObjects).toEqual([left, right]);
    expect(useWorkbenchStore.getState().sceneOutlinerLoading).toBe(true);
    fresh.resolve({ ok: true, dcc: 'blender', objects: [refreshed] });
    await Promise.resolve();
    expect(useWorkbenchStore.getState().sceneOutlinerObjects).toEqual([refreshed]);
    expect(useWorkbenchStore.getState().sceneOutlinerLoading).toBe(false);
  });

  it.each([
    ['rejects', () => client.refreshDccScene.mockRejectedValueOnce(new Error('Refresh scene failed (404)'))],
    ['returns ok:false', () => client.refreshDccScene.mockResolvedValueOnce({ ok: false, dcc: 'blender', objects: [] })],
    ['returns a mismatched dcc', () => client.refreshDccScene.mockResolvedValueOnce({ ok: true, dcc: 'maya', objects: [maya] })],
  ])('keeps displayed rows when an instance-scoped refresh %s', async (_label, arrange) => {
    useWorkbenchStore.setState({ activeSelectedSceneUri: right.uri });
    arrange();
    await refresh('blender', true, second.id);
    expect(client.refreshDccScene).toHaveBeenCalledWith('blender', second.id);
    expectScene('blender', [left, right], right.uri);
  });

  it('clears displayed rows when a verified instance-scoped refresh returns an empty scene', async () => {
    client.refreshDccScene.mockResolvedValueOnce({ ok: true, dcc: 'blender', objects: [] });
    await refresh('blender', true, second.id);
    expect(client.refreshDccScene).toHaveBeenCalledWith('blender', second.id);
    expectScene('blender', [], null);
  });

  it('keeps the current outliner when an app-wide refresh cannot identify a single host', async () => {
    expect(await refresh('blender', true)).toBeUndefined();
    expect(client.refreshDccScene).not.toHaveBeenCalled();
    expectScene('blender', [left, right], null);
  });

  it('rechecks the same registration after dispatch and ignores the stale response', async () => {
    const delayed = deferred<DccDeepLinkResult>();
    client.executeDccDeepLink.mockReturnValueOnce(delayed.promise);
    const pending = select(right.uri);
    useWorkbenchStore.setState({instances: [first, { ...second, hostPid: 90 }]});
    delayed.resolve(receipt);
    expect(await pending).toBeNull();
    expectScene('blender', [left, right], null);
    expect(useWorkbenchStore.getState().showToast).not.toHaveBeenCalled();
  });

  it('keeps the latest selection when the two hosts return in reverse order', async () => {
    const delayed = deferred<DccDeepLinkResult>();
    client.executeDccDeepLink.mockReturnValueOnce(delayed.promise);
    const pending = select(left.uri);
    await select(right.uri);
    delayed.resolve({ ...receipt, instanceId: first.id });
    expect(await pending).toBeNull();
    expectScene('blender', [left, { ...right, selected: true }], right.uri);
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
