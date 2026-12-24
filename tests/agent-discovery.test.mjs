import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import React, { act } from 'react';
import { create } from 'react-test-renderer';
import { build } from 'esbuild';
import { detectedAgentTransport } from '../src/windows/main/agentDiscovery.ts';

const require = createRequire(import.meta.url);

test('discovery only selects a route that has the inputs it needs', () => {
  const base = { id: 'agent', display_name: 'Agent', installed: true };
  assert.equal(detectedAgentTransport({ ...base, executable: null, supported_transports: ['acp'] }), undefined);
  assert.equal(detectedAgentTransport({ ...base, executable: 'agent.exe', supported_transports: ['acp'] }), 'acp');
  assert.equal(
    detectedAgentTransport({ ...base, executable: null, managed_executable: 'C:\\managed\\codex.exe', supported_transports: ['acp'] }),
    'acp',
  );
  assert.equal(
    detectedAgentTransport({ ...base, executable: null, preferred_executable: 'C:\\managed\\codex.exe', supported_transports: ['acp'] }),
    'acp',
  );
  assert.equal(detectedAgentTransport({ ...base, executable: null, supported_transports: ['mcp'] }), 'mcp');
  assert.equal(detectedAgentTransport({ ...base, executable: null, supported_transports: ['stream'] }), undefined);
  assert.equal(detectedAgentTransport({ ...base, executable: 'workbuddy.exe', supported_transports: [] }), undefined);
});

const fixtures = {
  name: 'agent-discovery-fixtures',
  setup(builder) {
    builder.onResolve({ filter: /^react(?:\/jsx-runtime)?$/ }, (args) => ({
      path: pathToFileURL(require.resolve(args.path)).href, external: true,
    }));
    builder.onResolve({ filter: /^lucide-react$/ }, () => ({ path: 'icons', namespace: 'fixture' }));
    builder.onResolve({ filter: /^@lobehub\/ui$/ }, () => ({ path: 'ui', namespace: 'fixture' }));
    builder.onResolve({ filter: /^\.\.\/\.\.\/api\/tauriCommands$/ }, () => ({ path: 'api', namespace: 'fixture' }));
    builder.onResolve({ filter: /^\.\.\/\.\.\/components\/guidance\/AgentInstallPanelHost$/ }, () => ({ path: 'agent-install', namespace: 'fixture' }));
    builder.onResolve({ filter: /^\.\.\/\.\.\/components\/guidance\/AgentModelSelector$/ }, () => ({ path: 'model-selector', namespace: 'fixture' }));
    builder.onResolve({ filter: /^\.\.\/\.\.\/components\/(IntegrationIcon|DccMcpBrand)$/ }, () => ({ path: 'empty', namespace: 'fixture' }));
    builder.onResolve({ filter: /^\.\/CueMeshView$/ }, () => ({ path: 'cue', namespace: 'fixture' }));
    builder.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => ({ loader: 'js', contents: {
      icons: `import React from 'react'; const Icon = () => React.createElement('i');
        export { Icon as Bot, Icon as Check, Icon as CircleDot, Icon as Copy, Icon as LayoutDashboard,
          Icon as MessageSquare, Icon as Plug, Icon as Plus, Icon as RefreshCw, Icon as RotateCcw,
          Icon as Save, Icon as Search, Icon as Send, Icon as Settings2, Icon as Sparkles,
          Icon as Trash2, Icon as Users, Icon as Waypoints, Icon as X,
          Icon as Image, Icon as ChevronDown, Icon as FileDiff, Icon as Images,
          Icon as SquareTerminal, Icon as Wrench, Icon as Square, Icon as Volume2 };`,
      ui: `import React from 'react'; export const Button = ({children, ...props}) => React.createElement('button', props, children);
        export const Segmented = (props) => React.createElement('test-segmented', props);`,
      'agent-install': `import React from 'react'; export const AgentInstallPanelHost = (props) => React.createElement('test-agent-install-panel', props);`,
      'model-selector': `import React from 'react'; export const AgentModelSelector = (props) => React.createElement('test-model-selector', props);`,
      api: `const call = (name) => (...args) => globalThis.__discoveryApi[name](...args);
        export const deleteAgentProfile=call('deleteAgentProfile'), listAgentProfiles=call('listAgentProfiles'),
          listAgentSkills=call('listAgentSkills'), provisionAgent=call('provisionAgent'), resetAgentSession=call('resetAgentSession'),
          runAgentPrompt=call('runAgentPrompt'), saveAgentProfile=call('saveAgentProfile'), scanLocalAgents=call('scanLocalAgents');`,
      empty: 'export default function Stub() { return null; }',
      cue: `import React from 'react'; export default function CueMesh(props) { return React.createElement('test-cuemesh', props); }`,
    }[path] }));
  },
};

