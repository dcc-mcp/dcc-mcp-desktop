import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import React, { act } from 'react';
import { create } from 'react-test-renderer';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);
const fixture = {
  name: 'workbuddy-local-fixture',
  setup(builder) {
    builder.onResolve({ filter: /^react(?:\/jsx-runtime)?$/ }, (args) => ({ path: pathToFileURL(require.resolve(args.path)).href, external: true }));
    builder.onResolve({ filter: /^(\.\/client|@tauri-apps\/api\/core)$/ }, (args) => ({ path: args.path, namespace: 'fixture' }));
    builder.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => ({ loader: 'js', contents: path === './client'
      ? 'export const field="field", primary="primary", secondary="secondary"; export const read=(...args)=>globalThis.__workbuddyRead(...args);'
      : 'export const invoke=(...args)=>globalThis.__workbuddyInvoke(...args);' }));
  },
};

let componentModule;
async function loadComponent() {
  if (componentModule) return componentModule;
  const result = await build({ entryPoints: ['src/windows/main/cuemesh/WorkBuddyLocalConnection.tsx'], bundle: true,
    platform: 'node', format: 'esm', write: false, plugins: [fixture], logLevel: 'silent' });
  componentModule = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);
  return componentModule;
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((complete, fail) => { resolve = complete; reject = fail; });
  return { promise, resolve, reject };
}

test('local assistant keeps authorization scoped and separates submission from account history', async () => {
  const oldAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const calls = [];
  globalThis.__workbuddyInvoke = async () => {};
  globalThis.__workbuddyRead = async (_connection, operation) => {
    calls.push(operation);
    switch (operation.kind) {
      case 'workbuddy_local_status': return { configured: false, authorized: false };
      case 'workbuddy_local_configure': return { configured: true, authorized: false };
      case 'workbuddy_local_authorize': return { authorization_url: 'https://www.workbuddy.cn/openapi/v2/authorize?state=expected&redirect_uri=http%3A%2F%2F127.0.0.1%3A1234%2Fcallback' };
      case 'workbuddy_local_exchange': return { configured: true, authorized: true };
      case 'create_session': return { id: 'session-1' };
      case 'workbuddy_local_send': throw new Error('private secret from upstream');
      case 'workbuddy_local_history': return { messages: [{ message_id: 'm', role: 'assistant', content: ['account-only history'] }] };
      default: throw new Error('unexpected call');
    }
  };
  let renderer;
  try {
    const result = await build({ entryPoints: ['src/windows/main/cuemesh/WorkBuddyLocalConnection.tsx'], bundle: true,
      platform: 'node', format: 'esm', write: false, plugins: [fixture], logLevel: 'silent' });
    const { default: Component, parseWorkBuddyCallback } = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);
    assert.throws(() => parseWorkBuddyCallback('http://evil.test/callback?state=expected&code=x', 'http://127.0.0.1:1234/callback', 'expected'));
    assert.throws(() => parseWorkBuddyCallback('http://127.0.0.1:1234/callback?state=wrong&code=x', 'http://127.0.0.1:1234/callback', 'expected'));
    await act(async () => { renderer = create(React.createElement(Component, { connection: { baseUrl: 'http://127.0.0.1:7474', token: 'token' }, agentId: 'local', locked: false })); });
    const input = async (index, value) => act(async () => renderer.root.findAllByType('input')[index].props.onChange({ target: { value } }));
    for (const [index, value] of ['app-id', 'private-secret', 'http://127.0.0.1:1234/callback'].entries()) await input(index, value);
    assert.equal(renderer.root.findAllByType('input')[1].props.type, 'password');
    await act(async () => renderer.root.findAllByType('form')[0].props.onSubmit({ preventDefault() {} }));
    assert.equal(renderer.root.findAllByType('input')[1].props.value, '');
    const click = async (text) => act(async () => renderer.root.findAllByType('button').find((button) => button.children.includes(text)).props.onClick());
    await click('打开授权页面');
    await input(3, 'http://127.0.0.1:1234/callback?state=expected&code=code123');
    await act(async () => renderer.root.findAllByType('form')[1].props.onSubmit({ preventDefault() {} }));
    assert.equal(calls.filter((item) => item.kind === 'workbuddy_local_exchange').length, 1);
    await act(async () => renderer.root.findByType('textarea').props.onChange({ target: { value: 'hello' } }));
    await act(async () => renderer.root.findAllByType('form')[1].props.onSubmit({ preventDefault() {} }));
    assert.equal(calls.filter((item) => item.kind === 'workbuddy_local_send').length, 1);
    assert.equal(renderer.root.findByType('textarea').props.value, 'hello');
    assert.ok(!renderer.root.findByProps({ role: 'alert' }).children.join('').includes('secret'));
    await click('查看账号历史');
    assert.ok(JSON.stringify(renderer.toJSON()).includes('account-only history'));
    assert.ok(JSON.stringify(renderer.toJSON()).includes('账号级历史'));
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    delete globalThis.__workbuddyRead; delete globalThis.__workbuddyInvoke;
    globalThis.IS_REACT_ACT_ENVIRONMENT = oldAct;
  }
});

