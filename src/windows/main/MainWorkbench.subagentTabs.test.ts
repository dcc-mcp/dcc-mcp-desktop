import { act, createElement } from 'react';
import { create } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import { pushClientSurfaceState, subscribeClientSurfaceActions } from '../../api/surfaceBridgeClient';
import MainWorkbench from './MainWorkbench';

vi.mock('../../api/surfaceBridgeClient', () => ({
  pushClientSurfaceState: vi.fn(async () => true),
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
let view: ReturnType<typeof create>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} });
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
    }),
  );
});

afterEach(() => {
  act(() => {
    view?.unmount();
  });
  useWorkbenchStore.setState(initial, true);
  vi.clearAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('advertises open_session_tab and opens deduplicated Codex subagent split tabs from SSE', async () => {
  useWorkbenchStore.setState({
    cuemeshOnline: true,
    railView: 'home',
    rightPaneCollapsed: true,
    bootstrapEcosystem: vi.fn(),
    refreshNeedsYouCount: vi.fn(async () => {}),
  });

  act(() => {
    view = create(createElement(MainWorkbench));
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(360);
  });

  const lastSnapshot = vi.mocked(pushClientSurfaceState).mock.calls.at(-1)?.[0];
  expect(lastSnapshot?.supportedActions).toContain('open_session_tab');

  const onAction = vi.mocked(subscribeClientSurfaceActions).mock.calls[0]?.[0];
  expect(onAction).toBeTypeOf('function');

  act(() => {
    onAction!({
      seq: 1,
      id: 'act_sub_1',
      action: 'open_session_tab',
      createdAt: new Date().toISOString(),
      params: {
        session_id: 'ses_laplace_01',
        parent_session_id: 'ses_parent_01',
        agent_id: 'local-codex-desktop',
        label: 'Laplace',
        model: 'gpt-6.1-terra',
        effort: 'high',
        pane: 'right',
      },
    });
  });

  let st = useWorkbenchStore.getState();
  expect(st.rightPaneCollapsed).toBe(false);
  const laplaceTabs = st.rightTabs.filter((t) => t.kind === 'session' && t.sessionId === 'ses_laplace_01');
  expect(laplaceTabs).toHaveLength(1);
  expect(laplaceTabs[0]?.title).toBe('Laplace');
  expect(laplaceTabs[0]?.requestedModel).toBe('gpt-6.1-terra');
  expect(st.activeRightTabId).toBe(laplaceTabs[0]?.id);

  // Re-dispatching for the same sessionId updates in place without duplicating the tab.
  act(() => {
    onAction!({
      seq: 2,
      id: 'act_sub_2',
      action: 'open_session_tab',
      createdAt: new Date().toISOString(),
      params: {
        session_id: 'ses_laplace_01',
        parent_session_id: 'ses_parent_01',
        agent_id: 'local-codex-desktop',
        label: 'Laplace',
        model: 'gpt-6.1-terra',
        effort: 'medium',
        pane: 'right',
      },
    });
  });

  st = useWorkbenchStore.getState();
  const deduped = st.rightTabs.filter((t) => t.kind === 'session' && t.sessionId === 'ses_laplace_01');
  expect(deduped).toHaveLength(1);
  expect(deduped[0]?.requestedEffort).toBe('medium');
});
