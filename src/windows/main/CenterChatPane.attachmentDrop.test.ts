import { act, createElement } from 'react';
import { create } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cuemeshClient } from '../../api/cuemeshClient';
import { localSelection } from '../../lib/chatAttachments';
import { useWorkbenchStore as store } from '../../stores/useWorkbenchStore';
import { AttachmentDropHint, useAttachmentDropZone } from '../../vendor/conversation/AttachmentDropZone.js';
import { CenterChatPane } from './CenterChatPane';

// The source package tests DOM events. Here exercise the pane's admission and real draft queue.
vi.mock('../../vendor/conversation/AttachmentDropZone.js', () => ({
  useAttachmentDropZone: vi.fn(), AttachmentDropHint: () => null,
}));
vi.mock('../../vendor/conversation/attachment-drop.css', () => ({}));
vi.mock('./HybridComposer', () => ({ HybridComposer: () => null }));
vi.mock('../../components/handoffs/DurableHandoffList', () => ({ DurableHandoffList: () => null }));
vi.mock('../../components/subagents/SubagentSessionSplitSurface', () => ({ SubagentsHeaderControl: () => null }));
vi.mock('../../components/artifacts/ThreadOutputsAndIssueControls', () => ({
  ThreadIssueHeaderPill: () => null, ThreadOutputsHeaderControl: () => null,
}));

const initial = store.getState();
const thread = {
  id: 'draft', cuemeshSessionId: 'draft', agentId: 'lead', title: '', isDraft: true,
  turns: [], updatedAt: '', running: false, eventCursor: -1,
};
const hook = vi.mocked(useAttachmentDropZone);
const options = () => hook.mock.lastCall![1];
const pane = {};
let view: ReturnType<typeof create>;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Offline fixture')));
  vi.stubGlobal('window', Object.assign(new EventTarget(), {
    innerWidth: 1200, setInterval: vi.fn(), clearInterval: vi.fn(),
  }));
  hook.mockReturnValue(true);
  store.setState({
    bootstrapPhase: 'ready', cuemeshOnline: true, liveRosterRevision: cuemeshClient.getConnectionRevision(),
    leadAgentId: 'lead', activeAgentId: 'lead', activeThreadId: thread.id, threads: [thread],
    composerText: 'draft text', sendPrompt: vi.fn(), refreshSessionApprovals: vi.fn(), syncPersonalTimeline: vi.fn(),
  });
  act(() => {
    view = create(createElement(CenterChatPane, { compactHeader: true }), {
      createNodeMock: (el) => el.type === 'main' ? pane : null,
    });
  });
});

afterEach(() => {
  act(() => { view?.unmount(); });
  store.setState(initial, true);
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('binds the whole pane and adds a mixed batch to the current draft without sending or replacing text', async () => {
  expect(hook.mock.lastCall![0].current).toBe(pane);
  expect(view.root.findByType(AttachmentDropHint).props.active).toBe(true);
  expect(options().enabled).toBe(true);
  const image = (id: number) => new File([Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10, id)],
    'shot.png', { type: 'image/png' });
  await act(async () => {
    await options().onFiles([image(1), image(2), new File(['sample'], 'notes.txt')]);
  });
  const state = store.getState();
  expect(state.pendingImages.map(item => item.name)).toEqual(['shot.png', 'shot.png']);
  expect(state.pendingFiles).toMatchObject([{ name: 'notes.txt', previewContent: 'sample' }]);
  expect(state.composerText).toBe('draft text');
  expect(state.sendPrompt).not.toHaveBeenCalled();
});

it('rejects drops while busy, offline or switching connections and recovers when ready', () => {
  const ready = store.getState();
  const patches: Partial<typeof ready>[] = [
    { cuemeshOnline: false }, { bootstrapPhase: 'syncing' }, { liveRosterRevision: -1 },
    { threads: [{ ...thread, running: true }] }, { runtimeChangePending: true },
    { pendingModelWrite: thread.agentId },
    { cuemeshAgents: [{ id: 'lead', name: 'Lead', provider: null, avatar: null,
      description: '', instructions: '', model: null, can_chat: false }] },
    { threads: [{ ...thread, runReview: {
      sessionId: thread.cuemeshSessionId, agentId: thread.agentId, connection: cuemeshClient.getConnectionRevision(),
    } }] },
    { pendingFiles: [localSelection(new File(['text'], 'notes.txt'), 'reading')] },
    { pendingImages: [{ id: 'photo', name: 'shot.png', kind: 'upload', uploadState: 'uploading',
      mimeType: 'image/png', dataUrl: '', base64Data: '' }] },
  ];
  for (const patch of patches) {
    act(() => store.setState(patch));
    expect(options().enabled, Object.keys(patch)[0]).toBe(false);
    act(() => store.setState(ready));
    expect(options().enabled).toBe(true);
  }
});

it('allows an empty welcome draft but never redirects a missing thread to the personal fallback', () => {
  act(() => store.setState({ threads: [], activeThreadId: null }));
  expect(options().enabled).toBe(true);
  act(() => store.setState({ threads: [{ ...thread, id: 'personal_lead' }], activeThreadId: 'retired' }));
  expect(options().enabled).toBe(false);
});
