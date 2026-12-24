import assert from 'node:assert/strict';
import test from 'node:test';
import { watchRun } from '../src/windows/main/cuemesh/watchRun.ts';

test('recovers after repeated disconnects without losing or duplicating streamed events', async () => {
  const controller = new AbortController();
  const cursors = [];
  const chunks = [];
  const delays = [];
  let calls = 0;
  let disconnected = 0;
  let reconnected = 0;
  const result = await watchRun({
    runId: 'run', cursor: 4, signal: controller.signal,
    load: async (cursor) => {
      cursors.push(cursor);
      calls += 1;
      if (calls === 1) return [{ status: 'running' }, { next_after: 5, events: [{ seq: 5, event_type: 'prompt.delta', data: { run_id: 'run', delta: 'A' } }] }];
      if (calls <= 8) throw 'Unable to reach the CueMesh service';
      if (calls === 9) return [{ status: 'completed' }, { next_after: 7, events: [
          { seq: 6, event_type: 'prompt.delta', data: { run_id: 'other', delta: 'ignored' } },
          { seq: 7, event_type: 'prompt.delta', data: { run_id: 'run', delta: 'B' } },
        ] }];
      return [{ status: 'completed' }, { next_after: cursor, events: [] }];
    },
    onEvents: (events) => chunks.push(...events.map((event) => event.data.delta)),
    onDisconnect: () => { disconnected += 1; },
    onReconnect: () => { reconnected += 1; },
    wait: async (delay) => { delays.push(delay); },
  });
  assert.equal(result.status, 'completed');
  assert.deepEqual(chunks, ['A', 'B']);
  assert.deepEqual(cursors, [4, 5, 5, 5, 5, 5, 5, 5, 5, 7]);
  assert.deepEqual(delays, [250, 1000, 2000, 4000, 8000, 10000, 10000, 10000]);
  assert.equal(disconnected, 1);
  assert.equal(reconnected, 1);
});

test('continues observing long runs and stops on explicit abort', async () => {
  const controller = new AbortController();
  let polls = 0;
  const result = await watchRun({
    runId: 'run', cursor: -1, signal: controller.signal,
    load: async (cursor) => { polls += 1; return [{ status: 'running' }, { next_after: cursor, events: [] }]; },
    onEvents: () => {}, onDisconnect: () => {}, onReconnect: () => {},
    wait: async () => { if (polls === 1000) controller.abort(); },
  });
  assert.equal(polls, 1000);
  assert.equal(result, undefined);
});

test('reports authentication errors rather than retrying them indefinitely', async () => {
  const controller = new AbortController();
  let attempts = 0;
  await assert.rejects(watchRun({
    runId: 'run', cursor: -1, signal: controller.signal,
    load: async () => { attempts += 1; throw new Error('CueMesh returned HTTP 401 Unauthorized'); },
    onEvents: () => {}, onDisconnect: () => {}, onReconnect: () => {}, wait: async () => {},
  }), /401/);
  assert.equal(attempts, 1);
});

test('ignores an in-flight response after monitoring is stopped', async () => {
  const controller = new AbortController();
  let finish;
  let delivered = false;
  const pending = watchRun({
    runId: 'run', cursor: -1, signal: controller.signal,
    load: () => new Promise((resolve) => { finish = resolve; }),
    onEvents: () => { delivered = true; }, onDisconnect: () => {}, onReconnect: () => {},
  });
  controller.abort();
  finish([{ status: 'completed' }, { next_after: 1, events: [{ event_type: 'prompt.delta', data: { run_id: 'run', delta: 'late' } }] }]);
  assert.equal(await pending, undefined);
  assert.equal(delivered, false);
});

test('drains buffered event pages before returning a terminal run', async () => {
  const controller = new AbortController();
  const chunks = [];
  const cursors = [];
  const firstPage = Array.from({ length: 128 }, (_, index) => ({
    seq: index,
    event_type: 'prompt.delta',
    data: { run_id: 'run', delta: `${index},` },
  }));
  const result = await watchRun({
    runId: 'run', cursor: -1, signal: controller.signal,
    load: async (cursor) => {
      cursors.push(cursor);
      if (cursor === -1) return [{ status: 'completed' }, { next_after: 127, events: firstPage }];
      if (cursor === 127) return [{ status: 'completed' }, { next_after: 128, events: [{
        seq: 128, event_type: 'prompt.delta', data: { run_id: 'run', delta: 'tail' },
      }] }];
      throw new Error(`Unexpected cursor: ${cursor}`);
    },
    onEvents: (events) => chunks.push(...events.map(({ data }) => data.delta)),
    onDisconnect: () => {}, onReconnect: () => {},
  });

  assert.equal(result.status, 'completed');
  assert.deepEqual(cursors, [-1, 127]);
  assert.equal(chunks.at(-1), 'tail');
  assert.equal(chunks.length, 129);
});

