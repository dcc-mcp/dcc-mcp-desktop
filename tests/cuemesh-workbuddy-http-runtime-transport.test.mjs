import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

const fixture = {
  name: 'workbuddy-http-runtime-transport-fixture',
  setup(builder) {
    builder.onResolve({ filter: /^@tauri-apps\/api\/core$/ }, () => ({
      path: '@tauri-apps/api/core',
      namespace: 'fixture',
    }));
    builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
      loader: 'js',
      contents: 'export const invoke = (...args) => globalThis.__workbuddyHttpRuntimeInvoke(...args);',
    }));
  },
};

let clientPromise;
function loadClient() {
  clientPromise ??= build({
    entryPoints: ['src/windows/main/cuemesh/client.ts'],
    bundle: true,
    platform: 'node',
    format: 'esm',
    write: false,
    plugins: [fixture],
    logLevel: 'silent',
  }).then(async ({ outputFiles }) => {
    const source = Buffer.from(outputFiles[0].text).toString('base64');
    return import(`data:text/javascript;base64,${source}`);
  });
  return clientPromise;
}

test('WorkBuddy managed runtime uses typed status, start, and stop operations', async () => {
  const calls = [];
  const previousInvoke = globalThis.__workbuddyHttpRuntimeInvoke;
  globalThis.__workbuddyHttpRuntimeInvoke = async (command, args) => {
    calls.push({ command, args });
    const data = args.request.kind === 'workbuddy_http_runtime'
      ? { stage: 'installed', supported_version: '5.12.1', login: 'unknown' }
      : args.request.kind === 'start_workbuddy_http_runtime'
        ? { stage: 'initialized', version: '5.12.1', login: 'unknown' }
        : null;
    return { data, revision: null };
  };

  try {
    const {
      isWorkbuddyHttpRuntimeInitialized,
      parseWorkbuddyHttpRuntimeFailure,
      read,
    } = await loadClient();
    const connection = { baseUrl: 'http://127.0.0.1:7474', token: 'gateway-token' };
    const agentId = 'managed-workbuddy';

    assert.deepEqual(await read(connection, {
      kind: 'workbuddy_http_runtime',
      id: agentId,
    }), { stage: 'installed', supported_version: '5.12.1', login: 'unknown' });
    assert.deepEqual(await read(connection, {
      kind: 'start_workbuddy_http_runtime',
      id: agentId,
    }), { stage: 'initialized', version: '5.12.1', login: 'unknown' });
    assert.equal(await read(connection, {
      kind: 'stop_workbuddy_http_runtime',
      id: agentId,
    }), null);

    assert.equal(isWorkbuddyHttpRuntimeInitialized({
      stage: 'starting',
      login: 'unknown',
    }), false);
    assert.equal(isWorkbuddyHttpRuntimeInitialized({
      stage: 'initialized',
      version: '5.12.1',
      login: 'unknown',
    }), true);
    assert.equal(
      parseWorkbuddyHttpRuntimeFailure(new Error('workbuddy_runtime:listener_timeout')),
      'listener_timeout',
    );
    assert.equal(
      parseWorkbuddyHttpRuntimeFailure(new Error('CueMesh WorkBuddy runtime returned HTTP 502 Bad Gateway')),
      null,
    );
    assert.equal(
      parseWorkbuddyHttpRuntimeFailure(new Error('workbuddy_runtime:C:/Users/private/token')),
      null,
    );
    assert.deepEqual(calls, [
      {
        command: 'cuemesh_request',
        args: { ...connection, request: { kind: 'workbuddy_http_runtime', id: agentId } },
      },
      {
        command: 'cuemesh_request',
        args: { ...connection, request: { kind: 'start_workbuddy_http_runtime', id: agentId } },
      },
      {
        command: 'cuemesh_request',
        args: { ...connection, request: { kind: 'stop_workbuddy_http_runtime', id: agentId } },
      },
    ]);
  } finally {
    globalThis.__workbuddyHttpRuntimeInvoke = previousInvoke;
  }
});
