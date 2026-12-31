import { useEffect, useRef, useState } from 'react';
import { cuemeshClient } from '../../../api/cuemeshClient';
import { useWorkbenchStore } from '../../../stores/useWorkbenchStore';
import { checkingAgent, readRuntimeDirectory, runtimeAgentIds } from './runtimeDiscovery';

/** Refresh just the roster. Rebootstrapping the workbench would also replace the open composer. */
export function useRuntimeRefresh(engine: string | undefined, connection: number) {
  const agents = useWorkbenchStore(state => state.cuemeshAgents);
  const runtimes = useWorkbenchStore(state => state.cuemeshRuntimes);
  const pending = !!engine && checkingAgent(runtimeAgentIds(engine), agents, runtimes);
  const [request, setRequest] = useState(0);
  const consumed = useRef(0);
  const [checking, setChecking] = useState(false);
  useEffect(() => {
    // Publishing a fresh roster changes both effect dependencies. A click may
    // force one probe only, even when that probe still finds no available agent.
    const forced = request !== consumed.current;
    consumed.current = request;
    if (!engine || (!pending && !forced)) {
      setChecking(false);
      return;
    }
    let disposed = false;
    const current = () => {
      const state = useWorkbenchStore.getState();
      return !disposed && state.cuemeshOnline && connection === cuemeshClient.getConnectionRevision() &&
        state.cuemeshAgents === agents && state.cuemeshRuntimes === runtimes;
    };
    setChecking(true);
    void readRuntimeDirectory(cuemeshClient, runtimeAgentIds(engine), current, forced).then(result => {
      if (!result || !current()) return;
      setChecking(false);
      const { inventory } = result;
      useWorkbenchStore.setState({
        cuemeshAgents: result.agents, cuemeshRuntimes: inventory.runtimes,
        assistantInventory: inventory.inventory,
        cuemeshRuntimeDiscovery: inventory.runtimeDiscovery ?? [],
        cuemeshRuntimeDiscoveryPending: inventory.discoveryPending ?? false,
      });
    }).catch(() => {
      // Keep the prior roster; a failed refresh cannot grant a switch.
    }).finally(() => {
      if (!disposed) setChecking(false);
    });
    return () => { disposed = true; };
  }, [agents, connection, engine, pending, request, runtimes]);
  return { pending, checking, refresh: () => setRequest(value => value + 1) };
}