test('reads events again when completion races ahead of the event request', async () => {
  const controller = new AbortController();
  const chunks = [];
  const cursors = [];
  let calls = 0;
  let finalDeltaCommitted = false;
  const result = await watchRun({
    runId: 'run', cursor: 9, signal: controller.signal,
    load: async (cursor) => {
      calls += 1;
      cursors.push(cursor);
      if (calls === 1) {
        const concurrentEventPage = { next_after: 10, events: [{
          seq: 10, event_type: 'prompt.delta', data: { run_id: 'run', delta: 'before' },
        }] };
        await new Promise((resolve) => setImmediate(resolve));
        finalDeltaCommitted = true;
        return [{ status: 'completed' }, concurrentEventPage];
      }
      assert.equal(cursor, 10);
      assert.equal(finalDeltaCommitted, true);
      return [{ status: 'completed' }, { next_after: 11, events: [{
        seq: 11, event_type: 'prompt.delta', data: { run_id: 'run', delta: 'tail' },
      }] }];
    },
    onEvents: (events) => chunks.push(...events.map(({ data }) => data.delta)),
    onDisconnect: () => {}, onReconnect: () => {},
  });

  assert.equal(result.status, 'completed');
  assert.deepEqual(cursors, [9, 10]);
  assert.deepEqual(chunks, ['before', 'tail']);
});

test('rejects a full event page that does not advance the cursor', async () => {
  const controller = new AbortController();
  let calls = 0;
  const fullPage = Array.from({ length: 128 }, (_, index) => ({
    seq: index,
    event_type: 'prompt.delta',
    data: { run_id: 'run', delta: String(index) },
  }));

  await assert.rejects(watchRun({
    runId: 'run', cursor: 4, signal: controller.signal,
    load: async () => {
      calls += 1;
      if (calls > 2) throw new Error('monitor kept polling without progress');
      return [{ status: 'running' }, { next_after: 4, events: fullPage }];
    },
    onEvents: () => {}, onDisconnect: () => {}, onReconnect: () => {},
  }), /cursor did not advance/);
  assert.equal(calls, 1);
});

test('rejects a short non-advancing page before emitting duplicate stream text', async () => {
  let delivered = 0;
  await assert.rejects(watchRun({
    runId: 'run', cursor: 4, signal: new AbortController().signal,
    load: async () => [{ status: 'running' }, { next_after: 4, events: [{
      event_type: 'prompt.delta', data: { run_id: 'run', delta: 'replayed text' },
    }] }],
    onEvents: () => { delivered += 1; }, onDisconnect: () => {}, onReconnect: () => {},
    wait: async () => { if (delivered > 1) throw new Error('duplicate text was emitted'); },
  }), /cursor did not advance/);
  assert.equal(delivered, 0, 'invalid events must not reach the transcript');
});

test('rejects a regressing or malformed cursor even on an empty page', async () => {
  for (const next of [3, NaN, null]) {
    await assert.rejects(watchRun({
      runId: 'run', cursor: 4, signal: new AbortController().signal,
      load: async () => [{ status: 'running' }, { next_after: next, events: [] }],
      onEvents: () => {}, onDisconnect: () => {}, onReconnect: () => {},
      wait: async () => { throw new Error('invalid cursor was accepted'); },
    }), /invalid event cursor/);
  }
});

test('rejects repeated, unordered or mismatched events before delivering a page', async () => {
  for (const page of [
    { next_after: 6, events: [{ seq: 4 }, { seq: 6 }] },
    { next_after: 6, events: [{ seq: 6 }, { seq: 5 }] },
    { next_after: 7, events: [{ seq: 5 }, { seq: 6 }] },
    { next_after: 5, events: [{ seq: 5 }, { seq: 5 }] },
    { next_after: 5, events: [{ seq: null }] },
  ]) {
    let delivered = 0;
    await assert.rejects(watchRun({
      runId: 'run', cursor: 4, signal: new AbortController().signal,
      load: async () => [{ status: 'running' }, page],
      onEvents: () => { delivered += 1; }, onDisconnect: () => {}, onReconnect: () => {},
    }), /invalid event cursor/);
    assert.equal(delivered, 0);
  }
});
