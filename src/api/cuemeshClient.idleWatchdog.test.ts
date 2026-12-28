import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockFetch = vi.fn();

vi.mock('./tauriLoopbackFetch', () => ({
  loopbackAwareFetch: (...args: unknown[]) => mockFetch(...args),
}));

import { cuemeshClient, type CueMeshPromptEvent } from './cuemeshClient';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function abortResponse(): Response {
  const error = new Error('The operation was aborted');
  error.name = 'AbortError';
  return Promise.reject(error) as unknown as Response;
}

function event(
  seq: number,
  event_type: string,
  createdAtMs: number,
  data: CueMeshPromptEvent['data'] = {},
): CueMeshPromptEvent {
  return {
    seq,
    event_type,
    created_at: new Date(createdAtMs).toISOString(),
    data: { run_id: 'run_idle_1', session_id: 'ses_idle_1', ...data },
  };
}

const startedAtMs = Date.parse('2026-12-24T10:00:00.000Z');

function mockPoll(runStatus: string, events: CueMeshPromptEvent[], onEventPoll?: () => void) {
  mockFetch.mockImplementation((url: string, init?: RequestInit) => {
    if (init?.signal?.aborted) return abortResponse();
    if (String(url).includes('/events.json')) {
      onEventPoll?.();
      const after = Number(new URL(String(url), 'http://localhost').searchParams.get('after') ?? -1);
      const page = events.filter((ev) => ev.seq > after);
      return Promise.resolve(jsonResponse({ events: page, next_after: page.at(-1)?.seq ?? after }));
    }
    return Promise.resolve(jsonResponse({
      id: 'run_idle_1',
      session_id: 'ses_idle_1',
      status: runStatus,
    }));
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(startedAtMs);
});

afterEach(() => {
  mockFetch.mockReset();
  vi.useRealTimers();
});

describe('CueMeshClient watchSessionRun idle watchdog', () => {
  it.each([
    { next_after: 33 }, { events: [] }, { events: [], next_after: null },
    { events: [], next_after: 33, session_id: 'another' },
  ])('rejects an invalid tail response instead of synthesizing an empty page %#', async payload => {
    mockFetch.mockResolvedValueOnce(jsonResponse(payload));
    await expect(cuemeshClient.getSessionEvents('ses_idle_1', 33)).rejects.toThrow(/cursor|session/);
  });

  it('waits for a fresh terminal tail when only older records are retransmitted', async () => {
    const sessionId = 'ses_idle_1';
    const runId = 'run_idle_1';
    const snapshot = (seq: number) => ({
      ...event(seq, 'message.created', startedAtMs, { role: 'assistant', message_id: 'plan' }),
      id: 'event-' + seq, session_id: sessionId,
    });
    const cursors: number[] = [];
    const pages = [snapshot(33), snapshot(32), snapshot(34)];
    mockFetch.mockImplementation(async (url: string) => {
      if (url.includes('/events.json')) {
        cursors.push(Number(new URL(url, 'http://localhost').searchParams.get('after')));
        const row = pages.shift()!;
        return jsonResponse({ events: [row], next_after: row.seq });
      }
      if (url.endsWith('/messages')) return jsonResponse({ messages: [{
        role: 'assistant', run_id: runId, session_id: sessionId, id: 'plan', content: pages.length ? 'draft' : 'final',
      }] });
      return jsonResponse({ id: runId, session_id: sessionId, status: 'completed', output: 'draft' });
    });
    const replies: string[] = [];
    const watch = cuemeshClient.watchSessionRun({
      sessionId, runId, initialCursor: 32, signal: new AbortController().signal,
      onEvents: (_events, _cursor, messages) => replies.push(messages![0].content),
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(cursors).toEqual([32, 33]);
    await vi.advanceTimersByTimeAsync(1000);
    await expect(watch).resolves.toMatchObject({ status: 'completed' });
    expect(cursors).toEqual([32, 33, 33]);
    expect(replies).toEqual(['draft', 'final']);
  });

  it('rejects persistent replay without publishing or cancelling the backend run', async () => {
    const sessionId = 'ses_idle_1';
    const runId = 'run_idle_1';
    const old = { ...event(32, 'prompt.delta', startedAtMs, { delta: 'old' }), id: 'old', session_id: sessionId };
    mockFetch.mockImplementation(async (url: string) => url.includes('/events.json')
      ? jsonResponse({ events: [old], next_after: 32 })
      : jsonResponse({ id: runId, session_id: sessionId, status: 'completed' }));
    const onEvents = vi.fn();
    const result = expect(cuemeshClient.watchSessionRun({
      sessionId, runId, initialCursor: 33, signal: new AbortController().signal, onEvents,
    })).rejects.toThrow(/cursor did not advance/);
    await Promise.all([result, vi.advanceTimersByTimeAsync(3000)]);
    expect(onEvents).not.toHaveBeenCalled();
    expect(mockFetch.mock.calls.filter(([url]) => url.includes('/events.json'))).toHaveLength(6);
    expect(mockFetch.mock.calls.some(([url]) => url.endsWith('/cancel'))).toBe(false);
  });

  it('cancels a completely silent ACP turn at the idle deadline instead of waiting two hours', async () => {
    let pollCount = 0;
    mockPoll('running', [event(0, 'prompt.started', startedAtMs)], () => { pollCount += 1; });
    const onEvents = vi.fn();
    const controller = new AbortController();
    const pending = cuemeshClient.watchSessionRun({
      sessionId: 'ses_idle_1',
      runId: 'run_idle_1',
      initialCursor: -1,
      signal: controller.signal,
      onEvents,
    });
    await vi.advanceTimersByTimeAsync(299_000);
    expect(controller.signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(2_000);
    await expect(pending).resolves.toMatchObject({
      id: 'run_idle_1',
      status: 'failed',
      error: 'needs_reconciliation: CueMesh prompt timed out after a period of inactivity; backend run status unconfirmed, inspect before continuing',
    });
    expect(pollCount).toBeGreaterThan(1);
    expect(mockFetch.mock.calls.filter(([url]) => String(url).includes('/cancel'))).toHaveLength(1);
  });

  it('renews the idle deadline when server events report progress', async () => {
    let events = [event(0, 'prompt.started', startedAtMs)];
    mockFetch.mockImplementation((url: string, init?: RequestInit) => {
      if (init?.signal?.aborted) return abortResponse();
      if (String(url).includes('/events.json')) {
        const after = Number(new URL(String(url), 'http://localhost').searchParams.get('after') ?? -1);
        const nowMs = Date.now();
        if (nowMs >= startedAtMs + 180_000 && events.length === 1) {
          events = [
            ...events,
            event(1, 'prompt.tool.completed', startedAtMs + 180_000),
          ];
        }
        const page = events.filter((ev) => ev.seq > after);
        return Promise.resolve(jsonResponse({ events: page, next_after: page.at(-1)?.seq ?? after }));
      }
      return Promise.resolve(jsonResponse({
        id: 'run_idle_1',
        session_id: 'ses_idle_1',
        status: 'running',
      }));
    });
    const controller = new AbortController();
    const pending = cuemeshClient.watchSessionRun({
      sessionId: 'ses_idle_1',
      runId: 'run_idle_1',
      initialCursor: -1,
      signal: controller.signal,
      onEvents: vi.fn(),
    });
    await vi.advanceTimersByTimeAsync(450_000);
    expect(controller.signal.aborted).toBe(false);
    controller.abort();
    await expect(pending).resolves.toMatchObject({ status: 'cancelled' });
  });

  it('bounds a pending approval by its server expiry timestamp', async () => {
    const approvalAtMs = startedAtMs + 215_000;
    const expiresAtMs = startedAtMs + 245_000;
    mockFetch.mockImplementation((url: string, init?: RequestInit) => {
      if (init?.signal?.aborted) return abortResponse();
      if (String(url).includes('/events.json')) {
        const after = Number(new URL(String(url), 'http://localhost').searchParams.get('after') ?? -1);
        const events = Date.now() >= approvalAtMs
          ? [
              event(0, 'prompt.started', startedAtMs),
              event(1, 'prompt.approval.requested', approvalAtMs, {
                expires_at: new Date(expiresAtMs).toISOString(),
              }),
            ]
          : [event(0, 'prompt.started', startedAtMs)];
        const page = events.filter((ev) => ev.seq > after);
        return Promise.resolve(jsonResponse({ events: page, next_after: page.at(-1)?.seq ?? after }));
      }
      return Promise.resolve(jsonResponse({
        id: 'run_idle_1',
        session_id: 'ses_idle_1',
        status: 'running',
      }));
    });
    const controller = new AbortController();
    const pending = cuemeshClient.watchSessionRun({
      sessionId: 'ses_idle_1',
      runId: 'run_idle_1',
      initialCursor: -1,
      signal: controller.signal,
      onEvents: vi.fn(),
    });
    await vi.advanceTimersByTimeAsync(244_000);
    expect(controller.signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(2_000);
    await expect(pending).resolves.toMatchObject({
      status: 'failed',
      error: 'needs_reconciliation: CueMesh prompt timed out after a period of inactivity; backend run status unconfirmed, inspect before continuing',
    });
  });

  it('resolves an in-flight AbortError as cancelled on explicit user stop', async () => {
    const controller = new AbortController();
    mockFetch.mockImplementation((_url: string, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const error = new Error('The operation was aborted');
          error.name = 'AbortError';
          reject(error);
        }, { once: true });
      }));
    const pending = cuemeshClient.watchSessionRun({
      sessionId: 'ses_idle_1',
      runId: 'run_idle_1',
      initialCursor: -1,
      signal: controller.signal,
      onEvents: vi.fn(),
    });
    await vi.advanceTimersByTimeAsync(100);
    controller.abort();
    await expect(pending).resolves.toMatchObject({ status: 'cancelled' });
    expect(mockFetch.mock.calls.filter(([url]) => String(url).includes('/cancel'))).toHaveLength(0);
  });

  it('reconciles a backend completion that races with the idle watchdog abort', async () => {
    mockFetch.mockImplementation((url: string) => {
      if (String(url).includes('/events.json')) {
        return new Promise((_resolve, reject) => {
          vi.stubGlobal('__watchAbort', reject);
        });
      }
      return Promise.resolve(jsonResponse({ id: 'run_idle_1', session_id: 'ses_idle_1', status: 'completed' }));
    });
    const controller = new AbortController();
    const pending = cuemeshClient.watchSessionRun({
      sessionId: 'ses_idle_1',
      runId: 'run_idle_1',
      initialCursor: -1,
      signal: controller.signal,
      onEvents: vi.fn(),
    });
    await vi.advanceTimersByTimeAsync(300_000);
    const abortError = new Error('The operation was aborted');
    abortError.name = 'AbortError';
    (globalThis as unknown as { __watchAbort: (error: Error) => void }).__watchAbort(abortError);
    vi.unstubAllGlobals();
    await expect(pending).resolves.toMatchObject({ status: 'completed' });
    expect(mockFetch.mock.calls.filter(([url]) => String(url).includes('/cancel'))).toHaveLength(0);
  });

  it('does not let old replayed created_at timestamps expire a live turn', async () => {
    let events = [
      event(0, 'prompt.started', startedAtMs - 3_600_000),
      event(1, 'prompt.tool.completed', startedAtMs - 3_599_000),
    ];
    mockFetch.mockImplementation((url: string, init?: RequestInit) => {
      if (init?.signal?.aborted) return abortResponse();
      if (String(url).includes('/events.json')) {
        const after = Number(new URL(String(url), 'http://localhost').searchParams.get('after') ?? -1);
        const nowMs = Date.now();
        if (nowMs >= startedAtMs + 120_000 && events.length === 2) {
          events = [...events, event(2, 'prompt.delta', startedAtMs - 1_000)];
        }
        const page = events.filter((ev) => ev.seq > after);
        return Promise.resolve(jsonResponse({ events: page, next_after: page.at(-1)?.seq ?? after }));
      }
      return Promise.resolve(jsonResponse({
        id: 'run_idle_1',
        session_id: 'ses_idle_1',
        status: 'running',
      }));
    });
    const controller = new AbortController();
    const pending = cuemeshClient.watchSessionRun({
      sessionId: 'ses_idle_1',
      runId: 'run_idle_1',
      initialCursor: -1,
      signal: controller.signal,
      onEvents: vi.fn(),
    });
    await vi.advanceTimersByTimeAsync(250_000);
    expect(controller.signal.aborted).toBe(false);
    controller.abort();
    await expect(pending).resolves.toMatchObject({ status: 'cancelled' });
  });
});
