import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { stripTypeScriptTypes } from 'node:module';

registerHooks({
  resolve(specifier, context, nextResolve) {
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

const connection = { baseUrl: 'http://127.0.0.1:7474', token: 'test' };
const modeOption = (currentValue, ...values) => ({
  id: 'mode', name: 'Permission Mode', category: 'mode', type: 'select',
  currentValue,
  options: values.map((value) => ({ value, name: value })),
});

function fakeTransport(handler) {
  const readOptions = async (conn, request) => {
    assert.equal(conn, connection);
    return handler(request);
  };
  return readOptions;
}

test('negotiates Auto before dispatch and verifies the confirmed native mode', async () => {
  const calls = [];
  const readOptions = fakeTransport((request) => {
    calls.push(request);
    if (request.kind === 'session_acp_options') {
      return { configOptions: [modeOption('default', 'default', 'auto')] };
    }
    assert.equal(request.kind, 'set_session_acp_option');
    return { configOptions: [modeOption('auto', 'default', 'auto')] };
  });
  const result = await syncPermissionMode({
    connection, sessionId: 's1', desired: 'auto', readOptions,
  });
  assert.deepEqual(calls.map((item) => item.kind), ['session_acp_options', 'set_session_acp_option']);
  assert.equal(calls[1].config_id, 'mode');
  assert.equal(calls[1].value, 'auto');
  assert.equal(result.changed, true);
  assert.equal(result.failed, false);
  assert.equal(result.negotiation.effectiveMode, 'auto');
  assert.equal(result.negotiation.fallback, false);
  assert.equal(result.negotiation.notice, null);
  assert.equal(permissionModeIsEffective(result.negotiation, 'auto'), true);
});

test('skips the write when the effective mode already matches and explains fallback', async () => {
  const calls = [];
  const readOptions = fakeTransport((request) => {
    calls.push(request);
    return { configOptions: [modeOption('acceptEdits', 'default', 'acceptEdits')] };
  });
  const result = await syncPermissionMode({
    connection, sessionId: 's2', desired: 'auto',
    options: [modeOption('acceptEdits', 'default', 'acceptEdits')], readOptions,
  });
  assert.deepEqual(calls, []);
  assert.equal(result.changed, false);
  assert.equal(result.negotiation.effectiveMode, 'acceptEdits');
  assert.equal(result.negotiation.fallback, false);
});

test('never switches to unrestricted modes and shows a fallback notice instead', async () => {
  const calls = [];
  const readOptions = fakeTransport((request) => {
    calls.push(request);
    return { configOptions: [modeOption('default', 'default', 'bypassPermissions')] };
  });
  const result = await syncPermissionMode({
    connection, sessionId: 's2b', desired: 'auto', readOptions,
  });
  assert.deepEqual(calls.map((item) => item.kind), ['session_acp_options']);
  assert.equal(result.changed, false);
  assert.equal(result.negotiation.targetMode, null);
  assert.equal(result.negotiation.effectiveMode, 'default');
  assert.equal(result.negotiation.fallback, true);
  assert.match(result.negotiation.notice, /无法确认 Auto 已生效/);
});

test('missing confirmed value after PUT is treated as unknown, never the previous mode', async () => {
  const calls = [];
  const readOptions = fakeTransport((request) => {
    calls.push(request);
    if (request.kind === 'set_session_acp_option') {
      return { configOptions: [modeOption(undefined, 'default', 'auto')] };
    }
    return { configOptions: [modeOption('default', 'default', 'auto')] };
  });
  const result = await syncPermissionMode({
    connection, sessionId: 's2c', desired: 'auto', readOptions,
  });
  assert.deepEqual(calls.map((item) => item.kind), ['session_acp_options', 'set_session_acp_option']);
  assert.equal(result.changed, true);
  assert.equal(result.negotiation.effectiveMode, null);
  assert.equal(result.negotiation.fallback, true);
  assert.match(result.negotiation.notice, /无法确认 Auto 已生效/);
});

test('empty cached options never skip GET acp-options', async () => {
  const calls = [];
  const readOptions = fakeTransport((request) => {
    calls.push(request);
    if (request.kind === 'session_acp_options') {
      return { configOptions: [modeOption('default', 'default', 'auto')] };
    }
    return { configOptions: [modeOption('auto', 'default', 'auto')] };
  });
  const result = await syncPermissionMode({
    connection, sessionId: 's2d', desired: 'auto', options: [], readOptions,
  });
  assert.deepEqual(calls.map((item) => item.kind), ['session_acp_options', 'set_session_acp_option']);
  assert.equal(result.negotiation.effectiveMode, 'auto');
  assert.equal(result.negotiation.fallback, false);
});

test('switching back to approval takes effect before the next prompt', async () => {
  const calls = [];
  const readOptions = fakeTransport((request) => {
    calls.push(request);
    if (request.kind === 'set_session_acp_option') {
      return { configOptions: [modeOption('default', 'default', 'auto')] };
    }
    return { configOptions: [modeOption('auto', 'default', 'auto')] };
  });
  const result = await syncPermissionMode({
    connection, sessionId: 's4', desired: 'approval',
    options: [modeOption('auto', 'default', 'auto')], readOptions,
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].kind, 'set_session_acp_option');
  assert.equal(calls[0].value, 'default');
  assert.equal(result.changed, true);
  assert.equal(result.negotiation.effectiveMode, 'default');
  assert.equal(permissionModeIsEffective(result.negotiation, 'approval'), true);
});

test('reports a visible fallback when no native mode option is advertised', async () => {
  const readOptions = fakeTransport(() => ({ configOptions: [] }));
  const result = await syncPermissionMode({ connection, sessionId: 's5', desired: 'auto', readOptions });
  assert.equal(result.changed, false);
  assert.equal(result.failed, false);
  assert.equal(result.negotiation.targetMode, null);
  assert.equal(result.negotiation.effectiveMode, null);
  assert.equal(result.negotiation.fallback, true);
  assert.match(result.negotiation.notice, /无法确认 Auto 已生效/);
});

test('transport errors degrade to an explicit unknown state without widening permissions', async () => {
  const readOptions = async () => { throw new Error('CueMesh HTTP 404'); };
  const result = await syncPermissionMode({ connection, sessionId: 's6', desired: 'auto', readOptions });
  assert.equal(result.changed, false);
  assert.equal(result.failed, true);
  assert.equal(result.negotiation.effectiveMode, null);
  assert.equal(result.negotiation.fallback, true);
  assert.match(result.negotiation.notice, /不会自动放行/);
  assert.equal(permissionModeIsEffective(result.negotiation, 'auto'), false);
});

test('missing reader marks sync failed rather than blocking the approval flow', async () => {
  const result = await syncPermissionMode({ connection, sessionId: 's7', desired: 'approval' });
  assert.equal(result.failed, true);
  assert.equal(result.negotiation.fallback, true);
});
