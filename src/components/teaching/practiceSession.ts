import { invoke } from '@tauri-apps/api/core';
import lesson from '../../../config/wecom-practice.json';
import {
  createSession, register, SurfaceAdapter,
  type Course, type Dispatch, type Receipt, type Runtime, type Snapshot,
} from '../../vendor/guidekit/runtime.js';

// The webview only submits bound intents. Native code owns the course, clock,
// session ID and subscription receipt. No profile, URL or credential crosses IPC.
let lifecycle: Promise<void> = Promise.resolve();
let mounted: Awaited<ReturnType<typeof openPractice>> | undefined;
let owner = 0;

export function createPracticeSession() {
  const task = lifecycle.then(async () => {
    if (mounted && !mounted.paused()) {
      await mounted.release();
      mounted = undefined;
    }
    const session = mounted ??= await openPractice();
    const generation = ++owner;
    let attached = true;
    const current = () => attached && owner === generation;
    const dispatch: Dispatch = (intent, accept) => {
      if (!current()) return Promise.reject(Error('session_closed'));
      return session.dispatch(intent, (binding) => current() && (!accept || accept(binding)));
    };
    return {
      dispatch,
      failOnce() { if (current()) session.failOnce(); },
      close() {
        if (!current()) return;
        attached = false;
        if (!session.paused()) void session.release();
      },
    };
  });
  lifecycle = task.then(() => {}, () => {});
  return task;
}

async function openPractice() {
  let sessionId = '';
  let paused = false;
  let closed = false;
  let fail = false;
  let workspace = false;
  let selected = false;
  let configured = false;
  const resolve = register(
    new SurfaceAdapter('client', {
      open: { kind: 'handoff', target: 'workbench', label: 'open' },
      subscribe: {
        kind: 'verify', label: 'subscribe',
        async verify(binding, signal) {
          const simulateFailure = fail;
          fail = false;
          if (!configured || closed || signal?.aborted) throw Error('interrupted');
          const reply = await invoke<Receipt>('practice_subscribe', { binding, simulateFailure });
          if (closed || signal?.aborted) throw Error('interrupted');
          return reply;
        },
      },
    }),
    new SurfaceAdapter('workbench', {
      workspace: {
        kind: 'fact', label: 'workspace',
        activate: () => { workspace = true; }, read: () => workspace,
      },
      assistant: {
        kind: 'fact', label: 'assistant',
        activate: () => { selected = workspace; }, read: () => selected,
      },
      configured: {
        kind: 'fact', label: 'configured',
        activate: () => { configured = selected; }, read: () => configured,
      },
      return: { kind: 'return', label: 'return', target: 'client' },
    }),
  );
  const runtime: Runtime = {
    async send(request) {
      if (closed || request.op === 'restore') throw Error('session_closed');
      const command = request.op === 'start' ? { op: 'start' }
        : request.op === 'event' ? { op: 'event', event: request.event }
        : { op: 'state', session_id: sessionId };
      const state = await invoke<Snapshot>('practice_command', { command });
      if (request.op === 'start') sessionId = state.binding.session_id;
      if (closed || sessionId !== state.binding.session_id) throw Error('stale_session');
      paused = state.status === 'paused';
      return state;
    },
  };
  const dispatch: Dispatch = await createSession(runtime, lesson as Course, resolve, {
    onReplay: () => { workspace = selected = configured = fail = false; },
  });
  let release: Promise<void> | undefined;
  function close() {
    closed = true;
    release ??= invoke<void>('practice_command', { command: { op: 'close', session_id: sessionId } })
      .catch(() => {});
    return release;
  }
  return { dispatch, failOnce() { fail = true; }, release: close, paused: () => paused && !closed };
}
