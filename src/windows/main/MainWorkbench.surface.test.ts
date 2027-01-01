import { act, createElement } from 'react';
import { create } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import {
  pushClientSurfaceActionResult,
  pushClientSurfaceState,
  subscribeClientSurfaceActions,
} from '../../api/surfaceBridgeClient';
import { cuemeshClient } from '../../api/cuemeshClient';
import MainWorkbench from './MainWorkbench';
import { MobileBottomNav } from '../../components/mobile/MobileBottomNav';
import { buildAppContractSnapshot } from '../../lib/appContract';
import { readWorkbenchPanels, setWorkbenchPanels, useWorkbenchPanels, type WorkbenchPanels } from './workbenchPanels';
import { CenterChatPane } from './CenterChatPane';
import { RightMultiTabPane } from './RightMultiTabPane';
import type { ChatLayout } from './useChatLayout';
import type { WorkbenchThread } from '../../types/workbench';

const { subscribeCompletions } = vi.hoisted(() => ({ subscribeCompletions: vi.fn(() => () => {}) }));
vi.mock('../../api/surfaceBridgeClient', () => ({
  pushClientSurfaceActionResult: vi.fn(async () => true),
  pushClientSurfaceState: vi.fn(async () => true),
  subscribeClientActionCompletions: subscribeCompletions,
  subscribeClientSurfaceActions: vi.fn(() => () => {}),
}));
vi.mock('../../api/workbenchCommands', () => ({
  emitBuddyEvent: async () => {},
  isTauriRuntime: () => false,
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
  useDesktopExitModalOpen: () => false, DesktopExitPromptModal: () => null,
}));
vi.mock('../../components/shell/AppLifecycleOverlay', () => ({ AppLifecycleOverlay: () => null }));
vi.mock('../../components/updater/UpdateReleaseModal', () => ({ UpdateReleaseModal: () => null }));
vi.mock('./CenterChatPane', () => ({ CenterChatPane: () => null }));
vi.mock('./RightMultiTabPane', () => ({ RightMultiTabPane: () => null }));
vi.mock('./FeedView', () => ({ FeedView: () => null }));
vi.mock('./InstanceSidebar', () => ({ InstanceSidebar: () => null }));
vi.mock('./MuseGoalsDrawer', () => ({ MuseGoalsDrawer: () => null }));
vi.mock('./PersonalMemoryView', () => ({ PersonalMemoryView: () => null }));
vi.mock('./RailSecondaryViews', () => ({ RailSecondaryView: () => null }));
vi.mock('./SpecialistAgentModals', () => ({ AgentBotBindingDrawer: () => null, CreateSpecialistAgentModal: () => null }));
vi.mock('./TitlebarAndRail', () => ({ ActivityRail: () => null, CustomTitlebar: () => null }));
vi.mock('./WorkspaceFilePickerModal', () => ({ WorkspaceFilePickerModal: () => null }));
vi.mock('./WorkspaceModeSidebar', () => ({ WorkspaceModeSidebar: () => null }));
vi.mock('../pet/PetApp', () => ({ default: () => null }));

