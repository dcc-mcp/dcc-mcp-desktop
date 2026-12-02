import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

const fixture = {
  name: 'gateway-route-race-fixtures',
  setup(builder) {
    builder.onResolve({ filter: /^\.\.\/api\/gatewayClient$/ }, () => ({ path: 'gateway-client', namespace: 'fixture' }));
    builder.onResolve({ filter: /^\.\.\/api\/gatewayRoute$/ }, () => ({ path: 'gateway-route', namespace: 'fixture' }));
    builder.onResolve({ filter: /^\.\.\/api\/tauriCommands$/ }, () => ({ path: 'tauri-commands', namespace: 'fixture' }));
    builder.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => ({ loader: 'js', contents: {
      'gateway-client': `
        export class GatewayClient {
          constructor({ baseUrl }) { this.baseUrl = baseUrl; }
          getHealth() { return globalThis.__gatewayHarness.health(this.baseUrl); }
          getInstances() { return globalThis.__gatewayHarness.instances(this.baseUrl); }
          getCalls() { return globalThis.__gatewayHarness.calls(this.baseUrl); }
          subscribe(listener) { return globalThis.__gatewayHarness.subscribe(this.baseUrl, listener); }
        }
        export function normalizeGatewayCall(event) { return event; }
      `,
      'gateway-route': `
        export const DEFAULT_GATEWAY_URL = 'http://127.0.0.1:9765';
        export const getConfiguredGatewayUrl = () => globalThis.__gatewayHarness.initialUrl;
        export const hasExplicitGatewayUrl = () => globalThis.__gatewayHarness.explicitUrl;
        export const getGatewayConfigurationError = () => globalThis.__gatewayHarness.configurationError ?? null;
        export const saveGatewayUrl = (value) => {
          globalThis.__gatewayHarness.savedUrl = value;
          return value.replace(/\\/$/, '');
        };
        export const resetGatewayUrl = () => {
          globalThis.__gatewayHarness.savedUrl = DEFAULT_GATEWAY_URL;
          return DEFAULT_GATEWAY_URL;
        };
        export const gatewayUrlMatchesLocalSidecar = (url, sidecar) =>
          url === 'http://' + sidecar.host + ':' + sidecar.port;
      `,
      'tauri-commands': `
        const call = (name) => (...args) => globalThis.__gatewayHarness[name](...args);
        export const getGatewayLogs = call('getGatewayLogs');
        export const getGatewayStatus = call('getGatewayStatus');
        export const restartGateway = call('restartGateway');
        export const scanLocalAgents = call('scanLocalAgents');
        export const startGateway = call('startGateway');
        export const stopGateway = call('stopGateway');
      `,
    }[path] }));
  },
};

const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((next, fail) => { resolve = next; reject = fail; });
  return { promise, resolve, reject };
};

const nativeStatus = () => ({
  sidecar: {
    state: 'stopped', mode: 'stopped', pid: null, started_at: null, last_error: null,
    binary: 'dcc-mcp-server', host: '127.0.0.1', port: 9765,
    registry: {
      state: 'not_applicable', configured_dir: null, reported_pid: null, reported_instance_id: null,
      registered_pid: null, registered_instance_id: null, registered_sentinel_path: null,
      message: 'unverified',
    },
  },
  health: { reachable: false, verified: false, status: 'offline', version: null, pid: null, instance_id: null },
});

const instance = (url) => ({
  instance_id: url, dcc_app: 'blender', version: '5', pid: 10, protocol: 'gateway_http',
  scene_path: null, scene_basename: null, is_dirty: false, status: 'connected', loaded_skills: [],
});

const call = (url, id) => ({
  trace_id: id, timestamp: '2026-12-01T00:00:00Z', event_type: 'call_started', ingress: 'http',
  agent: { id: 'agent', display_name: 'Agent' },
  target: { instance_id: url, dcc_app: 'blender', protocol: 'gateway_http' },
  skill_action: id, status: 'running',
});

async function loadStore(initialUrl, overrides = {}) {
  const harness = {
    initialUrl,
    explicitUrl: true,
    savedUrl: initialUrl,
    getGatewayStatus: async () => nativeStatus(),
    getGatewayLogs: async () => [],
    health: async () => ({ status: 'ok', version: '0.22.1' }),
    instances: async (url) => [instance(url)],
    calls: async () => [],
    subscribe: () => () => {},
    startGateway: async () => nativeStatus().sidecar,
    stopGateway: async () => nativeStatus().sidecar,
    restartGateway: async () => nativeStatus().sidecar,
    scanLocalAgents: async () => [],
    ...overrides,
  };
  globalThis.__gatewayHarness = harness;
  const result = await build({
    entryPoints: ['src/stores/useGatewayStore.ts'],
    bundle: true,
    platform: 'node',
    format: 'esm',
    write: false,
    plugins: [fixture],
    logLevel: 'silent',
  });
  const module = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}#${initialUrl}-${Math.random()}`);
  return { store: module.useGatewayStore, harness };
}

