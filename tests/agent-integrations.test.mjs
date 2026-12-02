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

const fixture = {
  name: 'agent-integrations',
  setup(builder) {
    builder.onResolve({ filter: /^react(?:\/jsx-runtime)?$/ }, (args) => ({
      path: pathToFileURL(require.resolve(args.path)).href,
      external: true,
    }));
    builder.onResolve({ filter: /^lucide-react$/ }, () => ({ path: 'icons', namespace: 'agent-integrations' }));
    builder.onResolve({ filter: /^\.\/Avatar$/ }, () => ({ path: 'avatar', namespace: 'agent-integrations' }));
    builder.onResolve({ filter: /^\.\/chatRequests$/ }, () => ({ path: 'chat', namespace: 'agent-integrations' }));
    builder.onResolve({ filter: /^\.\/runtimeContract$/ }, () => ({ path: 'runtime', namespace: 'agent-integrations' }));
    builder.onResolve({ filter: /\.css$/ }, () => ({ path: 'css', namespace: 'agent-integrations' }));
    builder.onLoad({ filter: /.*/, namespace: 'agent-integrations' }, ({ path }) => {
      const iconNames = [
        'ChevronRight', 'CircleAlert', 'CircleCheck', 'CircleDashed', 'CircleX', 'Clock3',
        'FolderKanban', 'ListChecks', 'LoaderCircle', 'MessageSquareText', 'Search', 'Settings2',
        'SlidersHorizontal', 'Sparkles', 'UserRound', 'X',
      ];
      const sources = {
        icons: `import React from 'react';
          const make = (name) => (props) => React.createElement('i', { ...props, 'data-icon': name });
          export const ${iconNames.map((name) => `${name}=make('${name}')`).join(',')};`,
        avatar: `import React from 'react';
          export default function Avatar(props) { return React.createElement('test-avatar', props); }`,
        chat: `export function supportsCueMeshConversation(agent, runtime) {
          return agent.capabilities?.acp === 'supported' && runtime?.entrypoints?.acp?.available !== false;
        }`,
        runtime: `export function resolveRuntimeProvider(runtime) {
          return runtime?.runtime_contract ?? runtime?.runtime_provider;
        }`,
        css: '',
      };
      return { contents: sources[path], loader: 'js' };
    });
  },
};

const modulePromises = new Map();
function loadModule(entryPoint) {
  if (!modulePromises.has(entryPoint)) {
    modulePromises.set(entryPoint, build({
      entryPoints: [entryPoint],
      bundle: true,
      platform: 'node',
      format: 'esm',
      write: false,
      plugins: [fixture],
      logLevel: 'silent',
    }).then(async (result) => {
      const source = result.outputFiles[0].text;
      return import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
    }));
  }
  return modulePromises.get(entryPoint);
}

function channelsFixture() {
  return [
    {
      id: 'lark-primary',
      type: 'feishu',
      status: { configured: true, connected: true, transport: 'websocket' },
    },
    {
      id: 'workspace-webhook',
      type: 'webhook',
      status: { configured: true, connected: false, transport: 'https' },
    },
  ];
}

function agentFixture() {
  return {
    id: 'agent-a',
    type: 'claude',
    name: 'Lightbox 助手',
    provider: 'Claude',
    avatar: 'open-bot-avatar:chat',
    description: '负责 DCC 工具与发布流程。',
    instructions: null,
    model: 'claude-sonnet',
    capabilities: { acp: 'supported' },
  };
}

async function render(element) {
  let renderer;
  await act(async () => { renderer = create(element); });
  return renderer;
}

