import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import React, { act } from 'react';
import { create } from 'react-test-renderer';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);

function textContent(node) {
  if (node == null) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  return (node.children ?? []).map(textContent).join('');
}

function reactResolver(builder) {
  builder.onResolve({ filter: /^react(?:\/jsx-runtime)?$/ }, (args) => ({
    path: pathToFileURL(require.resolve(args.path)).href,
    external: true,
  }));
}

const sidebarFixture = {
  name: 'sidebar-branding',
  setup(builder) {
    reactResolver(builder);
    builder.onResolve({ filter: /^lucide-react$/ }, () => ({ path: 'icons', namespace: 'sidebar-branding' }));
    builder.onResolve({ filter: /^\.\/Avatar$/ }, () => ({ path: 'avatar', namespace: 'sidebar-branding' }));
    builder.onLoad({ filter: /.*/, namespace: 'sidebar-branding' }, ({ path }) => ({
      contents: path === 'icons'
        ? `import React from 'react'; const Icon=()=>React.createElement('i');
           export {Icon as MessageSquare, Icon as Pin, Icon as Plus, Icon as Search, Icon as Send};`
        : `import React from 'react'; export default function Avatar(props){
             return React.createElement('test-avatar', props);
           }`,
      loader: 'js',
    }));
  },
};

const instancesFixture = {
  name: 'gateway-attribution',
  setup(builder) {
    reactResolver(builder);
    builder.onResolve({ filter: /^lucide-react$/ }, () => ({ path: 'icons', namespace: 'gateway-attribution' }));
    builder.onResolve({ filter: /^\.\/client$/ }, () => ({ path: 'client', namespace: 'gateway-attribution' }));
    builder.onResolve({ filter: /^\.\/instanceProfiles$/ }, () => ({ path: 'profiles', namespace: 'gateway-attribution' }));
    builder.onLoad({ filter: /.*/, namespace: 'gateway-attribution' }, ({ path }) => {
      const sources = {
        icons: `import React from 'react'; const Icon=()=>React.createElement('i');
          export {Icon as Laptop, Icon as Plus, Icon as Server};`,
        client: `export const errorMessage=(cause)=>String(cause); export const field='field';
          export const primary='primary'; export const secondary='secondary';`,
        profiles: `export const instanceAddress=(value)=>value; export const localDefaultAddress='http://127.0.0.1:7474';
          export const localInstanceId='local';`,
      };
      return { contents: sources[path], loader: 'js' };
    });
  },
};

