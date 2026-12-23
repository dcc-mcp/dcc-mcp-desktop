import { act, createElement } from 'react';
import { create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import { HybridComposer } from './HybridComposer';

vi.mock('../../api/voiceClient', () => ({ startVoiceDictation: vi.fn() }));
vi.mock('../../lib/uiSounds', () => ({ playUiSound: vi.fn() }));
vi.mock('../../components/chat/AutoSpaceContextPill', () => ({ AutoSpaceContextPill: () => null }));
vi.mock('../../components/ModelProviderLogo', () => ({ ModelProviderLogo: () => null }));
vi.mock('../../components/ExternalSourceIcon', () => ({
  ExternalSourceIcon: () => null, externalSourceLabel: String, normalizeExternalSourceId: String,
}));

const initial = useWorkbenchStore.getState();
const makeThread = (id: string, isDraft: boolean, agentId = 'fixture') => ({
  id,
  agentId,
  cuemeshSessionId: id,
  title: id,
  isDraft,
  updatedAt: '',
  turns: [],
  running: false,
  eventCursor: -1,
});

let view: ReturnType<typeof create> | undefined;

function mountComposer(focus: ReturnType<typeof vi.fn>) {
  act(() => {
    view = create(createElement(HybridComposer), {
      createNodeMock: (el) => (el.type === 'textarea' ? { focus, style: {}, scrollHeight: 24 } : null),
    });
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() });
  // Intentionally omit setTimeout/clearTimeout on window to verify portable global timers are used.
  vi.stubGlobal('window', Object.assign(new EventTarget(), {
    innerWidth: 1200,
    requestAnimationFrame: vi.fn(),
    cancelAnimationFrame: vi.fn(),
    location: { search: '', hostname: 'localhost', pathname: '/' },
  }));
  useWorkbenchStore.setState({
    activeAgentId: 'fixture',
    leadAgentId: 'fixture',
    activeThreadId: 'draft-a',
    threads: [makeThread('draft-a', true)],
    cuemeshAgents: [],
    composerText: '',
    composerVoiceMeta: null,
    composerFocusSeq: 0,
    composerFocusConsumedSeq: 0,
  });
});

