// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('../../components/ModelProviderLogo', () => ({ ModelProviderLogo: () => null }));
import type { ChatTurn, WorkbenchThread } from '../../types/workbench';
import type { ReasoningDisplayMode } from '../../types/ecosystem';
import { renderedConversation } from '../../lib/conversationDisplay';
import { readSavedConversationDisplay, useWorkbenchStore as store } from '../../stores/useWorkbenchStore';
import { CenterChatPane } from './CenterChatPane';
import { ExternalActivityTrace } from './ExternalActivityTrace';
import { ConversationDisplayCard } from './settings/ConversationDisplayCard';
import { conversationSnapshot } from './assistant/conversationActions';

const original = store.getState();
const id = 'session-display';
const agentId = 'artist';
let root: Root;
function example(): ChatTurn {
  return {
    id: 'turn', runId: 'run', agentId, userText: 'Review', timestamp: '',
    streaming: false, thoughtDurationSec: '1', thoughtText: 'never-render-private',
    steps: [
      { id: 'first', kind: 'summary', text: 'Start checks', status: 'done' },
      { id: 'cmd1', toolName: 'exec_command', text: 'git status --short', status: 'done', command: { elapsedMs: 100, exitCode: 0 } },
      { id: 'last', kind: 'summary', text: 'Finish checks', status: 'done' },
      { id: 'cmd2', toolName: 'exec_command', text: 'cargo test private-argument', status: 'failed', command: { elapsedMs: 200, exitCode: 1 } },
    ],
    replyMarkdown: 'Public reply', skillChips: [], fileRefs: [], dccRefs: [], imageRefs: [], steeredNotes: [],
  };
}

function thread(turn: ChatTurn): WorkbenchThread {
  return { id, cuemeshSessionId: id, agentId, title: 'Review', turns: [turn],
    updatedAt: '', eventCursor: 0, running: !!turn.streaming, activeRunId: turn.streaming ? turn.runId : undefined };
}

function Transcript() {
  const mode = store(s => s.reasoningDisplayMode);
  const row = store(s => s.threads[0].turns[0]);
  return <>
    <ConversationDisplayCard mode={mode} onChange={store.getState().setReasoningDisplayMode} />
    <CenterChatPane mobile />
    <aside id="external">
      <ExternalActivityTrace sessionId="other" messageId="external" duration="1s"
        tools={['exec_command', 'read_file', 'invalid --private-argument']} />
      <p>{row.replyMarkdown}</p>
    </aside>
  </>;
}

beforeEach(() => {
  // No service is allowed in the offline rendering suite.
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', async () => { throw new Error('Offline'); });
  localStorage.clear();
  document.body.replaceChildren();
  root = createRoot(document.body.appendChild(document.createElement('div')));
  store.setState({ workspaceMode: 'muse', activeThreadId: id, activeAgentId: agentId, leadAgentId: agentId,
    threads: [thread(example())], cuemeshOnline: false, reasoningDisplayMode: 'hidden',
    pendingApprovalsBySession: {}, runActivity: new Map() });
});

afterEach(() => {
  act(() => root.unmount());
  store.setState(original, true);
  vi.unstubAllGlobals();
  localStorage.clear();
  document.body.replaceChildren();
});

async function setMode(mode: ReasoningDisplayMode) {
  await act(async () => { store.getState().setReasoningDisplayMode(mode); });
  expect(readSavedConversationDisplay()).toBe(mode);
  expect(document.querySelector('[data-testid="reasoning-mode-' + mode + '"]')?.getAttribute('aria-pressed')).toBe('true');
  return conversationSnapshot(store.getState());
}

