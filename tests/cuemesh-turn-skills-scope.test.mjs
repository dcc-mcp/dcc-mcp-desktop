import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import React, { act } from 'react';
import { create } from 'react-test-renderer';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);
const plugin = {
  name: 'skill-scope-fixture',
  setup(builder) {
    builder.onResolve({ filter: /^react$/ }, (args) => ({ path: pathToFileURL(require.resolve(args.path)).href, external: true }));
    builder.onResolve({ filter: /^\.\/client$/ }, () => ({ path: 'client', namespace: 'fixture' }));
    builder.onResolve({ filter: /^\.\/TurnSkillPicker$/ }, () => ({ path: 'picker', namespace: 'fixture' }));
    builder.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => ({ contents: path === 'client'
      ? 'export const read = (...args) => globalThis.__skillRead(...args);'
      : 'export const normalizeTurnSkillSelection = (value, allowed) => value === undefined ? undefined : value.filter(id => allowed.includes(id));', loader: 'js' }));
  },
};

test('turn Skill guidance follows the current gateway, agent and session, and ignores late responses', async () => {
  const previous = globalThis.__skillRead;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const requests = [];
  globalThis.__skillRead = (connection, request) => new Promise((resolve) => requests.push({ connection, request, resolve }));
  let renderer;
  try {
    const output = await build({ entryPoints: ['src/windows/main/cuemesh/useTurnSkills.ts'], bundle: true,
      platform: 'node', format: 'esm', write: false, plugins: [plugin], logLevel: 'silent' });
    const { useTurnSkills } = await import(`data:text/javascript;base64,${Buffer.from(output.outputFiles[0].text).toString('base64')}`);
    let state;
    const A = { baseUrl: 'local', token: '' };
    function Harness(props) { state = useTurnSkills(props.connection, props.agent, props.session, true); return null; }
    await act(async () => { renderer = create(React.createElement(Harness, { connection: A, agent: 'a', session: 'one' })); });
    await act(async () => requests[0].resolve({ skills: { items: [{ id: 'review', name: 'Review' }] }, prompt_guidance: ['review'] }));
    assert.deepEqual(state.catalog.ids, ['review']);
    await act(async () => state.select([]));
    assert.deepEqual(state.selection, []);
    await act(async () => renderer.update(React.createElement(Harness, { connection: A, agent: 'b', session: 'two' })));
    assert.equal(state.catalog, undefined);
    assert.equal(state.selection, undefined);
    await act(async () => renderer.update(React.createElement(Harness, { connection: A, agent: 'a', session: 'one' })));
    assert.equal(state.catalog, undefined);
    await act(async () => requests[1].resolve({ skills: { items: [] }, prompt_guidance: ['other'] }));
    assert.equal(state.catalog, undefined);
    await act(async () => requests[2].resolve({ skills: { items: [] }, prompt_guidance: ['fresh'] }));
    assert.deepEqual(state.catalog.ids, ['fresh']);
    assert.equal(state.selection, undefined);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.__skillRead = previous;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});
