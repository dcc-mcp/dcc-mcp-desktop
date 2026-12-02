import assert from 'node:assert/strict';
import test from 'node:test';
import { activeSessionRuns, applyRecoveredRunEvents } from '../src/windows/main/cuemesh/recoverRun.ts';

test('finds only active prompt runs in the selected session', () => {
  const runs = [
    { id: 'active', kind: 'prompt', session_id: 'one', status: 'running' },
    { id: 'queued', kind: 'prompt', session_id: 'one', status: 'queued' },
    { id: 'finished', kind: 'prompt', session_id: 'one', status: 'completed' },
    { id: 'other-session', kind: 'prompt', session_id: 'two', status: 'running' },
    { id: 'other-kind', kind: 'team', session_id: 'one', status: 'running' },
  ];
  assert.deepEqual(activeSessionRuns(runs, 'one').map(({ id }) => id), ['active', 'queued']);
  assert.deepEqual(activeSessionRuns(runs, ''), []);
});

test('replays only the selected run, resetting output across attempts and retaining the exact user message', () => {
  const event = (type, data) => ({ event_type: type, data });
  const first = applyRecoveredRunEvents({ runId: 'run', text: '' }, [
    event('message.created', { run_id: 'run', role: 'user', message_id: 'message-1' }),
    event('prompt.started', { run_id: 'run' }),
    event('prompt.delta', { run_id: 'run', delta: 'partial' }),
    event('prompt.delta', { run_id: 'other', delta: 'wrong' }),
  ]);
  assert.deepEqual(first, { runId: 'run', text: 'partial', userMessageId: 'message-1' });
  const resumed = applyRecoveredRunEvents(first, [
    event('prompt.started', { run_id: 'run' }),
    event('prompt.delta', { run_id: 'run', delta: 'new' }),
    event('message.created', { run_id: 'run', role: 'assistant', message_id: 'answer' }),
  ]);
  assert.deepEqual(resumed, { runId: 'run', text: 'new', userMessageId: 'message-1' });
});
