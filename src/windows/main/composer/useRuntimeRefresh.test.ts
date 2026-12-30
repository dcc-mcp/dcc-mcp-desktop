import { act, createElement } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CueMeshAgentProfile, CueMeshRuntimeEntry } from '../../../types/workbench';
import { cuemeshClient } from '../../../api/cuemeshClient';
import { useWorkbenchStore } from '../../../stores/useWorkbenchStore';
import { useRuntimeRefresh } from './useRuntimeRefresh';

const unavailableAgent: CueMeshAgentProfile = {
  id: 'workbuddy',
  name: 'WorkBuddy',
  avatar: null,
  description: '',
  instructions: '',
  provider: null,
  model: null,
  enabled: true,
  can_chat: true,
  available: false,
  available_pending: false,
};

const unavailableRuntime: CueMeshRuntimeEntry = {
  agent_id: 'workbuddy',
  available: false,
  availability: 'unavailable',
  entrypoints: { acp: { configured: true, available: false, protocol: 'acp', transport: 'command' } },
};

describe('useRuntimeRefresh', () => {
  let view: ReactTestRenderer | undefined;

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    useWorkbenchStore.setState({
      cuemeshOnline: true,
      cuemeshAgents: [unavailableAgent],
      cuemeshRuntimes: [unavailableRuntime],
    });
  });

  afterEach(() => {
    if (view) {
      act(() => view!.unmount());
      view = undefined;
    }
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('sends only one forced probe even when the target stays unavailable after roster update', async () => {
    const listRuntimes = vi.spyOn(cuemeshClient, 'listRuntimes').mockImplementation(async () => ({
      inventory: undefined as never,
      runtimes: [{ ...unavailableRuntime }],
      installedCommands: [],
      runtimeDiscovery: [],
      discoveryPending: false,
    }));
    const listAgents = vi.spyOn(cuemeshClient, 'listAgents').mockImplementation(async () => [
      { ...unavailableAgent },
    ]);
    vi.spyOn(cuemeshClient, 'getConnectionRevision').mockReturnValue(1);

    let api!: ReturnType<typeof useRuntimeRefresh>;
    function Harness() {
      api = useRuntimeRefresh('workbuddy', 1);
      return null;
    }

    act(() => {
      view = create(createElement(Harness));
    });
    await act(async () => {
      api.refresh();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 25));
    });

    const forcedCalls = listRuntimes.mock.calls.filter(args => args[0] === true);
    expect(forcedCalls).toHaveLength(1);
    expect(listAgents).toHaveBeenCalledTimes(1);
    expect(api.checking).toBe(false);
  });
});
