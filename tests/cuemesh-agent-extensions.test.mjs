import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import React, { act } from 'react';
import { create } from 'react-test-renderer';
import { build } from 'esbuild';
import { readMcpBindingConnections } from '../src/windows/main/cuemesh/client.ts';

const require = createRequire(import.meta.url);
const tick = () => new Promise((resolve) => setImmediate(resolve));
const flush = async () => { await tick(); await tick(); };
globalThis.__extensionsReadConnections = readMcpBindingConnections;
const fixture = {
  name: 'agent-extensions-client',
  setup(builder) {
    builder.onResolve({ filter: /^react(?:\/jsx-runtime)?$/ }, (args) => ({ path: pathToFileURL(require.resolve(args.path)).href, external: true }));
    builder.onResolve({ filter: /^\.\/client$/ }, () => ({ path: 'client', namespace: 'fixture' }));
    builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ loader: 'js', contents: `
      export const read = (...args) => globalThis.__extensionsRead(...args);
      export const readMcpBindingConnections = (...args) => globalThis.__extensionsReadConnections(...args);
      export const errorMessage = (error) => String(error?.message ?? error);
      export const field = 'field';
      export const primary = 'primary';
      export const secondary = 'secondary';
    ` }));
  },
};

test('late plugin updates stay with their original agent and gateway', async () => {
  const result = await build({ entryPoints: ['src/windows/main/cuemesh/AgentExtensions.tsx'], bundle: true,
    platform: 'node', format: 'esm', write: false, plugins: [fixture], logLevel: 'silent' });
  const Component = (await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`)).default;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  const previousRead = globalThis.__extensionsRead;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  let finishUpdate;
  const calls = [];
  globalThis.__extensionsRead = async (connection, request) => {
    calls.push({ connection, ...request });
    if (request.kind === 'set_agent_plugin') return new Promise((resolve) => { finishUpdate = resolve; });
    if (request.kind === 'agent_skills') return { skills: { status: 'supported', items: [] } };
    if (request.kind === 'installed_plugins') return { plugins: {} };
    if (request.kind === 'connections') return { connections: [] };
    return { servers: { status: 'supported', items: [{ id: `plugin-${request.id}`, name: `Plugin ${request.id}`,
      enabled: false, transport: 'streamable-http' }] } };
  };
  const firstConnection = { baseUrl: 'http://127.0.0.1:7474', token: 'first' };
  const secondConnection = { baseUrl: 'http://127.0.0.1:7475', token: 'second' };
  const props = (connection, id) => ({ connection, agent: { id, name: id, type: 'claude' }, locked: false });
  let renderer;
  try {
    await act(async () => { renderer = create(React.createElement(Component, props(firstConnection, 'first'))); await tick(); });
    await act(async () => { renderer.root.findByProps({ role: 'switch' }).props.onClick(); await tick(); });
    assert.equal(typeof finishUpdate, 'function');
    await act(async () => { renderer.update(React.createElement(Component, props(secondConnection, 'second'))); await tick(); });
    assert.equal(renderer.root.findByProps({ role: 'switch' }).props['aria-label'], 'Plugin second 启用状态');
    await act(async () => { finishUpdate({ enabled: true }); await tick(); });
    assert.equal(renderer.root.findByProps({ role: 'switch' }).props['aria-label'], 'Plugin second 启用状态');
    assert.equal(renderer.root.findAllByProps({ role: 'status' }).length, 0);
    assert.equal(calls.filter((call) => call.kind === 'agent_plugins' && call.id === 'first').length, 1);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
    globalThis.__extensionsRead = previousRead;
  }
});

test('only supported literal loopback Agents expose real registry bindings', async () => {
  const result = await build({ entryPoints: ['src/windows/main/cuemesh/AgentExtensions.tsx'], bundle: true,
    platform: 'node', format: 'esm', write: false, plugins: [fixture], logLevel: 'silent' });
  const Component = (await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`)).default;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  const previousRead = globalThis.__extensionsRead;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.__extensionsRead = async (_connection, request) => {
    if (request.kind === 'agent_skills') return { skills: { status: 'supported', items: [] } };
    if (request.kind === 'installed_plugins') return { plugins: { 'example.org/tool': {
      id: 'example.org/tool', version: '1.0.0', endpoint: 'https://example.org/mcp' } } };
    if (request.kind === 'connections') return { connections: [
      { id: 'bound-connection', kind: 'mcp_binding', agent_id: 'bound', plugin_id: 'example.org/tool', enabled: true },
      { id: 'ambiguous-1', kind: 'mcp_binding', agent_id: 'ambiguous', plugin_id: 'example.org/tool', enabled: true },
      { id: 'ambiguous-2', kind: 'mcp_binding', agent_id: 'ambiguous', plugin_id: 'example.org/tool', enabled: true },
      { id: 'bad-id', kind: 'mcp_binding', agent_id: 'malformed', plugin_id: 'example.org/tool', enabled: 'true' },
      { id: 'other-agent', kind: 'mcp_binding', agent_id: 'other', plugin_id: 'example.org/tool', enabled: true },
    ] };
    if (request.kind === 'agent_plugins') return { servers: { status: request.id === 'unsupported' ? 'unsupported' : 'supported', items: [{
      id: 'example.org/tool', name: 'Example', enabled: request.id === 'bound' || request.id === 'ambiguous' || request.id === 'malformed', transport: 'streamable-http', drift: false,
    }] } };
    throw new Error(`unexpected call: ${request.kind}`);
  };
  let renderer;
  try {
    await act(async () => { renderer = create(React.createElement(Component, {
      connection: { baseUrl: 'http://127.0.0.1:7474', token: 'gateway-token' },
      agent: { id: 'claude', name: 'Claude', type: 'claude' }, locked: false,
    })); await flush(); });
    assert.ok(renderer.root.findByProps({ 'aria-label': '搜索 MCP Registry' }));
    assert.ok(renderer.root.findAllByType('button').some((button) => button.children.includes('绑定到当前 Agent')));

    await act(async () => { await renderer.update(React.createElement(Component, {
      connection: { baseUrl: 'http://127.0.0.1:7474', token: 'gateway-token' },
      agent: { id: 'bound', name: 'Bound', type: 'claude' }, locked: false,
    })); await flush(); });
    assert.ok(renderer.root.findAllByType('button').some((button) => button.children.includes('解除绑定')));

    await act(async () => { await renderer.update(React.createElement(Component, {
      connection: { baseUrl: 'http://127.0.0.1:7474', token: 'gateway-token' },
      agent: { id: 'ambiguous', name: 'Ambiguous', type: 'claude' }, locked: false,
    })); await flush(); });
    assert.equal(renderer.root.findAllByType('button').some((button) => button.children.includes('解除绑定')), false);
    assert.match(JSON.stringify(renderer.toJSON()), /多个启用连接/);

    await act(async () => { await renderer.update(React.createElement(Component, {
      connection: { baseUrl: 'http://127.0.0.1:7474', token: 'gateway-token' },
      agent: { id: 'malformed', name: 'Malformed', type: 'claude' }, locked: false,
    })); await flush(); });
    assert.equal(renderer.root.findAllByType('button').some((button) => button.children.includes('解除绑定')), false);
    assert.match(JSON.stringify(renderer.toJSON()), /连接记录无效/);

    await act(async () => { await renderer.update(React.createElement(Component, {
      connection: { baseUrl: 'https://remote.example.test', token: 'gateway-token' },
      agent: { id: 'claude', name: 'Claude', type: 'claude' }, locked: false,
    })); await flush(); });
    assert.equal(renderer.root.findAllByProps({ 'aria-label': '搜索 MCP Registry' }).length, 0);
    assert.match(JSON.stringify(renderer.toJSON()), /literal loopback/);

    await act(async () => { await renderer.update(React.createElement(Component, {
      connection: { baseUrl: 'http://127.0.0.1:7474', token: '' },
      agent: { id: 'claude', name: 'Claude', type: 'claude' }, locked: false,
    })); await flush(); });
    assert.equal(renderer.root.findAllByProps({ 'aria-label': '搜索 MCP Registry' }).length, 0);
    assert.match(JSON.stringify(renderer.toJSON()), /gateway token/);

    await act(async () => { await renderer.update(React.createElement(Component, {
      connection: { baseUrl: 'http://127.0.0.1:7474', token: 'gateway-token' },
      agent: { id: 'unsupported', name: 'Unsupported', type: 'claude' }, locked: false,
    })); await flush(); });
    assert.equal(renderer.root.findAllByType('button').some((button) => button.children.includes('绑定到当前 Agent')), false);
    assert.match(JSON.stringify(renderer.toJSON()), /不支持此能力/);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
    globalThis.__extensionsRead = previousRead;
  }
});

