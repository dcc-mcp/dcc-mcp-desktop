import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import React, { act } from 'react';
import { create } from 'react-test-renderer';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);
const flushTasks = () => new Promise((resolve) => setImmediate(resolve));

const fixture = {
  name: 'workbuddy-cloud-settings-fixture',
  setup(builder) {
    builder.onResolve({ filter: /^react(?:\/jsx-runtime)?$/ }, (args) => ({
      path: pathToFileURL(require.resolve(args.path)).href,
      external: true,
    }));
    builder.onResolve({ filter: /^\.\/(Avatar|EnterpriseConnection|WorkBuddyLocalConnection|WorkBuddyHttpAuth|client)$/ }, (args) => ({
      path: args.path.slice(2),
      namespace: 'settings-fixture',
    }));
    builder.onLoad({ filter: /.*/, namespace: 'settings-fixture' }, ({ path }) => {
      const sources = {
        Avatar: `import React from 'react';
          export default function Avatar(){ return React.createElement('test-avatar'); }
          export const avatarPresets = [];
          export const validAvatar = () => true;`,
        EnterpriseConnection: 'export default function EnterpriseConnection(){ return null; }',
        WorkBuddyLocalConnection: 'export default function WorkBuddyLocalConnection(){ return null; }',
        WorkBuddyHttpAuth: 'export default function WorkBuddyHttpAuth(){ return null; }',
        client: `export const field='field', primary='primary', secondary='secondary';
          export const errorMessage=(cause)=>String(cause?.message ?? cause);
          export const request=(...args)=>globalThis.__cloudSettingsRequest(...args);
          export const read=(...args)=>globalThis.__cloudSettingsRead(...args);`,
      };
      return { contents: sources[path], loader: 'js' };
    });
  },
};

let componentPromise;
function loadSettings() {
  componentPromise ??= build({
    entryPoints: ['src/windows/main/cuemesh/Settings.tsx'],
    bundle: true,
    platform: 'node',
    format: 'esm',
    write: false,
    plugins: [fixture],
    logLevel: 'silent',
  }).then(async ({ outputFiles }) => {
    const encoded = Buffer.from(outputFiles[0].text).toString('base64');
    return (await import(`data:text/javascript;base64,${encoded}`)).default;
  });
  return componentPromise;
}

function agent(id) {
  return {
    id,
    name: id,
    avatar: '',
    description: '',
    instructions: '',
    capabilities: { acp: 'supported' },
  };
}

function cloudRuntime(agentId, { configured, source }) {
  return {
    agent_id: agentId,
    entrypoints: {
      acp: {
        transport: 'workbuddy-cloud-task-acp',
        configured,
        available: configured,
        runtime_configurable: true,
        source,
      },
    },
    ...(configured ? {
      runtime_provider: {
        id: 'workbuddy-cloud',
        kind: 'agent',
        registered: true,
        execution: 'remote',
        capabilities: { prompt: true },
      },
    } : {}),
  };
}

function settingsProps({ connection, agentId, runtime, onRuntimes, onRuntime = () => {} }) {
  return {
    section: 'agents',
    connection,
    agentId,
    templates: [],
    locked: false,
    onAgent() {},
    onCreated() {},
    onManage() {},
    runtime,
    onRuntime,
    onRuntimes,
  };
}

async function fillCredentials(renderer, { taskId, token, host = '' }) {
  const form = renderer.root.findByProps({ 'aria-label': 'WorkBuddy Cloud 连接' });
  for (const [index, value] of [taskId, token, host].entries()) {
    await act(async () => {
      form.findAllByType('input')[index].props.onChange({ target: { value } });
    });
  }
  return form;
}

async function submitPending(form) {
  let pending;
  await act(async () => {
    pending = form.props.onSubmit({ preventDefault() {} });
  });
  await flushTasks();
  return { pending };
}

async function resolvePending(pending, resolve, value) {
  await act(async () => {
    resolve(value);
    await pending;
    await flushTasks();
  });
}

