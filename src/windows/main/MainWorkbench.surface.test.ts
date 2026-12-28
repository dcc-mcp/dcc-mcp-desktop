import { act, createElement } from 'react';
import { create } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import { pushClientSurfaceState, subscribeClientSurfaceActions } from '../../api/surfaceBridgeClient';
import MainWorkbench from './MainWorkbench';
import { MobileBottomNav } from '../../components/mobile/MobileBottomNav';
import { buildAppContractSnapshot } from '../../lib/appContract';

vi.mock('../../api/surfaceBridgeClient', () => ({
  pushClientSurfaceState: vi.fn(async () => true),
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
