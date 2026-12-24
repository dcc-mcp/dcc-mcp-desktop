import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import React, { act, useState } from 'react';
import { create } from 'react-test-renderer';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);
const fixture = {
  name: 'isolated-workbuddy-settings',
  setup(builder) {
    builder.onResolve({ filter: /^react(?:\/jsx-runtime)?$/ }, ({ path }) => ({ path: pathToFileURL(require.resolve(path)).href, external: true }));
    builder.onResolve({ filter: /\.css$/ }, () => ({ path: 'css', namespace: 'workbuddy-test' }));
    builder.onResolve({ filter: /^lucide-react$/ }, () => ({ path: 'icons', namespace: 'workbuddy-test' }));
    builder.onResolve({ filter: /^@tauri-apps\/api\/core$/ }, () => ({ path: 'tauri', namespace: 'workbuddy-test' }));
    builder.onResolve({ filter: /^\.\/(Avatar|EnterpriseConnection|WorkBuddyLocalConnection|WorkBuddyCloudConnection|client)$/ },
      ({ path }) => ({ path: path.slice(2), namespace: 'workbuddy-test' }));
    builder.onLoad({ filter: /.*/, namespace: 'workbuddy-test' }, ({ path }) => {
      const sources = {
        css: '',
        icons: 'export const CircleCheck=()=>null,RefreshCw=()=>null,ShieldAlert=()=>null,ShieldCheck=()=>null,TriangleAlert=()=>null,X=()=>null;',
        tauri: 'export const invoke=(...args)=>globalThis.__isolatedWorkbuddyInvoke(...args);',
        Avatar: "export default function Avatar(){return null}; export const avatarPresets=[]; export const validAvatar=()=>true;",
        EnterpriseConnection: 'export default function EnterpriseConnection(){return null}',
        WorkBuddyLocalConnection: 'export default function WorkBuddyLocalConnection(){return null}',
        WorkBuddyCloudConnection: 'export default function WorkBuddyCloudConnection(){return null}',
        client: `export const field='',primary='',secondary='';
          export const WORKBUDDY_HTTP_AUTH_METHODS=['external','internal','ioa'];
          export const errorMessage=()=> 'request failed';
          export const parseWorkbuddyHttpRuntimeFailure=()=>null;
          export const read=(...args)=>globalThis.__isolatedWorkbuddyRead(...args);
          export const request=(...args)=>globalThis.__isolatedWorkbuddyRequest(...args);`,
      };
      return { contents: sources[path], loader: 'js' };
    });
  },
};

function text(node) {
  if (node == null) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(text).join('');
  return (node.children ?? []).map(text).join('');
}