const initial = useWorkbenchStore.getState();
const existing: WorkbenchThread = {
  id: 'session', cuemeshSessionId: 'session', agentId: 'lead', title: 'Scene review',
  turns: [], historyLoaded: false, eventCursor: 2, running: false, updatedAt: '',
};
let view: ReturnType<typeof create>;
const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(351); });
const last = () => vi.mocked(pushClientSurfaceState).mock.calls.at(-1)?.[0].sidebarCollapsed;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} });
  vi.stubGlobal('window', Object.assign(new EventTarget(), {
    innerWidth: 390, setTimeout, clearTimeout, navigator: { userAgent: 'test' },
    location: { search: '', hostname: 'localhost', pathname: '/' },
  }));
});
afterEach(() => {
  act(() => { view?.unmount(); });
  useWorkbenchStore.setState(initial, true);
  vi.clearAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('uses the new viewport when navigation beats the pending resize event', () => {
  window.innerWidth = 1080;
  useWorkbenchStore.setState({
    railView: 'settings', sidebarCollapsed: false, rightPaneCollapsed: true,
    bootstrapEcosystem: vi.fn(), setRailView: vi.fn(), setAgentProfileOpen: vi.fn(),
  });
  act(() => { view = create(createElement(MainWorkbench)); });
  const mobile = () => view.root.findAll(node => node.props['data-dcc-mobile'] === true);
  expect(mobile()).toHaveLength(0);
  act(() => {
    window.innerWidth = 380;
    useWorkbenchStore.setState({ railView: 'home' });
  });
  expect(mobile()).toHaveLength(1);
  act(() => {
    window.innerWidth = 1440;
    window.dispatchEvent(new Event('resize'));
  });
  expect(mobile()).toHaveLength(0);
});
it('reports a mobile preview only on the artifacts tab while retaining the wide pane preference', async () => {
  useWorkbenchStore.setState({
    cuemeshOnline: true, railView: 'home', rightPaneCollapsed: false,
    rightTabs: [{ id: 'viewport', kind: 'dcc-viewport', title: 'Viewport', fav: 'V', favBg: '' }],
    activeRightTabId: 'viewport', openArtifactTab: vi.fn(),
    bootstrapEcosystem: vi.fn(), setRailView: vi.fn(), setAgentProfileOpen: vi.fn(),
  });
  act(() => { view = create(createElement(MainWorkbench)); });
  for (const tab of ['chat', 'artifacts', 'chat']) {
    act(() => { view.root.findByType(MobileBottomNav).props.onSelect(tab); });
    await flush();
    const collapsed = tab !== 'artifacts';
    expect(buildAppContractSnapshot()).toMatchObject({ activeRightTabKind: 'dcc-viewport', rightPaneCollapsed: collapsed });
    expect(vi.mocked(pushClientSurfaceState).mock.calls.at(-1)?.[0].rightPaneCollapsed).toBe(collapsed);
    expect(useWorkbenchStore.getState().rightPaneCollapsed).toBe(false);
  }
});

it.each([true, false])('publishes actual mobile drawer visibility and restores desktop preference %s', async collapsed => {
  useWorkbenchStore.setState({
    cuemeshOnline: true, railView: 'home', sidebarCollapsed: collapsed,
    activeThreadId: existing.id, threads: [existing],
    bootstrapEcosystem: vi.fn(), setRailView: vi.fn(), setAgentProfileOpen: vi.fn(),
  });
  act(() => { view = create(createElement(MainWorkbench)); });
  await flush();
  const toggle = (open: boolean) => act(() => {
    const onAction = vi.mocked(subscribeClientSurfaceActions).mock.calls[0][0];
    onAction({
      seq: open ? 1 : 2, id: open ? 'open' : 'close', createdAt: new Date().toISOString(),
      action: 'toggle_sidebar', params: { open },
    });
  });
  expect(last()).toBe(true);
  toggle(true);
  await flush();
  expect(last()).toBe(false);
  toggle(false);
  await flush();
  expect(last()).toBe(true);
  expect(useWorkbenchStore.getState().sidebarCollapsed).toBe(collapsed);
  act(() => {
    window.innerWidth = 1360;
    window.dispatchEvent(new Event('resize'));
  });
  await flush();
  expect(last()).toBe(collapsed);
});

function desktop(patch: Partial<typeof initial> = {}) {
  window.innerWidth = 1440;
  useWorkbenchStore.setState({
    railView: 'home', activeThreadId: existing.id, threads: [existing], cuemeshOnline: true,
    sidebarCollapsed: false, rightPaneCollapsed: false,
    bootstrapEcosystem: vi.fn(), refreshNeedsYouCount: vi.fn(), ...patch,
  });
  act(() => { view = create(createElement(MainWorkbench)); });
}

function apply(patch: Partial<WorkbenchPanels>) {
  let result: ReturnType<typeof setWorkbenchPanels>;
  act(() => { result = setWorkbenchPanels(patch); });
  return result;
}

const chat = (): ChatLayout => view.root.findByType(CenterChatPane).props.chat;
const bothClosed = { sidebarCollapsed: true, rightPaneCollapsed: true };
const bothOpen = { sidebarCollapsed: false, rightPaneCollapsed: false };

it('bounds a refused panel transition and settles pending readbacks on unmount', async () => {
  function FixedPanels() {
    useWorkbenchPanels(bothOpen, () => {});
    return null;
  }
  act(() => { view = create(createElement(FixedPanels)); });
  const refused = setWorkbenchPanels(bothClosed);
  await vi.advanceTimersByTimeAsync(100);
  expect(await refused).toEqual(bothOpen);
  const detached = setWorkbenchPanels(bothClosed);
  await Promise.resolve();
  expect(vi.getTimerCount()).toBe(1);
  act(() => { view.unmount(); });
  expect(await detached).toBeNull();
  expect(vi.getTimerCount()).toBe(0);
});

it('reads back repeated panel commands, preserves tabs and rejects a detached owner', async () => {
  expect(readWorkbenchPanels()).toBeNull();
  expect(await setWorkbenchPanels(bothClosed)).toBeNull();
  const running = { ...existing, running: true, activeRunId: 'running' };
  desktop({ threads: [running], composerText: 'keep', activeRightTabId: 'tab-magpie' });
  const tabs = useWorkbenchStore.getState().rightTabs;
  expect(readWorkbenchPanels()).toEqual(bothOpen);
  expect(await apply(bothClosed)).toEqual(bothClosed);
  expect(await apply(bothClosed)).toEqual(bothClosed);
  expect(await apply({ rightPaneCollapsed: false })).toEqual({ sidebarCollapsed: true, rightPaneCollapsed: false });
  expect(await apply(bothOpen)).toEqual(bothOpen);
  expect(await apply(bothOpen)).toEqual(bothOpen);
  const state = useWorkbenchStore.getState();
  expect(state.rightTabs).toBe(tabs);
  expect(state.activeRightTabId).toBe('tab-magpie');
  expect(state.threads[0]).toBe(running);
  expect(state.composerText).toBe('keep');
  const response = apply(bothClosed);
  act(() => { view.unmount(); });
  expect(await response).toBeNull();
  expect(readWorkbenchPanels()).toBeNull();
});

it('emits accepted and final receipts for async plugin, automation, and agent actions', async () => {
  const plugin = vi.spyOn(cuemeshClient, 'installPlugin').mockResolvedValue([]);
  const automation = vi.spyOn(cuemeshClient, 'saveAutomation').mockResolvedValue([]);
  const profile = { id: 'lead', name: 'Lead', avatar: '', description: 'old', instructions: 'old', model: 'old-model' };
  const updateProfile = vi.spyOn(cuemeshClient, 'updateAgentProfile').mockResolvedValue();
  const setModel = vi.spyOn(cuemeshClient, 'setAgentModel').mockResolvedValue();
  vi.spyOn(cuemeshClient, 'listAgents').mockResolvedValue([profile] as never);
  useWorkbenchStore.setState({
    cuemeshOnline: true,
    activeAgentId: 'lead',
    leadAgentId: 'lead',
    cuemeshAgents: [profile] as never,
    activeThreadId: existing.id,
    threads: [existing],
    bootstrapEcosystem: vi.fn(),
    refreshNeedsYouCount: vi.fn(),
  });
  window.innerWidth = 1080;
  act(() => { view = create(createElement(MainWorkbench)); });
  const onAction = vi.mocked(subscribeClientSurfaceActions).mock.calls[0][0];
  const dispatch = (seq: number, action: string, params: Record<string, unknown>) => act(() => {
    onAction({ seq, id: `async-${seq}`, createdAt: new Date().toISOString(), action, params });
  });
  dispatch(101, 'install_plugin', { plugin_id: 'github' });
  dispatch(102, 'save_automation', { name: 'Nightly', prompt: 'Review', schedule_expr: '0 2 * * *', agent_id: 'lead' });
  dispatch(103, 'update_agent', { agent_id: 'lead', name: 'Lead Updated', model: 'new-model' });
  const onCompletion = (subscribeCompletions.mock.calls[0] as unknown as [
    string,
    (event: Record<string, unknown>) => void,
  ])[1];
  for (const [actionId, action] of [['async-101', 'install_plugin'], ['async-102', 'save_automation'], ['async-103', 'update_agent']] as const) {
    onCompletion({
      seq: Number(actionId.slice(-3)), eventType: 'client.action.completed', actionId, action,
      status: 'succeeded', clientId: 'test-client', operationId: null, result: { status: 'succeeded' },
      error: null, createdAt: new Date().toISOString(),
    });
  }
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });

  expect(plugin).toHaveBeenCalledWith('github', expect.objectContaining({ actionId: 'async-101' }));
  expect(automation).toHaveBeenCalledWith(expect.objectContaining({ name: 'Nightly', scheduleExpr: '0 2 * * *' }));
  expect(updateProfile).toHaveBeenCalledWith('lead', expect.objectContaining({ name: 'Lead Updated' }));
  expect(setModel).toHaveBeenCalledWith('lead', 'new-model', expect.objectContaining({ actionId: 'async-103' }));
  const receipts = vi.mocked(pushClientSurfaceActionResult).mock.calls.map(([payload]) => payload);
  for (const id of ['async-101', 'async-102', 'async-103']) {
    const rows = receipts.filter((payload) => payload.actionId === id);
    expect(rows.map((payload) => payload.result?.status)).toEqual(['accepted', 'succeeded']);
  }
});

