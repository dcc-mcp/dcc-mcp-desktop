import { act, createElement } from 'react';
import { create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import { useLiveCallStore } from '../../stores/useLiveCallStore';
import {
  pushClientSurfaceActionResult,
  pushClientSurfaceState,
  subscribeClientSurfaceActions,
} from '../../api/surfaceBridgeClient';
import {
  INTERFACE_ACTION_CATALOG_VERSION,
} from '../../lib/interfaceActionCatalog';
import MainWorkbench from './MainWorkbench';
import { readWorkbenchPanels } from './workbenchPanels';
import { cuemeshClient } from '../../api/cuemeshClient';
import type { ClientSurfaceActionEvent } from '../../api/surfaceBridgeClient';
import type { WorkbenchThread } from '../../types/workbench';

vi.mock('../../api/surfaceBridgeClient', () => ({
  pushClientSurfaceState: vi.fn(async () => true),
  pushClientSurfaceActionResult: vi.fn(async () => true),
  subscribeClientSurfaceActions: vi.fn(() => () => {}),
}));
vi.mock('../../api/cuemeshNextClient', () => ({
  getNeedsYouInbox: vi.fn(async () => ({
    total: 0,
    counts: { approvals: 0, tracker_attention: 0, failed_runs: 0 },
    items: [],
  })),
}));
vi.mock('../../api/workbenchCommands', () => ({
  discoverLiveDccs: async () => [],
  emitBuddyEvent: async () => {},
  isTauriRuntime: () => false,
  scanDccInstallations: async () => [],
  subscribeBuddyEvents: async () => () => {},
  subscribeCloseRequestedEvents: async () => () => {},
  subscribeMainRouteEvents: async () => () => {},
}));
vi.mock('../../api/artifactsClient', () => ({ subscribeArtifactWorkspaceEvents: () => () => {} }));
vi.mock('../../services/desktopUpdater', () => ({
  startDesktopAutoUpdateDaemon: () => {},
  consumePostUpdateHandoff: async () => null,
  useDesktopUpdaterStore: {
    getState: () => ({ updateModalOpen: false }),
  },
}));
vi.mock('../../components/shell/DesktopExitPrompt', () => ({
  useDesktopExitModalOpen: () => false,
  DesktopExitPromptModal: () => null,
}));
vi.mock('../../components/shell/AppLifecycleOverlay', () => ({ AppLifecycleOverlay: () => null }));
vi.mock('../../components/updater/UpdateReleaseModal', () => ({ UpdateReleaseModal: () => null }));
vi.mock('./CenterChatPane', () => ({ CenterChatPane: () => null }));
vi.mock('./RightMultiTabPane', () => ({ RightMultiTabPane: () => null }));
vi.mock('./FeedView', () => ({ FeedView: () => null }));
vi.mock('./WorkTrackersAndInboxView', () => ({ WorkTrackersAndInboxView: () => null }));
vi.mock('./InstanceSidebar', () => ({ InstanceSidebar: () => null }));
vi.mock('./MuseGoalsDrawer', () => ({ MuseGoalsDrawer: () => null }));
vi.mock('./PersonalMemoryView', () => ({ PersonalMemoryView: () => null }));
vi.mock('./RailSecondaryViews', () => ({ RailSecondaryView: () => null }));
vi.mock('./SpecialistAgentModals', () => ({
  AgentBotBindingDrawer: () => null,
  CreateSpecialistAgentModal: () => null,
}));
vi.mock('./TitlebarAndRail', () => ({ ActivityRail: () => null, CustomTitlebar: () => null }));
vi.mock('./WorkspaceFilePickerModal', () => ({ WorkspaceFilePickerModal: () => null }));
vi.mock('./WorkspaceModeSidebar', () => ({ WorkspaceModeSidebar: () => null }));
vi.mock('../pet/PetApp', () => ({ default: () => null }));

const initial = useWorkbenchStore.getState();
const initialCallState = useLiveCallStore.getState();
let view: ReturnType<typeof create>;
let storage: Map<string, string>;
let mediaListeners: Set<(ev: MediaQueryListEvent) => void>;
let prefersLight = false;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  storage = new Map();
  mediaListeners = new Set();
  prefersLight = false;
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => {
      storage.set(k, v);
    },
    removeItem: (k: string) => {
      storage.delete(k);
    },
  });
  vi.stubGlobal(
    'window',
    Object.assign(new EventTarget(), {
      innerWidth: 1360,
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
      navigator: { userAgent: 'test' },
      location: { search: '', hostname: 'localhost', pathname: '/' },
      matchMedia: () => ({
        get matches() {
          return prefersLight;
        },
        addEventListener: (_type: string, cb: (ev: MediaQueryListEvent) => void) => {
          mediaListeners.add(cb);
        },
        removeEventListener: (_type: string, cb: (ev: MediaQueryListEvent) => void) => {
          mediaListeners.delete(cb);
        },
      }),
    }),
  );
});

