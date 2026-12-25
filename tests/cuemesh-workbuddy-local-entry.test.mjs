import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import React, { act } from 'react';
import { create } from 'react-test-renderer';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);
const flushTasks = () => new Promise((resolve) => setImmediate(resolve));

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

const cueMeshFixture = {
  name: 'workbuddy-local-entry-view',
  setup(builder) {
    reactResolver(builder);
    builder.onResolve({ filter: /\.css$/ }, () => ({ path: 'css', namespace: 'view' }));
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
    builder.onResolve({ filter: /^@tauri-apps\/api\/core$/ }, () => ({ path: 'tauri', namespace: 'view' }));
    builder.onResolve({ filter: /^@assistant-ui\/react$/ }, (args) => ({
      path: pathToFileURL(require.resolve(args.path)).href,
      external: true,
    }));
    builder.onResolve({ filter: /^@auroraview\/agent-ui$/ }, () => ({ path: 'workspace', namespace: 'view' }));
    builder.onResolve({ filter: /^lucide-react$/ }, () => ({ path: 'icons', namespace: 'view' }));
    builder.onResolve({ filter: /^\.\/cuemesh\// }, (args) => {
      const names = new Set([
        'Reports', 'Avatar', 'Settings', 'Instances', 'Bots', 'ReferenceImage', 'TeamWorkflows',
        'StudioPanel', 'WorkspaceSidebar', 'AgentExtensions', 'AgentOverview', 'SkillReview', 'SubagentActivity', 'Thread',
      ]);
      const name = args.path.split('/').at(-1);
      return names.has(name) ? { path: name, namespace: 'view' } : undefined;
    });
    builder.onLoad({ filter: /.*/, namespace: 'view' }, ({ path }) => {
      const sources = {
        css: '',
        tauri: 'export const invoke=(...args)=>globalThis.__workbuddyEntryInvoke(...args);',
        workspace: `import React from 'react';
          export function AgentWorkspace({history, children, preview}) {
            return React.createElement('test-workspace', null, history, children, preview);
          }`,
        icons: `import React from 'react'; const Icon=()=>React.createElement('i');
          export {Icon as Blocks, Icon as Bot, Icon as ChevronDown, Icon as Circle, Icon as ListChecks,
            Icon as PanelRight, Icon as Settings2, Icon as ShieldCheck, Icon as Sparkles, Icon as UsersRound, Icon as Waypoints};`,
        Thread: `import React from 'react';
          export default function Thread(props) { return React.createElement('test-thread', props); }`,
        WorkspaceSidebar: `import React from 'react';
          export default function Sidebar(props) { return React.createElement('test-sidebar', props); }`,
        Settings: `import React from 'react';
          export default function Settings(props) { return React.createElement('test-settings', props); }`,
        StudioPanel: `import React from 'react';
          export default function StudioPanel(props) { return React.createElement('test-studio', props); }`,
        ReferenceImage: `export const ReferencePicker=()=>null; export const ReferencePreview=()=>null;
          export const readReference=async()=>'';`,
      };
      return { contents: sources[path] ?? 'export default function Stub(){return null}', loader: 'js' };
    });
  },
};