describe('mounted execution display', () => {
  it('uses one preference in the main transcript, remote transcript and settings preview', async () => {
    await act(async () => root.render(<Transcript />));
    for (const mode of ['expanded', 'steps_only', 'minimal', 'hidden', 'expanded'] as const) {
      const snapshot = await setMode(mode);
      expect(snapshot).toMatchObject({ display: mode, explicit: true, persisted: true,
        render: { state: 'applied', turns: 1, traces: mode === 'hidden' ? 0 : 1,
          groups: mode === 'expanded' ? 2 : mode === 'hidden' ? 0 : 1,
          expanded: mode === 'expanded' ? 2 : 0,
          summaries: mode === 'expanded' ? 2 : mode === 'minimal' ? 1 : 0 } });
      for (const selector of ['main.dcc-chat-pane', '#external']) {
        const transcript = document.querySelector(selector)!;
        expect(transcript.textContent).toContain('Public reply');
        expect(transcript.textContent).not.toMatch(/private-argument|never-render-private/);
        if (selector === '#external') {
          expect(transcript.querySelectorAll('.av-agent-streaming-toggle[aria-expanded="true"]'))
            .toHaveLength(mode === 'expanded' ? 3 : 0);
          expect(transcript.textContent?.includes('1s')).toBe(mode !== 'hidden');
          expect(transcript.querySelectorAll('[data-status="recorded"]')).toHaveLength(mode === 'expanded' ? 3 : 0);
        } else {
          if (mode === 'expanded') {
            expect(transcript.textContent).toContain('git status --short');
            expect(transcript.textContent).toContain('cargo test');
          }
          expect(transcript.textContent?.includes('Start checks')).toBe(mode === 'expanded');
          expect(transcript.textContent?.includes('Finish checks')).toBe(['expanded', 'minimal'].includes(mode));
          expect(transcript.querySelectorAll('.av-agent-streaming-toggle[aria-expanded="true"]')).toHaveLength(snapshot.render.expanded);
        }
      }
      expect(JSON.stringify(snapshot)).not.toMatch(/session-display|checks|Public reply|private|git|cargo/);
      expect(renderedConversation('other', mode).state).toBe('not_mounted');
    }
  });

  it('keeps an explicit choice through layout changes and remounts, and detects a stale render', async () => {
    await act(async () => root.render(<Transcript />));
    await setMode('expanded');
    expect(renderedConversation(id, 'hidden').state).toBe('mismatch');
    await act(async () => { store.getState().setWorkspaceMode('studio'); });
    await act(async () => root.render(null));
    expect(renderedConversation(id, 'expanded').state).toBe('not_mounted');
    await act(async () => root.render(<Transcript />));
    expect(conversationSnapshot(store.getState())).toMatchObject({
      display: 'expanded', explicit: true, persisted: true, render: { state: 'applied', expanded: 2 },
    });
  });

  it('hides live activity without suppressing pending approvals or a terminal failure', async () => {
    const live = { ...example(), streaming: true, replyMarkdown: '' };
    store.setState({ threads: [thread(live)], runActivity: new Map([['run', { sessionId: id, state: 'thinking' }]]) });
    await act(async () => root.render(<Transcript />));
    expect((await setMode('expanded')).render).toMatchObject({ traces: 1, expanded: 2 });
    await act(async () => { store.setState({ pendingApprovalsBySession: {
      [id]: [{ approval_id: 'review', run_id: 'run', session_id: id, title: 'Review permission', detail: 'Check',
        options: [{ id: 'decline', label: 'Decline' }] }],
    } }); });
    expect((await setMode('hidden')).render).toMatchObject({ traces: 0, summaries: 0, groups: 0 });
    expect(document.querySelector('#pending-approvals-anchor')).not.toBeNull();
    expect(document.querySelector('#external .dcc-activity-trace')).toBeNull();
    const failed = { ...live, streaming: false, errorText: 'CueMesh HTTP 422 (options.model)' };
    await act(async () => { store.setState({ pendingApprovalsBySession: {}, runActivity: new Map(), threads: [thread(failed)] }); });
    expect(document.querySelector('#pending-approvals-anchor')).toBeNull();
    expect(document.querySelector('main [data-testid="failed-turn-recovery-card"]')).not.toBeNull();
    expect(document.querySelector('main .dcc-activity-trace')).toBeNull();
  });

  it('keeps a manual fold for a streaming update and resets defaults when the display changes', async () => {
    await act(async () => root.render(<Transcript />));
    await setMode('expanded');
    const toggle = document.querySelector<HTMLButtonElement>('main .av-agent-streaming-toggle')!;
    await act(async () => toggle.click());
    expect(renderedConversation(id, 'expanded').expanded).toBe(1);
    await act(async () => { store.setState({ threads: [thread({ ...example(), replyMarkdown: 'New text', streaming: true })] }); });
    expect(renderedConversation(id, 'expanded').expanded).toBe(1);
    await setMode('hidden');
    expect((await setMode('expanded')).render.expanded).toBe(2);
  });

  it('reports unavailable history rather than counting a failed fetch as a verified empty trace', async () => {
    const { cuemeshClient } = await import('../../api/cuemeshClient');
    store.setState({ threads: [thread({ ...example(), steps: [] })], cuemeshOnline: true,
      liveRosterRevision: cuemeshClient.getConnectionRevision() });
    await act(async () => root.render(<Transcript />));
    expect((await setMode('expanded')).render.state).toBe('unavailable');
    expect((await setMode('hidden')).render.state).toBe('applied');
    expect(document.querySelector('main')?.textContent).toContain('Public reply');
  });

  it('preserves the current display if a verified preference cannot be stored', async () => {
    await act(async () => root.render(<Transcript />));
    await setMode('minimal');
    const blocked = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('Storage unavailable'); });
    try {
      await act(async () => { store.getState().setReasoningDisplayMode('expanded', { requirePersistence: true }); });
      expect(conversationSnapshot(store.getState())).toMatchObject({
        display: 'minimal', persisted: true, render: { state: 'applied', expanded: 0 },
      });
    } finally { blocked.mockRestore(); }
  });
});
