import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import React, { act } from 'react';
import { create } from 'react-test-renderer';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);
const fixture = {
  name: 'reference-image-fixture',
  setup(builder) {
    builder.onResolve({ filter: /^react(?:\/jsx-runtime)?$/ }, (args) => ({ path: pathToFileURL(require.resolve(args.path)).href, external: true }));
    builder.onResolve({ filter: /^lucide-react$/ }, () => ({ path: 'icons', namespace: 'fixture' }));
    builder.onResolve({ filter: /^\.\/client$/ }, () => ({ path: 'client', namespace: 'fixture' }));
    builder.onResolve({ filter: /(?:ConversationGallery|ChatAttachments)$/ }, () => ({ path: 'gallery', namespace: 'fixture' }));
    builder.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => ({ loader: 'js', contents: path === 'icons'
      ? 'export const ImagePlus = () => null; export const Image = () => null; export const X = () => null;'
      : path === 'gallery'
        ? 'export const ConversationGallery = () => null; export const ImageDownload = () => null;'
        : 'export const errorMessage = String; export const read = () => Promise.reject(new Error("unexpected"));' }));
  },
};

test('reference picker exposes uncertainty and lets the user remove an unsupported pending image', async () => {
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const changes = [];
  const errors = [];
  let renderer;
  try {
    const result = await build({ entryPoints: ['src/windows/main/cuemesh/ReferenceImage.tsx'], bundle: true,
      platform: 'node', format: 'esm', write: false, plugins: [fixture], logLevel: 'silent' });
    const Picker = (await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`)).ReferencePicker;
    const props = { locked: false, capability: 'unknown', onChange: (value) => changes.push(value), onError: (value) => errors.push(value) };
    await act(async () => { renderer = create(React.createElement(Picker, props)); });
    assert.ok(renderer.root.findByType('label').children.some((child) => typeof child === 'string' && child.includes('能力未确认')));
    assert.match(renderer.root.findByType('label').props.title, /后续消息需要重新添加/);
    const select = size => renderer.root.findByType('input').props.onChange({
      currentTarget: { files: [{ name: 'ref.png', type: 'image/x-png', size }], value: 'image' },
    });
    await act(async () => select(10 * 1024 * 1024 + 1));
    assert.match(errors.at(-1), /10 MiB/);
    assert.equal(changes.length, 0);
    await act(async () => select(10 * 1024 * 1024));
    assert.equal(changes.at(-1).name, 'ref.png');
    assert.equal(errors.at(-1), '');
    await act(async () => renderer.update(React.createElement(Picker, { ...props, capability: 'unsupported', file: { name: 'pending.png' } })));
    assert.equal(renderer.root.findByType('input').props.disabled, true);
    const remove = renderer.root.findByProps({ 'aria-label': '移除待发送的参考图' });
    assert.equal(remove.props.disabled, false);
    await act(async () => remove.props.onClick());
    assert.equal(changes.at(-1), undefined);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});
