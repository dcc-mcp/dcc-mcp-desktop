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
    entryPoints: [path], platform: 'node', loader: { '.css': 'empty' }, format: 'cjs', bundle: true, write: false,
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
    messages: [{ id: 'u', role: 'user', content: 'Reference', context: { attrs: {
      reference_image_id: 'a'.repeat(32), desktop_image_ids: ['a'.repeat(32), 'b'.repeat(32), '../../invalid'],
      desktop_file_refs: [{ id: 'ref', name: 'C:/private/input.glb', size: 4, mime: 'model/gltf-binary' }],
    } } },
      { id: 'm', role: 'assistant', content: 'Ready\n```dcc-plan\nprivate-body' }],
    pending: { key: 'k', input: 'Inspect', text: 'Rendering',
      activities: [{ kind: 'tool', name: 'Render', status: 'running' }] },
    enabled: true, canCancel: true, onSend: async () => {}, onCancel: async () => {},
    generatedSkillIds: new Map(), onDraftApplied() {}, emptyLabel: 'Agent',
  }));
  assert.match(html, /dc-reply/);
  assert.equal((html.match(/Scoped reference/g) ?? []).length, 2);
  assert.ok(html.includes('Scoped reference ' + 'a'.repeat(32)));
  assert.ok(html.includes('Scoped reference ' + 'b'.repeat(32)));
  assert.match(html, /input.glb/);
  assert.doesNotMatch(html, /private\/input|invalid/);
  assert.match(html, /aria-label="复制回复"/);
  assert.match(html, /aria-label="停止"/);
  assert.match(html, /data-streaming="true"/);
  assert.match(html, /av-agent-activity-card/);
  assert.doesNotMatch(html, /private-body|dcc-plan/);
});

test('message and pending galleries stay scoped to their IDs and only a live author receives the running state', async () => {
  const { default: Thread } = await load('src/windows/main/cuemesh/Thread.tsx');
  const data = (await readFile('src-tauri/icons/32x32.png')).toString('base64');
  const image = name => ({ name, mimeType: 'image/png', data });
  const render = (images) => renderToStaticMarkup(h(Thread, {
    messages: [
      { id: 'q', role: 'user', content: 'Reference', images: [image('source.png')] },
      { id: 'a', role: 'assistant', content: 'Review', images: [image('left.png'), image('right.png')] },
    ],
    pending: { key: 'active', input: 'Refine', text: '', images },
    renderAuthor: running => h('span', { 'data-role': running ? 'current' : 'history' }),
    enabled: true, canCancel: true, onSend: async () => {}, onCancel: async () => {},
    generatedSkillIds: new Map(), onDraftApplied() {}, emptyLabel: 'DCC Buddy',
  }));
  const html = render([image('result.png'), { name: 'bad', mimeType: 'image/svg+xml', data }]);
  assert.equal((html.match(/data-role="current"/g) ?? []).length, 1);
  assert.equal((html.match(/data-role="history"/g) ?? []).length, 1);
  assert.match(html, /data-columns="2"/);
  assert.equal((html.match(/<img /g) ?? []).length, 4);
  for (const name of ['source.png','left.png','right.png','result.png']) assert.ok(html.includes('alt="' + name + '"'));
  assert.doesNotMatch(render([]), /alt="result.png"/);
});

test('only a visible live portrait decodes the selected Studio sheet and releases it on history', async () => {
  const { AssistantAvatar } = await load('src/components/AssistantAvatar.tsx');
  const { Persona } = await load('src/vendor/conversation/Persona.tsx');
  const previous = globalThis.IS_REACT_ACT_ENVIRONMENT;
  const original = globalThis.Image;
  const requests = [], frames = [];
  let observe, tick, tree, avatarTree;
  const host = {
    IntersectionObserver: class {
      constructor(callback) { observe = callback; }
      observe() {}
      disconnect() { observe = undefined; }
    },
    navigator: {},
    matchMedia: () => Object.assign(new EventTarget(), { matches: false }),
    requestAnimationFrame(callback) { tick = callback; return 1; },
    cancelAnimationFrame() { tick = undefined; },
  };
  const ownerDocument = Object.assign(new EventTarget(), { defaultView: host, hidden: false });
  const canvas = { ownerDocument, dataset: {}, getContext: () => ({
    clearRect() {}, drawImage(_img, x, y) { frames.push([x, y]); },
  }) };
  const sheetPersona = props => h(Persona, {
    size: 36,
    state: 'executing',
    portrait: pose => `/branding/voxy/fold/${pose === 'success' ? 'happy' : pose === 'idle' ? 'idle' : 'look'}.svg`,
    workPet: '/branding/voxy/fold/work.svg',
    motion: state => `/branding/portraits/motion/fold/${state}.webp`,
    ...props,
  });
  const avatar = props => h(AssistantAvatar, { animate: true, skin: 'fold', state: 'executing', ...props });
  try {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    globalThis.Image = class {
      naturalWidth = 1536;
      naturalHeight = 1280;
      async decode() { requests.push(this.src); }
    };
    await act(async () => {
      tree = create(sheetPersona(), { createNodeMock: node => node.type === 'canvas' ? canvas : null });
    });
    assert.deepEqual(requests, []);
    const show = () => act(async () => observe([{ isIntersecting: true, intersectionRatio: 1 }]));
    await show();
    assert.deepEqual(requests, ['/branding/portraits/motion/fold/executing.webp']);
    tick(0);
    tick(200);
    assert.deepEqual(frames, [[0, 0], [0, 128]]);
    await act(async () => tree.update(sheetPersona({ state: 'cua' })));
    assert.equal(tick, undefined);
    await show();
    assert.equal(requests.at(-1), '/branding/portraits/motion/fold/cua.webp');
    await act(async () => tree.update(sheetPersona({ state: 'success' })));
    await show();
    tick(0);
    const finalTick = tick;
    tick = undefined;
    finalTick(2000);
    assert.deepEqual(frames.at(-1), [1408, 1152]);
    assert.equal(tick, undefined);
    await act(async () => tree.update(sheetPersona({ state: 'mcp', motion: undefined })));
    assert.equal(observe, undefined);
    assert.equal(tree.root.findAllByType('canvas').length, 0);
    assert.equal(requests.length, 3);

    await act(async () => { avatarTree = create(avatar()); });
    assert.equal(avatarTree.root.findByType('img').props.src, '/branding/voxy/fold/look.svg');
    assert.equal(avatarTree.root.findAllByProps({ className: 'dc-persona dcc-persona-css-motion' }).length, 1);
    await act(async () => avatarTree.update(avatar({ state: 'cua' })));
    assert.equal(avatarTree.root.findByType('img').props.src, '/branding/voxy/fold/work.svg');
    await act(async () => avatarTree.update(avatar({ state: 'success' })));
    assert.equal(avatarTree.root.findByType('img').props.src, '/branding/voxy/fold/happy.svg');
    await act(async () => avatarTree.update(avatar({ state: 'mcp', history: true })));
    assert.equal(avatarTree.root.findByType('img').props.src, '/branding/voxy/fold/idle.svg');
    assert.equal(avatarTree.root.findAllByProps({ className: 'dc-persona dcc-persona-css-motion' }).length, 0);
  } finally {
    if (avatarTree) await act(async () => avatarTree.unmount());
    if (tree) await act(async () => tree.unmount());
    if (original === undefined) delete globalThis.Image;
    else globalThis.Image = original;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previous;
  }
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
