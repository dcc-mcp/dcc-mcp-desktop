import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

const readSource = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const source = readSource('../src/windows/main/cuemesh/MonicaConnection.tsx');
const compiled = ts.transpileModule(source, { compilerOptions: {
  target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX,
} }).outputText;
const fakeJsx = () => ({});

async function checkConnection(read) {
  const states = [undefined, 1];
  let slot = 0;
  let runEffect;
  const module = { exports: {} };
  runInNewContext(compiled, {
    exports: module.exports,
    require(name) {
      if (name === 'react') return {
        useState() {
          const index = slot++;
          return [states[index], (value) => { states[index] = value; }];
        },
        useEffect(effect) { runEffect = effect; },
      };
      if (name === 'react/jsx-runtime') return { jsx: fakeJsx, jsxs: fakeJsx };
      if (name === './client') return { read };
      throw new Error(name);
    },
  });
  const connection = { baseUrl: 'https://example.test', token: 'fixture-only' };
  module.exports.default({ connection });
  runEffect();
  await new Promise(setImmediate);
  return JSON.parse(JSON.stringify(states[0]));
}

test('Monica inventory requests only typed read operations for bound Monica agents', async () => {
  const operations = [];
  const result = await checkConnection(async (_connection, operation) => {
    operations.push([operation.kind, operation.id]);
    if (operation.kind === 'agents') return { agents: [{ id: 'monica-a', type: 'monica' }, { id: 'local', type: 'acp' }] };
    if (operation.kind === 'agent_skills') return { skills: { status: 'supported', items: [] } };
    if (operation.kind === 'agent_mcp_servers') return { servers: { status: 'supported', items: [] } };
    assert.fail(operation.kind);
  });
  assert.deepEqual(operations, [['agents', undefined], ['agent_skills', 'monica-a'], ['agent_mcp_servers', 'monica-a']]);
  assert.equal(result.state, 'ready');
  assert.equal(result.agents[0].agent.id, 'monica-a');
});

test('Monica separates missing configuration from authorization failures and never echoes response text', async () => {
  const none = await checkConnection(async () => ({ agents: [{ id: 'local', type: 'acp' }] }));
  assert.equal(none.state, 'empty');
  for (const [code, expected] of [[401, /认证失败/], [403, /访问被拒绝/], [500, /无法读取/]]) {
    const failed = await checkConnection(async () => { throw new Error(`HTTP ${code}: never-display-this`); });
    assert.equal(failed.state, 'error');
    assert.match(failed.message, expected);
    assert.doesNotMatch(failed.message, /never-display-this/);
  }
});

test('the only new desktop proxy operation maps to the existing skills GET', () => {
  assert.match(readSource('../src-tauri/src/cuemesh.rs'),
    /Request::AgentSkills \{ id \} => \(Method::GET, vec!\["agents", id, "skills"\], None\)/);
});