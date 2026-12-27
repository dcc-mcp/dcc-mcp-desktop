import { act, createElement as h, useState } from 'react';
import { create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MobileConversationBar } from '../../components/mobile/MobileConversationBar';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import type { ChatTurn, WorkbenchThread } from '../../types/workbench';
import { RightMultiTabPane } from './RightMultiTabPane';
import { CenterChatPane } from './CenterChatPane';
import { HybridComposer } from './HybridComposer';

vi.mock('./HybridComposer', () => ({ HybridComposer: () => null }));
vi.mock('../../components/RichMarkdown', () => ({
  RichMarkdown: () => null, FloatingLinkContextMenu: () => null, resolvePreviewableImageUrl: () => null,
}));
vi.mock('../../components/browser/StandardBrowserSurface', () => ({ StandardBrowserSurface: () => null }));
vi.mock('../../components/artifacts/MagpieArtifactSurface', () => ({ MagpieArtifactSurface: () => null }));
vi.mock('../../components/editor/RightMarkdownEditorSurface', () => ({ RightMarkdownEditorSurface: () => null }));
vi.mock('../../components/viewport/DccLiveViewportSurface', () => ({ DccLiveViewportSurface: () => null }));
vi.mock('../../components/chat/InlineApprovalCard', () => ({ InlineApprovalCard: () => null }));
vi.mock('react-i18next', async importOriginal => ({
  ...await importOriginal<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string) => key }),
}));

const initial = useWorkbenchStore.getState();
const lead = 'voxy-lead';
const id = 'personal_voxy-lead';
const turn = (key: string, streaming = false): ChatTurn => ({
  id: key, runId: key, agentId: lead, streaming, timestamp: '', userText: 'MCP CUA',
  steps: [], thoughtText: '', thoughtDurationSec: '0', replyMarkdown: '',
  skillChips: [], fileRefs: [], dccRefs: [], imageRefs: [], steeredNotes: [],
});
function thread(turns: ChatTurn[]): WorkbenchThread {
  return { id, cuemeshSessionId: id, agentId: lead, turns, title: 'Test', eventCursor: 0, updatedAt: '',
    running: turns.some(t => t.streaming), activeRunId: turns.find(t => t.streaming)?.runId };
}
const update = (changes: Partial<typeof initial>) => act(() => { useWorkbenchStore.setState(changes); });
let view: ReturnType<typeof create>;
const find = (props: Record<string, unknown>) => view.root.findAllByProps(props);
const dots = () => find({ className: 'dc-activity-dots' }).length;
function mount() {
  act(() => { view = create(h(CenterChatPane, { mobile: true })); });
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', Object.assign(new EventTarget(), { innerWidth: 390, setInterval: vi.fn(), clearInterval: vi.fn() }));
  vi.stubGlobal('localStorage', { getItem: () => null });
  useWorkbenchStore.setState({
    workspaceMode: 'studio', activeThreadId: id, activeAgentId: lead, leadAgentId: lead,
    threads: [thread([turn('r', true)])], sidebarCollapsed: true, rightPaneCollapsed: true,
    refreshSessionApprovals: vi.fn(), syncPersonalTimeline: vi.fn(), runActivity: new Map(),
  });
});
afterEach(() => {
  act(() => { view?.unmount(); });
  useWorkbenchStore.setState(initial, true);
  vi.unstubAllGlobals();
});