afterEach(() => {
  act(() => { view?.unmount(); });
  view = undefined;
  useWorkbenchStore.setState(initial, true);
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe('Muse draft composer focus', () => {
  it('focuses the composer textarea when a draft becomes active and when New Chat reuses it', async () => {
    const focus = vi.fn();
    mountComposer(focus);

    await act(async () => { vi.runOnlyPendingTimers(); });
    expect(focus).toHaveBeenCalledTimes(1);
    expect(focus).toHaveBeenLastCalledWith({ preventScroll: true });

    const beforeSeq = useWorkbenchStore.getState().composerFocusSeq;
    let reusedId: string | null = null;
    await act(async () => {
      reusedId = await useWorkbenchStore.getState().createNewThread('fixture');
    });

    expect(reusedId).toBe('draft-a');
    expect(useWorkbenchStore.getState().composerFocusSeq).toBe(beforeSeq + 1);

    await act(async () => { vi.runOnlyPendingTimers(); });
    expect(focus).toHaveBeenCalledTimes(2);
    expect(focus).toHaveBeenLastCalledWith({ preventScroll: true });
  });

  it('skips focusing when the active thread is not a draft', async () => {
    useWorkbenchStore.setState({
      activeThreadId: 'saved-a',
      threads: [makeThread('saved-a', false)],
    });
    const focus = vi.fn();
    mountComposer(focus);

    await act(async () => { vi.runOnlyPendingTimers(); });
    expect(focus).not.toHaveBeenCalled();
  });

  it('skips focusing when chat is unsupported for the active agent', async () => {
    useWorkbenchStore.setState({
      cuemeshAgents: [{
        id: 'fixture',
        name: 'Fixture Agent',
        provider: 'fixture',
        can_chat: false,
      } as (typeof initial.cuemeshAgents)[number]],
    });
    const focus = vi.fn();
    mountComposer(focus);

    await act(async () => { vi.runOnlyPendingTimers(); });
    expect(focus).not.toHaveBeenCalled();
  });

  it('clears the pending focus timer on unmount and on thread switch', async () => {
    const clearSpy = vi.spyOn(globalThis, 'clearTimeout');
    const setSpy = vi.spyOn(globalThis, 'setTimeout');
    const focus = vi.fn();
    useWorkbenchStore.setState({
      activeThreadId: 'draft-a',
      threads: [makeThread('draft-a', true), makeThread('saved-b', false)],
    });
    mountComposer(focus);
    const firstFocusTimers = setSpy.mock.calls
      .map((call, idx) => ({ delay: call[1], id: setSpy.mock.results[idx]?.value }))
      .filter((entry) => entry.delay === 0);
    expect(firstFocusTimers.length).toBe(1);

    // Switching to a non-draft before the timer fires must cancel the stale timer.
    act(() => {
      useWorkbenchStore.setState({ activeThreadId: 'saved-b' });
    });
    expect(clearSpy).toHaveBeenCalledWith(firstFocusTimers[0].id);
    await act(async () => { vi.runOnlyPendingTimers(); });
    expect(focus).not.toHaveBeenCalled();

    // Switching back to a draft schedules a fresh timer; unmounting must cancel it.
    const priorCallCount = setSpy.mock.calls.length;
    act(() => {
      useWorkbenchStore.setState({ activeThreadId: 'draft-a' });
    });
    const nextFocusTimers = setSpy.mock.calls
      .slice(priorCallCount)
      .map((call, idx) => ({ delay: call[1], id: setSpy.mock.results[priorCallCount + idx]?.value }))
      .filter((entry) => entry.delay === 0);
    expect(nextFocusTimers.length).toBe(1);
    act(() => { view?.unmount(); });
    view = undefined;
    expect(clearSpy).toHaveBeenCalledWith(nextFocusTimers[0].id);
    await act(async () => { vi.runOnlyPendingTimers(); });
    expect(focus).not.toHaveBeenCalled();
  });

  it('does not throw or focus if the textarea ref is unavailable when the timer runs', async () => {
    const setSpy = vi.spyOn(globalThis, 'setTimeout');
    act(() => {
      view = create(createElement(HybridComposer), {
        createNodeMock: () => null,
      });
    });

    const zeroDelayTimers = setSpy.mock.calls.filter((call) => call[1] === 0);
    expect(zeroDelayTimers.length).toBe(1);
    await act(async () => { vi.runOnlyPendingTimers(); });
    expect(useWorkbenchStore.getState().composerFocusSeq).toBe(0);
  });

  it('focuses a real selected session when composerFocusSeq increments and exposes session attributes', async () => {
    useWorkbenchStore.setState({
      activeThreadId: 'ses_verified_42',
      threads: [makeThread('ses_verified_42', false)],
      composerFocusSeq: 0,
      composerFocusConsumedSeq: 0,
    });
    const focus = vi.fn();
    mountComposer(focus);

    const textarea = view!.root.findByProps({ 'data-testid': 'composer-input' });
    expect(textarea.props['data-session-id']).toBe('ses_verified_42');
    expect(textarea.props['data-session-draft']).toBe('false');

    await act(async () => { vi.runOnlyPendingTimers(); });
    expect(focus).not.toHaveBeenCalled();

    act(() => {
      useWorkbenchStore.setState((s) => ({ composerFocusSeq: s.composerFocusSeq + 1 }));
    });
    await act(async () => { vi.runOnlyPendingTimers(); });
    expect(focus).toHaveBeenCalledTimes(1);
    expect(focus).toHaveBeenLastCalledWith({ preventScroll: true });
  });

  it('focuses a non-draft session when composerFocusSeq increments before mount, without re-focusing on unrelated remounts', async () => {
    useWorkbenchStore.setState({
      activeThreadId: 'ses_from_other_view',
      threads: [makeThread('ses_from_other_view', false)],
      composerFocusSeq: 1,
      composerFocusConsumedSeq: 0,
    });
    const focus = vi.fn();
    mountComposer(focus);

    await act(async () => { vi.runOnlyPendingTimers(); });
    expect(focus).toHaveBeenCalledTimes(1);
    expect(focus).toHaveBeenLastCalledWith({ preventScroll: true });
    expect(useWorkbenchStore.getState().composerFocusConsumedSeq).toBe(1);

    // Unmount and remount without a new focus request (e.g. Settings -> Home).
    act(() => { view?.unmount(); });
    view = undefined;
    mountComposer(focus);
    await act(async () => { vi.runOnlyPendingTimers(); });
    expect(focus).toHaveBeenCalledTimes(1);

    // Unmount, bump focus seq while unmounted, then remount (e.g. clicking history row from Settings).
    act(() => { view?.unmount(); });
    view = undefined;
    act(() => {
      useWorkbenchStore.setState((s) => ({ composerFocusSeq: s.composerFocusSeq + 1 }));
    });
    mountComposer(focus);
    await act(async () => { vi.runOnlyPendingTimers(); });
    expect(focus).toHaveBeenCalledTimes(2);
    expect(useWorkbenchStore.getState().composerFocusConsumedSeq).toBe(2);
  });

  it('does not consume a pending focus request if unmounted before the focus timer runs', async () => {
    useWorkbenchStore.setState({
      activeThreadId: 'ses_strict_mode',
      threads: [makeThread('ses_strict_mode', false)],
      composerFocusSeq: 1,
      composerFocusConsumedSeq: 0,
    });
    const focus = vi.fn();
    mountComposer(focus);
    // Simulate StrictMode cleanup / unmount before timer fires.
    act(() => { view?.unmount(); });
    view = undefined;
    expect(useWorkbenchStore.getState().composerFocusConsumedSeq).toBe(0);

    mountComposer(focus);
    await act(async () => { vi.runOnlyPendingTimers(); });
    expect(focus).toHaveBeenCalledTimes(1);
    expect(useWorkbenchStore.getState().composerFocusConsumedSeq).toBe(1);
  });
});
