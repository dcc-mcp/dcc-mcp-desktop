import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import React, { act } from 'react';
import { create } from 'react-test-renderer';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);
const fixture = {
  name: 'explicit-handoff-component-fixture',
  setup(builder) {
    builder.onResolve({ filter: /^react(?:\/jsx-runtime)?$/ }, (args) => ({
      path: pathToFileURL(require.resolve(args.path)).href,
      external: true,
    }));
    builder.onResolve({ filter: /\.css$/ }, () => ({ path: 'css', namespace: 'fixture' }));
    builder.onLoad({ filter: /src[\\/]i18n[\\/]index\.ts$/ }, () => ({
      loader: 'js',
      contents: `import i18n from 'i18next';
i18n.init({ lng: 'en-US', fallbackLng: ['en-US'] });
export const DEFAULT_LOCALE = 'en-US';
export const FALLBACK_LOCALE = 'en-US';
export const normalizeLocaleCode = (code) => code || 'en-US';
export const getLocaleMeta = (code) => ({ code, nativeName: 'English', shortLabel: 'EN', bcp47: code });
export const setAppLocale = (code) => i18n.changeLanguage(code);
export default i18n;`,
    }));
    builder.onResolve({ filter: /^@tauri-apps\/api\/core$/ }, () => ({ path: 'tauri', namespace: 'fixture' }));
    builder.onResolve({ filter: /^@assistant-ui\/react$/ }, (args) => ({
      path: pathToFileURL(require.resolve(args.path)).href,
      external: true,
    }));
    builder.onResolve({ filter: /^@auroraview\/agent-ui$/ }, () => ({ path: 'workspace', namespace: 'fixture' }));
    builder.onResolve({ filter: /^lucide-react$/ }, () => ({ path: 'icons', namespace: 'fixture' }));
    builder.onResolve({ filter: /^\.\/cuemesh\// }, (args) => {
      const childNames = new Set([
        'Reports', 'Avatar', 'Settings', 'Instances', 'Bots', 'ReferenceImage', 'TeamWorkflows',
        'StudioPanel', 'WorkspaceSidebar', 'AgentExtensions', 'AgentOverview', 'SkillReview', 'SubagentActivity', 'Thread',
      ]);
      const name = args.path.split('/').at(-1);
      return childNames.has(name) ? { path: name, namespace: 'fixture' } : undefined;
    });
    builder.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => {
      const sources = {
        css: '',
        tauri: 'export const invoke = (...args) => globalThis.__desktopTestInvoke(...args);',
        workspace: `import React from 'react';
          export function AgentWorkspace({ history, children, preview }) {
            return React.createElement('test-workspace', null, history, children, preview);
          }`,
        icons: `import React from 'react'; const Icon = () => React.createElement('i');
          export { Icon as Blocks, Icon as Bot, Icon as ChevronDown, Icon as Circle, Icon as ListChecks,
            Icon as PanelRight, Icon as Settings2, Icon as ShieldCheck, Icon as Sparkles, Icon as UsersRound, Icon as Waypoints };`,
        Thread: `import React from 'react';
          export default function Thread({ messages, renderAssistantExtension, activity, subagentMessageIds }) {
            return React.createElement('test-thread', { messages, activity, subagentMessageIds },
              messages.flatMap((message) => message.role === 'assistant'
                ? [React.createElement('test-assistant-message', { key: message.id, id: message.id },
                    renderAssistantExtension?.(message.id))]
                : []),
              activity);
          }`,
        WorkspaceSidebar: `import React from 'react';
          export default function Sidebar(props) { return React.createElement('test-sidebar', props); }`,
        Instances: `import React from 'react';
          export default function Instances(props) { return React.createElement('test-instances', props); }`,
        SubagentActivity: `import React from 'react';
          export default function SubagentActivity(props) { return React.createElement('test-subagents', props); }`,
        ReferenceImage: `import React from 'react';
          export const ReferencePicker = () => null; export const ReferencePreview = () => null;
          export const readReference = async () => '';`,
      };
      return { contents: sources[path] ?? 'export default function Stub() { return null; }', loader: 'js' };
    });
  },
};

