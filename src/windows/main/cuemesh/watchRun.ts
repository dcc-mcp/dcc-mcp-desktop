import { assertRunOwner, belongsToRun, withLiveExecution, type LiveRunOptions, type ReportExecution } from '../../../lib/assistantExecution.ts';
import { isAssistantSnapshot, sessionMessages } from '../../../lib/chatTranscript.ts';
import type { Message, MessageHistory, PromptEvent, Run, SessionEventPage } from './client';
import { eventPageLimit, readEventPage } from './eventCursor.ts';

function terminal(run: Run) {
  return run.status === 'completed' || run.status === 'failed' || run.status === 'cancelled';
}

interface WatchRunOptions extends LiveRunOptions {
  cursor: number;
  load: (cursor: number) => Promise<[Run, SessionEventPage]>;
  readHistory?: () => Promise<MessageHistory>;
  onEvents: (events: PromptEvent[], snapshots?: Message[]) => void;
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
  { runId, sessionId, cursor, signal, load, readHistory, onEvents, onDisconnect, onReconnect, wait = waitForRetry }: WatchRunOptions,
  report: ReportExecution,
) {
  let failures = 0;
  let consecutiveReplays = 0;
  let terminalRun: Run | undefined;
  while (!signal.aborted) {
    const afterTerminalObserved = !!terminalRun;
    let run: Run;
    let page: ReturnType<typeof readEventPage<PromptEvent>>;
    let snapshots: Message[] | undefined;
    let events: PromptEvent[];
    let fullPage: boolean;
    try {
      let raw: SessionEventPage;
      [run, raw] = await load(cursor);
      if (signal.aborted) return;
      assertRunOwner(run, runId, sessionId);
      fullPage = raw.events.length >= eventPageLimit;
      page = readEventPage(cursor, raw, sessionId, consecutiveReplays);
      events = page.events.filter(event => belongsToRun(event, runId, sessionId));
      if (readHistory && events.some(isAssistantSnapshot)) {
        snapshots = sessionMessages((await readHistory()).messages, sessionId);
      }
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
    cursor = page.next_after;
    if (terminal(run)) terminalRun = run;
    if (page.replay) {
      await wait(Math.min(100 * 2 ** consecutiveReplays++, 1000), signal);
      continue;
    }
    consecutiveReplays = 0;
    report(events, terminalRun?.status ?? run.status, fullPage);
    onEvents(events, snapshots);
    if (fullPage) continue;
    // The run and event reads start together. Once a terminal status is first
    // observed, read events again from the returned cursor so a short page
    // created before the final commit cannot hide the stream tail.
    if (terminalRun && afterTerminalObserved) return terminalRun;
    if (terminalRun) continue;
    await wait(250, signal);
  }
}
