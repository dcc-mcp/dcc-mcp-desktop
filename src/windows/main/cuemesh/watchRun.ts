import type { PromptEvent, Run, SessionEventPage } from './client';
import { assertEventCursor } from './eventCursor.ts';

const eventPageLimit = 128;

function terminal(run: Run) {
  return run.status === 'completed' || run.status === 'failed' || run.status === 'cancelled';
}

interface WatchRunOptions {
  runId: string;
  cursor: number;
  signal: AbortSignal;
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
export async function watchRun({ runId, cursor, signal, load, onEvents, onDisconnect, onReconnect, wait = waitForRetry }: WatchRunOptions) {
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
      if (failures++ === 0) onDisconnect();
      await wait(Math.min(1000 * 2 ** Math.min(failures - 1, 4), 10_000), signal);
      continue;
    }
    if (signal.aborted) return;
    if (failures) onReconnect();
    failures = 0;
    assertEventCursor(cursor, page);
    cursor = page.next_after;
    onEvents(page.events.filter((event) => event.data.run_id === runId));
    if (terminal(run)) terminalRun = run;
    if (page.events.length >= eventPageLimit) continue;
    // The run and event reads start together. Once a terminal status is first
    // observed, read events again from the returned cursor so a short page
    // created before the final commit cannot hide the stream tail.
    if (terminalRun && afterTerminalObserved) return terminalRun;
    if (terminalRun) continue;
    await wait(250, signal);
  }
}