test('renders real gateway channels without presenting them as Agent bindings', async () => {
  const previous = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const { default: AgentIntegrations } = await loadModule('src/windows/main/cuemesh/AgentIntegrations.tsx');
  const actions = [];
  let renderer;
  try {
    renderer = await render(React.createElement(AgentIntegrations, {
      agentId: 'agent-a',
      state: 'ready',
      channels: channelsFixture(),
      onManageConnections: () => actions.push('manage'),
    }));

    const rendered = textContent(renderer.root);
    assert.match(rendered, /网关范围/);
    assert.match(rendered, /频道状态不等于 Agent 绑定/);
    assert.match(rendered, /未提供 Agent 归属、身份授权或二维码\/深链契约/);
    assert.match(rendered, /lark-primary/);
    assert.match(rendered, /feishu · websocket/);
    assert.match(rendered, /workspace-webhook/);
    assert.match(rendered, /已连接/);
    assert.match(rendered, /已配置/);
    assert.doesNotMatch(rendered, /已绑定/);
    assert.doesNotMatch(rendered, /扫码安装/);
    assert.equal(renderer.root.findAllByType('img').length, 0, 'provider placeholders must not introduce logo cards');

    await act(async () => renderer.root.findByProps({ 'aria-label': '管理网关连接' }).props.onClick());
    assert.deepEqual(actions, ['manage']);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.IS_REACT_ACT_ENVIRONMENT = previous;
  }
});

test('keeps empty, unreadable and unsupported states explicit', async () => {
  const previous = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const { default: AgentIntegrations } = await loadModule('src/windows/main/cuemesh/AgentIntegrations.tsx');
  let renderer;
  try {
    renderer = await render(React.createElement(AgentIntegrations, { agentId: 'agent-a' }));
    assert.match(textContent(renderer.root), /尚未接入网关频道数据/);
    assert.equal(renderer.root.findByProps({ 'aria-label': '管理网关连接' }).props.disabled, true,
      'management navigation must stay disabled until the host supplies a real action');

    await act(async () => renderer.update(React.createElement(AgentIntegrations, {
      agentId: 'agent-a', state: 'ready', channels: [],
    })));
    assert.match(textContent(renderer.root), /网关未报告频道/);
    assert.doesNotMatch(textContent(renderer.root), /feishu|企业微信|微信/);

    await act(async () => renderer.update(React.createElement(AgentIntegrations, {
      agentId: 'agent-a', state: 'unavailable',
    })));
    assert.match(textContent(renderer.root), /Agent 级集成契约尚不可用/);

    await act(async () => renderer.update(React.createElement(AgentIntegrations, {
      agentId: 'agent-a', state: 'error', error: 'gateway request failed',
    })));
    const alert = renderer.root.findByProps({ role: 'alert' });
    assert.match(textContent(alert), /无法读取网关频道/);
    assert.match(textContent(alert), /gateway request failed/);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.IS_REACT_ACT_ENVIRONMENT = previous;
  }
});

test('exposes the integration tab from Agent overview with isolated tab semantics', async () => {
  const previous = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const { default: AgentOverview } = await loadModule('src/windows/main/cuemesh/AgentOverview.tsx');
  const actions = [];
  let renderer;
  try {
    renderer = await render(React.createElement(AgentOverview, {
      agent: agentFixture(),
      integrations: { state: 'ready', channels: channelsFixture() },
      onChat() {},
      onOpenSettings() {},
      onOpenWork() {},
      onManageSkills() {},
      onManageConnections: () => actions.push('manage'),
    }));

    const overviewTab = renderer.root.findByProps({ role: 'tab', 'aria-selected': true });
    assert.equal(textContent(overviewTab), '概览');
    assert.doesNotMatch(textContent(renderer.root), /网关范围/);

    const tabList = renderer.root.findByProps({ role: 'tablist' });
    await act(async () => tabList.props.onKeyDown({
      key: 'End',
      preventDefault() {},
      currentTarget: { querySelector: () => null },
    }));
    assert.match(textContent(renderer.root), /频道状态不等于 Agent 绑定/);
    const integrationTab = renderer.root.findByProps({ role: 'tab', 'aria-selected': true });
    assert.match(textContent(integrationTab), /集成/);

    await act(async () => renderer.root.findByProps({ 'aria-label': '管理网关连接' }).props.onClick());
    assert.deepEqual(actions, ['manage']);

    await act(async () => renderer.root.findByProps({ role: 'tab', 'aria-selected': false }).props.onClick());
    assert.doesNotMatch(textContent(renderer.root), /频道状态不等于 Agent 绑定/);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.IS_REACT_ACT_ENVIRONMENT = previous;
  }
});
