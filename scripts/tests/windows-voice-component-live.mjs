import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import React, { act } from 'react';
import { create } from 'react-test-renderer';
import { build } from 'esbuild';

if (process.platform !== 'win32') throw new Error('This fixture requires Windows');
if (process.argv[2] && process.argv[2] !== '--finish') throw new Error('Usage: windows-voice-component-live.mjs [--finish]');
const finishFixture = process.argv[2] === '--finish';
const tempRoot = await realpath(tmpdir());
const root = await realpath(await mkdtemp(join(tempRoot, 'dcc-voice-component-')));
const relativeRoot = relative(tempRoot, root);
assert.ok(relativeRoot && !isAbsolute(relativeRoot) && !relativeRoot.startsWith('..')
  && basename(root).startsWith('dcc-voice-component-'));
const require = createRequire(import.meta.url);
const fixture = {
  name: 'isolated-native-voice',
  setup(builder) {
    builder.onResolve({ filter: /^react(?:\/jsx-runtime)?$/ }, ({ path }) => ({ path: pathToFileURL(require.resolve(path)).href, external: true }));
    builder.onResolve({ filter: /^@assistant-ui\/react$/ }, () => ({ path: 'assistant', namespace: 'voice-test' }));
    builder.onResolve({ filter: /^@tauri-apps\/api\/core$/ }, () => ({ path: 'core', namespace: 'voice-test' }));
    builder.onResolve({ filter: /^@tauri-apps\/api\/event$/ }, () => ({ path: 'event', namespace: 'voice-test' }));
    builder.onResolve({ filter: /^lucide-react$/ }, () => ({ path: 'icons', namespace: 'voice-test' }));
    builder.onLoad({ filter: /.*/, namespace: 'voice-test' }, ({ path }) => ({ loader: 'js', contents: {
      assistant: 'export const useAui=()=>({composer:globalThis.__isolatedVoiceComposer});',
      core: 'export const isTauri=()=>true; export const invoke=(...args)=>globalThis.__isolatedVoiceBridge.invoke(...args);',
      event: 'export const listen=(...args)=>globalThis.__isolatedVoiceBridge.listen(...args);',
      icons: 'export const Mic=()=>null,MicOff=()=>null;',
    }[path] }));
  },
};
const previous = { window: globalThis.window, navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator'),
  composer: globalThis.__isolatedVoiceComposer, bridge: globalThis.__isolatedVoiceBridge, act: globalThis.IS_REACT_ACT_ENVIRONMENT };