describe('chat start layout', () => {
  it('never marks a pending or rejected submission read and avoids a blind retry', () => {
    const pending = { ...turn('pending', true), runId: undefined };
    update({ reasoningDisplayMode: 'hidden', threads: [thread([pending])] });
    mount();
    const read = () => find({ 'data-testid': 'chat-read-receipt' });
    expect.soft(read()).toHaveLength(0);
    update({ threads: [thread([{ ...pending, streaming: false, errorText: 'CueMesh HTTP 422 (options.model)' }])] });
    expect(read()).toHaveLength(0);
    const card = view.root.findByProps({ 'data-testid': 'failed-turn-recovery-card' });
    expect(card.findAllByType('button')).toHaveLength(0);
    expect(card.findByType('pre').children.join('')).toContain('options.model');
    update({ threads: [thread([{ ...turn('accepted'), replyMarkdown: 'Done' }])] });
    expect(read()).toHaveLength(1);
  });

  it('keeps the composer mounted while suggestions expand or the first message arrives', () => {
    update({ threads: [thread([])] });
    mount();
    const composer = view.root.findByType(HybridComposer);
    expect(find({ 'data-conversation-start': true })).toHaveLength(1);
    expect(find({ 'data-testid': 'home-questions' })).toHaveLength(1);
    update({composerText: 'draft in progress'});
    expect(view.root.findByType(HybridComposer)).toBe(composer);
    update({threads: [thread([turn('reply', true)])]});
    expect(find({ 'data-conversation-start': true })).toHaveLength(0);
    expect(find({ 'data-testid': 'home-questions' })).toHaveLength(0);
    expect(view.root.findByType(HybridComposer)).toBe(composer);
  });

  it('gives pending decisions priority even before the first visible turn', () => {
    update({ threads: [thread([])], pendingApprovalsBySession: {
      [id]: [{session_id:id, approval_id:'approval', run_id:'r', title:'Review', detail:'', options:[]}],
    } });
    mount();
    expect(find({ 'data-testid': 'home-questions' })).toHaveLength(0);
    expect(find({id:'pending-approvals-anchor'})).toHaveLength(1);
  });
});