test('routes the local connector entry to settings without making it the main chat agent', async () => {
  const previous = {
    window: globalThis.window,
    localStorage: globalThis.localStorage,
    invoke: globalThis.__workbuddyEntryInvoke,
    act: globalThis.IS_REACT_ACT_ENVIRONMENT,
  };
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = { setTimeout: () => 1, clearTimeout() {}, addEventListener() {}, removeEventListener() {} };
  globalThis.localStorage = { getItem: () => null, setItem() {} };
  const agents = [
    { id: 'workbuddy-local', type: 'workbuddy', name: 'WorkBuddy Local', description: 'Submit text', capabilities: { acp: 'supported', sessions: 'supported' } },
    { id: 'main', type: 'generic', name: 'Main', description: 'Chat', capabilities: { acp: 'supported' } },
  ];
  const runtimes = [
    { agent_id: 'workbuddy-local', entrypoints: { acp: { available: true, transport: 'workbuddy-local-assistant' } } },
    { agent_id: 'main', entrypoints: { acp: { available: true } } },
  ];
  globalThis.__workbuddyEntryInvoke = async (command, args) => {
    if (command === 'cuemesh_discover') return { base_url: 'http://127.0.0.1:7474', token_required: false };
    let data;
    switch (args.request.kind) {
      case 'agents': data = { agents }; break;
      case 'sessions': data = {
        sessions: [
          { id: 'local-history', agent_id: 'workbuddy-local', updated_at: '2026-12-01T00:00:00Z' },
          { id: 'main-history', agent_id: 'main', updated_at: '2026-12-01T00:00:00Z' },
        ],
      }; break;
      case 'runtimes': data = { runtimes }; break;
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
      platform: 'node', format: 'esm', write: false, plugins: [cueMeshFixture], logLevel: 'silent' });
    const Component = (await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`)).default;
    await act(async () => {
      renderer = create(React.createElement(Component, { visible: true, onManageLocal() {} }));
      await flushTasks();
    });
    const sidebar = renderer.root.findByType('test-sidebar');
    assert.equal(sidebar.props.mainAgentId, 'main');
    assert.equal(sidebar.props.agentId, 'main');
    assert.equal(sidebar.props.workbuddyLocalAgentIds.has('workbuddy-local'), true);
    assert.deepEqual(sidebar.props.sessions.map(({ id }) => id), ['main-history']);

    await act(async () => {
      sidebar.props.onAgent(agents[0]);
      await flushTasks();
    });
    const settings = renderer.root.findByType('test-settings');
    assert.equal(settings.props.section, 'agents');
    assert.equal(settings.props.agentId, 'workbuddy-local');
    assert.equal(settings.props.runtime.transport, 'workbuddy-local-assistant');
    assert.equal(settings.props.mainAgentId, 'main');
    assert.equal(settings.props.onSetMainAgent, undefined);
    assert.equal(renderer.root.findAllByType('test-thread').length, 0);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.window = previous.window;
    globalThis.localStorage = previous.localStorage;
    globalThis.__workbuddyEntryInvoke = previous.invoke;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previous.act;
  }
});

const sidebarFixture = {
  name: 'workbuddy-local-sidebar',
  setup(builder) {
    reactResolver(builder);
    builder.onResolve({ filter: /^lucide-react$/ }, () => ({ path: 'icons', namespace: 'sidebar' }));
    builder.onResolve({ filter: /^\.\/Avatar$/ }, () => ({ path: 'avatar', namespace: 'sidebar' }));
    builder.onLoad({ filter: /.*/, namespace: 'sidebar' }, ({ path }) => ({
      contents: path === 'icons'
        ? `import React from 'react'; const Icon=()=>React.createElement('i');
           export {Icon as MessageSquare, Icon as Pin, Icon as Plus, Icon as Search, Icon as Send};`
        : `import React from 'react'; export default function Avatar(){return React.createElement('test-avatar')}`,
      loader: 'js',
    }));
  },
};

for (const transport of ['workbuddy-http-acp', 'endpoint']) test(`routes an unavailable WorkBuddy ${transport} Agent to settings without switching the main conversation`, async () => {
  const previous = {
    window: globalThis.window, localStorage: globalThis.localStorage,
    invoke: globalThis.__workbuddyEntryInvoke, act: globalThis.IS_REACT_ACT_ENVIRONMENT,
  };
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = { setTimeout: () => 1, clearTimeout() {}, addEventListener() {}, removeEventListener() {} };
  globalThis.localStorage = { getItem: () => null, setItem() {} };
  const agents = [
    { id: 'workbuddy', type: 'workbuddy', name: 'WorkBuddy', capabilities: { acp: 'supported' } },
    { id: 'main', type: 'generic', name: 'Main', capabilities: { acp: 'supported' } },
  ];
  const runtimes = [
    { agent_id: 'workbuddy', entrypoints: { acp: { available: false, transport } } },
    { agent_id: 'main', entrypoints: { acp: { available: true } } },
  ];
  globalThis.__workbuddyEntryInvoke = async (command, args) => {
    if (command === 'cuemesh_discover') return { base_url: 'http://127.0.0.1:7474', token_required: false };
    const data = {
      agents: { agents }, runtimes: { runtimes }, sessions: { sessions: [] }, runs: { runs: [] },
      options: { models: [], efforts: [], tiers: [] }, dcc_instances: { instances: [] },
    }[args.request.kind];
    if (!data) throw new Error(`Unexpected request: ${args.request.kind}`);
    return { data, revision: null };
  };
  let renderer;
  try {
    const result = await build({ entryPoints: ['src/windows/main/CueMeshView.tsx'], bundle: true,
      platform: 'node', format: 'esm', write: false, plugins: [cueMeshFixture], logLevel: 'silent' });
    const Component = (await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`)).default;
    await act(async () => {
      renderer = create(React.createElement(Component, { visible: true, onManageLocal() {} }));
      await flushTasks();
    });
    const sidebar = renderer.root.findByType('test-sidebar');
    assert.equal(sidebar.props.mainAgentId, 'main');
    await act(async () => { sidebar.props.onAgent(agents[0]); await flushTasks(); });
    const settings = renderer.root.findByType('test-settings');
    assert.equal(settings.props.section, 'agents');
    assert.equal(settings.props.agentId, 'workbuddy');
    assert.equal(settings.props.runtime.available, false);
    assert.equal(settings.props.mainAgentId, 'main');
    assert.equal(settings.props.onSetMainAgent, undefined);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.window = previous.window;
    globalThis.localStorage = previous.localStorage;
    globalThis.__workbuddyEntryInvoke = previous.invoke;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previous.act;
  }
});

