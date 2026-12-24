import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { stripTypeScriptTypes } from 'node:module';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === './client' && context.parentURL?.includes('permissionModeSync')) {
      return nextResolve('./client.ts', context);
    }
    if (specifier === './permissionModes' && context.parentURL?.includes('permissionModeSync')) {
      return nextResolve('./permissionModes.ts', context);
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.endsWith('permissionModeSync.ts') || url.endsWith('permissionModes.ts')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: stripTypeScriptTypes(readFileSync(fileURLToPath(url), 'utf8'), { mode: 'strip' }),
      };
    }
    return nextLoad(url, context);
  },
});

const { permissionModeIsEffective, syncPermissionMode } = await import(
  '../src/windows/main/cuemesh/permissionModeSync.ts'
);

const connection = { instanceId: 'test', baseUrl: 'http://127.0.0.1:7474' };
const modeOption = (currentValue, ...values) => ({
  id: 'mode', name: 'Permission Mode', category: 'mode', type: 'select',
  currentValue,
  options: values.map((value) => ({ value, name: value })),
});

function fakeTransport(handler) {
  const originalWindow = globalThis.window;
  globalThis.window = {
    __TAURI_INTERNALS__: {
      invoke: async (_command, args) => handler(args),
    },
  };
  return () => {
    if (originalWindow === undefined) delete globalThis.window;
    else globalThis.window = originalWindow;
  };
}

test('negotiates Auto before dispatch and verifies the confirmed native mode', async () => {
  const calls = [];
  const restore = fakeTransport((args) => {
    calls.push(args.request);
    if (args.request.kind === 'session_acp_options') {
      return { data: { configOptions: [modeOption('default', 'default', 'auto')] } };
    }
    assert.equal(args.request.kind, 'set_session_acp_option');
    return { data: { configOptions: [modeOption('auto', 'default', 'auto')] } };
  });
  try {
    const result = await syncPermissionMode({ connection, sessionId: 's1', desired: 'auto' });
    assert.deepEqual(calls.map((item) => item.kind), ['session_acp_options', 'set_session_acp_option']);
    assert.equal(calls[1].config_id, 'mode');
    assert.equal(calls[1].value, 'auto');
    assert.equal(result.changed, true);
    assert.equal(result.negotiation.effectiveMode, 'auto');
    assert.equal(result.negotiation.fallback, false);
    assert.equal(result.negotiation.notice, null);
    assert.equal(permissionModeIsEffective(result.negotiation, 'auto'), true);
  } finally {
    restore();
  }
});

test('skips the write when the effective mode already matches and explains fallback', async () => {
  const calls = [];
  const restore = fakeTransport((args) => {
    calls.push(args.request);
    return { data: { configOptions: [modeOption('bypassPermissions', 'default', 'bypassPermissions')] } };
  });
  try {
    const result = await syncPermissionMode({
      connection, sessionId: 's2', desired: 'auto',
      options: [modeOption('bypassPermissions', 'default', 'bypassPermissions')],
    });
    assert.deepEqual(calls, []);
    assert.equal(result.changed, false);
    assert.equal(result.negotiation.effectiveMode, 'bypassPermissions');
    assert.equal(result.negotiation.fallback, false);
  } finally {
    restore();
  }

  const fallbackRestore = fakeTransport((args) => {
    assert.equal(args.request.kind, 'set_session_acp_option');
    return { data: { configOptions: [modeOption('default', 'default', 'acceptEdits')] } };
  });
  try {
    const fallback = await syncPermissionMode({
      connection, sessionId: 's3', desired: 'auto',
      options: [modeOption('default', 'default', 'acceptEdits')],
    });
    assert.equal(fallback.changed, true);
    assert.equal(fallback.negotiation.targetMode, 'acceptEdits');
    assert.equal(fallback.negotiation.effectiveMode, 'default');
    assert.equal(fallback.negotiation.fallback, true);
    assert.match(fallback.negotiation.notice, /Auto 不可用/);
    assert.equal(permissionModeIsEffective(fallback.negotiation, 'auto'), false);
  } finally {
    fallbackRestore();
  }
});

test('switching back to approval takes effect before the next prompt', async () => {
  const calls = [];
  const restore = fakeTransport((args) => {
    calls.push(args.request);
    if (args.request.kind === 'set_session_acp_option') {
      return { data: { configOptions: [modeOption('default', 'default', 'auto')] } };
    }
    return { data: { configOptions: [modeOption('auto', 'default', 'auto')] } };
  });
  try {
    const result = await syncPermissionMode({
      connection, sessionId: 's4', desired: 'approval',
      options: [modeOption('auto', 'default', 'auto')],
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].kind, 'set_session_acp_option');
    assert.equal(calls[0].value, 'default');
    assert.equal(result.changed, true);
    assert.equal(result.negotiation.effectiveMode, 'default');
    assert.equal(permissionModeIsEffective(result.negotiation, 'approval'), true);
  } finally {
    restore();
  }
});

test('reports a visible fallback when no native mode option is advertised', async () => {
  const restore = fakeTransport(() => ({ data: { configOptions: [] } }));
  try {
    const result = await syncPermissionMode({ connection, sessionId: 's5', desired: 'auto' });
    assert.equal(result.changed, false);
    assert.equal(result.negotiation.targetMode, null);
    assert.equal(result.negotiation.effectiveMode, null);
    assert.equal(result.negotiation.fallback, true);
    assert.match(result.negotiation.notice, /无法确认 Auto 已生效/);
  } finally {
    restore();
  }
});