export async function testWorkbuddySettings({ baseUrl, token, agent, runtime, testAuth = false }) {
  const previousRead = globalThis.__isolatedWorkbuddyRead;
  const previousRequest = globalThis.__isolatedWorkbuddyRequest;
  const previousInvoke = globalThis.__isolatedWorkbuddyInvoke;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  const calls = [];
  let mockOpenCalls = 0;
  let actionStatusCalls = 0;
  let actionOutcome = 'not_requested';
  const route = {
    runtimes: ['GET', '/runtimes'],
    workbuddy_http_runtime: ['GET', '/agents/workbuddy-acp/workbuddy-http/runtime'],
    start_workbuddy_http_runtime: ['POST', '/agents/workbuddy-acp/workbuddy-http/runtime'],
    workbuddy_http_auth: ['GET', '/agents/workbuddy-acp/workbuddy-http/auth'],
  };
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.__isolatedWorkbuddyRead = async (_connection, operation) => {
    if (testAuth && ['start_workbuddy_http_auth', 'cancel_workbuddy_http_auth'].includes(operation.kind)) {
      assert.equal(operation.id, agent.id);
      calls.push(operation.kind);
      const start = operation.kind === 'start_workbuddy_http_auth';
      const suffix = start ? '' : `/${encodeURIComponent(operation.attempt_id)}`;
      const response = await fetch(`${baseUrl}/api/v1/agents/workbuddy-acp/workbuddy-http/auth${suffix}`, {
        method: start ? 'POST' : 'DELETE',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        ...(start ? { body: JSON.stringify({ attempt_id: operation.attempt_id, method_id: operation.method_id }) } : {}),
        redirect: 'error', signal: AbortSignal.timeout(100_000),
      });
      calls.push(`${operation.kind}:http_${response.status}`);
      if (response.status !== (start ? 200 : 202)) throw new Error('Isolated authentication request failed');
      return response.json();
    }
    const spec = route[operation.kind];
    if (!spec || (operation.kind !== 'runtimes' && operation.id !== agent.id)) throw new Error('Unexpected settings operation');
    calls.push(operation.kind);
    const response = await fetch(`${baseUrl}/api/v1${spec[1]}`, {
      method: spec[0], headers: { Authorization: `Bearer ${token}` }, redirect: 'error', signal: AbortSignal.timeout(100_000),
    });
    if (response.status !== 200) throw new Error('Isolated CueMesh settings request failed');
    return response.json();
  };
  globalThis.__isolatedWorkbuddyRequest = async (_connection, operation) => {
    if (operation.kind !== 'agent' || operation.id !== agent.id) throw new Error('Unexpected profile operation');
    return { data: agent, revision: 1 };
  };
  globalThis.__isolatedWorkbuddyInvoke = async (command, args) => {
    if (command === 'workbuddy_http_auth_action_status') actionStatusCalls += 1;
    if (!testAuth || !['workbuddy_http_auth_action_status', 'open_workbuddy_http_auth_action'].includes(command)
      || args.agentId !== agent.id || args.baseUrl !== baseUrl || args.token !== token
      || !/^[0-9a-f-]{36}$/i.test(args.attemptId)) {
      actionOutcome = 'invalid_scope';
      throw new Error('Unexpected auth action');
    }
    const response = await fetch(`${baseUrl}/api/v1/agents/workbuddy-acp/workbuddy-http/auth/${encodeURIComponent(args.attemptId)}/action`, {
      headers: { Authorization: `Bearer ${token}` }, redirect: 'error', signal: AbortSignal.timeout(10_000),
    });
    actionOutcome = `http_${response.status}`;
    if (response.status === 404 && command === 'workbuddy_http_auth_action_status') return { ready: false, host: null };
    if (response.status !== 200) throw new Error('Isolated auth action unavailable');
    const action = await response.json();
    if (!action.authorization_url && command === 'workbuddy_http_auth_action_status') {
      actionOutcome = 'not_ready';
      return { ready: false, host: null };
    }
    const url = new URL(action.authorization_url);
    const hosts = ['codebuddy.ai', 'www.codebuddy.ai', 'codebuddy.cn', 'www.workbuddy.cn', 'copilot.tencent.com'];
    if (url.protocol !== 'https:' || !hosts.includes(url.hostname) || url.port || url.username || url.password || url.hash) {
      actionOutcome = 'invalid_url';
      throw new Error('Unexpected official auth action');
    }
    actionOutcome = 'ready';
    if (command === 'workbuddy_http_auth_action_status') return { ready: true, host: url.hostname };
    mockOpenCalls += 1;
    return undefined;
  };
  let renderer;
  try {
    const result = await build({ entryPoints: ['src/windows/main/cuemesh/Settings.tsx'], bundle: true,
      platform: 'node', format: 'esm', write: false, plugins: [fixture], logLevel: 'silent' });
    const Settings = (await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`)).default;
    function Host() {
      const [currentRuntime, setCurrentRuntime] = useState(runtime.entrypoints.acp);
      return React.createElement(Settings, {
        section: 'agents', connection: { baseUrl, token }, agentId: agent.id, templates: [], locked: false,
        runtime: currentRuntime, onRuntime: (_id, value) => setCurrentRuntime(value),
        onAgent() {}, onCreated() {}, onManage() {},
      });
    }
    const button = (label) => renderer.root.findAllByType('button').find((item) => text(item).includes(label));
    async function waitFor(check, timeout = 100_000) {
      const deadline = Date.now() + timeout;
      while (!check()) {
        if (Date.now() >= deadline) {
          const phase = renderer.root.findAllByProps({ 'aria-label': 'WorkBuddy HTTP ACP 登录' })[0]?.props['data-state'];
          console.error(`WorkBuddy test diagnostics: ${JSON.stringify({ calls, actionStatusCalls, actionOutcome, mockOpenCalls, phase })}`);
          throw new Error('Timed out waiting for WorkBuddy settings');
        }
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
      }
    }
    await act(async () => { renderer = create(React.createElement(Host)); });
    await waitFor(() => !!button('启动 CueMesh 托管服务'));
    assert.ok(!button('开始 WorkBuddy 登录'), 'login must not appear before initialization');
    await act(async () => { button('启动 CueMesh 托管服务').props.onClick(); });
    await waitFor(() => !!button('开始 WorkBuddy 登录'));
    assert.ok(calls.includes('start_workbuddy_http_runtime') && calls.includes('workbuddy_http_auth'));
    assert.match(text(renderer.toJSON()), /未确认/);
    assert.doesNotMatch(text(renderer.toJSON()), /登录已验证/);
    if (testAuth) {
      await act(async () => { button('开始 WorkBuddy 登录').props.onClick(); });
      await waitFor(() => mockOpenCalls === 1 && !!button('取消本次登录'), 70_000);
      assert.match(text(renderer.toJSON()), /等待验证结果/);
      await act(async () => {
        const cancel = button('取消本次登录');
        cancel.props.onClick();
        cancel.props.onClick();
      });
      await waitFor(() => text(renderer.toJSON()).includes('登录已取消'));
      assert.equal(calls.filter((kind) => kind === 'cancel_workbuddy_http_auth').length, 1);
      assert.equal(mockOpenCalls, 1, 'the mock browser action must be requested once');
      assert.doesNotMatch(text(renderer.toJSON()), /已验证/);
    }
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.__isolatedWorkbuddyRead = previousRead;
    globalThis.__isolatedWorkbuddyRequest = previousRequest;
    globalThis.__isolatedWorkbuddyInvoke = previousInvoke;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
}
