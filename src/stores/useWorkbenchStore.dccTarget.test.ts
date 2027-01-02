import { act, createElement } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { ContextualDccQuestion } from '../components/guidance/ProactiveAgentCardStrip';
import { DEFAULT_PROACTIVE_PREFERENCES } from '../lib/proactiveNudges';
import { useProactiveAgentStore } from './useProactiveAgentStore';
import { publishedCatalog } from './modelCatalog.fixture';
import { policyOnlyFetch } from './sessionPolicy.fixture';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cuemeshClient } from '../api/cuemeshClient';
import { discoverLiveDccs } from '../api/workbenchCommands';
import type { LiveDccEndpoint } from '../types/workbench';
import { useWorkbenchStore } from './useWorkbenchStore';

vi.mock('../api/workbenchCommands', async (load) => ({
  ...await load<typeof import('../api/workbenchCommands')>(),
  discoverLiveDccs: vi.fn(),
  listRunningDccWindows: vi.fn(async () => []),
  emitBuddyEvent: vi.fn(async () => true),
}));

const first: LiveDccEndpoint = {
  id: '10000000-0000-4000-8000-000000000001', dcc_app: 'maya', name: 'Maya 2027',
  version: '2027', scene: 'one', port: 4101, protocol: 'gateway', transport: 'mcp',
  endpoint_url: 'http://127.0.0.1:4101/mcp', online: true, host_pid: 101, pid: 501,
};
const second = {
  ...first, id: '10000000-0000-4000-8000-000000000002', scene: 'two', port: 4102,
  endpoint_url: 'http://127.0.0.1:4102/mcp', host_pid: 202, pid: 502, launch_id: 'second-launch',
};
const original = useWorkbenchStore.getState();
const state = useWorkbenchStore.getState;
const discover = vi.mocked(discoverLiveDccs);

function setThread(id = 'work', running = false) {
  useWorkbenchStore.setState({
    activeThreadId: id, activeAgentId: 'voxy-lead', autoFollowDccViewport: false,
    modelCatalog: publishedCatalog(),
    threads: [{ id, cuemeshSessionId: id, title: 'Test', agentId: 'voxy-lead',
      turns: [], running, eventCursor: 0, updatedAt: '' }],
  });
}

beforeEach(async () => {
  vi.stubGlobal('fetch', vi.fn(policyOnlyFetch));
  vi.spyOn(cuemeshClient, 'postTraceLog').mockResolvedValue(undefined);
  // Stop at the request boundary. No sidecar, event stream or real run is needed.
  vi.spyOn(cuemeshClient, 'startSessionRun').mockRejectedValue(new Error('Test boundary'));
  vi.spyOn(cuemeshClient, 'startPersonalRun').mockRejectedValue(new Error('Test boundary'));
  vi.spyOn(cuemeshClient, 'getDccSetupStatus').mockRejectedValue(new Error('Offline'));
  discover.mockReset().mockResolvedValue([first, second]);
  setThread();
  await state().refreshLiveDccs();
});

