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

function mockPoll(runStatus: string, events: CueMeshPromptEvent[]) {
  mockFetch.mockImplementation((url: string) => {
    if (String(url).includes('/events.json')) {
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

const startedAtMs = Date.parse('2026-12-24T10:00:00.000Z');

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(startedAtMs);
});

afterEach(() => {
  mockFetch.mockReset();
  vi.useRealTimers();
});

describe('CueMeshClient watchSessionRun idle watchdog', () => {
  it('cancels a completely silent ACP turn at the idle deadline instead of waiting two hours', async () => {
    mockPoll('running', [event(0, 'prompt.started', startedAtMs)]);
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
      error: 'CueMesh prompt timed out after a period of inactivity',
    });
  });

  it('renews the idle deadline when server events report progress', async () => {
    let events = [event(0, 'prompt.started', startedAtMs)];
    mockFetch.mockImplementation((url: string) => {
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
    mockFetch.mockImplementation((url: string) => {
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
      error: 'CueMesh prompt timed out after a period of inactivity',
    });
  });
});
