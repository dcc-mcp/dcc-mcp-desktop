import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import React, { act } from 'react';
import { create } from 'react-test-renderer';
import { build } from 'esbuild';

if (!process.argv[2] || (process.argv[3] && !['codex', 'claude', 'codebuddy-options'].includes(process.argv[3]))) {
  throw new Error('Usage: cuemesh-desktop-agent-live.mjs <cuemesh.exe> [codex|claude|codebuddy-options]');
}
const agentKind = process.argv[3] ?? 'codex';
const marker = agentKind === 'codex' ? 'DESKTOP_CODEX_SMOKE_OK' : 'DESKTOP_CLAUDE_SMOKE_OK';
const prompt = `Reply with exactly: ${marker}`;
const effortMatches = (expected, actual) => actual === expected || (agentKind === 'codebuddy-options'
  && expected === 'enabled' && ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(actual));
const executable = resolve(process.argv[2]);
const tempRoot = await realpath(tmpdir());
const root = await realpath(await mkdtemp(join(tempRoot, 'dcc-codex-desktop-')));
const relativeRoot = relative(tempRoot, root);
assert.ok(relativeRoot && !isAbsolute(relativeRoot) && !relativeRoot.startsWith('..') && basename(root).startsWith('dcc-codex-desktop-'));
const manifests = join(root, 'manifests');
const workspace = join(root, 'workspace');
await mkdir(manifests);
await mkdir(workspace);
await copyFile(agentKind === 'codex' ? 'scripts/windows/preview-codex.cuemesh.yaml'
  : agentKind === 'codebuddy-options' ? 'scripts/windows/preview-codebuddy.cuemesh.yaml' : 'scripts/windows/preview.cuemesh.yaml',
  join(manifests, 'agent.cuemesh.yaml'));
const token = randomBytes(32).toString('hex');
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.toUpperCase().startsWith('CUEMESH_')));
Object.assign(env, { CUEMESH_HOME: root, CUEMESH_DIR: manifests, CUEMESH_WORKSPACE: workspace,
  CUEMESH_DATABASE_URL: join(root, 'cue.db'), CUEMESH_TOKEN: token });
const service = spawn(executable, ['serve', '--mode', 'local', '--bind', '127.0.0.1:0'], { cwd: root, env, windowsHide: true, stdio: 'ignore' });
let spawnFailed = false;
const closed = new Promise((done) => {
  service.once('exit', () => done(true));
  service.once('error', () => { spawnFailed = true; done(true); });
});

const require = createRequire(import.meta.url);
const children = new Set(['Reports', 'Avatar', 'Settings', 'Instances', 'Bots', 'ReferenceImage', 'TeamWorkflows',
  'StudioPanel', 'WorkspaceSidebar', 'AgentExtensions', 'AgentOverview', 'SkillReview', 'SubagentActivity', 'Thread']);
const fixture = {
  name: 'isolated-codex-desktop',
  setup(builder) {
    builder.onResolve({ filter: /^react(?:\/jsx-runtime)?$/ }, ({ path }) => ({ path: pathToFileURL(require.resolve(path)).href, external: true }));
    builder.onResolve({ filter: /^@assistant-ui\/react$/ }, ({ path }) => ({ path: pathToFileURL(require.resolve(path)).href, external: true }));
    builder.onResolve({ filter: /\.css$/ }, () => ({ path: 'css', namespace: 'codex-test' }));
    builder.onResolve({ filter: /^@tauri-apps\/api\/core$/ }, () => ({ path: 'tauri', namespace: 'codex-test' }));
    builder.onResolve({ filter: /^@auroraview\/agent-ui$/ }, () => ({ path: 'workspace', namespace: 'codex-test' }));
    builder.onResolve({ filter: /^lucide-react$/ }, () => ({ path: 'icons', namespace: 'codex-test' }));
    builder.onResolve({ filter: /^\.\/cuemesh\// }, ({ path }) => {
      const name = path.split('/').at(-1);
      return children.has(name) ? { path: name, namespace: 'codex-test' } : undefined;
    });
    builder.onLoad({ filter: /.*/, namespace: 'codex-test' }, ({ path }) => {
      const sources = {
        css: '',
        tauri: 'export const invoke=(...args)=>globalThis.__isolatedCodexInvoke(...args);',
        workspace: "import React from 'react'; export function AgentWorkspace({history,children,preview}){return React.createElement('test-workspace',null,history,children,preview)}",
        icons: "import React from 'react'; const Icon=()=>React.createElement('i'); export {Icon as Blocks,Icon as Bot,Icon as ChevronDown,Icon as Circle,Icon as ListChecks,Icon as PanelRight,Icon as Settings2,Icon as ShieldCheck,Icon as Sparkles,Icon as UsersRound,Icon as Waypoints};",
        Thread: "import React from 'react'; export default function Thread(props){if(props.pending?.text)globalThis.__isolatedCodexStreamSeen=true; return React.createElement('test-thread',props,props.controls,props.activity)}",
        WorkspaceSidebar: "import React from 'react'; export default function Sidebar(props){return React.createElement('test-sidebar',props)}",
        StudioPanel: "import React from 'react'; export default function StudioPanel(props){return React.createElement('test-studio',props)}",
        ReferenceImage: "export const ReferencePicker=()=>null,ReferencePreview=()=>null,readReference=async()=>'';",
      };
      return { contents: sources[path] ?? 'export default function Stub(){return null}', loader: 'js' };
    });
  },
};

