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
  name: 'agent-overview',
  setup(builder) {
    builder.onResolve({ filter: /^react(?:\/jsx-runtime)?$/ }, (args) => ({
      path: pathToFileURL(require.resolve(args.path)).href,
      external: true,
    }));
    builder.onResolve({ filter: /^lucide-react$/ }, () => ({ path: 'icons', namespace: 'agent-overview' }));
    builder.onResolve({ filter: /^\.\/Avatar$/ }, () => ({ path: 'avatar', namespace: 'agent-overview' }));
    builder.onResolve({ filter: /^\.\/chatRequests$/ }, () => ({ path: 'chat', namespace: 'agent-overview' }));
    builder.onResolve({ filter: /^\.\/runtimeContract$/ }, () => ({ path: 'runtime', namespace: 'agent-overview' }));
    builder.onResolve({ filter: /\.css$/ }, () => ({ path: 'css', namespace: 'agent-overview' }));
    builder.onLoad({ filter: /.*/, namespace: 'agent-overview' }, ({ path }) => {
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

let componentPromise;
function loadComponent() {
  componentPromise ??= build({
    entryPoints: ['src/windows/main/cuemesh/AgentOverview.tsx'],
    bundle: true,
    platform: 'node',
    format: 'esm',
    write: false,
    plugins: [fixture],
    logLevel: 'silent',
  }).then(async (result) => {
    const module = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);
    return module.default;
  });
  return componentPromise;
}

function agentFixture(overrides = {}) {
  return {
    id: 'agent-a',
    type: 'claude',
    name: 'Lightbox 助手',
    provider: 'Claude',
    avatar: 'open-bot-avatar:chat',
    description: '负责 DCC 工具与发布流程。',
    instructions: 'Confirm the DCC target before changing files.',
    model: 'claude-sonnet',
    capabilities: { acp: 'supported' },
    ...overrides,
  };
}

function runtimeFixture() {
  return {
    agent_id: 'agent-a',
    entrypoints: { acp: { available: true, transport: 'acp' } },
    runtime_contract: {
      id: 'claude-code',
      kind: 'agent',
      registered: true,
      execution: 'native',
      capabilities: { prompt: true },
      availability: { command_available: true },
    },
  };
}

test('renders real identity and strictly attributed work while exposing actionable navigation', async () => {
  const previous = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const AgentOverview = await loadComponent();
  const actions = [];
  let renderer;
  try {
    const agent = agentFixture();
    const sessions = [
      { id: 'session-alpha', agent_id: agent.id, title: 'Alpha scene review', updated_at: '2026-11-30T10:00:00Z' },
      { id: 'session-beta', agent_id: agent.id, title: 'Beta package publish', updated_at: '2026-11-29T09:00:00Z' },
      { id: 'session-other', agent_id: 'agent-b', title: 'Other agent work', updated_at: '2026-11-28T09:00:00Z' },
    ];
    const runs = [
      { id: 'run-direct', agent_id: agent.id, session_id: 'session-alpha', status: 'running', kind: 'prompt',
        output: 'Rendered Alpha preview with the current scene context.' },
      { id: 'run-inferred', session_id: 'session-beta', status: 'queued', kind: 'prompt' },
      { id: 'run-other', agent_id: 'agent-b', session_id: 'session-other', status: 'completed' },
      { id: 'run-orphan', status: 'completed' },
      { id: 'run-conflict', agent_id: agent.id, session_id: 'session-other', status: 'completed' },
    ];
    const props = {
      agent,
      runtime: runtimeFixture(),
      sessions,
      runs,
      skills: { status: 'supported', items: [
        { id: 'dcc-cua', name: 'DCC-CUA', enabled: true, source: 'test', drift: false },
        { id: 'code-review', name: 'code-review', enabled: false, source: 'test', drift: false },
      ] },
      artifacts: [{
        agentId: agent.id,
        sessionId: 'session-alpha',
        createdAt: '2026-11-30T10:02:00Z',
        artifact: { id: 'artifact-1', filename: 'alpha-preview.png', path: 'G:/renders/alpha-preview.png' },
      }, {
        agentId: agent.id,
        sessionId: 'session-other',
        createdAt: '2026-11-30T10:03:00Z',
        artifact: { id: 'artifact-conflict', filename: 'other-agent.png', path: 'G:/renders/other-agent.png' },
      }],
      agentDirectory: [agent, {
        id: 'review-agent', type: 'claude', name: '视觉评审', provider: 'Claude', avatar: 'open-bot-avatar:review',
        description: null, instructions: null, model: null, capabilities: { acp: 'supported' },
      }],
      subagentSnapshots: [{
        sessionId: 'session-alpha',
        state: {
          proposal: null,
          parent: null,
          children: [{
            proposal_id: 'proposal-1', agent_id: 'review-agent', session_id: 'child-session', run_id: 'child-run',
            label: 'Alpha 视觉评审', status: 'running', effective_skill_ids: ['render-review'],
            pending_approvals: [{ approval_id: 'approval-1', session_id: 'child-session', run_id: 'child-run', expires_at: '2026-12-01T12:00:00Z' }],
            dcc_read_scope: { app: 'maya', instance_id: 'instance-1', gateway_id: 'gateway-1' },
          }],
        },
      }],
      dataStatus: { runtime: 'ready', sessions: 'ready', runs: 'ready', skills: 'ready', artifacts: 'ready' },
      onChat: (value) => actions.push(['chat', value.id]),
      onOpenSettings: (value) => actions.push(['settings', value.id]),
      onOpenWork: (target) => actions.push(['work', target.kind,
        target.kind === 'session' ? target.session.id
          : target.kind === 'run' ? target.run.id
            : target.kind === 'subagent' ? target.child.run_id : target.artifact.artifact.id]),
      onManageSkills: (value) => actions.push(['skills', value.id]),
      onClose: () => actions.push(['close']),
    };
    await act(async () => { renderer = create(React.createElement(AgentOverview, props)); });

    const rendered = textContent(renderer.root);
    assert.match(rendered, /Lightbox 助手/);
    assert.match(rendered, /负责 DCC 工具与发布流程/);
    assert.match(rendered, /claude-sonnet/);
    assert.doesNotMatch(rendered, /Beta package publish/, 'the overview must not become a task list');
    assert.match(rendered, /工作任务管理|任务概况/);
    assert.match(rendered, /管理工作/);
    assert.match(rendered, /Rendered Alpha preview/);
    assert.match(rendered, /alpha-preview.png/);
    assert.doesNotMatch(rendered, /other-agent.png/);
    assert.doesNotMatch(rendered, /Other agent work/);
    assert.match(rendered, /2 个任务正在进行/);
    assert.match(rendered, /任务中的 Subagent/);
    assert.match(rendered, /Alpha 视觉评审/);
    assert.match(rendered, /Skills 1/);
    assert.match(rendered, /3 条运行记录缺少可验证的 Agent 归属/);
    assert.equal(renderer.root.findByProps({ 'aria-label': 'Agent Skills' }).props['aria-label'], 'Agent Skills');
    assert.equal(renderer.root.findAll((node) => node.type === 'test-avatar').length, 2,
      'the main Agent and task-scoped Subagent keep their provided identities');
    assert.equal(renderer.root.findAllByType('img').length, 0, 'the overview must not introduce opaque icon art');

    await act(async () => renderer.root.findByProps({ 'aria-label': '打开对话' }).props.onClick());
    await act(async () => renderer.root.findByProps({ 'aria-label': '打开当前 Agent 设置' }).props.onClick());
    await act(async () => renderer.root.findByProps({ 'aria-label': '管理 Agent Skills' }).props.onClick());
    await act(async () => renderer.root.findByProps({ 'aria-label': '关闭 Agent 概览' }).props.onClick());
    assert.deepEqual(actions, [
      ['chat', 'agent-a'],
      ['settings', 'agent-a'],
      ['skills', 'agent-a'],
      ['close'],
    ]);

    const subagentButton = renderer.root.findAll((node) => node.type === 'button'
      && typeof node.props['aria-label'] === 'string'
      && node.props['aria-label'].startsWith('打开 Subagent 视觉评审'))[0];
    await act(async () => subagentButton.props.onClick());
    assert.deepEqual(actions.at(-1), ['work', 'subagent', 'child-run']);

    await act(async () => renderer.root.findByProps({ 'aria-label': '打开产物 alpha-preview.png' }).props.onClick());
    assert.deepEqual(actions.at(-1), ['work', 'artifact', 'artifact-1']);

    const viewAll = renderer.root.findAll((node) => node.type === 'button'
      && textContent(node).includes('管理工作'))[0];
    await act(async () => viewAll.props.onClick());
    const dialog = renderer.root.findByProps({ role: 'dialog' });
    assert.ok(dialog.props['aria-modal']);
    assert.ok(renderer.root.findByProps({ 'aria-label': '关闭工作列表' }));

    await act(async () => renderer.root.findByProps({ 'aria-label': '搜索工作' }).props.onChange({ currentTarget: { value: 'alpha' } }));
    assert.match(textContent(renderer.root.findByProps({ role: 'dialog' })), /Alpha scene review/);
    assert.doesNotMatch(textContent(renderer.root.findByProps({ role: 'dialog' })), /Beta package publish/);

    await act(async () => renderer.root.findByProps({ 'aria-label': '打开工作 Alpha scene review' }).props.onClick());
    assert.deepEqual(actions.at(-1), ['work', 'session', 'session-alpha']);
    assert.equal(renderer.root.findAllByProps({ role: 'dialog' }).length, 0);

    const viewAllAgain = () => renderer.root.findAll((node) => node.type === 'button'
      && textContent(node).includes('管理工作'))[0];
    await act(async () => viewAllAgain().props.onClick());
    await act(async () => renderer.root.findByProps({ role: 'dialog' }).props.onKeyDown({ key: 'Escape', preventDefault() {} }));
    assert.equal(renderer.root.findAllByProps({ role: 'dialog' }).length, 0, 'Escape must close the work dialog');
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.IS_REACT_ACT_ENVIRONMENT = previous;
  }
});

test('uses explicit unknown and empty states instead of inventing runtime or work data', async () => {
  const previous = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const AgentOverview = await loadComponent();
  let renderer;
  try {
    await act(async () => {
      renderer = create(React.createElement(AgentOverview, {
        agent: agentFixture({ description: null, instructions: null, model: null }),
        onChat() {},
        onOpenSettings() {},
        onOpenWork() {},
        onManageSkills() {},
      }));
    });
    const rendered = textContent(renderer.root);
    assert.match(rendered, /未提供 Agent 指令/);
    assert.match(rendered, /运行状态尚未读取/);
    assert.match(rendered, /尚未读取 Skills 列表/);
    assert.doesNotMatch(rendered, /claude-sonnet/);
    assert.match(rendered, /未读取/);
    assert.equal(renderer.root.findAll((node) => node.type === 'button'
      && textContent(node).includes('查看全部')).length, 0, 'an empty work list must not expose an inert action');
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.IS_REACT_ACT_ENVIRONMENT = previous;
  }
});

test('attributes Subagent children by the owned snapshot session rather than state.parent', async () => {
  const previous = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const AgentOverview = await loadComponent();
  const opened = [];
  let renderer;
  try {
    const agent = agentFixture();
    await act(async () => {
      renderer = create(React.createElement(AgentOverview, {
        agent,
        sessions: [
          { id: 'main-session', agent_id: agent.id, title: 'Main work', updated_at: '2026-11-30T10:00:00Z' },
          { id: 'other-session', agent_id: 'agent-b', title: 'Other work', updated_at: '2026-11-30T09:00:00Z' },
        ],
        runs: [],
        dataStatus: { runs: 'ready', sessions: 'ready' },
        agentDirectory: [{ ...agent, id: 'worker', name: 'Worker' }],
        subagentSnapshots: [
          {
            sessionId: 'main-session',
            state: {
              proposal: null,
              parent: { session_id: 'child-parent-pointer', proposal_id: 'proposal-main' },
              children: [{
                proposal_id: 'proposal-main', agent_id: 'worker', session_id: 'child-main', run_id: 'run-main',
                label: 'Snapshot scoped task', status: 'running',
              }],
            },
          },
          {
            sessionId: 'other-session',
            state: {
              proposal: null,
              parent: null,
              children: [{
                proposal_id: 'proposal-other', agent_id: 'worker', session_id: 'child-other', run_id: 'run-other',
                label: 'Unattributed task', status: 'running',
              }],
            },
          },
        ],
        onChat() {},
        onOpenSettings() {},
        onOpenWork: (target) => opened.push(target),
        onManageSkills() {},
      }));
    });

    const rendered = textContent(renderer.root);
    assert.match(rendered, /Snapshot scoped task/);
    assert.doesNotMatch(rendered, /Unattributed task/);
    const task = renderer.root.findAll((node) => node.type === 'button'
      && node.props['aria-label'] === '打开 Subagent Worker，Snapshot scoped task')[0];
    await act(async () => task.props.onClick());
    assert.equal(opened[0].kind, 'subagent');
    assert.equal(opened[0].parentSessionId, 'main-session');
    assert.equal(opened[0].child.run_id, 'run-main');
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.IS_REACT_ACT_ENVIRONMENT = previous;
  }
});