it.each([true, false])('reports a rail-free landing, then restores saved conversation collapse %s', async collapsed => {
  const draft = { ...existing, id: 'new', cuemeshSessionId: 'new', historyLoaded: true };
  desktop({
    activeThreadId: draft.id, newChatThreadId: draft.id, threads: [draft, existing],
    sidebarCollapsed: collapsed, workspaceMode: 'studio', rightPaneCollapsed: false,
  });
  expect(chat()).toMatchObject({ fresh: true, leftWidth: 0, activityRail: false, compactRail: false });
  expect(readWorkbenchPanels()).toEqual(bothClosed);
  await flush();
  expect(vi.mocked(pushClientSurfaceState).mock.calls.at(-1)[0]).toMatchObject(bothClosed);
  const onAction = vi.mocked(subscribeClientSurfaceActions).mock.calls[0][0];
  const toggle = (open: boolean) => act(() => {
    onAction({ seq: 1, id: 'history', createdAt: '', action: 'toggle_sidebar', params: { open } });
  });
  toggle(true);
  expect(chat().expanded).toBe(true);
  toggle(true);
  expect(chat().expanded).toBe(true);
  expect(useWorkbenchStore.getState().sidebarCollapsed).toBe(collapsed);
  act(() => { useWorkbenchStore.setState({ activeThreadId: existing.id }); });
  expect(chat().fresh).toBe(false);
  expect(chat().activityRail).toBe(collapsed);
  expect(readWorkbenchPanels().sidebarCollapsed).toBe(collapsed);
  act(() => { useWorkbenchStore.setState({ activeThreadId: draft.id }); });
  expect(chat().leftWidth).toBe(0);
  act(() => { useWorkbenchStore.setState({ threads: [{ ...draft, running: true }, existing] }); });
  expect(chat().expanded).toBe(!collapsed);
  expect(chat().fresh).toBe(false);
});

