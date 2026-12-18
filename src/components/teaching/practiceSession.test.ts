import { act, createElement } from 'react';
import { create } from 'react-test-renderer';
import WeComPractice from './WeComPractice';
import i18n from '../../i18n';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import type { Intent } from '../../vendor/guidekit/runtime.js';
import { createPracticeSession } from './practiceSession';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

// Only the WebView wire is substituted. The test binary dispatches through Tauri's real
// generate_handler, the production commands and the pinned Rust/JS SDK pair.
const binary = process.env.DCC_BUDDY_GUIDE_TEST_BIN;
it.skipIf(!binary)('exercises the SDK and native IPC across handoff, interruption, pause and replay', async () => {
  const child = spawn(binary!, ['--exact', 'onboarding::tests::sdk_ipc_bridge', '--ignored',
    '--test-threads=1', '--nocapture'], { windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let tail = Promise.resolve();
  vi.mocked(invoke).mockImplementation((cmd, args) => {
    const result = tail.then(async () => {
      child.stdin.write(JSON.stringify({ cmd, args }) + '\n');
      for (;;) {
        const line = await lines.next();
        if (line.done) throw Error('Tauri test process exited');
        const index = line.value.indexOf('GUIDEKIT_IPC ');
        if (index < 0) continue;
        const reply = JSON.parse(line.value.slice(index + 'GUIDEKIT_IPC '.length));
        if (!reply.ok) throw Error(reply.error);
        return reply.state;
      }
    });
    tail = result.then(() => {}, () => {});
    return result;
  });
  try {
    const [old, first] = await Promise.all([createPracticeSession(), createPracticeSession()]);
    old.close();
    await expect(old.dispatch()).rejects.toThrow();
    let session = first;
    let state = await session.dispatch();
    const press = async (action: Intent['action']) => {
      state = await session.dispatch({ action, binding: state.binding });
    };
    const original = state.binding;
    await press('use');
    expect(state.status).toBe('waiting');
    await press('enter');
    await press('pause');
    session.close();
    session = await createPracticeSession();
    state = await session.dispatch();
    expect(state.status).toBe('paused');
    expect(state.binding.session_id).toBe(original.session_id);
    await press('resume');
    await expect(session.dispatch({ binding: original, action: 'use' })).rejects.toThrow();
    await press('use');
    await press('use');
    expect(state.step.kind).toBe('private');
    await expect(session.dispatch({ binding: state.binding, action: 'use' })).rejects.toThrow();
    await press('ack');
    await press('use');
    await press('use');
    expect(state.status).toBe('returning');
    await press('enter');
    expect(state.step.kind).toBe('verify');
    expect(state.status).toBe('active');
    session.failOnce();
    await press('use');
    expect(state.status).toBe('failed');
    await press('retry');
    const verifying = session.dispatch({ action: 'use', binding: state.binding }, () => false);
    expect((await verifying).status).toBe('failed');
    state = await session.dispatch();
    await press('retry');
    await press('use');
    expect(state.status).toBe('completed');
    await press('replay');
    expect(state.binding.checkpoint).toBe(0);
    await press('cancel');
    expect(state.status).toBe('cancelled');
    session.close();
    const next = await createPracticeSession();
    expect((await next.dispatch()).binding.session_id).not.toBe(original.session_id);
    await expect(next.dispatch({ binding: original, action: 'use' })).rejects.toThrow();
    next.close();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const mount = async () => {
      let view: ReturnType<typeof create>;
      await act(async () => { view = create(createElement(WeComPractice, { onClose: vi.fn() })); });
      return view!;
    };
    for (const language of ['zh-CN', 'en-US', 'ja-JP']) {
      await i18n.changeLanguage(language);
      const view = await mount();
      try {
        const waitFor = async (name: string) => {
          for (let attempt = 0; attempt < 120; attempt++) {
            const expected = i18n.t('desktopGuide.practice.' + name);
            const node = view.root.findAllByType('button').find((b) => b.children.includes(expected) && !b.props.disabled);
            if (node) return node;
            await act(async () => { await new Promise((resolve) => setTimeout(resolve, 12)); });
          }
          throw Error('Did not reach ' + name);
        };
        for (const name of ['actions.open', 'enter', 'actions.workspace', 'actions.assistant', 'ack',
          'actions.configured', 'actions.return', 'back', 'simulateFailure', 'retry', 'actions.subscribed']) {
          const control = await waitFor(name);
          if (name === 'ack') {
            expect(view.root.findAllByType('input')).toHaveLength(0);
            expect(view.root.findAllByType('button')).toHaveLength(2);
          }
          await act(async () => { control.props.onClick({ detail: 1 }); });
        }
        await waitFor('replay');
        expect(view.root.findByType('section').props['data-practice-state']).toBe('completed');
      } finally {
        act(() => view.unmount());
      }
    }
    await tail;
  } finally {
    vi.unstubAllGlobals();
    child.stdin.end();
    if (child.exitCode === null) child.kill();
  }
}, 30000);