let renderer, child, closed;
let listener, sessionId, finalSeen = false, readySeen = false, endedSeen = false, errorSeen = false, sendCount = 0;
let finalPending = false, finishRequested = false, finalAfterFinish = false;
let draft = '已有草稿';
let events = Promise.resolve();
try {
  globalThis.window = {};
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language: 'zh-CN', userAgent: 'Windows' } });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.__isolatedVoiceComposer = { getState: () => ({ text: draft }), setText: (value) => { draft = value; },
    send: () => { sendCount += 1; } };
  globalThis.__isolatedVoiceBridge = {
    listen: async (_name, callback) => { listener = callback; return () => { listener = undefined; }; },
    invoke: async (command, args) => {
      if (command === 'start_native_voice') {
        assert.ok(!child, 'only one isolated voice fixture may start');
        sessionId = args.sessionId;
        const script = resolve('scripts/tests/windows-native-voice-events.ps1');
        child = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script], {
          windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
          env: { ...process.env, DCC_MCP_VOICE_FIXTURE_WAV: join(root, 'speech.wav'),
            DCC_MCP_VOICE_FIXTURE_FINISH: finishFixture ? '1' : '0' },
        });
        const input = createInterface({ input: child.stdout });
        const dispatch = (kind, value = '') => {
          events = events.then(() => act(async () => { listener?.({ payload: { session_id: sessionId, kind, text: value } }); }));
        };
        input.on('line', (line) => {
          let value;
          try { value = JSON.parse(line); } catch { return; }
          if (!['ready', 'interim', 'final', 'error'].includes(value.type) || typeof value.text !== 'string') return;
          if (value.type === 'ready') readySeen = true;
          if (value.type === 'interim' && value.text === 'fixture-final-pending') finalPending = true;
          if (value.type === 'final' && value.text.trim()) finalSeen = true;
          if (value.type === 'final' && value.text.trim() && finishRequested) finalAfterFinish = true;
          if (value.type === 'error') errorSeen = true;
          dispatch(value.type, value.text);
        });
        closed = new Promise((done) => {
          child.once('error', () => done(false));
          child.once('close', (code) => { endedSeen = true; dispatch('ended'); done(code === 0); });
        });
        return;
      }
      if (command === 'finish_native_voice' && child?.stdin.writable) { finishRequested = true; child.stdin.write('finish\n'); return; }
      if (command === 'cancel_native_voice' && child) { child.stdin.end(); await closed; return; }
      throw new Error('Unexpected native voice operation');
    },
  };
  const output = await build({ entryPoints: ['src/windows/main/cuemesh/VoiceInput.tsx'], bundle: true, platform: 'node',
    format: 'esm', write: false, plugins: [fixture], logLevel: 'silent' });
  const VoiceInput = (await import(`data:text/javascript;base64,${Buffer.from(output.outputFiles[0].text).toString('base64')}`)).default;
  await act(async () => { renderer = create(React.createElement(VoiceInput, { disabled: false })); });
  await act(async () => { renderer.root.findByProps({ 'data-voice-primary': true }).props.onClick(); });
  const deadline = Date.now() + 90_000;
  if (finishFixture) {
    while (!finalPending && !endedSeen && Date.now() < deadline) await delay(50);
    assert.ok(finalPending && !endedSeen, 'the fixture must hold a real recognition result before finish');
    await events;
    await act(async () => { renderer.root.findByProps({ 'data-voice-primary': true }).props.onClick(); });
    assert.ok(finishRequested, 'the Desktop component must request native finish');
  }
  while (!endedSeen && Date.now() < deadline) await delay(100);
  assert.ok(endedSeen && await closed, 'the test-owned native voice process must end successfully');
  await events;
  assert.equal(errorSeen, false, 'native recognition must not report an error');
  assert.ok(readySeen && finalSeen, 'native recognition must report ready and final text');
  if (finishFixture) assert.ok(finalAfterFinish, 'the final recognition result must arrive after the finish request');
  assert.ok(draft.startsWith('已有草稿') && draft.length > '已有草稿'.length, 'recognized text must append to the existing draft');
  assert.equal(sendCount, 0, 'voice input must not send the draft');
  globalThis.__isolatedVoiceComposer.setText(`${draft} 可编辑`);
  assert.ok(draft.endsWith('可编辑'), 'the resulting draft remains editable');
} finally {
  if (renderer) await act(async () => renderer.unmount());
  if (child && !endedSeen) {
    child.stdin.end();
    const exited = await Promise.race([closed, delay(10_000, false)]);
    if (!exited && child.exitCode === null) { child.kill(); await Promise.race([closed, delay(5000)]); }
  }
  await events;
  globalThis.window = previous.window;
  if (previous.navigator) Object.defineProperty(globalThis, 'navigator', previous.navigator);
  else delete globalThis.navigator;
  globalThis.__isolatedVoiceComposer = previous.composer;
  globalThis.__isolatedVoiceBridge = previous.bridge;
  globalThis.IS_REACT_ACT_ENVIRONMENT = previous.act;
  try { await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); }
  catch { throw new Error('Isolated voice test data could not be fully removed'); }
}
console.log(`Native wave recognition reached the Desktop voice component draft bridge; finish_tail=${finishFixture}. No microphone or automatic send was used.`);