test('registry registration and per-Agent connection use distinct backend routes', async () => {
  const result = await build({ entryPoints: ['src/windows/main/cuemesh/AgentExtensions.tsx'], bundle: true,
    platform: 'node', format: 'esm', write: false, plugins: [fixture], logLevel: 'silent' });
  const Component = (await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`)).default;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  const previousRead = globalThis.__extensionsRead;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const calls = [];
  let registered = false;
  let bound = false;
  const registration = { id: 'example.org/tool', version: '1.0.0', endpoint: 'https://example.org/mcp' };
  globalThis.__extensionsRead = async (connection, request) => {
    calls.push({ connection, ...request });
    if (request.kind === 'agent_skills') return { skills: { status: 'supported', items: [] } };
    if (request.kind === 'installed_plugins') return { plugins: registered ? { [registration.id]: registration } : {} };
    if (request.kind === 'connections') return { connections: bound ? [{
      id: 'connection-1', kind: 'mcp_binding', agent_id: 'claude', plugin_id: registration.id, enabled: true,
    }] : [] };
    if (request.kind === 'agent_plugins') return { servers: { status: 'supported', items: registered ? [{
      id: registration.id, name: 'Example', enabled: bound, transport: 'streamable-http', drift: false,
    }] : [] } };
    if (request.kind === 'plugin_search') return { source: 'mcp-registry', next_cursor: null, plugins: [{
      id: registration.id, name: 'Example', description: 'Fixture', version: registration.version, review: 'community', remotes: [{
        transport: 'streamable-http', endpoint: registration.endpoint, host: 'example.org', declared_headers: [],
      }, {
        transport: 'streamable-http', endpoint: 'https://auth.example.org/mcp', host: 'auth.example.org', declared_headers: ['Authorization'],
      }],
    }] };
    if (request.kind === 'register_plugin') { registered = true; return registration; }
    if (request.kind === 'connect_plugin') { bound = true; return { id: 'connection-1', enabled: true, agent_id: request.agent_id, plugin_id: request.plugin_id }; }
    if (request.kind === 'disconnect_plugin') { bound = false; return null; }
    throw new Error(`unexpected call: ${request.kind}`);
  };
  let renderer;
  try {
    await act(async () => { renderer = create(React.createElement(Component, {
      connection: { baseUrl: 'http://127.0.0.1:7474', token: 'gateway-token' },
      agent: { id: 'claude', name: 'Claude', type: 'claude' }, locked: false,
    })); await flush(); });
    await act(async () => { renderer.root.findByProps({ 'aria-label': '搜索 MCP Registry' }).props.onChange({ target: { value: 'example' } }); });
    await act(async () => { renderer.root.findAllByType('form')[0].props.onSubmit({ preventDefault() {} }); await flush(); });
    assert.deepEqual(calls.find((call) => call.kind === 'plugin_search'), {
      connection: { baseUrl: 'http://127.0.0.1:7474', token: 'gateway-token' }, kind: 'plugin_search', q: 'example', cursor: undefined,
    });
    const registerButtons = renderer.root.findAllByType('button').filter((button) => button.children.includes('注册此端点'));
    assert.equal(registerButtons.length, 2);
    assert.equal(registerButtons.filter((button) => button.props.disabled).length, 1, 'credential headers cannot be registered');
    await act(async () => { registerButtons.find((button) => !button.props.disabled).props.onClick(); await flush(); });
    assert.deepEqual(calls.find((call) => call.kind === 'register_plugin'), {
      connection: { baseUrl: 'http://127.0.0.1:7474', token: 'gateway-token' },
      kind: 'register_plugin', ...registration,
    });

    const bind = () => renderer.root.findAllByType('button').find((button) => button.children.includes('绑定到当前 Agent'));
    await act(async () => { bind().props.onClick(); await flush(); });
    assert.deepEqual(calls.find((call) => call.kind === 'connect_plugin'), {
      connection: { baseUrl: 'http://127.0.0.1:7474', token: 'gateway-token' },
      kind: 'connect_plugin', agent_id: 'claude', plugin_id: registration.id,
    });

    const disconnect = () => renderer.root.findAllByType('button').find((button) => button.children.includes('解除绑定'));
    await act(async () => { disconnect().props.onClick(); await flush(); });
    assert.deepEqual(calls.find((call) => call.kind === 'disconnect_plugin'), {
      connection: { baseUrl: 'http://127.0.0.1:7474', token: 'gateway-token' },
      kind: 'disconnect_plugin', id: 'connection-1',
    });
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
    globalThis.__extensionsRead = previousRead;
  }
});

test('late registry registration cannot write into a newly selected Agent', async () => {
  const result = await build({ entryPoints: ['src/windows/main/cuemesh/AgentExtensions.tsx'], bundle: true,
    platform: 'node', format: 'esm', write: false, plugins: [fixture], logLevel: 'silent' });
  const Component = (await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`)).default;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  const previousRead = globalThis.__extensionsRead;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  let finishRegistration;
  globalThis.__extensionsRead = async (_connection, request) => {
    if (request.kind === 'agent_skills') return { skills: { status: 'supported', items: [] } };
    if (request.kind === 'installed_plugins') return { plugins: {} };
    if (request.kind === 'connections') return { connections: [] };
    if (request.kind === 'agent_plugins') return { servers: { status: 'supported', items: [] } };
    if (request.kind === 'plugin_search') return { source: 'mcp-registry', next_cursor: null, plugins: [{
      id: 'example.org/tool', name: 'Example', description: null, version: '1.0.0', review: 'community', remotes: [{
        transport: 'streamable-http', endpoint: 'https://example.org/mcp', host: 'example.org', declared_headers: [],
      }],
    }] };
    if (request.kind === 'register_plugin') return new Promise((resolve) => { finishRegistration = resolve; });
    throw new Error(`unexpected call: ${request.kind}`);
  };
  const props = (id) => ({ connection: { baseUrl: 'http://127.0.0.1:7474', token: id }, agent: { id, name: id, type: 'claude' }, locked: false });
  let renderer;
  try {
    await act(async () => { renderer = create(React.createElement(Component, props('first'))); await flush(); });
    await act(async () => { renderer.root.findByProps({ 'aria-label': '搜索 MCP Registry' }).props.onChange({ target: { value: 'example' } }); });
    await act(async () => { renderer.root.findAllByType('form')[0].props.onSubmit({ preventDefault() {} }); await flush(); });
    await act(async () => { renderer.root.findAllByType('button').find((button) => button.children.includes('注册此端点')).props.onClick(); await tick(); });
    assert.equal(typeof finishRegistration, 'function');
    await act(async () => { await renderer.update(React.createElement(Component, props('second'))); await flush(); });
    await act(async () => { finishRegistration({ id: 'example.org/tool', version: '1.0.0', endpoint: 'https://example.org/mcp' }); await flush(); });
    assert.ok(!JSON.stringify(renderer.toJSON()).includes('请在该 Agent 的已注册插件列表中完成绑定'));
    assert.equal(renderer.root.findAllByProps({ role: 'status' }).some((node) => String(node.children.join('')).includes('已注册')), false);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
    globalThis.__extensionsRead = previousRead;
  }
});