it('keeps the right workspace independent of a new chat, including artifacts and explicit settings', async () => {
  desktop({ activeThreadId: null, threads: [], rightPaneCollapsed: true });
  expect(readWorkbenchPanels()).toEqual(bothClosed);
  act(() => { useWorkbenchStore.getState().openArtifactTab({ artifactId: 'model' }); });
  const tabs = useWorkbenchStore.getState().rightTabs;
  const selected = useWorkbenchStore.getState().activeRightTabId;
  expect(chat().rightOpen).toBe(true);
  act(() => { chat().toggleHeader(); });
  expect(chat()).toMatchObject({ rightOpen: true, headerOpen: false, leftWidth: 0 });
  await apply(bothClosed);
  act(() => { chat().toggleRightPane(); });
  expect(chat().rightOpen).toBe(true);
  expect(useWorkbenchStore.getState().activeRightTabId).toBe(selected);
  expect(useWorkbenchStore.getState().rightTabs).toBe(tabs);
  act(() => { useWorkbenchStore.setState({ railView: 'files' }); });
  expect(await apply(bothOpen)).toEqual(bothClosed);
  expect(useWorkbenchStore.getState().railView).toBe('files');
});

it('projects responsive collapse without changing saved settings and toggles from the keyboard', async () => {
  desktop({ rightPaneCollapsed: true, composerText: 'do not lose' });
  function resize(width: number) {
    act(() => { window.innerWidth = width; window.dispatchEvent(new Event('resize')); });
  }
  const press = (key: string) => act(() => {
    window.dispatchEvent(Object.assign(new Event('keydown'), { key, ctrlKey: true }));
  });
  resize(900);
  expect(chat()).toMatchObject({ expanded: false, compactRail: true });
  press('b');
  expect(chat().expanded).toBe(true);
  press('b');
  press('\\');
  expect(chat()).toMatchObject({ expanded: false, rightOpen: true });
  press('\\');
  expect(useWorkbenchStore.getState().sidebarCollapsed).toBe(false);
  resize(1440);
  expect(chat().expanded).toBe(true);
  expect(useWorkbenchStore.getState().composerText).toBe('do not lose');
});

