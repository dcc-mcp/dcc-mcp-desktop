import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

const fixture = {
  name: 'workbuddy-http-auth-transport-fixture',
  setup(builder) {
    builder.onResolve({ filter: /^@tauri-apps\/api\/core$/ }, () => ({
      path: '@tauri-apps/api/core',
      namespace: 'fixture',
    }));
    builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
      loader: 'js',
      contents: 'export const invoke = (...args) => globalThis.__workbuddyHttpAuthInvoke(...args);',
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

test('WorkBuddy HTTP ACP auth uses only typed Desktop operations', async () => {
  const calls = [];
  const previousInvoke = globalThis.__workbuddyHttpAuthInvoke;
  globalThis.__workbuddyHttpAuthInvoke = async (command, args) => {
    calls.push({ command, args });
    const data = args.request.kind === 'workbuddy_http_auth'
      ? { status: 'unknown', methods: ['external', 'internal'] }
      : args.request.kind === 'start_workbuddy_http_auth'
        ? { status: 'cancelled', methods: [] }
        : { status: 'cancellation_requested', methods: [] };
    return { data, revision: null };
  };

  try {
    const { read, WORKBUDDY_HTTP_AUTH_METHODS } = await loadClient();
    assert.deepEqual(WORKBUDDY_HTTP_AUTH_METHODS, ['external', 'internal', 'ioa']);
    const connection = { baseUrl: 'http://127.0.0.1:7474', token: 'gateway-token' };
    const attemptId = '550e8400-e29b-41d4-a716-446655440000';

    assert.deepEqual(await read(connection, {
      kind: 'workbuddy_http_auth',
      id: 'agent-1',
    }), { status: 'unknown', methods: ['external', 'internal'] });
    assert.deepEqual(await read(connection, {
      kind: 'start_workbuddy_http_auth',
      id: 'agent-1',
      method_id: 'internal',
      attempt_id: attemptId,
    }), { status: 'cancelled', methods: [] });
    assert.deepEqual(await read(connection, {
      kind: 'cancel_workbuddy_http_auth',
      id: 'agent-1',
      attempt_id: attemptId,
    }), { status: 'cancellation_requested', methods: [] });

    assert.deepEqual(calls, [
      {
        command: 'cuemesh_request',
        args: {
          ...connection,
          request: { kind: 'workbuddy_http_auth', id: 'agent-1' },
        },
      },
      {
        command: 'cuemesh_request',
        args: {
          ...connection,
          request: {
            kind: 'start_workbuddy_http_auth',
            id: 'agent-1',
            method_id: 'internal',
            attempt_id: attemptId,
          },
        },
      },
      {
        command: 'cuemesh_request',
        args: {
          ...connection,
          request: {
            kind: 'cancel_workbuddy_http_auth',
            id: 'agent-1',
            attempt_id: attemptId,
          },
        },
      },
    ]);
  } finally {
    globalThis.__workbuddyHttpAuthInvoke = previousInvoke;
  }
});
