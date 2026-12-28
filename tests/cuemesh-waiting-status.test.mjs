import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import React, { act } from 'react';
import { create } from 'react-test-renderer';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);

test('a slow run stays cancellable and reports waiting without claiming failure', async () => {
  const previousWindow = globalThis.window;
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  const timers = new Map();
  let next = 0;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = { setTimeout(callback, delay) { const id = ++next; timers.set(id, { callback, delay }); return id; },
    clearTimeout(id) { timers.delete(id); } };
  const plugin = { name: 'thread-fixture', setup(builder) {
    builder.onResolve({ filter: /^react(?:\/jsx-runtime)?$/ }, (args) => ({
      path: pathToFileURL(require.resolve(args.path)).href, external: true,
    }));
    builder.onResolve({ filter: /^(?:@assistant-ui\/react|@auroraview\/agent-ui|\.\/VoiceInput)$/ }, (args) => {
      // Mock the thread host only. Disclosure components use the actual workspace cards.
      if (!args.importer.endsWith('Thread.tsx') && args.path !== './VoiceInput') return null;
      return { path: args.path, namespace: 'fixture' };
    });
    builder.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => ({ contents: path === '@auroraview/agent-ui'
      ? "import React from 'react'; export const AgentAttachmentList = () => null; export const AgentActivityList = () => null; export const AgentThread = (props) => React.createElement('test-agent-thread', props);"
      : path === '@assistant-ui/react' ? 'export const useAui = () => ({}); export const useAuiEvent = () => {}; export const useAuiState = select => select({message:{id:"k-assistant",status:{type:"running"}}});' : 'export default function VoiceInput() { return null; }', loader: 'js' }));
  } };
  let renderer;
  try {
    const output = await build({ entryPoints: ['src/windows/main/cuemesh/Thread.tsx'], bundle: true, platform: 'node',
      format: 'esm', write: false, loader: { '.css': 'empty' }, plugins: [plugin], logLevel: 'silent' });
    const Component = (await import(`data:text/javascript;base64,${Buffer.from(output.outputFiles[0].text).toString('base64')}`)).default;
    const cancel = async () => {};
    const props = { messages: [], pending: { key: 'run-1', input: 'test', text: '' }, enabled: true, canCancel: true,
      onSend: async () => {}, onCancel: cancel, controls: null, onDraftApplied() {}, onDraftCleared() {}, emptyLabel: 'Agent', emptyAvatar: null,
      generatedSkillIds: new Map() };
    await act(async () => { renderer = create(React.createElement(Component, props)); });
    const view = () => renderer.root.findByType('test-agent-thread');
    assert.equal(view().props.labels.waiting, '等待首段回复');
    const timer = [...timers.values()].find((item) => item.delay === 30_000);
    assert.ok(timer);
    await act(async () => timer.callback());
    assert.match(view().props.labels.waiting, /暂未收到回复/);
    assert.equal(view().props.onCancel, cancel);
    await act(async () => renderer.update(React.createElement(Component,
      { ...props, pending: { ...props.pending, text: 'partial response' } })));
    assert.equal(view().props.labels.waiting, '正在回复');
    assert.equal(timers.size, 0);
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.window = previousWindow;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});