test('remote or unavailable local connector does not offer credential fields', async () => {
  const oldAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.__workbuddyRead = async (connection) => {
    if (connection.baseUrl.includes('remote')) throw new Error('HTTP 403');
    return { configured: false, authorized: false };
  };
  globalThis.__workbuddyInvoke = async () => {};
  let renderer;
  try {
    const result = await build({ entryPoints: ['src/windows/main/cuemesh/WorkBuddyLocalConnection.tsx'], bundle: true,
      platform: 'node', format: 'esm', write: false, plugins: [fixture], logLevel: 'silent' });
    const Component = (await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`)).default;
    await act(async () => { renderer = create(React.createElement(Component, {
      connection: { baseUrl: 'http://127.0.0.1:7474', token: 'token' }, agentId: 'local', locked: false,
    })); });
    assert.equal(renderer.root.findAllByType('input').length, 3);
    await act(async () => renderer.update(React.createElement(Component, {
      connection: { baseUrl: 'https://remote.example', token: 'token' }, agentId: 'local', locked: false,
    })));
    assert.equal(renderer.root.findAllByType('input').length, 0);
    assert.match(renderer.root.findByProps({ role: 'alert' }).children.join(''), /本机 CueMesh/);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    delete globalThis.__workbuddyRead; delete globalThis.__workbuddyInvoke;
    globalThis.IS_REACT_ACT_ENVIRONMENT = oldAct;
  }
});

test('clearing or replacing local authorization drops the draft and session binding', async () => {
  const oldAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const calls = [];
  let sessionCount = 0;
  globalThis.__workbuddyInvoke = async () => {};
  globalThis.__workbuddyRead = async (_connection, operation) => {
    calls.push(operation);
    switch (operation.kind) {
      case 'workbuddy_local_status': return { configured: false, authorized: false };
      case 'workbuddy_local_configure': return { configured: true, authorized: false };
      case 'workbuddy_local_authorize': return { authorization_url: 'https://www.workbuddy.cn/openapi/v2/authorize?state=expected&redirect_uri=http%3A%2F%2F127.0.0.1%3A1234%2Fcallback' };
      case 'workbuddy_local_exchange': return { configured: true, authorized: true };
      case 'workbuddy_local_send': throw new Error('delivery outcome unknown');
      case 'workbuddy_local_clear': return { configured: false, authorized: false };
      case 'create_session': return { id: `session-${++sessionCount}` };
      default: throw new Error(`unexpected call: ${operation.kind}`);
    }
  };
  let renderer;
  try {
    const result = await build({ entryPoints: ['src/windows/main/cuemesh/WorkBuddyLocalConnection.tsx'], bundle: true,
      platform: 'node', format: 'esm', write: false, plugins: [fixture], logLevel: 'silent' });
    const Component = (await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`)).default;
    await act(async () => { renderer = create(React.createElement(Component, {
      connection: { baseUrl: 'http://127.0.0.1:7474', token: 'token' }, agentId: 'local', locked: false,
    })); });
    const input = async (index, value) => act(async () => renderer.root.findAllByType('input')[index].props.onChange({ target: { value } }));
    const click = async (text) => act(async () => renderer.root.findAllByType('button').find((button) => button.children.includes(text)).props.onClick());
    const configure = async () => {
      for (const [index, value] of ['app-id', '', 'http://127.0.0.1:1234/callback'].entries()) await input(index, value);
      await act(async () => renderer.root.findAllByType('form')[0].props.onSubmit({ preventDefault() {} }));
    };
    const authorize = async () => {
      await click('打开授权页面');
      const callback = renderer.root.findAllByType('input').find((item) => item.props.value === '' && item.props.type !== 'password');
      await act(async () => callback.props.onChange({ target: { value: 'http://127.0.0.1:1234/callback?state=expected&code=code123' } }));
      await act(async () => renderer.root.findAllByType('form')[1].props.onSubmit({ preventDefault() {} }));
    };

    await configure();
    await authorize();
    await act(async () => renderer.root.findByType('textarea').props.onChange({ target: { value: 'stale account draft' } }));
    await act(async () => renderer.root.findAllByType('form')[1].props.onSubmit({ preventDefault() {} }));
    assert.equal(sessionCount, 1);
    assert.equal(renderer.root.findByType('textarea').props.value, 'stale account draft');

    await click('清除连接');
    assert.equal(renderer.root.findAllByType('input').length, 3);
    assert.ok(renderer.root.findAllByType('input').every((item) => item.props.value === ''));
    assert.equal(renderer.root.findAllByType('textarea').length, 0);

    await configure();
    await authorize();
    assert.equal(renderer.root.findByType('textarea').props.value, '');
    await act(async () => renderer.root.findByType('textarea').props.onChange({ target: { value: 'new account draft' } }));
    await act(async () => renderer.root.findAllByType('form')[1].props.onSubmit({ preventDefault() {} }));
    assert.equal(sessionCount, 2);
    assert.equal(calls.filter((item) => item.kind === 'workbuddy_local_send').at(-1).content, 'new account draft');

    await configure();
    assert.equal(renderer.root.findAllByType('textarea').length, 0);
    await authorize();
    assert.equal(renderer.root.findByType('textarea').props.value, '');
    await act(async () => renderer.root.findByType('textarea').props.onChange({ target: { value: 'replacement account draft' } }));
    await act(async () => renderer.root.findAllByType('form')[1].props.onSubmit({ preventDefault() {} }));
    assert.equal(sessionCount, 3);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    delete globalThis.__workbuddyRead; delete globalThis.__workbuddyInvoke;
    globalThis.IS_REACT_ACT_ENVIRONMENT = oldAct;
  }
});

