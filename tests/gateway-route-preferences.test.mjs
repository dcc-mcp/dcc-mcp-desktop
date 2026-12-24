import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

test('manual route selection and restore-local survive query and environment defaults', async () => {
  const previous = globalThis.window;
  const entries = new Map();
  let current = new URL('https://app.example.test/?gateway=https%3A%2F%2Fquery.example.test&view=chat');
  const windowFixture = {
    get location() { return current; },
    localStorage: { getItem: (key) => entries.get(key) ?? null, setItem: (key, value) => entries.set(key, value),
      removeItem: (key) => entries.delete(key) },
    history: { state: null, replaceState(_state, _title, url) { current = new URL(url); } },
  };
  globalThis.window = windowFixture;
  try {
    const bundle = await build({ entryPoints: ['src/api/gatewayRoute.ts'], bundle: true, platform: 'node', format: 'esm',
      define: { 'import.meta.env.VITE_DCC_MCP_GATEWAY_URL': '"https://env.example.test"' }, write: false, logLevel: 'silent' });
    const route = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
    assert.equal(route.getConfiguredGatewayUrl(), 'https://query.example.test');
    route.saveGatewayUrl('https://chosen.example.test');
    assert.equal(current.searchParams.get('gateway'), null);
    assert.equal(current.searchParams.get('view'), 'chat');
    assert.equal(route.getConfiguredGatewayUrl(), 'https://chosen.example.test');
    route.resetGatewayUrl();
    assert.equal(route.getConfiguredGatewayUrl(), route.DEFAULT_GATEWAY_URL);
    assert.equal(route.hasExplicitGatewayUrl(), false);
    assert.equal(route.getGatewayConfigurationError(), null);
    entries.set(route.GATEWAY_URL_STORAGE_KEY, 'http://remote.example.test');
    assert.equal(route.hasExplicitGatewayUrl(), true);
    assert.match(route.getGatewayConfigurationError(), /网关地址无效/);
  } finally {
    globalThis.window = previous;
  }
});