test('shows the local connector capability boundary in the Agent roster', async () => {
  const previous = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  let renderer;
  try {
    const result = await build({ entryPoints: ['src/windows/main/cuemesh/WorkspaceSidebar.tsx'], bundle: true,
      platform: 'node', format: 'esm', write: false, plugins: [sidebarFixture], logLevel: 'silent' });
    const Sidebar = (await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`)).default;
    const agent = { id: 'workbuddy-local', name: 'WorkBuddy Local', description: 'Submit text', capabilities: { acp: 'supported' } };
    const selected = [];
    await act(async () => {
      renderer = create(React.createElement(Sidebar, {
        agents: [agent], mainAgentId: undefined, workbuddyLocalAgentIds: new Set([agent.id]), agentId: '',
        sessions: [], sessionId: '', query: '', locked: false, connected: true, workingAgentIds: new Set(),
        tools: null, onSearch() {}, onAgent: (value) => selected.push(value), onSession() {}, onNew() {},
      }));
    });
    const entry = renderer.root.findAll((node) => node.type === 'button' && node.props['data-local-connector'] === 'true')[0];
    assert.ok(entry);
    assert.match(entry.props['aria-label'], /连接与文本提交面板/);
    assert.match(textContent(entry), /文本提交 · 无实时回复/);
    assert.doesNotMatch(textContent(entry), /主 Agent/);
    await act(async () => entry.props.onClick());
    assert.deepEqual(selected, [agent]);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.IS_REACT_ACT_ENVIRONMENT = previous;
  }
});

test('uses provider capability records for Agent roster chat readiness', async () => {
  const previous = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const ready = { id: 'provider-ready', name: 'Provider Ready', description: 'Converse', capabilities: { acp: 'unsupported' } };
  const blocked = { id: 'provider-blocked', name: 'Provider Blocked', description: 'Should not chat', capabilities: { acp: 'supported' } };
  const missing = { id: 'provider-missing', name: 'Provider Missing', description: 'Binary missing', capabilities: { acp: 'supported' } };
  const runtimes = [
    { agent_id: ready.id, entrypoints: {}, runtime_provider: {
      id: 'provider', kind: 'agent', registered: true, capabilities: { prompt: true },
    } },
    { agent_id: blocked.id, entrypoints: { acp: { available: true } }, runtime_provider: {
      id: 'provider', kind: 'agent', registered: false, capabilities: { prompt: true },
    } },
    { agent_id: missing.id, entrypoints: { acp: { available: false } }, runtime_provider: {
      id: 'codex-app-server', kind: 'agent', registered: true, execution: 'native',
      capabilities: { prompt: true, dcc_context: true, reference_images: true, runtime_approvals: true },
      availability: { command: 'not_found', command_available: false, login: 'unknown' },
    } },
  ];
  let renderer;
  try {
    const result = await build({ entryPoints: ['src/windows/main/cuemesh/WorkspaceSidebar.tsx'], bundle: true,
      platform: 'node', format: 'esm', write: false, plugins: [sidebarFixture], logLevel: 'silent' });
    const Sidebar = (await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`)).default;
    await act(async () => {
      renderer = create(React.createElement(Sidebar, {
        agents: [ready, blocked, missing], runtimes, mainAgentId: ready.id, workbuddyLocalAgentIds: new Set(), agentId: ready.id,
        sessions: [], sessionId: '', query: '', locked: false, connected: true, workingAgentIds: new Set(),
        tools: null, onSearch() {}, onAgent() {}, onSession() {}, onNew() {},
      }));
    });
    const readyEntry = renderer.root.findAll((node) => node.type === 'button' && node.props['data-main-agent'] === 'true')[0];
    const blockedEntry = renderer.root.findAll((node) => node.type === 'button')
      .find((button) => textContent(button).includes('Provider Blocked'));
    const missingEntry = renderer.root.findAll((node) => node.type === 'button')
      .find((button) => textContent(button).includes('Provider Missing'));
    assert.ok(readyEntry);
    assert.ok(blockedEntry);
    assert.ok(missingEntry);
    assert.doesNotMatch(textContent(readyEntry), /工具与配置/);
    assert.match(textContent(blockedEntry), /配置/);
    assert.match(textContent(missingEntry), /配置/);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.IS_REACT_ACT_ENVIRONMENT = previous;
  }
});