it('reports only the actually open mobile panel and leaves the desktop layout alone', async () => {
  desktop({ sidebarCollapsed: false, rightPaneCollapsed: false });
  act(() => { window.innerWidth = 390; window.dispatchEvent(new Event('resize')); });
  expect(await apply(bothOpen)).toEqual({ sidebarCollapsed: true, rightPaneCollapsed: false });
  expect(await apply(bothClosed)).toEqual(bothClosed);
  expect(useWorkbenchStore.getState()).toMatchObject(bothOpen);
});

it('keeps both panels closed when leaving a wide preview that temporarily hid the sidebar', async () => {
  desktop();
  act(() => { view.root.findByType(RightMultiTabPane).props.onToggleExpandedWide(); });
  expect(readWorkbenchPanels()).toEqual({ sidebarCollapsed: true, rightPaneCollapsed: false });
  expect(await apply(bothClosed)).toEqual(bothClosed);
  expect(await apply(bothClosed)).toEqual(bothClosed);
  expect(await apply(bothOpen)).toEqual(bothOpen);
});

it('chooses compact tools by available chat width, and reclaims the column with both panels closed', async () => {
  desktop({ workspaceMode: 'studio' });
  const compact = () => view.root.findByType(CenterChatPane).props.compactHeader;
  expect(compact()).toBe(false);
  act(() => { window.innerWidth = 1080; window.dispatchEvent(new Event('resize')); });
  expect(compact()).toBe(true);
  expect(await apply(bothClosed)).toEqual(bothClosed);
  expect(compact()).toBe(false);
  expect(chat().leftWidth).toBe(48);
  act(() => { chat().selectLayout('minimal'); });
  expect(chat().leftWidth).toBe(0);
});
