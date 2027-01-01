import { act, createElement as h } from 'react';
import { create } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cuemeshClient } from '../../api/cuemeshClient';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import * as geometry from './viewportGeometry';
import { ViewportSnipOverlay } from './ViewportSnipOverlay';
import { DccLiveViewportSurface } from './DccLiveViewportSurface';
import '../../i18n';

const initial = useWorkbenchStore.getState();
const url = 'data:image/png;base64,AAAA';
const frame = (pid: number) => ({ ok: true, dcc: 'demo', liveWindowFound: true, pid, frameUrl: url });
const sample = (pid: number) => ({ dccApp: 'demo', pid, iconic: false, title: 'Demo' });
let page: EventTarget & { hidden: boolean; visibilityState: string };
let root: ReturnType<typeof create> | undefined;
let requests: number[];
let reply: (pid: number) => Promise<Response>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', Object.assign(new EventTarget(), {
    location: new URL('http://localhost/'), setTimeout, clearTimeout, innerWidth: 1080,
    navigator: { userAgent: '' },
  }));
  page = Object.assign(new EventTarget(), { hidden: false, visibilityState: 'visible' });
  vi.stubGlobal('document', page);
  requests = [];
  reply = async () => Response.json({ ok: true, items: [], instances: [] });
  vi.spyOn(cuemeshClient, 'getDccLiveStreamUrl').mockReturnValue(null);
  vi.stubGlobal('fetch', vi.fn(async (input: string) => {
    const request = new URL(input, 'http://localhost/');
    if (request.pathname !== '/api/dcc/live-frame') throw new Error('Unexpected request');
    const pid = Number(request.searchParams.get('pid'));
    requests.push(pid);
    return reply(pid);
  }));
  useWorkbenchStore.setState({ instances: [], runningDccWindows: [], threads: [] });
});

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  useWorkbenchStore.setState(initial, true);
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function select(pid?: number) {
  const tab = {
    id: 'test', kind: 'dcc-viewport' as const, dccApp: pid ? 'demo' : '', dccPid: pid,
    title: 'Demo', fav: '', favBg: '',
  };
  await act(async () => {
    const surface = h(DccLiveViewportSurface, { tab });
    if (root) root.update(surface);
    else root = create(surface);
  });
}

async function advance(ms: number) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}

async function visibility(hidden: boolean) {
  await act(async () => {
    page.hidden = hidden;
    page.visibilityState = hidden ? 'hidden' : 'visible';
    page.dispatchEvent(new Event('visibilitychange'));
  });
}

it('leaves an unselected viewport idle and bounds empty bridge probes without losing recovery', async () => {
  await select();
  await advance(10_000);
  expect(requests).toHaveLength(0);
  await select(711);
  await advance(9_999);
  expect(requests).toEqual([711, 711, 711]);
  reply = async (pid) => Response.json(frame(pid));
  await advance(2_001);
  expect(requests).toHaveLength(4);
  await advance(330);
  expect(requests).toHaveLength(14);
});

it('reacts to the matching window returning, not unrelated instances of the same app', async () => {
  await select(711);
  await act(async () => useWorkbenchStore.setState({ runningDccWindows: [sample(712)] }));
  await advance(200);
  expect(requests).toEqual([711]);
  reply = async (pid) => Response.json(frame(pid));
  await act(async () => useWorkbenchStore.setState({ runningDccWindows: [sample(712), sample(711)] }));
  expect(requests).toEqual([711, 711]);
  await advance(330);
  expect(requests).toEqual(Array(12).fill(711));
});

it('stops hidden captures and starts exactly one visible loop, including on a hidden mount', async () => {
  reply = async (pid) => Response.json(frame(pid));
  await visibility(true);
  await select(711);
  await advance(10_000);
  expect(requests).toHaveLength(0);
  await visibility(false);
  await advance(330);
  expect(requests).toHaveLength(11);
  await visibility(true);
  await advance(10_000);
  expect(requests).toHaveLength(11);
  await visibility(false);
  await visibility(false);
  await advance(330);
  expect(requests).toHaveLength(22);
  act(() => root?.unmount());
  root = undefined;
  await advance(10_000);
  expect(requests).toHaveLength(22);
  expect(vi.getTimerCount()).toBe(0);
});

it('ignores late frames from a retired PID and backs off when a host disappears', async () => {
  let finish!: (value: Response) => void;
  reply = (pid) => pid === 711
    ? new Promise((resolve) => { finish = resolve; })
    : Promise.resolve(Response.json({ ...frame(pid), frameUrl: 'data:image/png;base64,BBBB' }));
  await select(711);
  await select(712);
  await act(async () => finish(Response.json(frame(711))));
  expect(root!.root.findByProps({ 'data-testid': 'dcc-live-viewport-img' }).props.src)
    .toBe('data:image/png;base64,BBBB');
  reply = async () => Response.json({ ok: false, liveWindowFound: false });
  await advance(3_999);
  expect(requests).toEqual([711, 712, 712]);
});