const previous = { window: globalThis.window, storage: globalThis.localStorage, invoke: globalThis.__isolatedCodexInvoke,
  stream: globalThis.__isolatedCodexStreamSeen, act: globalThis.IS_REACT_ACT_ENVIRONMENT };
let renderer;
let resultMessage;
const timings = { requests: [], controls: {} };
try {
  let endpoint;
  for (let attempt = 0; attempt < 120; attempt += 1) {
    if (spawnFailed || service.exitCode !== null) throw new Error('Isolated CueMesh exited before readiness');
    try { endpoint = JSON.parse(await readFile(join(root, 'run', 'cuemesh.endpoint.json'), 'utf8')); } catch { /* not ready */ }
    if (endpoint?.pid === service.pid) break;
    await delay(250);
  }
  assert.equal(endpoint?.pid, service.pid);
  assert.match(endpoint.bind, /^127\.0\.0\.1:[0-9]{1,5}$/u);
  const base = `http://${endpoint.bind}/api/v1`;
  const calls = [];
  globalThis.window = { setTimeout, clearTimeout, addEventListener() {}, removeEventListener() {} };
  globalThis.localStorage = { getItem: () => null, setItem() {} };
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.__isolatedCodexStreamSeen = false;
  globalThis.__isolatedCodexInvoke = async (command, args) => {
    if (command === 'cuemesh_discover') return { base_url: `http://${endpoint.bind}`, token_required: false };
    if (command !== 'cuemesh_request') throw new Error('Unexpected Desktop command');
    const operation = args.request;
    calls.push(operation);
    const id = (value) => encodeURIComponent(value);
    let method = 'GET', path, body;
    switch (operation.kind) {
      case 'agents': case 'sessions': case 'runtimes': case 'runs': path = `/${operation.kind}`; break;
      case 'dcc_instances': path = '/dcc/instances'; break;
      case 'options': path = `/agents/${id(operation.id)}/run-options`; break;
      case 'create_session': method = 'POST'; path = '/sessions'; body = { agent_id: operation.agent_id }; break;
      case 'messages': path = `/sessions/${id(operation.session_id)}/messages`; break;
      case 'events': path = `/sessions/${id(operation.session_id)}/events.json?after=${operation.after}`; break;
      case 'session_acp_options': path = `/sessions/${id(operation.session_id)}/acp-options`; break;
      case 'set_session_acp_option': method = 'PUT'; path = `/sessions/${id(operation.session_id)}/acp-options`; body = { configId: operation.config_id, value: operation.value }; break;
      case 'create_run': method = 'POST'; path = `/sessions/${id(operation.session_id)}/runs`;
        body = { content: operation.content, options: operation.options, context: operation.context ?? null }; break;
      case 'run': path = `/runs/${id(operation.id)}`; break;
      default: throw new Error(`Unexpected isolated operation: ${operation.kind}`);
    }
    const started = performance.now();
    const response = await fetch(base + path, { method, redirect: 'error', signal: AbortSignal.timeout(60_000),
      headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(operation.kind === 'create_run' ? { 'Idempotency-Key': operation.key } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}) });
    if (!response.ok) {
      if (['create_session', 'session_acp_options', 'set_session_acp_option'].includes(operation.kind)) {
        timings.requests.push({ kind: operation.kind, ms: Math.round(performance.now() - started), status: response.status });
      }
      throw new Error(`CueMesh returned HTTP ${response.status}`);
    }
    const data = await response.json();
    if (['create_session', 'session_acp_options', 'set_session_acp_option'].includes(operation.kind)) {
      timings.requests.push({ kind: operation.kind, ms: Math.round(performance.now() - started) });
    }
    return { data, revision: null };
  };
  const output = await build({ entryPoints: ['src/windows/main/CueMeshView.tsx'], bundle: true, platform: 'node', format: 'esm',
    write: false, plugins: [fixture], logLevel: 'silent' });
  const View = (await import(`data:text/javascript;base64,${Buffer.from(output.outputFiles[0].text).toString('base64')}`)).default;
  async function waitFor(check, timeout = 100_000, stage = 'Agent state') {
    const deadline = Date.now() + timeout;
    while (!check()) {
      if (Date.now() >= deadline) throw new Error(`Timed out waiting for isolated Desktop ${stage}`);
      await act(async () => { await delay(50); });
    }
  }
  await act(async () => { renderer = create(React.createElement(View, { visible: true, onManageLocal() {} })); });
  await waitFor(() => renderer.root.findAllByType('test-thread').some((item) => item.props.enabled));
  const setupStarted = performance.now();
  if (agentKind !== 'claude') {
    const setup = renderer.root.findAllByType('button').find((button) => button.children.includes('选择模型和思考强度'));
    assert.ok(setup, 'the Codex session option entry must be available');
    await act(async () => { setup.props.onClick(); });
  }
  await waitFor(() => renderer.root.findAllByType('select').some((item) => item.props['aria-label'] === '模型' && !item.props.disabled));
  timings.controls.initial_model_ms = Math.round(performance.now() - setupStarted);
  const model = renderer.root.findAllByType('select').find((item) => item.props['aria-label'] === '模型');
  let effort = renderer.root.findAllByType('select').find((item) => item.props['aria-label'] === '思考强度');
  assert.ok(model && effort, 'the Agent must expose model and effort options');
  if (agentKind === 'codex') assert.ok(model.props.value && effort.props.value, 'the session must return confirmed model and effort');
  const initialModel = model.props.value;
  const initialEffort = effort.props.value;
  if (agentKind === 'codebuddy-options') assert.ok(initialModel && initialEffort,
    'CodeBuddy must report initial values before this test changes them');
  const modelChoice = model.findAllByType('option').find((item) => !item.props.disabled && item.props.value && item.props.value !== model.props.value);
  const modelValue = modelChoice?.props.value;
  if (modelValue) {
    const started = performance.now();
    await act(async () => { model.props.onChange({ target: { value: modelValue } }); });
    await waitFor(() => renderer.root.findAllByType('select').some((item) => item.props['aria-label'] === '模型'
      && item.props.value === modelValue && !item.props.disabled));
    timings.controls.model_switch_ms = Math.round(performance.now() - started);
    effort = renderer.root.findAllByType('select').find((item) => item.props['aria-label'] === '思考强度');
    assert.ok(effort && (agentKind !== 'codex' || effort.props.value), 'the selected model must retain its effort control');
  }
  const effortChoices = effort.findAllByType('option').filter((item) => !item.props.disabled && item.props.value && item.props.value !== effort.props.value);
  const choice = effortChoices.find((item) => item.props.value !== 'enabled') ?? effortChoices[0];
  const effortValue = choice?.props.value;
  if (effortValue) {
    const started = performance.now();
    await act(async () => { effort.props.onChange({ target: { value: effortValue } }); });
    await waitFor(() => renderer.root.findAllByType('select').some((item) => item.props['aria-label'] === '思考强度'
      && effortMatches(effortValue, item.props.value) && !item.props.disabled));
    timings.controls.effort_switch_ms = Math.round(performance.now() - started);
  }
  if (agentKind === 'codebuddy-options') {
    assert.ok(modelValue && effortValue, 'CodeBuddy must expose alternative model and effort choices');
    const writes = calls.filter((operation) => operation.kind === 'set_session_acp_option');
    assert.ok(writes.length >= 2 && writes.every((operation) => operation.session_id === writes[0].session_id));
    const sessionId = writes[0].session_id;
    const confirmed = await globalThis.__isolatedCodexInvoke('cuemesh_request', {
      request: { kind: 'session_acp_options', session_id: sessionId },
    });
    assert.ok(confirmed.data.configOptions.some((option) => option.category === 'model' && option.currentValue === modelValue));
    assert.ok(confirmed.data.configOptions.some((option) => option.category === 'thought_level' && effortMatches(effortValue, option.currentValue)));
    assert.equal(calls.filter((operation) => operation.kind === 'create_run').length, 0, 'the quota-limited provider must not receive a prompt');
    if (initialModel && initialModel !== modelValue) {
      const selectedModel = renderer.root.findAllByType('select').find((item) => item.props['aria-label'] === '模型');
      assert.ok(selectedModel.findAllByType('option').some((item) => item.props.value === initialModel && !item.props.disabled));
      await act(async () => { selectedModel.props.onChange({ target: { value: initialModel } }); });
      await waitFor(() => renderer.root.findAllByType('select').some((item) => item.props['aria-label'] === '模型'
        && item.props.value === initialModel && !item.props.disabled));
    }
    if (initialEffort) {
      const selectedEffort = renderer.root.findAllByType('select').find((item) => item.props['aria-label'] === '思考强度');
      if (selectedEffort.props.value !== initialEffort) {
        assert.equal(selectedEffort.props.disabled, false, 'effort control must be enabled before restoring');
        assert.ok(selectedEffort.findAllByType('option').some((item) => item.props.value === initialEffort && !item.props.disabled));
        const writesBeforeRestore = calls.filter((operation) => operation.kind === 'set_session_acp_option').length;
        await act(async () => { selectedEffort.props.onChange({ target: { value: initialEffort } }); });
        assert.equal(calls.filter((operation) => operation.kind === 'set_session_acp_option').length, writesBeforeRestore + 1,
          'effort restoration must issue a session option write');
        await waitFor(() => {
          const failedWrite = timings.requests.findLast((item) => item.kind === 'set_session_acp_option' && item.status);
          if (failedWrite) throw new Error(`Effort restoration returned HTTP ${failedWrite.status}`);
          return renderer.root.findAllByType('select').some((item) => item.props['aria-label'] === '思考强度'
            && effortMatches(initialEffort, item.props.value) && !item.props.disabled);
        }, 100_000, 'effort restoration');
      }
    }
    const restored = await globalThis.__isolatedCodexInvoke('cuemesh_request', {
      request: { kind: 'session_acp_options', session_id: sessionId },
    });
    assert.ok(restored.data.configOptions.some((option) => option.category === 'model' && option.currentValue === initialModel));
    assert.ok(restored.data.configOptions.some((option) => option.category === 'thought_level' && effortMatches(initialEffort, option.currentValue)));
    resultMessage = 'Desktop view and real CodeBuddy confirmed and restored model and effort; no prompt was sent.';
  } else {
  let send;
  await act(async () => { send = renderer.root.findByType('test-thread').props.onSend(prompt); });
  let settled = false;
  let sendError;
  send.then(() => { settled = true; }, (error) => { sendError = error; settled = true; });
  await waitFor(() => settled);
  if (sendError) throw sendError;
  const thread = renderer.root.findByType('test-thread');
  assert.ok(globalThis.__isolatedCodexStreamSeen, 'the Desktop view must render actual streamed text');
  const runRequests = calls.filter((operation) => operation.kind === 'create_run');
  assert.equal(runRequests.length, 1);
  const writes = calls.filter((operation) => operation.kind === 'set_session_acp_option');
  assert.ok(writes.every((operation) => operation.session_id === runRequests[0].session_id),
    'model and effort changes must belong to the conversation session');
  if (agentKind === 'claude') {
    assert.ok(modelValue && effortValue, 'Claude must expose selectable model and effort choices');
    assert.equal(runRequests[0].options?.model, modelValue);
    assert.equal(runRequests[0].options?.effort, effortValue);
  } else if (modelValue || effortValue) {
    await waitFor(() => renderer.root.findAllByType('select').some((item) => item.props['aria-label'] === '模型' && !item.props.disabled)
      && renderer.root.findAllByType('select').some((item) => item.props['aria-label'] === '思考强度' && !item.props.disabled));
    if (modelValue) assert.equal(renderer.root.findAllByType('select').find((item) => item.props['aria-label'] === '模型').props.value, modelValue);
    if (effortValue) assert.equal(renderer.root.findAllByType('select').find((item) => item.props['aria-label'] === '思考强度').props.value, effortValue);
  }
  assert.equal(thread.props.messages.filter((item) => item.role === 'user' && item.content === prompt).length, 1);
  assert.ok(thread.props.messages.some((item) => item.role === 'assistant' && item.content.includes(marker)));
  resultMessage = `Desktop view and real ${agentKind} completed one streamed conversation; model_selected=${Boolean(modelValue)} effort_selected=${Boolean(effortValue)}.`;
  }
} catch (error) {
  console.error(`Timing before failure (ms, React test renderer and isolated loopback): ${JSON.stringify(timings)}`);
  throw error;
} finally {
  if (renderer) await act(async () => renderer.unmount());
  globalThis.window = previous.window;
  globalThis.localStorage = previous.storage;
  globalThis.__isolatedCodexInvoke = previous.invoke;
  globalThis.__isolatedCodexStreamSeen = previous.stream;
  globalThis.IS_REACT_ACT_ENVIRONMENT = previous.act;
  if (service.exitCode === null) service.kill();
  let timeout;
  const exited = await Promise.race([closed, new Promise((done) => { timeout = setTimeout(() => done(false), 5000); })]);
  clearTimeout(timeout);
  if (!exited) throw new Error('Isolated CueMesh did not exit; test directory retained');
  try { await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); }
  catch { throw new Error('Isolated test directory could not be fully removed; it remains for inspection'); }
}
if (resultMessage) {
  console.log(resultMessage);
  console.log(`Timing (ms, React test renderer and isolated loopback): ${JSON.stringify(timings)}`);
}