async function withCloudSettingsMocks({ request, read }, body) {
  const previous = {
    act: globalThis.IS_REACT_ACT_ENVIRONMENT,
    read: globalThis.__cloudSettingsRead,
    request: globalThis.__cloudSettingsRequest,
  };
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.__cloudSettingsRead = read;
  globalThis.__cloudSettingsRequest = request;
  try {
    await body();
  } finally {
    globalThis.__cloudSettingsRead = previous.read;
    globalThis.__cloudSettingsRequest = previous.request;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previous.act;
  }
}

test('Settings wires cloud credentials through the worker contract and refreshes complete runtimes', { concurrency: false }, async () => {
  const connection = { baseUrl: 'http://127.0.0.1:7474', token: 'gateway-token' };
  const calls = [];
  const published = [];
  const runtimeUpdates = [];
  let runtimeReads = 0;
  const configuredRuntimes = [cloudRuntime('cloud-agent', { configured: true, source: 'memory' })];
  const clearedRuntimes = [cloudRuntime('cloud-agent', { configured: false, source: 'disabled' })];

  await withCloudSettingsMocks({
    request: async (_connection, operation) => {
      assert.equal(operation.kind, 'agent');
      return { data: agent(operation.id), revision: 1 };
    },
    read: async (readConnection, operation) => {
      calls.push({ connection: readConnection, operation });
      if (operation.kind === 'workbuddy_cloud_connection') {
        return { source: 'disabled', configured: false, can_submit: false, connection: null, login: null };
      }
      if (operation.kind === 'update_workbuddy_cloud_connection') {
        return { source: 'memory', configured: true, can_submit: true, connection: 'connected', login: 'unverified' };
      }
      if (operation.kind === 'clear_workbuddy_cloud_connection') {
        return { source: 'disabled', configured: false, can_submit: false, connection: null, login: null };
      }
      if (operation.kind === 'runtimes') {
        runtimeReads += 1;
        return { runtimes: runtimeReads === 1 ? configuredRuntimes : clearedRuntimes };
      }
      throw new Error(`Unexpected operation ${operation.kind}`);
    },
  }, async () => {
    const Settings = await loadSettings();
    let renderer;
    try {
      await act(async () => {
        renderer = create(React.createElement(Settings, settingsProps({
          connection,
          agentId: 'cloud-agent',
          runtime: { transport: 'workbuddy-cloud-task-acp', configured: false, runtime_configurable: true, source: 'disabled' },
          onRuntimes: (runtimes) => published.push(runtimes),
          onRuntime: (id, runtime) => runtimeUpdates.push({ id, runtime }),
        })));
        await flushTasks();
      });

      let form = await fillCredentials(renderer, {
        taskId: '  task-123  ',
        token: '  cloud-secret  ',
        host: '  acp.example.test  ',
      });
      await act(async () => { await form.props.onSubmit({ preventDefault() {} }); });

      const put = calls.find(({ operation }) => operation.kind === 'update_workbuddy_cloud_connection');
      assert.deepEqual(put, {
        connection,
        operation: {
          kind: 'update_workbuddy_cloud_connection',
          id: 'cloud-agent',
          task_id: 'task-123',
          access_token: 'cloud-secret',
          delegated_acp_host: 'acp.example.test',
        },
      });
      assert.equal(calls.filter(({ operation }) => operation.kind === 'runtimes').length, 1);
      assert.deepEqual(published, [configuredRuntimes]);
      assert.equal(published[0][0].runtime_provider.id, 'workbuddy-cloud');
      assert.equal(published[0][0].entrypoints.acp.configured, true);
      assert.deepEqual(runtimeUpdates, [], 'cloud refresh must not publish only the old ACP entrypoint');
      assert.ok(form.findAllByType('input').every((input) => input.props.value === ''));

      const clear = renderer.root.findAllByType('button')
        .find((button) => button.children.join('').includes('清除连接'));
      assert.ok(clear);
      await act(async () => { await clear.props.onClick(); });

      assert.deepEqual(calls.find(({ operation }) => operation.kind === 'clear_workbuddy_cloud_connection').operation, {
        kind: 'clear_workbuddy_cloud_connection',
        id: 'cloud-agent',
      });
      assert.equal(calls.filter(({ operation }) => operation.kind === 'runtimes').length, 2);
      assert.deepEqual(published, [configuredRuntimes, clearedRuntimes]);
      assert.equal(published[1][0].runtime_provider, undefined);
      assert.deepEqual(runtimeUpdates, []);
    } finally {
      if (renderer) await act(async () => renderer.unmount());
    }
  });
});

