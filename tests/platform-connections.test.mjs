import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

const readSource = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const source = readSource('../src/windows/main/cuemesh/PlatformConnections.tsx');
const compiled = ts.transpileModule(source, { compilerOptions: {
  target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX,
} }).outputText;

const first = { baseUrl: 'https://one.example.test', token: 'fixture-only' };
const second = { baseUrl: 'https://two.example.test', token: 'another-fixture' };

function mount(read, platform = 'monica') {
  const states = [];
  const fakeJsx = (type, props) => ({ type, props });
  let slot = 0;
  let previousDeps;
  let runEffect;
  let cleanup;
  const module = { exports: {} };
  runInNewContext(compiled, {
    exports: module.exports,
    require(name) {
      if (name === 'react') return {
        useState() {
          const index = slot++;
          return [states[index], (value) => { states[index] = value; }];
        },
        useEffect(effect, deps) {
          if (previousDeps && deps.every((value, index) => value === previousDeps[index])) return;
          previousDeps = deps;
          runEffect = effect;
        },
      };
      if (name === 'react/jsx-runtime') return { jsx: fakeJsx, jsxs: fakeJsx };
      if (name === './client') return { read };
      throw new Error(name);
    },
  });
  const opened = [];
  return { opened, catalog: (connection, agents) => module.exports.default({ connection, agents }),
    render(connection) {
      slot = 0;
      const view = module.exports.PlatformConnection({ connection, platform, onOpenChat: (id) => opened.push(id) });
      if (runEffect) {
        cleanup?.();
        cleanup = runEffect();
        runEffect = undefined;
      }
      return view;
    },
  };
}

function nodeWithType(node, type, label) {
  if (Array.isArray(node)) return node.map((child) => nodeWithType(child, type, label)).find(Boolean);
  if (node?.type === type && (!label || node.props.children === label)) return node;
  const children = node?.props?.children;
  return (Array.isArray(children) ? children : [children])
    .map((child) => child && typeof child === 'object' ? nodeWithType(child, type, label) : undefined)
    .find(Boolean);
}

const settled = () => new Promise(setImmediate);

async function checkConnection(read, platform) {
  const card = mount(read, platform);
  nodeWithType(card.render(first), 'button').props.onClick();
  card.render(first);
  await settled();
  return card.render(first);
}

test('Monica requests only typed read operations for bound Monica agents', async () => {
  const operations = [];
  const result = await checkConnection(async (_connection, operation) => {
    operations.push([operation.kind, operation.id]);
    if (operation.kind === 'agents') return { agents: [{ id: 'monica-a', type: 'monica', name: 'Monica A', capabilities: {} }, { id: 'local', type: 'acp' }] };
    if (operation.kind === 'agent_skills') return { skills: { status: 'supported', items: [] } };
    if (operation.kind === 'agent_mcp_servers') return { servers: { status: 'supported', items: [] } };
    assert.fail(operation.kind);
  });
  assert.deepEqual(operations, [['agents', undefined], ['agent_skills', 'monica-a'], ['agent_mcp_servers', 'monica-a']]);
  assert.match(JSON.stringify(result), /Monica A/);
});

test('switching connection hides old results, cancels unfinished reads, and needs a new click', async () => {
  const operations = [];
  let resolveFirst;
  const card = mount(async (connection, operation) => {
    operations.push([connection.baseUrl, operation.kind]);
    if (operations.length === 1) return new Promise((resolve) => { resolveFirst = resolve; });
    if (operation.kind === 'agents') return { agents: [{ id: 'monica-a', type: 'monica', name: 'Private first workspace', capabilities: {} }] };
    return { skills: { status: 'supported', items: [] }, servers: { status: 'supported', items: [] } };
  });
  nodeWithType(card.render(first), 'button').props.onClick();
  card.render(first);
  card.render(second);
  resolveFirst({ agents: [{ id: 'monica-previous', type: 'monica' }] });
  await settled();
  assert.deepEqual(operations, [[first.baseUrl, 'agents']]);
  nodeWithType(card.render(first), 'button').props.onClick();
  card.render(first);
  await settled();
  assert.match(JSON.stringify(card.render(first)), /Private first workspace/);
  assert.doesNotMatch(JSON.stringify(card.render(second)), /Private first workspace/);
  assert.doesNotMatch(JSON.stringify(card.render(first)), /Private first workspace/);
  await settled();
  assert.equal(operations.length, 4);
});

