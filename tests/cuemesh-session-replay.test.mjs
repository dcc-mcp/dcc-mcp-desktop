import assert from 'node:assert/strict';
import test from 'node:test';
import { prepareSessionReplayPage } from '../src/windows/main/cuemesh/sessionReplay.ts';
import { applyApprovalEvents } from '../src/windows/main/cuemesh/approvalEvents.ts';

const event = (event_type, data, seq) => ({ event_type, data, seq });
const structuredUi = {
  schema: 'cuemesh.ui/v1', source: 'runtime_approval', session_id: 'session', run_id: 'run', component: 'text',
  props: { text: 'Inspect the scene' }, fallback_text: 'This Agent run requested a permission decision.',
};
const state = () => ({ cursor: 7, initialized: true, restoring: true, recovered: { runId: 'run', text: 'first' } });
const page = { next_after: 10, events: [
  event('prompt.delta', { run_id: 'run', delta: ' next' }, 8),
  event('message.created', { run_id: 'run', role: 'user', message_id: 'user-1' }, 9),
  event('prompt.approval.requested', { run_id: 'run', approval_id: 'a', title: 'Inspect',
    expires_at: '2999-01-01T00:00:00Z', options: [{ id: 'allow', label: 'Allow', kind: 'allow_once' }], ui: structuredUi }, 10),
] };
const activeRun = async () => ({ id: 'run', session_id: 'session', status: 'running' });
const history = async () => ({ messages: [{ id: 'user-1', role: 'user', content: 'hello' }] });

test('retries a page after history failure without applying streamed text twice', async () => {
  const before = state();
  await assert.rejects(prepareSessionReplayPage(before, 'session', page, activeRun, async () => { throw Error('offline'); }), /offline/);
  assert.deepEqual(before, state());
  const result = await prepareSessionReplayPage(before, 'session', page, activeRun, history);
  assert.equal(result.state.cursor, 10);
  assert.equal(result.state.recovered.text, 'first next');
  assert.equal(result.state.recovered.userMessageId, 'user-1');
  assert.equal(result.state.approval.approval_id, 'a');
  assert.equal(result.state.approval.ui, structuredUi, 'cursor replay must retain the full UI projection');
  assert.equal(result.restoreComplete, true);
});

test('does not commit a page if final approval verification fails', async () => {
  const before = state();
  let reads = 0;
  const failingRun = async () => { if (++reads === 2) throw Error('disconnected'); return activeRun(); };
  await assert.rejects(prepareSessionReplayPage(before, 'session', page, failingRun, history), /disconnected/);
  assert.deepEqual(before, state());
  const result = await prepareSessionReplayPage(before, 'session', page, activeRun, history);
  assert.equal(result.state.recovered.text, 'first next');
});

test('does not restore an approval after its run has finished', async () => {
  let reads = 0;
  const finishingRun = async () => ({ id: 'run', session_id: 'session', status: ++reads === 1 ? 'running' : 'completed' });
  const result = await prepareSessionReplayPage(state(), 'session', page, finishingRun, history);
  assert.equal(result.state.approval, undefined);
  assert.equal(result.restoreComplete, true);
});

test('does not replay a non-advancing or regressing event page', async () => {
  for (const invalid of [
    { next_after: 7, events: [event('prompt.delta', { run_id: 'run', delta: 'duplicate' })] },
    { next_after: 9, events: [event('prompt.delta', { run_id: 'run', delta: 'duplicate' }, 7), event('prompt.delta', { run_id: 'run', delta: 'new' }, 9)] },
    { next_after: 6, events: [] },
    { next_after: null, events: [] },
  ]) {
    const before = state();
    let reads = 0;
    await assert.rejects(prepareSessionReplayPage(before, 'session', invalid,
      async () => { reads += 1; return activeRun(); }, async () => { reads += 1; return history(); }), /event cursor|cursor did not advance/);
    assert.equal(reads, 0, 'invalid pages must not trigger dependent reads');
    assert.deepEqual(before, state(), 'invalid pages must not alter the saved cursor or stream text');
  }
});

