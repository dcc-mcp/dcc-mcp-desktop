import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import React, { act } from 'react';
import { create } from 'react-test-renderer';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);

function textContent(node) {
  if (node == null) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  return (node.children ?? []).map(textContent).join('');
}

const pickerFixture = {
  name: 'turn-skill-picker',
  setup(builder) {
    builder.onResolve({ filter: /^react(?:\/jsx-runtime)?$/ }, (args) => ({
      path: pathToFileURL(require.resolve(args.path)).href,
      external: true,
    }));
    builder.onResolve({ filter: /^lucide-react$/ }, () => ({ path: 'icons', namespace: 'picker' }));
    builder.onResolve({ filter: /\.css$/ }, () => ({ path: 'styles', namespace: 'picker' }));
    builder.onLoad({ filter: /.*/, namespace: 'picker' }, ({ path }) => ({
      contents: path === 'icons'
        ? `import React from 'react';
           const Icon = (props) => React.createElement('svg', props);
           export { Icon as ChevronDown, Icon as ShieldCheck, Icon as Sparkles };`
        : '',
      loader: 'js',
    }));
  },
};

async function loadPicker() {
  const result = await build({
    entryPoints: ['src/windows/main/cuemesh/TurnSkillPicker.tsx'],
    bundle: true,
    platform: 'node',
    format: 'esm',
    write: false,
    plugins: [pickerFixture],
    logLevel: 'silent',
  });
  return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);
}

function inputByLabel(renderer, label) {
  return renderer.root.findAllByType('input').find((input) => input.props['aria-label'] === label);
}

test('default selection inherits Agent guidance and checking an item makes it explicit', async () => {
  const previous = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const changes = [];
  let renderer;
  try {
    const { default: Picker } = await loadPicker();
    await act(async () => {
      renderer = create(React.createElement(Picker, {
        allowedSkillIds: ['review', 'modeling'],
        skillLabels: { review: 'Code review' },
        selection: undefined,
        onChange: (value) => changes.push(value),
      }));
    });

    assert.match(textContent(renderer.toJSON()), /Agent 默认/);
    assert.match(textContent(renderer.toJSON()), /不会授予工具或 DCC 权限/);
    assert.equal(inputByLabel(renderer, 'Code review (review)').props.checked, false);
    assert.equal(inputByLabel(renderer, 'modeling').props.checked, false);

    await act(async () => inputByLabel(renderer, 'Code review (review)').props.onChange());
    assert.deepEqual(changes.at(-1), ['review']);

    const defaultButton = renderer.root.findAllByType('button')
      .find((button) => textContent(button) === 'Agent 默认');
    await act(async () => defaultButton.props.onClick());
    assert.equal(changes.at(-1), undefined);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.IS_REACT_ACT_ENVIRONMENT = previous;
  }
});

test('empty selection disables guidance and explicit selection drops unauthorized IDs', async () => {
  const previous = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const changes = [];
  let renderer;
  let Picker;
  try {
    ({ default: Picker } = await loadPicker());
    await act(async () => {
      renderer = create(React.createElement(Picker, {
        allowedSkillIds: ['review', 'modeling'],
        selection: [],
        onChange: (value) => changes.push(value),
      }));
    });
    assert.match(textContent(renderer.toJSON()), /本轮关闭/);
    assert.match(textContent(renderer.toJSON()), /本轮不发送 Skill 指导/);

    await act(async () => {
      renderer.update(React.createElement(Picker, {
        allowedSkillIds: ['review', 'modeling'],
        selection: ['review', 'not-authorized', 'review'],
        onChange: (value) => changes.push(value),
      }));
    });
    assert.equal(inputByLabel(renderer, 'review').props.checked, true);
    assert.match(textContent(renderer.toJSON()), /已忽略 1 个不可用或超出上限的 Skill ID/);

    await act(async () => inputByLabel(renderer, 'modeling').props.onChange());
    assert.deepEqual(changes.at(-1), ['review', 'modeling']);

    await act(async () => {
      renderer.update(React.createElement(Picker, {
        allowedSkillIds: ['review', 'modeling'],
        selection: ['review', 'modeling'],
        onChange: (value) => changes.push(value),
      }));
    });
    await act(async () => inputByLabel(renderer, 'review').props.onChange());
    assert.deepEqual(changes.at(-1), ['modeling']);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.IS_REACT_ACT_ENVIRONMENT = previous;
  }
});

test('selection is capped at sixteen distinct allowed Skill IDs', async () => {
  const previous = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const changes = [];
  let renderer;
  try {
    const { default: Picker, normalizeTurnSkillSelection } = await loadPicker();
    const ids = Array.from({ length: 17 }, (_, index) => `skill-${index + 1}`);
    assert.deepEqual(
      normalizeTurnSkillSelection([...ids, 'outside', ...ids, 'skill-1'], ids),
      ids.slice(0, 16),
    );

    await act(async () => {
      renderer = create(React.createElement(Picker, {
        allowedSkillIds: ids,
        selection: ids.slice(0, 16),
        onChange: (value) => changes.push(value),
      }));
    });
    assert.match(textContent(renderer.toJSON()), /16 项 · 上限/);
    assert.equal(inputByLabel(renderer, 'skill-1').props.checked, true);
    assert.equal(inputByLabel(renderer, 'skill-17').props.disabled, true);

    await act(async () => inputByLabel(renderer, 'skill-17').props.onChange());
    assert.equal(changes.length, 0);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.IS_REACT_ACT_ENVIRONMENT = previous;
  }
});

test('unavailable guidance and disabled mode do not imply selectable capabilities', async () => {
  const previous = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  let renderer;
  try {
    const { default: Picker } = await loadPicker();
    await act(async () => {
      renderer = create(React.createElement(Picker, {
        allowedSkillIds: [],
        selection: undefined,
        onChange() {},
      }));
    });
    assert.match(textContent(renderer.toJSON()), /不可用/);
    assert.match(textContent(renderer.toJSON()), /当前 Agent 没有返回可用于本轮的 Skill 指导/);
    assert.equal(renderer.root.findAllByType('input').length, 0);
    assert.equal(renderer.root.findAllByType('button').length, 0);

    await act(async () => {
      renderer.update(React.createElement(Picker, {
        allowedSkillIds: ['review'],
        selection: ['review'],
        disabled: true,
        onChange() {},
      }));
    });
    assert.equal(inputByLabel(renderer, 'review').props.disabled, true);
    assert.ok(renderer.root.findAllByType('button').every((button) => button.props.disabled));
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.IS_REACT_ACT_ENVIRONMENT = previous;
  }
});