async function loadAgentCanvas() {
  const result = await build({ entryPoints: ['src/windows/main/AgentCanvasView.tsx'], bundle: true,
    platform: 'node', format: 'esm', write: false, plugins: [fixtures], logLevel: 'silent' });
  const url = 'data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].text).toString('base64');
  return (await import(url)).default;
}

test('config-only WorkBuddy and CodeBuddy do not create fake connections', async () => {
  const oldAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  const oldStorage = globalThis.localStorage;
  const oldApi = globalThis.__discoveryApi;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  const agents = [
    { id: 'workbuddy', display_name: 'WorkBuddy', installed: true, connected: false, version: 'config detected', executable: null, supported_transports: [], detected_from: ['config'] },
    { id: 'codebuddy-config', display_name: 'CodeBuddy config only', installed: true, connected: false, version: 'config detected', executable: null, supported_transports: ['acp'], detected_from: ['config'] },
    { id: 'codebuddy', display_name: 'CodeBuddy', installed: true, connected: false, version: 'detected', executable: 'codebuddy.exe', default_args: ['--acp'], supported_transports: ['acp'], detected_from: ['PATH'], managed_config_supported: false },
  ];
  const saved = [];
  const provisioning = [];
  globalThis.__discoveryApi = {
    listAgentProfiles: async () => saved,
    listAgentSkills: async () => [],
    scanLocalAgents: async () => agents,
    provisionAgent: async (...args) => { provisioning.push(args); },
    saveAgentProfile: async (profile) => { saved.push(profile); return [...saved]; },
  };
  let renderer;
  try {
    const component = await loadAgentCanvas();
    await act(async () => { renderer = create(React.createElement(component, { visible: true, gatewayUrl: 'http://127.0.0.1:9765', gatewayReachable: true })); });
    await act(async () => { renderer.root.findByType('test-cuemesh').props.onManageLocal('connectors'); });
    const card = (name) => renderer.root.findAllByType('button').find((button) =>
      button.findAllByType('span').some((span) => span.children.includes(name)));
    await act(async () => { card('WorkBuddy').props.onClick(); });
    assert.match(renderer.root.findByProps({ role: 'status' }).children[0].children.join(''), /WorkBuddy Enterprise/);
    assert.equal(saved.length, 0);
    assert.equal(provisioning.length, 0);
    await act(async () => { card('CodeBuddy config only').props.onClick(); });
    assert.match(renderer.root.findByProps({ role: 'status' }).children[0].children.join(''), /没有找到可用于一键接入/);
    assert.equal(saved.length, 0);
    assert.equal(provisioning.length, 0);
    await act(async () => { card('CodeBuddy').props.onClick(); });
    assert.equal(saved.length, 1);
    assert.equal(saved[0].transport, 'acp');
    assert.equal(saved[0].command, 'codebuddy.exe');
    assert.deepEqual(saved[0].args, ['--acp']);
    assert.equal(provisioning.length, 0, 'an unsupported managed config must not be written');
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.IS_REACT_ACT_ENVIRONMENT = oldAct;
    globalThis.localStorage = oldStorage;
    globalThis.__discoveryApi = oldApi;
  }
});

test('local agent restoration keeps partial output copyable and drops empty pending rows', async () => {
  const { localStorage, IS_REACT_ACT_ENVIRONMENT, __discoveryApi } = globalThis;
  const session = JSON.stringify([
    { id: 'u', role: 'user', text: 'Inspect', status: 'complete' },
    { id: 'a', role: 'assistant', text: 'Partial result', status: 'streaming' },
    { id: 'b', role: 'assistant', text: '', status: 'pending' },
  ]);
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.localStorage = {
    getItem: key => key === 'dcc-mcp.agent-session.v2.local' ? session : null,
    setItem() {}, removeItem() {},
  };
  globalThis.__discoveryApi = {
    listAgentProfiles: async () => [{ id: 'local', name: 'Local', transport: 'stream', skills: [] }],
    listAgentSkills: async () => [], scanLocalAgents: async () => [],
  };
  let renderer;
  try {
    const component = await loadAgentCanvas();
    await act(async () => { renderer = create(React.createElement(component, { visible: true })); });
    await act(async () => renderer.root.findByType('test-cuemesh').props.onManageLocal('agents'));
    assert.equal(renderer.root.findAllByProps({ className: 'av-run-status' }).length, 0);
    assert.equal(renderer.root.findAllByProps({ className: 'dc-reply' }).length, 1);
    assert.equal(renderer.root.findAllByProps({ 'aria-label': '复制回复' }).length, 1);
    assert.ok(renderer.root.findAll(node => node.children.includes('Partial result')).length);
    assert.deepEqual(renderer.root.findByProps({ className: 'dc-system' }).children, ['回复已中断']);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    Object.assign(globalThis, { localStorage, IS_REACT_ACT_ENVIRONMENT, __discoveryApi });
  }
});