test('a stale configure response cannot configure a newly selected gateway', async () => {
  const oldAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const configureResult = deferred();
  globalThis.__workbuddyInvoke = async () => {};
  globalThis.__workbuddyRead = async (connection, operation) => {
    if (operation.kind === 'workbuddy_local_status') return { configured: false, authorized: false };
    if (operation.kind === 'workbuddy_local_configure' && connection.baseUrl.endsWith(':7474')) return configureResult.promise;
    throw new Error(`unexpected call: ${operation.kind}`);
  };
  let renderer;
  try {
    const { default: Component } = await loadComponent();
    const oldConnection = { baseUrl: 'http://127.0.0.1:7474', token: 'old-token' };
    const newConnection = { baseUrl: 'http://127.0.0.1:7475', token: 'new-token' };
    await act(async () => { renderer = create(React.createElement(Component, { connection: oldConnection, agentId: 'local', locked: false })); });
    const input = async (index, value) => act(async () => renderer.root.findAllByType('input')[index].props.onChange({ target: { value } }));
    for (const [index, value] of ['old-app', '', 'http://127.0.0.1:1234/callback'].entries()) await input(index, value);
    await act(async () => renderer.root.findAllByType('form')[0].props.onSubmit({ preventDefault() {} }));
    await act(async () => renderer.update(React.createElement(Component, { connection: newConnection, agentId: 'local', locked: false })));
    configureResult.resolve({ configured: true, authorized: false });
    await act(async () => { await configureResult.promise; });
    const authorize = renderer.root.findAllByType('button').find((button) => button.children.includes('打开授权页面'));
    assert.equal(authorize.props.disabled, true);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    delete globalThis.__workbuddyRead; delete globalThis.__workbuddyInvoke;
    globalThis.IS_REACT_ACT_ENVIRONMENT = oldAct;
  }
});

