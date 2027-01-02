import { act, createElement as h, useState } from 'react';
import { create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MobileConversationBar } from '../../components/mobile/MobileConversationBar';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import { sessionPolicyScope, useSessionPolicyStore, type SessionPolicy } from '../../stores/sessionPolicy';
import { failedPanelTurn } from '../../stores/panelSendFailure';
import type { ChatTurn, WorkbenchThread } from '../../types/workbench';
import { RightMultiTabPane } from './RightMultiTabPane';
import { CenterChatPane } from './CenterChatPane';
import { HybridComposer } from './HybridComposer';
import { useChatLayout, type ChatLayout } from './useChatLayout';

const copyReply = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock('../../lib/copyTextToClipboard', () => ({ copyTextToClipboard: copyReply }));
vi.mock('./HybridComposer', () => ({ HybridComposer: () => null }));
vi.mock('../../components/artifacts/ThreadOutputsAndIssueControls', () => ({
  ThreadIssueHeaderPill: () => null, ThreadOutputsHeaderControl: () => null,
}));
vi.mock('../../components/subagents/SubagentSessionSplitSurface', () => ({ SubagentsHeaderControl: () => null }));
vi.mock('../../components/handoffs/DurableHandoffList', () => ({ DurableHandoffList: () => null }));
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
const dots = () => find({ className: 'av-agent-dots' }).length;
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
  useSessionPolicyStore.getState().clear();
  useWorkbenchStore.setState(initial, true);
  vi.unstubAllGlobals();
});

