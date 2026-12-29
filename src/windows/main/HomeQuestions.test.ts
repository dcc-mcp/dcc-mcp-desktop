import { act, createElement } from 'react';
import { create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cuemeshClient } from '../../api/cuemeshClient';
import * as workbenchCommands from '../../api/workbenchCommands';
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

describe('HomeQuestions agent discovery', () => {
  it('auto-discovers installed local agents on standard landing when CueMesh has none', async () => {
    const listAgents = vi.spyOn(cuemeshClient, 'listAgents').mockResolvedValue([]);
    const scanLocalAgents = vi.spyOn(workbenchCommands, 'scanLocalAgents').mockResolvedValue([
      { display_name: 'Blender', installed: true },
      { display_name: 'Maya', installed: false },
    ] as Awaited<ReturnType<typeof workbenchCommands.scanLocalAgents>>);
    const setAgentProfileOpen = vi.fn();
    useWorkbenchStore.setState({
      cuemeshAgents: [],
      cuemeshOnline: true,
      setAgentProfileOpen,
    });

    await act(async () => {
      view = create(createElement(HomeQuestions, { portrait: null, landing: 'standard' }));
    });

    expect(listAgents).toHaveBeenCalled();
    expect(scanLocalAgents).toHaveBeenCalled();
    const panel = view!.root.findByProps({ 'data-testid': 'home-agent-discovery' });
    const text = panel.findAllByType('span').flatMap((node) => node.children);
    expect(text).toContain('Blender');
    expect(text).not.toContain('Maya');

    const settingsBtn = panel.findAllByType('button')[1];
    act(() => {
      settingsBtn.props.onClick();
    });
    expect(setAgentProfileOpen).toHaveBeenCalledWith(true, 'backend');

    // Refresh handles rejection gracefully and returns discovered remote agents.
    listAgents.mockRejectedValueOnce(new Error('offline'));
    scanLocalAgents.mockRejectedValueOnce(new Error('scan failed'));
    const refreshBtn = panel.findAllByType('button')[0];
    await act(async () => {
      refreshBtn.props.onClick();
    });

    listAgents.mockResolvedValueOnce([{ id: 'agent-1', name: 'Lead' }] as Awaited<
      ReturnType<typeof cuemeshClient.listAgents>
    >);
    await act(async () => {
      refreshBtn.props.onClick();
    });

    expect(useWorkbenchStore.getState().cuemeshAgents).toHaveLength(1);
    expect(view!.root.findAllByProps({ 'data-testid': 'home-agent-discovery' })).toHaveLength(0);
  });

  it('preserves local scan results when CueMesh goes offline mid-scan', async () => {
    let resolveLocal!: (items: Awaited<ReturnType<typeof workbenchCommands.scanLocalAgents>>) => void;
    vi.spyOn(cuemeshClient, 'listAgents').mockRejectedValueOnce(new Error('offline'));
    vi.spyOn(workbenchCommands, 'scanLocalAgents').mockReturnValueOnce(
      new Promise((resolve) => {
        resolveLocal = resolve;
      }),
    );
    useWorkbenchStore.setState({
      cuemeshAgents: [],
      cuemeshOnline: true,
    });

    await act(async () => {
      view = create(createElement(HomeQuestions, { portrait: null, landing: 'standard' }));
    });
    // CueMesh drops offline while the local scan is still in flight.
    await act(async () => {
      useWorkbenchStore.setState({ cuemeshOnline: false });
    });
    await act(async () => {
      resolveLocal([
        { display_name: 'Houdini', installed: true },
      ] as Awaited<ReturnType<typeof workbenchCommands.scanLocalAgents>>);
    });

    const panel = view!.root.findByProps({ 'data-testid': 'home-agent-discovery' });
    const text = panel.findAllByType('span').flatMap((node) => node.children);
    expect(text).toContain('Houdini');
  });
});
