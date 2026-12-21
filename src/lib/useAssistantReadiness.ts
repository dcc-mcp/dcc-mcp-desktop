import { useEffect, useState } from 'react';
import { cuemeshClient } from '../api/cuemeshClient';
import { scanLocalAgents } from '../api/workbenchCommands';
import { useWorkbenchStore } from '../stores/useWorkbenchStore';
import { assistantReadiness } from './assistantReadiness';

// Shared by the wizard and settings. A manual check never replays bootstrap,
// replaces the current conversation or starts an installation.
const readinessInvalidationListeners = new Set<() => void>();

export function invalidateAssistantReadiness(): void {
  for (const listener of readinessInvalidationListeners) {
    listener();
  }
}

export function useAssistantReadiness(active: boolean) {
  const agents = useWorkbenchStore(s => s.cuemeshAgents);
  const runtimes = useWorkbenchStore(s => s.cuemeshRuntimes);
  const online = useWorkbenchStore(s => s.cuemeshOnline);
  const inventory = useWorkbenchStore(s => s.assistantInventory);
  const detected = useWorkbenchStore(s => s.detectedAgents);
  const preference = useWorkbenchStore(s => s.preferredAssistantId);
  const [serviceChoice, setServiceChoice] = useState<string | null>();
  const [failure, setFailure] = useState(false);
  const [checking, setChecking] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!active) return;
    const listener = () => setAttempt(n => n + 1);
    readinessInvalidationListeners.add(listener);
    return () => {
      readinessInvalidationListeners.delete(listener);
    };
  }, [active]);

  useEffect(() => {
    if (!active) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    const check = async (round: number) => {
      setChecking(true);
      setFailure(false);
      try {
        const [snapshot, profiles, saved, local] = await Promise.all([
          cuemeshClient.listRuntimes(attempt > 0 && round === 0),
          cuemeshClient.listAgents(AbortSignal.timeout(5000)),
          round === 0 ? cuemeshClient.preferredAssistant().catch(() => undefined) : undefined,
          attempt > 0 && round === 0 ? scanLocalAgents().catch(() => undefined) : undefined,
        ]);
        if (disposed) return;
        if (round === 0) setServiceChoice(saved);
        useWorkbenchStore.setState({
          cuemeshRuntimes: snapshot.runtimes,
          cuemeshAgents: profiles,
          assistantInventory: snapshot.inventory,
          cuemeshOnline: true,
          cuemeshError: null,
          ...(local ? { detectedAgents: local } : {}),
        });
        if (snapshot.inventory.pending && round < 4) {
          timer = setTimeout(() => void check(round + 1), 1000 + round * 400);
        } else {
          setChecking(false);
        }
      } catch {
        if (!disposed) {
          setFailure(true);
          setChecking(false);
        }
      }
    };
    void check(0);
    return () => { disposed = true; clearTimeout(timer); };
  }, [active, attempt]);

  return {
    ...assistantReadiness({
      agents, runtimes, detected, inventory, online: online && !failure,
      preferredId: preference ?? (serviceChoice === undefined ? inventory?.serviceDefault : serviceChoice ?? undefined),
    }),
    checking, failed: failure || !online, refresh: () => setAttempt(n => n + 1),
  };
}