test('a stale authorization response cannot interrupt a newly selected gateway', async () => {
  const oldAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const authorization = deferred();
  let opens = 0;
  globalThis.__workbuddyInvoke = async () => { opens += 1; };
  globalThis.__workbuddyRead = async (connection, operation) => {
    if (operation.kind === 'workbuddy_local_status') return { configured: true, authorized: false };
    if (operation.kind === 'workbuddy_local_authorize' && connection.baseUrl.endsWith(':7474')) return authorization.promise;
    throw new Error(`unexpected call: ${operation.kind}`);
  };
  let renderer;
  try {
    const { default: Component } = await loadComponent();
    await act(async () => { renderer = create(React.createElement(Component, {
      connection: { baseUrl: 'http://127.0.0.1:7474', token: 'old-token' }, agentId: 'local', locked: false,
    })); });
    await act(async () => renderer.root.findAllByType('button').find((button) => button.children.includes('打开授权页面')).props.onClick());
    await act(async () => renderer.update(React.createElement(Component, {
      connection: { baseUrl: 'http://127.0.0.1:7475', token: 'new-token' }, agentId: 'local', locked: false,
    })));
    authorization.resolve({ authorization_url: 'https://www.workbuddy.cn/openapi/v2/authorize?state=old&redirect_uri=http%3A%2F%2F127.0.0.1%3A1234%2Fcallback' });
    await act(async () => { await authorization.promise; });
    assert.equal(opens, 0);
    assert.equal(renderer.root.findAllByType('input').length, 3);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    delete globalThis.__workbuddyRead; delete globalThis.__workbuddyInvoke;
    globalThis.IS_REACT_ACT_ENVIRONMENT = oldAct;
  }
});

test('stale account history cannot render under a newly selected gateway', async () => {
  const oldAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const history = deferred();
  globalThis.__workbuddyInvoke = async () => {};
  globalThis.__workbuddyRead = async (connection, operation) => {
    if (operation.kind === 'workbuddy_local_status') return { configured: true, authorized: true };
    if (operation.kind === 'workbuddy_local_history' && connection.baseUrl.endsWith(':7474')) return history.promise;
    throw new Error(`unexpected call: ${operation.kind}`);
  };
  let renderer;
  try {
    const { default: Component } = await loadComponent();
    await act(async () => { renderer = create(React.createElement(Component, {
      connection: { baseUrl: 'http://127.0.0.1:7474', token: 'old-token' }, agentId: 'local', locked: false,
    })); });
    await act(async () => renderer.root.findAllByType('button').find((button) => button.children.includes('查看账号历史')).props.onClick());
    await act(async () => renderer.update(React.createElement(Component, {
      connection: { baseUrl: 'http://127.0.0.1:7475', token: 'new-token' }, agentId: 'local', locked: false,
    })));
    const online = renderer.root.findAllByType('button').find((button) => button.children.includes('检查在线状态'));
    assert.equal(online.props.disabled, false);
    history.resolve({ messages: [{ message_id: 'old', role: 'assistant', content: ['old connection history'] }] });
    await act(async () => { await history.promise; });
    assert.ok(!JSON.stringify(renderer.toJSON()).includes('old connection history'));
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    delete globalThis.__workbuddyRead; delete globalThis.__workbuddyInvoke;
    globalThis.IS_REACT_ACT_ENVIRONMENT = oldAct;
  }
});