let componentPromise;
function loadComponent() {
  componentPromise ??= build({
    entryPoints: ['src/windows/main/CueMeshView.tsx'],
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

function buttonWithText(renderer, text) {
  return renderer.root.findAll((node) => node.type === 'button' && textContent(node).includes(text))[0];
}

const flushTasks = async () => {
  await new Promise((resolve) => setImmediate(resolve));
  await crypto.subtle.digest('SHA-256', new Uint8Array(1));
  await new Promise((resolve) => setTimeout(resolve, 10));
  await new Promise((resolve) => setImmediate(resolve));
};

test('submits an explicit handoff once and renders the assigned child session', async () => {
  const previousWindow = globalThis.window;
  const previousStorage = globalThis.localStorage;
  const previousInvoke = globalThis.__desktopTestInvoke;
  const previousActEnvironment = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;

  const timers = new Map();
  let nextTimer = 0;
  const windowListeners = new Map();
  globalThis.window = {
    setTimeout(callback, delay) {
      const id = ++nextTimer;
      timers.set(id, { callback, delay });
      return id;
    },
    clearTimeout(id) { timers.delete(id); },
    addEventListener(type, callback) { windowListeners.set(type, callback); },
    removeEventListener(type, callback) {
      if (windowListeners.get(type) === callback) windowListeners.delete(type);
    },
  };
  globalThis.localStorage = { getItem: () => null, setItem() {} };

  const child = {
    proposal_id: 'assignment-1',
    mode: 'cuemesh-managed',
    agent_id: 'maya-specialist',
    session_id: 'child-session-1',
    run_id: 'child-run-1',
    label: 'maya-specialist',
    status: 'running',
  };
  const dccSource = {
    run_id: 'source-run-1',
    app: 'maya',
    instance_id: '12345678-90ab-4cde-8f01-234567890abc',
    gateway_id: 'cuemesh-gateway-opaque-id',
    display_id: 'Maya Hero',
  };
  let inventoryGatewayId = dccSource.gateway_id;
  const assignments = [];
  let backendChildren = [];
  let indexedRuns = [];
  const cancelled = [];
  let assignmentPending;
  let failNextAssignment = '';
  const agents = [
    {
      id: 'main', type: 'custom-plugin', name: 'Main Agent', provider: null, avatar: null, description: null,
      instructions: null, model: null, capabilities: { acp: 'supported' },
    },
    {
      id: 'maya-specialist', type: 'custom-plugin', name: 'Maya Specialist', provider: null, avatar: null,
      description: 'Handles Maya scenes.', instructions: null, model: null, capabilities: { acp: 'supported' },
    },
  ];
  let handoffMessage = {
    id: 'handoff-message',
    role: 'assistant',
    run_id: dccSource.run_id,
    dcc_assignment_source: dccSource,
    content: 'The specialist can take this task.\n```cuemesh-handoff\n'
      + '{"agent_id":"maya-specialist","task":"  Check the hero asset in Maya.  "}\n```',
  };

  globalThis.__desktopTestInvoke = async (command, args) => {
    if (command === 'cuemesh_discover') {
      return { base_url: 'http://127.0.0.1:7474', token_required: false };
    }
    const operation = args.request;
    let data;
    switch (operation.kind) {
      case 'agents': data = { agents }; break;
      case 'sessions': data = {
        sessions: [{ id: 'parent-session', agent_id: 'main', updated_at: '2026-12-01T00:00:00Z', title: 'Parent' }],
      }; break;
      case 'runtimes': data = {
        runtimes: [
          { agent_id: 'main', subagents: { parent: true, target: false }, entrypoints: { acp: { available: true } } },
          { agent_id: 'maya-specialist', subagents: { parent: false, target: true, dcc_read_target: true, assignment_options: true }, entrypoints: { acp: { available: true } } },
        ],
      }; break;
      case 'runs': data = { runs: indexedRuns }; break;
      case 'cancel_run':
        cancelled.push(operation.id);
        data = { ...indexedRuns.find(run => run.id === operation.id), status: 'cancel_requested' };
        break;
      case 'options': data = operation.id === 'maya-specialist'
        ? { models: ['sonnet'], efforts: ['low', 'high'], tiers: [] }
        : { models: [], efforts: [], tiers: [] }; break;
      case 'dcc_instances': data = { instances: [{
        id: dccSource.instance_id, app: dccSource.app, label: dccSource.display_id,
      }], gateway: { gateway_id: inventoryGatewayId } }; break;
      case 'messages': data = { messages: [handoffMessage], event_cursor: -1 }; break;
      case 'events': data = { events: [], next_after: operation.after }; break;
      case 'subagents': data = { proposal: null, parent: null, children: backendChildren }; break;
      case 'assign_subagent':
        assignments.push(operation);
        if (failNextAssignment) {
          const failure = failNextAssignment;
          failNextAssignment = '';
          throw new Error(failure);
        }
        return new Promise((resolve) => {
          assignmentPending = () => {
            backendChildren = [child];
            resolve({ data: { children: [child] }, revision: null });
          };
        });
      default: throw new Error(`Unexpected request: ${operation.kind}`);
    }
    return { data, revision: null };
  };

  let renderer;
  try {
    const Component = await loadComponent();
    await act(async () => {
      renderer = create(React.createElement(Component, { visible: true, onManageLocal() {} }));
      await flushTasks();
    });

    await act(async () => {
      renderer.root.findByType('test-sidebar').props.onSession('parent-session');
      await flushTasks();
    });
    await act(async () => renderer.root.findByProps({ 'aria-label': '切换子智能体列表' }).props.onClick());
    assert.equal(renderer.root.findAllByType('test-subagents').length, 0, 'empty child lists use the rail empty state');

    let handoffButton = buttonWithText(renderer, '交给 Maya Specialist');
    assert.ok(handoffButton, 'the main session should expose its explicit handoff action');
    assert.equal(handoffButton.props.disabled, false);
    await act(async () => { renderer.root.findByProps({ 'aria-label': '子 Agent 模型' }).props.onChange({ currentTarget: { value: 'sonnet' } }); });
    await act(async () => { renderer.root.findByProps({ 'aria-label': '子 Agent 思考强度' }).props.onChange({ currentTarget: { value: 'high' } }); });
    const dccConfirmation = renderer.root.findByProps({ 'aria-label': '授予只读 DCC 访问' });
    assert.equal(dccConfirmation.props.checked, false, 'DCC access must be opt-in for every handoff');
    await act(async () => dccConfirmation.props.onChange({ currentTarget: { checked: true } }));
    handoffButton = buttonWithText(renderer, '只读交接给 Maya Specialist');
    assert.ok(handoffButton, 'confirming DCC access should make the read-only grant explicit');
    await act(async () => {
      handoffButton.props.onClick();
      await flushTasks();
    });

    assert.equal(assignments.length, 1);
    assert.equal(assignments[0].session_id, 'parent-session');
    assert.deepEqual(assignments[0].recipient, {
      agent_id: 'maya-specialist',
      label: 'maya-specialist',
      task: 'Check the hero asset in Maya.',
      instructions: '',
      skill_ids: [],
    });
    assert.equal(assignments[0].dcc_source_run_id, dccSource.run_id);
    assert.deepEqual(assignments[0].options, { model: 'sonnet', effort: 'high' });
    assert.match(assignments[0].key, /^desktop-handoff-[0-9a-f]{64}$/);
    handoffButton = buttonWithText(renderer, '正在授予只读 DCC');
    assert.equal(handoffButton.props.disabled, true);

    await act(async () => {
      handoffButton.props.onClick();
      await flushTasks();
    });
    assert.equal(assignments.length, 1, 'an in-flight handoff must not be submitted twice');

    await act(async () => {
      assignmentPending();
      await flushTasks();
    });
    let activity = renderer.root.findByType('test-subagents');
    assert.deepEqual(activity.props.state.children, [{ ...child, status: null, stopDisabled: true }],
      'the assignment alone identifies the session but cannot prove an active stop target');
    assert.equal(activity.props.state.children[0].session_id, 'child-session-1');

    const running = {
      id: child.run_id, kind: 'prompt', agent_id: child.agent_id,
      session_id: child.session_id, source: 'subagent', status: 'running',
    };
    indexedRuns = [{ ...running, id: 'next', source: 'subagent_followup', status: 'queued' }, running];
    const poll = [...timers.values()].find(timer => timer.callback.name === 'refreshRuns');
    assert.ok(poll, 'run index should refresh while the workbench is visible');
    await act(async () => { await poll.callback(); });
    activity = renderer.root.findByType('test-subagents');
    assert.deepEqual(activity.props.state.children, [{ ...child, stopDisabled: false }]);
    await act(async () => {
      activity.props.onCancelRun(child.run_id);
      activity.props.onCancelRun(child.run_id);
      await flushTasks();
    });
    assert.deepEqual(cancelled, ['child-run-1'], 'stop only the executing child once');
    assert.equal(renderer.root.findByType('test-subagents').props.state.children[0].status, 'cancel_requested');

    failNextAssignment = 'CueMesh returned HTTP 500 Internal Server Error';
    handoffButton = buttonWithText(renderer, '只读交接给 Maya Specialist');
    assert.equal(handoffButton.props.disabled, false);
    await act(async () => {
      handoffButton.props.onClick();
      await flushTasks();
    });
    assert.equal(assignments.length, 2);
    const alert = renderer.root.findAllByProps({ role: 'alert' })[0];
    assert.match(textContent(alert), /尚未确认交接是否完成/);
    handoffButton = buttonWithText(renderer, '只读交接给 Maya Specialist');
    assert.ok(handoffButton, 'a failed request should leave the action available for retry');
    assert.equal(handoffButton.props.disabled, false);

    const frozenModel = renderer.root.findByProps({ 'aria-label': '子 Agent 模型' });
    const frozenEffort = renderer.root.findByProps({ 'aria-label': '子 Agent 思考强度' });
    const frozenDcc = renderer.root.findByProps({ 'aria-label': '授予只读 DCC 访问' });
    assert.deepEqual([frozenModel.props.value, frozenEffort.props.value], ['sonnet', 'high']);
    assert.deepEqual([frozenModel.props.disabled, frozenEffort.props.disabled, frozenDcc.props.disabled],
      [true, true, true]);
    assert.equal(frozenDcc.props.checked, true);
    await act(async () => {
      frozenModel.props.onChange({ currentTarget: { value: 'low' } });
      frozenEffort.props.onChange({ currentTarget: { value: 'low' } });
      frozenDcc.props.onChange({ currentTarget: { checked: false } });
    });
    assert.deepEqual([renderer.root.findByProps({ 'aria-label': '子 Agent 模型' }).props.value,
      renderer.root.findByProps({ 'aria-label': '子 Agent 思考强度' }).props.value], ['sonnet', 'high']);

    const verifiedGatewayId = inventoryGatewayId;
    inventoryGatewayId = 'stale-gateway-after-timeout';
    await act(async () => {
      windowListeners.get('focus')?.();
      await flushTasks();
    });
    await act(async () => {
      handoffButton.props.onClick();
      await flushTasks();
    });
    assert.equal(assignments.length, 2, 'a retry must stop before the request when the frozen DCC grant no longer validates');
    assert.match(textContent(renderer.root.findAllByProps({ role: 'alert' })[0]), /DCC 来源.*已变化/);

    inventoryGatewayId = verifiedGatewayId;
    await act(async () => {
      windowListeners.get('focus')?.();
      await flushTasks();
    });
    handoffButton = buttonWithText(renderer, '只读交接给 Maya Specialist');

    await act(async () => {
      handoffButton.props.onClick();
      await flushTasks();
    });
    assert.equal(assignments.length, 3);
    assert.equal(new Set(assignments.map(({ key }) => key)).size, 1,
      'retries of the same handoff must reuse its idempotency key');
    assert.deepEqual(assignments[2].options, { model: 'sonnet', effort: 'high' },
      'a retry must ignore stale option changes after the outcome became unknown');
    assert.equal(assignments[2].dcc_source_run_id, dccSource.run_id,
      'a retry must replay the frozen DCC source run');
    await act(async () => {
      assignmentPending();
      await flushTasks();
    });
    activity = renderer.root.findByType('test-subagents');
    assert.equal(activity.props.state.children.length, 1, 'an idempotent replay must not duplicate the child');
    assert.equal(activity.props.state.children[0].session_id, 'child-session-1');

    const refreshedSource = { ...dccSource, run_id: 'source-run-2', gateway_id: 'cuemesh-gateway-opaque-id-2' };
    inventoryGatewayId = refreshedSource.gateway_id;
    await act(async () => {
      windowListeners.get('focus')?.();
      await flushTasks();
    });
    handoffMessage = { ...handoffMessage, run_id: refreshedSource.run_id, dcc_assignment_source: refreshedSource };
    await act(async () => {
      renderer.root.findByType('test-sidebar').props.onSession('parent-session');
      await flushTasks();
    });
    assert.equal(renderer.root.findByProps({ 'aria-label': '授予只读 DCC 访问' }).props.checked, false,
      'refreshing the same message with a new source must require a new confirmation');
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.window = previousWindow;
    globalThis.localStorage = previousStorage;
    globalThis.__desktopTestInvoke = previousInvoke;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
  }
});

test('keeps identical handoff identities isolated across gateways while an older request finishes late', async () => {
  const previousWindow = globalThis.window;
  const previousStorage = globalThis.localStorage;
  const previousInvoke = globalThis.__desktopTestInvoke;
  const previousActEnvironment = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;

  const timers = new Map();
  let nextTimer = 0;
  const windowListeners = new Map();
  globalThis.window = {
    setTimeout(callback, delay) {
      const id = ++nextTimer;
      timers.set(id, { callback, delay });
      return id;
    },
    clearTimeout(id) { timers.delete(id); },
    addEventListener(type, callback) { windowListeners.set(type, callback); },
    removeEventListener(type, callback) {
      if (windowListeners.get(type) === callback) windowListeners.delete(type);
    },
  };
  const stored = new Map([[
    'cuemesh.instances.v1',
    JSON.stringify([
      { id: 'gateway-a', name: 'Gateway A', baseUrl: 'http://gateway-a.invalid' },
      { id: 'gateway-b', name: 'Gateway B', baseUrl: 'http://gateway-b.invalid' },
    ]),
  ]]);
  globalThis.localStorage = {
    getItem: (key) => stored.get(key) ?? null,
    setItem: (key, value) => stored.set(key, value),
  };

  const agents = [
    {
      id: 'main', type: 'custom-plugin', name: 'Main Agent', provider: null, avatar: null, description: null,
      instructions: null, model: null, capabilities: { acp: 'supported' },
    },
    {
      id: 'maya-specialist', type: 'custom-plugin', name: 'Maya Specialist', provider: null, avatar: null,
      description: 'Handles Maya scenes.', instructions: null, model: null, capabilities: { acp: 'supported' },
    },
  ];
  const handoffMessage = {
    id: 'shared-parent-message',
    role: 'assistant',
    run_id: 'shared-source-run',
    content: 'The specialist can take this task.\n```cuemesh-handoff\n'
      + '{"agent_id":"maya-specialist","task":"Check the shared parent task."}\n```',
  };
  const gateways = new Map([
    ['http://127.0.0.1:7474', { children: [] }],
    ['http://gateway-a.invalid', { children: [] }],
    ['http://gateway-b.invalid', { children: [] }],
  ]);
  const assignments = [];
  const subtle = globalThis.crypto.subtle;
  const originalDigest = subtle.digest.bind(subtle);
  let holdNextDigest = false;
  let releaseHeldDigest;
  subtle.digest = (algorithm, data) => {
    if (!holdNextDigest) return originalDigest(algorithm, data);
    holdNextDigest = false;
    return new Promise((resolve, reject) => {
      releaseHeldDigest = () => originalDigest(algorithm, data).then(resolve, reject);
    });
  };

  globalThis.__desktopTestInvoke = async (command, args) => {
    if (command === 'cuemesh_discover') {
      return { base_url: 'http://127.0.0.1:7474', token_required: false };
    }
    const gateway = gateways.get(args.baseUrl);
    if (!gateway) throw new Error(`Unexpected gateway: ${args.baseUrl}`);
    const operation = args.request;
    let data;
    switch (operation.kind) {
      case 'agents': data = { agents }; break;
      case 'sessions': data = { sessions: [
        { id: 'shared-parent-session', agent_id: 'main', updated_at: '2026-12-01T00:00:00Z', title: 'Shared Parent' },
      ] }; break;
      case 'runtimes': data = { runtimes: [
        { agent_id: 'main', subagents: { parent: true, target: false }, entrypoints: { acp: { available: true } } },
        { agent_id: 'maya-specialist', subagents: { parent: false, target: true, assignment_options: true }, entrypoints: { acp: { available: true } } },
      ] }; break;
      case 'runs': data = { runs: [] }; break;
      case 'options': data = operation.id === 'maya-specialist'
        ? { models: ['sonnet'], efforts: ['low', 'high'], tiers: [] }
        : { models: [], efforts: [], tiers: [] }; break;
      case 'dcc_instances': data = { instances: [] }; break;
      case 'messages': data = { messages: [handoffMessage], event_cursor: -1 }; break;
      case 'events': data = { events: [], next_after: operation.after }; break;
      case 'subagents': data = { proposal: null, parent: null, children: gateway.children }; break;
      case 'assign_subagent':
        return new Promise((resolve) => {
          assignments.push({
            baseUrl: args.baseUrl,
            operation,
            resolve() {
              const child = {
                proposal_id: `proposal-${gateway.children.length + 1}`,
                agent_id: 'maya-specialist',
                session_id: args.baseUrl.includes('gateway-a') ? 'gateway-a-child' : 'gateway-b-child',
                run_id: args.baseUrl.includes('gateway-a') ? 'gateway-a-run' : 'gateway-b-run',
                label: 'maya-specialist',
                status: 'running',
              };
              gateway.children = [child];
              resolve({ data: { children: [child] }, revision: null });
            },
          });
        });
      default: throw new Error(`Unexpected request: ${operation.kind}`);
    }
    return { data, revision: null };
  };

  const settle = async () => {
    await flushTasks();
    await flushTasks();
  };
  let renderer;
  try {
    const Component = await loadComponent();
    await act(async () => {
      renderer = create(React.createElement(Component, { visible: true, onManageLocal() {} }));
      await settle();
    });

    await act(async () => {
      renderer.root.findByProps({ 'aria-label': 'CueMesh 网关设置' }).props.onClick();
      await settle();
    });
    await act(async () => {
      renderer.root.findByType('test-instances').props.onConnect('gateway-a', 'token-a');
      await settle();
    });
    await act(async () => {
      renderer.root.findByType('test-sidebar').props.onSession('shared-parent-session');
      await settle();
    });

    await act(async () => {
      renderer.root.findByProps({ 'aria-label': '子 Agent 模型' }).props.onChange({ currentTarget: { value: 'sonnet' } });
      renderer.root.findByProps({ 'aria-label': '子 Agent 思考强度' }).props.onChange({ currentTarget: { value: 'high' } });
    });
    let handoffButton = buttonWithText(renderer, '交给 Maya Specialist');
    assert.ok(handoffButton);
    await act(async () => {
      handoffButton.props.onClick();
      await settle();
    });
    assert.equal(assignments.length, 1);
    assert.equal(buttonWithText(renderer, '正在交接…').props.disabled, true);

    await act(async () => {
      renderer.root.findByProps({ 'aria-label': 'CueMesh 网关设置' }).props.onClick();
      await settle();
    });
    await act(async () => {
      renderer.root.findByType('test-instances').props.onConnect('gateway-b', 'token-b');
      await settle();
    });
    await act(async () => {
      renderer.root.findByType('test-sidebar').props.onSession('shared-parent-session');
      await settle();
    });
    await act(async () => renderer.root.findByProps({ 'aria-label': '切换子智能体列表' }).props.onClick());

    assert.deepEqual([renderer.root.findByProps({ 'aria-label': '子 Agent 模型' }).props.value,
      renderer.root.findByProps({ 'aria-label': '子 Agent 思考强度' }).props.value], ['', ''],
    'switching gateways must not reuse the previous handoff selection');
    await act(async () => {
      renderer.root.findByProps({ 'aria-label': '子 Agent 模型' }).props.onChange({ currentTarget: { value: 'sonnet' } });
      renderer.root.findByProps({ 'aria-label': '子 Agent 思考强度' }).props.onChange({ currentTarget: { value: 'high' } });
    });
    handoffButton = buttonWithText(renderer, '交给 Maya Specialist');
    assert.ok(handoffButton, 'the second gateway must accept the same session, message, and recipient ids');
    await act(async () => {
      handoffButton.props.onClick();
      await settle();
    });
    assert.equal(assignments.length, 2);
    assert.deepEqual(assignments.map(({ operation }) => [
      operation.session_id, operation.recipient.agent_id,
    ]), [['shared-parent-session', 'maya-specialist'], ['shared-parent-session', 'maya-specialist']]);
    assert.deepEqual(assignments.map(({ operation }) => operation.options),
      [{ model: 'sonnet', effort: 'high' }, { model: 'sonnet', effort: 'high' }]);
    assert.equal(assignments[0].operation.key, assignments[1].operation.key,
      'identical payloads on different gateways may share the backend idempotency key');

    await act(async () => {
      assignments[0].resolve();
      await settle();
    });
    assert.equal(assignments[1].baseUrl, 'http://gateway-b.invalid');
    const stillPending = buttonWithText(renderer, '正在交接…');
    assert.ok(stillPending);
    assert.equal(stillPending.props.disabled, true, 'the older gateway completion must not unlock the newer request');
    assert.equal(renderer.root.findAllByType('test-subagents').length, 0,
      'the older gateway result must not publish into the current gateway');

    await act(async () => {
      assignments[1].resolve();
      await settle();
    });
    const currentChildren = renderer.root.findByType('test-subagents').props.state.children;
    assert.deepEqual(currentChildren.map(({ session_id }) => session_id), ['gateway-b-child']);

    await act(async () => {
      renderer.root.findByProps({ 'aria-label': 'CueMesh 网关设置' }).props.onClick();
      await settle();
    });
    await act(async () => {
      renderer.root.findByType('test-instances').props.onConnect('gateway-a', 'token-a');
      await settle();
    });
    await act(async () => {
      renderer.root.findByType('test-sidebar').props.onSession('shared-parent-session');
      await settle();
    });

    const requestCount = assignments.length;
    holdNextDigest = true;
    handoffButton = buttonWithText(renderer, '交给 Maya Specialist');
    await act(async () => {
      handoffButton.props.onClick();
      await settle();
    });
    assert.equal(assignments.length, requestCount, 'no request should start while the idempotency key is pending');

    await act(async () => {
      renderer.root.findByProps({ 'aria-label': 'CueMesh 网关设置' }).props.onClick();
      await settle();
    });
    await act(async () => {
      renderer.root.findByType('test-instances').props.onConnect('gateway-b', 'token-b');
      await settle();
    });
    await act(async () => {
      renderer.root.findByType('test-sidebar').props.onSession('shared-parent-session');
      await settle();
    });
    await act(async () => {
      releaseHeldDigest();
      await settle();
    });
    assert.equal(assignments.length, requestCount,
      'a key that finishes after a gateway switch must not issue the old request');
    assert.equal(buttonWithText(renderer, '交给 Maya Specialist').props.disabled, false,
      'the stale key calculation must release only its own pending operation');
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    subtle.digest = originalDigest;
    globalThis.window = previousWindow;
    globalThis.localStorage = previousStorage;
    globalThis.__desktopTestInvoke = previousInvoke;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
  }
});
