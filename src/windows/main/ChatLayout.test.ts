import { act, createElement as h, useState } from 'react';
import { create } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import * as commands from '../../api/workbenchCommands';
import * as platform from '../../platform/platformAdapter';
import { useGuidanceStore } from '../../stores/useGuidanceStore';
import { chatChrome, resolveEffectiveLayoutConfig } from '../../config/workspaceModes';
import { WORKBENCH_PREFS } from '../../lib/companionPreferences';
import { OnboardingWizardModal } from '../../components/guidance/OnboardingWizardModal';
import { ChatNavigation } from './ChatNavigation';
import { LayoutMore } from './LayoutMore';
import { CustomTitlebar } from './TitlebarAndRail';
import { chatDimensions, isNewChat, useChatLayout, type ChatLayout } from './useChatLayout';

vi.mock('./HybridComposer', () => ({ CHAT_SKIN_PRESETS: [], skinLabel: () => '' }));
vi.mock('../../components/guidance/AgentInstallPanelHost', () => ({ AgentInstallPanelHost: () => null }));
vi.mock('../../components/guidance/AssistantSetup', () => ({ AssistantSetup: () => null }));
vi.mock('./InstanceSidebar', () => ({ InstanceSidebar: () => h('aside', { 'data-setup': true }) }));
vi.mock('./WorkspaceModeSidebar', () => ({
  WorkspaceModeSidebar: ({ collapsed, onToggle }) =>
    h('button', { 'data-drawer-toggle': collapsed ? 'expand' : 'collapse', onClick: onToggle }),
}));
vi.mock('./TitlebarAndRail', async original => ({
  ...await original<typeof import('./TitlebarAndRail')>(),
  ActivityRail: ({ onToggle }) => h('button', { 'data-activity-toggle': true, onClick: onToggle }),
}));
vi.mock('react-i18next', async original => ({
  ...await original<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en-US' } }),
}));

const initial = useWorkbenchStore.getState();
const guidance = useGuidanceStore.getState();
let view: ReturnType<typeof create>;
let chat: ChatLayout;
const saved = new Map<string, string>();
const session = {
  id: 'thread', cuemeshSessionId: 'thread', title: 'Existing session', turns: [], running: true,
  agentId: 'lead', activeRunId: 'task', historyLoaded: false, eventCursor: 12, updatedAt: '',
};
function Fixture({ width }: { width: number }) {
  const state = useWorkbenchStore();
  const [wide, setWide] = useState(false);
  chat = useChatLayout({ state, width, active: true, widePreview: wide, leaveWidePreview: () => setWide(false) });
  return h('div', {}, h(LayoutMore, { chat }), h(ChatNavigation, { chat }),
    h('button', { 'data-wide': true, onClick: () => setWide(true) }));
}

function mount(width = 1440) {
  act(() => { view = create(h(Fixture, { width })); });
}
const find = (props: Record<string, unknown>) => view.root.findAllByProps(props);
const click = (props: Record<string, unknown>) => act(() => { view.root.findByProps(props).props.onClick(); });
const toggle = (key: string) => click({ 'data-layout-panel': key });
const more = () => click({ 'data-layout-more': true });
const customize = () => click({ 'data-layout-customize': true });

beforeEach(() => {
  vi.useFakeTimers();
  saved.clear();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', Object.assign(new EventTarget(), {
    innerWidth: 1440, innerHeight: 900, setTimeout, clearTimeout,
    matchMedia: () => ({ matches: false }), location: { search: '' },
  }));
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => saved.set(key, value),
  });
  useWorkbenchStore.setState({
    activeThreadId: session.id, activeAgentId: 'lead', leadAgentId: 'lead', threads: [session],
    sidebarCollapsed: false, rightPaneCollapsed: true, composerText: 'unsent', permissionMode: 'approval',
    layoutOverrides: { minimalSidebar: true, showSideChats: false }, workspaceMode: 'muse', railView: 'home',
  });
});