describe('mobile conversation and live author', () => {
  it('opens real threads and preview without changing desktop pane preferences', () => {
    const choose = vi.fn(), preview = vi.fn();
    const other = { ...thread([]), id: 'side', cuemeshSessionId: 'side', title: 'A side chat' };
    update({ threads: [thread([]), other], selectThread: choose });
    function Header() {
      const [open, setOpen] = useState(false);
      return h(MobileConversationBar, { open, setOpen, onPreview: preview });
    }
    const dialog = { showModal: vi.fn(), close: vi.fn() };
    act(() => { view = create(h(Header), { createNodeMock: (node: { type: string }) => node.type === 'dialog' ? dialog : null }); });
    const click = (label: string) => act(() => view.root.findByProps({ 'aria-label': label }).props.onClick());
    expect(view.root.findAllByProps({ className: 'dc-persona dcc-persona-css-motion' })).toHaveLength(1);
    click('conversationNav.open');
    expect(dialog.showModal).toHaveBeenCalledOnce();
    act(() => view.root.findByProps({ children: 'A side chat' }).parent.props.onClick());
    expect(choose).toHaveBeenCalledWith('side');
    expect(dialog.close).toHaveBeenCalledOnce();
    expect(view.root.findAllByProps({ className: 'dc-persona dcc-persona-css-motion' })).toHaveLength(1);
    click('conversationNav.preview');
    expect(preview).toHaveBeenCalledOnce();
    expect(useWorkbenchStore.getState()).toMatchObject({ sidebarCollapsed: true, rightPaneCollapsed: true });
  });

  it('renders and closes a mobile preview even when the desktop split is collapsed', () => {
    const onMobileClose = vi.fn();
    update({ activeRightTabId: 'tab-artifacts', rightPaneCollapsed: true });
    act(() => { view = create(h(RightMultiTabPane, { fillOverlay: true, onMobileClose })); });
    act(() => view.root.findByProps({ 'aria-label': 'conversationNav.back' }).props.onClick());
    expect(onMobileClose).toHaveBeenCalledOnce();
    expect(useWorkbenchStore.getState().rightPaneCollapsed).toBe(true);
  });

  it('keeps text when playback is off, never infers approval from prose, and retires stale tool art', () => {
    vi.stubGlobal('localStorage', { getItem: () => 'off' });
    const live = turn('r', true);
    live.userText = 'waiting failed MCP CUA';
    update({ reasoningDisplayMode: 'hidden', threads: [thread([live])] });
    mount();
    expect(find({ 'data-turn-status': 'thinking' })).toHaveLength(1);
    expect(view.root.findAllByType('canvas')).toHaveLength(0);
    update({ threads: [thread([{ ...live, errorText: 'Disconnected' }])],
      runActivity: new Map([['r', { sessionId: id, state: 'mcp' }]]) });
    expect(find({ 'data-turn-status': 'failed' })).toHaveLength(1);
    expect(dots()).toBe(0);
    expect(JSON.stringify(view.toJSON())).not.toContain('/work.svg');
  });

  it('retires a settled empty assistant turn after cancellation instead of leaving a ghost header', () => {
    update({ reasoningDisplayMode: 'hidden', threads: [thread([turn('cancelled')])] });
    mount();
    expect(find({ 'data-assistant-turn': true })).toHaveLength(0);
  });

  it('does not render an empty author header while a cancelled turn is still marked streaming but idle', () => {
    update({
      reasoningDisplayMode: 'hidden',
      threads: [thread([turn('cancelled', true)])],
      runActivity: new Map([['cancelled', { sessionId: id, state: 'idle' }]]),
    });
    mount();
    expect(find({ 'data-assistant-turn': true })).toHaveLength(0);
    expect(find({ 'data-testid': 'muse-typing-indicator' })).toHaveLength(0);
  });

  it('does not render an empty author header for activity that the trace disclosure filters out', () => {
    const internalOnly = {
      ...turn('internal-only'),
      steps: [{ id: 'step_cuemesh_internal', text: 'CueMesh run opened', status: 'done' as const }],
    };
    update({ reasoningDisplayMode: 'minimal', threads: [thread([internalOnly])] });
    mount();
    expect(find({ 'data-assistant-turn': true })).toHaveLength(0);
  });

  it.each(['minimal', 'expanded', 'steps_only', 'hidden'] as const)(
    'shows one busy indicator, suppresses it for approvals, failures and stop in %s', mode => {
      const live = turn('r', true);
      live.steps = [{ id: 't', text: 'done failed approval mcp__test__call', status: 'running' }];
      update({ reasoningDisplayMode: mode, threads: [thread([live])] });
      mount();
      expect(dots()).toBe(1);
      expect(JSON.stringify(view.toJSON())).not.toContain('/work.svg');
      const approval = { run_id: 'r', session_id: id, approval_id: 'a', title: 'x', detail: '', options: [] };
      update({ pendingApprovalsBySession: { [id]: [approval] } });
      expect(dots()).toBe(0);
      expect(find({ 'data-testid': 'muse-typing-indicator' })).toHaveLength(0);
      expect(find({ 'data-turn-status': 'waiting' })).toHaveLength(1);
      expect(JSON.stringify(view.toJSON())).not.toMatch(/正在运行|animate-spin/);
      update({ pendingApprovalsBySession: {}, runActivity: new Map([['r', { sessionId: id, state: 'failed' }]]) });
      expect(dots()).toBe(0);
      expect(find({ 'data-turn-status': 'failed' })).toHaveLength(1);
      update({ threads: [thread([turn('r')])], runActivity: new Map() });
      expect(dots()).toBe(0);
      expect(view.root.findAllByType('canvas')).toHaveLength(0);
    },
  );

  it('keeps the latest author at 36px through playback, settlement and static history', () => {
    const old = turn('prior');
    update({ threads: [thread([old, turn('r', true)])], runActivity: new Map([['r', { sessionId: id, state: 'cua' }]]) });
    mount();
    const author = () => view.root.findByProps({ 'data-turn-anchor': 'r' }).findAllByType('img')[0].props;
    expect(author()).toMatchObject({ width: 36, src: '/branding/voxy/fold/work.svg' });
    const settled = { ...turn('r'), replyMarkdown: 'Settled reply' };
    update({ threads: [thread([old, settled])], lastResult: { sessionId: id, runId: 'r', state: 'success' } });
    expect(author()).toMatchObject({ width: 36, src: '/branding/voxy/fold/happy.svg' });
    expect(view.root.findAllByProps({ className: 'dc-persona shrink-0 object-contain dcc-persona-css-motion' }).length).toBeGreaterThanOrEqual(1);
    update({ lastResult: undefined });
    expect(author()).toMatchObject({ width: 36, loading: 'lazy' });
    expect(view.root.findAllByType('canvas')).toHaveLength(0);
  });
});
