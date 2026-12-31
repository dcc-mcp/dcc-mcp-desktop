import { useEffect, useMemo, useRef, useState } from 'react';
import { cuemeshClient } from '../../api/cuemeshClient';
import { eventPageLimit, readEventPage } from '../../lib/cueMeshCursor';
import { SessionActivity } from '../../lib/sessionActivity';
import type { ChatTurn, WorkbenchThread } from '../../types/workbench';
import { logTelemetry } from '../../lib/telemetryLogger';

interface History {
  owner: string;
  source: string;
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
  for (let page = 0; page < 4 && !signal.aborted && after < cursor; page++) {
    const raw = await cuemeshClient.getSessionEvents(sessionId, after, signal);
    const result = readEventPage(after, raw, sessionId);
    if (!result.events.length || signal.aborted) break;
    trace.append(result.events.filter(event => event.seq <= cursor), id => runs.has(id));
    after = result.next_after;
    if (raw.events.length < eventPageLimit) break;
  }
  return trace;
}

export function useThreadActivity(
  thread: WorkbenchThread | null, turns: ChatTurn[], revision: number | undefined, enabled: boolean,
) {
  const [history, setHistory] = useState<History>();
  const sessionId = thread?.cuemeshSessionId;
  const cursor = thread?.eventCursor ?? -1;
  const eligible = enabled && sessionId && !thread.isDraft &&
    Number.isSafeInteger(cursor) && cursor >= 0 && revision !== undefined;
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
      setHistory({ owner, source, cursor, trace: null });
      logTelemetry({ category: 'ui', action: 'render.failed', ok: false, meta: { code: 'activity_history_unavailable' } });
    };
    const timer = setTimeout(() => {
      controller.abort();
      unavailable();
    }, 8000);
    void readRecentActivity(sessionId, cursor, new Set<string>(JSON.parse(runKeys)), controller.signal).then(trace => {
      if (!controller.signal.aborted && revision === cuemeshClient.getConnectionRevision()) {
        setHistory({ owner, source, cursor, trace });
      }
    }).catch(() => {
      if (!controller.signal.aborted) unavailable();
    }).finally(() => clearTimeout(timer));
    return () => { current = false; controller.abort(); clearTimeout(timer); };
  }, [owner, source, sessionId, revision, runKeys, loadedOwner]);

  const hydrated = useMemo(() => {
    if (!owner || history?.owner !== owner || !history.trace || revision !== cuemeshClient.getConnectionRevision()) return turns;
    return turns.map(turn => {
      const steps = history.trace.steps(turn.runId);
      return steps?.length && !turn.streaming && !turn.steps.length ? { ...turn, steps } : turn;
    });
  }, [turns, owner, history, revision]);
  return { turns: hydrated, status: failed ? 'unavailable' : owner && loadedOwner !== owner ? 'pending' : 'ready' };
}