async function loadComponent(entryPoint, fixture) {
  const result = await build({ entryPoints: [entryPoint], bundle: true, platform: 'node', format: 'esm', write: false,
    plugins: [fixture], logLevel: 'silent' });
  return (await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`)).default;
}

test('keeps CueMesh branding out of the sidebar while preserving pin, selection, and live status', async () => {
  const previous = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  let renderer;
  try {
    const Sidebar = await loadComponent('src/windows/main/cuemesh/WorkspaceSidebar.tsx', sidebarFixture);
    const specialist = { id: 'specialist', name: 'Specialist', description: 'DCC helper',
      capabilities: { acp: 'supported' } };
    const main = { id: 'main', name: 'Main Agent', description: 'Primary conversation',
      capabilities: { acp: 'supported' } };
    const selected = [];
    await act(async () => {
      renderer = create(React.createElement(Sidebar, {
        agents: [specialist, main], mainAgentId: main.id, workbuddyLocalAgentIds: new Set(), agentId: main.id,
        sessions: [], sessionId: '', query: '', locked: false, connected: true,
        workingAgentIds: new Set([main.id]), tools: null,
        onSearch() {}, onAgent: (agent) => selected.push(agent), onSession() {}, onNew() {},
      }));
    });

    const sidebar = renderer.root.findByType('aside');
    const roster = renderer.root.findAll((node) => node.type === 'button'
      && (node.props['data-main-agent'] === 'true' || textContent(node).includes('Specialist')));
    const mainEntry = roster.find((node) => node.props['data-main-agent'] === 'true');
    const avatar = mainEntry.findByType('test-avatar');

    assert.equal(sidebar.props['aria-label'], 'Agent 侧栏');
    assert.equal(renderer.root.findAllByType('img').length, 0);
    assert.doesNotMatch(JSON.stringify(renderer.toJSON()), /CueMesh/);
    assert.equal(roster[0], mainEntry, 'the pinned main Agent remains first');
    assert.equal(mainEntry.props['aria-current'], true);
    assert.match(textContent(mainEntry), /主 Agent/);
    assert.equal(avatar.props.working, true);
    assert.ok(renderer.root.findByProps({ 'aria-label': '新对话' }));

    await act(async () => mainEntry.props.onClick());
    assert.deepEqual(selected, [main]);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.IS_REACT_ACT_ENVIRONMENT = previous;
  }
});

test('renders the primary Agent separately and exposes desktop routes from the compact sidebar', async () => {
  const previous = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  let renderer;
  try {
    const Sidebar = await loadComponent('src/windows/main/cuemesh/WorkspaceSidebar.tsx', sidebarFixture);
    const main = { id: 'main', name: 'Main Agent', description: 'Primary conversation', avatar: 'chat-avatar',
      capabilities: { acp: 'supported' } };
    const specialist = { id: 'specialist', name: 'Specialist', description: 'DCC helper',
      capabilities: { acp: 'supported' } };
    const routes = [];
    const searches = [];
    const mainSelections = [];
    await act(async () => {
      renderer = create(React.createElement(Sidebar, {
        agents: [specialist, main], mainAgentId: main.id, workbuddyLocalAgentIds: new Set(), agentId: main.id,
        sessions: [
          { id: 'parent-session', agent_id: main.id, updated_at: '2026-01-02T00:00:00Z', title: 'Parent session' },
          { id: 'child-session', agent_id: main.id, updated_at: '2026-01-03T00:00:00Z', title: 'Child session' },
        ], subagentSessionIds: new Set(['child-session']), sessionId: 'parent-session', query: '', locked: false, connected: true,
        workingAgentIds: new Set([main.id]), tools: null, onDesktopNavigate: (route) => routes.push(route),
        onSelectMainAgent: (agent) => mainSelections.push(agent), onSearch: (value) => searches.push(value),
        onAgent() {}, onSession() {}, onNew() {},
      }));
    });

    const primary = renderer.root.findByProps({ 'aria-label': '主 Agent' });
    const mainEntry = primary.findByProps({ 'data-main-agent': 'true' });
    const mainSessions = renderer.root.findByProps({ 'aria-label': '主 Agent 会话' });
    assert.equal(mainEntry.findByType('test-avatar').props.avatar, 'chat-avatar');
    assert.equal(mainEntry.findByType('test-avatar').props.working, true);
    assert.match(textContent(primary), /执行端切换/);
    assert.match(textContent(primary), /未提供/);
    assert.match(textContent(mainSessions), /Parent session/);
    assert.doesNotMatch(textContent(mainSessions), /Child session/);
    const switchButton = primary.findAll((node) => node.type === 'button' && textContent(node).includes('Specialist'))[0];
    assert.ok(switchButton);
    assert.match(textContent(primary), /独立会话/);
    await act(async () => switchButton.props.onClick());
    assert.deepEqual(mainSelections, [specialist]);

    await act(async () => renderer.root.findByProps({ 'aria-label': '搜索 Agent 或会话' }).props.onClick());
    const search = renderer.root.findByType('input');
    await act(async () => search.props.onChange({ target: { value: 'spec' } }));
    assert.deepEqual(searches, ['spec']);

    const routeButtons = renderer.root.findAll((node) => node.type === 'button'
      && ['DCC 工作区', '插件市场', '产物', '服务状态'].some((label) => textContent(node).includes(label)));
    await act(async () => routeButtons.forEach((button) => button.props.onClick()));
    assert.deepEqual(routes, ['dcc', 'plugins', 'artifacts', 'daemon']);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.IS_REACT_ACT_ENVIRONMENT = previous;
  }
});

test('offers the unstarted local WorkBuddy runtime as a direct setup action', async () => {
  const previous = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  let renderer;
  try {
    const Sidebar = await loadComponent('src/windows/main/cuemesh/WorkspaceSidebar.tsx', sidebarFixture);
    const main = { id: 'main', name: 'Main', capabilities: { acp: 'supported' } };
    const local = { id: 'workbuddy-acp', name: 'WorkBuddy', type: 'workbuddy', capabilities: { acp: 'supported' } };
    const selected = [];
    const runtime = { agent_id: local.id, entrypoints: { acp: { transport: 'workbuddy-http-acp', available: false } },
      runtime_contract: { id: 'workbuddy-http-acp', registered: true, execution: 'remote',
        capabilities: { prompt: true }, availability: { configured: true, can_submit: false } } };
    await act(async () => { renderer = create(React.createElement(Sidebar, {
      agents: [main, local], runtimes: [runtime], mainAgentId: main.id, workbuddyLocalAgentIds: new Set(),
      agentId: main.id, sessions: [], sessionId: '', query: '', locked: false, connected: true,
      workingAgentIds: new Set(), tools: null, onSearch() {}, onAgent: (agent) => selected.push(agent),
      onSession() {}, onNew() {},
    })); });
    const setup = renderer.root.findAllByType('button').find((item) => textContent(item).includes('启动并登录'));
    assert.ok(setup);
    assert.match(textContent(setup), /WorkBuddy.*本机 ACP/);
    await act(async () => setup.props.onClick());
    assert.deepEqual(selected, [local]);
    assert.equal(renderer.root.findByProps({ 'data-main-agent': 'true' }).props['aria-current'], true);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.IS_REACT_ACT_ENVIRONMENT = previous;
  }
});

test('attributes CueMesh services in gateway instance settings', async () => {
  const previous = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  let renderer;
  try {
    const Instances = await loadComponent('src/windows/main/cuemesh/Instances.tsx', instancesFixture);
    await act(async () => {
      renderer = create(React.createElement(Instances, {
        instances: [], activeId: undefined, connectingId: undefined, localAddress: 'http://127.0.0.1:7474',
        localRequiresToken: false, locked: false, onConnect() {}, onSave() {}, onRemove() {},
      }));
    });

    const attribution = renderer.root.findByProps({ 'aria-label': 'CueMesh 网关服务' });
    assert.match(textContent(attribution), /CueMesh 网关服务/);
    assert.match(textContent(attribution), /Agent 对话、工作区与 DCC 连接/);
    const mark = attribution.findByType('svg');
    assert.equal(mark.props.viewBox, '0 0 16 16');
    assert.equal(mark.props['aria-hidden'], true);
    assert.equal(mark.props.width, 30);
    assert.equal(attribution.findAllByType('img').length, 0);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.IS_REACT_ACT_ENVIRONMENT = previous;
  }
});