describe('chat start layout', () => {
  it('composes a desktop landing around the same editor, preserving it through Minimal and a running turn', () => {
    let layout: ChatLayout;
    function Desktop() {
      layout = useChatLayout({
        state: useWorkbenchStore(), active: true, width: 1440, widePreview: false, leaveWidePreview: () => {},
      });
      return h(CenterChatPane, { chat: layout });
    }
    update({ workspaceMode: 'muse', threads: [thread([])], layoutOverrides: {}, composerText: 'draft' });
    act(() => { view = create(h(Desktop)); });
    const composer = view.root.findByType(HybridComposer);
    const home = () => find({ 'data-creative-home': true });
    const header = () => view.root.findAllByType('header');
    expect(home()).toHaveLength(1);
    expect(header()).toHaveLength(1);
    expect(find({ 'data-home-workflow': 'materials' })).toHaveLength(1);
    expect(find({ 'data-home-shortcut': 'reference' })).toHaveLength(1);
    act(() => { layout.selectLayout('minimal'); });
    expect(home()).toHaveLength(1);
    expect(header()).toHaveLength(0);
    expect(find({ 'data-home-workflow': 'materials' })).toHaveLength(0);
    expect(find({ 'data-home-shortcut': 'reference' })).toHaveLength(0);
    expect(find({ 'data-home-action': 'plan' })).toHaveLength(0);
    expect(view.root.findByType(HybridComposer)).toBe(composer);
    update({ threads: [thread([turn('first', true)])] });
    expect(home()).toHaveLength(0);
    expect(find({ 'data-turn-anchor': 'first' })).toHaveLength(1);
    const pending = { session_id: id, approval_id: 'confirm', run_id: 'first', title: 'Review', detail: '', options: [] };
    update({ pendingApprovalsBySession: { [id]: [pending] } });
    expect(find({ id: 'pending-approvals-anchor' })).toHaveLength(1);
    act(() => { layout.toggleHeader(); });
    expect(header()).toHaveLength(1);
    act(() => { layout.selectLayout('standard'); });
    expect(find({ 'data-home-workflow': 'materials' })).toHaveLength(0);
    expect(view.root.findByType(HybridComposer)).toBe(composer);
    expect(useWorkbenchStore.getState()).toMatchObject({ composerText: 'draft', activeThreadId: id });
  });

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

  it('requires choosing the DCC again without offering a retry on a replacement process', () => {
    update({ threads: [thread([{ ...turn('replaced'), errorText: 'dcc_target_changed' }])] });
    mount();
    const card = view.root.findByProps({ 'data-testid': 'failed-turn-recovery-card' });
    expect(card.findAllByType('button')).toHaveLength(0);
    expect(JSON.stringify(view.toJSON())).toContain('chat.dccTargetUnavailable');
  });

  it('offers one manual recovery action after a policy change without showing private revisions', () => {
    const errorText = 'Session policy revision changed before dispatch (private-input)';
    update({ threads: [thread([{ ...turn('stale'), errorText }])] });
    mount();
    const card = view.root.findByProps({ 'data-testid': 'failed-turn-recovery-card' });
    expect(card.findAllByType('button')).toHaveLength(1);
    expect(card.findAllByType('details')).toHaveLength(0);
    expect(JSON.stringify(view.toJSON())).toContain('chat.failure.policyChangedHint');
    expect(JSON.stringify(view.toJSON())).not.toContain('private-input');
  });

  it.each(['hidden', 'expanded'] as const)('keeps legacy failures private in %s mode, including details and copy', async mode => {
    const failure = {
      ...turn('historic'), errorText: 'unexpected status 400 invalid_request_error\nfolder/sample.asset --private-input',
    };
    update({ reasoningDisplayMode: mode, showToast: vi.fn(), threads: [thread([JSON.parse(JSON.stringify(failure))])] });
    mount();
    const card = view.root.findByProps({ 'data-testid': 'failed-turn-recovery-card' });
    expect(card.findAllByType('button')).toHaveLength(2);
    const details = card.findByType('details');
    expect(details.findByType('pre').children.join('')).toBe('HTTP 400 (invalid_request_error)');
    expect(JSON.stringify(view.toJSON())).not.toMatch(/sample\.asset|private-input|folder\//);
    copyReply.mockClear();
    await act(async () => { await view.root.findByProps({ 'aria-label': 'chat.copyReply' }).props.onClick(); });
    expect(copyReply).toHaveBeenCalledWith('chat.failure.genericTitle\nchat.failure.genericHint\nHTTP 400 (invalid_request_error)');
  });

  it.each(['hidden', 'expanded'] as const)('shows one panel send error and no blind retry in %s mode', mode => {
    const panel = { app: 'maya', id: 'a0000001-0000-4000-8000-000000000001', pid: 101,
      origin: 'http://127.0.0.1:7474' };
    const failure = (unconfirmed: boolean) => failedPanelTurn({
      ...turn('local'), runId: undefined,
      errorText: unconfirmed ? 'Unconfirmed · CueMesh HTTP 503 private-input' : 'private-input',
    }, { panel, threadId: id, unconfirmed, notice: 'DCC is unavailable' });
    update({ reasoningDisplayMode: mode, threads: [thread([failure(false)])] });
    mount();
    for (const unconfirmed of [false, true]) {
      update({ threads: [thread([failure(unconfirmed)])] });
      const card = view.root.findByProps({ 'data-testid': 'failed-turn-recovery-card' });
      expect(find({ 'data-testid': 'muse-failed-indicator' })).toHaveLength(0);
      expect(find({ 'data-testid': 'chat-read-receipt' })).toHaveLength(0);
      expect(card.findAllByType('button').map(item => item.children.join(''))).toEqual([
        unconfirmed ? 'chat.runReview.confirm' : 'chat.failure.dismissSendFailure',
      ]);
      expect(JSON.stringify(view.toJSON())).toContain(unconfirmed ? 'HTTP 503' : 'DCC is unavailable');
      expect(JSON.stringify(view.toJSON())).not.toContain('private-input');
    }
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

  it('shows only the selected session activity and retires the shared mobile indicator on approval', () => {
    const side = { ...thread([turn('tool', true)]), id: 'side', cuemeshSessionId: 'side', title: 'Side chat' };
    const onClose = vi.fn();
    update({ threads: [thread([]), side], activeThreadId: 'side',
      runActivity: new Map([['tool', { sessionId: 'side', state: 'searching' }]]) });
    act(() => { view = create(h(MobileConversationBar, { open: true, setOpen: onClose, onPreview: vi.fn() })); });
    expect(dots()).toBe(1);
    update({ pendingApprovalsBySession: { side: [{
      run_id: 'tool', session_id: 'side', approval_id: 'review', title: 'Review', detail: '', options: [],
    }] } });
    expect(dots()).toBe(0);
    expect(JSON.stringify(view.toJSON())).toContain('personaStatus.waiting');
    update({ pendingApprovalsBySession: {}, runActivity: new Map([['tool', { sessionId: 'side', state: 'failed' }]]) });
    expect(dots()).toBe(0);
    expect(JSON.stringify(view.toJSON())).toContain('personaStatus.failed');
    const filter = view.root.findByProps({ type: 'search' });
    act(() => filter.props.onChange({ currentTarget: { value: 'no results' } }));
    expect(JSON.stringify(view.toJSON())).toContain('conversationNav.noMatch');
    act(() => view.root.findByType('dialog').props.onCancel());
    expect(onClose).toHaveBeenCalledWith(false);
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

  it('keeps the same turn through reconnect and cancellation without announcing a completed tool', () => {
    const live = { ...turn('r', true), reconnecting: true, replyMarkdown: 'Partial' };
    update({ threads: [thread([live])], reasoningDisplayMode: 'hidden' });
    mount();
    const anchor = view.root.findByProps({ 'data-turn-anchor': 'r' });
    expect(find({ 'data-turn-status': 'reconnecting' })).toHaveLength(1);
    expect(dots()).toBe(0);
    update({ threads: [thread([{ ...live, streaming: false, reconnecting: false, interrupted: true }])] });
    expect(find({ 'data-turn-status': 'cancelled' })).toHaveLength(1);
    expect(view.root.findByProps({ 'data-turn-anchor': 'r' })).toBe(anchor);
    expect(find({ 'data-testid': 'muse-failed-indicator' })).toHaveLength(0);
  });

  it('distinguishes an image upload failure from a local file read failure in the thread', () => {
    const message = turn('images');
    message.imageRefs = (['uploading', 'ready', 'failed'] as const).map(uploadState => ({
      id: uploadState, kind: 'upload', name: uploadState + '.png', mimeType: 'image/png',
      base64Data: 'iVBORw0KGgo=', dataUrl: 'data:image/png;base64,iVBORw0KGgo=', uploadState,
    }));
    update({ threads: [thread([message])] });
    mount();
    const captions = find({ className: 'dc-caption' }).map(caption =>
      caption.findByProps({ role: 'status' }).children.join(''));
    expect(captions).toEqual([
      expect.stringContaining('chat.attachments.uploading'),
      expect.stringContaining('chat.attachments.ready'),
      expect.stringContaining('chat.attachments.uploadFailed'),
    ]);
  });

  it.each(['hidden', 'minimal', 'expanded', 'steps_only'] as const)(
    'renders no failed-turn card for a normal completed or recovered-tool reply in %s mode', mode => {
      const completed = { ...turn('ok'), replyMarkdown: 'Hello, I am ready.' };
      update({ reasoningDisplayMode: mode, threads: [thread([completed])] });
      mount();
      expect(find({ 'data-testid': 'failed-turn-recovery-card' })).toHaveLength(0);
      expect(find({ 'data-testid': 'muse-failed-indicator' })).toHaveLength(0);
      expect(find({ 'data-testid': 'copy-failure-diagnostics' })).toHaveLength(0);

      const recovered = {
        ...turn('recovered'), replyMarkdown: 'Done',
        steps: [{ id: 'tool', status: 'failed' as const, text: 'HTTP 504 timeout' }],
      };
      update({
        threads: [thread([recovered])],
        lastResult: { sessionId: id, runId: 'recovered', state: 'success' },
      });
      expect(find({ 'data-testid': 'failed-turn-recovery-card' })).toHaveLength(0);
      expect(find({ 'data-testid': 'muse-failed-indicator' })).toHaveLength(0);
      expect(find({ 'data-testid': 'copy-failure-diagnostics' })).toHaveLength(0);
    },
  );

  it.each(['hidden', 'minimal', 'expanded', 'steps_only'] as const)(
    'renders exactly one recovery card for a failed step without a reply in %s mode', mode => {
      const stepOnly = {
        ...turn('step-fail'), runStatus: 'failed' as const,
        steps: [{ id: 'tool', status: 'failed' as const, text: 'HTTP 504 timeout' }],
      };
      update({ reasoningDisplayMode: mode, threads: [thread([stepOnly])] });
      mount();
      expect(find({ 'data-testid': 'failed-turn-recovery-card' })).toHaveLength(1);
      expect(find({ 'data-testid': 'muse-failed-indicator' })).toHaveLength(0);
      const copyButtons = find({ 'data-testid': 'failed-turn-recovery-card' })[0]
        .findAllByType('button').filter(button => button.findAllByType('span')
          .some(span => span.children.join('') === 'chat.failure.copyDiagnostics'));
      expect(copyButtons).toHaveLength(1);
      expect(JSON.stringify(view.toJSON())).toContain('chat.failure.timeoutHint');
      expect(JSON.stringify(view.toJSON())).toContain('chat.startFreshBtn');
    },
  );

  it.each(['hidden', 'expanded'] as const)(
    'allows only run review for an uncertain 409 step and keeps Retry disabled in %s mode', mode => {
      const uncertain = {
        ...turn('uncertain'), errorText: 'Run failed',
        steps: [{ id: 'tool', status: 'failed' as const, text: 'HTTP 409 unconfirmed prompt outcome' }],
      };
      update({ reasoningDisplayMode: mode, threads: [thread([uncertain])] });
      mount();
      expect(find({ 'data-testid': 'failed-turn-recovery-card' })).toHaveLength(1);
      expect(find({ 'data-testid': 'muse-failed-indicator' })).toHaveLength(0);
      expect(JSON.stringify(view.toJSON())).toContain('chat.failure.reconciliationHint');
      const buttons = find({ 'data-testid': 'failed-turn-recovery-card' })[0]
        .findAllByType('button').map(button => button.findAllByType('span').map(span => span.children.join('')).join('') || button.children.join(''));
      expect(buttons).toContain('chat.failure.reviewBtn');
      expect(buttons).not.toContain('chat.failure.retryBtn');
      expect(buttons).toContain('chat.startFreshBtn');
    },
  );

  it.each(['hidden', 'minimal', 'expanded', 'steps_only'] as const)(
    'keeps confirmed file edits actionable without a text or image reply in %s mode', reasoningDisplayMode => {
      const open = vi.fn();
      const result = turn('edit');
      const file = { id: 'file', name: 'mesh.ts', path: 'src/mesh.ts', tag: '</>' as const };
      result.steps = [
        { id: 'write', status: 'running', text: 'Edit mesh', file },
        { id: 'failed', status: 'failed', text: 'Edit scene', file: { ...file, name: 'scene.ts', path: 'src/scene.ts' } },
      ];
      update({ reasoningDisplayMode, threads: [thread([result])], openFileInRightPane: open });
      mount();
      const cards = () => find({ 'data-testid': 'turn-file-edits-card' });
      expect(cards()).toHaveLength(0);
      update({ threads: [thread([{ ...result, steps: [
        { ...result.steps[0], status: 'done' },
        { id: 'other', status: 'done', text: 'Write file', file: { ...file, name: 'result.cmd', path: 'src/result.cmd' } },
      ] }])] });
      expect(cards()).toHaveLength(1);
      const rows = cards()[0].findAllByType('button').filter(button => button.props.disabled !== undefined);
      expect(rows.map(row => row.props.disabled)).toEqual([false, true]);
      expect(open).not.toHaveBeenCalled();
      act(() => rows[0].props.onClick());
      expect(open).toHaveBeenCalledExactlyOnceWith(file.path, file.name);
    },
  );

  it('allows recognized extensionless edits without trusting the display name or enabling unknown binaries', () => {
    const open = vi.fn();
    const result = turn('config');
    result.steps = ['build/Makefile', 'pack/Dockerfile', 'build/unknown', 'build/test.cmd'].map((path, i) => ({
      id: 'change-' + i, status: 'done' as const, text: 'Write file',
      file: { id: 'file-' + i, path, name: 'Makefile', tag: '</>' as const },
    }));
    update({ reasoningDisplayMode: 'hidden', threads: [thread([result])], openFileInRightPane: open });
    mount();
    const rows = find({ 'data-testid': 'turn-file-edits-card' })[0]
      .findAllByType('button').filter(button => button.props.disabled !== undefined);
    expect(rows.map(row => row.props.disabled)).toEqual([false, false, true, true]);
    expect(open).not.toHaveBeenCalled();
    act(() => rows[1].props.onClick());
    expect(open).toHaveBeenCalledWith('pack/Dockerfile', expect.any(String));
  });

  it('retires a settled empty assistant turn after cancellation instead of leaving a ghost header', () => {
    update({ reasoningDisplayMode: 'hidden', threads: [thread([turn('cancelled')])] });
    mount();
    expect(find({ 'data-assistant-turn': true })).toHaveLength(0);
  });

  it('copies only public status and field information from rejected history', async () => {
    copyReply.mockClear();
    const rejected = 'chat.failure.inputRejectedTitle\nchat.failure.inputRejectedHint\nCueMesh HTTP 422';
    update({ showToast: vi.fn() });
    const message = (id: string, field: string) => ({
      ...turn(id), errorText: `CueMesh HTTP 422 (${field}): private-file.txt`, failedAtMs: Date.now(),
    });
    update({ threads: [thread([message('replay', 'private-file.txt')])] });
    mount();
    const copy = async () => {
      const button = view.root.findByProps({ 'aria-label': 'chat.copyReply' });
      await act(async () => { await button.props.onClick(); });
    };
    await copy();
    expect(copyReply).toHaveBeenLastCalledWith(rejected);
    expect(JSON.stringify(view.toJSON())).not.toContain('private-file.txt');
    update({ threads: [thread([message('valid', 'options.model')])] });
    await copy();
    expect(copyReply).toHaveBeenLastCalledWith(rejected + ' (options.model)');
    expect(JSON.stringify(copyReply.mock.calls)).not.toContain('private-file.txt');
    expect(JSON.stringify(view.toJSON())).not.toContain('private-file.txt');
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

  it('renders only redacted technical details in expanded failure cards and history replay', () => {
    const raw =
      'HTTP 400 invalid_request_error: failed running pwsh Get-SynthSecret on C:\\synthetic\\dir\\payload.txt --custom-marker=LEAK_TOKEN_991';
    const failedTurn = { ...turn('failed-live'), errorText: raw, failedAtMs: Date.now() };
    update({ reasoningDisplayMode: 'hidden', threads: [thread([failedTurn])] });
    mount();

    const checkRendered = () => {
      const card = view.root.findByProps({ 'data-testid': 'failed-turn-recovery-card' });
      const details = card.findByType('details');
      const preText = details.findByType('pre').children.join('');
      expect(preText).toBe('HTTP 400 (invalid_request_error)');
      const serialized = JSON.stringify(view.toJSON());
      for (const marker of ['C:\\synthetic', 'payload.txt', 'pwsh', 'Get-SynthSecret', '--custom-marker', 'LEAK_TOKEN_991']) {
        expect(serialized).not.toContain(marker);
      }
      expect(card.findAllByType('button').length).toBeGreaterThanOrEqual(2);
    };

    checkRendered();

    // Simulate reloading/replaying the same historical prompt.failed payload from CueMesh
    act(() => {
      view.unmount();
    });
    update({
      reasoningDisplayMode: 'hidden',
      threads: [thread([{ ...turn('failed-replay'), errorText: raw, failedAtMs: Date.now() - 60_000 }])],
    });
    mount();
    checkRendered();
  });

  it.each([
    ['HTTP 401 Unauthorized: secret /synthetic/private/fixture', 'chat.failure.runtimeAuthHint', 'auth_failed', false],
    ['permission denied: read /synthetic/private/fixture --flag=SECRET_9', 'chat.failure.runtimePermissionHint', 'permission_denied', false],
    ['connection lost while contacting CueMesh', 'chat.failure.runtimeTransportHint', 'transport_disconnected', false],
    ['provider_failed: unknown runtime error', 'chat.failure.runtimeTurnHint', 'provider_failed', true],
  ])('classifies runtime failure into an actionable card in both display modes: %s', async (errorText, hintKey, reason, canRetry) => {
    const expectedTitle = 'chat.failure.runtimeTitle';
    for (const mode of ['hidden', 'expanded'] as const) {
      copyReply.mockClear();
      const failedTurn = {
        ...turn('runtime-failure'), errorText, failedAtMs: Date.now(),
        steps: [{ id: 's1', status: 'failed' as const, text: errorText }],
      };
      update({ reasoningDisplayMode: mode, showToast: vi.fn(), threads: [thread([failedTurn])] });
      mount();
      const card = view.root.findByProps({ 'data-testid': 'failed-turn-recovery-card' });
      const serialized = JSON.stringify(view.toJSON());
      expect(serialized).toContain(expectedTitle);
      expect(serialized).toContain(hintKey);
      expect(serialized).not.toMatch(/SECRET_9|\/synthetic\/private/);
      const buttons = card.findAllByType('button');
      const buttonText = (button: (typeof buttons)[number]): string => {
        const texts: string[] = [];
        const walk = (node: unknown) => {
          if (typeof node === 'string') texts.push(node);
          else if (Array.isArray(node)) node.forEach(walk);
          else if (node && typeof node === 'object') {
            const element = node as { props?: { children?: unknown } };
            if (element.props && 'children' in element.props) walk(element.props.children);
          }
        };
        walk(button.props.children);
        return texts.join('');
      };
      const retryButton = buttons.find(button => buttonText(button).includes('chat.failure.retryBtn'));
      expect(Boolean(retryButton)).toBe(canRetry);
      const copyButton = buttons.find(button => button.props['data-testid'] === 'copy-failure-diagnostics');
      await act(async () => { await copyButton!.props.onClick(); });
      expect(copyReply).toHaveBeenCalledTimes(1);
      const payload = JSON.parse(copyReply.mock.calls[0][0] as string);
      expect(payload).toMatchObject({
        outcome: 'failed', reason, agent_id: lead, request_id: 'runtime-failure',
        recovered_by_new_context: false,
      });
      expect(JSON.stringify(payload)).not.toMatch(/SECRET_9|\/synthetic\/private/);
      act(() => { view.unmount(); });
    }
  });

  it.each(['hidden', 'expanded'] as const)(
    'keeps the activity trace available on failed turns in %s mode', mode => {
      const failedTurn = {
        ...turn('trace-fail'), runStatus: 'failed' as const, errorText: 'Failed',
        steps: [{ id: 'tool', status: 'failed' as const, text: 'HTTP 504 timeout' }],
      };
      update({ reasoningDisplayMode: mode, threads: [thread([failedTurn])] });
      mount();
      expect(find({ 'data-testid': 'failed-turn-recovery-card' })).toHaveLength(1);
      expect(find({ 'data-testid': 'muse-failed-indicator' })).toHaveLength(0);
      if (mode === 'expanded') {
        expect(find({ 'data-testid': 'activity-trace-disclosure' })).toHaveLength(1);
      }
    },
  );

  it('shows a recovery card and copy action for step-only permission and transport failures', () => {
    for (const [step, hintKey] of [
      ['permission denied: read /synthetic/private/fixture', 'chat.failure.runtimePermissionHint'],
      ['connection lost while contacting CueMesh', 'chat.failure.runtimeTransportHint'],
    ] as const) {
      const failedTurn = {
        ...turn('step-runtime'), runStatus: 'failed' as const,
        steps: [{ id: 'tool', status: 'failed' as const, text: step }],
      };
      update({ reasoningDisplayMode: 'hidden', threads: [thread([failedTurn])] });
      mount();
      expect(find({ 'data-testid': 'failed-turn-recovery-card' })).toHaveLength(1);
      expect(JSON.stringify(view.toJSON())).toContain(hintKey);
      expect(find({ 'data-testid': 'copy-failure-diagnostics' })).toHaveLength(1);
      act(() => { view.unmount(); });
    }
  });

  it.each(['hidden', 'expanded'] as const)(
    'gates retry on an unconfirmed step in any position in %s mode', mode => {
      for (const ordered of [false, true]) {
        const steps = ordered
          ? [
              { id: 'step_cuemesh_run_1', status: 'failed' as const, text: 'CueMesh Run · codex (run_1)' },
              { id: 'tool-1', status: 'failed' as const, text: 'HTTP 504 timeout' },
              { id: 'tool-2', status: 'failed' as const, text: 'HTTP 409 unconfirmed prompt outcome' },
            ]
          : [
              { id: 'step_cuemesh_run_1', status: 'failed' as const, text: 'CueMesh Run · codex (run_1)' },
              { id: 'tool-1', status: 'failed' as const, text: 'HTTP 409 unconfirmed prompt outcome' },
              { id: 'tool-2', status: 'failed' as const, text: 'HTTP 504 timeout' },
            ];
        const failedTurn = { ...turn('multi-step'), errorText: 'Failed', steps };
        update({ reasoningDisplayMode: mode, threads: [thread([failedTurn])] });
        mount();
        const card = find({ 'data-testid': 'failed-turn-recovery-card' })[0];
        expect(card.findAllByProps({ 'data-testid': 'review-run-status' })).toHaveLength(1);
        expect(JSON.stringify(view.toJSON())).toContain('chat.failure.reconciliationHint');
        expect(JSON.stringify(view.toJSON())).not.toContain('chat.failure.retryBtn');
        act(() => { view.unmount(); });
      }
    },
  );

  it('does not show a failure card for recovered tool failures outside the latest result marker', () => {
    const recovered = {
      ...turn('recovered'), runStatus: 'completed' as const, replyMarkdown: 'Verified reply',
      steps: [
        { id: 'step_cuemesh_run_1', status: 'failed' as const, text: 'CueMesh Run · codex (run_1)' },
        { id: 'tool-1', status: 'failed' as const, text: 'HTTP 504 timeout' },
      ],
    };
    for (const turns of [
      [recovered, turn('newer')],
      [recovered],
    ]) {
      for (const mode of ['hidden', 'expanded'] as const) {
        update({ reasoningDisplayMode: mode, threads: [thread(turns)], lastResult: undefined });
        mount();
        expect(find({ 'data-testid': 'failed-turn-recovery-card' })).toHaveLength(0);
        expect(find({ 'data-testid': 'muse-failed-indicator' })).toHaveLength(0);
        expect(find({ 'data-turn-id': 'recovered' })).toHaveLength(1);
        act(() => { view.unmount(); });
      }
    }
  });

  it('keeps a streaming recovering turn free of failure cards', () => {
    const streaming = {
      ...turn('streaming-recover', true),
      steps: [
        { id: 'step_cuemesh_run_1', status: 'running' as const, text: 'CueMesh Run · codex (run_1)' },
        { id: 'tool-1', status: 'failed' as const, text: 'HTTP 504 timeout' },
      ],
    };
    update({ reasoningDisplayMode: 'hidden', threads: [thread([streaming])] });
    mount();
    expect(find({ 'data-testid': 'failed-turn-recovery-card' })).toHaveLength(0);
    expect(find({ 'data-testid': 'muse-typing-indicator' })).toHaveLength(1);
  });

  it.each([
    ['hidden', 'workspace_root_denied'],
    ['hidden', 'Codex broadened workspace-write sandbox with an extra writable root outside the session workspace'],
    ['expanded', 'workspace_root_denied'],
    ['expanded', 'Codex returned an unverifiable writable root on sandbox workspace-write'],
  ] as const)('shows root-denial guidance instead of a blind retry in %s mode for %s', (mode, errorText) => {
    const failure = { ...turn('root-denied'), errorText };
    update({ reasoningDisplayMode: mode, showToast: vi.fn(), threads: [thread([failure])] });
    mount();
    const card = view.root.findByProps({ 'data-testid': 'failed-turn-recovery-card' });
    expect(card.findAllByType('button')).toHaveLength(0);
    const text = JSON.stringify(view.toJSON());
    expect(text).toContain('chat.failure.workspaceRootDeniedTitle');
    expect(text).toContain('chat.failure.workspaceRootDeniedHint');
    expect(text).not.toContain('chat.failure.genericHint');
    expect(text).not.toContain('Codex');
  });

  it.each(['hidden', 'expanded'] as const)(
    'reclassifies generic failed turns as workspace_root_denied only when same-scope policy readback matches turn runId (%s mode)',
    (mode) => {
      const scope = sessionPolicyScope(id, lead)!;
      const rejectedPolicy: SessionPolicy = {
        account_id: 'account-1', session_id: id, provider: 'codex-app-server', revision: 2,
        sync_state: 'rejected', desired: null, configured: null, effective: null,
        revoked: false, proven_callable: false, rejection_reason: 'workspace_root_denied',
        rejection_run_id: 'root-reloaded',
        last_source: 'native_readback',
        capabilities: {
          provider: 'codex-app-server', can_readback_native: true, can_apply_permission_mode: true,
          can_apply_sandbox: true, can_apply_approval_policy: true,
          supported_permission_modes: ['read-only', 'workspace-write'],
          supported_permission_aliases: [], supported_approval_policies: ['on-request', 'never'],
          supported_sandboxes: ['read-only', 'workspace-write'],
        },
      };
      // Real CueMesh + Codex rejects extra writable roots asynchronously with a
      // generic run failure; only GET /policy carries rejection_reason + last_receipt.run_id.
      const genericFailure = { ...turn('root-reloaded'), runStatus: 'failed' as const, errorText: 'Failed' };
      useSessionPolicyStore.setState({
        state: { scope, status: 'ready', policy: rejectedPolicy, choices: [], canSave: false, error: 'unverified' },
        reviewRequest: null,
      });
      update({ reasoningDisplayMode: mode, showToast: vi.fn(), threads: [thread([genericFailure])] });
      mount();

      const card = view.root.findByProps({ 'data-testid': 'failed-turn-recovery-card' });
      expect(card.findAllByType('button')).toHaveLength(0);
      const text = JSON.stringify(view.toJSON());
      expect(text).toContain('chat.failure.workspaceRootDeniedTitle');
      expect(text).toContain('chat.failure.workspaceRootDeniedHint');
      expect(text).not.toContain('chat.failure.genericHint');
      expect(text).not.toContain('chat.failure.retryBtn');
      expect(text).not.toContain('chat.startFreshBtn');
      expect(text).not.toContain('chat.failure.copyDiagnostics');
      act(() => { view.unmount(); });

      // A mismatched or missing receipt run_id, or a turn without runId, must stay
      // a generic failed card rather than misattributing an unrelated root denial.
      for (const variant of [
        { policy: { ...rejectedPolicy, rejection_run_id: 'other-run-id' }, failedTurn: genericFailure },
        { policy: { ...rejectedPolicy, rejection_run_id: undefined }, failedTurn: genericFailure },
        { policy: rejectedPolicy, failedTurn: { ...genericFailure, runId: undefined } },
      ]) {
        useSessionPolicyStore.setState({
          state: { scope, status: 'ready', policy: variant.policy, choices: [], canSave: false, error: 'unverified' },
          reviewRequest: null,
        });
        update({ reasoningDisplayMode: mode, showToast: vi.fn(), threads: [thread([variant.failedTurn])] });
        mount();
        const mismatchText = JSON.stringify(view.toJSON());
        expect(mismatchText).not.toContain('chat.failure.workspaceRootDeniedTitle');
        expect(mismatchText).not.toContain('chat.failure.workspaceRootDeniedHint');
        expect(mismatchText).toContain('chat.failure.retryBtn');
        act(() => { view.unmount(); });
      }
    },
  );

  it('does not leak another session or older failed turn into workspace_root_denied classification', () => {
    const otherScope = sessionPolicyScope('other-session', lead)!;
    const otherRejectedPolicy: SessionPolicy = {
      account_id: 'account-1', session_id: 'other-session', provider: 'codex-app-server', revision: 2,
      sync_state: 'rejected', desired: null, configured: null, effective: null,
      revoked: false, proven_callable: false, rejection_reason: 'workspace_root_denied',
      rejection_run_id: 'other-scope-failure',
      last_source: 'native_readback',
      capabilities: {
        provider: 'codex-app-server', can_readback_native: true, can_apply_permission_mode: true,
        can_apply_sandbox: true, can_apply_approval_policy: true,
        supported_permission_modes: ['read-only', 'workspace-write'],
        supported_permission_aliases: [], supported_approval_policies: ['on-request', 'never'],
        supported_sandboxes: ['read-only', 'workspace-write'],
      },
    };
    const genericFailure = { ...turn('other-scope-failure'), runStatus: 'failed' as const, errorText: 'Failed' };
    useSessionPolicyStore.setState({
      state: { scope: otherScope, status: 'ready', policy: otherRejectedPolicy, choices: [], canSave: false, error: 'unverified' },
      reviewRequest: null,
    });
    update({ reasoningDisplayMode: 'expanded', showToast: vi.fn(), threads: [thread([genericFailure])] });
    mount();
    expect(JSON.stringify(view.toJSON())).not.toContain('chat.failure.workspaceRootDeniedTitle');
    expect(JSON.stringify(view.toJSON())).toContain('chat.failure.retryBtn');
    act(() => { view.unmount(); });

    // Even within the same session, an older failed turn before a newer turn keeps its own error.
    const sameScope = sessionPolicyScope(id, lead)!;
    useSessionPolicyStore.setState({
      state: {
        scope: sameScope,
        status: 'ready',
        policy: { ...otherRejectedPolicy, session_id: id, rejection_run_id: 'latest-failed' },
        choices: [],
        canSave: false,
        error: 'unverified',
      },
      reviewRequest: null,
    });
    const olderFailed = { ...turn('older-failed'), runStatus: 'failed' as const, errorText: 'HTTP 504 timeout' };
    const latestFailed = { ...turn('latest-failed'), runStatus: 'failed' as const, errorText: 'Failed' };
    update({ reasoningDisplayMode: 'expanded', showToast: vi.fn(), threads: [thread([olderFailed, latestFailed])] });
    mount();
    const cards = find({ 'data-testid': 'failed-turn-recovery-card' });
    expect(cards).toHaveLength(2);
    const collectText = (node: unknown): string => {
      if (typeof node === 'string' || typeof node === 'number') return String(node);
      if (!node || typeof node !== 'object') return '';
      const children = (node as { children?: unknown[] }).children;
      return Array.isArray(children) ? children.map(collectText).join(' ') : '';
    };
    expect(collectText(cards[0])).not.toContain('chat.failure.workspaceRootDeniedTitle');
    expect(collectText(cards[1])).toContain('chat.failure.workspaceRootDeniedTitle');
    expect(cards[1].findAllByType('button')).toHaveLength(0);
  });

  it.each(['hidden', 'expanded'] as const)(
    'preserves Review task status over later root-denied policy for reconciliation and uncertain turns (%s mode)',
    (mode) => {
      const scope = sessionPolicyScope(id, lead)!;
      const rejectedPolicy: SessionPolicy = {
        account_id: 'account-1', session_id: id, provider: 'codex-app-server', revision: 3,
        sync_state: 'rejected', desired: null, configured: null, effective: null,
        revoked: false, proven_callable: false, rejection_reason: 'workspace_root_denied',
        rejection_run_id: 'recon-direct',
        last_source: 'native_readback',
        capabilities: {
          provider: 'codex-app-server', can_readback_native: true, can_apply_permission_mode: true,
          can_apply_sandbox: true, can_apply_approval_policy: true,
          supported_permission_modes: ['read-only', 'workspace-write'],
          supported_permission_aliases: [], supported_approval_policies: ['on-request', 'never'],
          supported_sandboxes: ['read-only', 'workspace-write'],
        },
      };
      useSessionPolicyStore.setState({
        state: { scope, status: 'ready', policy: rejectedPolicy, choices: [], canSave: false, error: 'unverified' },
        reviewRequest: null,
      });

      const reconciliationCases = [
        { ...turn('recon-direct'), runStatus: 'failed' as const, errorText: 'needs_reconciliation' },
        {
          ...turn('recon-step'),
          runStatus: 'failed' as const,
          errorText: 'Failed',
          steps: [{ id: 'tool-1', status: 'failed' as const, text: 'HTTP 409 unconfirmed prompt outcome' }],
        },
      ];
      for (const failedTurn of reconciliationCases) {
        useSessionPolicyStore.setState({
          state: {
            scope,
            status: 'ready',
            policy: { ...rejectedPolicy, rejection_run_id: failedTurn.runId },
            choices: [],
            canSave: false,
            error: 'unverified',
          },
          reviewRequest: null,
        });
        update({ reasoningDisplayMode: mode, showToast: vi.fn(), threads: [thread([failedTurn])] });
        mount();
        const card = view.root.findByProps({ 'data-testid': 'failed-turn-recovery-card' });
        expect(card.findAllByProps({ 'data-testid': 'review-run-status' })).toHaveLength(1);
        const text = JSON.stringify(view.toJSON());
        expect(text).toContain('chat.failure.reconciliationHint');
        expect(text).not.toContain('chat.failure.workspaceRootDeniedTitle');
        expect(text).not.toContain('chat.failure.workspaceRootDeniedHint');
        act(() => { view.unmount(); });
      }

      // Uncertain readback ('Run status unavailable') and active thread runReview
      // must also never be overwritten into a root-denial card.
      const unavailableTurn = { ...turn('uncertain-read'), runStatus: 'failed' as const, errorText: 'Run status unavailable' };
      update({ reasoningDisplayMode: mode, showToast: vi.fn(), threads: [thread([unavailableTurn])] });
      mount();
      expect(JSON.stringify(view.toJSON())).not.toContain('chat.failure.workspaceRootDeniedTitle');
      act(() => { view.unmount(); });

      const activeReviewThread = {
        ...thread([{ ...turn('generic-with-review'), runStatus: 'failed' as const, errorText: 'Failed' }]),
        runReview: { sessionId: id, agentId: lead, connection: 0 },
      };
      update({ reasoningDisplayMode: mode, showToast: vi.fn(), threads: [activeReviewThread] });
      mount();
      expect(JSON.stringify(view.toJSON())).not.toContain('chat.failure.workspaceRootDeniedTitle');
    },
  );
});