test('correlates a generic approval with a preceding tool update across replay pages', async () => {
  const toolUpdate = event('prompt.tool.started', {
    run_id: 'run', call_id: 'call-maya', tool_name: 'mcp__dcc-mcp-gateway__call',
    title: 'maya.scene-01.maya_scene__list_objects',
    arguments: { tool_slug: 'maya.scene-01.maya_scene__list_objects',
      arguments: { object_type: 'transform', api_key: 'secret-value' } },
  }, 8);
  const first = await prepareSessionReplayPage(
    { cursor: 7, initialized: true, restoring: false },
    'session',
    { next_after: 8, events: [toolUpdate] },
    activeRun,
    history,
  );
  assert.equal(first.state.approval, undefined);
  const generic = event('prompt.approval.requested', {
    run_id: 'run', approval_id: 'a', title: 'Approve runtime action', detail: '',
    call_id: 'call-maya', expires_at: '2999-01-01T00:00:00Z',
    options: [{ id: 'allow', label: 'Allow once', kind: 'allow_once' }], ui: undefined,
  }, 9);
  const second = await prepareSessionReplayPage(
    first.state, 'session', { next_after: 9, events: [generic] }, activeRun, history,
  );
  assert.equal(second.approvalEvents.length, 1);
  const approval = applyApprovalEvents(undefined, [second.approvalEvents[0].event], 'run', Date.now(), second.state.toolContext);
  assert.equal(approval?.title, 'maya.scene-01.maya_scene__list_objects');
  assert.match(approval?.detail ?? '', /maya\.scene-01\.maya_scene__list_objects/);
  assert.match(approval?.detail ?? '', /object_type=transform/);
  assert.doesNotMatch(approval?.detail ?? '', /secret-value/);
});

test('does not mutate tool context on a failed dependent read and retries cleanly', async () => {
  const toolUpdate = event('prompt.tool.started', {
    run_id: 'run', call_id: 'call-maya', tool_name: 'mcp__dcc-mcp-gateway__call',
    title: 'maya.scene-01.maya_scene__list_objects',
    arguments: { tool_slug: 'maya.scene-01.maya_scene__list_objects', arguments: { object_type: 'transform' } },
  }, 8);
  const request = event('prompt.approval.requested', {
    run_id: 'run', approval_id: 'a', title: 'Approve runtime action', detail: '',
    call_id: 'call-maya', expires_at: '2999-01-01T00:00:00Z',
    options: [{ id: 'allow', label: 'Allow once', kind: 'allow_once' }],
  }, 9);
  const before = { cursor: 7, initialized: true, restoring: false, toolContext: undefined };
  let reads = 0;
  const failingRun = async () => { if (++reads === 1) throw Error('offline'); return activeRun(); };
  await assert.rejects(prepareSessionReplayPage(
    before, 'session', { next_after: 9, events: [toolUpdate, request] }, failingRun, history,
  ), /offline/);
  assert.equal(before.toolContext, undefined, 'failed replay must leave the input tool context untouched');
  const first = await prepareSessionReplayPage(
    before, 'session', { next_after: 8, events: [toolUpdate] }, activeRun, history,
  );
  const second = await prepareSessionReplayPage(
    first.state, 'session', { next_after: 9, events: [request] }, activeRun, history,
  );
  const approval = applyApprovalEvents(
    undefined, [second.approvalEvents[0].event], 'run', Date.now(), second.state.toolContext,
  );
  assert.equal(approval?.title, 'maya.scene-01.maya_scene__list_objects');
  assert.match(approval?.detail ?? '', /object_type=transform/);
});

