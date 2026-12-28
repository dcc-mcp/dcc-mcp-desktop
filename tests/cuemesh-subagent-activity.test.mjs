import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import React, { act } from 'react';
import { create } from 'react-test-renderer';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);
const fixture = {
  name: 'subagent-activity-fixture',
  setup(builder) {
    builder.onResolve({ filter: /^react(?:\/jsx-runtime)?$/ }, (args) => ({
      path: pathToFileURL(require.resolve(args.path)).href,
      external: true,
    }));
    builder.onResolve({ filter: /^\.\/Avatar$/ }, () => ({ path: 'avatar', namespace: 'fixture' }));
    builder.onLoad({ filter: /^avatar$/, namespace: 'fixture' }, () => ({
      loader: 'js',
      contents: `import React from 'react';
        export default function Avatar({ avatar, working }) {
          return React.createElement('span', {
            'data-testid': 'subagent-avatar',
            'data-avatar': avatar ?? '',
            'data-working': working ? 'true' : 'false',
          });
        }`,
    }));
  },
};

let componentPromise;
function loadComponent() {
  componentPromise ??= build({
    entryPoints: ['src/windows/main/cuemesh/SubagentActivity.tsx'],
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

function textContent(node) {
  if (node == null) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  return (node.children ?? []).map(textContent).join('');
}

test('renders actual child sessions with accurate state and separates navigation from actions', async () => {
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const SubagentActivity = await loadComponent();
  const opened = [];
  const cancelled = [];
  let renderer;
  try {
    const props = {
      state: {
        proposal: null,
        parent: null,
        children: [
          { proposal_id: 'proposal', agent_id: 'research', session_id: 'child-session-running', run_id: 'run-1', label: '研究', status: 'running', effective_skill_ids: ['scene-analysis'] },
          { proposal_id: 'proposal', agent_id: 'review', session_id: 'child-session-done', run_id: 'run-2', label: '评审', status: 'completed' },
          { proposal_id: 'proposal', agent_id: 'research', session_id: 'child-session-waiting', run_id: 'run-3', label: '补充研究', status: 'awaiting_input' },
        ],
      },
      agents: [
        { id: 'research', name: '研究 Agent', avatar: 'research-avatar' },
        { id: 'review', name: '评审 Agent', avatar: 'review-avatar' },
      ],
      locked: true,
      navigationLocked: false,
      onOpenSession: (id) => opened.push(id),
      resultSessionIds: new Set(['child-session-running']),
      onStartProposal() {},
      onCancelRun: (id) => cancelled.push(id),
    };
    await act(async () => { renderer = create(React.createElement(SubagentActivity, props)); });

    const activity = renderer.root.findByProps({ 'aria-label': '子 Agent 活动' });
    const avatars = activity.findAllByProps({ 'data-testid': 'subagent-avatar' });
    assert.deepEqual(avatars.map((node) => node.props['data-working']), ['true', 'false', 'false']);
    assert.deepEqual(avatars.map((node) => node.props['data-avatar']), ['research-avatar', 'review-avatar', 'research-avatar']);
    assert.match(textContent(activity), /研究 Agent/);
    assert.match(textContent(activity), /运行中/);
    assert.match(textContent(activity), /子会话有后续结果/);
    assert.match(textContent(activity), /技能指导：scene-analysis/);
    assert.match(textContent(activity), /DCC：未授权只读范围/);
    assert.match(textContent(activity), /已完成/);
    assert.match(textContent(activity), /awaiting_input/);
    const taskList = activity.findByProps({ 'aria-label': '子任务' });
    assert.equal(taskList.props.open, true);
    await act(async () => taskList.props.onToggle({ currentTarget: { open: false } }));
    assert.equal(activity.findByProps({ 'aria-label': '子任务' }).props.open, false);

    const openButtons = renderer.root.findAll((node) => node.type === 'button'
      && typeof node.props['aria-label'] === 'string'
      && node.props['aria-label'].startsWith('打开 研究 Agent'));
    assert.equal(openButtons.length, 2);
    assert.equal(new Set(openButtons.map((button) => button.props['aria-label'])).size, 2);
    const open = openButtons[0];
    const stop = renderer.root.findAll((node) => node.type === 'button'
      && typeof node.props['aria-label'] === 'string'
      && node.props['aria-label'].startsWith('停止 研究 Agent'))[0];
    assert.equal(open.props.disabled, false, 'action locks must not block navigation');
    assert.equal(stop.props.disabled, true);
    await act(async () => open.props.onClick());
    assert.deepEqual(opened, ['child-session-running']);
    assert.deepEqual(cancelled, []);

    await act(async () => renderer.update(React.createElement(SubagentActivity, { ...props, navigationLocked: true, locked: false })));
    assert.equal(renderer.root.findAll((node) => node.type === 'button'
      && typeof node.props['aria-label'] === 'string'
      && node.props['aria-label'].startsWith('打开 研究 Agent'))[0].props.disabled, true);
    assert.equal(renderer.root.findAll((node) => node.type === 'button'
      && typeof node.props['aria-label'] === 'string'
      && node.props['aria-label'].startsWith('停止 研究 Agent'))[0].props.disabled, false);
    const actionButtons = renderer.root.findAll((node) => node.type === 'button');
    assert.ok(actionButtons.every((button) => button.props.type === 'button'));
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('shows only live approvals for the child session and opens it for the explicit decision', async () => {
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const SubagentActivity = await loadComponent();
  const opened = [];
  const cancelled = [];
  let renderer;
  try {
    const liveApproval = {
      approval_id: 'approval-follow-up',
      session_id: 'child-live',
      run_id: 'follow-up-run',
      expires_at: '2999-01-01T00:00:00Z',
    };
    const props = {
      state: {
        proposal: null,
        parent: null,
        pending_approvals: [],
        children: [
          { proposal_id: 'proposal', agent_id: 'review', session_id: 'child-live', run_id: 'initial-run', label: '视觉评审', status: 'completed', pending_approvals: [liveApproval] },
          { proposal_id: 'proposal', agent_id: 'review', session_id: 'child-expired', run_id: 'expired-initial', label: '过期任务', status: 'running', pending_approvals: [{ ...liveApproval, approval_id: 'expired', session_id: 'child-expired', expires_at: '2000-01-01T00:00:00Z' }] },
          { proposal_id: 'proposal', agent_id: 'review', session_id: 'child-foreign', run_id: 'foreign-initial', label: '其他会话', status: 'running', pending_approvals: [null, 'invalid', { approval_id: 'missing-fields' }, { ...liveApproval, approval_id: 'foreign', session_id: 'another-session' }] },
          { proposal_id: 'proposal', agent_id: 'review', session_id: 'child-malformed', run_id: 'malformed-initial', label: '异常数据', status: 'running', pending_approvals: { not: 'an array' } },
        ],
      },
      agents: [{ id: 'review', name: '评审 Agent', avatar: null }],
      locked: false,
      navigationLocked: false,
      onOpenSession: (id) => opened.push(id),
      onStartProposal() {},
      onCancelRun: (id) => cancelled.push(id),
    };
    await act(async () => { renderer = create(React.createElement(SubagentActivity, props)); });
    const badges = renderer.root.findAllByProps({ 'data-testid': 'subagent-pending-approval' });
    assert.equal(badges.length, 1, 'expired, foreign-session, and malformed approvals must stay hidden');
    assert.match(textContent(badges[0]), /等待审批/);
    assert.match(badges[0].props.title, /follow-up-run/);
    const open = renderer.root.findAll((node) => node.type === 'button'
      && typeof node.props['aria-label'] === 'string'
      && node.props['aria-label'].startsWith('打开 评审 Agent（视觉评审）'))[0];
    assert.match(open.props['aria-label'], /1 个请求等待审批/);
    await act(async () => open.props.onClick());
    assert.deepEqual(opened, ['child-live']);
    assert.deepEqual(cancelled, []);

    await act(async () => renderer.update(React.createElement(SubagentActivity, {
      ...props,
      state: {
        ...props.state,
        children: [{ ...props.state.children[0], pending_approvals: [] }],
      },
    })));
    assert.equal(renderer.root.findAllByProps({ 'data-testid': 'subagent-pending-approval' }).length, 0,
      'a resolved, expired, or finished waiter disappears on the next scoped snapshot');
    assert.match(textContent(renderer.root.findByProps({ 'aria-label': '子 Agent 活动' })), /已完成/,
      'the approval hint must not fabricate a new child status');
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('expires a waiting approval without another network refresh', async (context) => {
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const SubagentActivity = await loadComponent();
  let renderer;
  try {
    // Preserve both deadlines even when other Windows test workers delay React's first render.
    context.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.UTC(2026, 0, 1) });
    const props = {
      state: {
        proposal: null,
        parent: null,
        children: [{
          proposal_id: 'proposal', agent_id: 'review', session_id: 'child-live', run_id: 'initial-run',
          label: '视觉评审', status: 'running',
          pending_approvals: [
            {
              approval_id: 'approval-short-lived', session_id: 'child-live', run_id: 'short-follow-up',
              expires_at: new Date(Date.now() + 25).toISOString(),
            },
            {
              approval_id: 'approval-long-lived', session_id: 'child-live', run_id: 'long-follow-up',
              expires_at: new Date(Date.now() + 300).toISOString(),
            },
          ],
        }],
      },
      agents: [{ id: 'review', name: '评审 Agent', avatar: null }],
      locked: false,
      navigationLocked: false,
      onOpenSession() {},
      onStartProposal() {},
      onCancelRun() {},
    };
    await act(async () => { renderer = create(React.createElement(SubagentActivity, props)); });
    let badge = renderer.root.findByProps({ 'data-testid': 'subagent-pending-approval' });
    assert.match(textContent(badge), /等待审批 · 2/);
    await act(async () => { context.mock.timers.tick(25); });
    badge = renderer.root.findByProps({ 'data-testid': 'subagent-pending-approval' });
    assert.match(textContent(badge), /^等待审批$/,
      'the nearest expiry must recompute the count without waiting for another network refresh');
    assert.match(badge.props.title, /long-follow-up/);
    assert.doesNotMatch(badge.props.title, /short-follow-up/);
    await act(async () => { context.mock.timers.tick(275); });
    assert.equal(renderer.root.findAllByProps({ 'data-testid': 'subagent-pending-approval' }).length, 0,
      'the component clock must remove an expired approval even when the network request stays pending');
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('ignores an expired approval received after the activity sat idle', async () => {
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const SubagentActivity = await loadComponent();
  let renderer;
  try {
    const props = {
      state: { proposal: null, parent: null, children: [] },
      agents: [{ id: 'review', name: '评审 Agent', avatar: null }],
      locked: false,
      navigationLocked: false,
      onOpenSession() {},
      onStartProposal() {},
      onCancelRun() {},
    };
    const expiresAt = new Date(Date.now() + 40).toISOString();
    await act(async () => { renderer = create(React.createElement(SubagentActivity, props)); });
    assert.equal(renderer.toJSON(), null);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 80)); });
    await act(async () => renderer.update(React.createElement(SubagentActivity, {
      ...props,
      state: {
        proposal: null,
        parent: null,
        children: [{
          proposal_id: 'proposal', agent_id: 'review', session_id: 'child-live', run_id: 'initial-run',
          label: '视觉评审', status: 'running',
          pending_approvals: [{
            approval_id: 'already-expired', session_id: 'child-live', run_id: 'follow-up-run', expires_at: expiresAt,
          }],
        }],
      },
    })));
    assert.equal(renderer.root.findAllByProps({ 'data-testid': 'subagent-pending-approval' }).length, 0,
      'validity must use the current render clock instead of the stale mount-time clock');
    assert.match(textContent(renderer.root.findByProps({ 'aria-label': '子 Agent 活动' })), /运行中/);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('shows an unstarted proposal and returns to the parent session', async () => {
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const SubagentActivity = await loadComponent();
  const opened = [];
  const started = [];
  const cancelled = [];
  let renderer;
  try {
    const readScope = {
      app: 'maya',
      instance_id: '12345678-90ab-4cde-8f01-234567890abc',
      gateway_id: 'cuemesh-gateway-opaque-id',
    };
    const props = {
      state: {
        proposal: {
          id: 'proposal-42',
          children: [{ agent_id: 'review', label: '视觉评审', task: '检查灯光与构图', instructions: '只报告阻塞问题', skill_ids: ['render-review'] }],
        },
        children: [{ proposal_id: 'proposal-42', agent_id: 'review', session_id: 'child-session', run_id: 'run-child', label: '视觉评审', status: 'running', dcc_read_scope: readScope }],
        parent: { session_id: 'parent-session', proposal_id: 'proposal-42', dcc_read_scope: readScope },
      },
      agents: [{ id: 'review', name: '评审 Agent', avatar: null }],
      locked: false,
      proposalLocked: false,
      navigationLocked: false,
      onOpenSession: (id) => opened.push(id),
      onStartProposal: (id) => started.push(id),
      onCancelRun: (id) => cancelled.push(id),
    };
    await act(async () => { renderer = create(React.createElement(SubagentActivity, props)); });
    const activity = renderer.root.findByProps({ 'aria-label': '子 Agent 活动' });
    assert.match(textContent(activity), /检查灯光与构图/);
    assert.match(textContent(activity), /未自动启动/);
    assert.match(textContent(activity), /DCC 只读：maya · 实例 12345678-90ab-4cde-8f01-234567890abc · 网关 cuemesh-gateway-opaque-id/);
    assert.match(textContent(activity), /写操作仍需返回父会话审批/);
    const actualSessionButtons = activity.findAll((node) => node.type === 'button'
      && typeof node.props['aria-label'] === 'string'
      && node.props['aria-label'].startsWith('打开 '));
    assert.equal(actualSessionButtons.length, 1, 'proposal suggestions must not be presented as actual sessions');
    assert.match(actualSessionButtons[0].props['aria-label'], /child-session/);

    await act(async () => renderer.root.findByProps({ 'aria-label': '返回上级会话' }).props.onClick());
    assert.deepEqual(opened, ['parent-session']);
    await act(async () => renderer.root.findByProps({ 'aria-label': '启动子任务方案' }).props.onClick());
    assert.deepEqual(started, ['proposal-42']);

    await act(async () => renderer.update(React.createElement(SubagentActivity, { ...props, proposalLocked: true })));
    assert.equal(renderer.root.findByProps({ 'aria-label': '启动子任务方案' }).props.disabled, true);
    assert.equal(renderer.root.findByProps({ 'aria-label': '返回上级会话' }).props.disabled, false);
    const cancel = renderer.root.findAll((node) => node.type === 'button'
      && typeof node.props['aria-label'] === 'string'
      && node.props['aria-label'].startsWith('停止 评审 Agent'))[0];
    assert.equal(cancel.props.disabled, false);
    await act(async () => cancel.props.onClick());
    assert.deepEqual(cancelled, ['run-child']);

    await act(async () => renderer.update(React.createElement(SubagentActivity, { ...props, locked: true, proposalLocked: true })));
    assert.equal(renderer.root.findAll((node) => node.type === 'button'
      && typeof node.props['aria-label'] === 'string'
      && node.props['aria-label'].startsWith('停止 评审 Agent'))[0].props.disabled, true);
    assert.equal(renderer.root.findByProps({ 'aria-label': '返回上级会话' }).props.disabled, false);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('stays silent when the backend has no activity and surfaces refresh errors', async () => {
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const SubagentActivity = await loadComponent();
  let renderer;
  try {
    const props = {
      state: { proposal: null, children: [], parent: null },
      agents: [],
      loading: true,
      locked: false,
      proposalLocked: false,
      navigationLocked: false,
      onOpenSession() {},
      onStartProposal() {},
      onCancelRun() {},
    };
    await act(async () => { renderer = create(React.createElement(SubagentActivity, props)); });
    assert.equal(renderer.toJSON(), null, 'empty loading activity must not reserve UI');
    await act(async () => renderer.update(React.createElement(SubagentActivity, { ...props, loading: false, error: '刷新失败' })));
    assert.equal(renderer.root.findByProps({ role: 'alert' }).children.join(''), '刷新失败');
    await act(async () => renderer.update(React.createElement(SubagentActivity, { ...props, loading: false, error: null })));
    assert.equal(renderer.toJSON(), null);
    await act(async () => renderer.update(React.createElement(SubagentActivity, {
      ...props,
      loading: false,
      state: { proposal: { id: 'empty-proposal', children: [] }, children: [], parent: null },
    })));
    assert.equal(renderer.toJSON(), null, 'an empty proposal must not reserve UI');
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('compact mode renders selected real children with scoped state and no automatic actions', async () => {
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const SubagentActivity = await loadComponent();
  const opened = [];
  const cancelled = [];
  let renderer;
  try {
    const approval = {
      approval_id: 'compact-approval',
      session_id: 'child-running',
      run_id: 'run-running',
      expires_at: '2999-01-01T00:00:00Z',
    };
    const props = {
      compact: true,
      selectedSessionId: 'child-running',
      state: {
        proposal: {
          id: 'proposal',
          children: [{
            agent_id: 'review', label: '未启动建议', task: '这个方案不是实际子会话',
            instructions: '', skill_ids: [],
          }],
        },
        parent: null,
        children: [
          {
            proposal_id: 'proposal', agent_id: 'research', session_id: 'child-running',
            run_id: 'run-running', label: '建模研究', status: 'running',
            pending_approvals: [approval],
          },
          {
            proposal_id: 'proposal', agent_id: 'review', session_id: 'child-completed',
            run_id: 'run-completed', label: '视觉评审', status: 'completed',
          },
        ],
      },
      agents: [
        { id: 'research', name: '研究 Agent', avatar: 'research-transparent' },
        { id: 'review', name: '评审 Agent', avatar: 'review-transparent' },
      ],
      locked: false,
      navigationLocked: false,
      onOpenSession: (id) => opened.push(id),
      onStartProposal() {},
      onCancelRun: (id) => cancelled.push(id),
    };

    await act(async () => { renderer = create(React.createElement(SubagentActivity, props)); });

    assert.deepEqual(opened, [], 'rendering must not navigate');
    assert.deepEqual(cancelled, [], 'rendering must not cancel');
    const activity = renderer.root.findByProps({ 'data-testid': 'compact-subagent-list' }).parent.parent;
    const selectedRows = activity.findAll((node) => node.type === 'li'
      && node.props['data-selected'] === 'true');
    assert.equal(selectedRows.length, 1);
    assert.equal(selectedRows[0].props['data-session-id'], 'child-running');
    assert.match(textContent(selectedRows[0]), /研究 Agent/);
    assert.match(textContent(selectedRows[0]), /建模研究/);
    assert.match(textContent(selectedRows[0]), /运行中/);
    assert.match(textContent(selectedRows[0]), /等待审批/);
    assert.doesNotMatch(textContent(activity), /这个方案不是实际子会话/);

    const selectedOpen = selectedRows[0].find((node) => node.type === 'button'
      && node.props['aria-current'] === 'page');
    assert.match(selectedOpen.props['aria-label'], /当前选中/);
    assert.equal(selectedOpen.props.disabled, false);
    const avatars = activity.findAllByProps({ 'data-testid': 'subagent-avatar' });
    assert.deepEqual(avatars.map((node) => node.props['data-avatar']),
      ['research-transparent', 'review-transparent']);
    assert.match(textContent(activity), /已完成/);
    assert.match(textContent(activity), /1 个待审批/);

    const details = activity.findByProps({ 'aria-label': '子智能体列表' });
    assert.equal(details.props.open, true);
    await act(async () => details.props.onToggle({ currentTarget: { open: false } }));
    assert.equal(activity.findByProps({ 'aria-label': '子智能体列表' }).props.open, false);
    assert.deepEqual(opened, [], 'expanding or collapsing must not open a session');
    assert.deepEqual(cancelled, [], 'expanding or collapsing must not cancel a run');

    await act(async () => selectedOpen.props.onClick());
    assert.deepEqual(opened, ['child-running']);
    const stop = renderer.root.findAll((node) => node.type === 'button'
      && typeof node.props['aria-label'] === 'string'
      && node.props['aria-label'].startsWith('停止 研究 Agent'))[0];
    await act(async () => stop.props.onClick());
    assert.deepEqual(cancelled, ['run-running']);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('compact mode keeps navigation and cancellation locks independent', async () => {
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const SubagentActivity = await loadComponent();
  let renderer;
  try {
    const props = {
      compact: true,
      state: {
        proposal: null,
        parent: null,
        children: [{
          proposal_id: 'proposal', agent_id: 'research', session_id: 'child-running',
          run_id: 'run-running', label: '研究', status: 'running',
        }],
      },
      agents: [{ id: 'research', name: '研究 Agent', avatar: null }],
      loading: true,
      locked: false,
      navigationLocked: true,
      onOpenSession() {},
      onStartProposal() {},
      onCancelRun() {},
    };

    await act(async () => { renderer = create(React.createElement(SubagentActivity, props)); });
    const activity = renderer.root.findByProps({ 'aria-label': '子 Agent 活动' });
    assert.equal(activity.props['aria-busy'], true);
    const open = renderer.root.findAll((node) => node.type === 'button'
      && typeof node.props['aria-label'] === 'string'
      && node.props['aria-label'].startsWith('打开 研究 Agent'))[0];
    const stop = renderer.root.findAll((node) => node.type === 'button'
      && typeof node.props['aria-label'] === 'string'
      && node.props['aria-label'].startsWith('停止 研究 Agent'))[0];
    assert.equal(open.props.disabled, true);
    assert.equal(stop.props.disabled, false);

    await act(async () => renderer.update(React.createElement(SubagentActivity, {
      ...props,
      loading: false,
      locked: true,
      navigationLocked: false,
    })));
    assert.equal(renderer.root.findAll((node) => node.type === 'button'
      && typeof node.props['aria-label'] === 'string'
      && node.props['aria-label'].startsWith('打开 研究 Agent'))[0].props.disabled, false);
    assert.equal(renderer.root.findAll((node) => node.type === 'button'
      && typeof node.props['aria-label'] === 'string'
      && node.props['aria-label'].startsWith('停止 研究 Agent'))[0].props.disabled, true);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});