test('late connection recovery cannot restore a binding into a newly selected gateway', async () => {
  const result = await build({ entryPoints: ['src/windows/main/cuemesh/AgentExtensions.tsx'], bundle: true,
    platform: 'node', format: 'esm', write: false, plugins: [fixture], logLevel: 'silent' });
  const Component = (await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`)).default;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  const previousRead = globalThis.__extensionsRead;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const pluginId = 'example.org/tool';
  let finishConnections;
  let connectionCalls = 0;
  globalThis.__extensionsRead = async (_connection, request) => {
    if (request.kind === 'agent_skills') return { skills: { status: 'supported', items: [] } };
    if (request.kind === 'installed_plugins') return { plugins: { [pluginId]: {
      id: pluginId, version: '1.0.0', endpoint: 'https://example.org/mcp' } } };
    if (request.kind === 'connections') {
      connectionCalls += 1;
      if (connectionCalls === 1) return new Promise((resolve) => { finishConnections = resolve; });
      return { connections: [] };
    }
    if (request.kind === 'agent_plugins') return { servers: { status: 'supported', items: [{
      id: pluginId, name: 'Example', enabled: true, transport: 'streamable-http', drift: false,
    }] } };
    throw new Error(`unexpected call: ${request.kind}`);
  };
  const props = (token, id) => ({ connection: { baseUrl: 'http://127.0.0.1:7474', token }, agent: { id, name: id, type: 'claude' }, locked: false });
  let renderer;
  try {
    await act(async () => { renderer = create(React.createElement(Component, props('first', 'first'))); await tick(); });
    assert.equal(typeof finishConnections, 'function');
    await act(async () => { await renderer.update(React.createElement(Component, props('second', 'second'))); await flush(); });
    assert.equal(renderer.root.findAllByType('button').some((button) => button.children.includes('解除绑定')), false);
    assert.match(JSON.stringify(renderer.toJSON()), /需要连接标识才能解除/);
    await act(async () => { finishConnections({ connections: [{
      id: 'first-connection', kind: 'mcp_binding', agent_id: 'first', plugin_id: pluginId, enabled: true,
    }] }); await flush(); });
    assert.equal(renderer.root.findAllByType('button').some((button) => button.children.includes('解除绑定')), false);
    assert.ok(!JSON.stringify(renderer.toJSON()).includes('first-connection'));
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
    globalThis.__extensionsRead = previousRead;
  }
});

test('a refreshed enabled plugin uses its recovered connection ID to unbind', async () => {
  const result = await build({ entryPoints: ['src/windows/main/cuemesh/AgentExtensions.tsx'], bundle: true,
    platform: 'node', format: 'esm', write: false, plugins: [fixture], logLevel: 'silent' });
  const Component = (await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`)).default;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  const previousRead = globalThis.__extensionsRead;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const calls = [];
  const pluginId = 'example.org/tool';
  let bound = true;
  globalThis.__extensionsRead = async (connection, request) => {
    calls.push({ connection, ...request });
    if (request.kind === 'agent_skills') return { skills: { status: 'supported', items: [] } };
    if (request.kind === 'installed_plugins') return { plugins: { [pluginId]: {
      id: pluginId, version: '1.0.0', endpoint: 'https://example.org/mcp' } } };
    if (request.kind === 'connections') return { connections: bound ? [{
      id: 'restored-connection', kind: 'mcp_binding', agent_id: 'claude', plugin_id: pluginId, enabled: true,
    }] : [] };
    if (request.kind === 'agent_plugins') return { servers: { status: 'supported', items: [{
      id: pluginId, name: 'Example', enabled: bound, transport: 'streamable-http', drift: false,
    }] } };
    if (request.kind === 'disconnect_plugin') { bound = false; return null; }
    throw new Error(`unexpected call: ${request.kind}`);
  };
  let renderer;
  try {
    await act(async () => { renderer = create(React.createElement(Component, {
      connection: { baseUrl: 'http://127.0.0.1:7474', token: 'gateway-token' },
      agent: { id: 'claude', name: 'Claude', type: 'claude' }, locked: false,
    })); await flush(); });
    const unbind = renderer.root.findAllByType('button').find((button) => button.children.includes('解除绑定'));
    assert.ok(unbind);
    await act(async () => { unbind.props.onClick(); await flush(); });
    assert.deepEqual(calls.find((call) => call.kind === 'disconnect_plugin'), {
      connection: { baseUrl: 'http://127.0.0.1:7474', token: 'gateway-token' },
      kind: 'disconnect_plugin', id: 'restored-connection',
    });
    assert.ok(renderer.root.findAllByType('button').some((button) => button.children.includes('绑定到当前 Agent')));
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
    globalThis.__extensionsRead = previousRead;
  }
});

