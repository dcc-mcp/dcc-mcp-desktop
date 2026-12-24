import { act, createElement } from 'react';
import { create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cuemeshClient } from '../../api/cuemeshClient';
import { useExternalSessionsStore } from '../../stores/useExternalSessionsStore';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import { HomeQuestions } from './HomeQuestions';

const initialWorkbench = useWorkbenchStore.getState();

let view: ReturnType<typeof create> | undefined;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.spyOn(cuemeshClient, 'getConnectionRevision').mockReturnValue(1);
});

afterEach(() => {
  act(() => {
    view?.unmount();
  });
  view = undefined;
  useWorkbenchStore.setState(initialWorkbench, true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('HomeQuestions session actions', () => {
  it('exposes CueMesh session ID and selects the matching thread with focusComposer', async () => {
    const selectThread = vi.fn().mockResolvedValue(undefined);
    const closeExternalSession = vi.fn();
    vi.spyOn(useExternalSessionsStore, 'getState').mockReturnValue({
      ...useExternalSessionsStore.getState(),
      closeExternalSession,
    });
    const now = new Date().toISOString();
    useWorkbenchStore.setState({
      leadAgentId: 'lead',
      activeThreadId: 'personal_lead',
      bootstrapPhase: 'ready',
      cuemeshOnline: true,
      liveRosterRevision: 1,
      threads: [
        {
          id: 'personal_lead',
          cuemeshSessionId: 'personal_lead',
          agentId: 'lead',
          title: 'Personal',
          turns: [],
          running: false,
          eventCursor: 0,
          updatedAt: now,
          projectDir: 'demo',
        },
        {
          id: 'ses_live_123',
          cuemeshSessionId: 'ses_live_123',
          agentId: 'lead',
          title: 'Blender cube check',
          turns: [],
          running: false,
          eventCursor: 0,
          updatedAt: now,
          projectDir: 'demo',
        },
      ],
      selectThread,
    });

    act(() => {
      view = create(createElement(HomeQuestions, { portrait: null }));
    });

    const continueBtn = view!.root.findByProps({
      'data-home-action': 'continue',
      'data-session-id': 'ses_live_123',
    });
    await act(async () => {
      continueBtn.props.onClick();
    });

    expect(closeExternalSession).toHaveBeenCalledOnce();
    expect(selectThread).toHaveBeenCalledWith('ses_live_123', { focusComposer: true });
  });

  it('shows a toast when the suggested session disappeared before click', async () => {
    const showToast = vi.fn();
    const selectThread = vi.fn().mockResolvedValue(undefined);
    const now = new Date().toISOString();
    useWorkbenchStore.setState({
      leadAgentId: 'lead',
      activeThreadId: 'personal_lead',
      bootstrapPhase: 'ready',
      cuemeshOnline: true,
      liveRosterRevision: 1,
      threads: [
        {
          id: 'personal_lead',
          cuemeshSessionId: 'personal_lead',
          agentId: 'lead',
          title: 'Personal',
          turns: [],
          running: false,
          eventCursor: 0,
          updatedAt: now,
          projectDir: 'demo',
        },
        {
          id: 'ses_gone',
          cuemeshSessionId: 'ses_gone',
          agentId: 'lead',
          title: 'Stale thread',
          turns: [],
          running: false,
          eventCursor: 0,
          updatedAt: now,
          projectDir: 'demo',
        },
      ],
      showToast,
      selectThread,
    });

    act(() => {
      view = create(createElement(HomeQuestions, { portrait: null }));
    });

    const continueBtn = view!.root.findByProps({ 'data-home-action': 'continue' });
    const clickContinue = continueBtn.props.onClick;
    // Remove thread right before activation to simulate roster drift.
    act(() => {
      useWorkbenchStore.setState({
        threads: useWorkbenchStore.getState().threads.filter((t) => t.id !== 'ses_gone'),
      });
    });

    await act(async () => {
      clickContinue();
    });

    expect(selectThread).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledOnce();
  });
});
