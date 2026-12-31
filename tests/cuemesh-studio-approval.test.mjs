import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import React, { act } from 'react';
import { create } from 'react-test-renderer';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const fixtures = {
  name: 'studio-approval-fixtures',
  setup(builder) {
    builder.onResolve({ filter: /\/UniversalAssetViewport$/ }, () => ({ path: 'viewport', namespace: 'fixture' }));
    builder.onResolve({ filter: /^react(?:\/jsx-runtime)?$/ }, (args) => ({
      path: pathToFileURL(require.resolve(args.path)).href, external: true,
    }));
    builder.onResolve({ filter: /^react-dom$/ }, () => ({ path: 'portal', namespace: 'fixture' }));
    builder.onResolve({ filter: /^@tauri-apps\/api\/core$/ }, () => ({ path: 'tauri', namespace: 'fixture' }));
    builder.onResolve({ filter: /^lucide-react$/ }, () => ({ path: 'icons', namespace: 'fixture' }));
    builder.onResolve({ filter: /\.css$/ }, () => ({ path: 'style', namespace: 'style-fixture' }));
    builder.onLoad({ filter: /.*/, namespace: 'style-fixture' }, () => ({ loader: 'js', contents: 'export default undefined;' }));
    builder.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => ({ loader: 'js', contents: {
      viewport: `import React from 'react';
        export const ThreeDModelSurface = (props) => React.createElement('test-model', props);`,
      portal: 'export const createPortal = (content) => content;',
      tauri: 'export const invoke = (...args) => globalThis.__studioTestInvoke(...args);',
      icons: `import React from 'react'; const Icon = () => React.createElement('i');
        export {Icon as ArrowRight, Icon as Box, Icon as Camera, Icon as Check, Icon as ChevronDown, Icon as ExternalLink,
          Icon as Files, Icon as Globe2, Icon as Plug, Icon as RefreshCw,
          Icon as Play, Icon as Pause, Icon as Volume2, Icon as VolumeX};`,
    }[path] }));
  },
};

