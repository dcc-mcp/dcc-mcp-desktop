import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import React, { act } from 'react';
import { create } from 'react-test-renderer';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);
async function startWebSpeech(renderer) {
  await act(async () => renderer.root.findByProps({ 'data-voice-primary': true }).props.onClick());
  await act(async () => renderer.root.findByProps({ 'data-voice-primary': true }).props.onClick());
}
const plugin = {
  name: 'voice-component-fixtures',
  setup(builder) {
    builder.onResolve({ filter: /^react(?:\/jsx-runtime)?$/ }, (args) => ({
      path: pathToFileURL(require.resolve(args.path)).href, external: true,
    }));
    builder.onResolve({ filter: /^@assistant-ui\/react$/ }, () => ({ path: 'assistant', namespace: 'fixture' }));
    builder.onResolve({ filter: /^@tauri-apps\/api\/core$/ }, () => ({ path: 'core', namespace: 'fixture' }));
    builder.onResolve({ filter: /^@tauri-apps\/api\/event$/ }, () => ({ path: 'event', namespace: 'fixture' }));
    builder.onResolve({ filter: /^lucide-react$/ }, () => ({ path: 'icons', namespace: 'fixture' }));
    builder.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => ({ loader: 'js', contents: {
      assistant: 'export function useAui() { return { composer: globalThis.__voiceTestComposer }; }',
      core: 'export const isTauri = () => !!globalThis.__voiceNative; export const invoke = (...args) => globalThis.__voiceNative.invoke(...args);',
      event: 'export const listen = (...args) => globalThis.__voiceNative.listen(...args);',
      icons: 'export const Mic = () => null; export const MicOff = () => null;',
    }[path] }));
  },
};

