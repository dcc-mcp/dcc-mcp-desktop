import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { build } from 'esbuild';
import React, { act } from 'react';
import { create } from 'react-test-renderer';

const require = createRequire(import.meta.url);

test('Skill completion follows the cursor and ignores ordinary dollar signs', async () => {
  const result = await build({
    stdin: {
      contents: `export { matchSkill } from '@auroraview/agent-ui/composer-targets';`,
      resolveDir: process.cwd(),
      loader: 'js',
    },
    bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent',
    plugins: [{ name: 'external-react', setup(builder) {
      builder.onResolve({ filter: /^(react(?:\/jsx-runtime)?|@assistant-ui\/react)$/ }, (args) => ({
        path: pathToFileURL(require.resolve(args.path)).href, external: true,
      }));
    } }],
  });
  const { matchSkill } = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);
  assert.deepEqual(matchSkill('请使用 $scene-check', '$', 16), { query: 'scene-check', offset: 4, endOffset: 16 });
  assert.deepEqual(matchSkill('$场景 后续', '$', 3), { query: '场景', offset: 0, endOffset: 3 });
  assert.equal(matchSkill('cost$100', '$', 8), null);
  assert.equal(matchSkill('$skill with text', '$', 16), null);
  assert.equal(matchSkill('@maya $skill', '$', 12).query, 'skill');
});

test('Skill suggestions filter permitted items and respect selection limits', async () => {
  const result = await build({
    stdin: {
      contents: `export { ComposerSkillMenu } from '@auroraview/agent-ui/composer-targets';`,
      resolveDir: process.cwd(),
      loader: 'js',
    },
    bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent',
    plugins: [{ name: 'composer-fixture', setup(builder) {
      builder.onResolve({ filter: /^react(?:\/jsx-runtime)?$/ }, (args) => ({
        path: pathToFileURL(require.resolve(args.path)).href, external: true,
      }));
      builder.onResolve({ filter: /^@assistant-ui\/react$/ }, () => ({ path: 'composer', namespace: 'fixture' }));
      builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: `
        import React from 'react';
        const TriggerPopover = ({children, ...props}) => React.createElement('test-menu', props, children);
        TriggerPopover.Action = (props) => React.createElement('test-action', props);
        export const ComposerPrimitive = { TriggerPopover, TriggerPopoverItems: () => null };
        export const unstable_useTriggerPopoverRootContext = () => null;
        export const useAui = () => null;
      `, loader: 'js' }));
    } }],
  });
  const { ComposerSkillMenu } = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);
  const previous = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const selected = [];
  let renderer;
  try {
    const props = { items: [{ id: 'scene-check', label: 'Scene Check' }, { id: 'render', label: 'Render' }],
      selectedIds: ['render'], maxSelections: 2, onSelect: (id) => selected.push(id), onRemove() {} };
    await act(async () => { renderer = create(React.createElement(ComposerSkillMenu, props)); });
    const menu = () => renderer.root.findByType('test-menu');
    assert.deepEqual(menu().props.adapter.search('SCENE').map(({ id }) => id), ['scene-check']);
    assert.deepEqual(menu().props.adapter.search('render'), [], 'already-selected Skills are omitted');
    await act(async () => renderer.root.findByType('test-action').props.onExecute({ id: 'scene-check' }));
    assert.deepEqual(selected, ['scene-check']);
    await act(async () => renderer.update(React.createElement(ComposerSkillMenu,
      { ...props, selectedIds: ['render', 'scene-check'] })));
    assert.deepEqual(menu().props.adapter.search(''), [], 'a full selection does not offer unselectable items');
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.IS_REACT_ACT_ENVIRONMENT = previous;
  }
});
