import assert from 'node:assert/strict';
import { installViewFixtures } from './fixtures/cuemesh-view.mjs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import React, { act } from 'react';
import { create } from 'react-test-renderer';
import { build } from 'esbuild';
import { isMessageNotSentError } from '@assistant-ui/react';

const require = createRequire(import.meta.url);
const childNames = new Set(['Reports', 'Avatar', 'Settings', 'Instances', 'Bots', 'ReferenceImage',
  'TeamWorkflows', 'StudioPanel', 'WorkspaceSidebar', 'AgentExtensions', 'AgentOverview', 'SkillReview', 'SubagentActivity', 'Thread']);
const mockPlugin = {
  name: 'desktop-component-fixtures',
  setup(builder) {
    builder.onResolve({ filter: /^react(?:\/jsx-runtime)?$/ }, (args) => ({
      path: pathToFileURL(require.resolve(args.path)).href, external: true,
    }));
    builder.onResolve({ filter: /\.css$/ }, () => ({ path: 'css', namespace: 'mock' }));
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
    builder.onResolve({ filter: /^@tauri-apps\/api\/core$/ }, () => ({ path: 'tauri', namespace: 'mock' }));
    builder.onResolve({ filter: /^@assistant-ui\/react$/ }, (args) => ({
      path: pathToFileURL(require.resolve(args.path)).href, external: true,
    }));
    builder.onResolve({ filter: /^@auroraview\/agent-ui$/ }, ({ path }) => ({
      path: import.meta.resolve(path), external: true,
    }));
    installViewFixtures(builder);
    builder.onResolve({ filter: /^\.\/cuemesh\// }, (args) => {
      const name = args.path.split('/').at(-1);
      return childNames.has(name) ? { path: name, namespace: 'mock' } : undefined;
    });
    builder.onLoad({ filter: /.*/, namespace: 'mock' }, ({ path }) => {
      const sources = {
        css: '',
        tauri: `export const invoke = (command, args) => {
          if (command !== 'cuemesh_request' || args.request.kind !== 'session_policy') {
            return globalThis.__desktopTestInvoke(command, args);
          }
          if (globalThis.__desktopPolicyRead) return globalThis.__desktopPolicyRead(args);
          const { session_id, agent_id } = args.request;
          return Promise.resolve({ revision: null, data: {
            account: { account_id: 'qa', subject_id: 'qa-owner' },
            session: { id: session_id, agent_id, status: 'open' }, policy_status: 200,
            policy: { session_id, account_id: 'qa', provider: 'generic-acp', revision: 0,
              configured: null, effective: null, desired: null, sync_state: 'unsupported',
              revoked: false, proven_callable: false, capabilities: { provider: 'generic-acp' } },
          } });
        };`,
        Thread: `import React, {useState} from 'react';
          export default function Thread({controls, activity, messages, pending, onSend, onCancel, canCancel, enabled, inputEnabled, targets, skills, draft, onDraftApplied}) {
            const [value, setValue] = useState('');
            return React.createElement('test-thread', {onSend, onCancel, canCancel, enabled, inputEnabled, targets, skills, draft, onDraftApplied, messages, pending},
              React.createElement('test-input', {value, onChange: setValue}), controls, activity);
          }`,
        WorkspaceSidebar: `import React from 'react';
          export default function Sidebar(props) { return React.createElement('test-sidebar', props); }`,
        AgentExtensions: `import React from 'react';
          export default function AgentExtensions(props) { return React.createElement('test-agent-extensions', props); }`,
        AgentOverview: `import React from 'react';
          export default function AgentOverview(props) { return React.createElement('test-agent-overview', props); }`,
        Instances: `import React from 'react';
          export default function Instances(props) { return React.createElement('test-instances', props); }`,
        StudioPanel: `import React from 'react';
          export default function StudioPanel(props) { return React.createElement('test-studio', props); }`,
        Settings: `import React from 'react';
          export default function Settings(props) { return React.createElement('test-settings', props); }`,
        SubagentActivity: `import React from 'react';
          export default function SubagentActivity(props) { return React.createElement('test-subagents', props); }`,
        ReferenceImage: `import React from 'react'; export const ReferencePicker = (props) => React.createElement('test-reference-picker', props); export const ReferencePreview = () => null;
          export const readReference = async () => '';`,
      };
      return { contents: sources[path] ?? 'export default function Stub() { return null; }', loader: 'js' };
    });
  },
};

function textContent(node) {
  if (node == null) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  return (node.children ?? []).map(textContent).join('');
}

