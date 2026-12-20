import { readFileSync } from 'node:fs';
import { act, createElement as h } from 'react';
import { create } from 'react-test-renderer';
import { parse } from 'postcss';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cuemeshClient } from '../api/cuemeshClient';
import * as artifacts from '../api/artifactsClient';
import { useBuddyStore } from '../stores/useBuddyStore';
import { useWorkbenchStore } from '../stores/useWorkbenchStore';
import { MagpieArtifactSurface } from './artifacts/MagpieArtifactSurface';
import { DccLiveViewportSurface } from './viewport/DccLiveViewportSurface';
import '../i18n';

const initial = useWorkbenchStore.getState();
const initialBuddy = useBuddyStore.getState();
let view: ReturnType<typeof create>;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', Object.assign(new EventTarget(), {
    location: new URL('http://localhost/'), setTimeout: vi.fn(), clearTimeout: vi.fn(),
    innerWidth: 1080, navigator: { userAgent: '' },
  }));
  useWorkbenchStore.setState({ instances: [], runningDccWindows: [], threads: [] });
  useBuddyStore.setState({ sessions: [] });
});
afterEach(() => {
  act(() => view?.unmount());
  useWorkbenchStore.setState(initial, true);
  useBuddyStore.setState(initialBuddy, true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('maps shared library and portal surfaces to the current desktop palette', () => {
  const sheet = parse(readFileSync(new URL('../styles/tokens.css', import.meta.url), 'utf8'));
  const palette = (theme: string) => {
    const vars = new Map<string, string>();
    sheet.walkRules((rule) => {
      if (!rule.selectors.includes(':root') && !rule.selectors.includes('html[data-theme="' + theme + '"]')) return;
      rule.walkDecls((decl) => { vars.set(decl.prop, decl.value); });
    });
    function resolve(key: string): string | undefined {
      const raw = vars.get('--' + key);
      const alias = raw?.match(/^var\(--([\w-]+)/);
      return alias ? resolve(alias[1]) : raw;
    }
    return resolve;
  };
  const day = palette('light');
  const night = palette('dark');
  for (const key of ['av-agent-pane', 'av-agent-user-bg', 'av-agent-canvas', 'av-agent-hover',
    'av-agent-focus-border', 'av-agent-surface-elevated', 'dcc-viewport-bg', 'dcc-viewport-panel']) {
    expect(day(key), key).toBeTruthy();
    expect(night(key), key).toBeTruthy();
    expect(day(key), key).not.toEqual(night(key));
  }
  expect(day('av-agent-pane')).toBe(day('dcc-pane'));
  expect(day('dcc-viewport-bg')).toBe(day('dcc-sidebar'));
});

it('distinguishes a failed Spaces catalog from an empty one and supports retry', async () => {
  const list = vi.spyOn(artifacts, 'listMagpieArtifacts').mockRejectedValueOnce(new Error('offline')).mockResolvedValue([]);
  vi.spyOn(artifacts, 'listGatewayReviews').mockResolvedValue({ available: false, gateway_url: '', publications: [] });
  await act(async () => { view = create(h(MagpieArtifactSurface)); });
  const status = view.root.findByProps({ role: 'status' });
  await act(async () => { status.findByType('button').props.onClick(); });
  expect(list).toHaveBeenCalledTimes(2);
  expect(view.root.findAllByProps({ role: 'status' })).toHaveLength(0);
  expect(view.root.findAllByType('iframe')).toHaveLength(0);
});

it('recovers a missing live frame without waking a window or changing the pixels', async () => {
  const target = { id: 'test', kind: 'dcc-viewport' as const, dccApp: 'demo', dccPid: 711, title: 'Demo', fav: '', favBg: '' };
  const base = { dcc: 'demo', pid: 711, source: 'none', liveWindowFound: true };
  const src = 'data:image/png;base64,AAAA';
  const capture = vi.spyOn(cuemeshClient, 'getDccLiveFrame')
    .mockResolvedValueOnce({ ...base, ok: false })
    .mockResolvedValue({ ...base, ok: true, frameUrl: src });
  vi.spyOn(cuemeshClient, 'getDccLiveStreamUrl').mockReturnValue(null);
  const wake = vi.spyOn(cuemeshClient, 'wakeDccWindowBehind');
  await act(async () => { view = create(h(DccLiveViewportSurface, { tab: target })); });
  const retry = () => view.root.findByProps({ 'data-testid': 'viewport-retry' });
  await act(async () => { retry().props.onClick(); });
  expect(capture).toHaveBeenLastCalledWith('demo', 711, 1080);
  const image = view.root.findByProps({ 'data-testid': 'dcc-live-viewport-img' });
  expect(image.props.src).toBe(src);
  act(() => image.props.onError());
  expect(retry().props.disabled).not.toBe(true);
  expect(wake).not.toHaveBeenCalled();
});

it('keeps the agent HUD takeover action disabled without exact DCC-CUA authorization', async () => {
  const showToast = vi.fn();
  useWorkbenchStore.setState({
    showToast,
    threads: [{
      id: 'demo', agentId: 'demo', title: 'Demo', cuemeshSessionId: 'local',
      turns: [{
        id: 'turn', agentId: 'demo', userText: 'Inspect Demo', fileRefs: [], imageRefs: [],
        dccRefs: [], skillChips: [], thoughtText: '', thoughtDurationSec: '',
        steps: [{ id: 'step', text: 'Inspect Demo', status: 'running' }], steeredNotes: [],
        replyMarkdown: '', streaming: true, timestamp: '',
      }],
      eventCursor: 0, updatedAt: '', running: true,
    }],
  });
  vi.spyOn(cuemeshClient, 'getDccLiveFrame').mockResolvedValue({
    ok: true, dcc: 'demo', pid: 711, liveWindowFound: true, source: 'none',
    frameUrl: 'data:image/png;base64,AAAA',
  });
  vi.spyOn(cuemeshClient, 'getDccLiveStreamUrl').mockReturnValue(null);

  await act(async () => {
    view = create(h(DccLiveViewportSurface, {
      tab: { id: 'test', kind: 'dcc-viewport', dccApp: 'demo', dccPid: 711, title: 'Demo', fav: '', favBg: '' },
    }));
  });

  const takeover = view.root.findByProps({ 'data-testid': 'viewport-agent-hud-remote-control' });
  expect(takeover.props.disabled).toBe(true);
  expect(takeover.children).toContain('接管');
  await act(async () => takeover.props.onClick());
  expect(showToast).toHaveBeenCalledWith(expect.stringContaining('DCC-CUA'));
  expect(takeover.children).toContain('接管');
});

it('treats skipped running windows as shared hosts when a GUI MCP instance has no PID', async () => {
  useWorkbenchStore.setState({
    instances: [{
      id: 'maya-no-pid', name: 'Maya', dccApp: 'maya', version: '2025',
      scene: 'scene.ma', protocol: 'mcp', port: '8080', instanceType: 'gui',
      online: true, nodes: [], loadedSkills: [],
    }],
    runningDccWindows: [{ dccApp: 'maya', pid: 410, title: 'Maya 2025', iconic: false }],
    activeBuddyDispatches: {
      appOnly: {
        sessionId: 'local', toolId: 'tool', toolName: 'inspect_scene', toolKind: 'mcp',
        role: 'rig', dccApp: 'maya', skin: 'fold', gesture: 'run', label: 'Inspect scene',
        status: 'running', startedAt: 1, updatedAt: 2,
      },
    },
  });
  vi.spyOn(cuemeshClient, 'getDccLiveFrame').mockResolvedValue({
    ok: true, dcc: 'maya', pid: 410, liveWindowFound: true, source: 'none',
    frameUrl: 'data:image/png;base64,AAAA',
  });
  vi.spyOn(cuemeshClient, 'getDccLiveStreamUrl').mockReturnValue(null);

  await act(async () => {
    view = create(h(DccLiveViewportSurface, {
      tab: { id: 'maya-tab', kind: 'dcc-viewport', dccApp: 'maya', dccPid: 410, title: 'Maya', fav: '', favBg: '' },
    }));
  });
  expect(view.root.findAllByProps({ 'data-testid': 'viewport-buddy-overlay' })).toHaveLength(0);

  act(() => { useWorkbenchStore.setState({ runningDccWindows: [] }); });
  expect(view.root.findAllByProps({ 'data-testid': 'viewport-buddy-overlay' })).toHaveLength(1);
});

it('clears stale frame PID and stream URL when switching to an unpinned target', async () => {
  useWorkbenchStore.setState({
    runningDccWindows: [
      { dccApp: 'maya', pid: 410, title: 'Maya A', iconic: false },
      { dccApp: 'maya', pid: 411, title: 'Maya B', iconic: false },
    ],
  });
  useBuddyStore.setState({
    sessions: [{
      session: 'maya-410', role: 'rig', label: 'Rig 410', dcc_type: 'maya',
      status: 'busy', detail: 'Working', target: { app: 'maya', pid: 410 },
      spawned_at_ms: 1, updated_at_ms: 2,
    }],
  });
  const src = 'data:image/png;base64,AAAA';
  let rejectUnpinned!: (err: Error) => void;
  const capture = vi.spyOn(cuemeshClient, 'getDccLiveFrame')
    .mockResolvedValueOnce({
      ok: true, dcc: 'maya', pid: 410, liveWindowFound: true, source: 'none', frameUrl: src,
    })
    .mockRejectedValueOnce(new Error('transient'))
    .mockImplementationOnce(() => new Promise((_, reject) => { rejectUnpinned = reject; }));
  const streamUrl = vi.spyOn(cuemeshClient, 'getDccLiveStreamUrl').mockReturnValue(null);

  const pinnedTab = {
    id: 'maya-tab', kind: 'dcc-viewport' as const, dccApp: 'maya', dccPid: 410,
    title: 'Maya', fav: '', favBg: '',
  };
  await act(async () => {
    view = create(h(DccLiveViewportSurface, { tab: pinnedTab }));
  });
  expect(view.root.findAllByProps({ 'data-testid': 'viewport-buddy-overlay' })).toHaveLength(1);
  expect(view.root.findByProps({ 'data-testid': 'dcc-live-viewport-img' }).props.src).toBe(src);
  expect(streamUrl).toHaveBeenLastCalledWith('maya', 410, expect.any(Number));

  // Same-target refresh failure must keep the current valid frame and overlay.
  const pollCallback = vi.mocked(window.setTimeout).mock.calls.at(-1)?.[0] as (() => void) | undefined;
  expect(pollCallback).toBeTypeOf('function');
  await act(async () => {
    pollCallback?.();
  });
  expect(capture).toHaveBeenNthCalledWith(2, 'maya', 410, 1080);
  expect(view.root.findByProps({ 'data-testid': 'dcc-live-viewport-img' }).props.src).toBe(src);
  expect(view.root.findAllByProps({ 'data-testid': 'viewport-buddy-overlay' })).toHaveLength(1);

  // Switching to dccPid: undefined must immediately drop the previous frame PID while pending.
  streamUrl.mockClear();
  await act(async () => {
    view.update(h(DccLiveViewportSurface, { tab: { ...pinnedTab, dccPid: undefined } }));
  });
  expect(capture).toHaveBeenNthCalledWith(3, 'maya', null, 1080);
  expect(view.root.findAllByProps({ 'data-testid': 'viewport-buddy-overlay' })).toHaveLength(0);
  expect(view.root.findAllByProps({ 'data-testid': 'dcc-live-viewport-img' })).toHaveLength(0);
  expect(streamUrl).toHaveBeenLastCalledWith('maya', null, expect.any(Number));

  // A failed unpinned frame request must not resurrect the retired PID.
  await act(async () => {
    rejectUnpinned(new Error('offline'));
  });
  expect(view.root.findAllByProps({ 'data-testid': 'viewport-buddy-overlay' })).toHaveLength(0);
  expect(view.root.findAllByProps({ 'data-testid': 'dcc-live-viewport-img' })).toHaveLength(0);
  expect(streamUrl).not.toHaveBeenCalledWith('maya', 410, expect.any(Number));
});