test('runtime refresh failures keep cloud credentials out of rendered errors', { concurrency: false }, async () => {
  const connection = { baseUrl: 'http://127.0.0.1:7474', token: 'gateway-token' };
  await withCloudSettingsMocks({
    request: async (_readConnection, operation) => {
      assert.equal(operation.kind, 'agent');
      return { data: agent(operation.id), revision: 1 };
    },
    read: async (_readConnection, operation) => {
      if (operation.kind === 'workbuddy_cloud_connection') {
        return { source: 'unconfigured', configured: false, can_submit: false, connection: null, login: null };
      }
      if (operation.kind === 'update_workbuddy_cloud_connection') {
        return { source: 'memory', configured: true, can_submit: true, connection: 'connected', login: 'unverified' };
      }
      if (operation.kind === 'runtimes') {
        throw new Error('backend task-789 access-secret acp.internal');
      }
      throw new Error(`Unexpected operation ${operation.kind}`);
    },
  }, async () => {
    const Settings = await loadSettings();
    let renderer;
    try {
      await act(async () => {
        renderer = create(React.createElement(Settings, settingsProps({
          connection,
          agentId: 'cloud-agent',
          runtime: { transport: 'workbuddy-cloud-task-acp', configured: false, runtime_configurable: true, source: 'unconfigured' },
        })));
        await flushTasks();
      });
      const form = await fillCredentials(renderer, {
        taskId: 'task-789', token: 'access-secret', host: 'acp.internal',
      });
      await act(async () => { await form.props.onSubmit({ preventDefault() {} }); });

      const message = renderer.root.findByProps({ role: 'alert' }).children.join('');
      assert.match(message, /无法保存 WorkBuddy Cloud 连接/);
      for (const sensitive of ['backend', 'task-789', 'access-secret', 'acp.internal']) {
        assert.equal(message.includes(sensitive), false);
      }
      assert.equal(form.findAllByType('input')[1].props.value, 'access-secret');
    } finally {
      if (renderer) await act(async () => renderer.unmount());
    }
  });
});

