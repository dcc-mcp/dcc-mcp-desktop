import { useEffect, useMemo, useRef, useState } from 'react';
import { cuemeshClient } from '../../api/cuemeshClient';
import { eventPageLimit, readEventPage } from '../../lib/cueMeshCursor';
import { SessionActivity } from '../../lib/sessionActivity';
import type { ChatTurn, WorkbenchThread } from '../../types/workbench';
import { logTelemetry } from '../../lib/telemetryLogger';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';

const activityRetryListeners = new Set<() => void>();

/** Triggers a fresh history read for active hooks currently in the unavailable state. */
export function retryActivityHistory() {
  for (const listener of activityRetryListeners) listener();
}

interface History {
  owner: string;
  source: string;
  sessionId: string;
  revision: number;
  cursor: number;
  trace: SessionActivity | null;
}

/** One bounded read for the active session, rather than a request for each
 * message. Never replay an instruction to recover missing history. */
export async function readRecentActivity(
  sessionId: string, cursor: number, runs: ReadonlySet<string>, signal: AbortSignal,
) {
  const trace = new SessionActivity(sessionId);
  let after = Math.max(-1, cursor - 4 * eventPageLimit);
  let consecutiveReplays = 0;
  let lastPageFull = false;
  for (let page = 0; page < 4 && !signal.aborted && after < cursor; page++) {
    const raw = await cuemeshClient.getSessionEvents(sessionId, after, signal);
    const result = readEventPage(after, raw, sessionId, consecutiveReplays);
    if (signal.aborted) break;
    if (result.replay) {
      consecutiveReplays += 1;
      lastPageFull = false;
      after = result.next_after;
      continue;
    }
    consecutiveReplays = 0;
    if (!result.events.length) {
      lastPageFull = false;
      break;
    }
    lastPageFull = raw.events.length >= eventPageLimit;
    trace.append(result.events.filter(event => event.seq <= cursor), id => runs.has(id));
    after = result.next_after;
    if (!lastPageFull) break;
  }
  if (!signal.aborted && (consecutiveReplays > 0 || (lastPageFull && after < cursor))) {
    throw new Error(
      consecutiveReplays > 0
        ? 'Activity history replay did not drain'
        : 'Activity history did not reach cursor',
    );
  }
  return trace;
}

