import assert from 'node:assert/strict';
import test from 'node:test';

import {
  isFaultEligiblePreviewRequest,
  waitForJson,
  withLaunchRetry,
} from '../scripts/lib/cdp-preview-harness.mjs';

const noSleep = () => Promise.resolve();

test('fault injection targets real API routes but keeps boot, health, and streams reliable', () => {
  assert.equal(isFaultEligiblePreviewRequest('GET', '/api/v1/sessions'), true);
  assert.equal(isFaultEligiblePreviewRequest('POST', '/api/v1/sessions'), true);
  assert.equal(isFaultEligiblePreviewRequest('POST', '/api/v1/runs/run_1/cancel'), true);
  assert.equal(isFaultEligiblePreviewRequest('GET', '/api/v1/personal/voxy-lead/timeline'), true);
  assert.equal(isFaultEligiblePreviewRequest('GET', '/api/v1/runtime'), false);
  assert.equal(isFaultEligiblePreviewRequest('GET', '/api/health'), false);
  assert.equal(isFaultEligiblePreviewRequest('GET', '/api/v1/sessions/s1/events'), false);
  assert.equal(isFaultEligiblePreviewRequest('GET', '/api/v1/artifacts/events'), false);
  assert.equal(isFaultEligiblePreviewRequest('GET', '/assets/main.js'), false);
  assert.equal(isFaultEligiblePreviewRequest('OPTIONS', '/api/v1/sessions'), false);
});

test('waitForJson returns parsed JSON once the endpoint responds', async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    if (calls < 3) throw new Error('not ready');
    return { ok: true, json: async () => ({ ready: true }) };
  };
  const result = await waitForJson('http://127.0.0.1/json/list', 1000, {
    fetchImpl,
    sleep: noSleep,
  });
  assert.deepEqual(result, { ready: true });
  assert.equal(calls, 3);
});

test('waitForJson aborts early when the process has exited', async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    throw new Error('connection refused');
  };
  await assert.rejects(
    waitForJson('http://127.0.0.1/json/list', 5000, {
      fetchImpl,
      sleep: noSleep,
      shouldAbort: () => true,
    }),
    /browser process exited before CDP endpoint became ready/,
  );
  assert.equal(calls, 0, 'should abort before polling when the process already exited');
});

test('waitForJson aborts when the process exits during polling', async () => {
  let poll = 0;
  const fetchImpl = async () => {
    poll += 1;
    throw new Error('connection refused');
  };
  await assert.rejects(
    waitForJson('http://127.0.0.1/json/list', 5000, {
      fetchImpl,
      sleep: noSleep,
      shouldAbort: () => poll >= 2,
    }),
    /browser process exited before CDP endpoint became ready/,
  );
  assert.equal(poll, 2);
});

test('waitForJson times out with a descriptive message', async () => {
  const fetchImpl = async () => {
    throw new Error('connection refused');
  };
  await assert.rejects(
    waitForJson('http://127.0.0.1/json/list', 10, {
      fetchImpl,
      sleep: noSleep,
    }),
    /Timed out waiting for http:\/\/127\.0\.0\.1\/json\/list after 10ms/,
  );
});

test('withLaunchRetry returns the first successful attempt', async () => {
  let attempts = 0;
  const result = await withLaunchRetry({
    attempts: 3,
    launchOnce: async () => {
      attempts += 1;
      if (attempts < 2) throw new Error('transient');
      return 'ok';
    },
  });
  assert.equal(result, 'ok');
  assert.equal(attempts, 2);
});

test('withLaunchRetry rethrows the last error after all attempts fail', async () => {
  const failures = [];
  let attempts = 0;
  await assert.rejects(
    withLaunchRetry({
      attempts: 3,
      launchOnce: async () => {
        attempts += 1;
        throw new Error(`failure ${attempts}`);
      },
      onAttemptFailure: (index) => failures.push(index),
    }),
    /failure 3/,
  );
  assert.equal(attempts, 3);
  assert.deepEqual(failures, [0, 1, 2]);
});

test('withLaunchRetry honours attempts=1', async () => {
  let attempts = 0;
  await assert.rejects(
    withLaunchRetry({
      attempts: 1,
      launchOnce: async () => {
        attempts += 1;
        throw new Error('only once');
      },
    }),
    /only once/,
  );
  assert.equal(attempts, 1);
});