async function loadCueMeshComponent() {
  const result = await build({ entryPoints: ['src/windows/main/CueMeshView.tsx'], bundle: true,
    platform: 'node', format: 'esm', write: false, plugins: [mockPlugin], logLevel: 'silent' });
  return (await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`)).default;
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((accept, decline) => { resolve = accept; reject = decline; });
  return { promise, resolve, reject };
}

test('alternate policy proof is visible and unauthenticated or revoked submissions stop before create_run', async () => {
  const previous = [globalThis.window, globalThis.localStorage, globalThis.__desktopTestInvoke,
    globalThis.__desktopPolicyRead, globalThis.IS_REACT_ACT_ENVIRONMENT];
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = { setTimeout: () => 1, clearTimeout() {}, addEventListener() {}, removeEventListener() {} };
  globalThis.localStorage = { getItem: () => null, setItem() {} };
  const operations = [];
  const reads = [];
  const session = { id: 'bound', agent_id: 'qa', status: 'open' };
  const baseUrl = 'http://127.0.0.1:17475';
  globalThis.__desktopTestInvoke = async (command, args) => {
    if (command === 'cuemesh_discover') return { base_url: baseUrl, token_required: false };
    operations.push(args.request);
    const data = {
      agents: { agents: [{ id: 'qa', name: 'QA', type: 'generic', capabilities: { acp: 'supported' } }] },
      runtimes: { runtimes: [{ agent_id: 'qa', entrypoints: { acp: { available: true, protocol: 'claude-cli' } } }] },
      sessions: { sessions: [session] }, runs: { runs: [] }, dcc_instances: { instances: [] },
      session_acp_options: { configOptions: [] }, messages: { messages: [], event_cursor: -1 },
      events: { events: [], next_after: args.request.after },
    }[args.request.kind];
    if (!data) throw new Error('Unexpected request ' + args.request.kind);
    return { data, revision: null };
  };
  globalThis.__desktopPolicyRead = async args => {
    reads.push(args);
    if (reads.length === 2) throw new Error('policy_forbidden');
    const revoked = reads.length > 2;
    return { data: { account: { account_id: 'qa', subject_id: 'qa-owner' }, session, policy_status: 200,
      policy: { session_id: 'bound', account_id: 'qa', provider: 'claude-cli', revision: revoked ? 2 : 1,
        desired: { permission_mode: 'plan' }, configured: revoked ? null : { permission_mode: 'plan' }, effective: null,
        sync_state: revoked ? 'revoked' : 'configured', revoked, proven_callable: false,
        capabilities: { provider: 'claude-cli', can_readback_native: true, can_apply_permission_mode: true,
          supported_permission_modes: ['default', 'plan', 'acceptEdits'] } } }, revision: null };
  };
  let renderer;
  try {
    const Component = await loadCueMeshComponent();
    await act(async () => { renderer = create(React.createElement(Component, { visible: true, onManageLocal() {} })); await flushTasks(); });
    await act(async () => { renderer.root.findByType('test-sidebar').props.onSession('bound'); await flushTasks(); });
    assert.equal(renderer.root.findAllByProps({ 'data-session-policy': 'configured' }).length, 1);
    const reference = { name: 'sample.png', type: 'image/png' };
    await act(async () => renderer.root.findByType('test-reference-picker').props.onChange(reference));
    for (const text of ['first', 'retry']) {
      await act(async () => { await assert.rejects(renderer.root.findByType('test-thread').props.onSend(text), isMessageNotSentError); });
    }
    assert.ok(reads.length >= 3);
    assert.ok(reads.every(args => args.baseUrl === baseUrl && args.request.agent_id === 'qa' && args.request.session_id === 'bound'));
    assert.ok(!operations.some(op => op.kind === 'create_run' || op.kind === 'set_session_acp_option'));
    assert.ok(!operations.some(op => op.kind === 'upload_image'));
    assert.equal(renderer.root.findByType('test-reference-picker').props.file, reference);
    assert.equal(renderer.root.findAllByProps({ 'data-session-policy': 'revoked' }).length, 1);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    [globalThis.window, globalThis.localStorage, globalThis.__desktopTestInvoke,
      globalThis.__desktopPolicyRead, globalThis.IS_REACT_ACT_ENVIRONMENT] = previous;
  }
});

test('an active run reconciles its persisted messages by run identity without hiding older identical messages', async () => {
  const previousWindow = globalThis.window;
  const previousStorage = globalThis.localStorage;
  const previousInvoke = globalThis.__desktopTestInvoke;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const timers = new Map();
  let nextTimer = 0;
  globalThis.window = { setTimeout(callback, delay) { const id = ++nextTimer; timers.set(id, { callback, delay }); return id; },
    clearTimeout(id) { timers.delete(id); }, addEventListener() {}, removeEventListener() {} };
  globalThis.localStorage = { getItem: () => null, setItem() {} };
  const previous = { id: 'older-message', role: 'user', content: 'same text', run_id: 'older-run' };
  const current = { id: 'current-message', role: 'user', content: 'same text', run_id: 'run-1' };
  const assistant = { id: 'assistant-message', role: 'assistant', content: 'done', run_id: 'run-1' };
  let created = false;
  let finished = false;
  let createdCount = 0;
  globalThis.__desktopTestInvoke = async (command, args) => {
    if (command === 'cuemesh_discover') return { base_url: 'http://127.0.0.1:7474', token_required: false };
    const operation = args.request;
    let data;
    switch (operation.kind) {
      case 'agents': data = { agents: [{ id: 'agent', type: 'generic', name: 'Agent', capabilities: { acp: 'supported' } }] }; break;
      case 'runtimes': data = { runtimes: [{ agent_id: 'agent', entrypoints: { acp: { available: true } },
        runtime_contract: { id: 'fixture', kind: 'agent', registered: true, execution: 'native', options_source: null,
          availability: { command: 'resolved', command_available: true, login: 'unknown' }, capabilities: { prompt: true } } }] }; break;
      case 'sessions': data = { sessions: [{ id: 'session-1', agent_id: 'agent' }] }; break;
      case 'runs': data = { runs: [] }; break;
      case 'dcc_instances': data = { instances: [] }; break;
      case 'messages': data = { messages: created ? [previous, current, ...(finished ? [assistant] : [])] : [previous], event_cursor: created ? 2 : -1 }; break;
      case 'create_run': created = true; createdCount += 1; data = { id: 'run-1', session_id: 'session-1', agent_id: 'agent', kind: 'prompt', status: 'running' }; break;
      case 'run': data = { id: 'run-1', session_id: 'session-1', agent_id: 'agent', kind: 'prompt', status: finished ? 'completed' : 'running' }; break;
      case 'events': data = { events: created ? [
        { seq: 1, event_type: 'message.created', data: { run_id: 'run-1', message_id: 'current-message', role: 'user' } },
        { seq: 2, event_type: 'prompt.delta', data: { run_id: 'run-1', delta: 'done' } },
      ].filter((event) => event.seq > operation.after) : [], next_after: created ? 2 : -1 }; break;
      default: throw new Error(`Unexpected request: ${operation.kind}`);
    }
    return { data, revision: null };
  };
  let renderer;
  try {
    const Component = await loadCueMeshComponent();
    await act(async () => { renderer = create(React.createElement(Component, { visible: true, onManageLocal() {} })); });
    await act(async () => { renderer.root.findByType('test-sidebar').props.onSession('session-1'); await flushTasks(); });
    let sendPromise;
    await act(async () => { sendPromise = renderer.root.findByType('test-thread').props.onSend('same text'); await flushTasks(); });
    assert.equal(createdCount, 1);
    const replayTimer = [...timers].find(([, timer]) => timer.delay === 600);
    assert.ok(replayTimer, 'session replay must continue while the run is active');
    await act(async () => { timers.delete(replayTimer[0]); replayTimer[1].callback(); await flushTasks(); });
    const thread = renderer.root.findByType('test-thread');
    assert.equal(thread.props.pending.input, 'same text');
    assert.equal(thread.props.pending.text, 'done', 'the active run must display its incremental reply');
    assert.deepEqual(thread.props.messages.map(({ id }) => id), ['older-message'],
      'the persisted active-run message must not appear next to its optimistic copy');
    finished = true;
    await act(async () => { await sendPromise; await flushTasks(); });
    assert.deepEqual(renderer.root.findByType('test-thread').props.messages.map(({ id }) => id),
      ['older-message', 'current-message', 'assistant-message']);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.window = previousWindow;
    globalThis.localStorage = previousStorage;
    globalThis.__desktopTestInvoke = previousInvoke;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('a broken stream cursor keeps the accepted run visible as unconfirmed', async () => {
  const previousWindow = globalThis.window;
  const previousStorage = globalThis.localStorage;
  const previousInvoke = globalThis.__desktopTestInvoke;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = { setTimeout: () => 1, clearTimeout() {}, addEventListener() {}, removeEventListener() {} };
  globalThis.localStorage = { getItem: () => null, setItem() {} };
  let created = false;
  globalThis.__desktopTestInvoke = async (command, args) => {
    if (command === 'cuemesh_discover') return { base_url: 'http://127.0.0.1:7474', token_required: false };
    const operation = args.request;
    let data;
    switch (operation.kind) {
      case 'agents': data = { agents: [{ id: 'agent', type: 'claude', name: 'Agent', capabilities: { acp: 'supported' } }] }; break;
      case 'runtimes': data = { runtimes: [{ agent_id: 'agent', entrypoints: { acp: { available: true } } }] }; break;
      case 'sessions': data = { sessions: [{ id: 'session-1', agent_id: 'agent' }] }; break;
      case 'runs': data = { runs: [] }; break;
      case 'dcc_instances': data = { instances: [] }; break;
      case 'options': data = { models: [], efforts: [], tiers: [] }; break;
      case 'messages': data = { messages: created ? [{ id: 'user-1', role: 'user', content: 'fixture', run_id: 'run-1' }] : [], event_cursor: -1 }; break;
      case 'create_run': created = true; data = { id: 'run-1', session_id: 'session-1', agent_id: 'agent', kind: 'prompt', status: 'running' }; break;
      case 'run': data = { id: 'run-1', session_id: 'session-1', kind: 'prompt', status: 'running' }; break;
      case 'events': data = { next_after: -1, events: created ? [{ event_type: 'prompt.delta', data: { run_id: 'run-1', delta: 'duplicate' } }] : [] }; break;
      default: throw new Error(`Unexpected request: ${operation.kind}`);
    }
    return { data, revision: null };
  };
  let renderer;
  try {
    const Component = await loadCueMeshComponent();
    await act(async () => { renderer = create(React.createElement(Component, { visible: true, onManageLocal() {} })); });
    await act(async () => { renderer.root.findByType('test-sidebar').props.onSession('session-1'); await flushTasks(); });
    await act(async () => { await renderer.root.findByType('test-thread').props.onSend('fixture'); });
    assert.equal(renderer.root.findByType('test-thread').props.messages.filter((message) => message.id === 'user-1').length, 1);
    assert.equal(renderer.root.findAllByProps({ 'aria-label': '未确认的消息' }).length, 1,
      'the accepted run can still be active after monitoring fails');
    assert.ok(renderer.root.findAllByProps({ role: 'alert' }).some((item) => textContent(item).includes('任务可能仍在 CueMesh 服务端运行')));
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.window = previousWindow;
    globalThis.localStorage = previousStorage;
    globalThis.__desktopTestInvoke = previousInvoke;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('replay cursor errors are visible and clear after a valid retry', async () => {
  const previousWindow = globalThis.window;
  const previousStorage = globalThis.localStorage;
  const previousInvoke = globalThis.__desktopTestInvoke;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const timers = new Map();
  let nextTimer = 0;
  globalThis.window = { setTimeout(callback, delay) { const id = ++nextTimer; timers.set(id, { callback, delay }); return id; },
    clearTimeout(id) { timers.delete(id); }, addEventListener() {}, removeEventListener() {} };
  globalThis.localStorage = { getItem: () => null, setItem() {} };
  let invalid = true;
  globalThis.__desktopTestInvoke = async (command, args) => {
    if (command === 'cuemesh_discover') return { base_url: 'http://127.0.0.1:7474', token_required: false };
    const data = ({
      agents: { agents: [{ id: 'agent', type: 'claude', name: 'Agent', capabilities: { acp: 'supported' } }] },
      runtimes: { runtimes: [{ agent_id: 'agent', entrypoints: { acp: { available: true } } }] },
      sessions: { sessions: [{ id: 'session-1', agent_id: 'agent' }] }, runs: { runs: [] },
      dcc_instances: { instances: [] }, options: { models: [], efforts: [], tiers: [] },
      messages: { messages: [], event_cursor: -1 },
      events: { next_after: -1, events: invalid ? [{ event_type: 'prompt.delta', data: { run_id: 'run', delta: 'replayed' } }] : [] },
    })[args.request.kind];
    if (!data) throw new Error(`Unexpected request: ${args.request.kind}`);
    return { data, revision: null };
  };
  let renderer;
  try {
    const Component = await loadCueMeshComponent();
    await act(async () => { renderer = create(React.createElement(Component, { visible: true, onManageLocal() {} })); });
    await act(async () => { renderer.root.findByType('test-sidebar').props.onSession('session-1'); await flushTasks(); });
    assert.ok(renderer.root.findAllByProps({ role: 'status' }).some((item) => textContent(item).includes('会话事件顺序异常')));
    const retry = [...timers].find(([, timer]) => timer.delay === 2000);
    assert.ok(retry, 'the invalid replay must be retried');
    invalid = false;
    await act(async () => { timers.delete(retry[0]); retry[1].callback(); await flushTasks(); });
    assert.equal(renderer.root.findAllByProps({ role: 'status' }).some((item) => textContent(item).includes('会话事件顺序异常')), false);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.window = previousWindow;
    globalThis.localStorage = previousStorage;
    globalThis.__desktopTestInvoke = previousInvoke;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('a disappeared DCC target cannot be used for a new message', async () => {
  const previousWindow = globalThis.window;
  const previousStorage = globalThis.localStorage;
  const previousInvoke = globalThis.__desktopTestInvoke;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  let onFocus;
  let instances = [{ id: 'dcc-1', app: 'maya', label: 'Maya', instance_type: 'maya' }];
  const operations = [];
  globalThis.window = { setTimeout: () => 1, clearTimeout() {},
    addEventListener: (name, callback) => { if (name === 'focus') onFocus = callback; }, removeEventListener() {} };
  globalThis.localStorage = { getItem: () => null, setItem() {} };
  globalThis.__desktopTestInvoke = async (command, args) => {
    if (command === 'cuemesh_discover') return { base_url: 'http://127.0.0.1:7474', token_required: false };
    const operation = args.request;
    operations.push(operation);
    const data = ({
      agents: { agents: [{ id: 'agent', type: 'generic', name: 'Agent', capabilities: { acp: 'supported' } }] },
      runtimes: { runtimes: [{ agent_id: 'agent', entrypoints: { acp: { available: true } } }] },
      sessions: { sessions: [] }, runs: { runs: [] }, options: { models: [], efforts: [], tiers: [] },
      dcc_instances: { instances },
    })[operation.kind];
    if (!data) throw new Error(`Unexpected request: ${operation.kind}`);
    return { data, revision: null };
  };
  let renderer;
  try {
    const Component = await loadCueMeshComponent();
    await act(async () => { renderer = create(React.createElement(Component, { visible: true, onManageLocal() {} })); });
    await act(async () => renderer.root.findByType('test-thread').props.targets.onSelect('dcc-1'));
    assert.equal(renderer.root.findByType('test-thread').props.targets.selectedId, 'dcc-1');
    instances = [];
    await act(async () => { onFocus(); await flushTasks(); });
    const thread = renderer.root.findByType('test-thread');
    assert.equal(thread.props.enabled, false);
    await act(async () => assert.rejects(thread.props.onSend('test'), isMessageNotSentError));
    assert.equal(operations.some(({ kind }) => kind === 'create_run' || kind === 'dcc_context'), false);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.window = previousWindow;
    globalThis.localStorage = previousStorage;
    globalThis.__desktopTestInvoke = previousInvoke;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('slow model discovery does not lock navigation or leak options across sessions', async () => {
  const previousWindow = globalThis.window;
  const previousStorage = globalThis.localStorage;
  const previousInvoke = globalThis.__desktopTestInvoke;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = { setTimeout: () => 1, clearTimeout() {}, addEventListener() {}, removeEventListener() {} };
  globalThis.localStorage = { getItem: () => null, setItem() {} };
  const slow = deferred();
  const fast = deferred();
  const operations = [];
  const option = (value) => ({ id: 'model', name: 'Model', category: 'model', currentValue: value,
    options: [{ value, name: value }] });
  globalThis.__desktopTestInvoke = async (command, args) => {
    if (command === 'cuemesh_discover') return { base_url: 'http://127.0.0.1:7474', token_required: false };
    const operation = args.request;
    operations.push(operation);
    if (operation.kind === 'session_acp_options' && operation.session_id === 'slow') return slow.promise;
    if (operation.kind === 'session_acp_options' && operation.session_id === 'fast') return fast.promise;
    const data = ({
      agents: { agents: [{ id: 'agent', type: 'generic', name: 'Agent', capabilities: { acp: 'supported' } }] },
      runtimes: { runtimes: [{ agent_id: 'agent', entrypoints: { acp: { available: true } } }] },
      sessions: { sessions: [{ id: 'slow', agent_id: 'agent' }, { id: 'fast', agent_id: 'agent' }] },
      runs: { runs: [] }, options: { models: [], efforts: [], tiers: [] }, dcc_instances: { instances: [] },
      messages: { messages: [], event_cursor: -1 }, session_acp_options: { configOptions: [option('fast-model')] },
    })[operation.kind];
    if (!data) throw new Error(`Unexpected request: ${operation.kind}`);
    return { data, revision: null };
  };
  let renderer;
  try {
    const Component = await loadCueMeshComponent();
    await act(async () => { renderer = create(React.createElement(Component, { visible: true, onManageLocal() {} })); });
    await act(async () => { renderer.root.findByType('test-sidebar').props.onSession('slow'); });
    const sidebar = renderer.root.findByType('test-sidebar');
    assert.equal(sidebar.props.navigationLocked, false, 'a slow options read must not freeze navigation');
    assert.equal(renderer.root.findByType('test-thread').props.enabled, false,
      'sending remains disabled until the current session options are known');
    assert.equal(renderer.root.findByType('test-thread').props.inputEnabled, true,
      'the user can prepare a draft while model discovery is running');
    await act(async () => { renderer.root.findByType('test-input').props.onChange('draft while loading'); });
    assert.equal(renderer.root.findByType('test-input').props.value, 'draft while loading');
    await act(async () => {
      await assert.rejects(renderer.root.findByType('test-thread').props.onSend('draft while loading'), isMessageNotSentError);
    });
    assert.equal(operations.some((operation) => operation.kind === 'create_run'), false,
      'a loading options request must never submit the draft');
    assert.ok(renderer.root.findAllByProps({ role: 'status' }).some((node) => textContent(node).includes('正在读取模型选项')));
    await act(async () => { sidebar.props.onSession('fast'); });
    await act(async () => { renderer.root.findByType('test-input').props.onChange('fast session draft'); });
    await act(async () => { slow.resolve({ data: { configOptions: [option('old-model')] }, revision: null }); });
    assert.equal(renderer.root.findAllByProps({ 'aria-label': '模型' }).length, 0,
      'an old session must not populate the new session options');
    await act(async () => { fast.resolve({ data: { configOptions: [option('fast-model')] }, revision: null }); });
    assert.equal(renderer.root.findByProps({ 'aria-label': '模型' }).props.value, 'fast-model');
    assert.equal(renderer.root.findByType('test-input').props.value, 'fast session draft',
      'the draft remains after model discovery completes');
    assert.equal(renderer.root.findByType('test-thread').props.enabled, true);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.window = previousWindow;
    globalThis.localStorage = previousStorage;
    globalThis.__desktopTestInvoke = previousInvoke;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('explains a slow first option read without implying the Agent is broken', async () => {
  const previousWindow = globalThis.window;
  const previousStorage = globalThis.localStorage;
  const previousInvoke = globalThis.__desktopTestInvoke;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const timers = new Map();
  let nextTimer = 0;
  globalThis.window = {
    setTimeout(callback, delay) { const id = ++nextTimer; timers.set(id, { callback, delay }); return id; },
    clearTimeout(id) { timers.delete(id); }, addEventListener() {}, removeEventListener() {},
  };
  globalThis.localStorage = { getItem: () => null, setItem() {} };
  const options = deferred();
  const option = { id: 'model', name: 'Model', category: 'model', currentValue: 'ready-model',
    options: [{ value: 'ready-model', name: 'Ready' }] };
  globalThis.__desktopTestInvoke = async (command, args) => {
    if (command === 'cuemesh_discover') return { base_url: 'http://127.0.0.1:7474', token_required: false };
    const operation = args.request;
    if (operation.kind === 'session_acp_options') return options.promise;
    const data = ({
      agents: { agents: [{ id: 'agent', type: 'generic', name: 'Agent', capabilities: { acp: 'supported' } }] },
      runtimes: { runtimes: [{ agent_id: 'agent', entrypoints: { acp: { available: true } } }] },
      sessions: { sessions: [{ id: 'cold', agent_id: 'agent' }] },
      runs: { runs: [] }, options: { models: [], efforts: [], tiers: [] }, dcc_instances: { instances: [] },
      messages: { messages: [], event_cursor: -1 },
    })[operation.kind];
    if (!data) throw new Error(`Unexpected request: ${operation.kind}`);
    return { data, revision: null };
  };
  let renderer;
  try {
    const Component = await loadCueMeshComponent();
    await act(async () => { renderer = create(React.createElement(Component, { visible: true, onManageLocal() {} })); });
    await act(async () => { renderer.root.findByType('test-sidebar').props.onSession('cold'); });
    assert.ok(renderer.root.findAllByProps({ role: 'status' }).some((node) => textContent(node).includes('正在读取模型选项')));
    assert.equal(renderer.root.findAllByProps({ role: 'status' })
      .some((node) => textContent(node).includes('上游初始化可能需要数秒')), false,
    'the cold-start explanation must not appear immediately');
    const slowTimer = [...timers].find(([, item]) => item.delay === 2500);
    assert.ok(slowTimer, 'a delayed cold-start hint must be scheduled');
    await act(async () => { slowTimer[1].callback(); });
    assert.ok(renderer.root.findAllByProps({ role: 'status' })
      .some((node) => textContent(node).includes('上游初始化可能需要数秒')),
    'a long first read must explain the upstream initialization delay');
    assert.equal(renderer.root.findByType('test-thread').props.inputEnabled, true,
      'the explanation must not prevent editing a draft');
    await act(async () => { options.resolve({ data: { configOptions: [option] }, revision: null }); await flushTasks(); });
    assert.equal(renderer.root.findAllByProps({ role: 'status' })
      .some((node) => textContent(node).includes('上游初始化可能需要数秒')), false,
    'the hint must clear once the options are confirmed');
    assert.equal(renderer.root.findAllByType('select').find((item) => item.props['aria-label'] === '模型').props.value,
      'ready-model');
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.window = previousWindow;
    globalThis.localStorage = previousStorage;
    globalThis.__desktopTestInvoke = previousInvoke;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('failed session option discovery never applies a previous catalog choice', async () => {
  const previousWindow = globalThis.window;
  const previousStorage = globalThis.localStorage;
  const previousInvoke = globalThis.__desktopTestInvoke;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = { setTimeout: () => 1, clearTimeout() {}, addEventListener() {}, removeEventListener() {} };
  globalThis.localStorage = { getItem: () => null, setItem() {} };
  const operations = [];
  globalThis.__desktopTestInvoke = async (command, args) => {
    if (command === 'cuemesh_discover') return { base_url: 'http://127.0.0.1:7474', token_required: false };
    const operation = args.request;
    operations.push(operation);
    let data;
    switch (operation.kind) {
      case 'agents': data = { agents: [{ id: 'agent', type: 'generic', name: 'Agent', capabilities: { acp: 'supported' } }] }; break;
      case 'runtimes': data = { runtimes: [{ agent_id: 'agent', entrypoints: { acp: { available: true } },
        runtime_provider: { id: 'legacy', kind: 'agent', registered: true, execution: 'native',
          availability: { command_available: true }, capabilities: { prompt: true, model_options: true, thought_level_options: true } } }] }; break;
      case 'sessions': data = { sessions: [{ id: 'existing', agent_id: 'agent' }] }; break;
      case 'runs': data = { runs: [] }; break;
      case 'options': data = { models: ['catalog-model'], efforts: ['high'], tiers: [] }; break;
      case 'dcc_instances': data = { instances: [] }; break;
      case 'messages': data = { messages: [], event_cursor: -1 }; break;
      case 'session_acp_options': throw new Error('options offline');
      case 'create_run': data = { id: 'run', session_id: 'existing', status: 'running' }; break;
      case 'run': data = { id: 'run', session_id: 'existing', status: 'completed' }; break;
      case 'events': data = { events: [], next_after: operation.after }; break;
      default: throw new Error(`Unexpected request: ${operation.kind}`);
    }
    return { data, revision: null };
  };
  let renderer;
  try {
    const Component = await loadCueMeshComponent();
    await act(async () => { renderer = create(React.createElement(Component, { visible: true, onManageLocal() {} })); await flushTasks(); });
    await act(async () => {
      renderer.root.findByProps({ 'aria-label': '模型' }).props.onChange({ target: { value: 'catalog-model' } });
      renderer.root.findByProps({ 'aria-label': '思考强度' }).props.onChange({ target: { value: 'high' } });
    });
    await act(async () => { renderer.root.findByType('test-sidebar').props.onSession('existing'); await flushTasks(); });
    assert.ok(renderer.root.findAllByType('button').some((button) => button.children.includes('重试模型选项')));
    assert.ok(renderer.root.findAllByProps({ role: 'status' }).some((node) => textContent(node).includes('未确认的选项将沿用会话当前配置')));
    assert.equal(renderer.root.findAllByProps({ 'aria-label': '模型' }).length, 0, 'an unconfirmed catalog choice must not look active');
    await act(async () => { await renderer.root.findByType('test-thread').props.onSend('hello'); });
    const run = operations.find(({ kind }) => kind === 'create_run');
    assert.ok(run);
    assert.equal(run.options?.model, undefined);
    assert.equal(run.options?.effort, undefined);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.window = previousWindow;
    globalThis.localStorage = previousStorage;
    globalThis.__desktopTestInvoke = previousInvoke;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('switching sessions during a model write does not lock navigation or apply the stale result', async () => {
  const previousWindow = globalThis.window;
  const previousStorage = globalThis.localStorage;
  const previousInvoke = globalThis.__desktopTestInvoke;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = { setTimeout: () => 1, clearTimeout() {}, addEventListener() {}, removeEventListener() {} };
  globalThis.localStorage = { getItem: () => null, setItem() {} };
  const firstWrite = deferred();
  const secondRead = deferred();
  let secondReads = 0;
  let writes = 0;
  const option = (value) => ({ id: 'model', name: 'Model', category: 'model', currentValue: value,
    options: [{ value, name: value }] });
  globalThis.__desktopTestInvoke = async (command, args) => {
    if (command === 'cuemesh_discover') return { base_url: 'http://127.0.0.1:7474', token_required: false };
    const operation = args.request;
    let data;
    switch (operation.kind) {
      case 'agents': data = { agents: [{ id: 'agent', type: 'generic', name: 'Agent', capabilities: { acp: 'supported' } }] }; break;
      case 'runtimes': data = { runtimes: [{ agent_id: 'agent',
        entrypoints: { acp: { available: true, controls: { model: 'session_discovery' } } } }] }; break;
      case 'sessions': data = { sessions: [{ id: 'first', agent_id: 'agent' }, { id: 'second', agent_id: 'agent' }] }; break;
      case 'runs': data = { runs: [] }; break;
      case 'options': data = { models: [], efforts: [], tiers: [] }; break;
      case 'dcc_instances': data = { instances: [] }; break;
      case 'messages': data = { messages: [], event_cursor: -1 }; break;
      case 'session_acp_options':
        if (operation.session_id === 'first') data = { configOptions: [option('first-model')] };
        else { secondReads += 1; return secondRead.promise; }
        break;
      case 'set_session_acp_option':
        writes += 1;
        return firstWrite.promise;
      default: throw new Error(`Unexpected request: ${operation.kind}`);
    }
    return { data, revision: null };
  };
  let renderer;
  try {
    const Component = await loadCueMeshComponent();
    await act(async () => { renderer = create(React.createElement(Component, { visible: true, onManageLocal() {} })); });
    await act(async () => { renderer.root.findByType('test-sidebar').props.onSession('first'); await flushTasks(); });
    const firstModel = renderer.root.findByProps({ 'aria-label': '模型' });
    assert.equal(firstModel.props.value, 'first-model');
    await act(async () => {
      firstModel.props.onChange({ target: { value: 'first-written' } });
      await assert.rejects(renderer.root.findByType('test-thread').props.onSend('immediate draft'), isMessageNotSentError,
        'a send in the same event turn must wait for the option write');
      await flushTasks();
    });
    assert.equal(writes, 1);
    assert.equal(renderer.root.findByType('test-thread').props.enabled, false,
      'do not send while the model change is unconfirmed');
    assert.equal(renderer.root.findByType('test-thread').props.inputEnabled, true,
      'an unconfirmed model change must not prevent editing a draft');
    await act(async () => { renderer.root.findByType('test-input').props.onChange('draft while switching'); });
    assert.equal(renderer.root.findByType('test-input').props.value, 'draft while switching');
    await act(async () => {
      await assert.rejects(renderer.root.findByType('test-thread').props.onSend('draft while switching'), isMessageNotSentError);
    });
    const sidebar = renderer.root.findByType('test-sidebar');
    assert.equal(sidebar.props.navigationLocked, false, 'a pending model write must not freeze session navigation');
    await act(async () => { sidebar.props.onSession('second'); await flushTasks(); });
    assert.equal(secondReads, 1, 'the new session must load its own options while the old write is pending');
    await act(async () => {
      firstWrite.resolve({ data: { configOptions: [option('first-written')] }, revision: null });
      await flushTasks();
    });
    assert.equal(renderer.root.findAllByProps({ 'aria-label': '模型' })
      .some((node) => node.props.value === 'first-written'), false,
    'a late write response must not render under the newly selected session');
    await act(async () => {
      secondRead.resolve({ data: { configOptions: [option('second-model')] }, revision: null });
      await flushTasks();
    });
    assert.equal(renderer.root.findByProps({ 'aria-label': '模型' }).props.value, 'second-model');
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.window = previousWindow;
    globalThis.localStorage = previousStorage;
    globalThis.__desktopTestInvoke = previousInvoke;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

const flushTasks = () => new Promise((resolve) => setImmediate(resolve));

async function openStudioSession(t) {
  const previousWindow = globalThis.window;
  const previousStorage = globalThis.localStorage;
  const previousInvoke = globalThis.__desktopTestInvoke;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = { setTimeout: () => 1, clearTimeout() {}, addEventListener() {}, removeEventListener() {} };
  globalThis.localStorage = { getItem: () => null, setItem() {} };
  const operations = [];
  globalThis.__desktopTestInvoke = async (command, args) => {
    if (command === 'cuemesh_discover') return { base_url: 'http://127.0.0.1:7474', token_required: false };
    const operation = args.request;
    operations.push(operation);
    const data = ({
      agents: { agents: [{ id: 'main', type: 'generic', name: 'Agent', capabilities: { acp: 'supported' } }] },
      runtimes: { runtimes: [{ agent_id: 'main', entrypoints: { acp: { available: true } } }] },
      sessions: { sessions: [{ id: 'one', agent_id: 'main' }, { id: 'two', agent_id: 'main' }] },
      runs: { runs: [] }, options: { models: [], efforts: [], tiers: [] }, dcc_instances: { instances: [] },
      messages: { messages: [], event_cursor: -1 }, session_acp_options: { configOptions: [] },
      subagents: { proposal: null, children: [], parent: null },
    })[operation.kind];
    if (!data) throw new Error(`Unexpected request: ${operation.kind}`);
    return { data, revision: null };
  };
  let renderer;
  t.after(async () => {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.window = previousWindow;
    globalThis.localStorage = previousStorage;
    globalThis.__desktopTestInvoke = previousInvoke;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  });
  const Component = await loadCueMeshComponent();
  await act(async () => { renderer = create(React.createElement(Component, { visible: true, onManageLocal() {} })); });
  const selectSession = id => act(async () => {
    renderer.root.findByType('test-sidebar').props.onSession(id);
    await flushTasks();
  });
  await selectSession('one');
  return { root: renderer.root, operations, selectSession };
}

async function pressWorkspaceButton(root, label) {
  const button = root.findAllByType('button').find(item => (item.props['aria-label'] || textContent(item)) === label);
  assert.ok(button, label);
  assert.notEqual(button.props.disabled, true);
  await act(async () => { button.props.onClick(); await flushTasks(); });
}

test('a confirmed web address becomes a draft scoped to its session without creating a run', async t => {
  const { root, operations, selectSession } = await openStudioSession(t);
  await pressWorkspaceButton(root, '切换 DCC 预览');
  const ask = root.findByType('test-studio').props.onAskAgent;
  assert.equal(typeof ask, 'function');
  await act(async () => ask({ address: 'https://example.test/reference' }, { signal: new AbortController().signal }));
  assert.match(root.findByType('test-thread').props.draft.prompt, /https:\/\/example\.test\/reference/);
  assert.equal(operations.some(({ kind }) => kind === 'create_run'), false);
  await selectSession('two');
  assert.equal(root.findByType('test-thread').props.draft, undefined);
});

test('the released workspace keeps the inspector and draft mounted and resets layout on session change', async t => {
  const { root, operations, selectSession } = await openStudioSession(t);
  const press = label => pressWorkspaceButton(root, label);
  const layout = () => root.find(node => typeof node.type === 'string' && node.props['data-live-mode'] != null).props;
  const input = root.findByType('test-input');
  await act(async () => { input.props.onChange('artist draft'); });
  assert.equal(root.findAllByType('test-studio').length, 0);
  await press('切换 DCC 预览');
  const studio = root.findByType('test-studio');
  assert.equal(studio.props.sessionId, 'one');
  await press('放大预览');
  assert.notEqual(layout()['data-live-mode'], 'chat-first');
  await press('固定布局');
  assert.equal(layout()['data-pinned'], 'true');
  const dock = layout()['data-dock-side'];
  await press(dock === 'left' ? '对话靠右' : '对话靠左');
  assert.notEqual(layout()['data-dock-side'], dock);
  await press('恢复对话布局');
  assert.equal(layout()['data-live-mode'], 'chat-first');
  assert.equal(root.findByType('test-input'), input);
  assert.equal(root.findByType('test-studio'), studio);
  assert.equal(input.props.value, 'artist draft');
  await press('放大预览');
  assert.equal(layout()['data-pinned'], 'true');
  await selectSession('two');
  assert.equal(layout()['data-live-mode'], 'chat-first');
  assert.equal(layout()['data-pinned'], 'false');
  assert.equal(operations.some(({ kind }) => kind === 'create_run'), false);
});

test('opens the main Agent overview with scoped live data and loads its Skills from CueMesh', async () => {
  const previousWindow = globalThis.window;
  const previousStorage = globalThis.localStorage;
  const previousInvoke = globalThis.__desktopTestInvoke;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = { setTimeout: () => 1, clearTimeout() {}, addEventListener() {}, removeEventListener() {} };
  globalThis.localStorage = { getItem: () => null, setItem() {} };
  const skillRequest = deferred();
  const requested = [];
  const main = { id: 'main', type: 'generic', name: 'Personal Agent', capabilities: { acp: 'supported' } };
  globalThis.__desktopTestInvoke = async (command, args) => {
    if (command === 'cuemesh_discover') return { base_url: 'http://127.0.0.1:7474', token_required: false };
    const operation = args.request;
    requested.push(operation);
    if (operation.kind === 'agent_skills') return skillRequest.promise;
    const data = ({ agents: { agents: [main] }, sessions: { sessions: [
      { id: 'main-session', agent_id: 'main', title: 'Scene', updated_at: '2026-11-30T00:00:00Z' },
      { id: 'other-session', agent_id: 'other', updated_at: '2026-11-30T00:00:00Z' },
    ] }, runtimes: { runtimes: [{ agent_id: 'main', entrypoints: { acp: { available: true } } }] },
      runs: { runs: [{ id: 'run-main', agent_id: 'main', session_id: 'main-session', status: 'completed' }] },
      options: { models: [], efforts: [], tiers: [] }, dcc_instances: { instances: [] },
      connections: { channels: [{ id: 'feishu-fixture', type: 'feishu', status: { configured: true, connected: false, transport: 'ws' } }] } })[operation.kind];
    if (!data) throw new Error(`Unexpected request: ${operation.kind}`);
    return { data, revision: null };
  };
  let renderer;
  try {
    const Component = await loadCueMeshComponent();
    await act(async () => { renderer = create(React.createElement(Component, { visible: true, onManageLocal() {} })); });
    await act(async () => renderer.root.findByProps({ 'aria-label': '查看主 Agent 概览' }).props.onClick());
    const overview = () => renderer.root.findByType('test-agent-overview');
    assert.equal(overview().props.agent.id, 'main');
    assert.deepEqual(overview().props.sessions.map(({ id }) => id), ['main-session']);
    assert.equal(overview().props.dataStatus.skills, 'loading');
    assert.ok(requested.some((item) => item.kind === 'agent_skills' && item.id === 'main'));
    await act(async () => skillRequest.resolve({ data: { skills: { status: 'supported', items: [
      { id: 'dcc', name: 'DCC', enabled: true, source: 'fixture', drift: false },
    ] } }, revision: null }));
    assert.equal(overview().props.skills.items[0].id, 'dcc');
    assert.equal(overview().props.integrations.state, 'ready');
    assert.equal(overview().props.integrations.channels[0].id, 'feishu-fixture');
    assert.ok(requested.some((item) => item.kind === 'connections'));
    const overviewActions = overview().props;
    await act(async () => overviewActions.onManageConnections());
    assert.equal(renderer.root.findByType('test-settings').props.section, 'connectors');
    await act(async () => overviewActions.onOpenSettings(main));
    assert.equal(renderer.root.findByType('test-settings').props.agentId, 'main');
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.window = previousWindow;
    globalThis.localStorage = previousStorage;
    globalThis.__desktopTestInvoke = previousInvoke;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('routes a structured CueMesh approval event through the view and existing decision endpoint', async () => {
  const previousWindow = globalThis.window;
  const previousStorage = globalThis.localStorage;
  const previousInvoke = globalThis.__desktopTestInvoke;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = { setTimeout: () => 1, clearTimeout() {}, addEventListener() {}, removeEventListener() {} };
  globalThis.localStorage = { getItem: () => null, setItem() {} };

  const requested = [];
  const expiresAt = new Date(Date.now() + 60_000).toISOString();
  const structuredUi = {
    schema: 'cuemesh.ui/v1', source: 'runtime_approval', session_id: 'approval-session', run_id: 'approval-run',
    component: 'runtime_approval', props: {
      approval_id: 'approval-a', expires_at: expiresAt, title: 'Allow scene update?', detail: 'Read one scene value.',
      options: [
        { id: 'allow:one', kind: 'allow_once', label: 'Allow once' },
        { id: 'reject:one', kind: 'reject_once', label: 'Reject' },
      ],
    },
    fallback_text: 'This Agent run requested a permission decision.',
  };
  const main = { id: 'main', type: 'generic', name: 'Personal Agent', capabilities: { acp: 'supported' } };
  globalThis.__desktopTestInvoke = async (command, args) => {
    if (command === 'cuemesh_discover') return { base_url: 'http://127.0.0.1:7474', token_required: false };
    const operation = args.request;
    requested.push(operation);
    let data;
    switch (operation.kind) {
      case 'agents': data = { agents: [main], templates: [] }; break;
      case 'sessions': data = { sessions: [{ id: 'approval-session', agent_id: 'main', title: 'Approval',
        updated_at: '2026-12-01T00:00:00Z' }] }; break;
      case 'runtimes': data = { runtimes: [{ agent_id: 'main', entrypoints: { acp: { available: true } } }] }; break;
      case 'runs': data = { runs: [] }; break;
      case 'options': data = { models: [], efforts: [], tiers: [] }; break;
      case 'dcc_instances': data = { instances: [] }; break;
      case 'session_acp_options': data = { configOptions: [] }; break;
      case 'subagents': data = { proposal: null, children: [], parent: null }; break;
      case 'messages': data = { messages: [], event_cursor: -1 }; break;
      case 'run': data = { id: 'approval-run', session_id: 'approval-session', status: 'running' }; break;
      case 'events': data = operation.after < 1 ? { events: [{
        seq: 1, event_type: 'prompt.approval.requested', data: {
          run_id: 'approval-run', session_id: 'approval-session', approval_id: 'approval-a',
          title: 'Legacy approval title', detail: 'Legacy detail', expires_at: expiresAt,
          options: [
            { id: 'allow:one', kind: 'allow_once', label: 'Run this command' },
            { id: 'reject:one', kind: 'reject_once', label: 'Reject this command' },
          ],
          ui: structuredUi,
        },
      }], next_after: 1 } : { events: [], next_after: operation.after }; break;
      case 'decide_run_approval': {
        const first = requested.filter(({ kind }) => kind === 'decide_run_approval').length === 1;
        data = {
          status: 'resolved', session_id: first ? 'another-chat' : 'approval-session',
          approval_id: 'approval-a', run_id: 'approval-run', option_id: 'allow:one', control: { outcome: 'resolved' },
        };
        break;
      }
      default: throw new Error(`Unexpected request: ${operation.kind}`);
    }
    return { data, revision: null };
  };
  let renderer;
  try {
    const Component = await loadCueMeshComponent();
    await act(async () => {
      renderer = create(React.createElement(Component, { visible: true, onManageLocal() {} }));
      await flushTasks();
    });
    const sidebar = renderer.root.findByType('test-sidebar');
    await act(async () => {
      sidebar.props.onSession('approval-session');
      await flushTasks();
      await flushTasks();
    });
    const card = renderer.root.findByProps({ 'aria-label': 'Agent 操作请求' });
    assert.equal(card.props['data-state'], 'runtime_approval');
    assert.match(textContent(renderer.toJSON()), /Allow scene update\?/);
    assert.doesNotMatch(textContent(renderer.toJSON()), /Legacy approval title/);
    assert.equal(requested.filter(({ kind }) => kind === 'decide_run_approval').length, 0,
      'mounting the approval must not imply consent');

    const allow = card.findByProps({ 'data-option-id': 'allow:one' });
    await act(async () => { allow.props.onClick(); await flushTasks(); });
    const decisions = requested.filter(({ kind }) => kind === 'decide_run_approval');
    assert.deepEqual(decisions, [{
      kind: 'decide_run_approval',
      session_id: 'approval-session',
      run_id: 'approval-run',
      approval_id: 'approval-a',
      option_id: 'allow:one',
    }]);
    const retry = renderer.root.findByProps({ 'data-option-id': 'allow:one' });
    assert.equal(retry.props.disabled, false, 'a foreign receipt must not confirm or lock the card');
    await act(async () => { retry.props.onClick(); await flushTasks(); });
    assert.deepEqual(requested.filter(({ kind }) => kind === 'decide_run_approval'), [decisions[0], decisions[0]]);
    assert.equal(renderer.root.findAllByProps({ 'data-option-id': 'allow:one' }).length, 0,
      'the matching receipt clears the card without waiting for another event');
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.window = previousWindow;
    globalThis.localStorage = previousStorage;
    globalThis.__desktopTestInvoke = previousInvoke;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('preserves drafts and refreshes confirmed model options after local or external runs', async () => {
  const previousWindow = globalThis.window;
  const previousStorage = globalThis.localStorage;
  const previousInvoke = globalThis.__desktopTestInvoke;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const timers = new Map();
  let nextTimer = 0;
  globalThis.window = {
    setTimeout(callback, delay) { const id = ++nextTimer; timers.set(id, { callback, delay }); return id; },
    clearTimeout(id) { timers.delete(id); }, addEventListener() {}, removeEventListener() {},
  };
  globalThis.localStorage = { getItem: () => null, setItem() {} };
  const writes = [];
  let currentModel = 'one';
  let optionReads = 0;
  let currentRuns = [];
  let failRuns = false;
  let failOptions = false;
  let holdWrite = false;
  let failWrite = false;
  let finishWrite;
  let finishCreate;
  let createCount = 0;
  let failRunWithHook = false;
  let failedHookMessage;
  let failPreflight = false;
  let failCreateRun = false;
  let createRunCount = 0;
  const option = (value) => ({ id: 'model', name: 'Model', category: 'model', currentValue: value,
    options: [{ value: 'one', name: 'One' }, { value: 'two', name: 'Two' }, { value: 'three', name: 'Three' }] });
  const effort = { id: 'effort', name: 'Effort', category: 'thought_level',
    options: [{ name: 'Reasoning', options: [{ value: 'high', name: 'High' }] }] };
  globalThis.__desktopTestInvoke = async (command, args) => {
    if (command === 'cuemesh_discover') return { base_url: 'http://127.0.0.1:7474', token_required: false };
    const operation = args.request;
    let data;
    switch (operation.kind) {
      case 'agents': data = { agents: [{ id: 'agent', type: 'custom-plugin', name: 'Agent', capabilities: { acp: 'supported' } }] }; break;
      case 'sessions': data = { sessions: [{ id: 'old', agent_id: 'agent' },
        ...(createCount ? [{ id: 'new', agent_id: 'agent' }] : [])] }; break;
      case 'runtimes': data = { runtimes: [{ agent_id: 'agent', entrypoints: { acp: { available: true, controls: { model: 'session_discovery' } } } }] }; break;
      case 'runs': if (failRuns) throw new Error('offline'); data = { runs: currentRuns }; break;
      case 'options': data = { models: [], efforts: [], tiers: [] }; break;
      case 'dcc_instances': data = { instances: [] }; break;
      case 'create_session':
        createCount += 1;
        return new Promise((resolve) => { finishCreate = () => resolve({ data: { id: 'new', agent_id: 'agent' }, revision: null }); });
      case 'session_acp_options': optionReads += 1; if (failOptions) throw new Error('options offline'); data = { configOptions: [option(operation.session_id === 'old' ? 'unlisted' : currentModel), effort] }; break;
      case 'set_session_acp_option':
        writes.push(operation);
        if (failWrite) throw new Error('CueMesh returned HTTP 400');
        if (holdWrite) return new Promise((resolve) => { finishWrite = () => {
          currentModel = operation.value;
          resolve({ data: { configOptions: [option(currentModel), effort] }, revision: null });
        }; });
        currentModel = operation.value; data = { configOptions: [option(currentModel), effort] }; break;
      case 'create_run':
        createRunCount += 1;
        if (failCreateRun) throw new Error('Unable to reach the CueMesh service');
        if (failRunWithHook) failedHookMessage = { id: 'failed-hook-user', role: 'user', content: operation.content, run_id: 'run' };
        data = { id: 'run', session_id: 'new', kind: 'prompt', status: 'running' }; break;
      case 'run': currentModel = 'three'; data = failRunWithHook
        ? { id: 'run', session_id: 'old', kind: 'prompt', status: 'failed', error: "invalid request: The ACP runtime's UserPromptSubmit hook blocked the prompt. Check the runtime hook status." }
        : { id: 'run', session_id: 'new', kind: 'prompt', status: 'completed' }; break;
      case 'messages':
        if (failPreflight) throw new Error('Unable to reach the CueMesh service');
        data = { messages: failedHookMessage ? [failedHookMessage] : [], event_cursor: -1 }; break;
      case 'events': data = { events: [], next_after: operation.after }; break;
      default: throw new Error(`Unexpected request: ${operation.kind}`);
    }
    return { data, revision: null };
  };
  let renderer;
  try {
    const result = await build({ entryPoints: ['src/windows/main/CueMeshView.tsx'], bundle: true,
      platform: 'node', format: 'esm', write: false, plugins: [mockPlugin], logLevel: 'silent' });
    const module = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);
    await act(async () => { renderer = create(React.createElement(module.default, { visible: true, onManageLocal() {} })); });
    const pollRuns = async () => {
      const timer = [...timers].find(([, item]) => item.delay === 3000);
      assert.ok(timer, 'run polling timer must exist');
      timers.delete(timer[0]);
      await act(async () => { timer[1].callback(); });
    };
    let input = renderer.root.findByType('test-input');
    await act(async () => { input.props.onChange('artist draft'); });
    const modelButton = renderer.root.findAllByType('button').find((button) => button.children.includes('选择模型和思考强度'));
    assert.ok(modelButton);
    await act(async () => { modelButton.props.onClick(); modelButton.props.onClick(); });
    assert.equal(createCount, 1, 'rapid clicks before rerender must create only one session');
    assert.ok(renderer.root.findAllByProps({ role: 'status' }).some((node) => node.children.includes('正在准备模型选项…')),
      'a pending session setup must explain why the control is unavailable');
    failRuns = true;
    await pollRuns();
    failRuns = false;
    await pollRuns();
    assert.equal(renderer.root.findAllByType('button').find((button) => button.children.includes('选择模型和思考强度')).props.disabled, true);
    await act(async () => { modelButton.props.onClick(); });
    assert.equal(createCount, 1, 'do not create another session while the first request is pending');
    await act(async () => { finishCreate(); });
    input = renderer.root.findByType('test-input');
    assert.equal(input.props.value, 'artist draft');
    const select = renderer.root.findAllByType('select').find((item) => item.props['aria-label'] === '模型');
    assert.ok(select);
    const effortSelect = renderer.root.findAllByType('select').find((item) => item.props['aria-label'] === '思考强度');
    assert.equal(effortSelect.props.value, '');
    assert.ok(effortSelect.findAllByType('option').some((item) => item.props.disabled && item.children.includes('当前值未确认')));
    const readsBeforeConfirmedSwitch = optionReads;
    await act(async () => { select.props.onChange({ target: { value: 'two' } }); });
    assert.equal(writes[0].session_id, 'new');
    assert.equal(optionReads, readsBeforeConfirmedSwitch, 'a confirmed response must not trigger a duplicate options read');
    assert.equal(renderer.root.findByType('test-input').props.value, 'artist draft');
    await act(async () => { await renderer.root.findByType('test-thread').props.onSend('hello'); });
    const afterRun = renderer.root.findAllByType('select').find((item) => item.props['aria-label'] === '模型');
    assert.equal(afterRun.props.value, 'three', 'model must reflect the upstream value after the run');
    const beforeExternalRun = optionReads;
    await pressWorkspaceButton(renderer.root, '切换 DCC 预览');
    currentRuns = [{ id: 'external', session_id: 'new', kind: 'prompt', status: 'running' }];
    await pollRuns();
    assert.equal(optionReads, beforeExternalRun, 'do not open options while the external run is active');
    assert.equal(renderer.root.findByType('test-studio').props.chatBusy, true, 'block plan approval while an external run is active');
    currentModel = 'one';
    currentRuns = [];
    await pollRuns();
    assert.ok(optionReads > beforeExternalRun, 'refresh options when the external run finishes');
    assert.equal(renderer.root.findByType('test-studio').props.chatBusy, false);
    assert.equal(renderer.root.findAllByType('select').find((item) => item.props['aria-label'] === '模型').props.value, 'one');
    holdWrite = true;
    const beforeWrite = optionReads;
    await act(async () => {
      const modelSelect = renderer.root.findAllByType('select').find((item) => item.props['aria-label'] === '模型');
      modelSelect.props.onChange({ target: { value: 'two' } });
      modelSelect.props.onChange({ target: { value: 'two' } });
    });
    assert.equal(writes.length, 2, 'rapid changes before rerender must submit only one additional write');
    failRuns = true;
    await pollRuns();
    failRuns = false;
    await pollRuns();
    assert.equal(optionReads, beforeWrite, 'do not read options during an unconfirmed write');
    assert.equal(renderer.root.findAllByType('select').find((item) => item.props['aria-label'] === '模型').props.disabled, true);
    assert.ok(renderer.root.findAllByProps({ role: 'status' }).some((node) => node.children.includes('正在应用模型选项…')),
      'an unconfirmed model change must show a pending status');
    await act(async () => { finishWrite(); });
    assert.equal(renderer.root.findAllByType('select').find((item) => item.props['aria-label'] === '模型').props.value, 'two');
    assert.equal(renderer.root.findAllByProps({ role: 'status' }).some((node) => node.children.includes('正在应用模型选项…')), false,
      'the pending status must clear once the runtime confirms the change');
    holdWrite = false;
    failWrite = true;
    const readsBeforeFailedWrite = optionReads;
    await act(async () => {
      renderer.root.findAllByType('select').find((item) => item.props['aria-label'] === '模型')
        .props.onChange({ target: { value: 'one' } });
      await flushTasks();
    });
    assert.ok(optionReads > readsBeforeFailedWrite, 'a rejected write must refresh the actual session settings');
    assert.equal(renderer.root.findAllByType('select').find((item) => item.props['aria-label'] === '模型').props.value, 'two');
    assert.ok(renderer.root.findAllByProps({ role: 'alert' }).some((item) => textContent(item).includes('更改未确认')),
      'the user must see that the option change was not confirmed');
    assert.ok(!renderer.root.findAllByProps({ role: 'alert' }).some((item) => textContent(item).includes('HTTP 400')),
      'the user should receive an actionable message instead of a transport error');
    failWrite = false;
    currentRuns = [{ id: 'external-2', session_id: 'new', kind: 'prompt', status: 'running' }];
    await pollRuns();
    failOptions = true;
    currentModel = 'three';
    currentRuns = [];
    await pollRuns();
    assert.equal(renderer.root.findAllByType('select').find((item) => item.props['aria-label'] === '模型').props.disabled, true);
    const retry = renderer.root.findAllByType('button').find((item) => item.children.includes('重试模型选项'));
    assert.ok(retry, 'failed refresh must be visible and retryable');
    failOptions = false;
    await act(async () => { retry.props.onClick(); });
    assert.equal(renderer.root.findAllByType('select').find((item) => item.props['aria-label'] === '模型').props.value, 'three');
    await act(async () => { renderer.root.findByType('test-sidebar').props.onSession('old'); });
    assert.equal(renderer.root.findByType('test-input').props.value, '');
    const oldModel = renderer.root.findAllByType('select').find((item) => item.props['aria-label'] === '模型');
    assert.equal(oldModel.props.value, 'unlisted');
    assert.ok(oldModel.findAllByType('option').some((item) => item.props.disabled && item.props.value === 'unlisted'));
    failRunWithHook = true;
    await act(async () => { await renderer.root.findByType('test-thread').props.onSend('try again'); });
    const alert = renderer.root.findAllByProps({ role: 'alert' }).find((item) => item.children.join('').includes('UserPromptSubmit'));
    assert.ok(alert, 'a blocked hook should produce an actionable message');
    assert.match(alert.children.join(''), /运行时报告 UserPromptSubmit hook 阻断/);
    assert.equal(renderer.root.findByType('test-thread').props.messages.filter(({ id }) => id === 'failed-hook-user').length, 1,
      'the failed run must retain one persisted user message');
    assert.equal(renderer.root.findByType('test-thread').props.pending, undefined);
    failRunWithHook = false;
    failPreflight = true;
    const beforeUnsent = createRunCount;
    await act(async () => {
      await assert.rejects(renderer.root.findByType('test-thread').props.onSend('unsent draft'), isMessageNotSentError);
    });
    assert.equal(createRunCount, beforeUnsent, 'preflight failure must not start a run');
    failPreflight = false;
    failCreateRun = true;
    await act(async () => { await renderer.root.findByType('test-thread').props.onSend('uncertain draft'); });
    assert.equal(createRunCount, beforeUnsent + 1);
    assert.ok(renderer.root.findAllByProps({ role: 'alert' }).some((item) => item.children.join('').includes('任务可能仍在 CueMesh 服务端运行')));
    await act(async () => { await renderer.root.findByType('test-thread').props.onSend('another uncertain draft'); });
    const countAfterUncertain = createRunCount;
    let notices = renderer.root.findAllByProps({ 'aria-label': '未确认的消息' });
    assert.equal(notices.length, 2, 'keep each ambiguous submission separately');
    assert.equal(notices[0].findByType('pre').children.join(''), 'uncertain draft');
    assert.equal(notices[1].findByType('pre').children.join(''), 'another uncertain draft');
    await act(async () => { renderer.root.findByType('test-sidebar').props.onSession('new'); });
    assert.equal(renderer.root.findAllByProps({ 'aria-label': '未确认的消息' }).length, 0, 'do not expose another session’s message');
    await act(async () => { renderer.root.findByType('test-sidebar').props.onSession('old'); });
    notices = renderer.root.findAllByProps({ 'aria-label': '未确认的消息' });
    assert.equal(notices.length, 2);
    await act(async () => { notices[0].findByType('button').props.onClick(); });
    let thread = renderer.root.findByType('test-thread');
    assert.equal(thread.props.draft.prompt, 'uncertain draft');
    assert.equal(createRunCount, countAfterUncertain, 'restoring a draft must not send another run');
    await act(async () => { renderer.root.findByType('test-sidebar').props.onSession('new'); });
    assert.equal(renderer.root.findByType('test-thread').props.draft, undefined, 'a queued recovery must stay in its original session');
    await act(async () => { renderer.root.findByType('test-sidebar').props.onSession('old'); });
    thread = renderer.root.findByType('test-thread');
    assert.equal(thread.props.draft.prompt, 'uncertain draft');
    await act(async () => { thread.props.onDraftApplied(thread.props.draft); });
    notices = renderer.root.findAllByProps({ 'aria-label': '未确认的消息' });
    assert.equal(notices.length, 1);
    assert.equal(notices[0].findByType('pre').children.join(''), 'another uncertain draft');
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.window = previousWindow;
    globalThis.localStorage = previousStorage;
    globalThis.__desktopTestInvoke = previousInvoke;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('stopping a disconnected run preserves its input without resending it', async () => {
  const previousWindow = globalThis.window;
  const previousStorage = globalThis.localStorage;
  const previousInvoke = globalThis.__desktopTestInvoke;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = { setTimeout: () => 1, clearTimeout() {}, addEventListener() {}, removeEventListener() {} };
  globalThis.localStorage = { getItem: () => null, setItem() {} };
  let runsCreated = 0;
  globalThis.__desktopTestInvoke = async (command, args) => {
    if (command === 'cuemesh_discover') return { base_url: 'http://127.0.0.1:7474', token_required: false };
    const operation = args.request;
    let data;
    switch (operation.kind) {
      case 'agents': data = { agents: [{ id: 'agent', type: 'generic', name: 'Agent', capabilities: { acp: 'supported' } }] }; break;
      case 'sessions': data = { sessions: [] }; break;
      case 'runtimes': data = { runtimes: [{ agent_id: 'agent', entrypoints: { acp: { available: true, controls: { model: 'run_options' } } } }] }; break;
      case 'runs': data = { runs: [] }; break;
      case 'options': data = { models: [], efforts: [], tiers: [] }; break;
      case 'dcc_instances': data = { instances: [] }; break;
      case 'create_session': data = { id: 'session', agent_id: 'agent' }; break;
      case 'messages': data = { messages: [], event_cursor: -1 }; break;
      case 'create_run': runsCreated += 1; data = { id: 'run', session_id: 'session', kind: 'prompt', status: 'running' }; break;
      case 'run': throw new Error('Unable to reach the CueMesh service');
      case 'events': data = { events: [], next_after: operation.after }; break;
      default: throw new Error(`Unexpected request: ${operation.kind}`);
    }
    return { data, revision: null };
  };
  let renderer;
  try {
    const result = await build({ entryPoints: ['src/windows/main/CueMeshView.tsx'], bundle: true,
      platform: 'node', format: 'esm', write: false, plugins: [mockPlugin], logLevel: 'silent' });
    const component = (await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`)).default;
    await act(async () => { renderer = create(React.createElement(component, { visible: true, onManageLocal() {} })); });
    let pending;
    await act(async () => { pending = renderer.root.findByType('test-thread').props.onSend('check this scene'); });
    const stopWaiting = renderer.root.findAllByType('button').find((button) => button.children.includes('停止等待'));
    assert.ok(stopWaiting, 'a disconnected run should offer to stop waiting');
    await act(async () => { stopWaiting.props.onClick(); await pending; });
    const notice = renderer.root.findByProps({ 'aria-label': '未确认的消息' });
    assert.equal(notice.findByType('pre').children.join(''), 'check this scene');
    assert.equal(runsCreated, 1, 'stopping observation must not start another run');
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.window = previousWindow;
    globalThis.localStorage = previousStorage;
    globalThis.__desktopTestInvoke = previousInvoke;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('WorkBuddy Enterprise sends text only and hides unsupported local controls', async () => {
  const previousWindow = globalThis.window;
  const previousStorage = globalThis.localStorage;
  const previousInvoke = globalThis.__desktopTestInvoke;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = { setTimeout: () => 1, clearTimeout() {}, addEventListener() {}, removeEventListener() {} };
  globalThis.localStorage = { getItem: () => null, setItem() {} };
  const operations = [];
  let configured = true;
  globalThis.__desktopTestInvoke = async (command, args) => {
    if (command === 'cuemesh_discover') return { base_url: 'http://127.0.0.1:7474', token_required: false };
    const operation = args.request;
    operations.push(operation);
    let data;
    switch (operation.kind) {
      case 'agents': data = { agents: [{ id: 'workbuddy-enterprise', type: 'workbuddy', name: 'WorkBuddy', capabilities: { acp: 'supported' } }] }; break;
      case 'sessions': data = { sessions: [] }; break;
      case 'runtimes': data = { runtimes: [{ agent_id: 'workbuddy-enterprise', entrypoints: { acp: { transport: 'workbuddy-enterprise-acp', available: configured, runtime_configurable: true } } }] }; break;
      case 'runs': data = { runs: [] }; break;
      case 'options': data = { models: [], efforts: [], tiers: [] }; break;
      case 'dcc_instances': data = { instances: [{ id: 'dcc', label: 'Maya', app: 'maya' }] }; break;
      case 'create_session': data = { id: 'remote-chat', agent_id: 'workbuddy-enterprise' }; break;
      case 'messages': data = { messages: [], event_cursor: -1 }; break;
      case 'create_run': data = { id: 'run', session_id: 'remote-chat', kind: 'prompt', status: 'running' }; break;
      case 'run': data = { id: 'run', session_id: 'remote-chat', kind: 'prompt', status: 'completed' }; break;
      case 'events': data = { events: [], next_after: operation.after }; break;
      default: throw new Error(`Unexpected request: ${operation.kind}`);
    }
    return { data, revision: null };
  };
  let renderer;
  try {
    const result = await build({ entryPoints: ['src/windows/main/CueMeshView.tsx'], bundle: true,
      platform: 'node', format: 'esm', write: false, plugins: [mockPlugin], logLevel: 'silent' });
    const component = (await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`)).default;
    await act(async () => { renderer = create(React.createElement(component, { visible: true, onManageLocal() {} })); });
    let thread = renderer.root.findByType('test-thread');
    assert.equal(thread.props.enabled, true);
    assert.equal(thread.props.targets, undefined);
    assert.equal(renderer.root.findAllByType('test-reference-picker').length, 0);
    assert.equal(renderer.root.findAllByType('test-studio').length, 0);
    assert.equal(renderer.root.findAllByProps({ 'aria-label': '切换 DCC 预览' }).length, 0);
    assert.equal(renderer.root.findAllByType('button').filter((item) => item.children.includes('选择模型和思考强度')).length, 0);
    await act(async () => { await thread.props.onSend('hello'); });
    const run = operations.find((item) => item.kind === 'create_run');
    assert.equal(run.context.kind, 'runtime');
    assert.deepEqual(run.options, {});
    assert.ok(!operations.some((item) => ['dcc_context', 'upload_image', 'session_acp_options'].includes(item.kind)));
    await act(async () => renderer.unmount());
    renderer = undefined;
    configured = false;
    await act(async () => { renderer = create(React.createElement(component, { visible: true, onManageLocal() {} })); });
    assert.equal(renderer.root.findAllByType('test-thread').length, 0,
      'an unconfigured remote connection must not become the default main conversation');
    assert.equal(renderer.root.findByType('test-sidebar').props.mainAgentId, undefined);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.window = previousWindow;
    globalThis.localStorage = previousStorage;
    globalThis.__desktopTestInvoke = previousInvoke;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('provider option switches require explicit flags and avoid unadvertised ACP reads', async () => {
  const previousWindow = globalThis.window;
  const previousStorage = globalThis.localStorage;
  const previousInvoke = globalThis.__desktopTestInvoke;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = { setTimeout: () => 1, clearTimeout() {}, addEventListener() {}, removeEventListener() {} };
  globalThis.localStorage = { getItem: () => null, setItem() {} };
  const operations = [];
  let providerCapabilities = {
    prompt: true, model_options: false, thought_level_options: false,
    dcc_context: false, reference_images: false, runtime_approvals: false,
    subagent_parent: false, subagent_target: false, subagent_dcc_read_target: false,
  };
  let providerNative = false;
  let providerAvailable = true;
  globalThis.__desktopTestInvoke = async (command, args) => {
    if (command === 'cuemesh_discover') return { base_url: 'http://127.0.0.1:7474', token_required: false };
    const operation = args.request;
    operations.push(operation);
    let data;
    switch (operation.kind) {
      case 'agents': data = { agents: [{ id: 'provider-agent', type: 'custom-plugin', name: 'Provider Agent', capabilities: { acp: 'unsupported' } }] }; break;
      case 'sessions': data = { sessions: [] }; break;
      case 'runtimes': data = { runtimes: [{
        agent_id: 'provider-agent',
        entrypoints: { acp: { available: providerNative ? providerAvailable : false } },
        runtime_provider: {
          id: providerNative ? 'codex-app-server' : 'provider-7', kind: 'agent', registered: true, capabilities: providerCapabilities,
          ...(providerNative ? {
            execution: 'native',
            availability: {
              command: providerAvailable ? 'resolved' : 'not_found',
              command_available: providerAvailable, login: 'unknown',
            },
          } : {}),
        },
      }] }; break;
      case 'runs': data = { runs: [] }; break;
      case 'dcc_instances': data = { instances: [] }; break;
      case 'options': data = { models: ['catalog-model'], efforts: ['high'], tiers: [] }; break;
      case 'create_session': data = { id: 'provider-session', agent_id: 'provider-agent' }; break;
      case 'session_acp_options': data = { configOptions: [
        { id: 'model', name: 'Model', category: 'model', currentValue: 'catalog-model', options: [{ value: 'catalog-model', name: 'Catalog Model' }] },
        { id: 'effort', name: 'Effort', category: 'thought_level', currentValue: 'high', options: [{ value: 'high', name: 'High' }] },
      ] }; break;
      case 'messages': data = { messages: [], event_cursor: -1 }; break;
      case 'create_run': data = { id: 'run', session_id: 'provider-session', kind: 'prompt', status: 'completed' }; break;
      case 'run': data = { id: 'run', session_id: 'provider-session', kind: 'prompt', status: 'completed' }; break;
      case 'events': data = { events: [], next_after: operation.after }; break;
      default: throw new Error(`Unexpected request: ${operation.kind}`);
    }
    return { data, revision: null };
  };
  let renderer;
  try {
    const result = await build({ entryPoints: ['src/windows/main/CueMeshView.tsx'], bundle: true,
      platform: 'node', format: 'esm', write: false, plugins: [mockPlugin], logLevel: 'silent' });
    const component = (await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`)).default;
    await act(async () => { renderer = create(React.createElement(component, { visible: true, onManageLocal() {} })); });
    const thread = renderer.root.findByType('test-thread');
    assert.equal(thread.props.enabled, true, 'prompt capability alone must enable provider chat');
    assert.equal(renderer.root.findAllByType('button').some((button) => button.children.includes('选择模型和思考强度')), false);
    await act(async () => { await thread.props.onSend('hello'); });
    assert.equal(operations.find((operation) => operation.kind === 'create_session').agent_id, 'provider-agent');
    assert.equal(operations.find((operation) => operation.kind === 'create_run').session_id, 'provider-session');
    assert.ok(!operations.some((operation) => operation.kind === 'options'), 'run option discovery must be skipped');
    assert.ok(!operations.some((operation) => operation.kind === 'session_acp_options'), 'unadvertised provider options must not be read');
    assert.ok(!operations.some((operation) => operation.kind === 'dcc_context'), 'provider-only chats must not bind DCC');

    await act(async () => renderer.unmount());
    renderer = undefined;
    operations.length = 0;
    providerNative = true;
    providerCapabilities = {
      prompt: true, model_options: true, thought_level_options: false,
      dcc_context: true, reference_images: true, runtime_approvals: true,
      subagent_parent: false, subagent_target: false, subagent_dcc_read_target: false,
    };
    await act(async () => {
      renderer = create(React.createElement(component, { visible: true, onManageLocal() {} }));
      await new Promise((resolve) => setImmediate(resolve));
    });
    assert.ok(renderer.root.findAllByProps({ 'aria-label': '模型' }).length > 0, 'model control follows model_options=true');
    assert.equal(renderer.root.findAllByProps({ 'aria-label': '思考强度' }).length, 0, 'thought control follows thought_level_options=false');
    const catalogModel = renderer.root.findAllByType('select').find((node) => node.props['aria-label'] === '模型');
    await act(async () => { catalogModel.props.onChange({ target: { value: 'catalog-model' } }); });
    assert.equal(renderer.root.findAllByType('test-reference-picker').length, 1,
      'reference_images=true restores image input');
    await pressWorkspaceButton(renderer.root, '切换 DCC 预览');
    assert.equal(renderer.root.findAllByType('test-studio').length, 1,
      'dcc_context=true restores DCC controls');
    const optionButton = renderer.root.findAllByType('button')
      .find((button) => button.children.includes('选择模型和思考强度'));
    assert.ok(optionButton);
    await act(async () => {
      optionButton.props.onClick();
      await new Promise((resolve) => setImmediate(resolve));
    });
    assert.ok(operations.some((operation) => operation.kind === 'session_acp_options'), 'advertised model options use session ACP discovery');
    assert.equal(renderer.root.findAllByType('select').filter((node) => node.props['aria-label'] === '模型').length, 1,
      'confirmed session model must replace the legacy per-run model control');
    assert.equal(renderer.root.findAllByProps({ 'aria-label': '思考强度' }).length, 0);
    await act(async () => { await renderer.root.findByType('test-thread').props.onSend('hello again'); });
    assert.equal(operations.find((operation) => operation.kind === 'create_run')?.options?.model, undefined,
      'an earlier legacy selection must not override the confirmed session model');

    await act(async () => renderer.unmount());
    renderer = undefined;
    operations.length = 0;
    providerCapabilities = { ...providerCapabilities, thought_level_options: true };
    await act(async () => {
      renderer = create(React.createElement(component, { visible: true, onManageLocal() {} }));
      await new Promise((resolve) => setImmediate(resolve));
    });
    await act(async () => {
      renderer.root.findAllByType('select').find((node) => node.props['aria-label'] === '思考强度')
        .props.onChange({ target: { value: 'high' } });
    });
    await act(async () => {
      renderer.root.findAllByType('button').find((button) => button.children.includes('选择模型和思考强度')).props.onClick();
      await new Promise((resolve) => setImmediate(resolve));
    });
    assert.equal(renderer.root.findAllByType('select').filter((node) => node.props['aria-label'] === '思考强度').length, 1,
      'confirmed session effort must replace the legacy per-run effort control');
    await act(async () => { await renderer.root.findByType('test-thread').props.onSend('effort check'); });
    assert.equal(operations.find((operation) => operation.kind === 'create_run')?.options?.effort, undefined,
      'an earlier legacy effort must not override the confirmed session effort');

    await act(async () => renderer.unmount());
    renderer = undefined;
    operations.length = 0;
    providerAvailable = false;
    providerCapabilities = { prompt: true };
    await act(async () => {
      renderer = create(React.createElement(component, { visible: true, onManageLocal() {} }));
      await new Promise((resolve) => setImmediate(resolve));
      await new Promise((resolve) => setImmediate(resolve));
    });
    assert.equal(renderer.root.findAllByType('test-thread').length, 0,
      'a registered provider with a missing native command must not be selected');
    assert.ok(operations.some((operation) => operation.kind === 'agents'));
    assert.ok(operations.some((operation) => operation.kind === 'runtimes'));
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.window = previousWindow;
    globalThis.localStorage = previousStorage;
    globalThis.__desktopTestInvoke = previousInvoke;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('an unknown third-party remote provider allows configured text submission without unsupported controls', async () => {
  const previousWindow = globalThis.window;
  const previousStorage = globalThis.localStorage;
  const previousInvoke = globalThis.__desktopTestInvoke;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = { setTimeout: () => 1, clearTimeout() {}, addEventListener() {}, removeEventListener() {} };
  globalThis.localStorage = { getItem: () => null, setItem() {} };
  let configured = true;
  const operations = [];
  globalThis.__desktopTestInvoke = async (command, args) => {
    if (command === 'cuemesh_discover') return { base_url: 'http://127.0.0.1:7474', token_required: false };
    const operation = args.request;
    operations.push(operation);
    let data;
    switch (operation.kind) {
      case 'agents': data = { agents: [{ id: 'remote-agent', type: 'custom-plugin', name: 'Remote Agent', capabilities: { acp: 'supported' } }] }; break;
      case 'sessions': data = { sessions: [] }; break;
      case 'runtimes': data = { runtimes: [{
        agent_id: 'remote-agent',
        entrypoints: { acp: { transport: 'future-remote-rpc', available: false } },
        runtime_provider: {
          id: 'future-remote-provider', kind: 'agent', registered: true, execution: 'remote',
          capabilities: {
            prompt: true, model_options: false, thought_level_options: false,
            dcc_context: false, reference_images: false, runtime_approvals: true,
            subagent_parent: false, subagent_target: false, subagent_dcc_read_target: false,
          },
          availability: {
            configured, can_submit: configured, connection: 'unverified', login: 'unknown',
          },
        },
      }] }; break;
      case 'runs': data = { runs: [] }; break;
      case 'dcc_instances': data = { instances: [] }; break;
      case 'create_session': data = { id: 'remote-session', agent_id: 'remote-agent' }; break;
      case 'messages': data = { messages: [], event_cursor: -1 }; break;
      case 'create_run': data = { id: 'run', session_id: 'remote-session', kind: 'prompt', status: 'completed' }; break;
      case 'run': data = { id: 'run', session_id: 'remote-session', kind: 'prompt', status: 'completed' }; break;
      case 'events': data = { events: [], next_after: operation.after }; break;
      default: throw new Error(`Unexpected request: ${operation.kind}`);
    }
    return { data, revision: null };
  };
  let renderer;
  try {
    const result = await build({ entryPoints: ['src/windows/main/CueMeshView.tsx'], bundle: true,
      platform: 'node', format: 'esm', write: false, plugins: [mockPlugin], logLevel: 'silent' });
    const component = (await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`)).default;
    await act(async () => { renderer = create(React.createElement(component, { visible: true, onManageLocal() {} })); });
    const thread = renderer.root.findByType('test-thread');
    assert.equal(thread.props.enabled, true);
    const controls = textContent(thread);
    assert.match(controls, /远端 Provider/);
    assert.match(controls, /已配置，可尝试发送/);
    assert.match(controls, /登录未确认/);
    assert.doesNotMatch(controls, /在线|已授权/);
    assert.doesNotMatch(controls, /WorkBuddy/);
    assert.equal(renderer.root.findAllByType('test-reference-picker').length, 0);
    assert.equal(renderer.root.findAllByType('test-studio').length, 0);
    assert.equal(renderer.root.findAllByProps({ 'aria-label': '切换 DCC 预览' }).length, 0);
    assert.equal(renderer.root.findAllByProps({ 'aria-label': '模型' }).length, 0);
    assert.equal(renderer.root.findAllByProps({ 'aria-label': '思考强度' }).length, 0);
    assert.ok(!operations.some((operation) => ['options', 'session_acp_options'].includes(operation.kind)));

    await act(async () => { await thread.props.onSend('cloud text'); });
    const run = operations.find((operation) => operation.kind === 'create_run');
    assert.equal(run.session_id, 'remote-session');
    assert.equal(run.context.kind, 'runtime');
    assert.ok(!operations.some((operation) => ['dcc_context', 'upload_image', 'session_acp_options'].includes(operation.kind)));

    await act(async () => renderer.unmount());
    renderer = undefined;
    configured = false;
    operations.length = 0;
    await act(async () => {
      renderer = create(React.createElement(component, { visible: true, onManageLocal() {} }));
      await new Promise((resolve) => setImmediate(resolve));
      await new Promise((resolve) => setImmediate(resolve));
    });
    assert.equal(renderer.root.findAllByType('test-thread').length, 0,
      'an unconfigured cloud task must not be selected');
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.window = previousWindow;
    globalThis.localStorage = previousStorage;
    globalThis.__desktopTestInvoke = previousInvoke;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('a newly created Agent waits for its runtime capabilities before opening chat', async () => {
  const previousWindow = globalThis.window;
  const previousStorage = globalThis.localStorage;
  const previousInvoke = globalThis.__desktopTestInvoke;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = { setTimeout: () => 1, clearTimeout() {}, addEventListener() {}, removeEventListener() {} };
  globalThis.localStorage = { getItem: () => null, setItem() {} };
  let runtimeReads = 0;
  let finishRuntime;
  globalThis.__desktopTestInvoke = async (command, args) => {
    if (command === 'cuemesh_discover') return { base_url: 'http://127.0.0.1:7474', token_required: false };
    const operation = args.request;
    let data;
    switch (operation.kind) {
      case 'agents': data = { agents: [{ id: 'local', type: 'workbuddy', name: 'Local', capabilities: { acp: 'supported' } }] }; break;
      case 'sessions': data = { sessions: [] }; break;
      case 'runtimes':
        runtimeReads += 1;
        if (runtimeReads > 1) return new Promise((resolve) => { finishRuntime = () => resolve({ data: { runtimes: [
          { agent_id: 'local', entrypoints: { acp: { available: true } } },
          { agent_id: 'new-remote', entrypoints: { acp: { transport: 'workbuddy-enterprise-acp', available: true } } },
        ] }, revision: null }); });
        data = { runtimes: [{ agent_id: 'local', entrypoints: { acp: { available: true } } }] }; break;
      case 'runs': data = { runs: [] }; break;
      case 'options': data = { models: [], efforts: [], tiers: [] }; break;
      case 'dcc_instances': data = { instances: [] }; break;
      default: throw new Error(`Unexpected request: ${operation.kind}`);
    }
    return { data, revision: null };
  };
  let renderer;
  try {
    const result = await build({ entryPoints: ['src/windows/main/CueMeshView.tsx'], bundle: true,
      platform: 'node', format: 'esm', write: false, plugins: [mockPlugin], logLevel: 'silent' });
    const component = (await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`)).default;
    await act(async () => { renderer = create(React.createElement(component, { visible: true, onManageLocal() {} })); });
    await act(async () => renderer.root.findByProps({ 'aria-label': '当前 Agent 配置' }).props.onClick());
    await act(async () => renderer.root.findByType('test-settings').props.onCreated({ id: 'new-remote', type: 'workbuddy', name: 'Remote', capabilities: { acp: 'supported' } }));
    assert.ok(renderer.root.findByType('test-settings'), 'stay in settings until capabilities arrive');
    await act(async () => finishRuntime());
    const thread = renderer.root.findByType('test-thread');
    assert.equal(thread.props.targets, undefined);
    assert.equal(renderer.root.findAllByType('test-reference-picker').length, 0);
    assert.equal(renderer.root.findAllByType('button').filter((item) => item.children.includes('选择模型和思考强度')).length, 0);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.window = previousWindow;
    globalThis.localStorage = previousStorage;
    globalThis.__desktopTestInvoke = previousInvoke;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('reference image controls reflect the selected runtime capability', async () => {
  const previousWindow = globalThis.window;
  const previousStorage = globalThis.localStorage;
  const previousInvoke = globalThis.__desktopTestInvoke;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = { setTimeout: () => 1, clearTimeout() {}, addEventListener() {}, removeEventListener() {} };
  globalThis.localStorage = { getItem: () => null, setItem() {} };
  const agents = ['supported', 'unknown', 'unsupported'].map((id) => ({ id, type: 'generic', name: id, capabilities: { acp: 'supported' } }));
  globalThis.__desktopTestInvoke = async (command, args) => {
    if (command === 'cuemesh_discover') return { base_url: 'http://127.0.0.1:7474', token_required: false };
    let data;
    switch (args.request.kind) {
      case 'agents': data = { agents }; break;
      case 'sessions': data = { sessions: [] }; break;
      case 'runtimes': data = { runtimes: agents.map(({ id }) => ({ agent_id: id, entrypoints: { acp: { available: true, image_input: id } } })) }; break;
      case 'runs': data = { runs: [] }; break;
      case 'options': data = { models: [], efforts: [], tiers: [] }; break;
      case 'dcc_instances': data = { instances: [] }; break;
      default: throw new Error(`Unexpected request: ${args.request.kind}`);
    }
    return { data, revision: null };
  };
  let renderer;
  try {
    const result = await build({ entryPoints: ['src/windows/main/CueMeshView.tsx'], bundle: true,
      platform: 'node', format: 'esm', write: false, plugins: [mockPlugin], logLevel: 'silent' });
    const component = (await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`)).default;
    await act(async () => { renderer = create(React.createElement(component, { visible: true, onManageLocal() {} })); });
    assert.equal(renderer.root.findByType('test-reference-picker').props.capability, 'supported');
    await act(async () => renderer.root.findByType('test-sidebar').props.onAgent(agents[1]));
    assert.equal(renderer.root.findByType('test-reference-picker').props.capability, 'unknown');
    await act(async () => renderer.root.findByType('test-sidebar').props.onAgent(agents[2]));
    assert.equal(renderer.root.findAllByType('test-reference-picker').length, 0);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.window = previousWindow;
    globalThis.localStorage = previousStorage;
    globalThis.__desktopTestInvoke = previousInvoke;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('opens an active subagent and returns to its parent without cancelling its run', async () => {
  const previousWindow = globalThis.window;
  const previousStorage = globalThis.localStorage;
  const previousInvoke = globalThis.__desktopTestInvoke;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const timers = new Map();
  let timerId = 0;
  globalThis.window = { setTimeout: (callback, delay) => { const id = ++timerId; timers.set(id, { callback, delay }); return id; },
    clearTimeout(id) { timers.delete(id); }, addEventListener() {}, removeEventListener() {} };
  globalThis.localStorage = { getItem: () => null, setItem() {} };
  const requests = [];
  let finishParent;
  let finishChild;
  let parentFinished = false;
  let childFinished = false;
  let childRunning = true;
  let childMode = 'external';
  const sessions = [{ id: 'parent', agent_id: 'agent' }, { id: 'child', agent_id: 'agent' }];
  globalThis.__desktopTestInvoke = async (command, args) => {
    if (command === 'cuemesh_discover') return { base_url: 'http://127.0.0.1:7474', token_required: false };
    const operation = args.request;
    requests.push(operation);
    let data;
    switch (operation.kind) {
      case 'agents': data = { agents: [{ id: 'agent', type: 'claude', name: 'Agent', capabilities: { acp: 'supported' } }] }; break;
      case 'sessions': data = { sessions }; break;
      case 'runtimes': data = { runtimes: [{ agent_id: 'agent', subagents: { parent: true, target: true }, entrypoints: { acp: { available: true } } }] }; break;
      case 'runs': data = { runs: childRunning ? [{ id: 'child-run', kind: 'prompt', agent_id: 'agent', session_id: 'child', status: 'running' }]
        : [{ id: 'parent-run', kind: 'prompt', agent_id: 'agent', session_id: 'parent', status: 'running' }] }; break;
      case 'options': data = { models: [], efforts: [], tiers: [] }; break;
      case 'dcc_instances': data = { instances: [] }; break;
      case 'messages': data = { messages: [{ id: operation.session_id, role: 'assistant', content: operation.session_id }], event_cursor: -1 }; break;
      case 'events': data = operation.session_id === 'parent' && operation.after < 0
        ? { events: [{ seq: 0, event_type: 'subagent.result', data: { session_id: 'child', run_id: 'earlier-child-run' } }], next_after: 0 }
        : { events: [], next_after: operation.after }; break;
      case 'create_run': data = { id: operation.session_id === 'parent' ? 'parent-run' : 'child-follow', kind: 'prompt', agent_id: 'agent', session_id: operation.session_id, status: 'running' }; break;
      case 'run': return new Promise((resolve) => {
        const finish = () => {
          if (operation.id === 'parent-run') parentFinished = true;
          else childFinished = true;
          resolve({ data: { id: operation.id, status: 'completed' }, revision: null });
        };
        if ((operation.id === 'parent-run' && parentFinished) || (operation.id !== 'parent-run' && childFinished)) finish();
        if (operation.id === 'parent-run') finishParent = finish; else finishChild = finish;
      });
      case 'subagents': data = operation.session_id === 'parent'
        ? { proposal: null, parent: null, children: [{ proposal_id: 'proposal', agent_id: 'agent', session_id: 'child', run_id: 'child-run', label: 'Review', status: 'running',
          dcc_read_scope: { app: 'maya', instance_id: '12345678-90ab-4cde-8f01-234567890abc', gateway_id: 'cuemesh-opaque-gateway' } }] }
        : { proposal: null, parent: { session_id: 'parent', proposal_id: 'proposal', mode: childMode, can_continue: true,
          dcc_read_scope: { app: 'maya', instance_id: '12345678-90ab-4cde-8f01-234567890abc', gateway_id: 'cuemesh-opaque-gateway' } }, children: [] }; break;
      default: throw new Error(`Unexpected request: ${operation.kind}`);
    }
    return { data, revision: null };
  };
  let renderer;
  try {
    const result = await build({ entryPoints: ['src/windows/main/CueMeshView.tsx'], bundle: true,
      platform: 'node', format: 'esm', write: false, plugins: [mockPlugin], logLevel: 'silent' });
    const Component = (await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`)).default;
    await act(async () => { renderer = create(React.createElement(Component, { visible: true, onManageLocal() {} })); });
    await act(async () => renderer.root.findByType('test-sidebar').props.onSession('parent'));
    assert.deepEqual(renderer.root.findByType('test-sidebar').props.sessions.map(({ id }) => id), ['parent'],
      'a backend-confirmed child session must not be shown as a top-level session even when it reuses the Agent ID');
    const subagentToggle = renderer.root.findByProps({ 'aria-label': '切换子智能体列表' });
    await act(async () => subagentToggle.props.onClick());
    const rail = renderer.root.findByProps({ 'aria-label': '子智能体' });
    assert.equal(renderer.root.findAllByProps({ className: 'av-live-launch' }).length, 0);
    let activity = rail.findByType('test-subagents');
    assert.equal(activity.props.state.children[0].session_id, 'child');
    assert.equal(activity.props.resultSessionIds.has('child'), true, 'the parent replays the child result notification');
    let parentSend;
    await act(async () => {
      parentSend = renderer.root.findByType('test-thread').props.onSend('Run in parallel');
      await new Promise((resolve) => setImmediate(resolve));
    });
    assert.ok(finishParent, 'the parent run is still waiting for its status');
    assert.equal(renderer.root.findByType('test-subagents').props.navigationLocked, false);
    await act(async () => activity.props.onOpenSession('child'));
    activity = renderer.root.findByType('test-subagents');
    assert.equal(activity.props.state.children[0].session_id, 'child', 'the rail keeps the verified parent group while a child is open');
    assert.equal(activity.props.selectedSessionId, 'child');
    assert.equal(activity.props.compact, true);
    assert.equal(activity.props.navigationLocked, false);
    assert.equal(renderer.root.findByType('test-thread').props.targets, undefined, 'child sessions cannot bind a DCC instance');
    childRunning = false;
    await act(async () => {
      const refresh = [...timers.values()].find((timer) => timer.delay === 3000);
      assert.ok(refresh, 'run status refresh should be scheduled');
      refresh.callback();
      await new Promise((resolve) => setImmediate(resolve));
    });
    assert.equal(renderer.root.findByType('test-thread').props.enabled, false, 'unsupported child modes remain read-only');
    childMode = 'cuemesh-managed';
    await act(async () => {
      const refreshes = [...timers.values()].filter((timer) => timer.delay === 1500);
      assert.ok(refreshes.length, 'subagent status refresh should be scheduled');
      for (const refresh of refreshes) refresh.callback();
      await new Promise((resolve) => setImmediate(resolve));
    });
    assert.equal(renderer.root.findByType('test-thread').props.enabled, true, 'confirmed child sessions can continue');
    let childSend;
    await act(async () => {
      childSend = renderer.root.findByType('test-thread').props.onSend('Continue the child task');
      await new Promise((resolve) => setImmediate(resolve));
    });
    const childRun = requests.find((request) => request.kind === 'create_run' && request.session_id === 'child');
    assert.ok(childRun);
    assert.equal('context' in childRun, false, 'child continuation must let the server reuse its locked DCC read scope');
    assert.ok(finishChild, 'child can start a new turn while the detached parent request is still pending');
    await act(async () => { finishParent(); await parentSend; });
    assert.equal(renderer.root.findByType('test-thread').props.canCancel, true, 'the old parent monitor must not clear the child monitor');
    const sidebar = renderer.root.findByType('test-sidebar');
    assert.equal(sidebar.props.navigationLocked, false, 'the running child must not lock navigation back to its main session');
    await act(async () => sidebar.props.onAgent(sidebar.props.agents.find(({ id }) => id === 'agent')));
    const returnedChild = renderer.root.findByType('test-subagents').props.state.children[0];
    assert.equal(returnedChild.session_id, 'child');
    assert.equal(returnedChild.run_id, 'child-follow', 'the parent must show the actual follow-up run');
    assert.equal(returnedChild.status, 'running');
    await act(async () => { finishChild(); await childSend; });
    assert.equal(renderer.root.findByType('test-thread').props.messages[0].content, 'parent');
    assert.equal(requests.filter((request) => request.kind === 'cancel_run').length, 0);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.window = previousWindow; globalThis.localStorage = previousStorage;
    globalThis.__desktopTestInvoke = previousInvoke; globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('a late parent subagent snapshot cannot appear under a newly selected main Agent', async () => {
  const previousWindow = globalThis.window;
  const previousStorage = globalThis.localStorage;
  const previousInvoke = globalThis.__desktopTestInvoke;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = { setTimeout: () => 1, clearTimeout() {}, addEventListener() {}, removeEventListener() {} };
  globalThis.localStorage = { getItem: () => null, setItem() {} };
  const agents = ['a', 'b'].map((id) => ({ id, type: 'generic', name: id, capabilities: { acp: 'supported' } }));
  const sessions = [{ id: 'parent-a', agent_id: 'a' }, { id: 'child-a', agent_id: 'a' }, { id: 'parent-b', agent_id: 'b' }];
  const parentSnapshot = { proposal: null, parent: null, children: [
    { proposal_id: 'proposal-a', agent_id: 'a', session_id: 'child-a', run_id: 'child-run', label: 'A', status: 'running' },
  ] };
  const late = deferred();
  let parentReads = 0;
  globalThis.__desktopTestInvoke = async (command, args) => {
    if (command === 'cuemesh_discover') return { base_url: 'http://127.0.0.1:7474', token_required: false };
    const operation = args.request;
    let data;
    switch (operation.kind) {
      case 'agents': data = { agents }; break;
      case 'sessions': data = { sessions }; break;
      case 'runtimes': data = { runtimes: agents.map(({ id }) => ({ agent_id: id,
        subagents: { parent: true, target: true }, entrypoints: { acp: { available: true } } })) }; break;
      case 'runs': data = { runs: [] }; break;
      case 'options': data = { models: [], efforts: [], tiers: [] }; break;
      case 'dcc_instances': data = { instances: [] }; break;
      case 'messages': data = { messages: [], event_cursor: -1 }; break;
      case 'events': data = { events: [], next_after: operation.after }; break;
      case 'subagents':
        if (operation.session_id === 'parent-a') {
          parentReads += 1;
          if (parentReads > 1) return late.promise;
          data = parentSnapshot;
        } else if (operation.session_id === 'child-a') {
          data = { proposal: null, parent: { session_id: 'parent-a', proposal_id: 'proposal-a' }, children: [] };
        } else data = { proposal: null, parent: null, children: [] };
        break;
      default: throw new Error(`Unexpected request: ${operation.kind}`);
    }
    return { data, revision: null };
  };
  let renderer;
  try {
    const Component = await loadCueMeshComponent();
    await act(async () => { renderer = create(React.createElement(Component, { visible: true, onManageLocal() {} })); });
    await act(async () => renderer.root.findByType('test-sidebar').props.onSession('parent-a'));
    await act(async () => renderer.root.findByProps({ 'aria-label': '切换子智能体列表' }).props.onClick());
    await act(async () => renderer.root.findByType('test-subagents').props.onOpenSession('child-a'));
    assert.ok(parentReads > 1, 'child view must request the parent snapshot');
    await act(async () => renderer.root.findByType('test-sidebar').props.onSelectMainAgent(agents[1]));
    await act(async () => renderer.root.findByType('test-sidebar').props.onSession('parent-b'));
    await act(async () => renderer.root.findByProps({ 'aria-label': '切换子智能体列表' }).props.onClick());
    await act(async () => late.resolve({ data: parentSnapshot, revision: null }));
    assert.equal(renderer.root.findAllByType('test-subagents').length, 0);
    assert.match(textContent(renderer.root.findByProps({ 'aria-label': '子智能体' })), /没有由后端确认的子智能体/);
    assert.equal(renderer.root.findByType('test-sidebar').props.mainAgentId, 'b');
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.window = previousWindow;
    globalThis.localStorage = previousStorage;
    globalThis.__desktopTestInvoke = previousInvoke;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('requires a fresh CueMesh selection when an external gateway has the same instance ID', async () => {
  const previousWindow = globalThis.window;
  const previousStorage = globalThis.localStorage;
  const previousInvoke = globalThis.__desktopTestInvoke;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = { setTimeout: () => 1, clearTimeout() {}, addEventListener() {}, removeEventListener() {} };
  globalThis.localStorage = { getItem: () => null, setItem() {} };

  const instanceId = '12345678-90ab-4cde-8f01-234567890abc';
  const operations = [];
  globalThis.__desktopTestInvoke = async (command, args) => {
    if (command === 'cuemesh_discover') return { base_url: 'http://127.0.0.1:7474', token_required: false };
    const operation = args.request;
    operations.push(operation);
    let data;
    switch (operation.kind) {
      case 'agents': data = { agents: [{ id: 'agent', type: 'custom-plugin', name: 'Agent', capabilities: { acp: 'supported' } }] }; break;
      case 'sessions': data = { sessions: [] }; break;
      case 'runtimes': data = { runtimes: [{ agent_id: 'agent', entrypoints: { acp: { available: true } } }] }; break;
      case 'runs': data = { runs: [] }; break;
      case 'options': data = { models: [], efforts: [], tiers: [] }; break;
      case 'dcc_instances': data = { instances: [{
        id: instanceId, app: 'maya', label: 'CueMesh Maya',
      }], gateway: { gateway_id: 'cuemesh-gateway-b' } }; break;
      default: throw new Error(`Unexpected request: ${operation.kind}`);
    }
    return { data, revision: null };
  };

  let renderer;
  try {
    const result = await build({ entryPoints: ['src/windows/main/CueMeshView.tsx'], bundle: true,
      platform: 'node', format: 'esm', write: false, plugins: [mockPlugin], logLevel: 'silent' });
    const Component = (await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`)).default;
    await act(async () => {
      renderer = create(React.createElement(Component, {
        visible: true, onManageLocal() {}, chatRequest: { kind: 'instance', id: instanceId },
      }));
      await new Promise((resolve) => setImmediate(resolve));
    });

    let thread = renderer.root.findByType('test-thread');
    assert.equal(thread.props.targets.selectedId, undefined,
      'a matching instance ID from the Desktop gateway must not be auto-bound to CueMesh');
    const prompt = renderer.root.findByProps({ 'aria-label': '从 CueMesh 选择 DCC 实例' });
    assert.match(textContent(prompt), /尚未与当前 CueMesh 来源完成身份核验/);
    assert.match(textContent(prompt), new RegExp(instanceId));
    assert.ok(!operations.some((operation) => operation.kind === 'dcc_context'));

    await act(async () => renderer.root.findByProps({ 'aria-label': '选择当前 CueMesh DCC 实例' })
      .props.onChange({ currentTarget: { value: instanceId } }));
    thread = renderer.root.findByType('test-thread');
    assert.equal(thread.props.targets.selectedId, instanceId,
      'the user can still bind the CueMesh-owned instance from its own inventory');
    assert.equal(renderer.root.findAllByProps({ 'aria-label': '从 CueMesh 选择 DCC 实例' }).length, 0);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.window = previousWindow;
    globalThis.localStorage = previousStorage;
    globalThis.__desktopTestInvoke = previousInvoke;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('shows and updates model and effort returned by session option discovery', async () => {
  const previousWindow = globalThis.window;
  const previousStorage = globalThis.localStorage;
  const previousInvoke = globalThis.__desktopTestInvoke;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = { setTimeout: () => 1, clearTimeout() {}, addEventListener() {}, removeEventListener() {} };
  globalThis.localStorage = { getItem: () => null, setItem() {} };
  const writes = [];
  globalThis.__desktopTestInvoke = async (command, args) => {
    if (command === 'cuemesh_discover') return { base_url: 'http://127.0.0.1:7474', token_required: false };
    let data;
    switch (args.request.kind) {
      case 'agents': data = { agents: [{ id: 'provider-agent', type: 'custom-plugin', name: 'Provider Agent', capabilities: { acp: 'unsupported' } }] }; break;
      case 'sessions': data = { sessions: [] }; break;
      case 'runtimes': data = { runtimes: [{
        agent_id: 'provider-agent', entrypoints: { acp: { available: true } },
        runtime_provider: {
          id: 'provider-session-options', kind: 'agent', registered: true, execution: 'native',
          options_source: 'session_discovery',
          availability: { command: 'resolved', command_available: true, login: 'unknown' },
          capabilities: {
            prompt: true, model_options: false, thought_level_options: false,
            dcc_context: false, reference_images: false, runtime_approvals: false,
            subagent_parent: false, subagent_target: false, subagent_dcc_read_target: false,
          },
        },
      }] }; break;
      case 'runs': data = { runs: [] }; break;
      case 'options': data = { models: ['guessed-model'], efforts: ['guessed-effort'], tiers: [] }; break;
      case 'dcc_instances': data = { instances: [] }; break;
      case 'create_session': data = { id: 'session-options', agent_id: 'provider-agent' }; break;
      case 'session_acp_options': data = { configOptions: [
        { id: 'model', name: 'Model', category: 'model', currentValue: 'actual-model',
          options: [{ value: 'actual-model', name: 'Actual Model' }, { value: 'other-model', name: 'Other Model' }] },
        { id: 'effort', name: 'Effort', category: 'thought_level', currentValue: 'high',
          options: [{ value: 'high', name: 'High' }, { value: 'low', name: 'Low' }] },
      ] }; break;
      case 'set_session_acp_option':
        writes.push(args.request);
        data = { configOptions: [
          { id: 'model', name: 'Model', category: 'model', currentValue: args.request.value,
            options: [{ value: 'actual-model', name: 'Actual Model' }, { value: 'other-model', name: 'Other Model' }] },
          { id: 'effort', name: 'Effort', category: 'thought_level', currentValue: 'high',
            options: [{ value: 'high', name: 'High' }, { value: 'low', name: 'Low' }] },
        ] }; break;
      default: throw new Error(`Unexpected request: ${args.request.kind}`);
    }
    return { data, revision: null };
  };
  let renderer;
  try {
    const Component = await loadCueMeshComponent();
    await act(async () => { renderer = create(React.createElement(Component, { visible: true, onManageLocal() {} })); });
    const optionButton = renderer.root.findAllByType('button')
      .find((button) => button.children.includes('选择模型和思考强度'));
    assert.ok(optionButton, 'session discovery must expose the option picker even when static capabilities are false');
    await act(async () => {
      optionButton.props.onClick();
      await new Promise((resolve) => setImmediate(resolve));
    });
    const model = renderer.root.findAllByType('select').find((select) => select.props['aria-label'] === '模型');
    const effort = renderer.root.findAllByType('select').find((select) => select.props['aria-label'] === '思考强度');
    assert.equal(model.props.value, 'actual-model');
    assert.equal(effort.props.value, 'high');
    assert.ok(!model.findAllByType('option').some((option) => option.props.value === 'guessed-model'),
      'static catalog values must stay hidden when only session discovery is advertised');
    await act(async () => model.props.onChange({ target: { value: 'other-model' } }));
    assert.equal(writes.length, 1);
    assert.equal(writes[0].session_id, 'session-options');
    assert.equal(writes[0].config_id, 'model');
    assert.equal(writes[0].value, 'other-model');
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.window = previousWindow;
    globalThis.localStorage = previousStorage;
    globalThis.__desktopTestInvoke = previousInvoke;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('ignores a settings runtime refresh after the gateway has switched', async () => {
  const previousWindow = globalThis.window;
  const previousStorage = globalThis.localStorage;
  const previousInvoke = globalThis.__desktopTestInvoke;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = { setTimeout: () => 1, clearTimeout() {}, addEventListener() {}, removeEventListener() {} };
  const remote = { id: 'remote', name: 'Remote CueMesh', baseUrl: 'http://remote.test:7474' };
  globalThis.localStorage = {
    getItem: (key) => key === 'cuemesh.instances.v1' ? JSON.stringify([remote]) : null,
    setItem() {},
  };
  globalThis.__desktopTestInvoke = async (command, args) => {
    if (command === 'cuemesh_discover') return { base_url: 'http://127.0.0.1:7474', token_required: false };
    const remoteGateway = args.baseUrl === remote.baseUrl;
    const agent = remoteGateway ? 'remote-agent' : 'local-agent';
    let data;
    switch (args.request.kind) {
      case 'agents': data = { agents: [{ id: agent, type: 'generic', name: agent, capabilities: { acp: 'supported' } }] }; break;
      case 'sessions': data = { sessions: [] }; break;
      case 'runtimes': data = { runtimes: [{ agent_id: agent,
        entrypoints: { acp: { available: true, image_input: remoteGateway ? 'unsupported' : 'supported' } } }] }; break;
      case 'runs': data = { runs: [] }; break;
      case 'options': data = { models: [], efforts: [], tiers: [] }; break;
      case 'dcc_instances': data = { instances: [] }; break;
      case 'agent': data = { id: agent, type: 'generic', name: agent, capabilities: { acp: 'supported' } }; break;
      default: throw new Error(`Unexpected request: ${args.request.kind}`);
    }
    return { data, revision: null };
  };
  let renderer;
  try {
    const Component = await loadCueMeshComponent();
    await act(async () => { renderer = create(React.createElement(Component, { visible: true, onManageLocal() {} })); });
    assert.equal(renderer.root.findAllByType('test-reference-picker').length, 1);
    await act(async () => renderer.root.findByProps({ 'aria-label': '当前 Agent 配置' }).props.onClick());
    const staleRefresh = renderer.root.findByType('test-settings').props.onRuntimes;
    assert.equal(typeof staleRefresh, 'function');
    await act(async () => renderer.root.findByProps({ 'aria-label': 'CueMesh 网关设置' }).props.onClick());
    await act(async () => {
      renderer.root.findByType('test-instances').props.onConnect('remote');
      await new Promise((resolve) => setImmediate(resolve));
    });
    assert.equal(renderer.root.findAllByType('test-reference-picker').length, 0);
    await act(async () => staleRefresh([{ agent_id: 'local-agent',
      entrypoints: { acp: { available: true, image_input: 'supported' } } }]));
    assert.equal(renderer.root.findAllByType('test-reference-picker').length, 0,
      'a runtime callback captured by the previous gateway must not change the new agent capabilities');
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.window = previousWindow;
    globalThis.localStorage = previousStorage;
    globalThis.__desktopTestInvoke = previousInvoke;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('late session history cannot replace a newer session, a new conversation, or another gateway', async () => {
  const previousWindow = globalThis.window;
  const previousStorage = globalThis.localStorage;
  const previousInvoke = globalThis.__desktopTestInvoke;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = { setTimeout: () => 1, clearTimeout() {}, addEventListener() {}, removeEventListener() {} };
  const remote = { id: 'remote', name: 'Remote CueMesh', baseUrl: 'http://remote.test:7474' };
  globalThis.localStorage = {
    getItem: (key) => key === 'cuemesh.instances.v1' ? JSON.stringify([remote]) : null,
    setItem() {},
  };
  const localSessions = [{ id: 'slow', agent_id: 'local-agent' }, { id: 'fast', agent_id: 'local-agent' }];
  const pendingMessages = new Map();
  globalThis.__desktopTestInvoke = async (command, args) => {
    if (command === 'cuemesh_discover') return { base_url: 'http://127.0.0.1:7474', token_required: false };
    const remoteGateway = args.baseUrl === remote.baseUrl;
    let data;
    const operation = args.request;
    switch (operation.kind) {
      case 'agents': data = { agents: [{ id: remoteGateway ? 'remote-agent' : 'local-agent',
        type: 'generic', name: remoteGateway ? 'Remote Agent' : 'Local Agent', capabilities: { acp: 'supported' } }] }; break;
      case 'sessions': data = { sessions: remoteGateway ? [] : localSessions }; break;
      case 'runtimes': data = { runtimes: [{ agent_id: remoteGateway ? 'remote-agent' : 'local-agent',
        entrypoints: { acp: { available: true } } }] }; break;
      case 'runs': data = { runs: [] }; break;
      case 'options': data = { models: [], efforts: [], tiers: [] }; break;
      case 'dcc_instances': data = { instances: [] }; break;
      case 'messages':
        if (remoteGateway) data = { messages: [{ id: 'remote-message', role: 'assistant', content: 'remote' }], event_cursor: -1 };
        else {
          const load = deferred();
          pendingMessages.set(operation.session_id, load);
          return load.promise;
        }
        break;
      case 'events': data = { events: [], next_after: operation.after }; break;
      default: throw new Error(`Unexpected request: ${operation.kind}`);
    }
    return { data, revision: null };
  };
  let renderer;
  try {
    const Component = await loadCueMeshComponent();
    await act(async () => { renderer = create(React.createElement(Component, { visible: true, onManageLocal() {} })); });
    const threadContent = () => renderer.root.findByType('test-thread').props.messages.map((message) => message.content);

    await act(async () => {
      renderer.root.findByType('test-sidebar').props.onSession('slow');
      await Promise.resolve();
    });
    const slow = pendingMessages.get('slow');
    await act(async () => {
      renderer.root.findByType('test-sidebar').props.onSession('fast');
      await Promise.resolve();
    });
    await act(async () => {
      pendingMessages.get('fast').resolve({ data: { messages: [{ id: 'fast-message', role: 'assistant', content: 'fast' }], event_cursor: -1 }, revision: null });
      await new Promise((resolve) => setImmediate(resolve));
    });
    assert.deepEqual(threadContent(), ['fast']);
    await act(async () => {
      slow.resolve({ data: { messages: [{ id: 'slow-message', role: 'assistant', content: 'slow' }], event_cursor: -1 }, revision: null });
      await new Promise((resolve) => setImmediate(resolve));
    });
    assert.deepEqual(threadContent(), ['fast'], 'the slower first session response must not overwrite the newer session');

    await act(async () => {
      renderer.root.findByType('test-sidebar').props.onSession('slow');
      await Promise.resolve();
    });
    const beforeNew = pendingMessages.get('slow');
    await act(async () => renderer.root.findByType('test-sidebar').props.onNew());
    assert.deepEqual(threadContent(), []);
    await act(async () => {
      beforeNew.resolve({ data: { messages: [{ id: 'stale-new', role: 'assistant', content: 'stale-new' }], event_cursor: -1 }, revision: null });
      await new Promise((resolve) => setImmediate(resolve));
    });
    assert.deepEqual(threadContent(), [], 'startConversation must invalidate an older history load');

    await act(async () => {
      renderer.root.findByType('test-sidebar').props.onSession('slow');
      await Promise.resolve();
    });
    const beforeGateway = pendingMessages.get('slow');
    await act(async () => renderer.root.findByProps({ 'aria-label': 'CueMesh 网关设置' }).props.onClick());
    await act(async () => {
      renderer.root.findByType('test-instances').props.onConnect('remote');
      await new Promise((resolve) => setImmediate(resolve));
    });
    await act(async () => {
      beforeGateway.resolve({ data: { messages: [{ id: 'stale-gateway', role: 'assistant', content: 'stale-gateway' }], event_cursor: -1 }, revision: null });
      await new Promise((resolve) => setImmediate(resolve));
    });
    assert.deepEqual(threadContent(), [], 'an old gateway history response must not replace the new gateway view');
    assert.match(textContent(renderer.root.findByProps({ 'aria-label': 'CueMesh 网关设置' })), /Remote CueMesh/);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.window = previousWindow;
    globalThis.localStorage = previousStorage;
    globalThis.__desktopTestInvoke = previousInvoke;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('a session switch while create_session is pending preserves the draft without submitting it', async () => {
  const previousWindow = globalThis.window;
  const previousStorage = globalThis.localStorage;
  const previousInvoke = globalThis.__desktopTestInvoke;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = { setTimeout: () => 1, clearTimeout() {}, addEventListener() {}, removeEventListener() {} };
  globalThis.localStorage = { getItem: () => null, setItem() {} };
  const createSession = deferred();
  let createRuns = 0;
  globalThis.__desktopTestInvoke = async (command, args) => {
    if (command === 'cuemesh_discover') return { base_url: 'http://127.0.0.1:7474', token_required: false };
    const operation = args.request;
    let data;
    switch (operation.kind) {
      case 'agents': data = { agents: [{ id: 'agent', type: 'generic', name: 'Agent', capabilities: { acp: 'supported' } }] }; break;
      case 'sessions': data = { sessions: [{ id: 'other', agent_id: 'agent' }] }; break;
      case 'runtimes': data = { runtimes: [{ agent_id: 'agent', entrypoints: { acp: { available: true } } }] }; break;
      case 'runs': data = { runs: [] }; break;
      case 'options': data = { models: [], efforts: [], tiers: [] }; break;
      case 'dcc_instances': data = { instances: [] }; break;
      case 'session_acp_options': data = { configOptions: [] }; break;
      case 'create_session': return createSession.promise;
      case 'messages': data = { messages: [{ id: `${operation.session_id}-message`, role: 'assistant', content: operation.session_id }], event_cursor: -1 }; break;
      case 'create_run': createRuns += 1; data = { id: 'unexpected', session_id: operation.session_id, kind: 'prompt', status: 'running' }; break;
      case 'events': data = { events: [], next_after: operation.after }; break;
      default: throw new Error(`Unexpected request: ${operation.kind}`);
    }
    return { data, revision: null };
  };
  let renderer;
  try {
    const Component = await loadCueMeshComponent();
    await act(async () => { renderer = create(React.createElement(Component, { visible: true, onManageLocal() {} })); });
    let sending;
    await act(async () => {
      sending = renderer.root.findByType('test-thread').props.onSend('keep this draft');
      await Promise.resolve();
    });
    const rejected = assert.rejects(sending, isMessageNotSentError);
    await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
    assert.equal(createRuns, 0, 'create_session must finish before a run can be submitted');
    await act(async () => {
      renderer.root.findByType('test-sidebar').props.onSession('other');
      await new Promise((resolve) => setImmediate(resolve));
    });
    assert.equal(renderer.root.findByType('test-thread').props.messages[0].content, 'other');
    await act(async () => {
      createSession.resolve({ data: { id: 'created', agent_id: 'agent' }, revision: null });
      await new Promise((resolve) => setImmediate(resolve));
    });
    await act(async () => rejected);
    assert.equal(createRuns, 0, 'a delayed session create from an abandoned view must never submit a stale draft');
    assert.equal(renderer.root.findByType('test-thread').props.messages[0].content, 'other');
    await act(async () => {
      renderer.root.findByType('test-sidebar').props.onSession('created');
      await new Promise((resolve) => setImmediate(resolve));
    });
    assert.equal(renderer.root.findByType('test-thread').props.draft.prompt, 'keep this draft',
      'the abandoned draft must remain attached to its created session');
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.window = previousWindow;
    globalThis.localStorage = previousStorage;
    globalThis.__desktopTestInvoke = previousInvoke;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('a stale pre-run failure preserves existing queued drafts and does not surface its error', async () => {
  const previousWindow = globalThis.window;
  const previousStorage = globalThis.localStorage;
  const previousInvoke = globalThis.__desktopTestInvoke;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = { setTimeout: () => 1, clearTimeout() {}, addEventListener() {}, removeEventListener() {} };
  globalThis.localStorage = { getItem: () => null, setItem() {} };
  const createSession = deferred();
  let createRuns = 0;
  globalThis.__desktopTestInvoke = async (command, args) => {
    if (command === 'cuemesh_discover') return { base_url: 'http://127.0.0.1:7474', token_required: false };
    const operation = args.request;
    let data;
    switch (operation.kind) {
      case 'agents': data = { agents: [{ id: 'agent', type: 'generic', name: 'Agent', capabilities: { acp: 'supported' } }] }; break;
      case 'sessions': data = { sessions: [{ id: 'other', agent_id: 'agent' }] }; break;
      case 'runtimes': data = { runtimes: [{ agent_id: 'agent', entrypoints: { acp: { available: true } } }] }; break;
      case 'runs': data = { runs: [] }; break;
      case 'options': data = { models: [], efforts: [], tiers: [] }; break;
      case 'dcc_instances': data = { instances: [] }; break;
      case 'session_acp_options': data = { configOptions: [] }; break;
      case 'create_session': return createSession.promise;
      case 'messages': data = { messages: [{ id: `${operation.session_id}-message`, role: 'assistant', content: operation.session_id }], event_cursor: -1 }; break;
      case 'create_run': createRuns += 1; data = { id: 'unexpected', session_id: operation.session_id, kind: 'prompt', status: 'running' }; break;
      case 'events': data = { events: [], next_after: operation.after }; break;
      default: throw new Error(`Unexpected request: ${operation.kind}`);
    }
    return { data, revision: null };
  };
  let renderer;
  try {
    const Component = await loadCueMeshComponent();
    await act(async () => {
      renderer = create(React.createElement(Component, {
        visible: true, onManageLocal() {}, chatRequest: { kind: 'installation', prompt: 'existing queued draft' },
      }));
      await new Promise((resolve) => setImmediate(resolve));
    });
    assert.equal(renderer.root.findByType('test-thread').props.draft.prompt, 'existing queued draft');
    let sending;
    await act(async () => {
      sending = renderer.root.findByType('test-thread').props.onSend('abandoned send');
      await Promise.resolve();
    });
    const rejected = assert.rejects(sending, isMessageNotSentError);
    await act(async () => {
      renderer.root.findByType('test-sidebar').props.onSession('other');
      await new Promise((resolve) => setImmediate(resolve));
    });
    await act(async () => {
      createSession.resolve({ data: { id: 'created', agent_id: 'agent' }, revision: null });
      await rejected;
    });
    assert.equal(createRuns, 0);
    assert.deepEqual(renderer.root.findAllByProps({ role: 'alert' }).map(textContent), [],
      'the abandoned send must not set an error on the newly selected session');
    await act(async () => {
      renderer.root.findByType('test-sidebar').props.onNew();
      await new Promise((resolve) => setImmediate(resolve));
    });
    assert.equal(renderer.root.findByType('test-thread').props.draft.prompt, 'existing queued draft');
    await act(async () => {
      renderer.root.findByType('test-sidebar').props.onSession('created');
      await new Promise((resolve) => setImmediate(resolve));
    });
    assert.equal(renderer.root.findByType('test-thread').props.draft.prompt, 'abandoned send',
      'the newly abandoned draft must be queued without replacing the earlier draft');
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.window = previousWindow;
    globalThis.localStorage = previousStorage;
    globalThis.__desktopTestInvoke = previousInvoke;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('a gateway switch while message preflight is pending preserves the draft without submitting it', async () => {
  const previousWindow = globalThis.window;
  const previousStorage = globalThis.localStorage;
  const previousInvoke = globalThis.__desktopTestInvoke;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = { setTimeout: () => 1, clearTimeout() {}, addEventListener() {}, removeEventListener() {} };
  const remote = { id: 'remote', name: 'Remote CueMesh', baseUrl: 'http://remote.test:7474' };
  globalThis.localStorage = {
    getItem: (key) => key === 'cuemesh.instances.v1' ? JSON.stringify([remote]) : null,
    setItem() {},
  };
  const holdLocalMessages = deferred();
  let localRuns = 0;
  let holdNextLocalMessage = false;
  globalThis.__desktopTestInvoke = async (command, args) => {
    if (command === 'cuemesh_discover') return { base_url: 'http://127.0.0.1:7474', token_required: false };
    const remoteGateway = args.baseUrl === remote.baseUrl;
    const agent = remoteGateway ? 'remote-agent' : 'local-agent';
    const operation = args.request;
    let data;
    switch (operation.kind) {
      case 'agents': data = { agents: [{ id: agent, type: 'generic', name: agent, capabilities: { acp: 'supported' } }] }; break;
      case 'sessions': data = { sessions: remoteGateway ? [] : [{ id: 'local-session', agent_id: agent }] }; break;
      case 'runtimes': data = { runtimes: [{ agent_id: agent, entrypoints: { acp: { available: true } } }] }; break;
      case 'runs': data = { runs: [] }; break;
      case 'options': data = { models: [], efforts: [], tiers: [] }; break;
      case 'dcc_instances': data = { instances: [] }; break;
      case 'messages':
        if (!remoteGateway && operation.session_id === 'local-session' && holdNextLocalMessage) {
          holdNextLocalMessage = false;
          return holdLocalMessages.promise;
        }
        data = { messages: [{ id: `${operation.session_id}-message`, role: 'assistant', content: operation.session_id }], event_cursor: -1 };
        break;
      case 'create_run':
        if (!remoteGateway) localRuns += 1;
        data = { id: 'unexpected', session_id: operation.session_id, kind: 'prompt', status: 'running' };
        break;
      case 'events': data = { events: [], next_after: operation.after }; break;
      default: throw new Error(`Unexpected request: ${operation.kind}`);
    }
    return { data, revision: null };
  };
  let renderer;
  try {
    const Component = await loadCueMeshComponent();
    await act(async () => { renderer = create(React.createElement(Component, { visible: true, onManageLocal() {} })); });
    await act(async () => {
      renderer.root.findByType('test-sidebar').props.onSession('local-session');
      await new Promise((resolve) => setImmediate(resolve));
    });
    holdNextLocalMessage = true;
    let sending;
    await act(async () => {
      sending = renderer.root.findByType('test-thread').props.onSend('gateway draft');
      await Promise.resolve();
    });
    const rejected = assert.rejects(sending, isMessageNotSentError);
    await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
    await act(async () => renderer.root.findByProps({ 'aria-label': 'CueMesh 网关设置' }).props.onClick());
    await act(async () => {
      renderer.root.findByType('test-instances').props.onConnect('remote');
      await new Promise((resolve) => setImmediate(resolve));
    });
    await act(async () => {
      holdLocalMessages.resolve({ data: { messages: [{ id: 'stale-local', role: 'assistant', content: 'stale-local' }], event_cursor: -1 }, revision: null });
      await rejected;
    });
    assert.equal(localRuns, 0, 'a delayed local preflight must not submit after switching gateways');
    assert.equal(renderer.root.findByType('test-thread').props.messages.length, 0);
    assert.match(textContent(renderer.root.findByProps({ 'aria-label': 'CueMesh 网关设置' })), /Remote CueMesh/);

    await act(async () => renderer.root.findByProps({ 'aria-label': 'CueMesh 网关设置' }).props.onClick());
    await act(async () => {
      renderer.root.findByType('test-instances').props.onConnect('local');
      await new Promise((resolve) => setImmediate(resolve));
    });
    await act(async () => {
      renderer.root.findByType('test-sidebar').props.onSession('local-session');
      await new Promise((resolve) => setImmediate(resolve));
    });
    assert.equal(renderer.root.findByType('test-thread').props.draft.prompt, 'gateway draft',
      'the draft must be restored only after returning to its original gateway and session');
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.window = previousWindow;
    globalThis.localStorage = previousStorage;
    globalThis.__desktopTestInvoke = previousInvoke;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('a session switch while reference upload is pending preserves the draft without submitting it', async () => {
  const previousWindow = globalThis.window;
  const previousStorage = globalThis.localStorage;
  const previousInvoke = globalThis.__desktopTestInvoke;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = { setTimeout: () => 1, clearTimeout() {}, addEventListener() {}, removeEventListener() {} };
  globalThis.localStorage = { getItem: () => null, setItem() {} };
  const upload = deferred();
  let createRuns = 0;
  globalThis.__desktopTestInvoke = async (command, args) => {
    if (command === 'cuemesh_discover') return { base_url: 'http://127.0.0.1:7474', token_required: false };
    const operation = args.request;
    let data;
    switch (operation.kind) {
      case 'agents': data = { agents: [{ id: 'agent', type: 'generic', name: 'Agent', capabilities: { acp: 'supported' } }] }; break;
      case 'sessions': data = { sessions: [{ id: 'a', agent_id: 'agent' }, { id: 'b', agent_id: 'agent' }] }; break;
      case 'runtimes': data = { runtimes: [{ agent_id: 'agent', entrypoints: { acp: { available: true, image_input: 'supported' } } }] }; break;
      case 'runs': data = { runs: [] }; break;
      case 'options': data = { models: [], efforts: [], tiers: [] }; break;
      case 'dcc_instances': data = { instances: [] }; break;
      case 'messages': data = { messages: [{ id: `${operation.session_id}-message`, role: 'assistant', content: operation.session_id }], event_cursor: -1 }; break;
      case 'upload_image': return upload.promise;
      case 'create_run': createRuns += 1; data = { id: 'unexpected', session_id: operation.session_id, kind: 'prompt', status: 'running' }; break;
      case 'events': data = { events: [], next_after: operation.after }; break;
      default: throw new Error(`Unexpected request: ${operation.kind}`);
    }
    return { data, revision: null };
  };
  let renderer;
  try {
    const Component = await loadCueMeshComponent();
    await act(async () => { renderer = create(React.createElement(Component, { visible: true, onManageLocal() {} })); });
    await act(async () => {
      renderer.root.findByType('test-sidebar').props.onSession('a');
      await new Promise((resolve) => setImmediate(resolve));
    });
    const reference = new File(['pixels'], 'original.png', { type: 'image/png' });
    await act(async () => renderer.root.findByType('test-reference-picker').props.onChange(reference));
    let sending;
    await act(async () => {
      sending = renderer.root.findByType('test-thread').props.onSend('reference draft');
      await Promise.resolve();
    });
    const rejected = assert.rejects(sending, isMessageNotSentError);
    await act(async () => {
      renderer.root.findByType('test-sidebar').props.onSession('b');
      await new Promise((resolve) => setImmediate(resolve));
    });
    assert.equal(renderer.root.findByType('test-thread').props.messages[0].content, 'b');
    assert.equal(renderer.root.findAllByProps({ 'aria-label': '参考图需重新选择' }).length, 0,
      'the original reference warning must stay scoped to its original conversation');
    await act(async () => {
      upload.resolve({ data: { id: 'ignored-image' }, revision: null });
      await rejected;
    });
    assert.equal(createRuns, 0, 'a stale uploaded image must never be attached to a new run');
    assert.equal(renderer.root.findByType('test-thread').props.messages[0].content, 'b');
    await act(async () => {
      renderer.root.findByType('test-sidebar').props.onSession('a');
      await new Promise((resolve) => setImmediate(resolve));
    });
    const restoredThread = renderer.root.findByType('test-thread');
    assert.equal(restoredThread.props.draft.prompt, 'reference draft');
    assert.match(textContent(renderer.root.findByProps({ 'aria-label': '参考图需重新选择' })),
      /参考图文件无法安全恢复.*重新附图/);
    await act(async () => restoredThread.props.onDraftApplied(restoredThread.props.draft));
    assert.equal(renderer.root.findAllByProps({ 'aria-label': '参考图需重新选择' }).length, 1,
      'applying the text must not hide the warning that the reference image still needs reselection');
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.window = previousWindow;
    globalThis.localStorage = previousStorage;
    globalThis.__desktopTestInvoke = previousInvoke;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('a run accepted after a session switch stays scoped to its original session', async () => {
  const previousWindow = globalThis.window;
  const previousStorage = globalThis.localStorage;
  const previousInvoke = globalThis.__desktopTestInvoke;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = { setTimeout: () => 1, clearTimeout() {}, addEventListener() {}, removeEventListener() {} };
  globalThis.localStorage = { getItem: () => null, setItem() {} };
  const createRun = deferred();
  const runWaits = [];
  let finishRun = false;
  let cancelRuns = 0;
  globalThis.__desktopTestInvoke = async (command, args) => {
    if (command === 'cuemesh_discover') return { base_url: 'http://127.0.0.1:7474', token_required: false };
    const operation = args.request;
    let data;
    switch (operation.kind) {
      case 'agents': data = { agents: [{ id: 'agent', type: 'generic', name: 'Agent', capabilities: { acp: 'supported' } }] }; break;
      case 'sessions': data = { sessions: [{ id: 'a', agent_id: 'agent' }, { id: 'b', agent_id: 'agent' }] }; break;
      case 'runtimes': data = { runtimes: [{ agent_id: 'agent', entrypoints: { acp: { available: true, image_input: 'supported' } } }] }; break;
      case 'runs': data = { runs: [] }; break;
      case 'options': data = { models: [], efforts: [], tiers: [] }; break;
      case 'dcc_instances': data = { instances: [] }; break;
      case 'messages': data = { messages: [{ id: `${operation.session_id}-message`, role: 'assistant', content: operation.session_id }], event_cursor: -1 }; break;
      case 'create_run': return createRun.promise;
      case 'run':
        if (finishRun) data = { id: 'a-run', session_id: 'a', kind: 'prompt', status: 'completed' };
        else return new Promise((resolve) => runWaits.push(resolve));
        break;
      case 'events': data = { events: [], next_after: operation.after }; break;
      case 'cancel_run': cancelRuns += 1; data = {}; break;
      default: throw new Error(`Unexpected request: ${operation.kind}`);
    }
    return { data, revision: null };
  };
  let renderer;
  try {
    const Component = await loadCueMeshComponent();
    await act(async () => { renderer = create(React.createElement(Component, { visible: true, onManageLocal() {} })); });
    await act(async () => {
      renderer.root.findByType('test-sidebar').props.onSession('a');
      await new Promise((resolve) => setImmediate(resolve));
    });
    let sending;
    await act(async () => {
      sending = renderer.root.findByType('test-thread').props.onSend('run in A');
      await new Promise((resolve) => setImmediate(resolve));
    });
    await act(async () => {
      renderer.root.findByType('test-sidebar').props.onSession('b');
      await new Promise((resolve) => setImmediate(resolve));
    });
    const selectedReference = new File(['pixels'], 'new-view.png', { type: 'image/png' });
    await act(async () => renderer.root.findByType('test-reference-picker').props.onChange(selectedReference));
    await act(async () => {
      createRun.resolve({ data: { id: 'a-run', session_id: 'a', kind: 'prompt', status: 'running' }, revision: null });
      await new Promise((resolve) => setImmediate(resolve));
    });
    assert.equal(renderer.root.findByType('test-thread').props.messages[0].content, 'b');
    assert.equal(renderer.root.findByType('test-reference-picker').props.file, selectedReference,
      'the accepted old run must not clear the newly selected reference');
    assert.equal(renderer.root.findByType('test-thread').props.canCancel, false,
      'the old session run must not appear as a cancel target in the new session');
    finishRun = true;
    await act(async () => {
      for (const resolve of runWaits.splice(0)) resolve({ data: { id: 'a-run', session_id: 'a', kind: 'prompt', status: 'completed' }, revision: null });
      await sending;
    });
    assert.equal(renderer.root.findByType('test-thread').props.messages[0].content, 'b');
    assert.equal(renderer.root.findByType('test-reference-picker').props.file, selectedReference);
    assert.equal(cancelRuns, 0, 'navigation must not cancel an accepted run');
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.window = previousWindow;
    globalThis.localStorage = previousStorage;
    globalThis.__desktopTestInvoke = previousInvoke;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('a run accepted after a gateway switch is tracked only on its original gateway', async () => {
  const previousWindow = globalThis.window;
  const previousStorage = globalThis.localStorage;
  const previousInvoke = globalThis.__desktopTestInvoke;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = { setTimeout: () => 1, clearTimeout() {}, addEventListener() {}, removeEventListener() {} };
  const remote = { id: 'remote', name: 'Remote CueMesh', baseUrl: 'http://remote.test:7474' };
  globalThis.localStorage = {
    getItem: (key) => key === 'cuemesh.instances.v1' ? JSON.stringify([remote]) : null,
    setItem() {},
  };
  const createRun = deferred();
  const runWaits = [];
  let finishRun = false;
  let localRuns = [];
  let cancelRuns = 0;
  globalThis.__desktopTestInvoke = async (command, args) => {
    if (command === 'cuemesh_discover') return { base_url: 'http://127.0.0.1:7474', token_required: false };
    const remoteGateway = args.baseUrl === remote.baseUrl;
    const agent = remoteGateway ? 'remote-agent' : 'local-agent';
    const operation = args.request;
    let data;
    switch (operation.kind) {
      case 'agents': data = { agents: [{ id: agent, type: 'generic', name: agent, capabilities: { acp: 'supported' } }] }; break;
      case 'sessions': data = { sessions: remoteGateway ? [] : [{ id: 'local-session', agent_id: agent }] }; break;
      case 'runtimes': data = { runtimes: [{ agent_id: agent, entrypoints: { acp: { available: true } } }] }; break;
      case 'runs': data = { runs: remoteGateway ? [] : localRuns }; break;
      case 'options': data = { models: [], efforts: [], tiers: [] }; break;
      case 'dcc_instances': data = { instances: [] }; break;
      case 'messages': data = { messages: remoteGateway ? [{ id: 'remote-message', role: 'assistant', content: 'remote' }]
        : [{ id: `${operation.session_id}-message`, role: 'assistant', content: operation.session_id }], event_cursor: -1 }; break;
      case 'create_run':
        if (remoteGateway) throw new Error('the remote gateway must not receive the stale draft');
        return createRun.promise;
      case 'run':
        if (remoteGateway) throw new Error('the remote gateway must not watch the local run');
        if (finishRun) data = { id: 'local-run', session_id: 'local-session', kind: 'prompt', status: 'completed' };
        else return new Promise((resolve) => runWaits.push(resolve));
        break;
      case 'events': data = { events: [], next_after: operation.after }; break;
      case 'cancel_run': cancelRuns += 1; data = {}; break;
      default: throw new Error(`Unexpected request: ${operation.kind}`);
    }
    return { data, revision: null };
  };
  let renderer;
  try {
    const Component = await loadCueMeshComponent();
    await act(async () => { renderer = create(React.createElement(Component, { visible: true, onManageLocal() {} })); });
    await act(async () => {
      renderer.root.findByType('test-sidebar').props.onSession('local-session');
      await new Promise((resolve) => setImmediate(resolve));
    });
    let sending;
    await act(async () => {
      sending = renderer.root.findByType('test-thread').props.onSend('local run');
      await new Promise((resolve) => setImmediate(resolve));
    });
    await act(async () => renderer.root.findByProps({ 'aria-label': 'CueMesh 网关设置' }).props.onClick());
    await act(async () => {
      renderer.root.findByType('test-instances').props.onConnect('remote');
      await new Promise((resolve) => setImmediate(resolve));
    });
    localRuns = [{ id: 'local-run', session_id: 'local-session', agent_id: 'local-agent', kind: 'prompt', status: 'running' }];
    await act(async () => {
      createRun.resolve({ data: { id: 'local-run', session_id: 'local-session', kind: 'prompt', status: 'running' }, revision: null });
      await new Promise((resolve) => setImmediate(resolve));
    });
    assert.deepEqual(renderer.root.findByType('test-thread').props.messages, []);
    assert.equal(renderer.root.findByType('test-thread').props.canCancel, false,
      'the local run must not be attached to the remote gateway view');

    await act(async () => renderer.root.findByProps({ 'aria-label': 'CueMesh 网关设置' }).props.onClick());
    await act(async () => {
      renderer.root.findByType('test-instances').props.onConnect('local');
      await new Promise((resolve) => setImmediate(resolve));
    });
    await act(async () => {
      renderer.root.findByType('test-sidebar').props.onSession('local-session');
      await new Promise((resolve) => setImmediate(resolve));
    });
    assert.equal(renderer.root.findByType('test-thread').props.canCancel, true,
      'returning to the original gateway must recover the accepted active run');
    finishRun = true;
    await act(async () => {
      for (const resolve of runWaits.splice(0)) resolve({ data: { id: 'local-run', session_id: 'local-session', kind: 'prompt', status: 'completed' }, revision: null });
      await sending;
    });
    assert.equal(cancelRuns, 0, 'gateway navigation must not cancel an accepted run');
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.window = previousWindow;
    globalThis.localStorage = previousStorage;
    globalThis.__desktopTestInvoke = previousInvoke;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('same URL token replacement isolates drafts, uncertain sends, and tracked runs by auth context', async () => {
  const previousWindow = globalThis.window;
  const previousStorage = globalThis.localStorage;
  const previousInvoke = globalThis.__desktopTestInvoke;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = { setTimeout: () => 1, clearTimeout() {}, addEventListener() {}, removeEventListener() {} };
  globalThis.localStorage = { getItem: () => null, setItem() {} };
  const createSession = deferred();
  const createRuns = [];
  const runWaits = [];
  let oldRuns = [];
  let finishRun = false;
  let cancelRuns = 0;
  globalThis.__desktopTestInvoke = async (command, args) => {
    if (command === 'cuemesh_discover') return { base_url: 'http://127.0.0.1:7474', token_required: false };
    const auth = args.token || 'none';
    const operation = args.request;
    let data;
    switch (operation.kind) {
      case 'agents': data = { agents: [{ id: 'agent', type: 'generic', name: 'Agent', capabilities: { acp: 'supported' } }] }; break;
      case 'sessions': data = { sessions: [{ id: 'created', agent_id: 'agent' }] }; break;
      case 'runtimes': data = { runtimes: [{ agent_id: 'agent', entrypoints: { acp: { available: true } } }] }; break;
      case 'runs': data = { runs: auth === 'old' ? oldRuns : [] }; break;
      case 'options': data = { models: [], efforts: [], tiers: [] }; break;
      case 'dcc_instances': data = { instances: [] }; break;
      case 'session_acp_options': data = { configOptions: [] }; break;
      case 'create_session': return createSession.promise;
      case 'messages': data = { messages: [{ id: `${auth}-${operation.session_id}`,
        role: 'assistant', content: `${auth}:${operation.session_id}` }], event_cursor: -1 }; break;
      case 'create_run': {
        const pending = deferred();
        createRuns.push({ auth, operation, pending });
        return pending.promise;
      }
      case 'run':
        if (auth !== 'old') throw new Error('the replaced auth context must not watch the old run');
        if (finishRun) data = { id: 'old-run', session_id: 'created', kind: 'prompt', status: 'completed' };
        else return new Promise((resolve) => runWaits.push(resolve));
        break;
      case 'events': data = { events: [], next_after: operation.after }; break;
      case 'cancel_run': cancelRuns += 1; data = {}; break;
      default: throw new Error(`Unexpected request: ${operation.kind}`);
    }
    return { data, revision: null };
  };
  let renderer;
  try {
    const Component = await loadCueMeshComponent();
    await act(async () => { renderer = create(React.createElement(Component, { visible: true, onManageLocal() {} })); });
    const connectWithToken = async (token) => {
      await act(async () => renderer.root.findByProps({ 'aria-label': 'CueMesh 网关设置' }).props.onClick());
      await act(async () => {
        renderer.root.findByType('test-instances').props.onConnect('local', token);
        await new Promise((resolve) => setImmediate(resolve));
      });
    };
    const openCreated = async () => {
      await act(async () => {
        renderer.root.findByType('test-sidebar').props.onSession('created');
        await new Promise((resolve) => setImmediate(resolve));
      });
    };

    await connectWithToken('old');
    let abandoned;
    await act(async () => {
      abandoned = renderer.root.findByType('test-thread').props.onSend('old auth draft');
      await Promise.resolve();
    });
    const abandonedResult = assert.rejects(abandoned, isMessageNotSentError);
    await connectWithToken('new');
    await openCreated();
    await act(async () => {
      createSession.resolve({ data: { id: 'created', agent_id: 'agent' }, revision: null });
      await abandonedResult;
    });
    assert.equal(renderer.root.findByType('test-thread').props.draft, undefined,
      'a draft from the old token must not appear under the new token');

    await connectWithToken('old');
    await openCreated();
    assert.equal(renderer.root.findByType('test-thread').props.draft.prompt, 'old auth draft',
      'returning to the same auth context must recover the draft');

    let uncertainSend;
    await act(async () => {
      uncertainSend = renderer.root.findByType('test-thread').props.onSend('uncertain old run');
      await new Promise((resolve) => setImmediate(resolve));
    });
    assert.equal(createRuns.length, 1);
    await connectWithToken('new');
    await openCreated();
    await act(async () => {
      createRuns[0].pending.reject(new Error('Unable to reach the CueMesh service'));
      await uncertainSend;
    });
    assert.equal(renderer.root.findAllByProps({ 'aria-label': '未确认的消息' }).length, 0,
      'an uncertain run from the old token must stay hidden from the new auth context');
    assert.deepEqual(renderer.root.findAllByProps({ role: 'alert' }).map(textContent), [],
      'a stale uncertain-run failure must not surface in the new auth context');

    await connectWithToken('old');
    await openCreated();
    assert.equal(renderer.root.findAllByProps({ 'aria-label': '未确认的消息' }).length, 1,
      'the uncertain run remains available in its original auth context');

    let activeSend;
    await act(async () => {
      activeSend = renderer.root.findByType('test-thread').props.onSend('accepted old run');
      await new Promise((resolve) => setImmediate(resolve));
    });
    assert.equal(createRuns.length, 2);
    await connectWithToken('new');
    await openCreated();
    oldRuns = [{ id: 'old-run', session_id: 'created', agent_id: 'agent', kind: 'prompt', status: 'running' }];
    await act(async () => {
      createRuns[1].pending.resolve({ data: { id: 'old-run', session_id: 'created', kind: 'prompt', status: 'running' }, revision: null });
      await new Promise((resolve) => setImmediate(resolve));
    });
    assert.equal(renderer.root.findByType('test-thread').props.canCancel, false,
      'an accepted run from the old token must not appear under the new token');

    await connectWithToken('old');
    await openCreated();
    assert.equal(renderer.root.findByType('test-thread').props.canCancel, true,
      'the accepted run must be recovered in its original auth context');
    finishRun = true;
    await act(async () => {
      for (const resolve of runWaits.splice(0)) resolve({ data: { id: 'old-run', session_id: 'created', kind: 'prompt', status: 'completed' }, revision: null });
      await activeSend;
    });
    assert.equal(cancelRuns, 0);
    assert.ok(createRuns.every(({ auth }) => auth === 'old'), 'no stale create_run may be replayed on the new token');
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.window = previousWindow;
    globalThis.localStorage = previousStorage;
    globalThis.__desktopTestInvoke = previousInvoke;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('Claude contract-only run_options loads its catalog without reading session options', async () => {
  const previousWindow = globalThis.window;
  const previousStorage = globalThis.localStorage;
  const previousInvoke = globalThis.__desktopTestInvoke;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = { setTimeout: () => 1, clearTimeout() {}, addEventListener() {}, removeEventListener() {} };
  globalThis.localStorage = { getItem: () => null, setItem() {} };
  const operations = [];
  const contract = {
    id: 'claude-cli', kind: 'agent', registered: true, execution: 'native', options_source: 'run_options',
    availability: { command: 'resolved', command_available: true, login: 'unknown' },
    capabilities: { prompt: true, model_options: true, thought_level_options: true },
  };
  globalThis.__desktopTestInvoke = async (command, args) => {
    if (command === 'cuemesh_discover') return { base_url: 'http://127.0.0.1:7474', token_required: false };
    const operation = args.request;
    operations.push(operation);
    let data;
    switch (operation.kind) {
      case 'agents': data = { agents: [{ id: 'claude-contract', type: 'claude', name: 'Claude Contract', capabilities: { acp: 'supported' } }] }; break;
      case 'sessions': data = { sessions: [] }; break;
      case 'runtimes': data = { runtimes: [{
        agent_id: 'claude-contract', entrypoints: { acp: { available: false } },
        runtime_provider: null, runtime_contract: contract,
      }] }; break;
      case 'runs': data = { runs: [] }; break;
      case 'options': data = { models: ['sonnet', 'opus'], efforts: ['high'], tiers: ['standard'] }; break;
      case 'dcc_instances': data = { instances: [] }; break;
      default: throw new Error(`Unexpected request: ${operation.kind}`);
    }
    return { data, revision: null };
  };
  let renderer;
  try {
    const Component = await loadCueMeshComponent();
    await act(async () => {
      renderer = create(React.createElement(Component, { visible: true, onManageLocal() {} }));
      await new Promise((resolve) => setImmediate(resolve));
      await new Promise((resolve) => setImmediate(resolve));
    });
    assert.equal(renderer.root.findByType('test-thread').props.enabled, true);
    assert.match(textContent(renderer.toJSON()), /运行时 Provider · agent/);
    assert.ok(operations.some((operation) => operation.kind === 'options'));
    assert.ok(!operations.some((operation) => operation.kind === 'session_acp_options'));
    assert.equal(renderer.root.findAllByType('button')
      .some((button) => button.children.includes('选择模型和思考强度')), false);
    const model = renderer.root.findAllByProps({ 'aria-label': '模型' }).find((node) => node.type === 'select');
    assert.ok(model, 'run_options must expose the static model catalog');
    await act(async () => model.props.onChange({ target: { value: 'sonnet' } }));
    const selected = renderer.root.findAllByProps({ 'aria-label': '模型' })
      .find((node) => node.type === 'select');
    assert.equal(selected.props.value, 'sonnet');
    assert.ok(!operations.some((operation) => operation.kind === 'session_acp_options'),
      'run_options must not create or configure a session to obtain choices');
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.window = previousWindow;
    globalThis.localStorage = previousStorage;
    globalThis.__desktopTestInvoke = previousInvoke;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('contract session_options and session_discovery use only session ACP options', async () => {
  const previousWindow = globalThis.window;
  const previousStorage = globalThis.localStorage;
  const previousInvoke = globalThis.__desktopTestInvoke;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = { setTimeout: () => 1, clearTimeout() {}, addEventListener() {}, removeEventListener() {} };
  globalThis.localStorage = { getItem: () => null, setItem() {} };
  let optionsSource = 'session_options';
  const operations = [];
  globalThis.__desktopTestInvoke = async (command, args) => {
    if (command === 'cuemesh_discover') return { base_url: 'http://127.0.0.1:7474', token_required: false };
    const operation = args.request;
    operations.push(operation);
    let data;
    switch (operation.kind) {
      case 'agents': data = { agents: [{ id: 'session-contract', type: 'custom-plugin', name: 'Session Contract', capabilities: { acp: 'unsupported' } }] }; break;
      case 'sessions': data = { sessions: [] }; break;
      case 'runtimes': data = { runtimes: [{
        agent_id: 'session-contract', entrypoints: { acp: { available: false } },
        runtime_provider: null,
        runtime_contract: {
          id: 'session-provider', kind: 'agent', registered: true, execution: 'native', options_source: optionsSource,
          availability: { command: 'resolved', command_available: true, login: 'unknown' },
          capabilities: {
            prompt: true,
            model_options: optionsSource === 'session_options', thought_level_options: false,
          },
        },
      }] }; break;
      case 'runs': data = { runs: [] }; break;
      case 'options': data = { models: ['guessed-model'], efforts: ['guessed-effort'], tiers: [] }; break;
      case 'dcc_instances': data = { instances: [] }; break;
      case 'create_session': data = { id: 'contract-session', agent_id: 'session-contract' }; break;
      case 'session_acp_options': data = { configOptions: [
        { id: 'model', name: 'Model', category: 'model', currentValue: 'negotiated-model',
          options: [{ value: 'negotiated-model', name: 'Negotiated Model' }] },
        { id: 'effort', name: 'Effort', category: 'thought_level', currentValue: 'high',
          options: [{ value: 'high', name: 'High' }] },
      ] }; break;
      default: throw new Error(`Unexpected request: ${operation.kind}`);
    }
    return { data, revision: null };
  };
  const Component = await loadCueMeshComponent();
  let renderer;
  try {
    for (const source of ['session_options', 'session_discovery']) {
      optionsSource = source;
      operations.length = 0;
      await act(async () => {
        renderer = create(React.createElement(Component, { visible: true, onManageLocal() {} }));
        await new Promise((resolve) => setImmediate(resolve));
        await new Promise((resolve) => setImmediate(resolve));
      });
      assert.equal(renderer.root.findByType('test-thread').props.enabled, true, source);
      assert.ok(!operations.some((operation) => operation.kind === 'options'), `${source} must not load the static catalog`);
      const optionButton = renderer.root.findAllByType('button')
        .find((button) => button.children.includes('选择模型和思考强度'));
      assert.ok(optionButton, `${source} must expose session configuration`);
      await act(async () => {
        optionButton.props.onClick();
        await new Promise((resolve) => setImmediate(resolve));
        await new Promise((resolve) => setImmediate(resolve));
      });
      assert.ok(operations.some((operation) => operation.kind === 'create_session'), source);
      assert.ok(operations.some((operation) => operation.kind === 'session_acp_options'), source);
      assert.equal(renderer.root.findAllByProps({ 'aria-label': '模型' })
        .find((node) => node.type === 'select')?.props.value, 'negotiated-model', source);
      assert.ok(!operations.some((operation) => operation.kind === 'options'), source);
      await act(async () => { await renderer.unmount(); });
      renderer = undefined;
    }
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.window = previousWindow;
    globalThis.localStorage = previousStorage;
    globalThis.__desktopTestInvoke = previousInvoke;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('null contracts use legacy controls while unknown contracts remain conservative', async () => {
  const previousWindow = globalThis.window;
  const previousStorage = globalThis.localStorage;
  const previousInvoke = globalThis.__desktopTestInvoke;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = { setTimeout: () => 1, clearTimeout() {}, addEventListener() {}, removeEventListener() {} };
  globalThis.localStorage = { getItem: () => null, setItem() {} };
  let contractMode = 'null';
  const operations = [];
  globalThis.__desktopTestInvoke = async (command, args) => {
    if (command === 'cuemesh_discover') return { base_url: 'http://127.0.0.1:7474', token_required: false };
    const operation = args.request;
    operations.push(operation);
    let data;
    switch (operation.kind) {
      case 'agents': data = { agents: [{ id: 'contract-boundary', type: 'generic', name: 'Contract Boundary', capabilities: { acp: 'supported' } }] }; break;
      case 'sessions': data = { sessions: [] }; break;
      case 'runtimes': data = { runtimes: [{
        agent_id: 'contract-boundary',
        entrypoints: { acp: { available: true, controls: { model: 'run_options', effort: 'run_options' } } },
        runtime_provider: null,
        runtime_contract: contractMode === 'null' ? null : {
          id: 'future-provider', kind: 'agent', registered: true, execution: 'native', options_source: 'future_options',
          availability: { command: 'resolved', command_available: true, login: 'unknown' },
          capabilities: { prompt: true, model_options: true, thought_level_options: true },
        },
      }] }; break;
      case 'runs': data = { runs: [] }; break;
      case 'options': data = { models: ['legacy-model'], efforts: ['high'], tiers: [] }; break;
      case 'dcc_instances': data = { instances: [] }; break;
      default: throw new Error(`Unexpected request: ${operation.kind}`);
    }
    return { data, revision: null };
  };
  const Component = await loadCueMeshComponent();
  let renderer;
  try {
    await act(async () => {
      renderer = create(React.createElement(Component, { visible: true, onManageLocal() {} }));
      await new Promise((resolve) => setImmediate(resolve));
      await new Promise((resolve) => setImmediate(resolve));
    });
    assert.ok(operations.some((operation) => operation.kind === 'options'),
      'a null contract must preserve legacy entrypoint run options');
    assert.equal(renderer.root.findAllByProps({ 'aria-label': '模型' })
      .find((node) => node.type === 'select')?.props.value, '', 'legacy catalog remains available');
    await act(async () => { await renderer.unmount(); });
    renderer = undefined;
    operations.length = 0;
    contractMode = 'unknown';
    await act(async () => {
      renderer = create(React.createElement(Component, { visible: true, onManageLocal() {} }));
      await new Promise((resolve) => setImmediate(resolve));
      await new Promise((resolve) => setImmediate(resolve));
    });
    assert.equal(renderer.root.findByType('test-thread').props.enabled, true);
    assert.match(textContent(renderer.toJSON()), /运行时 Provider · agent/);
    assert.ok(!operations.some((operation) => operation.kind === 'options'));
    assert.equal(renderer.root.findAllByProps({ 'aria-label': '模型' }).length, 0);
    assert.equal(renderer.root.findAllByType('button')
      .some((button) => button.children.includes('选择模型和思考强度')), false);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.window = previousWindow;
    globalThis.localStorage = previousStorage;
    globalThis.__desktopTestInvoke = previousInvoke;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('legacy Claude catalog fallback survives missing runtimes and control metadata', async () => {
  const previousWindow = globalThis.window;
  const previousStorage = globalThis.localStorage;
  const previousInvoke = globalThis.__desktopTestInvoke;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = { setTimeout: () => 1, clearTimeout() {}, addEventListener() {}, removeEventListener() {} };
  globalThis.localStorage = { getItem: () => null, setItem() {} };
  let runtimeMode = 'missing';
  const operations = [];
  globalThis.__desktopTestInvoke = async (command, args) => {
    if (command === 'cuemesh_discover') return { base_url: 'http://127.0.0.1:7474', token_required: false };
    const operation = args.request;
    operations.push(operation);
    let data;
    switch (operation.kind) {
      case 'agents': data = { agents: [{ id: 'legacy-claude', type: 'claude', name: 'Legacy Claude', capabilities: { acp: 'supported' } }] }; break;
      case 'sessions': data = { sessions: [] }; break;
      case 'runtimes': data = { runtimes: runtimeMode === 'missing' ? [] : [{
        agent_id: 'legacy-claude', entrypoints: { acp: { available: true } },
      }] }; break;
      case 'runs': data = { runs: [] }; break;
      case 'options': data = { models: ['legacy-model'], efforts: ['high'], tiers: [] }; break;
      case 'dcc_instances': data = { instances: [] }; break;
      default: throw new Error(`Unexpected request: ${operation.kind}`);
    }
    return { data, revision: null };
  };
  const Component = await loadCueMeshComponent();
  let renderer;
  try {
    for (const mode of ['missing', 'without-controls']) {
      runtimeMode = mode;
      operations.length = 0;
      await act(async () => {
        renderer = create(React.createElement(Component, { visible: true, onManageLocal() {} }));
        await new Promise((resolve) => setImmediate(resolve));
        await new Promise((resolve) => setImmediate(resolve));
      });
      assert.equal(renderer.root.findByType('test-thread').props.enabled, true, mode);
      assert.ok(operations.some((operation) => operation.kind === 'options'), `${mode} must retain the legacy catalog lookup`);
      assert.equal(renderer.root.findAllByProps({ 'aria-label': '模型' })
        .find((node) => node.type === 'select')?.props.value, '', `${mode} must render the catalog model control`);
      assert.equal(renderer.root.findAllByType('button')
        .some((button) => button.children.includes('选择模型和思考强度')), false,
      'unknown legacy metadata must not claim session configuration');
      assert.ok(!operations.some((operation) => operation.kind === 'session_acp_options'), mode);
      await act(async () => { await renderer.unmount(); });
      renderer = undefined;
    }
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.window = previousWindow;
    globalThis.localStorage = previousStorage;
    globalThis.__desktopTestInvoke = previousInvoke;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('passes the selected runtime contract to AgentExtensions', async () => {
  const previousWindow = globalThis.window;
  const previousStorage = globalThis.localStorage;
  const previousInvoke = globalThis.__desktopTestInvoke;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = { setTimeout: () => 1, clearTimeout() {}, addEventListener() {}, removeEventListener() {} };
  globalThis.localStorage = { getItem: () => null, setItem() {} };
  const runtime = {
    agent_id: 'extension-agent', entrypoints: { acp: { available: true } }, runtime_provider: null,
    runtime_contract: {
      id: 'extension-provider', kind: 'agent', registered: true, execution: 'native', options_source: null,
      availability: { command: 'resolved', command_available: true, login: 'unknown' },
      capabilities: { prompt: true, mcp_plugin_binding: true },
    },
  };
  globalThis.__desktopTestInvoke = async (command, args) => {
    if (command === 'cuemesh_discover') return { base_url: 'http://127.0.0.1:7474', token_required: false };
    let data;
    switch (args.request.kind) {
      case 'agents': data = { agents: [{ id: 'extension-agent', type: 'custom-plugin', name: 'Extension Agent', capabilities: { acp: 'supported' } }] }; break;
      case 'sessions': data = { sessions: [] }; break;
      case 'runtimes': data = { runtimes: [runtime] }; break;
      case 'runs': data = { runs: [] }; break;
      case 'dcc_instances': data = { instances: [] }; break;
      case 'options': data = { models: [], efforts: [], tiers: [] }; break;
      default: throw new Error(`Unexpected request: ${args.request.kind}`);
    }
    return { data, revision: null };
  };
  let renderer;
  try {
    const Component = await loadCueMeshComponent();
    await act(async () => {
      renderer = create(React.createElement(Component, { visible: true, onManageLocal() {} }));
      await new Promise((resolve) => setImmediate(resolve));
      await new Promise((resolve) => setImmediate(resolve));
    });
    const settingsButton = renderer.root.findByProps({ 'aria-label': '当前 Agent 配置' });
    await act(async () => {
      settingsButton.props.onClick();
      await new Promise((resolve) => setImmediate(resolve));
    });
    const extensionsButton = renderer.root.findAllByType('button')
      .find((button) => button.children.includes('技能与插件'));
    assert.ok(extensionsButton);
    await act(async () => {
      extensionsButton.props.onClick();
      await new Promise((resolve) => setImmediate(resolve));
    });
    const extensions = renderer.root.findByType('test-agent-extensions');
    assert.deepEqual(extensions.props.runtime, runtime);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.window = previousWindow;
    globalThis.localStorage = previousStorage;
    globalThis.__desktopTestInvoke = previousInvoke;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('uses only contract-approved prompt guidance for scoped per-run Skills', async () => {
  const previousWindow = globalThis.window;
  const previousStorage = globalThis.localStorage;
  const previousInvoke = globalThis.__desktopTestInvoke;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = { setTimeout: () => 1, clearTimeout() {}, addEventListener() {}, removeEventListener() {} };
  globalThis.localStorage = { getItem: () => null, setItem() {} };
  const operations = [];
  let runCount = 0;
  const agent = { id: 'skill-agent', type: 'generic', name: 'Skill Agent', capabilities: { acp: 'supported' } };
  const runtime = {
    agent_id: agent.id,
    entrypoints: { acp: { available: true } },
    runtime_provider: null,
    runtime_contract: {
      id: 'desktop-runner', kind: 'agent', registered: true, execution: 'native', options_source: null,
      availability: { command: 'resolved', command_available: true, login: 'unknown' },
      capabilities: { prompt: true, per_run_skills: true },
    },
  };
  const guidance = {
    skills: { status: 'supported', items: [
      { id: 'scene-check', name: 'Scene Check', enabled: true, source: 'fixture', drift: false },
      { id: 'render-notes', name: 'Render Notes', enabled: true, source: 'fixture', drift: false },
      { id: 'catalog-only', name: 'Catalog Only', enabled: true, source: 'fixture', drift: false },
    ] },
    prompt_guidance: ['scene-check', 'render-notes'],
  };
  globalThis.__desktopTestInvoke = async (command, args) => {
    if (command === 'cuemesh_discover') return { base_url: 'http://127.0.0.1:7474', token_required: false };
    const operation = args.request;
    operations.push(operation);
    let data;
    switch (operation.kind) {
      case 'agents': data = { agents: [agent] }; break;
      case 'sessions': data = { sessions: [
        { id: 'skills-a', agent_id: agent.id, title: 'A', updated_at: '2026-12-01T00:00:00Z' },
        { id: 'skills-b', agent_id: agent.id, title: 'B', updated_at: '2026-12-01T00:00:00Z' },
      ] }; break;
      case 'runtimes': data = { runtimes: [runtime] }; break;
      case 'agent_skills': data = guidance; break;
      case 'runs': data = { runs: [] }; break;
      case 'options': data = { models: [], efforts: [], tiers: [] }; break;
      case 'dcc_instances': data = { instances: [] }; break;
      case 'messages': data = { messages: [], event_cursor: -1 }; break;
      case 'events': data = { events: [], next_after: operation.after }; break;
      case 'create_run': runCount += 1; data = { id: `skill-run-${runCount}`, session_id: operation.session_id,
        agent_id: agent.id, kind: 'prompt', status: 'completed' }; break;
      case 'run': data = { id: operation.id, session_id: operation.id.endsWith('2') ? 'skills-b' : 'skills-a',
        agent_id: agent.id, kind: 'prompt', status: 'completed' }; break;
      default: throw new Error(`Unexpected request: ${operation.kind}`);
    }
    return { data, revision: null };
  };
  let renderer;
  try {
    const Component = await loadCueMeshComponent();
    await act(async () => {
      renderer = create(React.createElement(Component, { visible: true, onManageLocal() {} }));
      await flushTasks();
      await flushTasks();
    });
    await act(async () => {
      renderer.root.findByType('test-sidebar').props.onSession('skills-a');
      await flushTasks();
      await flushTasks();
    });

    const picker = () => renderer.root.findByProps({ className: 'cm-turn-skill-picker' });
    const skillInput = (selector) => picker().findAllByType('input')
      .find((input) => input.props['aria-label'] === selector);
    assert.deepEqual(picker().findAllByType('input').map((input) => input.props['aria-label']), [
      'Scene Check (scene-check)',
      'Render Notes (render-notes)',
    ]);
    assert.equal(skillInput('Catalog Only (catalog-only)'), undefined,
      'skills outside prompt_guidance must not be selectable');
    const suggestions = renderer.root.findByType('test-thread').props.skills;
    assert.deepEqual(suggestions.items.map(({ id }) => id), ['scene-check', 'render-notes']);
    await act(async () => suggestions.onSelect('catalog-only'));
    assert.equal(skillInput('Scene Check (scene-check)').props.checked, false,
      'an unadvertised suggestion cannot change the Skill selection');
    await act(async () => suggestions.onSelect('scene-check'));
    assert.equal(skillInput('Scene Check (scene-check)').props.checked, true);
    assert.deepEqual(renderer.root.findByType('test-thread').props.skills.selectedIds, ['scene-check']);
    await act(async () => renderer.root.findByType('test-thread').props.skills.onRemove('scene-check'));
    assert.deepEqual(renderer.root.findByType('test-thread').props.skills.selectedIds, []);
    await act(async () => renderer.root.findByType('test-thread').props.skills.onSelect('scene-check'));
    await act(async () => {
      await renderer.root.findByType('test-thread').props.onSend('use scene guidance');
      await flushTasks();
    });
    let createRuns = operations.filter(({ kind }) => kind === 'create_run');
    assert.deepEqual(createRuns.at(-1).options.skill_ids, ['scene-check']);
    assert.equal(skillInput('Scene Check (scene-check)').props.checked, false,
      'an accepted run consumes its one-turn Skill selection');

    await act(async () => {
      renderer.root.findByType('test-sidebar').props.onSession('skills-b');
      await flushTasks();
      await flushTasks();
    });
    assert.equal(skillInput('Scene Check (scene-check)').props.checked, false,
      'a Skill selection must not cross session boundaries');
    const defaultMode = renderer.root.findAllByType('button')
      .find((button) => button.children.includes('Agent 默认'));
    assert.equal(defaultMode.props['aria-pressed'], true);
    const disableGuidance = renderer.root.findAllByType('button')
      .find((button) => button.children.includes('不使用指导'));
    await act(async () => disableGuidance.props.onClick());
    await act(async () => {
      await renderer.root.findByType('test-thread').props.onSend('explicitly disable guidance');
      await flushTasks();
    });
    createRuns = operations.filter(({ kind }) => kind === 'create_run');
    assert.deepEqual(createRuns.at(-1).options.skill_ids, [],
      'the explicit off mode must send an empty array instead of inheriting defaults');

    await act(async () => {
      renderer.root.findByType('test-sidebar').props.onSession('skills-a');
      await flushTasks();
      await flushTasks();
    });
    assert.equal(skillInput('Scene Check (scene-check)').props.checked, false,
      'returning to the first session must start from Agent defaults again');
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.window = previousWindow;
    globalThis.localStorage = previousStorage;
    globalThis.__desktopTestInvoke = previousInvoke;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('retries an explicit sidebar Agent fork with one key and retains the source session', async () => {
  const previousWindow = globalThis.window;
  const previousStorage = globalThis.localStorage;
  const previousInvoke = globalThis.__desktopTestInvoke;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = { setTimeout: () => 1, clearTimeout() {}, addEventListener() {}, removeEventListener() {} };
  globalThis.localStorage = { getItem: () => null, setItem() {} };
  const operations = [];
  let forkAttempts = 0;
  let forkCreated = false;
  const sourceAgent = { id: 'source-agent', type: 'generic', name: 'Source Agent', capabilities: { acp: 'supported' } };
  const targetAgent = { id: 'target-agent', type: 'claude', name: 'Target Agent', capabilities: { acp: 'supported' } };
  const sourceSession = { id: 'source-session', agent_id: sourceAgent.id, title: 'Source', updated_at: '2026-12-01T00:00:00Z' };
  const forkedSession = { id: 'forked-session', agent_id: targetAgent.id, title: 'Forked', updated_at: '2026-12-01T00:00:01Z' };
  globalThis.__desktopTestInvoke = async (command, args) => {
    if (command === 'cuemesh_discover') return { base_url: 'http://127.0.0.1:7474', token_required: false };
    const operation = args.request;
    operations.push(operation);
    let data;
    switch (operation.kind) {
      case 'agents': data = { agents: [sourceAgent, targetAgent] }; break;
      case 'sessions': data = { sessions: [sourceSession, ...(forkCreated ? [forkedSession] : [])] }; break;
      case 'runtimes': data = { runtimes: [sourceAgent, targetAgent].map(({ id }) => ({
        agent_id: id, entrypoints: { acp: { available: true } }, runtime_provider: null, runtime_contract: null,
      })) }; break;
      case 'runs': data = { runs: [] }; break;
      case 'options': data = { models: [], efforts: [], tiers: [] }; break;
      case 'dcc_instances': data = { instances: [] }; break;
      case 'messages': data = { messages: [{ id: `${operation.session_id}-message`, role: 'assistant',
        content: operation.session_id }], event_cursor: -1 }; break;
      case 'events': data = { events: [], next_after: operation.after }; break;
      case 'fork_session':
        forkAttempts += 1;
        if (forkAttempts === 1) throw new Error('Unable to reach the CueMesh service');
        forkCreated = true;
        return { data: { source_session_id: sourceSession.id, session: forkedSession,
          copied_messages: 1, created: true }, revision: null };
      default: throw new Error(`Unexpected request: ${operation.kind}`);
    }
    return { data, revision: null };
  };
  let renderer;
  try {
    const Component = await loadCueMeshComponent();
    await act(async () => {
      renderer = create(React.createElement(Component, { visible: true, onManageLocal() {} }));
      await flushTasks();
      await flushTasks();
    });
    await act(async () => {
      renderer.root.findByType('test-sidebar').props.onSession(sourceSession.id);
      await flushTasks();
      await flushTasks();
    });
    const sidebar = () => renderer.root.findByType('test-sidebar');
    assert.equal(sidebar().props.sessionId, sourceSession.id);

    await act(async () => {
      sidebar().props.onForkAgent(targetAgent);
      await flushTasks();
      await flushTasks();
    });
    let forks = operations.filter(({ kind }) => kind === 'fork_session');
    assert.equal(forks.length, 1);
    assert.equal(forks[0].session_id, sourceSession.id);
    assert.equal(forks[0].agent_id, targetAgent.id);
    assert.equal(sidebar().props.sessionId, sourceSession.id, 'a failed fork must leave the source conversation open');

    await act(async () => {
      sidebar().props.onForkAgent(targetAgent);
      await flushTasks();
      await flushTasks();
      await flushTasks();
    });
    forks = operations.filter(({ kind }) => kind === 'fork_session');
    assert.equal(forks.length, 2);
    assert.equal(forks[1].key, forks[0].key, 'an uncertain fork retry must reuse the idempotency key');
    assert.equal(sidebar().props.mainAgentId, targetAgent.id);
    assert.equal(sidebar().props.sessionId, forkedSession.id);
    assert.equal(renderer.root.findByType('test-thread').props.messages[0].content, forkedSession.id);
    assert.ok(operations.some((operation) => operation.kind === 'messages' && operation.session_id === forkedSession.id));

    await act(async () => {
      sidebar().props.onSelectMainAgent(sourceAgent);
      await flushTasks();
      await flushTasks();
    });
    assert.ok(sidebar().props.sessions.some(({ id }) => id === sourceSession.id),
      'the original session must remain available after its history is forked');
    await act(async () => {
      sidebar().props.onSession(sourceSession.id);
      await flushTasks();
      await flushTasks();
    });
    assert.equal(renderer.root.findByType('test-thread').props.messages[0].content, sourceSession.id);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.window = previousWindow;
    globalThis.localStorage = previousStorage;
    globalThis.__desktopTestInvoke = previousInvoke;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('publishes working session model controls while Overview hides the chat view', async () => {
  const previousWindow = globalThis.window;
  const previousStorage = globalThis.localStorage;
  const previousInvoke = globalThis.__desktopTestInvoke;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = { setTimeout: () => 1, clearTimeout() {}, addEventListener() {}, removeEventListener() {} };
  globalThis.localStorage = { getItem: () => null, setItem() {} };
  const writes = [];
  let optionsFail = false;
  let readOptions = true;
  let sessionCreated = false;
  const option = (value) => ({ id: 'model', name: 'Model', category: 'model', currentValue: value,
    options: [{ value, name: value }, { value: 'other-model', name: 'Other Model' }] });
  globalThis.__desktopTestInvoke = async (command, args) => {
    if (command === 'cuemesh_discover') return { base_url: 'http://127.0.0.1:7474', token_required: false };
    const operation = args.request;
    let data;
    switch (operation.kind) {
      case 'agents': data = { agents: [{ id: 'agent', type: 'custom-plugin', name: 'Agent', capabilities: { acp: 'unsupported' } }] }; break;
      case 'runtimes': data = { runtimes: [{ agent_id: 'agent', entrypoints: { acp: { available: true } },
        runtime_provider: {
          id: 'provider-session-options', kind: 'agent', registered: true, execution: 'native',
          options_source: 'session_discovery',
          availability: { command: 'resolved', command_available: true, login: 'unknown' },
          capabilities: { prompt: true },
        },
      }] }; break;
      case 'sessions': data = { sessions: sessionCreated ? [{ id: 'session-options', agent_id: 'agent' }] : [] }; break;
      case 'runs': data = { runs: [] }; break;
      case 'options': data = { models: [], efforts: [], tiers: [] }; break;
      case 'dcc_instances': data = { instances: [] }; break;
      case 'create_session': sessionCreated = true; data = { id: 'session-options', agent_id: 'agent' }; break;
      case 'session_acp_options':
        if (optionsFail && readOptions) throw new Error('options unavailable');
        data = { configOptions: [option('initial-model')] }; break;
      case 'set_session_acp_option':
        writes.push(operation);
        if (optionsFail) throw new Error('write unavailable');
        data = { configOptions: [option(operation.value)] }; break;
      default: throw new Error(`Unexpected request: ${operation.kind}`);
    }
    return { data, revision: null };
  };
  let renderer;
  const states = [];
  try {
    const Component = await loadCueMeshComponent();
    await act(async () => {
      renderer = create(React.createElement(Component, {
        visible: false, modelControlsActive: true, onManageLocal() {},
        onModelStateChange: (state) => states.push(state),
      }));
      await flushTasks();
    });
    const latest = () => states.at(-1);
    assert.equal(latest().status, 'unavailable');
    assert.equal(latest().detail, '当前 Agent 需要活跃会话才能加载可选模型。');
    await act(async () => { latest().onRetry(); await flushTasks(); await flushTasks(); });
    assert.equal(latest().status, 'ready', 'preparing an ACP session must load its model options while Overview is open');
    assert.equal(latest().disabled, false, 'Overview model controls must stay enabled without chat visibility');
    assert.equal(latest().value, 'initial-model');
    await act(async () => { await latest().onSelect('other-model'); await flushTasks(); });
    assert.equal(writes.length, 1);
    assert.equal(writes[0].value, 'other-model');
    assert.equal(latest().value, 'other-model');
    optionsFail = true;
    await act(async () => { await latest().onSelect('initial-model'); await flushTasks(); });
    assert.equal(latest().status, 'error', `missing stale error; states=${JSON.stringify(states.slice(-3))}`);
    assert.ok(latest().onRetry, 'a failed option refresh must expose retry in Overview');
    readOptions = false;
    optionsFail = false;
    await act(async () => { latest().onRetry(); await flushTasks(); });
    assert.equal(latest().status, 'ready', 'retry must recover model options in Overview');
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.window = previousWindow;
    globalThis.localStorage = previousStorage;
    globalThis.__desktopTestInvoke = previousInvoke;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('catalog model choices include a default option in published control state', async () => {
  const previousWindow = globalThis.window;
  const previousStorage = globalThis.localStorage;
  const previousInvoke = globalThis.__desktopTestInvoke;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = { setTimeout: () => 1, clearTimeout() {}, addEventListener() {}, removeEventListener() {} };
  globalThis.localStorage = { getItem: () => null, setItem() {} };
  const contract = {
    id: 'claude-cli', kind: 'agent', registered: true, execution: 'native', options_source: 'run_options',
    availability: { command: 'resolved', command_available: true, login: 'unknown' },
    capabilities: { prompt: true, model_options: true, thought_level_options: true },
  };
  globalThis.__desktopTestInvoke = async (command, args) => {
    if (command === 'cuemesh_discover') return { base_url: 'http://127.0.0.1:7474', token_required: false };
    const data = ({
      agents: { agents: [{ id: 'claude-contract', type: 'claude', name: 'Claude Contract', capabilities: { acp: 'supported' } }] },
      sessions: { sessions: [] },
      runtimes: { runtimes: [{ agent_id: 'claude-contract', entrypoints: { acp: { available: false } }, runtime_provider: null, runtime_contract: contract }] },
      runs: { runs: [] }, options: { models: ['sonnet', 'opus'], efforts: ['high'], tiers: ['standard'] },
      dcc_instances: { instances: [] },
    })[args.request.kind];
    if (!data) throw new Error(`Unexpected request: ${args.request.kind}`);
    return { data, revision: null };
  };
  let renderer;
  const states = [];
  try {
    const Component = await loadCueMeshComponent();
    await act(async () => {
      renderer = create(React.createElement(Component, {
        visible: false, modelControlsActive: true, onManageLocal() {},
        onModelStateChange: (state) => states.push(state),
      }));
      await flushTasks();
      await flushTasks();
    });
    const latest = states.at(-1);
    assert.equal(latest.status, 'ready');
    assert.deepEqual(latest.models.map(({ value }) => value), ['', 'sonnet', 'opus']);
    await act(async () => { await latest.onSelect('sonnet'); });
    assert.equal(states.at(-1).value, 'sonnet');
    await act(async () => { await states.at(-1).onSelect(''); });
    assert.equal(states.at(-1).value, '', 'the default choice restores the Agent default model');
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.window = previousWindow;
    globalThis.localStorage = previousStorage;
    globalThis.__desktopTestInvoke = previousInvoke;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('a chosen DCC skill survives session creation and uncertain-send restore', async () => {
  const previousWindow = globalThis.window;
  const previousStorage = globalThis.localStorage;
  const previousInvoke = globalThis.__desktopTestInvoke;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = { setTimeout: () => 1, clearTimeout() {}, addEventListener() {}, removeEventListener() {} };
  globalThis.localStorage = { getItem: () => null, setItem() {} };
  const target = { id: '90127a48-9620-4c28-902d-24b3fd489035', app: 'blender', label: 'Studio', host_pid: 88, gateway_id: 'desk' };
  const choice = { target, name: 'blender-camera' };
  const operations = [];
  let resolvedCreateRun;
  globalThis.__desktopTestInvoke = async (command, args) => {
    if (command === 'cuemesh_discover') return { base_url: 'http://127.0.0.1:7474', token_required: false };
    const operation = args.request;
    operations.push(operation);
    const data = ({
      agents: { agents: [{ id: 'main', type: 'generic', name: 'Agent', capabilities: { acp: 'supported' } }] },
      runtimes: { runtimes: [{ agent_id: 'main', entrypoints: { acp: { available: true } } }] },
      sessions: { sessions: [] }, runs: { runs: [] }, options: { models: [], efforts: [], tiers: [] },
      dcc_instances: { instances: [target], gateway: { gateway_id: 'desk' } },
      dcc_context: { kind: 'dcc', app: 'blender', captured_at: '2026-01-01T00:00:00Z',
        attrs: { gateway_session: target.id, dcc_lock: target.id, pid: target.host_pid } },
      dcc_skills: { instance_id: target.id, skills: [{ name: choice.name, loaded: true, available: true, status: 'loaded' }] },
      messages: { messages: [], event_cursor: -1 }, events: { next_after: -1, events: [] },
      session_acp_options: { configOptions: [] },
      create_session: { id: 'session-1', agent_id: 'main' },
      run: { id: 'run-1', session_id: 'session-1', agent_id: 'main', kind: 'prompt', status: 'running' },
    })[operation.kind];
    if (operation.kind === 'create_run') {
      await new Promise((resolve) => { resolvedCreateRun = resolve; });
      throw new Error('run admission lost');
    }
    if (!data) throw new Error(`Unexpected request: ${operation.kind}`);
    return { data, revision: null };
  };
  let renderer;
  try {
    const Component = await loadCueMeshComponent();
    await act(async () => { renderer = create(React.createElement(Component, { visible: true, onManageLocal() {} })); });
    await act(async () => { renderer.root.findByProps({ 'aria-label': 'CueMesh 网关设置' }).props.onClick(); });
    await act(async () => {
      renderer.root.findByType('test-instances').props.onConnect('local', '');
      await flushTasks();
    });
    const summary = () => renderer.root.findByProps({ 'aria-label': '选择本轮 DCC 技能' })
      .findByProps({ 'aria-live': 'polite' }).children.join('');
    const detailsNode = { open: true };
    await act(async () => { await flushTasks(); });
    const details = renderer.root.findAllByType('details').find((node) =>
      node.findAllByProps({ 'aria-label': '选择本轮 DCC 技能' }).length > 0);
    assert.ok(details, 'DCC skill picker should be rendered');
    await act(async () => {
      details.props.onToggle({ target: detailsNode, currentTarget: detailsNode });
      await flushTasks();
    });
    await act(async () => {
      renderer.root.findByProps({ 'aria-label': '浏览在线 DCC 实例' })
        .props.onChange({ currentTarget: { value: target.id } });
      await flushTasks();
    });
    const radio = renderer.root.findAllByType('input').find((node) => node.props.type === 'radio' && node.props.checked === false);
    assert.ok(radio, 'skill option radio should be rendered');
    await act(async () => { radio.props.onChange(); await flushTasks(); });
    assert.equal(summary(), choice.name);
    // Gaining a session for the current draft (first send) must keep the choice on an uncertain send.
    let sendPromise;
    await act(async () => {
      sendPromise = renderer.root.findByType('test-thread').props.onSend('inspect the camera');
      await flushTasks();
    });
    assert.equal(operations.some(({ kind }) => kind === 'create_session'), true);
    assert.equal(summary(), choice.name, 'the skill choice must survive session creation');
    await act(async () => { resolvedCreateRun(); await sendPromise; await flushTasks(); });
    assert.ok(renderer.root.findAllByProps({ 'aria-label': '未确认的消息' }).length === 1,
      'the uncertain send should be shown');
    const autoButton = renderer.root.findAllByType('button').find((node) => node.children.join('') === '自动选择');
    assert.ok(autoButton, 'auto skill button should be rendered');
    await act(async () => { autoButton.props.onClick(); await flushTasks(); });
    assert.equal(summary(), '自动', 'clearing the choice before restore should exercise restoration');
    await act(async () => {
      renderer.root.findAllByType('button').find((node) => node.children.join('') === '恢复到输入框').props.onClick();
      await flushTasks();
    });
    assert.equal(renderer.root.findByType('test-thread').props.draft.prompt, 'inspect the camera');
    assert.equal(summary(), choice.name, 'restoring the uncertain send must restore its skill choice');
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.window = previousWindow;
    globalThis.localStorage = previousStorage;
    globalThis.__desktopTestInvoke = previousInvoke;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});