test('stale cloud saves cannot publish across gateways, agents, or unmounts', { concurrency: false }, async () => {
  const connectionA = { baseUrl: 'http://127.0.0.1:7474', token: 'gateway-a' };
  const connectionB = { baseUrl: 'http://127.0.0.1:7475', token: 'gateway-b' };
  const pendingUpdates = [];
  const runtimeReads = [];
  const published = [];

  await withCloudSettingsMocks({
    request: async (_connection, operation) => {
      assert.equal(operation.kind, 'agent');
      return { data: agent(operation.id), revision: 1 };
    },
    read: async (readConnection, operation) => {
      if (operation.kind === 'workbuddy_cloud_connection') {
        return { source: 'unconfigured', configured: false, can_submit: false, connection: null, login: null };
      }
      if (operation.kind === 'update_workbuddy_cloud_connection') {
        return new Promise((resolve) => pendingUpdates.push({ connection: readConnection, operation, resolve }));
      }
      if (operation.kind === 'runtimes') {
        runtimeReads.push(readConnection);
        return { runtimes: [
          cloudRuntime('agent-a', { configured: true, source: 'memory' }),
          cloudRuntime('agent-b', { configured: true, source: 'memory' }),
        ] };
      }
      throw new Error(`Unexpected operation ${operation.kind}`);
    },
  }, async () => {
    const Settings = await loadSettings();
    let renderer;
    try {
      await act(async () => {
        renderer = create(React.createElement(Settings, settingsProps({
          connection: connectionA,
          agentId: 'agent-a',
          runtime: { transport: 'workbuddy-cloud-task-acp', configured: false, runtime_configurable: true, source: 'unconfigured' },
          onRuntimes: (runtimes) => published.push(runtimes),
        })));
        await flushTasks();
      });
      let form = await fillCredentials(renderer, { taskId: 'gateway-a-task', token: 'gateway-a-secret' });
      const { pending: gatewaySave } = await submitPending(form);

      await act(async () => {
        renderer.update(React.createElement(Settings, settingsProps({
          connection: connectionB,
          agentId: 'agent-a',
          runtime: { transport: 'workbuddy-cloud-task-acp', configured: false, runtime_configurable: true, source: 'unconfigured' },
          onRuntimes: (runtimes) => published.push(runtimes),
        })));
        await flushTasks();
      });
      await resolvePending(gatewaySave, pendingUpdates[0].resolve, {
        source: 'memory', configured: true, can_submit: true, connection: 'connected', login: 'unverified',
      });

      assert.deepEqual(published, []);
      assert.equal(runtimeReads[0], connectionA, 'refresh must stay bound to the gateway that accepted the secret');
      assert.equal(renderer.root.findAll((node) => node.type === 'p'
        && node.children.join('').includes('已保存到当前 daemon 内存')).length, 0);

      form = await fillCredentials(renderer, { taskId: 'agent-a-task', token: 'agent-a-secret' });
      const { pending: agentSave } = await submitPending(form);
      await act(async () => {
        renderer.update(React.createElement(Settings, settingsProps({
          connection: connectionB,
          agentId: 'agent-b',
          runtime: { transport: 'workbuddy-cloud-task-acp', configured: false, runtime_configurable: true, source: 'unconfigured' },
          onRuntimes: (runtimes) => published.push(runtimes),
        })));
        await flushTasks();
      });
      await resolvePending(agentSave, pendingUpdates[1].resolve, {
        source: 'memory', configured: true, can_submit: true, connection: 'connected', login: 'unverified',
      });

      assert.deepEqual(published, []);
      assert.equal(runtimeReads[1], connectionB, 'agent changes must refresh the captured gateway without publishing stale results');

      form = await fillCredentials(renderer, { taskId: 'unmounted-task', token: 'unmounted-secret' });
      const { pending: unmountedSave } = await submitPending(form);
      await act(async () => renderer.unmount());
      renderer = undefined;
      await resolvePending(unmountedSave, pendingUpdates[2].resolve, {
        source: 'memory', configured: true, can_submit: true, connection: 'connected', login: 'unverified',
      });

      assert.deepEqual(published, []);
      assert.equal(runtimeReads.length, 3);
    } finally {
      if (renderer) await act(async () => renderer.unmount());
    }
  });
});

test('non-configurable cloud runtimes explain the local authenticated gateway boundary without credential inputs', { concurrency: false }, async () => {
  const reads = [];
  await withCloudSettingsMocks({
    request: async (_connection, operation) => {
      assert.equal(operation.kind, 'agent');
      return { data: agent(operation.id), revision: 1 };
    },
    read: async (_connection, operation) => {
      reads.push(operation);
      throw new Error(`Unexpected operation ${operation.kind}`);
    },
  }, async () => {
    const Settings = await loadSettings();
    let renderer;
    try {
      await act(async () => {
        renderer = create(React.createElement(Settings, settingsProps({
          connection: { baseUrl: 'https://gateway.example.test', token: 'gateway-token' },
          agentId: 'cloud-agent',
          runtime: {
            transport: 'workbuddy-cloud-task-acp',
            configured: true,
            available: true,
            runtime_configurable: false,
          },
        })));
        await flushTasks();
      });

      assert.equal(renderer.root.findAllByProps({ 'aria-label': 'WorkBuddy Cloud 连接' }).length, 0);
      assert.equal(renderer.root.findAll((node) => node.type === 'input'
        && String(node.props.name ?? '').startsWith('workbuddy-cloud-')).length, 0);
      assert.equal(renderer.root.findAll((node) => node.type === 'p'
        && node.children.join('').includes('仅可在启用认证的本机 CueMesh 网关中配置')).length, 1);
      assert.deepEqual(reads, []);
    } finally {
      if (renderer) await act(async () => renderer.unmount());
    }
  });
});
