import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import React, { act } from 'react';
import { create } from 'react-test-renderer';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);
const reactFixtures = {
  name: 'web-preview-react-fixtures',
  setup(builder) {
    builder.onResolve({ filter: /^react(?:\/jsx-runtime)?$/ }, (args) => ({
      path: pathToFileURL(require.resolve(args.path)).href,
      external: true,
    }));
    builder.onResolve({ filter: /^lucide-react$/ }, () => ({ path: 'icons', namespace: 'fixture' }));
    builder.onResolve({ filter: /\.css$/ }, () => ({ path: 'style', namespace: 'style-fixture' }));
    builder.onLoad({ filter: /.*/, namespace: 'style-fixture' }, () => ({ loader: 'js', contents: 'export default undefined;' }));
    builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ loader: 'js', contents: `
      import React from 'react';
      const Icon = () => React.createElement('i');
      export { Icon as ArrowRight, Icon as ExternalLink, Icon as Globe2 };
    ` }));
  },
};

async function loadWebPreviewContext() {
  const output = await build({ entryPoints: ['src/windows/main/cuemesh/webPreviewContext.ts'], bundle: true,
    platform: 'node', format: 'esm', write: false, logLevel: 'silent' });
  return import(`data:text/javascript;base64,${Buffer.from(output.outputFiles[0].text).toString('base64')}`);
}

let panelComponentPromise;
function loadWebPreviewPanel() {
  panelComponentPromise ??= build({ entryPoints: ['src/windows/main/cuemesh/WebPreviewPanel.tsx'], bundle: true,
    platform: 'node', format: 'esm', write: false, plugins: [reactFixtures], logLevel: 'silent' })
    .then((output) => import(`data:text/javascript;base64,${Buffer.from(output.outputFiles[0].text).toString('base64')}`))
    .then((module) => module.default);
  return panelComponentPromise;
}

async function renderPanel(onAskAgent) {
  const Component = await loadWebPreviewPanel();
  let renderer;
  await act(async () => { renderer = create(React.createElement(Component, { onAskAgent })); });
  return renderer;
}

async function openPage(renderer, address) {
  const input = renderer.root.findByProps({ 'aria-label': '预览网址' });
  await act(async () => { input.props.onChange({ target: { value: address } }); });
  const addressForm = renderer.root.findAllByType('form')[0];
  await act(async () => { addressForm.props.onSubmit({ preventDefault() {} }); });
}

test('address validation preserves preview navigation while redacting query and fragment from Agent metadata', async () => {
  const { parseWebPreviewAddress } = await loadWebPreviewContext();
  const input = 'https://example.test/scene/library?access_token=secret#private-section';
  const result = parseWebPreviewAddress(input);

  assert.equal(result.ok, true);
  assert.equal(result.previewUrl, input, 'the sandboxed preview keeps its existing full-address behavior');
  assert.deepEqual(result.context, {
    schema: 'dcc-mcp.web-preview-address/v1',
    kind: 'web_preview_address',
    source: 'user_entered_address',
    address: 'https://example.test/scene/library',
    origin: 'https://example.test',
    path: '/scene/library',
    redaction: { query: true, fragment: true },
    unavailable: { live_navigation: true, page_title: true, elements: true, screenshot: true },
  });
  assert.equal(JSON.stringify(result.context).includes('secret'), false);
  assert.equal('page_title' in result.context, false, 'only explicit unavailable flags may describe page metadata');
  assert.equal(Object.isFrozen(result.context), true);
});

test('address validation rejects credentials and remote plain HTTP without echoing the secret', async () => {
  const { parseWebPreviewAddress } = await loadWebPreviewContext();
  const credentials = parseWebPreviewAddress('https://alice:super-secret@example.test/private');
  const remoteHttp = parseWebPreviewAddress('http://example.test/reference');
  const loopbackHttp = parseWebPreviewAddress('http://127.0.0.1:7474/reference');

  assert.equal(credentials.ok, false);
  assert.equal(credentials.reason, 'credentials');
  assert.equal(credentials.message.includes('super-secret'), false);
  assert.equal(remoteHttp.ok, false);
  assert.equal(remoteHttp.reason, 'unsupported_protocol');
  assert.equal(loopbackHttp.ok, true);
});

test('Ask Agent sends only the sanitized user-entered address through the optional callback', async () => {
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const calls = [];
  const renderer = await renderPanel((context, options) => { calls.push({ context, options }); });
  try {
    const address = 'https://example.test/reference?token=must-not-leak#private';
    await openPage(renderer, address);

    const frame = renderer.root.findByProps({ title: '网页预览' });
    assert.equal(frame.props.src, address);
    assert.equal(frame.props.sandbox, 'allow-scripts');
    assert.equal(frame.props['allow-same-origin'], undefined);

    await act(async () => { renderer.root.findByProps({ 'aria-label': '询问 Agent' }).props.onClick(); });
    const confirmation = renderer.root.findByProps({ 'aria-label': '确认询问 Agent' });
    assert.ok(confirmation.findAllByType('span').some((node) => node.children.join('').includes('不会读取网页内容')));
    await act(async () => { confirmation.props.onSubmit({ preventDefault() {} }); });

    assert.equal(calls.length, 1);
    assert.equal(calls[0].context.address, 'https://example.test/reference');
    assert.deepEqual(calls[0].context.redaction, { query: true, fragment: true });
    assert.equal(JSON.stringify(calls[0].context).includes('must-not-leak'), false);
    assert.equal(calls[0].options.signal instanceof AbortSignal, true);
    assert.match(JSON.stringify(renderer.toJSON()), /地址已加入当前会话输入框/);
  } finally {
    await act(async () => { renderer.unmount(); });
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('cancel aborts an in-flight Agent handoff and an unsupported workspace is explained', async () => {
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  let signal;
  const renderer = await renderPanel((_context, options) => {
    signal = options.signal;
    return new Promise(() => {});
  });
  try {
    await openPage(renderer, 'https://example.test/reference');
    await act(async () => { renderer.root.findByProps({ 'aria-label': '询问 Agent' }).props.onClick(); });
    const confirmation = renderer.root.findByProps({ 'aria-label': '确认询问 Agent' });
    await act(async () => { confirmation.props.onSubmit({ preventDefault() {} }); });
    assert.equal(signal.aborted, false);

    const cancel = confirmation.findAllByType('button').find((button) => button.children.includes('取消'));
    await act(async () => { cancel.props.onClick(); });
    assert.equal(signal.aborted, true);

    await act(async () => { renderer.update(React.createElement((await loadWebPreviewPanel()), {})); });
    const unsupported = renderer.root.findByProps({ 'aria-label': '询问 Agent' });
    assert.equal(unsupported.props.disabled, true);
    assert.match(JSON.stringify(renderer.toJSON()), /尚未提供会话回调/);
  } finally {
    await act(async () => { renderer.unmount(); });
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});