test('Monica separates missing configuration from authorization failures and never echoes response text', async () => {
  const none = await checkConnection(async () => ({ agents: [{ id: 'local', type: 'acp' }] }));
  assert.match(JSON.stringify(none), /未配置/);
  for (const [code, expected] of [[401, /认证失败/], [403, /访问被拒绝/], [500, /无法读取/]]) {
    const failed = await checkConnection(async () => { throw new Error(`HTTP ${code}: never-display-this`); });
    assert.match(JSON.stringify(failed), expected);
    assert.doesNotMatch(JSON.stringify(failed), /never-display-this/);
  }
});

test('the new desktop proxy operation maps to the existing skills GET', () => {
  assert.match(readSource('../src-tauri/src/cuemesh.rs'),
    /Request::AgentSkills \{ id \} => \(Method::GET, vec!\["agents", id, "skills"\], None\)/);
});
test('registered types supply unique cards, including types unknown to this Desktop version', () => {
  const card = mount(async () => assert.fail('catalog renders without requests'));
  const view = card.catalog(first, [
    { type: 'monica' }, { type: 'workbuddy' }, { type: 'workbuddy' }, { type: 'future-provider' },
    { type: 'dcc-mcp' }, { type: 'generic' },
  ]);
  assert.deepEqual(Array.from(view.props.children, (card) => card.props.platform),
    ['monica', 'workbuddy', 'future-provider', 'dcc-mcp', 'generic']);
});

test('a future provider shows its declared model but makes no unadvertised calls', async () => {
  const operations = [];
  const result = await checkConnection(async (_connection, operation) => {
    operations.push(operation.kind);
    assert.equal(operation.kind, 'agents');
    return { agents: [{ id: 'future', type: 'future-provider', model: 'configured-model', capabilities: {} }] };
  }, 'future-provider');
  assert.equal(result.props['aria-label'], 'future-provider');
  assert.match(JSON.stringify(result), /configured-model/);
  assert.equal(nodeWithType(result, 'button', '到对话选择运行模型'), undefined);
  assert.deepEqual(operations, ['agents']);
});

test('model catalog uses verified run-options only and model selection remains in the existing conversation', async () => {
  const operations = [];
  const card = mount(async (_connection, operation) => {
    operations.push(operation.kind);
    if (operation.kind === 'agents') return { agents: [
      { id: 'claude-a', type: 'claude', model: 'sonnet', capabilities: { acp: 'supported' } },
      { id: 'claude-no-acp', type: 'claude', capabilities: { acp: 'unsupported' } },
      { id: 'monica-other', type: 'monica', capabilities: { acp: 'supported' } },
    ] };
    assert.equal(operation.kind, 'options');
    assert.equal(operation.id, 'claude-a');
    return { models: ['haiku'], model_labels: { haiku: 'Haiku' } };
  }, 'claude');
  nodeWithType(card.render(first), 'button').props.onClick();
  card.render(first);
  await settled();
  const result = card.render(first);
  assert.deepEqual(operations, ['agents', 'options']);
  assert.match(JSON.stringify(result), /sonnet/);
  assert.match(JSON.stringify(result), /Haiku/);
  nodeWithType(result, 'button', '到对话选择运行模型').props.onClick();
  assert.deepEqual(card.opened, ['claude-a']);
  assert.doesNotMatch(JSON.stringify(result), /monica-other/);
});