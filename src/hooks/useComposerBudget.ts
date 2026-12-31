import { useCallback, useEffect, useRef, useState } from 'react';
import { compactSessionNow, fetchSessionUsage, type SessionUsageResponse } from '../api/contextBudgetClient';
import { isDraftThreadId } from '../lib/threadLifecycle';

interface ComposerBudgetOptions {
  sessionId?: string | null;
  enabled: boolean;
  isRunning?: boolean;
  onCompacted: (savedTokens: number) => void;
  onError: (message: string) => void;
}

type Snapshot = Pick<SessionUsageResponse, 'sessionId' | 'usage' | 'compaction' | 'rateLimits'>;

/** The context ring, /status and /compact share one read and one active compaction per composer. */
export function useComposerBudget({ sessionId, enabled, isRunning, onCompacted, onError }: ComposerBudgetOptions) {
  const id = sessionId && !isDraftThreadId(sessionId) ? sessionId : undefined;
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [compacting, setCompacting] = useState(false);
  const pending = useRef(false);
  const revision = useRef(0);

  useEffect(() => {
    setSnapshot(undefined);
    setCompacting(false);
    return () => {
      pending.current = false;
      revision.current++;
    };
  }, [id]);

  useEffect(() => {
    if (!enabled || !id || pending.current) return;
    const current = ++revision.current;
    void fetchSessionUsage(id).then(next => {
      if (current === revision.current && next?.sessionId === id) setSnapshot(next);
    });
  }, [enabled, id, isRunning]);

  const compact = useCallback(async () => {
    if (!id || pending.current) return;
    const current = ++revision.current;
    pending.current = true;
    setCompacting(true);
    try {
      const receipt = await compactSessionNow(id, { mode: 'managed' });
      if (current !== revision.current || !receipt.ok || receipt.sessionId !== id) return;
      setSnapshot(previous => ({
        sessionId: id, usage: receipt.usage, compaction: receipt.compaction,
        rateLimits: previous?.sessionId === id ? previous.rateLimits : undefined,
      }));
      onCompacted(receipt.compaction.savedTokens);
    } catch (error) {
      if (current === revision.current) onError(error instanceof Error ? error.message : String(error));
    } finally {
      if (current === revision.current) {
        pending.current = false;
        setCompacting(false);
      }
    }
  }, [id, onCompacted, onError]);

  return {
    sessionId: id,
    snapshot: snapshot?.sessionId === id ? snapshot : undefined,
    compacting,
    compact: id ? compact : undefined,
  };
}

export type ComposerBudget = ReturnType<typeof useComposerBudget>;