test('evaluates same-page tool updates before a deferred approval in event order', async () => {
  const started = event('prompt.tool.started', {
    run_id: 'run', call_id: 'call-maya', tool_name: 'mcp__dcc-mcp-gateway__call',
    title: 'Call MCP tool',
  }, 8);
  const request = event('prompt.approval.requested', {
    run_id: 'run', approval_id: 'a', title: 'Approve runtime action', detail: '',
    call_id: 'call-maya', expires_at: '2999-01-01T00:00:00Z',
    options: [{ id: 'allow', label: 'Allow once', kind: 'allow_once' }],
  }, 9);
  const updated = event('prompt.tool.updated', {
    run_id: 'run', call_id: 'call-maya',
    arguments: {
      tool_slug: 'maya.scene-01.maya_scene__list_objects',
      arguments: { object_type: 'transform' },
    },
  }, 10);
  const result = await prepareSessionReplayPage(
    { cursor: 7, initialized: true, restoring: false },
    'session', { next_after: 10, events: [started, request, updated] }, activeRun, history,
  );
  assert.equal(result.approvalEvents.length, 1);
  assert.equal(result.approvalEvents[0].event, request);
  assert.match(result.approvalEvents[0].approval?.detail ?? '', /maya\.scene-01\.maya_scene__list_objects/);
  assert.match(result.approvalEvents[0].approval?.detail ?? '', /object_type=transform/);
});

test('preserves tool context for non-restoring replay pages', async () => {
  const toolUpdate = event('prompt.tool.started', {
    run_id: 'run', call_id: 'call-maya', tool_name: 'mcp__dcc-mcp-gateway__call',
    title: 'maya.scene-01.maya_scene__list_objects',
    arguments: { tool_slug: 'maya.scene-01.maya_scene__list_objects',
      arguments: { object_type: 'transform' } },
  }, 8);
  const first = await prepareSessionReplayPage(
    { cursor: 7, initialized: true, restoring: false },
    'session',
    { next_after: 8, events: [toolUpdate] },
    activeRun,
    history,
  );
  const generic = event('prompt.approval.requested', {
    run_id: 'run', approval_id: 'a', title: 'Approve runtime action', detail: '',
    call_id: 'call-maya', expires_at: '2999-01-01T00:00:00Z',
    options: [{ id: 'allow', label: 'Allow once', kind: 'allow_once' }], ui: undefined,
  }, 9);
  const second = await prepareSessionReplayPage(
    first.state, 'session', { next_after: 9, events: [generic] }, activeRun, history,
  );
  assert.equal(second.approvalEvents.length, 1);
  const approval = applyApprovalEvents(undefined, [second.approvalEvents[0].event], 'run', Date.now(), second.state.toolContext);
  assert.equal(approval?.title, 'maya.scene-01.maya_scene__list_objects');
  assert.match(approval?.detail ?? '', /object_type=transform/);
});

test('serializes multiple approval events on the same replay page', async () => {
  const request = event('prompt.approval.requested', {
    run_id: 'run', approval_id: 'a1', title: 'Approve runtime action', detail: '',
    call_id: 'call-maya', expires_at: '2999-01-01T00:00:00Z',
    options: [{ id: 'allow', label: 'Allow once', kind: 'allow_once' }],
  }, 8);
  const resolved = event('prompt.approval.resolved', { run_id: 'run', approval_id: 'a1' }, 9);
  const result = await prepareSessionReplayPage(
    { cursor: 7, initialized: true, restoring: false, approval: {
      run_id: 'run', approval_id: 'a0', title: 'Older approval', detail: '',
      expires_at: '2999-01-01T00:00:00Z',
      options: [{ id: 'allow', label: 'Allow once', kind: 'allow_once' }],
    } },
    'session', { next_after: 9, events: [request, resolved] }, activeRun, history,
  );
  assert.equal(result.approvalEvents.length, 2);
  assert.equal(result.approvalEvents[0].approval?.approval_id, 'a1');
  assert.equal(result.approvalEvents[1].approval, undefined);
  assert.equal(result.state.approval, undefined);
});