afterEach(() => {
  useWorkbenchStore.setState(original, true);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const expected = {
  kind: 'dcc', app: 'maya', attrs: {
    gateway_session: second.id, instance_id: second.id, dcc_lock: second.id, pid: 202,
    target_online: true, scene: 'two', endpoint_url: second.endpoint_url,
  },
};

describe('workbench DCC dispatch', () => {
  it('offers quiet setup after a catalog chip is submitted in an unbound conversation', async () => {
    discover.mockResolvedValue([]);
    await state().refreshLiveDccs();
    expect(state().activeBoundDccId).toBeNull();
    expect(state().threads[0].turns).toEqual([]);
    state().togglePendingDccRef('dcc-target:maya');
    expect(state().pendingDccRefs).toEqual(['dcc-target:maya']);
    vi.mocked(cuemeshClient.startSessionRun).mockResolvedValueOnce({ id: 'run-setup-fixture', status: 'queued' });
    vi.spyOn(cuemeshClient, 'watchSessionRun').mockResolvedValue({ id: 'run-setup-fixture', status: 'completed' });
    useWorkbenchStore.setState({ refreshActiveLanes: vi.fn(async () => {}) });
    state().setComposerText('Inspect this scene');
    await state().sendPrompt();

    const thread = state().threads[0];
    expect(state().composerText).toBe('');
    expect(state().pendingDccRefs).toEqual([]);
    expect(thread.running).toBe(false);
    expect(thread.boundDccId).toBeUndefined();
    expect(thread.turns[0]).toMatchObject({
      streaming: false,
      dccRefs: ['Autodesk Maya'],
      dccRun: { refs: ['dcc-target:maya'], target: { kind: 'app', app: 'maya' } },
    });
    expect(cuemeshClient.startSessionRun).toHaveBeenCalledOnce();
    const reminders = useProactiveAgentStore.getState();
    let view: ReactTestRenderer | undefined;
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    try {
      useProactiveAgentStore.setState({
        preferences: DEFAULT_PROACTIVE_PREFERENCES,
        detectedDccs: [{
          id: 'maya', app_name: 'Maya', version: '2027', protocol: 'mcp',
          installed: true, executable_path: null, detected_from: ['fixture'],
          bridge_installed: false, bridge_supported: true, software_install_supported: false,
          software_uninstall_supported: false, installer: null,
        }],
        agentPushedDcc: null,
      });
      act(() => { view = create(createElement(ContextualDccQuestion, { thread, busy: false })); });
      expect(view!.root.findAllByProps({ 'data-testid': 'contextual-dcc-question' })).toHaveLength(1);
      expect(cuemeshClient.startSessionRun).toHaveBeenCalledOnce();
    } finally {
      act(() => view?.unmount());
      useProactiveAgentStore.setState(reminders, true);
    }
  });

  it('preserves an explicit selection when the catalog chip names both instances', async () => {
    state().setActiveBoundDccId(second.id);
    state().togglePendingDccRef('dcc-target:maya');
    await state().sendPrompt('Inspect this scene');
    expect(vi.mocked(cuemeshClient.startSessionRun).mock.calls[0][0].context).toMatchObject(expected);
  });

  it('uses one exact ID for the personal lane and gateway even with identical labels', async () => {
    setThread('personal_voxy-lead');
    state().togglePendingDccRef(second.id);
    await state().sendPrompt('Check the scene');
    expect(vi.mocked(cuemeshClient.startPersonalRun).mock.calls[0][0]).toMatchObject({
      dccLock: second.id, context: expected,
    });
  });

  it('does not infer an instance from ordinary prompt text or an inventory default', async () => {
    await state().sendPrompt('Describe Maya and compare it with Blender');
    expect(vi.mocked(cuemeshClient.startSessionRun).mock.calls[0][0].context).toMatchObject({
      kind: 'other', app: 'desktop',
    });
  });

  it('keeps ordinary Desktop text independent of failed DCC discovery', async () => {
    useWorkbenchStore.setState({ instances: [] });
    discover.mockRejectedValueOnce(new TypeError('fixture'));
    await state().sendPrompt('Hello');
    expect(cuemeshClient.startSessionRun).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      context: expect.objectContaining({ kind: 'other', app: 'desktop' }),
    }));
  });

  it('does not dispatch an ambiguous catalog target', async () => {
    state().togglePendingDccRef('dcc-target:maya');
    await state().sendPrompt('Check Maya');
    expect(cuemeshClient.startSessionRun).not.toHaveBeenCalled();
    expect(cuemeshClient.startPersonalRun).not.toHaveBeenCalled();
  });

  it.each([
    ['missing', [first]], ['empty', []], ['host PID changed', [first, { ...second, host_pid: 909 }]],
    ['duplicate ID', [second, { ...second, host_pid: 909 }]],
    ['new launch', [{ ...second, launch_id: 'replacement' }]],
  ] as const)('refuses an exact target when the fresh registry reports %s', async (_, rows) => {
    state().togglePendingDccRef(second.id);
    discover.mockResolvedValue([...rows]);
    await state().sendPrompt('Check Maya');
    expect(cuemeshClient.startSessionRun).not.toHaveBeenCalled();
    expect(cuemeshClient.startPersonalRun).not.toHaveBeenCalled();
    expect(state().threads[0].running).toBe(false);
  });

  it('does not adopt a replacement after a background inventory refresh', async () => {
    state().setActiveBoundDccId(second.id);
    discover.mockResolvedValue([first]);
    await state().refreshLiveDccs();
    await state().sendPrompt('Check the scene');
    expect(cuemeshClient.startSessionRun).not.toHaveBeenCalled();
    expect(state().threads[0].turns[0].errorText).toMatch(/DCC/);
  });

  it('retains the process observed at chip selection even when the ID is reused', async () => {
    state().togglePendingDccRef(second.id);
    discover.mockResolvedValue([{ ...second, host_pid: 999 }]);
    await state().refreshLiveDccs();
    await state().sendPrompt('Check the scene');
    expect(cuemeshClient.startSessionRun).not.toHaveBeenCalled();
  });

  it('does not collapse registrations sharing a port', async () => {
    discover.mockResolvedValue([first, { ...second, port: first.port }]);
    await state().refreshLiveDccs();
    expect(state().instances.map((row) => row.id)).toEqual([first.id, second.id]);
    expect(state().activeBoundDccId).toBeNull();
  });

  it('prefers the explicitly attached instance over another selected instance', async () => {
    state().setActiveBoundDccId(first.id);
    state().togglePendingDccRef(second.id);
    discover.mockResolvedValue([second, first]);
    await state().sendPrompt('Inspect Maya');
    expect(vi.mocked(cuemeshClient.startSessionRun).mock.calls[0][0].context).toMatchObject(expected);
  });

  it('uses a unique catalog match and a structured PID when no host PID is present', async () => {
    discover.mockResolvedValue([{ ...first, host_pid: undefined, name: 'Maya pid 9999' }]);
    await state().refreshLiveDccs();
    state().togglePendingDccRef('maya');
    await state().sendPrompt('Inspect the scene');
    expect(vi.mocked(cuemeshClient.startSessionRun).mock.calls[0][0].context).toMatchObject({
      attrs: { gateway_session: first.id, instance_id: first.id, pid: first.pid },
    });
  });

  it('keeps offline setup scoped to the requested app despite unrelated live hosts', async () => {
    state().togglePendingDccRef('dcc-target:blender');
    await state().sendPrompt('Compare this setup with Maya');
    const context = vi.mocked(cuemeshClient.startSessionRun).mock.calls[0][0].context;
    expect(context).toMatchObject({ kind: 'dcc', app: 'blender', attrs: { target_online: false } });
    expect(context?.attrs).not.toHaveProperty('gateway_session');
    expect(cuemeshClient.getDccSetupStatus).toHaveBeenCalledWith('blender');
  });

  it('does not dispatch conflicting references through the first selected chip', async () => {
    state().togglePendingDccRef(first.id);
    state().togglePendingDccRef(second.id);
    await state().sendPrompt('Check both');
    expect(cuemeshClient.startSessionRun).not.toHaveBeenCalled();
  });

  it('does not infer a binding from a historical display label', async () => {
    await state().sendPrompt('Retry', { dccRefs: [first.name] });
    expect(cuemeshClient.startSessionRun).not.toHaveBeenCalled();
  });

  it('retains the exact instance on retry without consuming a new chip', async () => {
    vi.spyOn(cuemeshClient, 'getUnresolvedRuns').mockResolvedValue([]);
    state().togglePendingDccRef(second.id);
    await state().sendPrompt('Check this scene');
    state().togglePendingDccRef(first.id);
    await state().retryFailedTurn(state().threads[0].turns[0].id);
    const calls = vi.mocked(cuemeshClient.startSessionRun).mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls[1][0].context).toMatchObject(expected);
    expect(state().pendingDccRefs).toEqual([first.id]);
  });

  it.each(['manual', 'automatic'])('preserves the original binding when draining a %s queue', async (mode) => {
    setThread('work', true);
    useWorkbenchStore.setState({ composerText: 'Queued prompt' });
    state().togglePendingDccRef(second.id);
    if (mode === 'manual') state().enqueueComposerPrompt();
    else await state().sendPrompt();
    expect(state().queuedPrompts).toHaveLength(1);
    expect(state().pendingDccRefs).toEqual([]);

    setThread();
    state().setActiveBoundDccId(first.id);
    vi.mocked(cuemeshClient.startSessionRun).mockResolvedValueOnce({ id: 'run', status: 'queued' });
    vi.spyOn(cuemeshClient, 'watchSessionRun').mockResolvedValue({ id: 'run', status: 'completed' });
    useWorkbenchStore.setState({ refreshActiveLanes: vi.fn(async () => {}) });
    await state().sendPrompt('Finish current run');
    await vi.waitFor(() => expect(cuemeshClient.startSessionRun).toHaveBeenCalledTimes(2));
    expect(vi.mocked(cuemeshClient.startSessionRun).mock.calls[1][0]).toMatchObject({
      content: 'Queued prompt', context: expected,
    });
  });

  it('refuses an ambiguous embedded app instead of choosing the first session', async () => {
    vi.stubGlobal('window', { location: { search: '?surface=auroraview&dcc=maya' } });
    setThread('personal_voxy-lead');
    await state().sendPrompt('Check this scene');
    expect(cuemeshClient.startPersonalRun).not.toHaveBeenCalled();
    expect(state().threads[0].turns[0].errorText).toMatch(/DCC/);
  });

  it('keeps structured references and the instruction context on the same selected endpoint', async () => {
    discover.mockResolvedValue([first, { ...second, name: 'Maya B' }]);
    await state().refreshLiveDccs();
    state().setActiveBoundDccId(second.id);
    state().togglePendingDccRef('dcc-target:maya');
    await state().sendPrompt('Inspect the scene');
    const { context } = vi.mocked(cuemeshClient.startSessionRun).mock.calls[0][0];
    expect(context).toMatchObject({
      attrs: { ...expected.attrs, dcc_refs: ['Maya B'], turn_context: expect.stringContaining(second.endpoint_url) },
    });
    expect(context?.attrs).not.toHaveProperty('turn_context', expect.stringContaining(first.endpoint_url));
  });

  it('refuses a stale registry response when a newer refresh already removed the selection', async () => {
    state().setActiveBoundDccId(second.id);
    discover.mockImplementationOnce(async () => {
      discover.mockResolvedValue([first]);
      await state().refreshLiveDccs();
      return [second];
    });
    await state().sendPrompt('Inspect the scene');
    expect(cuemeshClient.startSessionRun).not.toHaveBeenCalled();
    expect(state().instances.map(({ id }) => id)).toEqual([first.id]);
  });

  it('does not dispatch if the selected host changes during an attachment upload', async () => {
    state().setActiveBoundDccId(second.id);
    useWorkbenchStore.setState({ pendingImages: [{
      id: 'image', kind: 'upload', name: 'sample.png', mimeType: 'image/png',
      dataUrl: 'data:image/png;base64,AA==', base64Data: 'AA==',
    }] });
    vi.spyOn(cuemeshClient, 'uploadSessionImage').mockImplementation(async () => {
      discover.mockResolvedValue([{ ...second, host_pid: 999 }]);
      await state().refreshLiveDccs();
      return { id: 'uploaded' };
    });
    await state().sendPrompt('Inspect the scene');
    expect(cuemeshClient.uploadSessionImage).toHaveBeenCalledOnce();
    expect(cuemeshClient.startSessionRun).not.toHaveBeenCalled();
  });

  it('never derives a missing process identity from a label', async () => {
    discover.mockResolvedValue([{ ...first, host_pid: undefined, pid: undefined, name: 'Maya pid 101' }]);
    await state().refreshLiveDccs();
    state().setActiveBoundDccId(first.id);
    await state().sendPrompt('Check this scene');
    expect(cuemeshClient.startSessionRun).not.toHaveBeenCalled();
  });

  it('refuses a generated app-port ID as a gateway session', async () => {
    const generated = { ...first, id: 'maya-4101' };
    discover.mockResolvedValue([generated]);
    await state().refreshLiveDccs();
    state().togglePendingDccRef(generated.id);
    await state().sendPrompt('Check this scene');
    expect(cuemeshClient.startSessionRun).not.toHaveBeenCalled();
  });

  it('pins a host first discovered during the original send, even on failed submission', async () => {
    vi.spyOn(cuemeshClient, 'getUnresolvedRuns').mockResolvedValue([]);
    useWorkbenchStore.setState({ instances: [] });
    state().togglePendingDccRef('dcc-target:maya');
    discover.mockResolvedValue([second]);
    await state().sendPrompt('Inspect the scene');
    expect(vi.mocked(cuemeshClient.startSessionRun).mock.calls[0][0].context).toMatchObject(expected);
    discover.mockResolvedValue([first]);
    await state().retryFailedTurn(state().threads[0].turns[0].id);
    expect(cuemeshClient.startSessionRun).toHaveBeenCalledOnce();
  });

  it('does not let the current sidebar selection replace an edited queue target', async () => {
    useWorkbenchStore.setState({ composerText: 'Check this scene' });
    state().setActiveBoundDccId(second.id);
    state().enqueueComposerPrompt();
    state().setActiveBoundDccId(first.id);
    state().editQueuedPrompt(state().queuedPrompts[0].id);
    await state().sendPrompt();
    expect(vi.mocked(cuemeshClient.startSessionRun).mock.calls[0][0].context).toMatchObject(expected);
  });

  it('does not reinterpret a DCC-like instance ID after it disappears', async () => {
    state().togglePendingDccRef('maya-vanished-registration');
    discover.mockResolvedValue([first]);
    await state().sendPrompt('Inspect Maya');
    expect(cuemeshClient.startSessionRun).not.toHaveBeenCalled();
  });
});