test('an implicit route follows the configured local sidecar without persisting it', async () => {
  const native = nativeStatus();
  native.sidecar.port = 19765;
  const { store, harness } = await loadStore('http://127.0.0.1:9765', {
    explicitUrl: false,
    getGatewayStatus: async () => native,
  });
  await store.getState().refreshGateway();
  assert.equal(store.getState().gatewayUrl, 'http://127.0.0.1:19765');
  assert.equal(store.getState().instances[0]?.gateway_url, 'http://127.0.0.1:19765');
  assert.equal(harness.savedUrl, 'http://127.0.0.1:9765');
});

test('an explicit route and a later user selection are never replaced by a delayed sidecar status', async () => {
  const status = deferred();
  const native = nativeStatus();
  native.sidecar.port = 19765;
  const { store, harness } = await loadStore('http://127.0.0.1:9765', {
    explicitUrl: false,
    getGatewayStatus: () => status.promise,
  });
  const oldRefresh = store.getState().refreshGateway();
  harness.explicitUrl = true;
  const switchRoute = store.getState().setGatewayUrl('https://remote.example.test');
  status.resolve(native);
  await Promise.all([oldRefresh, switchRoute]);
  assert.equal(store.getState().gatewayUrl, 'https://remote.example.test');
  assert.equal(store.getState().instances[0]?.gateway_url, 'https://remote.example.test');
});

test('an invalid saved route reports an error without contacting the default gateway', async () => {
  const native = nativeStatus();
  native.sidecar.port = 19765;
  let requests = 0;
  const { store } = await loadStore('http://127.0.0.1:9765', {
    explicitUrl: true,
    configurationError: '已配置的网关地址无效，请重新输入地址或恢复本地。',
    getGatewayStatus: async () => native,
    health: async () => { requests++; },
    instances: async () => { requests++; return []; },
    calls: async () => { requests++; return []; },
  });
  await store.getState().refreshGateway();
  assert.equal(requests, 0);
  assert.match(store.getState().connectionError, /网关地址无效/);
  assert.equal(store.getState().runtime.health.verified, false);
});

test('route generation prevents stale refresh, polling, and SSE writes', async () => {
  const first = 'https://one.example.test';
  const second = 'https://two.example.test';
  const third = 'https://three.example.test';
  const firstInstances = deferred();
  const firstCalls = deferred();
  const secondInstances = deferred();
  const secondCalls = deferred();
  const subscriptions = [];

  const { store, harness } = await loadStore(first, {
    instances: (url) => url === first ? firstInstances.promise
      : url === second ? secondInstances.promise
      : Promise.resolve([instance(url)]),
    calls: (url) => url === first ? firstCalls.promise
      : url === second ? secondCalls.promise
      : Promise.resolve([]),
    subscribe: (url, listener) => {
      subscriptions.push({ url, listener });
      return () => {};
    },
  });
  const stopFirstEvents = store.getState().connectGateway();
  const firstListener = subscriptions.find(({ url }) => url === first)?.listener;

  const staleRefresh = store.getState().refreshGateway();
  const switchToSecond = store.getState().setGatewayUrl(second);
  assert.equal(store.getState().gatewayUrl, second, 'the new route commits before old requests settle');
  secondInstances.resolve([instance(second)]);
  secondCalls.resolve([call(second, 'second')]);
  await switchToSecond;

  firstInstances.resolve([instance(first)]);
  firstCalls.resolve([call(first, 'first')]);
  await staleRefresh;
  assert.equal(store.getState().instances[0]?.gateway_url, second);
  assert.equal(store.getState().events[0]?.trace_id, 'second');

  const switchToThird = store.getState().setGatewayUrl(third);
  assert.equal(store.getState().gatewayUrl, third);
  const stopThirdEvents = store.getState().connectGateway();
  const thirdListener = subscriptions.find(({ url }) => url === third)?.listener;
  await switchToThird;

  firstListener(call(first, 'late-sse'));
  thirdListener(call(third, 'current-sse'));
  assert.deepEqual(store.getState().events.map(({ trace_id }) => trace_id), ['current-sse']);

  const slowPoll = deferred();
  const slowPollError = deferred();
  let pollMode = 'success';
  harness.calls = (url) => {
    if (url === third) return pollMode === 'success' ? slowPoll.promise : Promise.resolve([]);
    if (url === second && pollMode === 'error') return slowPollError.promise;
    return Promise.resolve([]);
  };
  const stalePoll = store.getState().refreshCalls();
  const switchToSecondAgain = store.getState().setGatewayUrl(second);
  await switchToSecondAgain;
  slowPoll.resolve([call(third, 'late-poll')]);
  await stalePoll;
  assert.doesNotMatch(JSON.stringify(store.getState().events), /late-poll/);

  pollMode = 'error';
  const staleError = store.getState().refreshCalls();
  const switchToThirdAgain = store.getState().setGatewayUrl(third);
  await switchToThirdAgain;
  slowPollError.reject(new Error('stale old route failure'));
  await staleError;
  assert.doesNotMatch(store.getState().connectionError ?? '', /stale old route failure/);

  const switchB = store.getState().setGatewayUrl(second);
  const switchC = store.getState().setGatewayUrl(third);
  assert.equal(store.getState().gatewayUrl, third, 'the last synchronous switch wins');
  assert.equal(harness.savedUrl, third);
  await Promise.all([switchB, switchC]);
  assert.equal(store.getState().gatewayUrl, third);
  stopFirstEvents();
  stopThirdEvents();
});
