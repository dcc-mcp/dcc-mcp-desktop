import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { build } from 'esbuild';
import React, { act } from 'react';
import { create } from 'react-test-renderer';

const require = createRequire(import.meta.url);

test('target picker opens at the editing cursor and preserves the surrounding draft', async () => {
  const result = await build({
    stdin: {
      contents: `export { ComposerTargetButton } from '@auroraview/agent-ui/composer-targets';`,
      resolveDir: process.cwd(),
      loader: 'js',
    },
    bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent',
    plugins: [{ name: 'target-fixture', setup(builder) {
      builder.onResolve({ filter: /^react(?:\/jsx-runtime)?$/ }, (args) => ({
        path: pathToFileURL(require.resolve(args.path)).href, external: true,
      }));
      builder.onResolve({ filter: /^@assistant-ui\/react$/ }, () => ({ path: 'composer', namespace: 'fixture' }));
      builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: `
        export const ComposerPrimitive = {};
        export const unstable_useTriggerPopoverRootContext = () => globalThis.__targetPopover;
        export const useAui = () => globalThis.__targetAui;
      `, loader: 'js' }));
    } }],
  });
  const { ComposerTargetButton } = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);
  const previous = { act: globalThis.IS_REACT_ACT_ENVIRONMENT, document: globalThis.document,
    raf: globalThis.requestAnimationFrame, aui: globalThis.__targetAui, popover: globalThis.__targetPopover };
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.requestAnimationFrame = (callback) => callback();
  let cursor;
  globalThis.__targetPopover = { getTriggers: () => new Map([['@', { resource: { setCursorPosition: (value) => { cursor = value; } } }]]) };
  let renderer;
  try {
    for (const [value, start, end, expected, position] of [
      ['check scene please', 6, 11, 'check @ please', 7],
      ['hello world', 5, 5, 'hello @ world', 7],
      ['hello @may please', 10, 10, 'hello @may please', 10],
      ['hello', 5, 5, 'hello @', 7],
    ]) {
      const input = { value, selectionStart: start, selectionEnd: end, disabled: false,
        focus() { globalThis.document.activeElement = this; },
        setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b; } };
      globalThis.document = { activeElement: null };
      globalThis.__targetAui = { composer: { setText(text) { input.value = text; } } };
      await act(async () => { renderer = create(React.createElement(ComposerTargetButton, { inputRef: { current: input }, disabled: false })); });
      await act(async () => renderer.root.findByType('button').props.onClick());
      assert.equal(input.value, expected);
      assert.equal(input.selectionStart, position);
      assert.equal(input.selectionEnd, position);
      assert.equal(cursor, position);
      await act(async () => renderer.unmount());
      renderer = undefined;
    }
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.IS_REACT_ACT_ENVIRONMENT = previous.act;
    globalThis.document = previous.document;
    globalThis.requestAnimationFrame = previous.raf;
    globalThis.__targetAui = previous.aui;
    globalThis.__targetPopover = previous.popover;
  }
});
