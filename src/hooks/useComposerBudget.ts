import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { compactSessionNow, fetchSessionUsage, type SessionUsageResponse } from '../api/contextBudgetClient';
import { ownerKey, type EngineOwner } from '../stores/engineSelection';

interface ComposerBudgetOptions {
  owner: EngineOwner;
  gaugeVisible: boolean;
  trayOpen: boolean;
  isRunning?: boolean;
  onCompacted: (savedTokens: number) => void;
  onError: (message: string) => void;
}

type Snapshot = Pick<SessionUsageResponse, 'sessionId' | 'usage' | 'compaction' | 'rateLimits'>;
interface BudgetRequest {
  scope: string;
  revision: number;
  compacting: boolean;
  read?: 'pending' | number;
}

// Reuse the gauge read when opening the tray immediately. Later explicit opens refresh idle quotas.
const GAUGE_REUSE_MS = 1_000;

/** The context ring, /status and /compact share the active connection, agent and thread. */
export function useComposerBudget({
  owner, gaugeVisible, trayOpen, isRunning, onCompacted, onError,
}: ComposerBudgetOptions) {
  const scope = ownerKey(owner);
  const id = owner.sessionId;
  const enabled = gaugeVisible || trayOpen;
  const active = useRef<BudgetRequest | null>(null);
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [compacting, setCompacting] = useState(false);

  useLayoutEffect(() => {
    active.current = { scope, revision: 0, compacting: false };
    setSnapshot(undefined);
    setCompacting(false);
    return () => { active.current = null; };
  }, [scope]);

  const read = useCallback(async (reuse: boolean) => {
    const request = active.current;
    if (!id || request?.scope !== scope || request.compacting) return;
    if (reuse && (request.read === 'pending' ||
      (request.read !== undefined && Date.now() - request.read < GAUGE_REUSE_MS))) return;
    const revision = ++request.revision;
    request.read = 'pending';
    const next = await fetchSessionUsage(id);
    if (active.current !== request || revision !== request.revision) return;
    request.read = undefined;
    if (next?.sessionId === id) {
      request.read = Date.now();
      setSnapshot(next);
    }
  }, [id, scope]);

  useEffect(() => {
    if (enabled) void read(false);
  }, [enabled, read, isRunning]);
  useEffect(() => {
    if (trayOpen) void read(true);
  }, [trayOpen, read]);

  const compact = useCallback(async () => {
    const request = active.current;
    if (!id || request?.scope !== scope || request.compacting) return;
    request.revision++;
    request.read = undefined;
    request.compacting = true;
    setCompacting(true);
    try {
      const receipt = await compactSessionNow(id, { mode: 'managed' });
      if (active.current !== request || !receipt.ok || receipt.sessionId !== id) return;
      request.read = Date.now();
      setSnapshot(previous => ({
        sessionId: id, usage: receipt.usage, compaction: receipt.compaction,
        rateLimits: previous?.rateLimits,
      }));
      onCompacted(receipt.compaction.savedTokens);
    } catch (error) {
      if (active.current === request) onError(error instanceof Error ? error.message : String(error));
    } finally {
      if (active.current === request) {
        request.compacting = false;
        setCompacting(false);
      }
    }
  }, [id, scope, onCompacted, onError]);

  return { scope, sessionId: id ?? undefined, snapshot, compacting, compact: id ? compact : undefined };
}

export type ComposerBudget = ReturnType<typeof useComposerBudget>;