afterEach(() => {
  act(() => {
    view?.unmount();
  });
  useWorkbenchStore.setState(initial, true);
  useLiveCallStore.setState(initialCallState, true);
  vi.clearAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('MainWorkbench interface actions', () => {
  it('publishes only tab positions and kinds across session changes', async () => {
    const tabs = [
      { id: 'tab-file-private-id', kind: 'code' as const, title: 'private-code', fav: '', favBg: '',
        filePath: '/private-project/file.ts' },
      { id: 'private-media-id', kind: 'media' as const, title: 'private-media', fav: '', favBg: '',
        url: '/artifacts/private-shot.png', artifactId: 'private-artifact' },
    ];
    const sessions: WorkbenchThread[] = ['first', 'second'].map(id => ({
      id, cuemeshSessionId: id, agentId: 'lead', title: id, running: false, eventCursor: 0,
      updatedAt: new Date().toISOString(), historyLoaded: true, turns: [],
    }));
    useWorkbenchStore.setState({
      rightTabs: tabs, activeRightTabId: tabs[0].id, threads: sessions, activeThreadId: sessions[0].id,
      leadAgentId: 'lead', activeAgentId: 'lead', cuemeshOnline: true, bootstrapPhase: 'ready',
      liveRosterRevision: cuemeshClient.getConnectionRevision(),
      bootstrapEcosystem: vi.fn(), refreshNeedsYouCount: vi.fn(async () => {}),
    });
    act(() => { view = create(createElement(MainWorkbench)); });
    for (const [i, session] of sessions.entries()) {
      const ordered = i ? [...tabs].reverse() : tabs;
      act(() => { useWorkbenchStore.setState({ activeThreadId: session.id, rightTabs: ordered }); });
      await act(async () => { await vi.advanceTimersByTimeAsync(360); });
      const snapshot = vi.mocked(pushClientSurfaceState).mock.calls.at(-1)![0];
      expect(snapshot.activeSessionId).toBe(session.id);
      expect(snapshot.openTabs).toEqual(ordered.map(({ kind }, index) => ({
        id: 'slot-' + (index + 1), kind, title: kind,
      })));
      expect(useWorkbenchStore.getState().rightTabs).toEqual(ordered);
    }
    for (const [payload] of vi.mocked(pushClientSurfaceState).mock.calls) {
      expect(JSON.stringify(payload.openTabs)).not.toContain('private');
    }
  });

  it('distinguishes a dispatched tab from a rendered diagram and does not acknowledge invalid destinations', async () => {
    const openBrowserTab = vi.fn();
    const openFileInRightPane = vi.fn(async () => {});
    useWorkbenchStore.setState({
      cuemeshOnline: true, railView: 'home', bootstrapEcosystem: vi.fn(), refreshNeedsYouCount: vi.fn(async () => {}),
      openBrowserTab, openFileInRightPane,
    });
    act(() => { view = create(createElement(MainWorkbench)); });
    const dispatch = vi.mocked(subscribeClientSurfaceActions).mock.calls[0][0];
    const results = vi.mocked(pushClientSurfaceActionResult);
    const send = (seq: number, action: string, params: Record<string, unknown>) => {
      act(() => dispatch({ seq, action, id: 'check-' + seq, createdAt: new Date().toISOString(), params }));
    };
    for (const [i, url] of ['file:///example', 'https://[', 'https://user@localhost/'].entries()) {
      send(i + 1, 'open_url', { url });
      expect(results.mock.calls.at(-1)?.[0]).toMatchObject({ ok: false, error: 'invalid_url' });
    }
    expect(openBrowserTab).not.toHaveBeenCalled();
    send(4, 'open_file', { filePath: 'not-opened.md' });
    await act(async () => { await Promise.resolve(); });
    expect(results.mock.calls.at(-1)?.[0]).toMatchObject({ ok: false, error: 'file_not_opened' });
    send(5, 'open_report', { markdown: ['```mermaid', 'flowchart TD', 'A --> B', '```'].join('\n') });
    await act(async () => { await vi.advanceTimersByTimeAsync(1100); });
    expect(results.mock.calls.at(-1)?.[0]).toMatchObject({
      actionId: 'check-5', ok: false, error: 'not_rendered', result: { diagramRenderingVerified: false },
    });
    expect(results.mock.calls.filter(([payload]) => payload.actionId === 'check-5')).toHaveLength(1);
  });

  it('dispatches only a matching workspace request and drops a stale result after disconnect', async () => {
    const thread: WorkbenchThread = {
      id: 'local-thread', cuemeshSessionId: 'service-session', agentId: 'lead', title: 'Test',
      running: false, eventCursor: 0, updatedAt: new Date().toISOString(), historyLoaded: true, turns: [],
    };
    useWorkbenchStore.setState({
      activeThreadId: thread.id, threads: [thread], leadAgentId: thread.agentId, activeAgentId: thread.agentId,
      bootstrapPhase: 'ready', cuemeshOnline: true, liveRosterRevision: cuemeshClient.getConnectionRevision(),
      bootstrapEcosystem: vi.fn(), refreshNeedsYouCount: vi.fn(async () => {}),
    });
    act(() => { view = create(createElement(MainWorkbench)); });
    await act(async () => { await vi.advanceTimersByTimeAsync(360); });
    const client = vi.mocked(pushClientSurfaceState).mock.calls.at(-1)![0];
    expect(client.activeSessionId).toBe('service-session');
    expect(client.supportedActions).not.toContain('query_library');
    expect(client.actionCatalog?.find(entry => entry.id === 'query_library')).toMatchObject({
      callable: true, currentlyAvailable: false, unavailableReason: 'targeted_dispatch_unavailable',
    });
    expect(client.supportedActions).not.toContain('manage_sidebar');
    const [dispatch, options] = vi.mocked(subscribeClientSurfaceActions).mock.calls[0];
    expect(options?.clientId).toBe(client.clientId);
    const channel = new AbortController();
    const source = { signal: channel.signal, isCurrent: () => !channel.signal.aborted };
    act(() => options?.onBinding?.(source));
    await act(async () => { await vi.advanceTimersByTimeAsync(360); });
    const targeted = vi.mocked(pushClientSurfaceState).mock.calls.at(-1)!;
    expect(targeted[1]).toBe(source);
    expect(targeted[0].supportedActions).toContain('query_library');
    const response = vi.mocked(pushClientSurfaceActionResult);
    const event: ClientSurfaceActionEvent = {
      seq: 1, id: 'scoped', action: 'query_library', params: { account: 'other' },
      targetClientId: client.clientId, sessionId: thread.cuemeshSessionId, agentId: thread.agentId,
      createdAt: new Date().toISOString(),
    };
    act(() => dispatch({ ...event, targetClientId: 'other-client' }));
    expect(response).not.toHaveBeenCalled();
    await act(async () => { dispatch(event); await vi.dynamicImportSettled(); });
    expect(response.mock.calls.at(-1)?.[0]).toEqual({
      seq: 1, actionId: 'scoped', action: 'query_library', ok: false, error: 'invalid_params',
    });
    act(() => dispatch({ ...event, seq: 2, sessionId: 'other-session' }));
    expect(response.mock.calls.at(-1)?.[0].error).toBe('denied');
    act(() => dispatch({ ...event, seq: 3, action: 'navigate_view', params: { view: 'collaboration' } }));
    expect(useWorkbenchStore.getState().railView).toBe('work');
    act(() => dispatch({ ...event, seq: 4, action: 'navigate_view', params: { view: 'invalid' } }));
    expect(useWorkbenchStore.getState().railView).toBe('work');
    expect(response.mock.calls.at(-1)?.[0].error).toBe('invalid_view');
    act(() => options?.onConnected?.({ instanceReset: true, reconnected: true }));
    act(() => dispatch({ ...event, action: 'navigate_view', params: { view: 'library' } }));
    expect(useWorkbenchStore.getState().railView).toBe('files');
    response.mockClear();
    const stream = new AbortController();
    await act(async () => {
      dispatch({ ...event, seq: 2 }, { isCurrent: () => !stream.signal.aborted, signal: stream.signal });
      stream.abort();
      await vi.dynamicImportSettled();
    });
    expect(response).not.toHaveBeenCalled();
    act(() => { channel.abort(); options?.onBinding?.(null); });
    await act(async () => { await vi.advanceTimersByTimeAsync(360); });
    expect(vi.mocked(pushClientSurfaceState).mock.calls.at(-1)![0].supportedActions).not.toContain('query_library');
  });

  it('does not report a saved preference when profile storage refuses the write', async () => {
    useWorkbenchStore.setState({
      cuemeshOnline: true, bootstrapEcosystem: vi.fn(), refreshNeedsYouCount: vi.fn(async () => {}),
    });
    act(() => { view = create(createElement(MainWorkbench)); });
    const dispatch = vi.mocked(subscribeClientSurfaceActions).mock.calls[0][0];
    localStorage.setItem = () => { throw new Error('Storage unavailable'); };
    act(() => dispatch({
      seq: 1, id: 'quota', action: 'set_appearance', params: { theme: 'light' }, createdAt: new Date().toISOString(),
    }));
    expect(vi.mocked(pushClientSurfaceActionResult).mock.calls.at(-1)?.[0]).toMatchObject({
      ok: false, error: 'theme_persistence_failed', result: { effectiveTheme: 'light', saved: false },
    });
  });

  it('publishes versioned action catalog and handles appearance read/set/system changes', async () => {
    useWorkbenchStore.setState({
      cuemeshOnline: true,
      railView: 'home',
      bootstrapEcosystem: vi.fn(),
      refreshNeedsYouCount: vi.fn(async () => {}),
    });

    act(() => {
      view = create(createElement(MainWorkbench));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(360);
    });

    const snapshot = vi.mocked(pushClientSurfaceState).mock.calls.at(-1)?.[0];
    expect(snapshot?.actionCatalogVersion).toBe(INTERFACE_ACTION_CATALOG_VERSION);
    expect(snapshot?.supportedActions).toEqual(snapshot?.actionCatalog
      ?.filter(entry => entry.callable && entry.currentlyAvailable).map(entry => entry.id));
    expect(snapshot?.supportedActions).not.toContain('query_library');
    expect(snapshot?.actionCatalog?.length).toBeGreaterThan(0);

    const onAction = vi.mocked(subscribeClientSurfaceActions).mock.calls[0]?.[0];
    expect(onAction).toBeTypeOf('function');

    // Invalid theme rejected cleanly without mutating state.
    act(() => {
      onAction!({
        seq: 1,
        id: 'act_bad_theme',
        action: 'set_appearance',
        createdAt: new Date().toISOString(),
        params: { theme: 'neon' },
      });
    });
    expect(vi.mocked(pushClientSurfaceActionResult).mock.calls.at(-1)?.[0]).toMatchObject({
      actionId: 'act_bad_theme',
      ok: false,
      error: 'invalid_theme_preference',
    });

    // Switch to system while OS prefers light.
    prefersLight = true;
    act(() => {
      onAction!({
        seq: 2,
        id: 'act_sys_theme',
        action: 'set_appearance',
        createdAt: new Date().toISOString(),
        params: { theme: 'system' },
      });
    });
    expect(vi.mocked(pushClientSurfaceActionResult).mock.calls.at(-1)?.[0]).toMatchObject({
      actionId: 'act_sys_theme',
      ok: true,
      result: { preference: 'system', effectiveTheme: 'light', source: 'system' },
    });

    // OS changes to dark while preference remains system.
    act(() => {
      for (const listener of mediaListeners) {
        listener({ matches: false } as MediaQueryListEvent);
      }
    });
    expect(useWorkbenchStore.getState().themePreference).toBe('system');
    expect(useWorkbenchStore.getState().theme).toBe('dark');

    // Readback reports persisted preference and updated effective theme.
    act(() => {
      onAction!({
        seq: 3,
        id: 'act_get_theme',
        action: 'get_appearance',
        createdAt: new Date().toISOString(),
        params: {},
      });
    });
    expect(vi.mocked(pushClientSurfaceActionResult).mock.calls.at(-1)?.[0]).toMatchObject({
      actionId: 'act_get_theme',
      ok: true,
      result: { preference: 'system', effectiveTheme: 'dark', source: 'system' },
    });

    // Stale seq must be ignored.
    act(() => {
      onAction!({
        seq: 2,
        id: 'act_stale',
        action: 'set_appearance',
        createdAt: new Date().toISOString(),
        params: { theme: 'light' },
      });
    });
    expect(useWorkbenchStore.getState().theme).toBe('dark');
  });

  it('waits for the committed layout after an async stream message and accepts an omitted toggle', async () => {
    useWorkbenchStore.setState({
      cuemeshOnline: true, railView: 'home', sidebarCollapsed: false, rightPaneCollapsed: false,
      rightTabs: [{ id: 'review', fav: 'R', favBg: '#222', title: 'Review', kind: 'report', markdown: '# Test' }],
      activeRightTabId: 'review', bootstrapEcosystem: vi.fn(), refreshNeedsYouCount: vi.fn(async () => {}),
    });
    act(() => { view = create(createElement(MainWorkbench)); });
    const dispatch = vi.mocked(subscribeClientSurfaceActions).mock.calls[0][0];
    const send = async (seq: number, action: string, params: Record<string, unknown>) => {
      await act(async () => {
        await Promise.resolve();
        dispatch({ seq, id: 'event-' + seq, action, createdAt: new Date().toISOString(), params });
        await Promise.resolve();
      });
      return vi.mocked(pushClientSurfaceActionResult).mock.calls.find(([item]) => item.seq === seq)?.[0];
    };
    expect(await send(1, 'collapse_side_panels', { left: true, right: true })).toMatchObject({
      ok: true, result: { leftCollapsed: true, rightCollapsed: true, partialFailure: false },
    });
    // CueMesh represents a toggle without a requested open state as a null field.
    expect(await send(2, 'toggle_right_pane', { open: null })).toMatchObject({
      ok: true, result: { rightCollapsed: false },
    });
    expect(await send(3, 'toggle_right_pane', { open: 'false' })).toMatchObject({
      ok: false, error: 'invalid_params',
    });
    expect(readWorkbenchPanels()?.rightPaneCollapsed).toBe(false);
  });

  it('collapses both side panels idempotently without closing tabs or interrupting a live call', async () => {
    useLiveCallStore.setState({ phase: 'live' });
    useWorkbenchStore.setState({
      cuemeshOnline: true,
      railView: 'home',
      sidebarCollapsed: false,
      rightPaneCollapsed: false,
      rightTabs: [
        { id: 'tab-report-1', fav: 'R', favBg: '#222', title: 'Report', kind: 'report', markdown: '# Hi' },
      ],
      activeRightTabId: 'tab-report-1',
      bootstrapEcosystem: vi.fn(),
      refreshNeedsYouCount: vi.fn(async () => {}),
    });

    act(() => {
      view = create(createElement(MainWorkbench));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(360);
    });

    const onAction = vi.mocked(subscribeClientSurfaceActions).mock.calls[0]?.[0];

    for (const seq of [1, 2]) {
      act(() => {
        onAction!({
          seq,
          id: `act_collapse_${seq}`,
          action: 'collapse_side_panels',
          createdAt: new Date().toISOString(),
          params: {},
        });
      });
      await act(async () => { await Promise.resolve(); });
      const st = useWorkbenchStore.getState();
      expect(readWorkbenchPanels()?.sidebarCollapsed).toBe(true);
      expect(st.rightPaneCollapsed).toBe(true);
      expect(st.rightTabs).toHaveLength(1);
      expect(st.rightTabs[0]?.id).toBe('tab-report-1');
      expect(useLiveCallStore.getState().phase).toBe('live');
      expect(vi.mocked(pushClientSurfaceActionResult).mock.calls.at(-1)?.[0]).toMatchObject({
        actionId: `act_collapse_${seq}`,
        ok: true,
        result: {
          leftCollapsed: true,
          rightCollapsed: true,
          partialFailure: false,
          tabsPreserved: true,
          liveCallPreserved: true,
        },
      });
    }

    // Disconnected client ignores actions.
    useWorkbenchStore.setState({ cuemeshOnline: false, sidebarCollapsed: false });
    act(() => {
      onAction!({
        seq: 3,
        id: 'act_offline',
        action: 'collapse_side_panels',
        createdAt: new Date().toISOString(),
        params: {},
      });
    });
    expect(useWorkbenchStore.getState().sidebarCollapsed).toBe(false);
  });

  it('reports partial failure when one side panel fails to collapse', async () => {
    const update = useWorkbenchStore.getState().updateLayoutOverride;
    useWorkbenchStore.setState({
      cuemeshOnline: true,
      railView: 'home',
      sidebarCollapsed: false,
      rightPaneCollapsed: false,
      rightTabs: [{ id: 'report', kind: 'report', title: 'Report', fav: 'R', favBg: '', markdown: '# Test' }],
      activeRightTabId: 'report',
      updateLayoutOverride: patch => {
        const { defaultRightPaneOpen: _locked, ...rest } = patch;
        update(rest);
      },
      bootstrapEcosystem: vi.fn(),
      refreshNeedsYouCount: vi.fn(async () => {}),
    });

    act(() => {
      view = create(createElement(MainWorkbench));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(360);
    });

    const onAction = vi.mocked(subscribeClientSurfaceActions).mock.calls[0]?.[0];
    act(() => {
      onAction!({
        seq: 1,
        id: 'act_partial',
        action: 'collapse_side_panels',
        createdAt: new Date().toISOString(),
        params: {},
      });
    });

    await act(async () => { await Promise.resolve(); });
    expect(vi.mocked(pushClientSurfaceActionResult).mock.calls.at(-1)?.[0]).toMatchObject({
      actionId: 'act_partial',
      ok: false,
      result: {
        leftCollapsed: true,
        rightCollapsed: false,
        leftOk: true,
        rightOk: false,
        partialFailure: true,
      },
    });

  });

  it('resets lastHandledSeq on instanceReset while preserving it across ordinary reconnects', async () => {
    useWorkbenchStore.setState({
      cuemeshOnline: true,
      railView: 'home',
      bootstrapEcosystem: vi.fn(),
      refreshNeedsYouCount: vi.fn(async () => {}),
    });

    act(() => {
      view = create(createElement(MainWorkbench));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(360);
    });

    const onAction = vi.mocked(subscribeClientSurfaceActions).mock.calls[0]?.[0];
    const options = vi.mocked(subscribeClientSurfaceActions).mock.calls[0]?.[1];

    act(() => {
      onAction!({
        seq: 10,
        id: 'act_10',
        action: 'navigate_view',
        createdAt: new Date().toISOString(),
        params: { view: 'feed' },
      });
    });
    expect(useWorkbenchStore.getState().railView).toBe('feed');

    // Ordinary reconnect must still ignore stale seq <= 10.
    act(() => {
      options?.onConnected?.({ reconnected: true, instanceReset: false });
      onAction!({
        seq: 1,
        id: 'act_stale',
        action: 'navigate_view',
        createdAt: new Date().toISOString(),
        params: { view: 'settings' },
      });
    });
    expect(useWorkbenchStore.getState().railView).toBe('feed');

    // Server instance reset must allow seq 1 from the new instance.
    act(() => {
      options?.onConnected?.({ reconnected: true, instanceReset: true });
      onAction!({
        seq: 1,
        id: 'act_new_instance',
        action: 'navigate_view',
        createdAt: new Date().toISOString(),
        params: { view: 'settings' },
      });
    });
    expect(useWorkbenchStore.getState().railView).toBe('settings');
  });

  it('retries failed action result delivery with bounded backoff', async () => {
    vi.mocked(pushClientSurfaceActionResult)
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);

    useWorkbenchStore.setState({
      cuemeshOnline: true,
      railView: 'home',
      bootstrapEcosystem: vi.fn(),
      refreshNeedsYouCount: vi.fn(async () => {}),
    });

    act(() => {
      view = create(createElement(MainWorkbench));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(360);
    });

    const onAction = vi.mocked(subscribeClientSurfaceActions).mock.calls[0]?.[0];
    act(() => {
      onAction!({
        seq: 1,
        id: 'act_retry',
        action: 'get_appearance',
        createdAt: new Date().toISOString(),
        params: {},
      });
    });

    expect(pushClientSurfaceActionResult).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    expect(pushClientSurfaceActionResult).toHaveBeenCalledTimes(2);
    expect(vi.mocked(pushClientSurfaceActionResult).mock.calls[1]?.[0]).toMatchObject({
      actionId: 'act_retry',
      seq: 1,
      ok: true,
    });
  });

  it('logs a warning when action result delivery exhausts retries', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.mocked(pushClientSurfaceActionResult).mockResolvedValue(false);

    useWorkbenchStore.setState({
      cuemeshOnline: true,
      railView: 'home',
      bootstrapEcosystem: vi.fn(),
      refreshNeedsYouCount: vi.fn(async () => {}),
    });

    act(() => {
      view = create(createElement(MainWorkbench));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(360);
    });

    const onAction = vi.mocked(subscribeClientSurfaceActions).mock.calls[0]?.[0];
    act(() => {
      onAction!({
        seq: 1,
        id: 'act_exhaust',
        action: 'get_appearance',
        createdAt: new Date().toISOString(),
        params: {},
      });
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000);
    });

    expect(pushClientSurfaceActionResult).toHaveBeenCalledTimes(4);
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('act_exhaust'),
    );

    vi.mocked(pushClientSurfaceActionResult).mockReset();
    vi.mocked(pushClientSurfaceActionResult).mockRejectedValue(new Error('network_down'));
    act(() => {
      onAction!({
        seq: 2,
        id: 'act_throw',
        action: 'get_appearance',
        createdAt: new Date().toISOString(),
        params: {},
      });
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000);
    });

    expect(pushClientSurfaceActionResult).toHaveBeenCalledTimes(4);
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('act_throw'),
      expect.any(Error),
    );
    warnSpy.mockRestore();
  });

  it('reports actual mobile collapsed state and propagates appearance persistence failures', async () => {
    Object.assign(window, { innerWidth: 390 });
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: () => {
        throw new Error('quota_exceeded');
      },
      removeItem: (k: string) => {
        storage.delete(k);
      },
    });
    useWorkbenchStore.setState({
      cuemeshOnline: true,
      railView: 'home',
      bootstrapEcosystem: vi.fn(),
      refreshNeedsYouCount: vi.fn(async () => {}),
    });

    act(() => {
      view = create(createElement(MainWorkbench));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(360);
    });

    const onAction = vi.mocked(subscribeClientSurfaceActions).mock.calls[0]?.[0];
    // Mobile thread drawer starts closed; passing left:false means unchanged, so it must stay reported as collapsed.
    act(() => {
      onAction!({
        seq: 1,
        id: 'act_mobile_collapse',
        action: 'collapse_side_panels',
        createdAt: new Date().toISOString(),
        params: { left: false, right: true },
      });
    });
    await act(async () => { await Promise.resolve(); });
    expect(vi.mocked(pushClientSurfaceActionResult).mock.calls.at(-1)?.[0]).toMatchObject({
      actionId: 'act_mobile_collapse',
      ok: true,
      result: {
        leftCollapsed: true,
        rightCollapsed: true,
        mobile: true,
      },
    });

    // Persistence failure must report ok: false with theme_persistence_failed.
    act(() => {
      onAction!({
        seq: 2,
        id: 'act_persist_fail',
        action: 'set_appearance',
        createdAt: new Date().toISOString(),
        params: { theme: 'system' },
      });
    });
    expect(vi.mocked(pushClientSurfaceActionResult).mock.calls.at(-1)?.[0]).toMatchObject({
      actionId: 'act_persist_fail',
      ok: false,
      error: 'theme_persistence_failed',
      result: {
        preference: 'system',
        saved: false,
      },
    });
  });

  it('prevents a queued setTheme animation frame from overwriting a newer setThemePreference', () => {
    const rafCallbacks: FrameRequestCallback[] = [];
    Object.assign(window, {
      requestAnimationFrame: (cb: FrameRequestCallback) => {
        rafCallbacks.push(cb);
        return rafCallbacks.length;
      },
      cancelAnimationFrame: (id: number) => {
        rafCallbacks[id - 1] = () => {};
      },
    });
    prefersLight = true;

    useWorkbenchStore.getState().setTheme('dark');
    useWorkbenchStore.getState().setThemePreference('system');
    for (const cb of rafCallbacks) {
      cb(0);
    }

    expect(useWorkbenchStore.getState().getAppearanceState()).toEqual({
      preference: 'system',
      effectiveTheme: 'light',
      source: 'system',
    });
  });

  it('reports action receipts for all other callable Surface Bridge actions', async () => {
    const openBrowserTab = vi.fn(() => {
      useWorkbenchStore.setState({ activeRightTabId: 'tab-browser-1' });
    });
    const openFileInRightPane = vi.fn(async () => {
      useWorkbenchStore.setState({ activeRightTabId: 'tab-file-1' });
    });
    const openReportTab = vi.fn(() => {
      useWorkbenchStore.setState({ activeRightTabId: 'tab-report-1' });
    });
    const openArtifactTab = vi.fn(() => {
      useWorkbenchStore.setState({ activeRightTabId: 'tab-art-1' });
    });
    const openSessionTab = vi.fn(() => {
      useWorkbenchStore.setState({ activeRightTabId: 'tab-sess-1' });
    });
    const loadFeed = vi.fn(async () => {});
    const refreshFeedWithPrompt = vi.fn(async () => {});

    useWorkbenchStore.setState({
      cuemeshOnline: true,
      railView: 'home',
      sidebarCollapsed: false,
      rightPaneCollapsed: false,
      openBrowserTab,
      openFileInRightPane,
      openReportTab,
      openArtifactTab,
      openSessionTab,
      loadFeed,
      refreshFeedWithPrompt,
      bootstrapEcosystem: vi.fn(),
      refreshNeedsYouCount: vi.fn(async () => {}),
    });

    act(() => {
      view = create(createElement(MainWorkbench));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(360);
    });

    const onAction = vi.mocked(subscribeClientSurfaceActions).mock.calls[0]?.[0];
    const now = new Date().toISOString();

    const cases: Array<{ seq: number; id: string; action: string; params: Record<string, unknown> }> = [
      { seq: 1, id: 'r_url_miss', action: 'open_url', params: {} },
      { seq: 2, id: 'r_url_ok', action: 'open_url', params: { url: 'https://example.org', title: 'Docs' } },
      { seq: 3, id: 'r_file_miss', action: 'open_file', params: {} },
      { seq: 4, id: 'r_file_ok', action: 'open_file', params: { filePath: 'README.md' } },
      { seq: 5, id: 'r_report_miss', action: 'open_report', params: {} },
      { seq: 6, id: 'r_report_ok', action: 'open_report', params: { markdown: '# Hi', title: 'R' } },
      { seq: 7, id: 'r_art_ok', action: 'open_artifact', params: { artifactId: 'a1' } },
      { seq: 8, id: 'r_sess_miss', action: 'open_session_tab', params: {} },
      { seq: 9, id: 'r_sess_ok', action: 'open_session_tab', params: { session_id: 's1' } },
      { seq: 10, id: 'r_nav_miss', action: 'navigate_view', params: {} },
      { seq: 11, id: 'r_nav_ok', action: 'navigate_view', params: { view: 'feed' } },
      { seq: 12, id: 'r_right', action: 'toggle_right_pane', params: { open: false } },
      { seq: 13, id: 'r_left', action: 'toggle_sidebar', params: { open: false } },
      { seq: 14, id: 'r_mode_bad', action: 'switch_workspace_mode', params: { mode: 'unknown_mode' } },
      { seq: 15, id: 'r_mode_ok', action: 'switch_workspace_mode', params: { mode: 'studio' } },
      { seq: 16, id: 'r_feed_ok', action: 'refresh_feed', params: {} },
    ];

    for (const c of cases) {
      act(() => {
        onAction!({ ...c, createdAt: now });
      });
      await act(async () => {
        await Promise.resolve();
      });
    }

    const results = new Map(
      vi.mocked(pushClientSurfaceActionResult).mock.calls.map(([payload]) => [payload.actionId, payload]),
    );
    expect(results.get('r_url_miss')).toMatchObject({ ok: false, error: 'missing_url' });
    expect(results.get('r_url_ok')).toMatchObject({ ok: true, result: { tabId: 'tab-browser-1', rightPaneCollapsed: false } });
    expect(results.get('r_file_miss')).toMatchObject({ ok: false, error: 'missing_file_path' });
    expect(results.get('r_file_ok')).toMatchObject({ ok: true, result: { tabId: 'tab-file-1', filePath: 'README.md' } });
    expect(results.get('r_report_miss')).toMatchObject({ ok: false, error: 'missing_markdown' });
    expect(results.get('r_report_ok')).toMatchObject({ ok: true, result: { tabId: 'tab-report-1', diagramRenderingVerified: false } });
    expect(results.get('r_art_ok')).toMatchObject({ ok: true, result: { tabId: 'tab-art-1', artifactId: 'a1' } });
    expect(results.get('r_sess_miss')).toMatchObject({ ok: false, error: 'missing_session_id' });
    expect(results.get('r_sess_ok')).toMatchObject({ ok: true, result: { tabId: 'tab-sess-1', sessionId: 's1' } });
    expect(results.get('r_nav_miss')).toMatchObject({ ok: false, error: 'missing_view' });
    expect(results.get('r_nav_ok')).toMatchObject({ ok: true, result: { view: 'feed' } });
    expect(results.get('r_right')).toMatchObject({ ok: true, result: { rightPaneCollapsed: true } });
    expect(results.get('r_left')).toMatchObject({ ok: true, result: { sidebarCollapsed: true } });
    expect(results.get('r_mode_bad')).toMatchObject({ ok: false, error: 'invalid_workspace_mode' });
    expect(results.get('r_mode_ok')).toMatchObject({ ok: true });
    expect(results.get('r_feed_ok')).toMatchObject({ ok: true, result: { refreshed: true, query: null } });
  });
});
