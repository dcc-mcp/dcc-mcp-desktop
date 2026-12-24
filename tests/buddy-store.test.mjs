import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

async function importBundle(entryPoint) {
  const result = await build({
    entryPoints: [entryPoint],
    bundle: true,
    platform: 'node',
    format: 'esm',
    write: false,
    logLevel: 'silent',
  });
  return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);
}

function makeSnapshot(seq, status = 'busy') {
  return {
    protocol_version: 2,
    seq,
    timestamp_ms: 1733320000000 + seq,
    yielded: false,
    active_focus: { app: 'maya', hwnd: 0x1234, label: 'persp' },
    sessions: [
      {
        session: 'lead-1',
        role: 'lead',
        label: 'Voxy Lead',
        dcc_type: 'maya',
        status,
        detail: 'Running tool',
        progress: 0.4,
        orav_phase: 'act',
        spawned_at_ms: 1733320000000,
        updated_at_ms: 1733320000000 + seq,
      },
    ],
    recent_events: [
      {
        seq,
        timestamp_ms: 1733320000000 + seq,
        event: {
          type: 'status',
          session: 'lead-1',
          status,
          detail: 'Running tool',
        },
      },
    ],
  };
}

test('BuddyClient subscribes via WebSocket and falls back to SSE when WebSocket fails', async () => {
  const { BuddyClient, parseDaemonSnapshot } = await importBundle('src/api/buddyClient.ts');

  const parsed = parseDaemonSnapshot(makeSnapshot(3, 'capture'));
  assert.equal(parsed.protocol_version, 2);
  assert.equal(parsed.sessions[0].status, 'capture');

  const prevWebSocket = globalThis.WebSocket;
  const prevEventSource = globalThis.EventSource;

  const transports = [];
  const snapshots = [];
  const events = [];

  class FailingWebSocket {
    constructor(url) {
      this.url = url;
      queueMicrotask(() => {
        this.onerror?.(new Event('error'));
      });
    }
    close() {}
  }

  class MockEventSource {
    constructor(url) {
      this.url = url;
      this.listeners = new Map();
      queueMicrotask(() => {
        this.onopen?.();
        this.dispatch('snapshot', JSON.stringify(makeSnapshot(10, 'search')));
        this.dispatch(
          'buddy_event',
          JSON.stringify({
            seq: 11,
            timestamp_ms: 1733320000011,
            event: {
              type: 'status',
              session: 'lead-1',
              status: 'done',
              detail: 'Verified',
            },
            snapshot: makeSnapshot(11, 'done'),
          }),
        );
      });
    }
    addEventListener(name, fn) {
      this.listeners.set(name, fn);
    }
    dispatch(name, data) {
      this.listeners.get(name)?.({ data });
    }
    close() {}
  }

  globalThis.WebSocket = FailingWebSocket;
  globalThis.EventSource = MockEventSource;

  try {
    const client = new BuddyClient('127.0.0.1:9770');
    assert.equal(client.wsUrl, 'ws://127.0.0.1:9770/v1/ws');
    assert.equal(client.sseUrl, 'http://127.0.0.1:9770/v1/events');

    const stop = client.subscribe({
      onTransport: (kind) => transports.push(kind),
      onSnapshot: (snap) => snapshots.push(snap),
      onEvent: (ev, snap) => events.push({ ev, snap }),
    });

    await new Promise((resolve) => setTimeout(resolve, 20));
    stop();

    assert.ok(transports.includes('sse'), `expected sse fallback, got ${transports.join(',')}`);
    assert.equal(snapshots[0].seq, 10);
    assert.equal(snapshots[0].sessions[0].status, 'search');
    assert.equal(events[0].ev.seq, 11);
    assert.equal(events[0].snap.sessions[0].status, 'done');
  } finally {
    globalThis.WebSocket = prevWebSocket;
    globalThis.EventSource = prevEventSource;
  }
});

test('useBuddyStore ignores stale snapshots and applies live WS updates', async () => {
  const { useBuddyStore } = await importBundle('src/stores/useBuddyStore.ts');

  useBuddyStore.getState().applySnapshot(makeSnapshot(5, 'busy'));
  assert.equal(useBuddyStore.getState().sessions[0].status, 'busy');
  assert.equal(useBuddyStore.getState().recentEvents[0].seq, 5);

  // Stale lower-seq snapshot must be ignored.
  useBuddyStore.getState().applySnapshot(makeSnapshot(4, 'idle'));
  assert.equal(useBuddyStore.getState().snapshot.seq, 5);
  assert.equal(useBuddyStore.getState().sessions[0].status, 'busy');

  // Stream event with newer snapshot updates sessions & timeline.
  const nextSnap = makeSnapshot(6, 'done');
  useBuddyStore.getState().applyStreamEvent(nextSnap.recent_events[0], nextSnap);
  assert.equal(useBuddyStore.getState().snapshot.seq, 6);
  assert.equal(useBuddyStore.getState().sessions[0].status, 'done');
});
