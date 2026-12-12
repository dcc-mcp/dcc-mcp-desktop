import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import test from 'node:test';
import React, { act } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { create } from 'react-test-renderer';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);
const h = React.createElement;
async function load(path) {
  const { outputFiles } = await build({
    entryPoints: [path], platform: 'node', format: 'cjs', bundle: true, write: false,
    external: ['react', 'react-dom', '@assistant-ui/react', '@lobehub/streamdown', 'react-markdown', 'remark-gfm'], jsx: 'automatic', logLevel: 'silent',
    plugins: [{ name: 'silent-voice', setup(builder) {
      builder.onResolve({ filter: /^\.\/VoiceInput$/ }, () => ({ path: 'voice', namespace: 'fixture' }));
      builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: 'export default () => null;' }));
    }}],
  });
  const module = { exports: {} };
  Function('require', 'module', 'exports', outputFiles[0].text)(require, module, module.exports);
  return module.exports;
}

test('the installed AuroraView thread uses the shared reply slot with native activity and cancellation', async () => {
  const { default: Thread } = await load('src/windows/main/cuemesh/Thread.tsx');
  const html = renderToStaticMarkup(h(Thread, {
    renderReference: id => h('span', null, 'Scoped reference ' + id),
    messages: [{ id: 'u', role: 'user', content: 'Reference', context: { attrs: { reference_image_id: 'ref1' } } },
      { id: 'm', role: 'assistant', content: 'Ready\n```dcc-plan\nprivate-body' }],
    pending: { key: 'k', input: 'Inspect', text: 'Rendering',
      activities: [{ kind: 'tool', name: 'Render', status: 'running' }] },
    enabled: true, canCancel: true, onSend: async () => {}, onCancel: async () => {},
    generatedSkillIds: new Map(), onDraftApplied() {}, emptyLabel: 'Agent',
  }));
  assert.match(html, /dc-reply/);
  assert.match(html, /Scoped reference ref1/);
  assert.match(html, /aria-label="复制回复"/);
  assert.match(html, /aria-label="停止"/);
  assert.match(html, /data-streaming="true"/);
  assert.match(html, /av-agent-activity-card/);
  assert.doesNotMatch(html, /private-body|dcc-plan/);
});

test('preview uses a modal, wraps with arrows, resets zoom and restores focus on Escape', async () => {
  const { Gallery } = await load('src/vendor/conversation/Gallery.tsx');
  const original = globalThis.HTMLElement;
  const previous = globalThis.IS_REACT_ACT_ENVIRONMENT;
  let restored = false, opened = false, view;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.HTMLElement = class { isConnected = true; focus() { restored = true; } };
  try {
    const pictures = ['a','b'].map(alt => ({ alt, src: 'blob:' + alt }));
    await act(async () => { view = create(h(Gallery, { pictures }), {
      createNodeMock: ({type}) => type === 'dialog' ? { ownerDocument: { activeElement: new HTMLElement() },
        showModal() { opened = true; }, close() { opened = false; } } : null,
    }); });
    await act(async () => view.root.findByProps({'aria-label':'预览 a'}).props.onClick());
    assert.ok(opened);
    const dialog = () => view.root.findByType('dialog');
    const press = key => act(async () => dialog().props.onKeyDown({ key, nativeEvent:{}, stopPropagation(){}, preventDefault(){} }));
    const stage = dialog().findByProps({ className: 'dc-stage' });
    await press('1');
    assert.equal(dialog().findByProps({ className: 'dc-stage' }), stage);
    assert.equal(dialog().findByProps({className:'dc-stage'}).props['data-zoom'], true);
    await press('ArrowLeft');
    assert.equal(dialog().findByType('img').props.alt, 'b');
    assert.equal(dialog().findByProps({className:'dc-stage'}).props['data-zoom'], false);
    assert.equal(dialog().findByProps({ className: 'dc-stage' }), stage);
    await press('Escape');
    assert.ok(restored && !opened);

    const update = names => act(async () => view.update(h(Gallery, {
      pictures: names.map(alt => ({ alt, src: 'blob:' + alt })),
    })));
    const openB = () => act(async () => view.root.findByProps({ 'aria-label': '预览 b' }).props.onClick());
    await openB();
    await update(['b','a']);
    assert.equal(dialog().findByType('img').props.alt, 'b');
    await update(['a','c']);
    assert.equal(opened, false, 'replacing the selected item closes the dialog');
    await update(['a','b']);
    assert.equal(opened, false, 'reintroducing an image cannot reopen it');
    await openB();
    await update(['a']);
    await update(['a','c']);
    assert.equal(opened, false);
    await update(['a','b']);
    await openB();
    await update([]);
    await update(['c','d']);
    assert.equal(opened, false, 'an empty streaming frame clears selection');
  } finally {
    if (view) await act(async () => view.unmount());
    globalThis.HTMLElement = original;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previous;
  }
});

test('the offline snapshot matches its normalized source digest without a sibling checkout', async () => {
  const root = new URL('../src/vendor/conversation/', import.meta.url);
  const hash = createHash('sha256');
  for (const file of (await readdir(root)).sort()) {
    if (file === 'SOURCE') continue;
    hash.update(file + '\0' + (await readFile(new URL(file, root), 'utf8')).replaceAll('\r\n','\n') + '\0');
  }
  assert.ok((await readFile(new URL('SOURCE', root), 'utf8')).includes(hash.digest('hex')));
});
