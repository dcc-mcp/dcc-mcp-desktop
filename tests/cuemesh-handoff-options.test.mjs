import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import React, { act } from 'react';
import { create } from 'react-test-renderer';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);
const tick = () => new Promise((resolve) => setImmediate(resolve));
const fixture = { name: 'handoff-options-client', setup(builder) {
  builder.onResolve({ filter: /^react(?:\/jsx-runtime)?$/ }, (args) => ({ path: pathToFileURL(require.resolve(args.path)).href, external: true }));
  builder.onResolve({ filter: /^\.\/client$/ }, () => ({ path: 'client', namespace: 'fixture' }));
  builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ loader: 'js', contents: `
    export const read = (...args) => globalThis.__handoffOptionsRead(...args);
    export const errorMessage = (error) => String(error?.message ?? error);
  ` }));
} };

let componentPromise;
function loadComponent() {
  componentPromise ??= build({ entryPoints: ['src/windows/main/cuemesh/HandoffControls.tsx'], bundle: true,
    platform: 'node', format: 'esm', write: false, plugins: [fixture], logLevel: 'silent' })
    .then(async (result) => (await import(
      `data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`
    )).default);
  return componentPromise;
}

test('handoff options follow the recipient capability and its confirmed catalog', async () => {
  const Component = await loadComponent();
  const oldAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  const oldRead = globalThis.__handoffOptionsRead;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  let resolveOld;
  const requests = [];
  globalThis.__handoffOptionsRead = async (_connection, request) => {
    requests.push(request.id);
    if (request.id === 'old') return new Promise((resolve) => { resolveOld = resolve; });
    return { models: ['sonnet'], efforts: ['low', 'high'], tiers: [], model_labels: { sonnet: 'Sonnet' } };
  };
  const connection = { baseUrl: 'http://127.0.0.1:7474' };
  const assigned = [];
  const props = (agentId, supported) => ({ connection, agentId, supported, disabled: false, pending: false,
    label: '交接', onAssign: (options) => assigned.push(options) });
  let renderer;
  try {
    await act(async () => { renderer = create(React.createElement(Component, props('unsupported', false))); await tick(); });
    assert.deepEqual(requests, []);
    await act(async () => { renderer.root.findByType('button').props.onClick(); });
    assert.equal(assigned.pop(), undefined);
    await act(async () => { renderer.update(React.createElement(Component, props('old', true))); await tick(); });
    assert.equal(renderer.root.findByType('button').props.disabled, true);
    await act(async () => { renderer.update(React.createElement(Component, props('new', true))); await tick(); });
    await act(async () => { resolveOld({ models: ['old-model'], efforts: ['old-effort'], tiers: [] }); await tick(); });
    const model = renderer.root.findByProps({ 'aria-label': '子 Agent 模型' });
    assert.deepEqual(model.findAllByType('option').map((option) => option.props.value), ['', 'sonnet']);
    await act(async () => { model.props.onChange({ currentTarget: { value: 'sonnet' } }); });
    await act(async () => { renderer.root.findByProps({ 'aria-label': '子 Agent 思考强度' }).props.onChange({ currentTarget: { value: 'high' } }); });
    await act(async () => { renderer.root.findByType('button').props.onClick(); });
    assert.deepEqual(assigned.pop(), { model: 'sonnet', effort: 'high' });
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.IS_REACT_ACT_ENVIRONMENT = oldAct;
    globalThis.__handoffOptionsRead = oldRead;
  }
});

test('frozen assignment options ignore stale control changes and skip catalog reloads', async () => {
  const Component = await loadComponent();
  const oldAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  const oldRead = globalThis.__handoffOptionsRead;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  let reads = 0;
  globalThis.__handoffOptionsRead = async () => {
    reads += 1;
    throw new Error('frozen options must not reload the catalog');
  };
  const assigned = [];
  let renderer;
  try {
    await act(async () => {
      renderer = create(React.createElement(Component, {
        connection: { baseUrl: 'http://127.0.0.1:7474' },
        agentId: 'maya-specialist',
        supported: true,
        disabled: false,
        pending: false,
        frozenOptions: { model: 'sonnet', effort: 'high' },
        label: '重试交接',
        onAssign: (options) => assigned.push(options),
      }));
      await tick();
    });
    const model = renderer.root.findByProps({ 'aria-label': '子 Agent 模型' });
    const effort = renderer.root.findByProps({ 'aria-label': '子 Agent 思考强度' });
    assert.deepEqual([model.props.value, effort.props.value, model.props.disabled, effort.props.disabled],
      ['sonnet', 'high', true, true]);
    await act(async () => {
      model.props.onChange({ currentTarget: { value: 'low' } });
      effort.props.onChange({ currentTarget: { value: 'low' } });
      renderer.root.findByType('button').props.onClick();
    });
    assert.equal(reads, 0);
    assert.deepEqual(assigned, [{ model: 'sonnet', effort: 'high' }]);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.IS_REACT_ACT_ENVIRONMENT = oldAct;
    globalThis.__handoffOptionsRead = oldRead;
  }
});