test('Overview binds live CueMesh model state and Connectors refresh stays synchronized', async () => {
  const { localStorage, IS_REACT_ACT_ENVIRONMENT, __discoveryApi } = globalThis;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  const savedProfile = { id: 'local-codex', name: 'Codex', transport: 'acp', skills: [] };
  globalThis.__discoveryApi = {
    listAgentProfiles: async () => [savedProfile],
    listAgentSkills: async () => [],
    scanLocalAgents: async () => [],
  };
  let renderer;
  try {
    const component = await loadAgentCanvas();
    await act(async () => {
      renderer = create(React.createElement(component, {
        visible: true,
        gatewayUrl: 'http://127.0.0.1:9765',
        gatewayReachable: true,
        gatewayVerified: true,
      }));
    });
    const cuemesh = () => renderer.root.findByType('test-cuemesh');
    await act(async () => {
      renderer.root.findByType('test-segmented').props.onChange('overview');
    });
    assert.equal(renderer.root.findAllByType('test-model-selector').length, 0);

    const selected = [];
    await act(async () => {
      cuemesh().props.onModelStateChange({
        status: 'ready',
        agentName: 'Codex',
        models: [{ value: 'gpt-5.2', label: 'GPT-5.2' }],
        value: 'gpt-5.2',
        disabled: false,
        detail: '选择会同步到当前 CueMesh 会话。',
        onSelect: async (value) => {
          selected.push(value);
          if (value === 'bad-model') throw new Error('Model rejected');
        },
      });
    });
    const selector = renderer.root.findByType('test-model-selector');
    assert.deepEqual(selector.props.models, [{ value: 'gpt-5.2', label: 'GPT-5.2' }]);
    assert.equal(selector.props.value, 'gpt-5.2');
    await act(async () => { await selector.props.onChange('gpt-5.2'); });
    assert.deepEqual(selected, ['gpt-5.2']);
    await act(async () => { await selector.props.onChange('bad-model'); });
    assert.match(renderer.root.findByProps({ role: 'alert' }).children[0].children.join(''), /Model rejected/);

    let retried = 0;
    await act(async () => {
      cuemesh().props.onModelStateChange({
        status: 'error',
        agentName: 'Codex',
        models: [],
        value: '',
        disabled: true,
        error: 'Catalog offline',
        onSelect: async () => undefined,
        onRetry: () => { retried += 1; },
      });
    });
    const retryButton = renderer.root.findAllByType('button').find((btn) => btn.children.includes('重试'));
    assert.ok(retryButton);
    await act(async () => { retryButton.props.onClick(); });
    assert.equal(retried, 1);

    await act(async () => {
      renderer.root.findByType('test-segmented').props.onChange('connectors');
    });
    const panel = () => renderer.root.findByType('test-agent-install-panel');
    const initialToken = panel().props.refreshToken;
    await act(async () => {
      panel().props.onAgentsChanged([
        { id: 'codex', display_name: 'Codex', version: '1.2.3', installed: true, connected: false, supported_transports: ['acp'], executable: 'codex.exe' },
      ]);
    });
    const codexCard = renderer.root.findAllByType('button').find((btn) =>
      btn.findAllByType('span').some((span) => span.children.includes('Codex')));
    assert.ok(codexCard);
    assert.ok(codexCard.findAllByType('span').some((span) => span.children.includes('已配置')));

    const refreshButton = renderer.root.findAllByType('button').find((btn) => btn.children.includes('刷新'));
    assert.ok(refreshButton);
    await act(async () => { refreshButton.props.onClick(); });
    assert.equal(panel().props.refreshToken, initialToken + 1);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    Object.assign(globalThis, { localStorage, IS_REACT_ACT_ENVIRONMENT, __discoveryApi });
  }
});
