import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BuddySidecarStatus } from '../types/buddy';

const invokeMock = vi.fn();
const listenMock = vi.fn();
const stopStreamMock = vi.fn();
const subscribeMock = vi.fn();
const getSnapshotMock = vi.fn();

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

vi.mock('@tauri-apps/api/event', () => ({
  listen: (...args: unknown[]) => listenMock(...args),
}));

vi.mock('../api/buddyClient', () => ({
  BuddyClient: class {
    constructor(readonly httpAddr: string) {}
    getSnapshot = getSnapshotMock;
    subscribe = subscribeMock;
  },
}));

import { useBuddyStore } from './useBuddyStore';

const HTTP_ADDR = '127.0.0.1:49888';

function status(overrides: Partial<BuddySidecarStatus> = {}): BuddySidecarStatus {
  return {
    state: 'stopped',
    mode: 'stopped',
    adopted: false,
    pid: null,
    version: null,
    protocol_version: null,
    endpoint: '',
    http_addr: null,
    ws_url: null,
    sse_url: null,
    snapshot_url: null,
    started_at: null,
    last_error: null,
    binary: 'agent-buddy-daemon',
    ...overrides,
  };
}

function snapshot(seq: number) {
  return {
    seq,
    sessions: [],
    recent_events: [],
    active_focus: null,
    yielded: false,
  };
}

describe('Buddy store stream recovery after a transient daemon probe failure', () => {
  let emitStatus: ((event: { payload: BuddySidecarStatus }) => void) | null;
  let originalFetch: typeof globalThis.fetch;

  beforeEach(() => {
    vi.useFakeTimers();
    emitStatus = null;
    listenMock.mockReset().mockImplementation(async (_channel, handler) => {
      emitStatus = handler;
      return () => {
        emitStatus = null;
      };
    });
    invokeMock.mockReset();
    getSnapshotMock.mockReset().mockResolvedValue(snapshot(1));
    stopStreamMock.mockReset();
    subscribeMock.mockReset().mockReturnValue(stopStreamMock);
    originalFetch = globalThis.fetch;
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 500 })));
    useBuddyStore.setState({
      sidecar: status(),
      transport: 'disconnected',
      connectionError: null,
      statusSeq: 0,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    globalThis.fetch = originalFetch;
  });

  it('keeps recovery polling after a stopped status retains http_addr', async () => {
    const running = status({
      state: 'running',
      mode: 'bundled',
      http_addr: HTTP_ADDR,
      snapshot_url: `http://${HTTP_ADDR}/v1/snapshot`,
    });
    const stoppedKeepingHttp = status({
      state: 'stopped',
      mode: 'stopped',
      http_addr: HTTP_ADDR,
      snapshot_url: `http://${HTTP_ADDR}/v1/snapshot`,
    });
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'get_buddy_status') return running;
      if (command === 'query_buddy_snapshot') throw new Error('IPC unavailable');
      return undefined;
    });

    const disconnect = useBuddyStore.getState().connectBuddy();
    await vi.advanceTimersByTimeAsync(0);
    expect(subscribeMock).toHaveBeenCalledTimes(1);

    // A transient control-probe failure emits Stopped while keeping the HTTP fallback.
    // The live stream closes, but the retained address keeps recovery polling active.
    emitStatus?.({ payload: stoppedKeepingHttp });
    await vi.advanceTimersByTimeAsync(0);
    expect(stopStreamMock).toHaveBeenCalledTimes(1);
    expect(useBuddyStore.getState().sidecar.http_addr).toBe(HTTP_ADDR);

    // Recovery polling must still run and reconnect once the daemon is Running again.
    const pollSpy = vi.spyOn(useBuddyStore.getState(), 'refreshBuddy');
    await vi.advanceTimersByTimeAsync(4000);
    expect(pollSpy).toHaveBeenCalled();
    expect(useBuddyStore.getState().sidecar.state).toBe('running');
    expect(subscribeMock).toHaveBeenCalledTimes(2);

    emitStatus?.({ payload: running });
    await vi.advanceTimersByTimeAsync(0);
    expect(useBuddyStore.getState().sidecar.state).toBe('running');
    pollSpy.mockRestore();
    disconnect();
  });

  it('never opens a stream for non-running statuses that retain http_addr', async () => {
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'get_buddy_status') return status({ state: 'stopped', mode: 'stopped' });
      return undefined;
    });

    const disconnect = useBuddyStore.getState().connectBuddy();
    await vi.advanceTimersByTimeAsync(0);
    expect(subscribeMock).not.toHaveBeenCalled();

    for (const state of ['starting', 'stopped', 'failed'] as const) {
      emitStatus?.({
        payload: status({
          state,
          http_addr: HTTP_ADDR,
          snapshot_url: `http://${HTTP_ADDR}/v1/snapshot`,
        }),
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(subscribeMock).not.toHaveBeenCalled();
    }
    disconnect();
  });

  it('disconnects the stream when Buddy is explicitly disabled', async () => {
    const disabled = status({ state: 'stopped', mode: 'disabled' });
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'get_buddy_status') return disabled;
      return undefined;
    });

    const disconnect = useBuddyStore.getState().connectBuddy();
    await vi.advanceTimersByTimeAsync(0);
    expect(subscribeMock).not.toHaveBeenCalled();
    emitStatus?.({ payload: status({ state: 'running', mode: 'bundled', http_addr: HTTP_ADDR }) });
    await vi.advanceTimersByTimeAsync(0);
    expect(subscribeMock).toHaveBeenCalledTimes(1);

    emitStatus?.({ payload: disabled });
    await vi.advanceTimersByTimeAsync(0);
    expect(stopStreamMock).toHaveBeenCalledTimes(1);
    disconnect();
  });

  it('discards an out-of-order running status query after a newer stopped event', async () => {
    const running = status({
      state: 'running',
      mode: 'bundled',
      http_addr: HTTP_ADDR,
      snapshot_url: `http://${HTTP_ADDR}/v1/snapshot`,
    });
    const stoppedKeepingHttp = status({
      state: 'stopped',
      mode: 'stopped',
      http_addr: HTTP_ADDR,
      snapshot_url: `http://${HTTP_ADDR}/v1/snapshot`,
    });
    let resolveRunningStatus: ((value: BuddySidecarStatus) => void) | null = null;
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'get_buddy_status') {
        return new Promise<BuddySidecarStatus>((resolve) => {
          resolveRunningStatus = resolve;
        });
      }
      return undefined;
    });

    const disconnect = useBuddyStore.getState().connectBuddy();
    await vi.advanceTimersByTimeAsync(0);
    expect(resolveRunningStatus).not.toBeNull();

    // A newer stopped event arrives while the initial status query is still pending.
    emitStatus?.({ payload: stoppedKeepingHttp });
    await vi.advanceTimersByTimeAsync(0);
    expect(subscribeMock).not.toHaveBeenCalled();

    // The stale running response must not revive state or open a live stream.
    resolveRunningStatus?.(running);
    await vi.advanceTimersByTimeAsync(0);
    expect(useBuddyStore.getState().sidecar.state).toBe('stopped');
    expect(subscribeMock).not.toHaveBeenCalled();

    // Recovery polling still works on the next interval based on the newer status.
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'get_buddy_status') return running;
      if (command === 'query_buddy_snapshot') return snapshot(1);
      return undefined;
    });
    await vi.advanceTimersByTimeAsync(4000);
    expect(useBuddyStore.getState().sidecar.state).toBe('running');
    expect(subscribeMock).toHaveBeenCalledTimes(1);
    disconnect();
  });
});