afterEach(() => {
  act(() => { view?.unmount(); });
  useWorkbenchStore.setState(initial, true);
  useGuidanceStore.setState(guidance, true);
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('does not offer a local engine preference on a manually selected connection', () => {
  vi.spyOn(platform, 'usesManagedCueMeshOrigin').mockReturnValue(false);
  useWorkbenchStore.setState({ implicitPermissionMode: true });
  useGuidanceStore.setState({ wizardOpen: true, wizardStep: 4 });
  act(() => { view = create(h(OnboardingWizardModal)); });
  expect(view.root.findAllByProps({ 'data-permission-choice': 'inherit' })).toHaveLength(0);
  expect(view.root.findByProps({ 'data-permission-choice': 'approval' }).props['aria-pressed']).toBe(true);
});

it('uses the same local default in setup and the composer and preserves an explicit Ask choice', () => {
  vi.spyOn(platform, 'usesManagedCueMeshOrigin').mockReturnValue(true);
  useWorkbenchStore.setState({ implicitPermissionMode: true });
  useGuidanceStore.setState({ wizardOpen: true, wizardStep: 4 });
  act(() => { view = create(h(OnboardingWizardModal)); });
  const choice = (mode: string) => view.root.findByProps({ 'data-permission-choice': mode });
  expect(choice('inherit').props['aria-pressed']).toBe(true);
  expect(choice('auto').props['aria-pressed']).toBe(false);
  expect(choice('approval').props['aria-pressed']).toBe(false);
  act(() => choice('approval').props.onClick());
  expect(choice('inherit').props['aria-pressed']).toBe(false);
  expect(choice('auto').props['aria-pressed']).toBe(false);
  expect(choice('approval').props['aria-pressed']).toBe(true);
  expect(JSON.parse(saved.get(WORKBENCH_PREFS)!)).toMatchObject({ permissionMode: 'approval' });
});

it('offers Minimal in first-run setup without changing the underlying workspace, permissions or draft', () => {
  const tour = vi.fn();
  useGuidanceStore.setState({ wizardOpen: true, wizardStep: 1, tutorialsEnabled: true,
    microTourCompleted: false, startMicroTour: tour });
  const setRailView = vi.fn();
  useWorkbenchStore.setState({ setRailView });
  act(() => { view = create(h(OnboardingWizardModal)); });
  const byId = (id: string) => ({ 'data-testid': 'onboarding-' + id });
  expect(view.root.findByProps(byId('mode-muse')).props['aria-pressed']).toBe(true);
  expect(find(byId('mode-studio'))).toHaveLength(1);
  click(byId('mode-minimal'));
  expect(view.root.findByProps(byId('mode-minimal')).props['aria-pressed']).toBe(true);
  expect(view.root.findByProps(byId('mode-muse')).props['aria-pressed']).toBe(false);
  expect(useWorkbenchStore.getState()).toMatchObject({
    workspaceMode: 'muse', permissionMode: 'approval', composerText: 'unsent',
    sidebarCollapsed: true, rightPaneCollapsed: true, layoutOverrides: { chatLayout: 'minimal' },
  });
  act(() => { useGuidanceStore.setState({ wizardStep: 4 }); });
  click(byId('next-btn'));
  expect(tour).not.toHaveBeenCalled();
  expect(setRailView).toHaveBeenCalledWith('home');
  expect(useGuidanceStore.getState().onboardingStatus).toBe('completed');
});

it('recovers every panel independently via More and restores separate persistent defaults', () => {
  mount();
  const before = useWorkbenchStore.getState();
  expect(chat).toMatchObject({ minimal: false, expanded: true, headerOpen: true, rightOpen: false });
  more();
  expect(useWorkbenchStore.getState().overlayOcclusionCount).toBe(1);
  customize();
  click({ 'data-layout-mode': 'minimal' });
  expect(chat).toMatchObject({ minimal: true, expanded: false, headerOpen: false, rightOpen: false, leftWidth: 0 });
  toggle('sidebar');
  expect(chat).toMatchObject({ expanded: true, headerOpen: false, rightOpen: false });
  toggle('header');
  toggle('right');
  expect(chat).toMatchObject({ expanded: true, headerOpen: true, rightOpen: true });
  toggle('sidebar');
  expect(chat).toMatchObject({ leftWidth: 0, headerOpen: true, rightOpen: true });
  const persisted = JSON.parse(saved.get(WORKBENCH_PREFS)).layoutOverrides;
  expect(chatChrome(resolveEffectiveLayoutConfig('muse', persisted), persisted)).toEqual({
    minimal: true, sidebarOpen: false, headerOpen: true, rightPaneOpen: true,
  });
  click({ 'data-layout-mode': 'standard' });
  expect(chat).toMatchObject({ expanded: true, headerOpen: true, rightOpen: false });
  toggle('header');
  toggle('sidebar');
  expect(chat).toMatchObject({ compactRail: true, leftWidth: 52, headerOpen: false });
  click({ 'data-layout-mode': 'minimal' });
  expect(chat).toMatchObject({ expanded: false, headerOpen: true, rightOpen: true });
  click({ 'data-layout-reset': true });
  expect(chat).toMatchObject({ leftWidth: 0, rightOpen: false, headerOpen: false });
  click({ 'data-layout-mode': 'standard' });
  expect(chat.headerOpen).toBe(false);
  click({ 'data-layout-reset': true });
  expect(chat).toMatchObject({ expanded: true, headerOpen: true, rightOpen: false });
  expect(useWorkbenchStore.getState().layoutOverrides).toMatchObject({ minimalSidebar: true, showSideChats: false });
  more();
  expect(useWorkbenchStore.getState().overlayOcclusionCount).toBe(0);
  const after = useWorkbenchStore.getState();
  for (const field of ['activeThreadId', 'threads', 'composerText', 'rightTabs', 'activeRightTabId', 'permissionMode',
    'draftsByThreadId', 'pendingApprovalsBySession', 'composerFocusSeq', 'queuedPrompts'] as const) {
    expect(after[field], field).toBe(before[field]);
  }
  expect(after.threads[0]).toBe(session);
});

it('keeps a restore target after a manual fold without adding chrome to a fresh Minimal layout', () => {
  mount();
  act(() => chat.selectLayout('minimal'));
  expect(chat).toMatchObject({ expanded: false, leftWidth: 0, restoreInTitlebar: false });
  act(() => chat.toggleSidebar());
  expect(chat.expanded).toBe(true);
  click({ 'data-drawer-toggle': 'collapse' });
  expect(chat).toMatchObject({ expanded: false, leftWidth: 52, compactRail: true });
  const before = saved.get(WORKBENCH_PREFS);
  act(() => { view.update(h(Fixture, { width: 380 })); });
  expect(chat).toMatchObject({ expanded: false, leftWidth: 0, restoreInTitlebar: true });
  act(() => { view.update(h(Fixture, { width: 1440 })); });
  expect(chat.compactRail).toBe(true);
  expect(saved.get(WORKBENCH_PREFS)).toBe(before);
  click({ 'data-drawer-toggle': 'expand' });
  expect(chat.expanded).toBe(true);
  act(() => chat.setPanels({ sidebarCollapsed: true }, true));
  expect(chat).toMatchObject({ leftWidth: 0, compactRail: false });
  act(() => chat.resetLayout());
  expect(chat).toMatchObject({ expanded: false, leftWidth: 0 });
});

it('recovers a folded rail from the title bar in a stacked desktop window', () => {
  function Surface() {
    chat = useChatLayout({ state: useWorkbenchStore(), width: 380, active: true, widePreview: false, leaveWidePreview: () => {} });
    return h('div', {}, h(CustomTitlebar, { chat }), h(ChatNavigation, { chat }));
  }
  act(() => { view = create(h(Surface)); });
  click({ 'data-sidebar-restore': true });
  expect(chat.expanded).toBe(true);
  expect(find({ 'data-sidebar-restore': true })).toHaveLength(0);
  click({ 'data-drawer-toggle': 'collapse' });
  expect(find({ 'data-sidebar-restore': true })).toHaveLength(1);
});

it('keeps an exiting drawer inert, handles rapid toggles and never changes preferences on resize', () => {
  mount();
  click({ 'data-drawer-toggle': 'collapse' });
  expect(chat.leftWidth).toBe(52);
  expect(view.root.findByProps({ 'data-chat-drawer': true }).props.inert).toBe(true);
  click({ 'data-drawer-toggle': 'expand' });
  act(() => { vi.advanceTimersByTime(300); });
  expect(view.root.findByProps({ 'data-chat-drawer': true }).props.inert).toBe(false);
  act(() => { chat.toggleSidebar(); });
  const node = {};
  act(() => view.root.findByProps({ 'data-expanded': false }).props.onTransitionEnd({ target: node, currentTarget: node }));
  expect(find({ 'data-chat-drawer': true })).toHaveLength(0);
  act(() => { chat.toggleSidebar(); });
  const prefs = saved.get(WORKBENCH_PREFS);
  act(() => { view.update(h(Fixture, { width: 380 })); vi.advanceTimersByTime(300); });
  expect(chat).toMatchObject({ expanded: false, stacked: true, compactRail: false, leftWidth: 0 });
  act(() => { chat.toggleSidebar(); });
  expect(chat.expanded).toBe(true);
  act(() => { chat.toggleSidebar(); });
  act(() => { view.update(h(Fixture, { width: 1440 })); });
  expect(chat.expanded).toBe(true);
  expect(saved.get(WORKBENCH_PREFS)).toBe(prefs);
  Object.assign(window, { matchMedia: () => ({ matches: true }) });
  act(() => { chat.toggleSidebar(); });
  expect(find({ 'data-chat-drawer': true })).toHaveLength(0);
});

it('keeps exiting drawer inert and aria-hidden during repeated hide/show and compact/wide resizes', () => {
  mount(1080);
  for (let i = 0; i < 2; i += 1) {
    click({ 'data-drawer-toggle': 'collapse' });
    expect(chat).toMatchObject({ expanded: false, compactRail: true, leftWidth: 52 });
    const exiting = view.root.findByProps({ 'data-chat-drawer': true });
    expect(exiting.props.inert).toBe(true);
    expect(exiting.props['aria-hidden']).toBe(true);
    expect(find({ 'data-chat-rail': true })).toHaveLength(1);
    act(() => { vi.advanceTimersByTime(260); });
    expect(find({ 'data-chat-drawer': true })).toHaveLength(0);
    click({ 'data-drawer-toggle': 'expand' });
    expect(chat).toMatchObject({ expanded: true, compactRail: false });
    const openDrawer = view.root.findByProps({ 'data-chat-drawer': true });
    expect(openDrawer.props.inert).toBe(false);
    expect(openDrawer.props['aria-hidden']).toBe(false);
  }

  // Collapse in compact-1080, resize down below compact threshold and back up to wide.
  click({ 'data-drawer-toggle': 'collapse' });
  expect(view.root.findByProps({ 'data-chat-drawer': true }).props.inert).toBe(true);
  act(() => { view.update(h(Fixture, { width: 960 })); });
  expect(chat).toMatchObject({ expanded: false, compactRail: true, leftWidth: 52 });
  act(() => { view.update(h(Fixture, { width: 1440 })); vi.advanceTimersByTime(260); });
  expect(find({ 'data-chat-drawer': true })).toHaveLength(0);
  expect(find({ 'data-chat-rail': true })).toHaveLength(1);
});

it('preserves the editor focus on pointer toggles and keeps native controls when the header is hidden', () => {
  vi.spyOn(commands, 'isTauriRuntime').mockReturnValue(true);
  vi.spyOn(commands, 'subscribeWindowMaximized').mockResolvedValue(() => {});
  class Editor {
    focus = vi.fn();
    isConnected = true;
    matches = () => true;
  }
  const editor = new Editor();
  vi.stubGlobal('HTMLTextAreaElement', Editor);
  function Surface() {
    chat = useChatLayout({
      state: useWorkbenchStore(), width: 1440, active: true, widePreview: false, leaveWidePreview: () => {},
    });
    return h('div', {}, h(CustomTitlebar, { chat }), h(ChatNavigation, { chat }));
  }
  act(() => { view = create(h(Surface)); });
  const event = {
    preventDefault: vi.fn(),
    currentTarget: { ownerDocument: { activeElement: editor } },
    target: { closest: () => true },
  };
  view.root.findByProps({ 'data-expanded': true }).props.onMouseDownCapture(event);
  expect(event.preventDefault).toHaveBeenCalledOnce();
  view.root.findByProps({ 'data-layout-more': true }).props.onMouseDown(event);
  more();
  click({ 'data-layout-header': true });
  expect(chat.headerOpen).toBe(false);
  expect(editor.focus).toHaveBeenCalledWith({ preventScroll: true });
  more();
  customize();
  click({ 'data-layout-mode': 'minimal' });
  more();
  expect(chat).toMatchObject({ minimal: true, expanded: false, rightOpen: false, headerOpen: false });
  expect(find({ 'data-layout-more': true })).toHaveLength(1);
  for (const key of ['minimize', 'maximize', 'close']) {
    expect(find({ 'aria-label': 'titlebar.' + key })).toHaveLength(1);
  }
  more();
  click({ 'data-layout-header': true });
  expect(chat.headerOpen).toBe(true);
});

it('collapses navigation before the workspace and still honors direct tool requests', () => {
  useWorkbenchStore.setState({ workspaceMode: 'studio', rightPaneCollapsed: false });
  mount(1080);
  expect(chat).toMatchObject({ expanded: true, rightOpen: true, leftWidth: 216 });
  click({ 'data-wide': true });
  expect(chat).toMatchObject({ expanded: false, activityRail: true, leftWidth: 48 });
  click({ 'data-activity-toggle': true });
  expect(chat.expanded).toBe(true);
  act(() => { view.update(h(Fixture, { width: 1024 })); });
  expect(chat).toMatchObject({ expanded: false, rightOpen: true });
  act(() => { view.update(h(Fixture, { width: 768 })); });
  expect(chat).toMatchObject({ expanded: false, rightOpen: false });
  act(() => { chat.toggleSidebar(); });
  act(() => { useWorkbenchStore.getState().openReportTab('sample', 'Draft report'); });
  expect(chat).toMatchObject({ expanded: false, rightOpen: true });
  act(() => { chat.toggleSidebar(); });
  expect(chat).toMatchObject({ expanded: true, rightOpen: false });
  act(() => { chat.toggleRightPane(); });
  expect(chat).toMatchObject({ expanded: false, rightOpen: true });
});

it('opens the preselected Changes tool on demand without saving a new layout', () => {
  useWorkbenchStore.setState({
    activeThreadId: null, threads: [], rightPaneCollapsed: false, workspaceMode: 'studio',
    refreshLiveDccsAndFiles: vi.fn(),
  });
  mount();
  expect(chat).toMatchObject({ fresh: true, rightOpen: false });
  act(() => { useWorkbenchStore.getState().openCodeReviewDiffTab(); });
  expect(chat.rightOpen).toBe(true);
  expect(useWorkbenchStore.getState().layoutOverrides.defaultRightPaneOpen).toBeUndefined();
  act(() => { chat.resetLayout(); });
  expect(chat.rightOpen).toBe(false);
});

it('keeps all actions keyboard reachable from the single remaining trigger', () => {
  const createNewThread = vi.fn(), setRailView = vi.fn(), setFilePickerOpen = vi.fn();
  useWorkbenchStore.setState({ needsYouCount: 2, createNewThread, setRailView, setFilePickerOpen });
  mount();
  const trigger = () => view.root.findByProps({ 'data-layout-more': true });
  const press = vi.fn();
  act(() => { trigger().props.onKeyDown({ key: 'ArrowDown', preventDefault: press }); });
  expect(press).toHaveBeenCalledOnce();
  expect(trigger().props['aria-expanded']).toBe(true);
  customize();
  const back = view.root.findAllByProps({ role: 'menuitem' })[0];
  act(() => { back.props.onClick(); });
  click({ 'data-layout-header': true });
  expect(chat.headerOpen).toBe(false);
  expect(trigger().props['aria-expanded']).toBe(false);
  more();
  click({ 'aria-keyshortcuts': 'Control+B' });
  expect(chat.expanded).toBe(false);
  more();
  click({ 'aria-keyshortcuts': 'Control+\\' });
  expect(chat.rightOpen).toBe(true);
  for (const title of ['New chat', 'Needs you', 'filePicker.title', 'Settings']) {
    more();
    const item = view.root.findAllByProps({ role: 'menuitem' }).find(button =>
      button.children.some(child => child === title || child.children?.includes(title)));
    act(() => { item.props.onClick(); });
  }
  expect(createNewThread).toHaveBeenCalledWith('lead');
  expect(setRailView).toHaveBeenCalledWith('work');
  expect(setRailView).toHaveBeenCalledWith('settings');
  expect(setFilePickerOpen).toHaveBeenCalledWith(true);
});

it('links to inline approvals by the canonical session ID even when every toolbar is hidden', () => {
  const focus = vi.fn(), scrollIntoView = vi.fn();
  useWorkbenchStore.setState({
    threads: [{ ...session, cuemeshSessionId: 'canonical' }], sidebarCollapsed: true,
    layoutOverrides: { chatLayout: 'minimal' },
    pendingApprovalsBySession: { canonical: [{
      session_id: 'canonical', approval_id: 'approve', run_id: 'task', title: 'Check', detail: '', options: [],
    }] },
  });
  mount();
  more();
  vi.stubGlobal('document', {
    getElementById: (id: string) => id === 'pending-approvals-anchor'
      ? { scrollIntoView, querySelector: () => ({ focus }) } : null,
  });
  click({ 'data-layout-approvals': true });
  expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
  expect(focus).toHaveBeenCalledOnce();
  expect(chat).toMatchObject({ expanded: false, rightOpen: false, headerOpen: false });
});

it('treats history hydration and pending approvals as conversations, not fresh launches', () => {
  const state = useWorkbenchStore.getState();
  expect(isNewChat(state)).toBe(false);
  const personal = { ...session, id: 'personal_lead', running: false, cuemeshSessionId: 'personal_lead' };
  const active = { ...state, activeThreadId: personal.id, threads: [personal] };
  expect(isNewChat(active)).toBe(false);
  expect(isNewChat({ ...active, threads: [{ ...personal, historyLoaded: true }] })).toBe(true);
  expect(isNewChat({ ...active, threads: [{ ...personal, isDraft: true }], pendingApprovalsBySession: {
    [personal.id]: [{ session_id: personal.id, approval_id: 'approval', run_id: 'r', title: 'Review', detail: '', options: [] }],
  } })).toBe(false);
  expect(isNewChat({ ...active, threads: [{ ...personal, isDraft: true }] })).toBe(true);
  expect(chatDimensions(379, 1000, true)).toMatchObject({ stacked: true, exclusive: true, sidebar: 320 });
  expect(chatDimensions(1440, 180, false)).toMatchObject({ stacked: false, exclusive: false, sidebar: 198 });
});