test('keeps the unauthenticated WorkBuddy setup entry visible next to a ready main Agent', async () => {
  const previous = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const main = { id: 'main', name: 'Main', capabilities: { acp: 'supported' } };
  const workbuddy = { id: 'workbuddy', name: 'WorkBuddy', type: 'workbuddy', capabilities: { acp: 'supported' } };
  const selected = [];
  let renderer;
  try {
    const result = await build({ entryPoints: ['src/windows/main/cuemesh/WorkspaceSidebar.tsx'], bundle: true,
      platform: 'node', format: 'esm', write: false, plugins: [sidebarFixture], logLevel: 'silent' });
    const Sidebar = (await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`)).default;
    await act(async () => {
      renderer = create(React.createElement(Sidebar, {
        agents: [main, workbuddy], runtimes: [
          { agent_id: main.id, entrypoints: { acp: { available: true } } },
          { agent_id: workbuddy.id, entrypoints: { acp: { transport: 'workbuddy-http-acp', available: false } } },
        ], mainAgentId: main.id, agentId: main.id, workbuddyLocalAgentIds: new Set(), sessions: [], sessionId: '',
        query: '', locked: false, connected: true, workingAgentIds: new Set(), tools: null,
        onSearch() {}, onAgent: (value) => selected.push(value), onSession() {}, onNew() {},
      }));
    });
    const entry = renderer.root.findAllByType('button').find((button) => textContent(button).includes('启动并登录'));
    assert.ok(entry);
    assert.equal(entry.props.disabled, false);
    await act(async () => entry.props.onClick());
    assert.deepEqual(selected, [workbuddy]);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.IS_REACT_ACT_ENVIRONMENT = previous;
  }
});

const settingsFixture = {
  name: 'workbuddy-local-settings',
  setup(builder) {
    reactResolver(builder);
    builder.onResolve({ filter: /^\.\/(Avatar|EnterpriseConnection|WorkBuddyLocalConnection|WorkBuddyHttpAuth|client)$/ }, (args) => ({
      path: args.path.slice(2), namespace: 'settings',
    }));
    builder.onLoad({ filter: /.*/, namespace: 'settings' }, ({ path }) => {
      const sources = {
        Avatar: `import React from 'react'; export default function Avatar(){return React.createElement('test-avatar')};
          export const avatarPresets=[]; export const validAvatar=()=>true;`,
        EnterpriseConnection: 'export default function EnterpriseConnection(){return null}',
        WorkBuddyLocalConnection: `import React from 'react';
          export default function Connection(props){return React.createElement('test-workbuddy-connection', props)};`,
        WorkBuddyHttpAuth: `import React from 'react';
          export default function WorkBuddyHttpAuth(props){return React.createElement('test-workbuddy-http-auth', props)}`,
        client: `export const field='field', primary='primary', secondary='secondary';
          export const errorMessage=(cause)=>String(cause?.message ?? cause);
          export const request=(...args)=>globalThis.__workbuddySettingsRequest(...args);
          export const read=(...args)=>globalThis.__workbuddySettingsRead(...args);`,
      };
      return { contents: sources[path], loader: 'js' };
    });
  },
};

test('puts the WorkBuddy connection and submit panel ahead of generic Agent profile fields', async () => {
  const previous = {
    request: globalThis.__workbuddySettingsRequest,
    read: globalThis.__workbuddySettingsRead,
    act: globalThis.IS_REACT_ACT_ENVIRONMENT,
  };
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.__workbuddySettingsRead = async () => { throw new Error('unexpected read'); };
  globalThis.__workbuddySettingsRequest = async () => ({
    data: {
      id: 'workbuddy-local', name: 'WorkBuddy Local', avatar: '', description: 'Submit text', instructions: '',
      capabilities: { acp: 'supported', sessions: 'supported' },
    },
    revision: 1,
  });
  let renderer;
  try {
    const result = await build({ entryPoints: ['src/windows/main/cuemesh/Settings.tsx'], bundle: true,
      platform: 'node', format: 'esm', write: false, plugins: [settingsFixture], logLevel: 'silent' });
    const Settings = (await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`)).default;
    await act(async () => {
      renderer = create(React.createElement(Settings, {
        section: 'agents', connection: { baseUrl: 'http://127.0.0.1:7474', token: '' }, agentId: 'workbuddy-local',
        mainAgentId: 'main', onSetMainAgent() {}, proposal: undefined, templates: [], locked: false,
        onAgent() {}, onCreated() {}, onManage() {}, runtime: { transport: 'workbuddy-local-assistant', available: true },
        onRuntime() {},
      }));
      await flushTasks();
    });
    const boundary = renderer.root.findByProps({ 'aria-label': 'WorkBuddy Local 能力边界' });
    const boundaryText = textContent(boundary);
    assert.match(boundaryText, /仅向 WorkBuddy 提交文本，不提供流式或逐次回复/);
    assert.match(boundaryText, /账号历史与单次提交没有关联/);
    assert.match(boundaryText, /不支持模型、思考强度、远端取消或设为主 Agent/);
    assert.equal(renderer.root.findAllByType('test-workbuddy-connection').length, 1);
    assert.equal(renderer.root.findAllByType('button').some((button) => textContent(button).includes('设为主 Agent')), false);
    const headings = renderer.root.findAll((node) => node.type === 'h5').map(textContent);
    assert.ok(headings.indexOf('本机文本提交连接器') < headings.indexOf('Agent 资料'));
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.__workbuddySettingsRequest = previous.request;
    globalThis.__workbuddySettingsRead = previous.read;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previous.act;
  }
});