test('runtime contract mcp_plugin_binding gates plugin changes and preserves legacy null fallback', async () => {
  const result = await build({ entryPoints: ['src/windows/main/cuemesh/AgentExtensions.tsx'], bundle: true,
    platform: 'node', format: 'esm', write: false, plugins: [fixture], logLevel: 'silent' });
  const Component = (await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`)).default;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  const previousRead = globalThis.__extensionsRead;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const pluginId = 'example.org/tool';
  globalThis.__extensionsRead = async (_connection, request) => {
    if (request.kind === 'agent_skills') return { skills: { status: 'supported', items: [] } };
    if (request.kind === 'installed_plugins') return { plugins: { [pluginId]: {
      id: pluginId, version: '1.0.0', endpoint: 'https://example.org/mcp' } } };
    if (request.kind === 'connections') return { connections: [] };
    if (request.kind === 'agent_plugins') return { servers: { status: 'supported', items: [{
      id: pluginId, name: 'Example', enabled: false, transport: 'streamable-http', drift: false,
    }] } };
    throw new Error(`unexpected call: ${request.kind}`);
  };
  const contractRuntime = (agentId, mcpPluginBinding, extraCapabilities = {}) => ({
    agent_id: agentId,
    entrypoints: {},
    runtime_contract: {
      id: 'plugin-contract', kind: 'agent', registered: true,
      capabilities: { prompt: true, mcp_plugin_binding: mcpPluginBinding, ...extraCapabilities },
    },
  });
  const props = (agentId, type, runtime) => ({
    connection: { baseUrl: 'http://127.0.0.1:7474', token: 'gateway-token' },
    agent: { id: agentId, name: agentId, type }, locked: false, runtime,
  });
  let renderer;
  const bindButton = () => renderer.root.findAllByType('button')
    .find((button) => button.children.includes('绑定到当前 Agent'));
  try {
    await act(async () => { renderer = create(React.createElement(Component,
      props('legacy-claude', 'claude', undefined))); await flush(); });
    assert.ok(bindButton(), 'a missing contract preserves the legacy Claude binding path');

    await act(async () => { await renderer.update(React.createElement(Component,
      props('contract-enabled', 'custom-plugin', contractRuntime('contract-enabled', true)))); await flush(); });
    assert.ok(bindButton(), 'a contract capability can enable binding without a vendor-specific Agent type');

    await act(async () => { await renderer.update(React.createElement(Component,
      props('contract-disabled', 'claude', contractRuntime('contract-disabled', false)))); await flush(); });
    assert.equal(bindButton(), undefined, 'contract false must override the legacy Claude capability');
    assert.match(JSON.stringify(renderer.toJSON()), /当前 Agent 未声明此插件的绑定能力/);

    await act(async () => { await renderer.update(React.createElement(Component,
      props('contract-unknown', 'claude', contractRuntime('contract-unknown', undefined)))); await flush(); });
    assert.equal(bindButton(), undefined, 'an omitted or unknown contract capability must remain unsupported');

    await act(async () => { await renderer.update(React.createElement(Component,
      props('contract-null', 'claude', { agent_id: 'contract-null', entrypoints: {}, runtime_contract: null }))); await flush(); });
    assert.ok(bindButton(), 'a null contract preserves legacy Claude behavior');
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
    globalThis.__extensionsRead = previousRead;
  }
});