test('Studio files route local media, release hidden players and keep unsupported binaries out of text', async () => {
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  let renderer;
  try {
    const result = await build({ entryPoints: ['src/windows/main/cuemesh/StudioFilePreview.tsx'], bundle: true,
      platform: 'node', format: 'esm', write: false, plugins: [fixtures], logLevel: 'silent' });
    const component = (await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`)).default;
    const view = (active) => React.createElement(component, { active });
    await act(async () => { renderer = create(view(true)); });
    const pick = async (name, type = '', content = 'fixture') => {
      const currentTarget = { files: [new File([content], name, { type })], value: name };
      await act(async () => { renderer.root.findByType('input').props.onChange({ currentTarget }); });
      assert.equal(currentTarget.value, '');
    };
    await pick('sample.MP3');
    const audio = renderer.root.findByType('audio').props;
    assert.equal(audio.controls, true);
    assert.equal(audio.preload, 'metadata');
    assert.equal(audio.autoPlay, undefined);
    assert.equal(await (await fetch(audio.src)).text(), 'fixture');
    await act(async () => { renderer.update(view(false)); });
    assert.equal(renderer.root.findAllByType('audio').length, 0);
    await assert.rejects(fetch(audio.src));
    await act(async () => { renderer.update(view(true)); });
    assert.notEqual(renderer.root.findByType('audio').props.src, audio.src);
    await pick('take', 'video/mp4');
    const video = renderer.root.findByType('video').props;
    assert.equal(video.controls, true);
    assert.equal(video.playsInline, true);
    assert.equal(video.preload, 'metadata');
    assert.equal(video.autoPlay, undefined);
    assert.equal(video['aria-label'], 'take');
    await act(async () => { renderer.update(view(false)); });
    assert.equal(renderer.root.findAllByType('video').length, 0);
    await assert.rejects(fetch(video.src));
    await act(async () => { renderer.update(view(true)); });
    const reopened = renderer.root.findByType('video').props;
    assert.notEqual(reopened.src, video.src);
    await act(async () => { reopened.onError(); });
    assert.match(renderer.root.findByProps({ role: 'alert' }).children.join(''), /解码/);
    await assert.rejects(fetch(reopened.src));
    for (const ext of ['GLB', 'gltf', 'fbx', 'obj', 'stl', 'ply']) {
      await pick('mesh.' + ext);
      const model = renderer.root.findByType('test-model').props;
      assert.equal(model.localOnly, true);
      assert.equal(model.file.ext, '.' + ext.toLowerCase());
      assert.match(model.file.mediaUrl, /^blob:/);
    }
    await pick('broken.blend');
    assert.match(renderer.root.findByProps({ role: 'alert' }).children.join(''), /完整/);
    await pick('shot.blend', '', 'BLENDER-v402GLOB' + '\0'.repeat(30));
    assert.equal(renderer.root.findAllByType('pre').length, 0);
    assert.match(renderer.root.findByProps({ role: 'status' }).children.join(''), /GLB/);
    const rgb = new Uint8Array(43);
    rgb.set([56, 66, 80, 83, 0, 1]); // PSD v1
    rgb.set([0, 3, 0, 0, 0, 1, 0, 0, 0, 1, 0, 8, 0, 3], 12);
    rgb.set([255, 128, 64], 40);
    await pick('shot.PSD', '', rgb);
    const composite = renderer.root.findByType('img').props;
    assert.match(composite.alt, /合成图/);
    assert.equal((await fetch(composite.src)).headers.get('content-type'), 'image/bmp');
    await pick('file.bin');
    assert.match(renderer.root.findByProps({ role: 'status' }).children.join(''), /暂不支持/);
    await pick('note.md', 'text/plain', 'x'.repeat(262145));
    assert.equal(renderer.root.findByType('pre').children[0].length, 262144);
    await pick('frame.png');
    assert.equal(renderer.root.findByType('img').props.alt, 'frame.png');
  } finally {
    if (renderer) await act(async () => { renderer.unmount(); });
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('approval identifies and executes the captured target even when another instance is previewed', async () => {
  const previousInvoke = globalThis.__studioTestInvoke;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const target = '11111111-1111-4111-8111-111111111111';
  const other = '22222222-2222-4222-8222-222222222222';
  const instances = [
    { instance_id: target, display_id: 'Blender A', dcc_type: 'blender' },
    { instance_id: other, display_id: 'Blender B', dcc_type: 'blender' },
  ];
  const calls = [];
  let targetAvailable = false;
  globalThis.__studioTestInvoke = async (_command, { request }) => {
    calls.push(request);
    let data;
    switch (request.kind) {
      case 'studio_instances': data = { enabled: true, instances: targetAvailable ? instances : [instances[1]] }; break;
      case 'dcc_plan': data = { message_id: 'message', context: { kind: 'dcc', app: 'blender', attrs: { gateway_session: target } },
        plan: { summary: 'Create one object', steps: [{ action: 'create', name: 'Cube', shape: 'cube' }] }, execution: null }; break;
      case 'studio_scene': data = { objects: [] }; break;
      case 'approve_plan': data = { status: 'completed', instance_id: target, completed_steps: 1, receipts: [] }; break;
      default: throw new Error(`Unexpected request: ${request.kind}`);
    }
    return { data, revision: null };
  };
  let renderer;
  try {
    const result = await build({ entryPoints: ['src/windows/main/cuemesh/StudioPanel.tsx'], bundle: true,
      platform: 'node', format: 'esm', write: false, plugins: [fixtures], logLevel: 'silent' });
    const component = (await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`)).default;
    const props = {
      connection: { baseUrl: 'http://127.0.0.1:7474', token: '' }, agentId: 'agent', sessionId: 'session',
      messageId: 'message', chatBusy: false, onRunning() {}, targetId: other,
      inventory: [{ id: target, instance_type: 'standalone' }, { id: other, instance_type: 'standalone' }],
    };
    await act(async () => { renderer = create(React.createElement(component, props)); });
    const unavailable = renderer.root.findByProps({ 'aria-label': 'DCC 操作计划' });
    assert.ok(unavailable.findAllByType('small').some((node) => node.children.join('').includes('实例当前不可用')));
    assert.equal(unavailable.findAllByType('button').find((button) => button.children.includes('确认并全部执行')).props.disabled, true);
    assert.equal(calls.filter((request) => request.kind === 'approve_plan').length, 0);
    targetAvailable = true;
    await act(async () => { renderer.root.findByProps({ 'aria-label': '刷新场景' }).props.onClick(); });
    const plan = renderer.root.findByProps({ 'aria-label': 'DCC 操作计划' });
    assert.ok(plan.findAllByType('small').some((node) => node.children.includes(target)), 'full target identity must be visible');
    assert.ok(plan.findAllByType('p').some((node) => node.children.join('').includes('不会自动撤销')), 'partial execution must be explained before approval');
    await act(async () => { renderer.update(React.createElement(component, { ...props, chatBusy: true })); });
    const blocked = renderer.root.findByProps({ 'aria-label': 'DCC 操作计划' }).findAllByType('button')
      .find((button) => button.children.includes('确认并全部执行'));
    assert.equal(blocked.props.disabled, true);
    await act(async () => { blocked.props.onClick(); });
    assert.equal(calls.filter((request) => request.kind === 'approve_plan').length, 0);
    await act(async () => { renderer.update(React.createElement(component, props)); });
    const approve = renderer.root.findByProps({ 'aria-label': 'DCC 操作计划' }).findAllByType('button')
      .find((button) => button.children.includes('确认并全部执行'));
    assert.ok(approve && !approve.props.disabled);
    assert.equal(calls.filter((request) => request.kind === 'approve_plan').length, 0);
    await act(async () => { approve.props.onClick(); });
    const submitted = calls.filter((request) => request.kind === 'approve_plan');
    assert.equal(submitted.length, 1);
    assert.equal(submitted[0].instance_id, target);
    assert.equal(submitted[0].message_id, 'message');
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.__studioTestInvoke = previousInvoke;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('shows the Nuke node class and coordinates before approval', async () => {
  const previousInvoke = globalThis.__studioTestInvoke;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const target = '33333333-3333-4333-8333-333333333333';
  globalThis.__studioTestInvoke = async (_command, { request }) => {
    let data;
    switch (request.kind) {
      case 'studio_instances': data = { enabled: true, instances: [{ instance_id: target, display_id: 'Nuke', dcc_type: 'nuke' }] }; break;
      case 'dcc_plan': data = { message_id: 'message', context: { kind: 'dcc', app: 'nuke', attrs: { gateway_session: target } },
        plan: { summary: 'Create a Dot', steps: [{ action: 'create_node', name: 'ReviewDot', node_class: 'Dot', x: 0, y: -15 }] }, execution: null }; break;
      case 'studio_scene': data = { objects: [] }; break;
      default: throw new Error(`Unexpected request: ${request.kind}`);
    }
    return { data, revision: null };
  };
  let renderer;
  try {
    const result = await build({ entryPoints: ['src/windows/main/cuemesh/StudioPanel.tsx'], bundle: true,
      platform: 'node', format: 'esm', write: false, plugins: [fixtures], logLevel: 'silent' });
    const component = (await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`)).default;
    await act(async () => { renderer = create(React.createElement(component, {
      connection: { baseUrl: 'http://127.0.0.1:7474', token: '' }, agentId: 'agent', sessionId: 'session',
      messageId: 'message', chatBusy: false, onRunning() {}, targetId: target,
      inventory: [{ id: target, instance_type: 'standalone' }],
    })); });
    const plan = renderer.root.findByProps({ 'aria-label': 'DCC 操作计划' });
    assert.ok(plan.findAllByType('strong').some((node) => node.children.join('').includes('创建节点 ReviewDot')));
    assert.ok(plan.findAllByType('small').some((node) => node.children.join('').includes('类型 Dot · 坐标 0 / -15')));
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.__studioTestInvoke = previousInvoke;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('distinguishes loading, unsupported, empty, and failed studio catalogs', async () => {
  const previousInvoke = globalThis.__studioTestInvoke;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  let releaseInitialCatalog;
  let catalogCalls = 0;
  globalThis.__studioTestInvoke = async (_command, { request }) => {
    if (request.kind === 'dcc_plan') {
      return { data: { message_id: 'message', context: null, plan: null, execution: null }, revision: null };
    }
    if (request.kind !== 'studio_instances') throw new Error(`Unexpected request: ${request.kind}`);
    catalogCalls += 1;
    if (catalogCalls === 1) {
      return new Promise((resolve) => {
        releaseInitialCatalog = () => resolve({ data: { enabled: false, instances: [] }, revision: null });
      });
    }
    if (catalogCalls === 2) return { data: { enabled: true, instances: [] }, revision: null };
    throw new Error('connection lost · sample.scene --private-input');
  };
  let renderer;
  try {
    const result = await build({ entryPoints: ['src/windows/main/cuemesh/StudioPanel.tsx'], bundle: true,
      platform: 'node', format: 'esm', write: false, plugins: [fixtures], logLevel: 'silent' });
    const component = (await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}#states`)).default;
    const props = {
      connection: { baseUrl: 'http://127.0.0.1:7474', token: '' }, agentId: 'agent', sessionId: 'session',
      messageId: 'message', chatBusy: false, onRunning() {}, inventory: [],
    };
    await act(async () => { renderer = create(React.createElement(component, props)); await flush(); });
    const studio = () => renderer.root.findByProps({ 'aria-label': '预览与场景' });
    assert.equal(studio().props['data-catalog-state'], 'loading');
    assert.match(JSON.stringify(renderer.toJSON()), /正在读取场景实例/);

    await act(async () => { releaseInitialCatalog(); await flush(); });
    assert.equal(studio().props['data-catalog-state'], 'unsupported');
    assert.match(JSON.stringify(renderer.toJSON()), /当前 Agent 未启用场景工具/);

    await act(async () => { studio().findByProps({ 'aria-label': '刷新场景' }).props.onClick(); await flush(); });
    assert.equal(studio().props['data-catalog-state'], 'ready');
    assert.match(JSON.stringify(renderer.toJSON()), /暂无在线 DCC 实例/);

    await act(async () => { studio().findByProps({ 'aria-label': '刷新场景' }).props.onClick(); await flush(); });
    assert.equal(studio().props['data-catalog-state'], 'error');
    assert.match(JSON.stringify(renderer.toJSON()), /场景实例读取失败/);
    assert.match(JSON.stringify(renderer.toJSON()), /连接中断/);
    assert.doesNotMatch(JSON.stringify(renderer.toJSON()), /sample\.scene|private-input/);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.__studioTestInvoke = previousInvoke;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('keeps dedicated studio styles scoped away from the chat and shared workbench', async () => {
  const css = await readFile(new URL('../src/windows/main/cuemesh/StudioPanel.css', import.meta.url), 'utf8');
  assert.match(css, /\.cm-workbench \.cm-inspector\.cmp-studio/);
  assert.doesNotMatch(css, /\.cm-conversation\b/);
  assert.doesNotMatch(css, /\.cm-history\b/);
  assert.doesNotMatch(css, /\.cm-workbench\s*\{/);
});