test('shows HTTP ACP authorization in settings even when its runtime is unavailable for chat', async () => {
  const previous = {
    request: globalThis.__workbuddySettingsRequest, read: globalThis.__workbuddySettingsRead,
    act: globalThis.IS_REACT_ACT_ENVIRONMENT,
  };
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const runtime = { transport: 'workbuddy-http-acp', available: false };
  globalThis.__workbuddySettingsRequest = async () => ({
    data: { id: 'workbuddy', name: 'WorkBuddy', avatar: '', description: '', instructions: '', capabilities: {} }, revision: 1,
  });
  globalThis.__workbuddySettingsRead = async (_connection, query) => {
    assert.equal(query.kind, 'runtimes');
    return { runtimes: [{ agent_id: 'workbuddy', entrypoints: { acp: runtime } }] };
  };
  let renderer;
  try {
    const result = await build({ entryPoints: ['src/windows/main/cuemesh/Settings.tsx'], bundle: true,
      platform: 'node', format: 'esm', write: false, plugins: [settingsFixture], logLevel: 'silent' });
    const Settings = (await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`)).default;
    await act(async () => {
      renderer = create(React.createElement(Settings, {
        section: 'agents', connection: { baseUrl: 'http://127.0.0.1:7474', token: '' }, agentId: 'workbuddy',
        mainAgentId: 'main', proposal: undefined, templates: [], locked: false,
        onAgent() {}, onCreated() {}, onManage() {}, runtime, onRuntime() {},
      }));
      await flushTasks();
    });
    const auth = renderer.root.findByType('test-workbuddy-http-auth');
    assert.equal(auth.props.agentId, 'workbuddy');
    assert.equal(auth.props.locked, false);
    assert.equal(renderer.root.findAllByType('button').some((button) => textContent(button).includes('设为主 Agent')), false);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.__workbuddySettingsRequest = previous.request;
    globalThis.__workbuddySettingsRead = previous.read;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previous.act;
  }
});