export function useThreadActivity(
  thread: WorkbenchThread | null, turns: ChatTurn[], revision: number | undefined, enabled: boolean,
) {
  const [history, setHistory] = useState<History>();
  const [retryNonce, setRetryNonce] = useState(0);
  const sessionId = thread?.cuemeshSessionId;
  const cursor = thread?.eventCursor ?? -1;
  const baseEligible = Boolean(sessionId) && !thread?.isDraft &&
    Number.isSafeInteger(cursor) && cursor >= 0 && revision !== undefined;
  const eligible = enabled && baseEligible;
  const targets = useMemo(() => eligible ? turns.slice(-60).flatMap(turn =>
    !turn.streaming && turn.runId && !turn.steps.length && (!turn.inputOwner ||
      (turn.inputOwner.sessionId === sessionId && turn.inputOwner.connection === revision)) ? [turn.runId] : [],
  ) : [], [eligible, turns, sessionId, revision]);
  const runKeys = JSON.stringify(targets);
  const source = targets.length ? JSON.stringify([revision, sessionId, runKeys]) : '';
  // Keep completed history while another turn streams. The cursor can
  // advance on every delta and must not cause repeated reads.
  const retained = !!source && thread?.running && history?.source === source && history.cursor <= cursor;
  const position = thread?.running ? ['stream', thread.activeRunId] : ['idle', cursor];
  const owner = source && (retained ? history.owner : JSON.stringify([source, position]));
  const loadedOwner = history?.trace ? history.owner : undefined;
  const failed = !!owner && history?.owner === owner && !history.trace;
  useEffect(() => {
    if (!failed) return;
    const retry = () => {
      setHistory(previous => previous?.trace ? previous : undefined);
      setRetryNonce(count => count + 1);
    };
    activityRetryListeners.add(retry);
    return () => { activityRetryListeners.delete(retry); };
  }, [failed]);
  const latestCursor = useRef(cursor);
  useEffect(() => { latestCursor.current = cursor; }, [cursor]);
  useEffect(() => {
    if (!owner || owner === loadedOwner || !sessionId || revision !== cuemeshClient.getConnectionRevision()) return;
    const cursor = latestCursor.current;
    const controller = new AbortController();
    setHistory(previous => previous?.trace ? previous : undefined);
    let current = true;
    const unavailable = () => {
      if (!current || revision !== cuemeshClient.getConnectionRevision()) return;
      setHistory({ owner, source, sessionId, revision, cursor, trace: null });
      logTelemetry({ category: 'ui', action: 'render.failed', ok: false, meta: { code: 'activity_history_unavailable' } });
    };
    const timer = setTimeout(() => {
      controller.abort();
      unavailable();
    }, 8000);
    void readRecentActivity(sessionId, cursor, new Set<string>(JSON.parse(runKeys)), controller.signal).then(trace => {
      if (!controller.signal.aborted && revision === cuemeshClient.getConnectionRevision()) {
        setHistory({ owner, source, sessionId, revision, cursor, trace });
      }
    }).catch(() => {
      if (!controller.signal.aborted) unavailable();
    }).finally(() => clearTimeout(timer));
    return () => { current = false; controller.abort(); clearTimeout(timer); };
  }, [owner, source, sessionId, revision, runKeys, loadedOwner, retryNonce]);

  useEffect(() => {
    const trace = history?.trace;
    if (!trace || !baseEligible || !thread?.id || !sessionId || revision === undefined ||
        history.sessionId !== sessionId || history.revision !== revision ||
        revision !== cuemeshClient.getConnectionRevision()) return;
    const missingFailureTurnIds = turns
      .filter(turn => !turn.streaming && !turn.errorText && !turn.runReviewResolved && turn.runId &&
        turn.agentId === thread.agentId &&
        (!turn.inputOwner || (turn.inputOwner.sessionId === sessionId && turn.inputOwner.connection === revision)) &&
        trace.failed(turn.runId))
      .map(turn => ({ id: turn.id, runId: turn.runId! }));
    if (!missingFailureTurnIds.length) return;
    const state = useWorkbenchStore.getState();
    const live = state.threads.find(item => item.id === thread.id);
    if (!live || live.cuemeshSessionId !== sessionId || live.agentId !== thread.agentId ||
        revision !== cuemeshClient.getConnectionRevision()) return;
    const recoveredById = new Map(missingFailureTurnIds.map(item => [item.id, item.runId]));
    let changed = false;
    const nextThreads = state.threads.map(item => {
      if (item.id !== thread.id) return item;
      const nextTurns = item.turns.map(turn => {
        const expectedRunId = recoveredById.get(turn.id);
        if (!expectedRunId || turn.runId !== expectedRunId || turn.errorText || turn.streaming ||
            turn.runReviewResolved || turn.agentId !== item.agentId ||
            (turn.inputOwner && (turn.inputOwner.sessionId !== sessionId || turn.inputOwner.connection !== revision))) {
          return turn;
        }
        changed = true;
        return { ...turn, errorText: 'Run failed' };
      });
      return changed ? { ...item, turns: nextTurns } : item;
    });
    if (changed) useWorkbenchStore.setState({ threads: nextThreads });
  }, [history, baseEligible, thread?.id, thread?.agentId, turns, sessionId, revision]);

  const hydrated = useMemo(() => {
    const trace = history?.trace;
    if (!trace || !baseEligible || !sessionId || revision === undefined ||
        history.sessionId !== sessionId || history.revision !== revision ||
        revision !== cuemeshClient.getConnectionRevision()) return turns;
    const fullMatch = Boolean(owner && history.owner === owner);
    return turns.map(turn => {
      if (turn.streaming || !turn.runId) return turn;
      if (turn.inputOwner && (turn.inputOwner.sessionId !== sessionId || turn.inputOwner.connection !== revision)) return turn;
      const steps = trace.steps(turn.runId);
      const runFailed = trace.failed(turn.runId) && !turn.errorText;
      if (fullMatch) {
        const nextSteps = steps?.length && !turn.steps.length ? steps : turn.steps;
        if (nextSteps === turn.steps && !runFailed) return turn;
        return { ...turn, steps: nextSteps, ...(runFailed ? { errorText: 'Run failed' } : {}) };
      }
      // Hidden mode still needs recovered failure evidence for the failure card and Retry.
      const failedSteps = !turn.steps.length && steps?.some(step => step.status === 'failed' && !step.cancelled)
        ? steps
        : undefined;
      if (!failedSteps && !runFailed) return turn;
      return {
        ...turn,
        ...(failedSteps ? { steps: failedSteps } : {}),
        ...(runFailed ? { errorText: 'Run failed' } : {}),
      };
    });
  }, [turns, owner, history, baseEligible, sessionId, revision]);
  return { turns: hydrated, status: failed ? 'unavailable' : owner && loadedOwner !== owner ? 'pending' : 'ready' };
}
