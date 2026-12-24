import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import React, { act } from 'react';
import { create } from 'react-test-renderer';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);
const fixture = {
  name: 'enterprise-connection-fixture',
  setup(builder) {
    builder.onResolve({ filter: /^react(?:\/jsx-runtime)?$/ }, (args) => ({ path: pathToFileURL(require.resolve(args.path)).href, external: true }));
    builder.onResolve({ filter: /^\.\/client$/ }, () => ({ path: 'client', namespace: 'fixture' }));
    builder.onResolve({ filter: /^\.\/Avatar$/ }, () => ({ path: 'avatar', namespace: 'fixture' }));
    builder.onResolve({ filter: /^\.\/WorkBuddyHttpAuth$/ }, () => ({ path: 'auth', namespace: 'fixture' }));
    builder.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => ({ loader: 'js', contents: path === 'avatar'
      ? 'export default function Avatar(){return null} export const avatarPresets=[]; export const validAvatar=()=>true;'
      : path === 'auth' ? 'export default function WorkBuddyHttpAuth(){return null}'
        : `export const field="field", primary="primary", secondary="secondary";
         export const errorMessage = (error) => String(error);
         export const read = (...args) => globalThis.__enterpriseTestRead(...args);
         export const request = (...args) => globalThis.__enterpriseTestRequest(...args);` }));
  },
};

test('enterprise connection keeps credentials in memory, clears them after saving, and masks errors', async () => {
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const saved = [];
  let shouldFail = false;
  let clears = 0;
  let renderer;
  try {
    const result = await build({ entryPoints: ['src/windows/main/cuemesh/EnterpriseConnection.tsx'], bundle: true,
      platform: 'node', format: 'esm', write: false, plugins: [fixture], logLevel: 'silent' });
    const Component = (await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`)).default;
    await act(async () => { renderer = create(React.createElement(Component, { configured: true, locked: false,
      onSave: async (value) => { if (shouldFail) throw new Error('credential secret'); saved.push(value); },
      onClear: async () => { clears += 1; } })); });
    const update = async (index, value) => act(async () => renderer.root.findAllByType('input')[index].props.onChange({ target: { value } }));
    await update(0, 'https://example.ma.workbuddy.cn');
    await update(1, 'session-id');
    await update(2, 'secret');
    assert.equal(renderer.root.findAllByType('input')[2].props.type, 'password');
    await act(async () => renderer.root.findByType('form').props.onSubmit({ preventDefault() {} }));
    assert.deepEqual(saved, [{ url: 'https://example.ma.workbuddy.cn', session: 'session-id', token: 'secret' }]);
    assert.ok(renderer.root.findAllByType('input').every((item) => item.props.value === ''));
    shouldFail = true;
    await update(0, 'https://example.ma.workbuddy.cn');
    await update(1, 'session-id');
    await update(2, 'secret');
    await act(async () => renderer.root.findByType('form').props.onSubmit({ preventDefault() {} }));
    assert.ok(!renderer.root.findByProps({ role: 'alert' }).children.join('').includes('secret'));
    await act(async () => renderer.root.findAllByType('button').find((item) => item.children.includes('清除连接')).props.onClick());
    assert.equal(clears, 1);
    assert.ok(renderer.root.findAllByType('input').every((item) => item.props.value === ''));
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('agent settings save a remote connection and update its runtime state', async () => {
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  const previousRead = globalThis.__enterpriseTestRead;
  const previousRequest = globalThis.__enterpriseTestRequest;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const calls = [];
  let updated;
  globalThis.__enterpriseTestRequest = async (_connection, operation) => {
    assert.equal(operation.kind, 'agent');
    return { data: { id: operation.id, name: 'WorkBuddy', avatar: '', description: '', instructions: '' }, revision: 1 };
  };
  globalThis.__enterpriseTestRead = async (_connection, operation) => {
    calls.push(operation);
    return { transport: 'workbuddy-enterprise-acp', configured: true, available: true, runtime_configurable: true, source: 'memory' };
  };
  let renderer;
  try {
    const result = await build({ entryPoints: ['src/windows/main/cuemesh/Settings.tsx'], bundle: true,
      platform: 'node', format: 'esm', write: false, plugins: [fixture], logLevel: 'silent' });
    const Component = (await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`)).default;
    await act(async () => { renderer = create(React.createElement(Component, {
      section: 'agents', connection: { baseUrl: 'http://127.0.0.1:7474', token: 'gateway-token' }, agentId: 'enterprise',
      templates: [], locked: false, onAgent() {}, onCreated() {}, onManage() {},
      runtime: { transport: 'workbuddy-enterprise-acp', configured: false, runtime_configurable: true },
      onRuntime: (id, runtime) => { updated = { id, runtime }; },
    })); });
    const form = renderer.root.findByProps({ 'aria-label': 'WorkBuddy Enterprise 连接' });
    for (const [index, value] of ['https://example.ma.workbuddy.cn', 'session-id', 'secret'].entries()) {
      await act(async () => form.findAllByType('input')[index].props.onChange({ target: { value } }));
    }
    await act(async () => form.props.onSubmit({ preventDefault() {} }));
    assert.deepEqual(calls.find((item) => item.kind === 'update_enterprise_connection'), { kind: 'update_enterprise_connection', id: 'enterprise', agent_url: 'https://example.ma.workbuddy.cn', session_id: 'session-id', token: 'secret' });
    assert.equal(updated.id, 'enterprise');
    assert.equal(updated.runtime.available, true);
    assert.ok(form.findAllByType('input').every((item) => item.props.value === ''));
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
    globalThis.__enterpriseTestRead = previousRead;
    globalThis.__enterpriseTestRequest = previousRequest;
  }
});