test('browser speech requires an explicit second action before audio may leave the device', async () => {
  const previousWindow = globalThis.window;
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const previousComposer = globalThis.__voiceTestComposer;
  const previousNative = globalThis.__voiceNative;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  let starts = 0;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = { SpeechRecognition: class { start() { starts += 1; } abort() {} } };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language: 'zh-CN' } });
  globalThis.__voiceNative = undefined;
  globalThis.__voiceTestComposer = { getState: () => ({ text: '' }), setText() {} };
  let renderer;
  try {
    const output = await build({ entryPoints: ['src/windows/main/cuemesh/VoiceInput.tsx'], bundle: true,
      platform: 'node', format: 'esm', jsx: 'automatic', write: false, plugins: [plugin], logLevel: 'silent' });
    const component = (await import(`data:text/javascript;base64,${Buffer.from(output.outputFiles[0].text).toString('base64')}`)).default;
    await act(async () => { renderer = create(React.createElement(component, { disabled: false })); });
    await act(async () => renderer.root.findByProps({ 'data-voice-primary': true }).props.onClick());
    assert.equal(starts, 0, 'the initial voice click must not start browser recognition');
    assert.match(renderer.root.findByProps({ 'data-voice-primary': true }).props['aria-label'], /浏览器语音/);
    assert.ok(renderer.root.findAllByType('span').some((span) => span.children.join('').includes('可能联网')));
    await act(async () => renderer.root.findByProps({ 'data-voice-primary': true }).props.onKeyDown({ key: 'Escape' }));
    assert.equal(starts, 0);
    assert.equal(renderer.root.findByProps({ 'data-voice-primary': true }).props['aria-label'], '语音输入');
    await act(async () => renderer.root.findByProps({ 'data-voice-primary': true }).props.onClick());
    const cancel = renderer.root.findAllByType('button').find((button) => button.children.includes('取消'));
    assert.ok(cancel, 'mouse users can cancel before granting browser access');
    await act(async () => cancel.props.onClick());
    assert.equal(starts, 0);
    await act(async () => renderer.root.findByProps({ 'data-voice-primary': true }).props.onClick());
    await act(async () => renderer.update(React.createElement(component, { disabled: true })));
    await act(async () => renderer.update(React.createElement(component, { disabled: false })));
    assert.equal(renderer.root.findByProps({ 'data-voice-primary': true }).props['aria-label'], '语音输入', 'consent must not carry across disable');
    await act(async () => renderer.root.findByProps({ 'data-voice-primary': true }).props.onClick());
    await act(async () => renderer.root.findByProps({ 'data-voice-primary': true }).props.onClick());
    assert.equal(starts, 1);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.window = previousWindow;
    if (previousNavigator) Object.defineProperty(globalThis, 'navigator', previousNavigator);
    else delete globalThis.navigator;
    globalThis.__voiceTestComposer = previousComposer;
    globalThis.__voiceNative = previousNative;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('voice input appends live finals and rejects stale finals across disable and session replacement', async () => {
  const previousWindow = globalThis.window;
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const previousComposer = globalThis.__voiceTestComposer;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  const instances = [];
  let draft = '现有草稿';
  class Recognition {
    constructor() { this.starts = 0; this.stops = 0; this.aborts = 0; instances.push(this); }
    start() { this.starts += 1; }
    stop() { this.stops += 1; }
    abort() { this.aborts += 1; }
  }
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = { SpeechRecognition: Recognition };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language: 'zh-CN' } });
  globalThis.__voiceTestComposer = { getState: () => ({ text: draft }), setText: (value) => { draft = value; } };
  let renderer;
  try {
    const output = await build({ entryPoints: ['src/windows/main/cuemesh/VoiceInput.tsx'], bundle: true,
      platform: 'node', format: 'esm', jsx: 'automatic', write: false, plugins: [plugin], logLevel: 'silent' });
    const component = (await import(`data:text/javascript;base64,${Buffer.from(output.outputFiles[0].text).toString('base64')}`)).default;
    await act(async () => { renderer = create(React.createElement(component, { disabled: false })); });
    await startWebSpeech(renderer);
    const first = instances[0];
    assert.equal(first.starts, 1);
    assert.equal(first.lang, 'zh-CN');
    assert.equal(first.interimResults, true);
    await act(async () => first.onresult({ resultIndex: 0, results: [{ isFinal: false, 0: { transcript: '识别中' } }] }));
    assert.ok(renderer.root.findAllByType('span').some((span) => span.children.includes('识别中')));
    assert.equal(draft, '现有草稿');
    await act(async () => first.onresult({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: '新文字' } }] }));
    assert.equal(draft, '现有草稿新文字');
    const staleEnd = first.onend;
    const staleResult = first.onresult;
    await act(async () => renderer.update(React.createElement(component, { disabled: true })));
    assert.equal(first.aborts, 1);
    assert.equal(first.onresult, null);
    assert.equal(first.onerror, null);
    assert.equal(first.onend, null);
    await act(async () => staleResult({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: '迟到文字' } }] }));
    assert.equal(draft, '现有草稿新文字', 'disabled recognition must reject a pending final');
    await act(async () => renderer.update(React.createElement(component, { disabled: false })));
    await act(async () => staleResult({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: '重新启用后的迟到文字' } }] }));
    assert.equal(draft, '现有草稿新文字');
    await startWebSpeech(renderer);
    const second = instances[1];
    await act(async () => staleEnd());
    await act(async () => staleResult({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: '旧会话文字' } }] }));
    assert.equal(draft, '现有草稿新文字', 'a replaced recognition session must reject its final');
    assert.equal(renderer.root.findByProps({ 'data-voice-primary': true }).props['aria-pressed'], true);
    const removedResult = second.onresult;
    await act(async () => renderer.unmount());
    renderer = undefined;
    assert.equal(second.aborts, 1);
    assert.equal(second.onresult, null);
    assert.equal(second.onerror, null);
    assert.equal(second.onend, null);
    await act(async () => removedResult({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: '卸载后文字' } }] }));
    assert.equal(draft, '现有草稿新文字', 'an unmounted recognition session must reject its final');
    globalThis.window.SpeechRecognition = class { constructor() { throw new Error('unavailable'); } };
    await act(async () => { renderer = create(React.createElement(component, { disabled: false })); });
    await startWebSpeech(renderer);
    assert.match(renderer.root.findByProps({ role: 'alert' }).children.join(''), /无法启动/);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.window = previousWindow;
    if (previousNavigator) Object.defineProperty(globalThis, 'navigator', previousNavigator);
    else delete globalThis.navigator;
    globalThis.__voiceTestComposer = previousComposer;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('user-initiated web stop accepts one same-session final before end', async () => {
  const previousWindow = globalThis.window;
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const previousComposer = globalThis.__voiceTestComposer;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  let web;
  let draft = '现有';
  class Recognition {
    constructor() { this.stops = 0; web = this; }
    start() {}
    stop() { this.stops += 1; }
    abort() {}
  }
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = { SpeechRecognition: Recognition };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language: 'zh-CN' } });
  globalThis.__voiceTestComposer = { getState: () => ({ text: draft }), setText: (value) => { draft = value; } };
  let renderer;
  try {
    const output = await build({ entryPoints: ['src/windows/main/cuemesh/VoiceInput.tsx'], bundle: true,
      platform: 'node', format: 'esm', jsx: 'automatic', write: false, plugins: [plugin], logLevel: 'silent' });
    const component = (await import(`data:text/javascript;base64,${Buffer.from(output.outputFiles[0].text).toString('base64')}`)).default;
    await act(async () => { renderer = create(React.createElement(component, { disabled: false })); });
    await startWebSpeech(renderer);
    await act(async () => { renderer.root.findByProps({ 'data-voice-primary': true }).props.onClick(); });
    assert.equal(web.stops, 1);
    assert.equal(renderer.root.findByProps({ 'data-voice-primary': true }).props['aria-label'], '正在停止语音输入');
    const stoppedResult = web.onresult;
    await act(async () => stoppedResult({
      resultIndex: 0,
      results: [
        { isFinal: true, 0: { transcript: '尾句' } },
        { isFinal: false, 0: { transcript: '停止后不应展示' } },
      ],
    }));
    assert.equal(draft, '现有尾句');
    assert.equal(renderer.root.findAllByType('span').some((span) => span.children.includes('停止后不应展示')), false);
    await act(async () => web.onend());
    assert.equal(renderer.root.findByProps({ 'data-voice-primary': true }).props['aria-pressed'], false);
    assert.equal(web.onresult, null);
    await act(async () => stoppedResult({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: '迟到尾句' } }] }));
    assert.equal(draft, '现有尾句');
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.window = previousWindow;
    if (previousNavigator) Object.defineProperty(globalThis, 'navigator', previousNavigator);
    else delete globalThis.navigator;
    globalThis.__voiceTestComposer = previousComposer;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('Windows native cancel rejects stale events and user finish keeps the same-session final', async () => {
  const previousWindow = globalThis.window;
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const previousComposer = globalThis.__voiceTestComposer;
  const previousNative = globalThis.__voiceNative;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  let draft = '';
  let handler;
  let finishStart;
  let unlistened = 0;
  const calls = [];
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = {};
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language: 'zh-CN', userAgent: 'Windows' } });
  globalThis.__voiceTestComposer = { getState: () => ({ text: draft }), setText: (value) => { draft = value; } };
  globalThis.__voiceNative = {
    listen: async (_event, callback) => { handler = callback; return () => { unlistened += 1; }; },
    invoke: (command, args) => {
      calls.push({ command, args });
      return command === 'start_native_voice' ? new Promise((resolve) => { finishStart = resolve; }) : Promise.resolve();
    },
  };
  let renderer;
  try {
    const output = await build({ entryPoints: ['src/windows/main/cuemesh/VoiceInput.tsx'], bundle: true,
      platform: 'node', format: 'esm', jsx: 'automatic', write: false, plugins: [plugin], logLevel: 'silent' });
    const component = (await import(`data:text/javascript;base64,${Buffer.from(output.outputFiles[0].text).toString('base64')}`)).default;
    await act(async () => { renderer = create(React.createElement(component, { disabled: false })); });
    assert.equal(renderer.root.findByProps({ 'data-voice-primary': true }).props.disabled, false);
    await act(async () => { renderer.root.findByProps({ 'data-voice-primary': true }).props.onClick(); });
    const session = calls.find((call) => call.command === 'start_native_voice').args.sessionId;
    const resolveInitialStart = finishStart;
    await act(async () => handler({ payload: { session_id: session, kind: 'final', text: '场景' } }));
    assert.equal(draft, '场景');
    assert.ok(renderer.root.findAllByType('span').some((span) => span.children.includes('正在启动语音输入')));
    await act(async () => handler({ payload: { session_id: session, kind: 'ready', text: '' } }));
    assert.ok(renderer.root.findAllByType('span').some((span) => span.children.includes('正在聆听')));
    const oldHandler = handler;
    await act(async () => renderer.update(React.createElement(component, { disabled: true })));
    assert.equal(unlistened, 1);
    await act(async () => renderer.update(React.createElement(component, { disabled: false })));
    await act(async () => renderer.root.findByProps({ 'data-voice-primary': true }).props.onClick());
    assert.equal(calls.filter((call) => call.command === 'start_native_voice').length, 2,
      'ready-backed cancellation must not block the replacement on the old start response');
    await act(async () => { oldHandler({ payload: { session_id: session, kind: 'final', text: '迟到' } }); resolveInitialStart(); });
    assert.equal(draft, '场景');
    assert.ok(calls.some((call) => call.command === 'cancel_native_voice' && call.args.sessionId === session));
    assert.equal(renderer.root.findByProps({ 'data-voice-primary': true }).props['aria-pressed'], true);
    const activeHandler = handler;
    const activeSession = calls.filter((call) => call.command === 'start_native_voice').at(-1).args.sessionId;
    await act(async () => finishStart());
    await act(async () => activeHandler({ payload: { session_id: activeSession, kind: 'ready', text: '' } }));
    await act(async () => renderer.root.findByProps({ 'data-voice-primary': true }).props.onClick());
    assert.ok(calls.some((call) => call.command === 'finish_native_voice' && call.args.sessionId === activeSession));
    await act(async () => activeHandler({ payload: { session_id: activeSession, kind: 'final', text: '尾句' } }));
    assert.equal(draft, '场景尾句');
    await act(async () => activeHandler({ payload: { session_id: activeSession, kind: 'ended', text: '' } }));
    assert.equal(renderer.root.findByProps({ 'data-voice-primary': true }).props['aria-pressed'], false);
    assert.equal(unlistened, 2);
    await act(async () => activeHandler({ payload: { session_id: activeSession, kind: 'final', text: '结束后的迟到尾句' } }));
    assert.equal(draft, '场景尾句');
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.window = previousWindow;
    if (previousNavigator) Object.defineProperty(globalThis, 'navigator', previousNavigator);
    else delete globalThis.navigator;
    globalThis.__voiceTestComposer = previousComposer;
    globalThis.__voiceNative = previousNative;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('native ready allows stop and teardown while the start IPC response is delayed', async () => {
  const previousWindow = globalThis.window;
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const previousComposer = globalThis.__voiceTestComposer;
  const previousNative = globalThis.__voiceNative;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  const calls = [];
  const startResolvers = [];
  let handler;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = {};
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language: 'zh-CN', userAgent: 'Windows' } });
  globalThis.__voiceTestComposer = { getState: () => ({ text: '' }), setText() {} };
  globalThis.__voiceNative = {
    listen: async (_event, callback) => { handler = callback; return () => {}; },
    invoke: (command, args) => {
      calls.push({ command, args });
      if (command === 'start_native_voice') return new Promise((resolve) => { startResolvers.push(resolve); });
      return Promise.resolve();
    },
  };
  let renderer;
  try {
    const output = await build({ entryPoints: ['src/windows/main/cuemesh/VoiceInput.tsx'], bundle: true,
      platform: 'node', format: 'esm', jsx: 'automatic', write: false, plugins: [plugin], logLevel: 'silent' });
    const component = (await import(`data:text/javascript;base64,${Buffer.from(output.outputFiles[0].text).toString('base64')}`)).default;
    await act(async () => { renderer = create(React.createElement(component, { disabled: false })); });
    await act(async () => renderer.root.findByProps({ 'data-voice-primary': true }).props.onClick());
    const session = calls.find((call) => call.command === 'start_native_voice').args.sessionId;
    await act(async () => handler({ payload: { session_id: session, kind: 'ready', text: '' } }));
    await act(async () => renderer.root.findByProps({ 'data-voice-primary': true }).props.onClick());
    assert.ok(calls.some((call) => call.command === 'finish_native_voice' && call.args.sessionId === session),
      'ready proves the backend started, so stop must not wait for a delayed start response');
    await act(async () => handler({ payload: { session_id: session, kind: 'ended', text: '' } }));
    await act(async () => { startResolvers[0](); await Promise.resolve(); });
    await act(async () => renderer.unmount());
    renderer = undefined;

    await act(async () => { renderer = create(React.createElement(component, { disabled: false })); });
    await act(async () => renderer.root.findByProps({ 'data-voice-primary': true }).props.onClick());
    const teardownSession = calls.filter((call) => call.command === 'start_native_voice').at(-1).args.sessionId;
    await act(async () => handler({ payload: { session_id: teardownSession, kind: 'ready', text: '' } }));
    await act(async () => renderer.unmount());
    renderer = undefined;
    assert.ok(calls.some((call) => call.command === 'cancel_native_voice' && call.args.sessionId === teardownSession),
      'teardown must cancel a confirmed backend even when its start response is delayed');
  } finally {
    for (const resolve of startResolvers) resolve();
    if (renderer) await act(async () => renderer.unmount());
    globalThis.window = previousWindow;
    if (previousNavigator) Object.defineProperty(globalThis, 'navigator', previousNavigator);
    else delete globalThis.navigator;
    globalThis.__voiceTestComposer = previousComposer;
    globalThis.__voiceNative = previousNative;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('native startup timeout covers a delayed event listener and discards its late completion', async () => {
  const previousWindow = globalThis.window;
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const previousComposer = globalThis.__voiceTestComposer;
  const previousNative = globalThis.__voiceNative;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  const previousSetTimeout = globalThis.setTimeout;
  const previousClearTimeout = globalThis.clearTimeout;
  const calls = [];
  let startupTimer;
  let resolveListen;
  let unlistened = 0;
  let draft = '保留草稿';
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = {};
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language: 'zh-CN', userAgent: 'Windows' } });
  globalThis.__voiceTestComposer = { getState: () => ({ text: draft }), setText: (value) => { draft = value; } };
  globalThis.setTimeout = (callback, delay, ...args) => {
    if (delay === 90000) { startupTimer = { callback: () => callback(...args) }; return startupTimer; }
    return previousSetTimeout(callback, delay, ...args);
  };
  globalThis.clearTimeout = (id) => {
    if (id && typeof id === 'object' && 'callback' in id) return;
    previousClearTimeout(id);
  };
  globalThis.__voiceNative = {
    listen: () => new Promise((resolve) => { resolveListen = () => resolve(() => { unlistened += 1; }); }),
    invoke: async (command, args) => { calls.push({ command, args }); },
  };
  let renderer;
  try {
    const output = await build({ entryPoints: ['src/windows/main/cuemesh/VoiceInput.tsx'], bundle: true,
      platform: 'node', format: 'esm', jsx: 'automatic', write: false, plugins: [plugin], logLevel: 'silent' });
    const component = (await import(`data:text/javascript;base64,${Buffer.from(output.outputFiles[0].text).toString('base64')}`)).default;
    await act(async () => { renderer = create(React.createElement(component, { disabled: false })); });
    await act(async () => renderer.root.findByProps({ 'data-voice-primary': true }).props.onClick());
    assert.ok(resolveListen, 'event listener is deliberately pending');
    assert.ok(startupTimer, 'the deadline must start before the event listener resolves');
    await act(async () => { startupTimer.callback(); await Promise.resolve(); });
    assert.match(renderer.root.findByProps({ role: 'alert' }).children.join(''), /启动超时/);
    assert.equal(calls.filter((call) => call.command === 'start_native_voice').length, 0);
    await act(async () => { resolveListen(); await Promise.resolve(); });
    assert.equal(unlistened, 1, 'a late listener must be detached');
    assert.equal(calls.filter((call) => call.command === 'start_native_voice').length, 0);
    assert.equal(draft, '保留草稿');
  } finally {
    resolveListen?.();
    if (renderer) await act(async () => renderer.unmount());
    globalThis.setTimeout = previousSetTimeout;
    globalThis.clearTimeout = previousClearTimeout;
    globalThis.window = previousWindow;
    if (previousNavigator) Object.defineProperty(globalThis, 'navigator', previousNavigator);
    else delete globalThis.navigator;
    globalThis.__voiceTestComposer = previousComposer;
    globalThis.__voiceNative = previousNative;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('native startup timeout cancels the matching session and waits for confirmed release', async () => {
  const previousWindow = globalThis.window;
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const previousComposer = globalThis.__voiceTestComposer;
  const previousNative = globalThis.__voiceNative;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  const previousSetTimeout = globalThis.setTimeout;
  const previousClearTimeout = globalThis.clearTimeout;
  const calls = [];
  let handler;
  let startupTimer;
  let resolveCancel;
  let draft = '保留草稿';
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = {};
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language: 'zh-CN', userAgent: 'Windows' } });
  globalThis.__voiceTestComposer = { getState: () => ({ text: draft }), setText: (value) => { draft = value; } };
  globalThis.setTimeout = (callback, delay, ...args) => {
    if (delay === 90000) { startupTimer = { callback: () => callback(...args), cleared: false }; return startupTimer; }
    return previousSetTimeout(callback, delay, ...args);
  };
  globalThis.clearTimeout = (id) => {
    if (id && typeof id === 'object' && 'cleared' in id) { id.cleared = true; return; }
    previousClearTimeout(id);
  };
  globalThis.__voiceNative = {
    listen: async (_event, callback) => { handler = callback; return () => {}; },
    invoke: (command, args) => {
      calls.push({ command, args });
      if (command === 'cancel_native_voice' && !resolveCancel) return new Promise((resolve) => { resolveCancel = resolve; });
      return Promise.resolve();
    },
  };
  let renderer;
  try {
    const output = await build({ entryPoints: ['src/windows/main/cuemesh/VoiceInput.tsx'], bundle: true,
      platform: 'node', format: 'esm', jsx: 'automatic', write: false, plugins: [plugin], logLevel: 'silent' });
    const component = (await import(`data:text/javascript;base64,${Buffer.from(output.outputFiles[0].text).toString('base64')}`)).default;
    await act(async () => { renderer = create(React.createElement(component, { disabled: false })); });
    await act(async () => { renderer.root.findByProps({ 'data-voice-primary': true }).props.onClick(); });
    const session = calls.find((call) => call.command === 'start_native_voice').args.sessionId;
    assert.ok(startupTimer, 'startup must be bounded while waiting for ready');
    await act(async () => { startupTimer.callback(); });
    assert.match(renderer.root.findByProps({ role: 'alert' }).children.join(''), /启动超时/);
    assert.ok(calls.some((call) => call.command === 'cancel_native_voice' && call.args.sessionId === session));
    assert.equal(renderer.root.findByProps({ 'data-voice-primary': true }).props.disabled, true,
      'a replacement must wait for the matching backend cancellation');
    await act(async () => handler({ payload: { session_id: session, kind: 'final', text: '迟到内容' } }));
    assert.equal(draft, '保留草稿');
    await act(async () => resolveCancel());
    assert.equal(renderer.root.findByProps({ 'data-voice-primary': true }).props['aria-pressed'], false);
    assert.match(renderer.root.findByProps({ role: 'alert' }).children.join(''), /启动超时/);
    await act(async () => { renderer.root.findByProps({ 'data-voice-primary': true }).props.onClick(); });
    const nextSession = calls.filter((call) => call.command === 'start_native_voice').at(-1).args.sessionId;
    const nextTimer = startupTimer;
    await act(async () => handler({ payload: { session_id: nextSession, kind: 'ready', text: '' } }));
    assert.equal(nextTimer.cleared, true, 'ready must clear the startup timer');
    await act(async () => nextTimer.callback());
    assert.ok(renderer.root.findAllByType('span').some((span) => span.children.includes('正在聆听')));
    assert.equal(calls.filter((call) => call.command === 'cancel_native_voice').length, 1,
      'a stale timer must not cancel a ready session');
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.setTimeout = previousSetTimeout;
    globalThis.clearTimeout = previousClearTimeout;
    globalThis.window = previousWindow;
    if (previousNavigator) Object.defineProperty(globalThis, 'navigator', previousNavigator);
    else delete globalThis.navigator;
    globalThis.__voiceTestComposer = previousComposer;
    globalThis.__voiceNative = previousNative;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('a timed-out unresolved native start does not allow overlap or claim a failed cancellation succeeded', async () => {
  const previousWindow = globalThis.window;
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const previousComposer = globalThis.__voiceTestComposer;
  const previousNative = globalThis.__voiceNative;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  const previousSetTimeout = globalThis.setTimeout;
  const previousClearTimeout = globalThis.clearTimeout;
  const calls = [];
  let handler;
  let startupTimer;
  let resolveStart;
  let cancelFails = true;
  let draft = '保留草稿';
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = {};
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language: 'zh-CN', userAgent: 'Windows' } });
  globalThis.__voiceTestComposer = { getState: () => ({ text: draft }), setText: (value) => { draft = value; } };
  globalThis.setTimeout = (callback, delay, ...args) => {
    if (delay === 90000) { startupTimer = { callback: () => callback(...args) }; return startupTimer; }
    return previousSetTimeout(callback, delay, ...args);
  };
  globalThis.clearTimeout = (id) => {
    if (id && typeof id === 'object' && 'callback' in id) return;
    previousClearTimeout(id);
  };
  globalThis.__voiceNative = {
    listen: async (_event, callback) => { handler = callback; return () => {}; },
    invoke: (command, args) => {
      calls.push({ command, args });
      if (command === 'start_native_voice' && !resolveStart) return new Promise((resolve) => { resolveStart = resolve; });
      if (command === 'cancel_native_voice' && cancelFails) return Promise.reject(new Error('cancel failed'));
      return Promise.resolve();
    },
  };
  let renderer;
  try {
    const output = await build({ entryPoints: ['src/windows/main/cuemesh/VoiceInput.tsx'], bundle: true,
      platform: 'node', format: 'esm', jsx: 'automatic', write: false, plugins: [plugin], logLevel: 'silent' });
    const component = (await import(`data:text/javascript;base64,${Buffer.from(output.outputFiles[0].text).toString('base64')}`)).default;
    await act(async () => { renderer = create(React.createElement(component, { disabled: false })); });
    await act(async () => renderer.root.findByProps({ 'data-voice-primary': true }).props.onClick());
    const session = calls.find((call) => call.command === 'start_native_voice').args.sessionId;
    await act(async () => startupTimer.callback());
    assert.equal(calls.filter((call) => call.command === 'cancel_native_voice').length, 1,
      'request an early stop even while the start response is pending');
    assert.equal(calls.find((call) => call.command === 'cancel_native_voice').args.sessionId, session);
    assert.equal(renderer.root.findByProps({ 'data-voice-primary': true }).props.disabled, true);
    await act(async () => handler({ payload: { session_id: session, kind: 'final', text: '迟到内容' } }));
    assert.equal(draft, '保留草稿');
    await act(async () => { resolveStart(); await new Promise((resolve) => setImmediate(resolve)); });
    assert.equal(calls.filter((call) => call.command === 'cancel_native_voice').length, 2,
      'confirm cancellation after the start request settles');
    assert.match(renderer.root.findByProps({ role: 'alert' }).children.join(''), /未能确认停止/);
    cancelFails = false;
    await act(async () => {
      renderer.root.findByProps({ 'data-voice-primary': true }).props.onClick();
      await new Promise((resolve) => setImmediate(resolve));
    });
    const cancelCalls = calls.filter((call) => call.command === 'cancel_native_voice');
    assert.equal(cancelCalls.length, 3);
    assert.equal(cancelCalls[2].args.sessionId, session, 'retry must release the original session');
    assert.equal(calls.filter((call) => call.command === 'start_native_voice').length, 2);
    assert.ok(calls.indexOf(cancelCalls[2]) < calls.findLastIndex((call) => call.command === 'start_native_voice'));
  } finally {
    cancelFails = false;
    resolveStart?.();
    if (renderer) await act(async () => renderer.unmount());
    globalThis.setTimeout = previousSetTimeout;
    globalThis.clearTimeout = previousClearTimeout;
    globalThis.window = previousWindow;
    if (previousNavigator) Object.defineProperty(globalThis, 'navigator', previousNavigator);
    else delete globalThis.navigator;
    globalThis.__voiceTestComposer = previousComposer;
    globalThis.__voiceNative = previousNative;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('native finish timeout preserves prior finals, then rejects late events and releases the session', async () => {
  const previousWindow = globalThis.window;
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const previousComposer = globalThis.__voiceTestComposer;
  const previousNative = globalThis.__voiceNative;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  let handler;
  let unlistened = 0;
  let draft = '';
  const calls = [];
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = {};
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language: 'zh-CN', userAgent: 'Windows' } });
  globalThis.__voiceTestComposer = { getState: () => ({ text: draft }), setText: (value) => { draft = value; } };
  globalThis.__voiceNative = {
    listen: async (_event, callback) => { handler = callback; return () => { unlistened += 1; }; },
    invoke: async (command, args) => { calls.push({ command, args }); },
  };
  let renderer;
  try {
    const output = await build({ entryPoints: ['src/windows/main/cuemesh/VoiceInput.tsx'], bundle: true,
      platform: 'node', format: 'esm', jsx: 'automatic', write: false, plugins: [plugin], logLevel: 'silent' });
    const component = (await import(`data:text/javascript;base64,${Buffer.from(output.outputFiles[0].text).toString('base64')}`)).default;
    await act(async () => { renderer = create(React.createElement(component, { disabled: false })); });
    await act(async () => { renderer.root.findByProps({ 'data-voice-primary': true }).props.onClick(); });
    const session = calls.find((call) => call.command === 'start_native_voice').args.sessionId;
    await act(async () => handler({ payload: { session_id: session, kind: 'ready', text: '' } }));
    await act(async () => { renderer.root.findByProps({ 'data-voice-primary': true }).props.onClick(); });
    assert.ok(calls.some((call) => call.command === 'finish_native_voice' && call.args.sessionId === session));
    await act(async () => handler({ payload: { session_id: session, kind: 'final', text: '超时前尾句' } }));
    await act(async () => handler({ payload: { session_id: session, kind: 'error', text: 'finish_timeout' } }));
    assert.equal(draft, '超时前尾句');
    assert.match(renderer.root.findByProps({ role: 'alert' }).children.join(''), /超时/);
    assert.equal(renderer.root.findByProps({ 'data-voice-primary': true }).props['aria-pressed'], false);
    assert.equal(unlistened, 1);
    await act(async () => handler({ payload: { session_id: session, kind: 'final', text: '超时后迟到尾句' } }));
    await act(async () => handler({ payload: { session_id: session, kind: 'ended', text: '' } }));
    assert.equal(draft, '超时前尾句');
    await act(async () => { renderer.root.findByProps({ 'data-voice-primary': true }).props.onClick(); });
    assert.equal(calls.filter((call) => call.command === 'start_native_voice').length, 2);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.window = previousWindow;
    if (previousNavigator) Object.defineProperty(globalThis, 'navigator', previousNavigator);
    else delete globalThis.navigator;
    globalThis.__voiceTestComposer = previousComposer;
    globalThis.__voiceNative = previousNative;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('native error keeps the original message and blocks restart until delayed cancellation completes', async () => {
  const previousWindow = globalThis.window;
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const previousComposer = globalThis.__voiceTestComposer;
  const previousNative = globalThis.__voiceNative;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  let handler;
  let firstHandler;
  let resolveCancel;
  let unlistened = 0;
  let draft = '';
  const calls = [];
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = {};
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language: 'zh-CN', userAgent: 'Windows' } });
  globalThis.__voiceTestComposer = { getState: () => ({ text: draft }), setText: (value) => { draft = value; } };
  globalThis.__voiceNative = {
    listen: async (_event, callback) => { handler = callback; return () => { unlistened += 1; }; },
    invoke: (command, args) => {
      calls.push({ command, args });
      if (command === 'cancel_native_voice') return new Promise((resolve) => { resolveCancel = resolve; });
      return Promise.resolve();
    },
  };
  let renderer;
  try {
    const output = await build({ entryPoints: ['src/windows/main/cuemesh/VoiceInput.tsx'], bundle: true,
      platform: 'node', format: 'esm', jsx: 'automatic', write: false, plugins: [plugin], logLevel: 'silent' });
    const component = (await import(`data:text/javascript;base64,${Buffer.from(output.outputFiles[0].text).toString('base64')}`)).default;
    await act(async () => { renderer = create(React.createElement(component, { disabled: false })); });
    await act(async () => { renderer.root.findByProps({ 'data-voice-primary': true }).props.onClick(); });
    const session = calls.find((call) => call.command === 'start_native_voice').args.sessionId;
    await act(async () => handler({ payload: { session_id: session, kind: 'ready', text: '' } }));
    firstHandler = handler;
    await act(async () => firstHandler({ payload: { session_id: session, kind: 'error', text: 'permission_denied' } }));
    await act(async () => firstHandler({ payload: { session_id: session, kind: 'final', text: '错误后迟到文字' } }));
    assert.match(renderer.root.findByProps({ role: 'alert' }).children.join(''), /Windows 麦克风权限/);
    assert.equal(renderer.root.findByProps({ 'data-voice-primary': true }).props['aria-pressed'], true);
    assert.equal(unlistened, 0);
    assert.ok(calls.some((call) => call.command === 'cancel_native_voice' && call.args.sessionId === session));

    await act(async () => renderer.unmount());
    renderer = undefined;
    await act(async () => { renderer = create(React.createElement(component, { disabled: false })); });
    await act(async () => {
      renderer.root.findByProps({ 'data-voice-primary': true }).props.onClick();
      await Promise.resolve();
    });
    assert.equal(calls.filter((call) => call.command === 'start_native_voice').length, 1,
      'restart must wait for the failed session cancellation');

    await act(async () => {
      resolveCancel();
      await Promise.resolve();
      await Promise.resolve();
    });
    assert.equal(calls.filter((call) => call.command === 'start_native_voice').length, 2,
      'restart may begin after backend teardown is acknowledged');
    assert.equal(unlistened, 1);
    const restartedSession = calls.filter((call) => call.command === 'start_native_voice').at(-1).args.sessionId;
    assert.notEqual(restartedSession, session);
    await act(async () => handler({ payload: { session_id: restartedSession, kind: 'final', text: '新会话' } }));
    assert.equal(draft, '新会话');
    await act(async () => handler({ payload: { session_id: restartedSession, kind: 'ended', text: '' } }));
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.window = previousWindow;
    if (previousNavigator) Object.defineProperty(globalThis, 'navigator', previousNavigator);
    else delete globalThis.navigator;
    globalThis.__voiceTestComposer = previousComposer;
    globalThis.__voiceNative = previousNative;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('failed finish and failed cancel IPC do not claim the process stopped', async () => {
  const previousWindow = globalThis.window;
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const previousComposer = globalThis.__voiceTestComposer;
  const previousNative = globalThis.__voiceNative;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  let handler;
  const calls = [];
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = {};
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language: 'zh-CN', userAgent: 'Windows' } });
  globalThis.__voiceTestComposer = { getState: () => ({ text: '' }), setText() {} };
  globalThis.__voiceNative = {
    listen: async (_event, callback) => { handler = callback; return () => {}; },
    invoke: async (command, args) => {
      calls.push({ command, args });
      if (command === 'start_native_voice') return;
      throw new Error(`${command} failed`);
    },
  };
  let renderer;
  try {
    const output = await build({ entryPoints: ['src/windows/main/cuemesh/VoiceInput.tsx'], bundle: true,
      platform: 'node', format: 'esm', jsx: 'automatic', write: false, plugins: [plugin], logLevel: 'silent' });
    const component = (await import(`data:text/javascript;base64,${Buffer.from(output.outputFiles[0].text).toString('base64')}`)).default;
    await act(async () => { renderer = create(React.createElement(component, { disabled: false })); });
    await act(async () => { renderer.root.findByProps({ 'data-voice-primary': true }).props.onClick(); });
    const session = calls.find((call) => call.command === 'start_native_voice').args.sessionId;
    await act(async () => handler({ payload: { session_id: session, kind: 'ready', text: '' } }));
    await act(async () => { renderer.root.findByProps({ 'data-voice-primary': true }).props.onClick(); });
    assert.ok(calls.some((call) => call.command === 'finish_native_voice' && call.args.sessionId === session));
    assert.ok(calls.some((call) => call.command === 'cancel_native_voice' && call.args.sessionId === session));
    const notice = renderer.root.findByProps({ role: 'alert' }).children.join('');
    assert.match(notice, /无法确认后台进程已停止/);
    assert.doesNotMatch(notice, /已强制停止/);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.window = previousWindow;
    if (previousNavigator) Object.defineProperty(globalThis, 'navigator', previousNavigator);
    else delete globalThis.navigator;
    globalThis.__voiceTestComposer = previousComposer;
    globalThis.__voiceNative = previousNative;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('prefers Windows native dictation and returns to it after an opted-in browser error', async () => {
  const previousWindow = globalThis.window;
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const previousComposer = globalThis.__voiceTestComposer;
  const previousNative = globalThis.__voiceNative;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  let web;
  let handler;
  let draft = '';
  const calls = [];
  class Recognition { constructor() { web = this; } start() {} stop() {} abort() {} }
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = { SpeechRecognition: Recognition };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language: 'zh-CN', userAgent: 'Windows' } });
  globalThis.__voiceTestComposer = { getState: () => ({ text: draft }), setText: (value) => { draft = value; } };
  globalThis.__voiceNative = {
    listen: async (_event, callback) => { handler = callback; return () => {}; },
    invoke: async (command, args) => { calls.push({ command, args }); },
  };
  let renderer;
  try {
    const output = await build({ entryPoints: ['src/windows/main/cuemesh/VoiceInput.tsx'], bundle: true,
      platform: 'node', format: 'esm', jsx: 'automatic', write: false, plugins: [plugin], logLevel: 'silent' });
    const component = (await import(`data:text/javascript;base64,${Buffer.from(output.outputFiles[0].text).toString('base64')}`)).default;
    await act(async () => { renderer = create(React.createElement(component, { disabled: false })); });
    await act(async () => renderer.root.findByProps({ 'data-voice-primary': true }).props.onClick());
    assert.equal(web, undefined, 'browser recognition must not start when native input is available');
    const firstSession = calls.find((call) => call.command === 'start_native_voice').args.sessionId;
    await act(async () => handler({ payload: { session_id: firstSession, kind: 'error', text: 'no_recognizer' } }));
    assert.match(renderer.root.findByProps({ 'data-voice-primary': true }).props['aria-label'], /浏览器语音/);
    await act(async () => renderer.root.findByProps({ 'data-voice-primary': true }).props.onClick());
    await act(async () => { web.onerror({ error: 'network' }); });
    assert.ok(renderer.root.findAllByType('span').some((span) => span.children.join('').includes('Windows 本地听写')));
    await act(async () => renderer.root.findByProps({ 'data-voice-primary': true }).props.onClick());
    const session = calls.filter((call) => call.command === 'start_native_voice').at(-1).args.sessionId;
    await act(async () => handler({ payload: { session_id: session, kind: 'final', text: '创建场景' } }));
    assert.equal(draft, '创建场景');
    await act(async () => renderer.root.findByProps({ 'data-voice-primary': true }).props.onClick());
    assert.ok(calls.some((call) => call.command === 'cancel_native_voice' && call.args.sessionId === session));
    await act(async () => renderer.unmount());
    renderer = undefined;
    globalThis.window.SpeechRecognition = class { constructor() { throw new Error('unavailable'); } };
    await act(async () => { renderer = create(React.createElement(component, { disabled: false })); });
    await act(async () => renderer.root.findByProps({ 'data-voice-primary': true }).props.onClick());
    assert.equal(calls.filter((call) => call.command === 'start_native_voice').length, 3);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.window = previousWindow;
    if (previousNavigator) Object.defineProperty(globalThis, 'navigator', previousNavigator);
    else delete globalThis.navigator;
    globalThis.__voiceTestComposer = previousComposer;
    globalThis.__voiceNative = previousNative;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('native provider errors leave a restartable provider choice without a contradictory prompt', async () => {
  const previousWindow = globalThis.window;
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const previousComposer = globalThis.__voiceTestComposer;
  const previousNative = globalThis.__voiceNative;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  let web;
  let handler;
  let draft = '';
  let webStarts = 0;
  const calls = [];
  class Recognition { constructor() { web = this; } start() { webStarts += 1; } stop() {} abort() {} }
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = { SpeechRecognition: Recognition };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language: 'zh-CN', userAgent: 'Windows' } });
  globalThis.__voiceTestComposer = { getState: () => ({ text: draft }), setText: (value) => { draft = value; } };
  globalThis.__voiceNative = {
    listen: async (_event, callback) => { handler = callback; return () => {}; },
    invoke: async (command, args) => { calls.push({ command, args }); },
  };
  let renderer;
  try {
    const output = await build({ entryPoints: ['src/windows/main/cuemesh/VoiceInput.tsx'], bundle: true,
      platform: 'node', format: 'esm', jsx: 'automatic', write: false, plugins: [plugin], logLevel: 'silent' });
    const component = (await import(`data:text/javascript;base64,${Buffer.from(output.outputFiles[0].text).toString('base64')}`)).default;
    await act(async () => { renderer = create(React.createElement(component, { disabled: false })); });
    await act(async () => renderer.root.findByProps({ 'data-voice-primary': true }).props.onClick());
    const session = calls.find((call) => call.command === 'start_native_voice').args.sessionId;
    await act(async () => handler({ payload: { session_id: session, kind: 'error', text: 'no_recognizer' } }));
    assert.match(renderer.root.findByProps({ role: 'alert' }).children.join(''), /本地听写引擎/);
    assert.equal(renderer.root.findAllByType('span').some((span) => span.children.join('').includes('再次点击')), false);
    assert.equal(webStarts, 0, 'browser speech cannot start until explicitly selected');
    await act(async () => renderer.root.findByProps({ 'data-voice-primary': true }).props.onClick());
    assert.equal(webStarts, 1);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.window = previousWindow;
    if (previousNavigator) Object.defineProperty(globalThis, 'navigator', previousNavigator);
    else delete globalThis.navigator;
    globalThis.__voiceTestComposer = previousComposer;
    globalThis.__voiceNative = previousNative;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('switching conversations waits for the previous native voice session to stop', async () => {
  const previousWindow = globalThis.window;
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const previousComposer = globalThis.__voiceTestComposer;
  const previousNative = globalThis.__voiceNative;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  const starts = [];
  const stops = [];
  const pending = [];
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = {};
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language: 'zh-CN', userAgent: 'Windows' } });
  globalThis.__voiceTestComposer = { getState: () => ({ text: '' }), setText() {} };
  globalThis.__voiceNative = {
    listen: async () => () => {},
    invoke: (command, args) => {
      if (command === 'start_native_voice') {
        starts.push(args.sessionId);
        return new Promise((resolve) => pending.push(resolve));
      }
      stops.push(args.sessionId);
      return Promise.resolve();
    },
  };
  let renderer;
  try {
    const output = await build({ entryPoints: ['src/windows/main/cuemesh/VoiceInput.tsx'], bundle: true,
      platform: 'node', format: 'esm', jsx: 'automatic', write: false, plugins: [plugin], logLevel: 'silent' });
    const component = (await import(`data:text/javascript;base64,${Buffer.from(output.outputFiles[0].text).toString('base64')}`)).default;
    await act(async () => { renderer = create(React.createElement(component, { disabled: false })); });
    await act(async () => renderer.root.findByProps({ 'data-voice-primary': true }).props.onClick());
    assert.equal(starts.length, 1);
    await act(async () => renderer.unmount());
    renderer = undefined;
    await act(async () => { renderer = create(React.createElement(component, { disabled: false })); });
    await act(async () => renderer.root.findByProps({ 'data-voice-primary': true }).props.onClick());
    assert.equal(starts.length, 1, 'a new conversation must wait for the old process');
    await act(async () => pending[0]());
    assert.deepEqual(stops, [starts[0], starts[0]], 'the early and confirmed stops target the previous session');
    assert.equal(starts.length, 2);
    await act(async () => renderer.root.findByProps({ 'data-voice-primary': true }).props.onClick());
    await act(async () => pending[1]());
    assert.deepEqual(stops, [starts[0], starts[0], starts[1], starts[1]]);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    for (const resolve of pending) resolve();
    globalThis.window = previousWindow;
    if (previousNavigator) Object.defineProperty(globalThis, 'navigator', previousNavigator);
    else delete globalThis.navigator;
    globalThis.__voiceTestComposer = previousComposer;
    globalThis.__voiceNative = previousNative;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('web recognition errors abort the failed session and detach every callback', async () => {
  const previousWindow = globalThis.window;
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const previousComposer = globalThis.__voiceTestComposer;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  let web;
  let draft = '';
  class Recognition {
    constructor() { this.aborts = 0; web = this; }
    start() {}
    stop() {}
    abort() { this.aborts += 1; }
  }
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = { SpeechRecognition: Recognition };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language: 'zh-CN' } });
  globalThis.__voiceTestComposer = { getState: () => ({ text: draft }), setText: (value) => { draft = value; } };
  let renderer;
  try {
    const output = await build({ entryPoints: ['src/windows/main/cuemesh/VoiceInput.tsx'], bundle: true,
      platform: 'node', format: 'esm', jsx: 'automatic', write: false, plugins: [plugin], logLevel: 'silent' });
    const component = (await import(`data:text/javascript;base64,${Buffer.from(output.outputFiles[0].text).toString('base64')}`)).default;
    await act(async () => { renderer = create(React.createElement(component, { disabled: false })); });
    await startWebSpeech(renderer);
    await act(async () => { web.onerror({ error: 'not-allowed' }); });
    assert.equal(web.aborts, 1);
    assert.equal(web.onresult, null);
    assert.equal(web.onerror, null);
    assert.equal(web.onend, null);
    assert.equal(renderer.root.findByProps({ 'data-voice-primary': true }).props['aria-pressed'], false);
    assert.match(renderer.root.findByProps({ role: 'alert' }).children.join(''), /权限/);
    await act(async () => web.onend?.());
    assert.equal(draft, '');
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.window = previousWindow;
    if (previousNavigator) Object.defineProperty(globalThis, 'navigator', previousNavigator);
    else delete globalThis.navigator;
    globalThis.__voiceTestComposer = previousComposer;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('a failed web stop aborts recognition and returns to a restartable idle state', async () => {
  const previousWindow = globalThis.window;
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const previousComposer = globalThis.__voiceTestComposer;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  let web;
  let starts = 0;
  class Recognition {
    constructor() { this.aborts = 0; web = this; }
    start() { starts += 1; }
    stop() { throw new Error('stop failed'); }
    abort() { this.aborts += 1; }
  }
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = { SpeechRecognition: Recognition };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language: 'zh-CN' } });
  globalThis.__voiceTestComposer = { getState: () => ({ text: '' }), setText() {} };
  let renderer;
  try {
    const output = await build({ entryPoints: ['src/windows/main/cuemesh/VoiceInput.tsx'], bundle: true,
      platform: 'node', format: 'esm', jsx: 'automatic', write: false, plugins: [plugin], logLevel: 'silent' });
    const component = (await import(`data:text/javascript;base64,${Buffer.from(output.outputFiles[0].text).toString('base64')}`)).default;
    await act(async () => { renderer = create(React.createElement(component, { disabled: false })); });
    await startWebSpeech(renderer);
    await act(async () => { renderer.root.findByProps({ 'data-voice-primary': true }).props.onClick(); });
    assert.equal(web.aborts, 1);
    assert.equal(web.onresult, null);
    assert.equal(web.onerror, null);
    assert.equal(web.onend, null);
    assert.equal(renderer.root.findByProps({ 'data-voice-primary': true }).props['aria-pressed'], false);
    assert.match(renderer.root.findByProps({ role: 'alert' }).children.join(''), /停止/);
    await startWebSpeech(renderer);
    assert.equal(starts, 2);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.window = previousWindow;
    if (previousNavigator) Object.defineProperty(globalThis, 'navigator', previousNavigator);
    else delete globalThis.navigator;
    globalThis.__voiceTestComposer = previousComposer;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('a recognition session that never ends is aborted by the stop watchdog', async () => {
  const previousWindow = globalThis.window;
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const previousComposer = globalThis.__voiceTestComposer;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  const originalSetTimeout = globalThis.setTimeout;
  const originalClearTimeout = globalThis.clearTimeout;
  let watchdog;
  let watchdogId = 0;
  let web;
  let draft = '';
  class Recognition {
    constructor() { this.aborts = 0; web = this; }
    start() {}
    stop() {}
    abort() { this.aborts += 1; }
  }
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = { SpeechRecognition: Recognition };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language: 'zh-CN' } });
  globalThis.__voiceTestComposer = { getState: () => ({ text: draft }), setText: (value) => { draft = value; } };
  globalThis.setTimeout = (callback, delay, ...args) => {
    if (delay === 1500) {
      watchdogId += 1;
      watchdog = () => callback(...args);
      return watchdogId;
    }
    return originalSetTimeout(callback, delay, ...args);
  };
  globalThis.clearTimeout = (id) => {
    if (id > 0 && id <= watchdogId) return;
    originalClearTimeout(id);
  };
  let renderer;
  try {
    const output = await build({ entryPoints: ['src/windows/main/cuemesh/VoiceInput.tsx'], bundle: true,
      platform: 'node', format: 'esm', jsx: 'automatic', write: false, plugins: [plugin], logLevel: 'silent' });
    const component = (await import(`data:text/javascript;base64,${Buffer.from(output.outputFiles[0].text).toString('base64')}`)).default;
    await act(async () => { renderer = create(React.createElement(component, { disabled: false })); });
    await startWebSpeech(renderer);
    await act(async () => { renderer.root.findByProps({ 'data-voice-primary': true }).props.onClick(); });
    assert.equal(typeof watchdog, 'function');
    const stoppedResult = web.onresult;
    await act(async () => watchdog());
    assert.equal(web.aborts, 1);
    assert.equal(web.onresult, null);
    assert.equal(web.onerror, null);
    assert.equal(web.onend, null);
    assert.equal(renderer.root.findByProps({ 'data-voice-primary': true }).props['aria-pressed'], false);
    assert.match(renderer.root.findByProps({ role: 'alert' }).children.join(''), /停止超时/);
    await act(async () => stoppedResult({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: '超时后尾句' } }] }));
    assert.equal(draft, '');
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.setTimeout = originalSetTimeout;
    globalThis.clearTimeout = originalClearTimeout;
    globalThis.window = previousWindow;
    if (previousNavigator) Object.defineProperty(globalThis, 'navigator', previousNavigator);
    else delete globalThis.navigator;
    globalThis.__voiceTestComposer = previousComposer;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('native teardown terminates the process even if event unsubscription throws', async () => {
  const previousWindow = globalThis.window;
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const previousComposer = globalThis.__voiceTestComposer;
  const previousNative = globalThis.__voiceNative;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  const calls = [];
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = {};
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language: 'zh-CN', userAgent: 'Windows' } });
  globalThis.__voiceTestComposer = { getState: () => ({ text: '' }), setText() {} };
  globalThis.__voiceNative = {
    listen: async () => () => { throw new Error('already removed'); },
    invoke: async (command, args) => { calls.push({ command, args }); },
  };
  let renderer;
  try {
    const output = await build({ entryPoints: ['src/windows/main/cuemesh/VoiceInput.tsx'], bundle: true,
      platform: 'node', format: 'esm', jsx: 'automatic', write: false, plugins: [plugin], logLevel: 'silent' });
    const component = (await import(`data:text/javascript;base64,${Buffer.from(output.outputFiles[0].text).toString('base64')}`)).default;
    await act(async () => { renderer = create(React.createElement(component, { disabled: false })); });
    await act(async () => { renderer.root.findByProps({ 'data-voice-primary': true }).props.onClick(); });
    const session = calls.find((call) => call.command === 'start_native_voice').args.sessionId;
    await act(async () => { renderer.root.findByProps({ 'data-voice-primary': true }).props.onClick(); });
    assert.ok(calls.some((call) => call.command === 'cancel_native_voice' && call.args.sessionId === session));
    assert.equal(renderer.root.findByProps({ 'data-voice-primary': true }).props['aria-pressed'], false);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.window = previousWindow;
    if (previousNavigator) Object.defineProperty(globalThis, 'navigator', previousNavigator);
    else delete globalThis.navigator;
    globalThis.__voiceTestComposer = previousComposer;
    globalThis.__voiceNative = previousNative;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('native permission failures stop the session and expose an actionable retry state', async () => {
  const previousWindow = globalThis.window;
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const previousComposer = globalThis.__voiceTestComposer;
  const previousNative = globalThis.__voiceNative;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  let handler;
  let unlistened = 0;
  let draft = '';
  const calls = [];
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = {};
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language: 'zh-CN', userAgent: 'Windows' } });
  globalThis.__voiceTestComposer = { getState: () => ({ text: draft }), setText: (value) => { draft = value; } };
  globalThis.__voiceNative = {
    listen: async (_event, callback) => { handler = callback; return () => { unlistened += 1; }; },
    invoke: async (command, args) => { calls.push({ command, args }); },
  };
  let renderer;
  try {
    const output = await build({ entryPoints: ['src/windows/main/cuemesh/VoiceInput.tsx'], bundle: true,
      platform: 'node', format: 'esm', jsx: 'automatic', write: false, plugins: [plugin], logLevel: 'silent' });
    const component = (await import(`data:text/javascript;base64,${Buffer.from(output.outputFiles[0].text).toString('base64')}`)).default;
    await act(async () => { renderer = create(React.createElement(component, { disabled: false })); });
    await act(async () => { renderer.root.findByProps({ 'data-voice-primary': true }).props.onClick(); });
    const session = calls.find((call) => call.command === 'start_native_voice').args.sessionId;
    await act(async () => handler({ payload: { session_id: session, kind: 'error', text: 'permission_denied' } }));
    await act(async () => handler({ payload: { session_id: session, kind: 'final', text: '迟到文字' } }));
    assert.equal(unlistened, 1);
    assert.equal(calls.filter((call) => call.command === 'cancel_native_voice').length, 1);
    assert.equal(renderer.root.findByProps({ 'data-voice-primary': true }).props['aria-pressed'], false);
    assert.match(renderer.root.findByProps({ role: 'alert' }).children.join(''), /Windows 麦克风权限/);
    assert.equal(draft, '');
    await act(async () => { renderer.root.findByProps({ 'data-voice-primary': true }).props.onClick(); });
    assert.equal(calls.filter((call) => call.command === 'start_native_voice').length, 2);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.window = previousWindow;
    if (previousNavigator) Object.defineProperty(globalThis, 'navigator', previousNavigator);
    else delete globalThis.navigator;
    globalThis.__voiceTestComposer = previousComposer;
    globalThis.__voiceNative = previousNative;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('unexpected native termination is never presented as a successful idle stop', async () => {
  const previousWindow = globalThis.window;
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const previousComposer = globalThis.__voiceTestComposer;
  const previousNative = globalThis.__voiceNative;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  let handler;
  let draft = '';
  const calls = [];
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = {};
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language: 'zh-CN', userAgent: 'Windows' } });
  globalThis.__voiceTestComposer = { getState: () => ({ text: draft }), setText: (value) => { draft = value; } };
  globalThis.__voiceNative = {
    listen: async (_event, callback) => { handler = callback; return () => {}; },
    invoke: async (command, args) => { calls.push({ command, args }); },
  };
  let renderer;
  try {
    const output = await build({ entryPoints: ['src/windows/main/cuemesh/VoiceInput.tsx'], bundle: true,
      platform: 'node', format: 'esm', jsx: 'automatic', write: false, plugins: [plugin], logLevel: 'silent' });
    const component = (await import(`data:text/javascript;base64,${Buffer.from(output.outputFiles[0].text).toString('base64')}`)).default;
    await act(async () => { renderer = create(React.createElement(component, { disabled: false })); });
    await act(async () => renderer.root.findByProps({ 'data-voice-primary': true }).props.onClick());
    const failedSession = calls.find((call) => call.command === 'start_native_voice').args.sessionId;
    await act(async () => handler({ payload: { session_id: failedSession, kind: 'ended', text: '' } }));
    assert.equal(renderer.root.findByProps({ 'data-voice-primary': true }).props['aria-pressed'], false);
    assert.match(renderer.root.findByProps({ role: 'alert' }).children.join(''), /未能启动/);

    await act(async () => renderer.root.findByProps({ 'data-voice-primary': true }).props.onClick());
    const interruptedSession = calls.filter((call) => call.command === 'start_native_voice').at(-1).args.sessionId;
    await act(async () => handler({ payload: { session_id: interruptedSession, kind: 'ready', text: '' } }));
    await act(async () => handler({ payload: { session_id: interruptedSession, kind: 'final', text: '保留文字' } }));
    await act(async () => handler({ payload: { session_id: interruptedSession, kind: 'ended', text: '' } }));
    assert.equal(draft, '保留文字');
    assert.equal(renderer.root.findByProps({ 'data-voice-primary': true }).props['aria-pressed'], false);
    assert.match(renderer.root.findByProps({ role: 'alert' }).children.join(''), /意外结束/);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.window = previousWindow;
    if (previousNavigator) Object.defineProperty(globalThis, 'navigator', previousNavigator);
    else delete globalThis.navigator;
    globalThis.__voiceTestComposer = previousComposer;
    globalThis.__voiceNative = previousNative;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('a failed native cancellation during start reports an uncertain backend state', async () => {
  const previousWindow = globalThis.window;
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const previousComposer = globalThis.__voiceTestComposer;
  const previousNative = globalThis.__voiceNative;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  const calls = [];
  let cancelFails = true;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = {};
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language: 'zh-CN', userAgent: 'Windows' } });
  globalThis.__voiceTestComposer = { getState: () => ({ text: '' }), setText() {} };
  globalThis.__voiceNative = {
    listen: async () => () => {},
    invoke: async (command, args) => {
      calls.push({ command, args });
      if (command === 'cancel_native_voice' && cancelFails) throw new Error('cancel failed');
    },
  };
  let renderer;
  try {
    const output = await build({ entryPoints: ['src/windows/main/cuemesh/VoiceInput.tsx'], bundle: true,
      platform: 'node', format: 'esm', jsx: 'automatic', write: false, plugins: [plugin], logLevel: 'silent' });
    const component = (await import(`data:text/javascript;base64,${Buffer.from(output.outputFiles[0].text).toString('base64')}`)).default;
    await act(async () => { renderer = create(React.createElement(component, { disabled: false })); });
    await act(async () => renderer.root.findByProps({ 'data-voice-primary': true }).props.onClick());
    await act(async () => {
      renderer.root.findByProps({ 'data-voice-primary': true }).props.onClick();
      await Promise.resolve();
      await Promise.resolve();
    });
    assert.ok(calls.some((call) => call.command === 'cancel_native_voice'));
    assert.equal(renderer.root.findByProps({ 'data-voice-primary': true }).props['aria-pressed'], false);
    const notice = renderer.root.findByProps({ role: 'alert' }).children.join('');
    assert.match(notice, /无法确认本地听写已停止/);
    assert.doesNotMatch(notice, /已强制停止|识别成功/);
    cancelFails = false;
    await act(async () => {
      renderer.root.findByProps({ 'data-voice-primary': true }).props.onClick();
      await new Promise((resolve) => setImmediate(resolve));
    });
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.window = previousWindow;
    if (previousNavigator) Object.defineProperty(globalThis, 'navigator', previousNavigator);
    else delete globalThis.navigator;
    globalThis.__voiceTestComposer = previousComposer;
    globalThis.__voiceNative = previousNative;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('conversation remount retries an unconfirmed native cancellation before starting again', async () => {
  const previousWindow = globalThis.window;
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const previousComposer = globalThis.__voiceTestComposer;
  const previousNative = globalThis.__voiceNative;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  const calls = [];
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = {};
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language: 'zh-CN', userAgent: 'Windows' } });
  globalThis.__voiceTestComposer = { getState: () => ({ text: '' }), setText() {} };
  globalThis.__voiceNative = {
    listen: async () => () => {},
    invoke: async (command, args) => {
      calls.push({ command, args });
      if (command === 'cancel_native_voice') throw new Error('still running');
    },
  };
  let renderer;
  try {
    const output = await build({ entryPoints: ['src/windows/main/cuemesh/VoiceInput.tsx'], bundle: true,
      platform: 'node', format: 'esm', jsx: 'automatic', write: false, plugins: [plugin], logLevel: 'silent' });
    const component = (await import(`data:text/javascript;base64,${Buffer.from(output.outputFiles[0].text).toString('base64')}`)).default;
    await act(async () => { renderer = create(React.createElement(component, { disabled: false })); });
    await act(async () => renderer.root.findByProps({ 'data-voice-primary': true }).props.onClick());
    const abandonedSession = calls.find((call) => call.command === 'start_native_voice').args.sessionId;
    await act(async () => renderer.unmount());
    renderer = undefined;
    await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });

    await act(async () => { renderer = create(React.createElement(component, { disabled: false })); });
    assert.match(renderer.root.findByProps({ role: 'alert' }).children.join(''), /无法确认本地听写已停止/,
      'the new conversation must immediately see the unresolved native teardown');
    await act(async () => {
      renderer.root.findByProps({ 'data-voice-primary': true }).props.onClick();
      await Promise.resolve();
      await Promise.resolve();
    });
    assert.equal(calls.filter((call) => call.command === 'start_native_voice').length, 1,
      'a new conversation must not start while the previous process is unconfirmed');
    const retry = calls.filter((call) => call.command === 'cancel_native_voice').at(-1);
    assert.equal(retry.args.sessionId, abandonedSession);
    assert.equal(renderer.root.findByProps({ 'data-voice-primary': true }).props['aria-pressed'], false);
    assert.match(renderer.root.findByProps({ role: 'alert' }).children.join(''), /无法确认本地听写已停止/);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.window = previousWindow;
    if (previousNavigator) Object.defineProperty(globalThis, 'navigator', previousNavigator);
    else delete globalThis.navigator;
    globalThis.__voiceTestComposer = previousComposer;
    globalThis.__voiceNative = previousNative;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('native startup rejection requests matching backend cancellation and never submits the draft', async () => {
  const previousWindow = globalThis.window;
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const previousComposer = globalThis.__voiceTestComposer;
  const previousNative = globalThis.__voiceNative;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  const calls = [];
  let draft = '保留草稿';
  let submits = 0;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = {};
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language: 'zh-CN', userAgent: 'Windows' } });
  globalThis.__voiceTestComposer = {
    getState: () => ({ text: draft }),
    setText: (value) => { draft = value; },
    send: () => { submits += 1; },
  };
  globalThis.__voiceNative = {
    listen: async () => () => {},
    invoke: async (command, args) => {
      calls.push({ command, args });
      if (command === 'start_native_voice') throw new Error('start response lost');
    },
  };
  let renderer;
  try {
    const output = await build({ entryPoints: ['src/windows/main/cuemesh/VoiceInput.tsx'], bundle: true,
      platform: 'node', format: 'esm', jsx: 'automatic', write: false, plugins: [plugin], logLevel: 'silent' });
    const component = (await import(`data:text/javascript;base64,${Buffer.from(output.outputFiles[0].text).toString('base64')}`)).default;
    await act(async () => { renderer = create(React.createElement(component, { disabled: false })); });
    await act(async () => {
      renderer.root.findByProps({ 'data-voice-primary': true }).props.onClick();
      await new Promise((resolve) => setImmediate(resolve));
    });
    const session = calls.find((call) => call.command === 'start_native_voice').args.sessionId;
    assert.ok(calls.some((call) => call.command === 'cancel_native_voice' && call.args.sessionId === session),
      'a start IPC failure must still ask the backend to cancel the matching session');
    assert.equal(draft, '保留草稿');
    assert.equal(submits, 0);
    assert.match(renderer.root.findByProps({ role: 'alert' }).children.join(''), /无法启动本地听写/);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.window = previousWindow;
    if (previousNavigator) Object.defineProperty(globalThis, 'navigator', previousNavigator);
    else delete globalThis.navigator;
    globalThis.__voiceTestComposer = previousComposer;
    globalThis.__voiceNative = previousNative;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('Web Speech start permission failures are actionable, cancel callbacks, and never submit', async () => {
  const previousWindow = globalThis.window;
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const previousComposer = globalThis.__voiceTestComposer;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  let web;
  let aborts = 0;
  let submits = 0;
  class Recognition {
    constructor() { web = this; }
    start() { throw Object.assign(new Error('denied'), { name: 'NotAllowedError' }); }
    stop() {}
    abort() { aborts += 1; }
  }
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = { SpeechRecognition: Recognition };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language: 'zh-CN' } });
  globalThis.__voiceTestComposer = {
    getState: () => ({ text: '草稿' }),
    setText() {},
    send: () => { submits += 1; },
  };
  let renderer;
  try {
    const output = await build({ entryPoints: ['src/windows/main/cuemesh/VoiceInput.tsx'], bundle: true,
      platform: 'node', format: 'esm', jsx: 'automatic', write: false, plugins: [plugin], logLevel: 'silent' });
    const component = (await import(`data:text/javascript;base64,${Buffer.from(output.outputFiles[0].text).toString('base64')}`)).default;
    await act(async () => { renderer = create(React.createElement(component, { disabled: false })); });
    await startWebSpeech(renderer);
    assert.equal(aborts, 1);
    assert.equal(web.onresult, null);
    assert.equal(web.onerror, null);
    assert.equal(web.onend, null);
    assert.equal(submits, 0);
    assert.match(renderer.root.findByProps({ role: 'alert' }).children.join(''), /权限/);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.window = previousWindow;
    if (previousNavigator) Object.defineProperty(globalThis, 'navigator', previousNavigator);
    else delete globalThis.navigator;
    globalThis.__voiceTestComposer = previousComposer;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});

