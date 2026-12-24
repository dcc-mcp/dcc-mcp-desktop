import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

test('uncertain fork retries reuse the same key only within their own scope', async () => {
  const output = await build({ entryPoints: ['src/windows/main/cuemesh/forkRetries.ts'], bundle: true,
    platform: 'node', format: 'esm', write: false, logLevel: 'silent' });
  const { ForkRetries } = await import(`data:text/javascript;base64,${Buffer.from(output.outputFiles[0].text).toString('base64')}`);
  const retries = new ForkRetries();
  const original = retries.key('gateway-a', 'source', 'target');
  assert.equal(retries.key('gateway-a', 'source', 'target'), original);
  assert.notEqual(retries.key('gateway-b', 'source', 'target'), original);
  assert.notEqual(retries.key('gateway-a', 'source', 'other'), original);
  retries.complete('gateway-a', 'source', 'target');
  assert.notEqual(retries.key('gateway-a', 'source', 'target'), original);
});
