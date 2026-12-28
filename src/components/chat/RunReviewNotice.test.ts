import { act, createElement } from 'react';
import { create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cuemeshClient } from '../../api/cuemeshClient';
import { useWorkbenchStore as store } from '../../stores/useWorkbenchStore';
import { RunReviewNotice } from './RunReviewNotice';
import { SessionReviewBusy } from '../../api/runReview';

vi.mock('react-i18next', async load => ({
  ...await load<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string, params?: { id?: string }) => key + (params?.id ?? '') }),
}));

const original = store.getState();
const owner = { sessionId: 'session', agentId: 'agent', connection: cuemeshClient.getConnectionRevision() };
const thread = {
  id: 'thread', cuemeshSessionId: owner.sessionId, agentId: owner.agentId, title: 'Example', updatedAt: '',
  eventCursor: 53, running: false, turns: [], runReview: owner,
};
let tree: ReturnType<typeof create>;
const content = () => JSON.stringify(tree.toJSON());
const click = () => tree.root.findByType('button').props.onClick();
const mount = () => act(async () => {
  tree = create(createElement(RunReviewNotice, { threadId: thread.id, owner }));
});
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  store.setState({ activeThreadId: thread.id, threads: [thread], composerText: 'Draft', sendPrompt: vi.fn() });
});
afterEach(() => {
  act(() => tree?.unmount());
  store.setState(original, true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('interrupted run review', () => {
  it.each([[new SessionReviewBusy(), 'busy'], [new Error('CueMesh HTTP 403'), 'permission']] as const)(
    'explains a refused acknowledgement without exposing details (%#)', async (error, key) => {
      vi.spyOn(cuemeshClient, 'getUnresolvedRuns').mockResolvedValue(['one']);
      vi.spyOn(cuemeshClient, 'confirmRunReview').mockRejectedValue(error);
      await mount();
      await act(async () => { click(); });
      expect(content()).toContain('chat.runReview.' + key);
      expect(content()).not.toContain('HTTP 403');
      expect(store.getState().threads[0].runReview).toBe(owner);
    });

  it('loads on entry and requires a separate explicit decision for each run without sending the draft', async () => {
    vi.spyOn(cuemeshClient, 'getUnresolvedRuns').mockResolvedValue(['one', 'two']);
    const confirm = vi.spyOn(cuemeshClient, 'confirmRunReview').mockResolvedValueOnce(['two']).mockResolvedValueOnce([]);
    await mount();
    expect(content()).toContain('chat.runReview.promptone');
    expect(confirm).not.toHaveBeenCalled();
    await act(async () => { click(); click(); });
    expect(confirm).toHaveBeenCalledExactlyOnceWith('session', 'agent', 'one', expect.any(Function));
    expect(content()).toContain('chat.runReview.prompttwo');
    await act(async () => { click(); });
    expect(confirm).toHaveBeenLastCalledWith('session', 'agent', 'two', expect.any(Function));
    expect(store.getState().threads[0].runReview).toBeUndefined();
    expect(store.getState().composerText).toBe('Draft');
    expect(store.getState().sendPrompt).not.toHaveBeenCalled();
  });

  it('reads the effective state after uncertain acknowledgement and never repeats the write', async () => {
    const read = vi.spyOn(cuemeshClient, 'getUnresolvedRuns').mockResolvedValueOnce(['one']).mockResolvedValueOnce([]);
    const confirm = vi.spyOn(cuemeshClient, 'confirmRunReview').mockRejectedValueOnce(new Error('private'));
    await mount();
    await act(async () => { click(); });
    expect(content()).toContain('chat.runReview.unavailable');
    expect(content()).not.toContain('private');
    expect(store.getState().threads[0].runReview).toBe(owner);
    await act(async () => { click(); });
    expect(read).toHaveBeenCalledTimes(2);
    expect(confirm).toHaveBeenCalledOnce();
    expect(store.getState().threads[0].runReview).toBeUndefined();
  });

  it('does not update another session while a check is in flight', async () => {
    let done!: (ids: string[]) => void;
    vi.spyOn(cuemeshClient, 'getUnresolvedRuns').mockReturnValue(new Promise(resolve => { done = resolve; }));
    await mount();
    expect(tree.root.findByType('button').props.disabled).toBe(true);
    store.setState({ activeThreadId: 'other' });
    await act(async () => { done([]); });
    expect(store.getState().threads[0].runReview).toBe(owner);
    expect(store.getState().sendPrompt).not.toHaveBeenCalled();
  });
});