it('keeps the active 60 FPS budget and stops background keyframes', async () => {
  reply = async (pid) => Response.json(frame(pid));
  useWorkbenchStore.setState({ threads: [{
    id: 'demo', agentId: 'demo', title: 'Demo', cuemeshSessionId: 'local',
    turns: [], eventCursor: 0, updatedAt: '', running: true,
  }] });
  await select(711);
  requests.length = 0;
  await advance(170);
  expect(requests).toHaveLength(10);
  await act(async () => useWorkbenchStore.setState({ threads: [] }));
  await visibility(true);
  requests.length = 0;
  await advance(500);
  expect(requests).toHaveLength(0);
});

it('runs one independent loop per tile without a duplicate single-window capture', async () => {
  const dual = geometry.resolveMonitorGridLayout(2, 2);
  vi.spyOn(geometry, 'resolveMonitorGridLayout').mockReturnValue(dual);
  useWorkbenchStore.setState({ runningDccWindows: [sample(711), sample(712)] });
  reply = async (pid) => Response.json(pid === 711 ? frame(pid) : { ok: false, liveWindowFound: false });
  await select(711);
  await advance(330);
  expect(requests.filter((pid) => pid === 711)).toHaveLength(11);
  expect(requests.filter((pid) => pid === 712)).toHaveLength(1);
  await visibility(true);
  requests.length = 0;
  await advance(5_000);
  expect(requests).toHaveLength(0);
  await visibility(false);
  await advance(35);
  expect(requests).toEqual([711, 711, 712]);
});

const region = { x1: 0.1, y1: 0.2, x2: 0.6, y2: 0.9 };
const selectedFrame = { dataUrl: 'data:image/jpeg;base64,Q1JPUA==', base64Data: 'Q1JPUA==', mimeType: 'image/jpeg' };
const overlay = () => root!.root.findByType(ViewportSnipOverlay);

async function pendingCrop() {
  const showToast = vi.fn();
  useWorkbenchStore.setState({ activeThreadId: 'origin', composerText: 'Draft', composerRevision: { origin: 3 },
    pendingImages: [], stagedImageHandoffs: [], showToast, railView: 'plugins' });
  reply = async pid => Response.json(frame(pid));
  await select(711);
  await act(async () => root!.root.findByProps({ 'data-testid': 'viewport-annotate-btn' }).props.onClick());
  let finish!: (result: typeof selectedFrame | null) => void;
  const read = vi.spyOn(geometry, 'resolveViewportSnapshotToAttachment')
    .mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  let submitted!: Promise<void>;
  act(() => { submitted = overlay().props.onConfirmToChat(region); });
  expect(read).toHaveBeenCalledExactlyOnceWith(url, region);
  return { showToast, settle: (value: typeof selectedFrame | null) => act(async () => {
    finish(value);
    await submitted;
  }) };
}

it('stages a pending crop only for the original conversation without navigating another one', async () => {
  const pending = await pendingCrop();
  act(() => useWorkbenchStore.setState({ activeThreadId: 'other', composerText: 'New draft' }));
  await pending.settle(selectedFrame);
  const store = useWorkbenchStore.getState();
  expect(store.pendingImages).toEqual([]);
  expect(store.railView).toBe('plugins');
  expect(store.composerText).toBe('New draft');
  expect(store.stagedImageHandoffs).toMatchObject([{ threadId: 'origin', revision: 3, image: selectedFrame }]);
  act(() => {
    useWorkbenchStore.setState({ activeThreadId: 'origin', composerText: 'Draft' });
    store.flushStagedImageHandoffs('origin');
  });
  expect(useWorkbenchStore.getState().pendingImages).toMatchObject([selectedFrame]);
});

it.each(['cancel', 'edit', 'failed', 'switch target'] as const)('rejects a stale or unavailable crop after %s', async reason => {
  const pending = await pendingCrop();
  if (reason === 'cancel') {
    act(() => overlay().props.onCancel());
    await act(async () => root!.root.findByProps({ 'data-testid': 'viewport-annotate-btn' }).props.onClick());
  }
  if (reason === 'edit') act(() => useWorkbenchStore.setState({ composerRevision: { origin: 4 }, composerText: 'Edited' }));
  if (reason === 'switch target') await select(712);
  await pending.settle(reason === 'failed' ? null : selectedFrame);
  const state = useWorkbenchStore.getState();
  expect(state.pendingImages).toEqual([]);
  expect(state.stagedImageHandoffs).toEqual([]);
  expect(state.railView).toBe('plugins');
  if (reason === 'edit') expect(state.composerText).toBe('Edited');
  if (reason === 'failed' || reason === 'edit') expect(pending.showToast).toHaveBeenCalledOnce();
  else expect(pending.showToast).not.toHaveBeenCalled();
  expect(root!.root.findAllByType(ViewportSnipOverlay)).toHaveLength(reason === 'switch target' ? 0 : 1);
});
