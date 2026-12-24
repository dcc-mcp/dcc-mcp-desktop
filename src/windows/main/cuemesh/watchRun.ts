import { assertRunOwner, belongsToRun, withLiveExecution, type LiveRunOptions, type ReportExecution } from '../../../lib/assistantExecution.ts';
import type { PromptEvent, Run, SessionEventPage } from './client';
import { assertEventCursor, eventPageLimit } from './eventCursor.ts';

function terminal(run: Run) {
  return run.status === 'completed' || run.status === 'failed' || run.status === 'cancelled';
}

interface WatchRunOptions extends LiveRunOptions {
  cursor: number;
  load: (cursor: number) => Promise<[Run, SessionEventPage]>;
  onEvents: (events: PromptEvent[]) => void;
  onDisconnect: () => void;
  onReconnect: () => void;
  wait?: (delay: number, signal: AbortSignal) => Promise<void>;
}

function waitForRetry(delay: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, delay);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    }
    signal.addEventListener('abort', done, { once: true });
  });
}

function retryable(cause: unknown) {
  const message = cause instanceof Error ? cause.message : String(cause);
  return message.includes('Unable to reach the CueMesh service')
    || message.includes('CueMesh request timed out')
    || /CueMesh returned HTTP (?:429|5\d\d)\b/.test(message);
}

// The server owns the run lifetime; a slow DCC task must not time out in the UI.
export function watchRun(options: WatchRunOptions) {
  return withLiveExecution(options, (report) => pollRun(options, report));
}

async function pollRun(
  { runId, sessionId, cursor, signal, load, onEvents, onDisconnect, onReconnect, wait = waitForRetry }: WatchRunOptions,
  report: ReportExecution,
) {
  let failures = 0;
  let terminalRun: Run | undefined;
  while (!signal.aborted) {
    const afterTerminalObserved = !!terminalRun;
    let run: Run;
    let page: SessionEventPage;
    try {
      [run, page] = await load(cursor);
    } catch (cause) {
      if (signal.aborted) return;
      if (!retryable(cause)) throw cause;
      report([], 'disconnected');
      if (failures++ === 0) onDisconnect();
      await wait(Math.min(1000 * 2 ** Math.min(failures - 1, 4), 10_000), signal);
      continue;
    }
    if (signal.aborted) return;
    if (failures) onReconnect();
    failures = 0;
    assertRunOwner(run, runId, sessionId);
    assertEventCursor(cursor, page);
    cursor = page.next_after;
    const events = page.events.filter((event) => belongsToRun(event, runId, sessionId));
    if (terminal(run)) terminalRun = run;
    report(events, terminalRun?.status ?? run.status, page.events.length >= eventPageLimit);
    onEvents(events);
    if (page.events.length >= eventPageLimit) continue;
    // The run and event reads start together. Once a terminal status is first
    // observed, read events again from the returned cursor so a short page
    // created before the final commit cannot hide the stream tail.
    if (terminalRun && afterTerminalObserved) return terminalRun;
    if (terminalRun) continue;
    await wait(250, signal);
  }
}
