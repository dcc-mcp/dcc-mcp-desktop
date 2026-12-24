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

const sidebarFixture = {
  name: 'sidebar-fork',
  setup(builder) {
    builder.onResolve({ filter: /^react(?:\/jsx-runtime)?$/ }, (args) => ({
      path: pathToFileURL(require.resolve(args.path)).href,
      external: true,
    }));
    builder.onResolve({ filter: /^lucide-react$/ }, () => ({ path: 'icons', namespace: 'sidebar-fork' }));
    builder.onResolve({ filter: /^\.\/Avatar$/ }, () => ({ path: 'avatar', namespace: 'sidebar-fork' }));
    builder.onLoad({ filter: /.*/, namespace: 'sidebar-fork' }, ({ path }) => ({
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

async function loadSidebar() {
  const result = await build({
    entryPoints: ['src/windows/main/cuemesh/WorkspaceSidebar.tsx'],
    bundle: true,
    platform: 'node',
    format: 'esm',
    write: false,
    plugins: [sidebarFixture],
    logLevel: 'silent',
  });
  return (await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`)).default;
}

const main = {
  id: 'main-agent',
  name: 'Main Agent',
  description: 'Primary conversation',
  capabilities: { acp: 'supported' },
};
const target = {
  id: 'target-agent',
  name: 'Target Agent',
  description: 'Alternate conversation runtime',
  capabilities: { acp: 'supported' },
};

const baseProps = {
  agents: [target, main],
  mainAgentId: main.id,
  workbuddyLocalAgentIds: new Set(),
  agentId: main.id,
  sessions: [{ id: 'main-session', agent_id: main.id, updated_at: '2026-12-01T00:00:00Z' }],
  subagentSessionIds: new Set(['child-session']),
  sessionId: 'main-session',
  query: '',
  locked: false,
  connected: true,
  workingAgentIds: new Set(),
  tools: null,
  onSearch() {},
  onAgent() {},
  onSession() {},
  onNew() {},
};

test('forks only after an explicit action while preserving independent Agent switching', async () => {
  const previous = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  let renderer;
  try {
    const Sidebar = await loadSidebar();
    const switched = [];
    const forked = [];
    await act(async () => {
      renderer = create(React.createElement(Sidebar, {
        ...baseProps,
        onSelectMainAgent: (agent) => switched.push(agent),
        onForkAgent: (agent) => forked.push(agent),
        forkAgentAvailability: 'available',
      }));
    });

    const switcher = renderer.root.findByType('details');
    assert.match(textContent(switcher), /独立或复制/);
    assert.match(textContent(switcher), /附件、权限、DCC 上下文、审批和设置不会迁移/);
    assert.match(textContent(switcher), /复制能力已验证/);

    const independent = renderer.root.findAll((node) => node.type === 'button'
      && node.props.className === 'cm-agent-session-switch'
      && textContent(node).includes(target.name))[0];
    const fork = renderer.root.findByProps({ 'data-fork-agent': target.id });
    assert.ok(independent);
    assert.equal(fork.props.disabled, false);
    assert.equal(textContent(fork), '复制文本历史到新会话');

    await act(async () => independent.props.onClick());
    assert.deepEqual(switched, [target]);
    assert.deepEqual(forked, []);
    await act(async () => fork.props.onClick());
    assert.deepEqual(forked, [target]);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.IS_REACT_ACT_ENVIRONMENT = previous;
  }
});

test('reports unknown, pending, and unavailable fork states without blocking session switching', async () => {
  const previous = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  let renderer;
  try {
    const Sidebar = await loadSidebar();
    const switched = [];
    const forked = [];
    const props = {
      ...baseProps,
      onSelectMainAgent: (agent) => switched.push(agent),
      onForkAgent: (agent) => forked.push(agent),
    };
    await act(async () => {
      renderer = create(React.createElement(Sidebar, props));
    });

    let fork = renderer.root.findByProps({ 'data-fork-agent': target.id });
    const status = () => renderer.root.findByProps({ className: 'cm-agent-fork-status' });
    assert.equal(fork.props.disabled, false);
    assert.equal(status().props['data-state'], 'unknown');
    assert.match(textContent(status()), /只读能力探测接口/);
    assert.match(textContent(status()), /尝试执行/);
    assert.match(textContent(status()), /404\/405/);
    await act(async () => fork.props.onClick());
    assert.deepEqual(forked, [target]);

    await act(async () => {
      renderer.update(React.createElement(Sidebar, {
        ...props,
        forkAgentAvailability: 'available',
      }));
    });
    fork = renderer.root.findByProps({ 'data-fork-agent': target.id });
    assert.equal(fork.props.disabled, false);
    assert.equal(status().props['data-state'], 'available');
    assert.match(textContent(status()), /复制能力已验证/);

    await act(async () => {
      renderer.update(React.createElement(Sidebar, {
        ...props,
        forkAgentAvailability: 'available',
        forkAgentPending: true,
      }));
    });
    fork = renderer.root.findByProps({ 'data-fork-agent': target.id });
    assert.equal(fork.props.disabled, true);
    assert.equal(fork.props['aria-busy'], true);
    assert.equal(status().props['data-state'], 'pending');
    assert.match(textContent(status()), /正在复制文本历史并创建新会话/);

    await act(async () => {
      renderer.update(React.createElement(Sidebar, {
        ...props,
        forkAgentAvailability: 'unavailable',
      }));
    });
    fork = renderer.root.findByProps({ 'data-fork-agent': target.id });
    assert.equal(fork.props.disabled, true);
    assert.equal(status().props['data-state'], 'unavailable');
    assert.match(textContent(status()), /当前网关未提供/);

    const independent = renderer.root.findAll((node) => node.type === 'button'
      && node.props.className === 'cm-agent-session-switch'
      && textContent(node).includes(target.name))[0];
    assert.equal(independent.props.disabled, false);
    await act(async () => independent.props.onClick());
    assert.deepEqual(switched, [target]);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.IS_REACT_ACT_ENVIRONMENT = previous;
  }
});

test('uses the parent disable reason for child or missing-session contexts', async () => {
  const previous = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  let renderer;
  try {
    const Sidebar = await loadSidebar();
    const props = {
      ...baseProps,
      onSelectMainAgent() {},
      onForkAgent() {},
      forkAgentAvailability: 'available',
      forkAgentDisabled: true,
    };
    for (const reason of [
      '当前位于子会话，不能复制其文本历史。',
      '当前尚未选择主会话，没有可复制的父会话。',
    ]) {
      await act(async () => {
        if (renderer) {
          renderer.update(React.createElement(Sidebar, { ...props, forkAgentDisabledReason: reason }));
        } else {
          renderer = create(React.createElement(Sidebar, { ...props, forkAgentDisabledReason: reason }));
        }
      });

      const fork = renderer.root.findByProps({ 'data-fork-agent': target.id });
      const status = renderer.root.findByProps({ className: 'cm-agent-fork-status' });
      assert.equal(fork.props.disabled, true);
      assert.equal(status.props['data-state'], 'disabled');
      assert.equal(textContent(status), reason);
      assert.equal(fork.props.title, reason);
    }
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.IS_REACT_ACT_ENVIRONMENT = previous;
  }
});

test('keeps the existing sidebar unchanged when no fork callback is supplied', async () => {
  const previous = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  let renderer;
  try {
    const Sidebar = await loadSidebar();
    await act(async () => {
      renderer = create(React.createElement(Sidebar, {
        ...baseProps,
        onSelectMainAgent() {},
      }));
    });

    assert.equal(renderer.root.findAll((node) => node.props['data-fork-agent'] != null).length, 0);
    assert.match(textContent(renderer.root.findByType('details')), /独立会话/);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.IS_REACT_ACT_ENVIRONMENT = previous;
  }
});