test('live dictation uses the latest user-edited draft and never auto-submits', async () => {
  const previousWindow = globalThis.window;
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const previousComposer = globalThis.__voiceTestComposer;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  let web;
  let draft = '旧草稿';
  let submits = 0;
  class Recognition { constructor() { web = this; } start() {} stop() {} abort() {} }
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = { SpeechRecognition: Recognition };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language: 'zh-CN' } });
  globalThis.__voiceTestComposer = {
    getState: () => ({ text: draft }),
    setText: (value) => { draft = value; },
    send: () => { submits += 1; },
  };
  let renderer;
  try {
    const output = await build({ entryPoints: ['src/windows/main/cuemesh/VoiceInput.tsx'], bundle: true,
      platform: 'node', format: 'esm', jsx: 'automatic', write: false, plugins: [plugin], logLevel: 'silent' });
    const component = (await import(`data:text/javascript;base64,${Buffer.from(output.outputFiles[0].text).toString('base64')}`)).default;
    await act(async () => { renderer = create(React.createElement(component, { disabled: false })); });
    await startWebSpeech(renderer);
    draft = '用户编辑后的草稿';
    await act(async () => web.onresult({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: '追加语音' } }] }));
    assert.equal(draft, '用户编辑后的草稿追加语音');
    assert.equal(submits, 0);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.window = previousWindow;
    if (previousNavigator) Object.defineProperty(globalThis, 'navigator', previousNavigator);
    else delete globalThis.navigator;
    globalThis.__voiceTestComposer = previousComposer;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});