test('an authorization response received after unmount does not open consent', async () => {
  const oldAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const authorization = deferred();
  let opens = 0;
  globalThis.__workbuddyInvoke = async () => { opens += 1; };
  globalThis.__workbuddyRead = async (_connection, operation) => {
    if (operation.kind === 'workbuddy_local_status') return { configured: true, authorized: false };
    if (operation.kind === 'workbuddy_local_authorize') return authorization.promise;
    throw new Error(`unexpected call: ${operation.kind}`);
  };
  let renderer;
  try {
    const { default: Component } = await loadComponent();
    await act(async () => { renderer = create(React.createElement(Component, {
      connection: { baseUrl: 'http://127.0.0.1:7474', token: 'token' }, agentId: 'local', locked: false,
    })); });
    await act(async () => renderer.root.findAllByType('button').find((button) => button.children.includes('打开授权页面')).props.onClick());
    await act(async () => renderer.unmount());
    renderer = undefined;
    await act(async () => {
      authorization.resolve({ authorization_url: 'https://www.workbuddy.cn/openapi/v2/authorize?state=late&redirect_uri=http%3A%2F%2F127.0.0.1%3A1234%2Fcallback' });
      await authorization.promise;
      await new Promise((resolve) => setImmediate(resolve));
    });
    assert.equal(opens, 0);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    delete globalThis.__workbuddyRead; delete globalThis.__workbuddyInvoke;
    globalThis.IS_REACT_ACT_ENVIRONMENT = oldAct;
  }
});

test('a stale send completion neither cancels nor updates a switched connection', async () => {
  const oldAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const receipt = deferred();
  const kinds = [];
  globalThis.__workbuddyInvoke = async () => {};
  globalThis.__workbuddyRead = async (connection, operation) => {
    kinds.push(operation.kind);
    if (operation.kind === 'workbuddy_local_status') return { configured: true, authorized: true };
    if (operation.kind === 'create_session' && connection.baseUrl.endsWith(':7474')) return { id: 'session-old' };
    if (operation.kind === 'workbuddy_local_send' && connection.baseUrl.endsWith(':7474')) return receipt.promise;
    throw new Error(`unexpected call: ${operation.kind}`);
  };
  let renderer;
  try {
    const { default: Component } = await loadComponent();
    await act(async () => { renderer = create(React.createElement(Component, {
      connection: { baseUrl: 'http://127.0.0.1:7474', token: 'old-token' }, agentId: 'local', locked: false,
    })); });
    await act(async () => renderer.root.findByType('textarea').props.onChange({ target: { value: 'possibly delivered' } }));
    await act(async () => { renderer.root.findAllByType('form')[1].props.onSubmit({ preventDefault() {} }); await Promise.resolve(); });
    assert.equal(kinds.filter((kind) => kind === 'workbuddy_local_send').length, 1);
    await act(async () => renderer.update(React.createElement(Component, {
      connection: { baseUrl: 'http://127.0.0.1:7475', token: 'new-token' }, agentId: 'local', locked: false,
    })));
    await act(async () => {
      receipt.resolve({ status: 'submitted' });
      await receipt.promise;
      await new Promise((resolve) => setImmediate(resolve));
    });
    assert.equal(kinds.filter((kind) => kind === 'workbuddy_local_send').length, 1);
    assert.ok(!JSON.stringify(renderer.toJSON()).includes('文本已提交给 WorkBuddy'));
    assert.equal(renderer.root.findByType('textarea').props.value, '');
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    delete globalThis.__workbuddyRead; delete globalThis.__workbuddyInvoke;
    globalThis.IS_REACT_ACT_ENVIRONMENT = oldAct;
  }
});