test('bounds tool context across replay pages so later events cannot evict approval updates', async () => {
  const fillers = Array.from({ length: 20 }, (_, idx) => event('prompt.tool.started', {
    run_id: 'run', call_id: `filler-${idx}`, tool_name: 'filler',
  }, 8 + idx));
  const started = event('prompt.tool.started', {
    run_id: 'run', call_id: 'call-maya', tool_name: 'mcp__dcc-mcp-gateway__call', title: 'Call MCP tool',
  }, 28);
  const first = await prepareSessionReplayPage(
    { cursor: 7, initialized: true, restoring: false },
    'session', { next_after: 28, events: [...fillers, started] }, activeRun, history,
  );
  const request = event('prompt.approval.requested', {
    run_id: 'run', approval_id: 'a1', title: 'Approve runtime action', detail: '',
    call_id: 'call-maya', expires_at: '2999-01-01T00:00:00Z',
    options: [{ id: 'allow', label: 'Allow once', kind: 'allow_once' }],
  }, 29);
  const updated = event('prompt.tool.updated', {
    run_id: 'run', call_id: 'call-maya',
    arguments: { tool_slug: 'maya.scene-01.maya_scene__list_objects', arguments: { object_type: 'transform' } },
  }, 30);
  const second = await prepareSessionReplayPage(
    first.state, 'session', { next_after: 30, events: [request, updated] }, activeRun, history,
  );
  assert.equal(second.approvalEvents.length, 1);
  assert.match(second.approvalEvents[0].approval?.detail ?? '', /maya\.scene-01\.maya_scene__list_objects/);
  assert.match(second.approvalEvents[0].approval?.detail ?? '', /object_type=transform/);
});

test('retains running-run tool context when restore completes with an active approval', async () => {
  const toolUpdate = event('prompt.tool.started', {
    run_id: 'run', call_id: 'call-maya', tool_name: 'mcp__dcc-mcp-gateway__call',
    title: 'Call MCP tool',
    arguments: { tool_slug: 'maya.scene-01.maya_scene__list_objects', arguments: { object_type: 'transform' } },
  }, 8);
  const request = event('prompt.approval.requested', {
    run_id: 'run', approval_id: 'a', title: 'Approve runtime action', detail: '',
    call_id: 'call-maya', expires_at: '2999-01-01T00:00:00Z',
    options: [{ id: 'allow', label: 'Allow once', kind: 'allow_once' }],
  }, 9);
  const result = await prepareSessionReplayPage(
    { cursor: 7, initialized: true, restoring: true },
    'session', { next_after: 9, events: [toolUpdate, request] }, activeRun, history,
  );
  assert.equal(result.restoreComplete, true);
  assert.equal(result.state.approval?.approval_id, 'a');
  assert.equal(result.state.toolContext?.snapshot().length, 1);
});

test('clears tool context when restore completes with a cross-session approval', async () => {
  const toolUpdate = event('prompt.tool.started', {
    run_id: 'run', call_id: 'call-maya', tool_name: 'mcp__dcc-mcp-gateway__call',
    title: 'Call MCP tool',
  }, 8);
  const request = event('prompt.approval.requested', {
    run_id: 'run', approval_id: 'a', title: 'Approve runtime action', detail: '',
    call_id: 'call-maya', expires_at: '2999-01-01T00:00:00Z',
    options: [{ id: 'allow', label: 'Allow once', kind: 'allow_once' }],
  }, 9);
  const result = await prepareSessionReplayPage(
    { cursor: 7, initialized: true, restoring: true, approval: { run_id: 'run', approval_id: 'a', title: 'Approve runtime action', detail: '', expires_at: '2999-01-01T00:00:00Z', options: [{ id: 'allow', label: 'Allow once', kind: 'allow_once' }] } },
    'session', { next_after: 9, events: [toolUpdate, request] },
    async (id) => ({ id, session_id: id === 'run' ? 'other-session' : 'session', status: 'running' }), history,
  );
  assert.equal(result.restoreComplete, true);
  assert.equal(result.state.approval, undefined);
  assert.equal(result.state.toolContext?.snapshot().length, 0);
});
