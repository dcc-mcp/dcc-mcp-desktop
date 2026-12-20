import assert from 'node:assert/strict';
import test from 'node:test';
import {
  botTurnRequest, followBotReply, recordBotTurn, resolveBotCallback, webhookReceipt,
} from '../scripts/lib/bot-reply.mjs';

const sessionId = 'personal_voxy-lead';

// Only post-admission receipts enter this fixture. No server, task or transport.
function fixture(platform = 'wecom') {
  const binding = {
    id: 'bot', platform, agentId: 'voxy-lead', enabled: true, autoReply: true,
    webhookUrl: 'https://fixture.invalid/one',
  };
  const run = {
    id: 'first', agent_id: binding.agentId, session_id: sessionId, source: platform, status: 'queued',
    context: {
      kind: 'channel', app: platform,
      attrs: { conversation_id: 'thread', binding_id: 'bot', request_id: 'request' },
    },
  };
  const state = { rows: [{ ...binding }], writes: 0, intents: [], time: 0 };
  const read = () => structuredClone(state.rows);
  const save = (rows) => { state.rows = structuredClone(rows); state.writes += 1; };
  const record = (receipt = run) => recordBotTurn(binding, receipt, 'thread', 'request', read, save);
  const done = (changes = {}) => ({ ...run, status: 'completed', output: 'answer', ...changes });
  const follow = (target, readRun) => followBotReply(target, {
    readBindings: read,
    readRun,
    deliver: (current, text) => state.intents.push([current.id, text]),
    now: () => state.time,
    wait: async (ms) => { state.time += ms; },
  });
  return { binding, run, state, record, done, follow };
}

for (const platform of ['wecom', 'wechat']) {
  test(`${platform} uses only the approved run after a wait`, async () => {
    const { record, follow, run, done, state } = fixture(platform);
    const target = record({ ...run, personal_session_id: sessionId });
    let probes = 0;
    await follow(target, async (id) => {
      assert.equal(id, run.id);
      return ++probes === 1 ? { ...run, status: 'running' } : done();
    });
    assert.equal(probes, 2);
    assert.deepEqual(state.intents, [['bot', 'answer']]);
  });
}

test('a delayed admission cannot restore a deleted binding or overwrite a replacement', () => {
  for (const replacement of [[], [{ ...fixture().binding, replyRevision: 'new' }]]) {
    const { record, state } = fixture();
    state.rows = structuredClone(replacement);
    assert.equal(record(), null);
    assert.equal(state.writes, 0);
    assert.deepEqual(state.rows, replacement);
  }
});

test('an inconsistent admission never becomes a reply target', () => {
  const { record, run, state, binding } = fixture();
  for (const mismatch of [
    { id: '' }, { session_id: null }, { personal_session_id: 'other' },
    { source: 'other' }, { agent_id: 'other' }, { context: null },
  ]) {
    assert.throws(() => record({ ...run, ...mismatch }), /Invalid CueMesh bot run receipt/);
  }
  binding.sessionId = 'previous';
  assert.throws(() => record(), /Invalid CueMesh bot run receipt/);
  assert.equal(state.writes, 0);
});

test('a terminal or uncertain admission cannot start a watcher', () => {
  for (const status of ['cancel_requested', 'cancelled', 'failed']) {
    const { record, run } = fixture();
    assert.equal(record({ ...run, status }), null);
  }
  const { record, done, state } = fixture();
  assert.equal(record(done({ needs_reconciliation: true })), null);
  assert.equal(state.writes, 0);
});

test('replaying the current admission cannot create a second watcher', () => {
  const { record, state } = fixture();
  assert.ok(record());
  assert.equal(record(), null);
  assert.equal(state.writes, 1);
});

test('a revoked binding stops before another status read', async () => {
  const { record, state, follow } = fixture();
  const target = record();
  state.rows = [];
  await follow(target, () => assert.fail('unexpected status read'));
  assert.equal(state.intents.length, 0);
});

for (const [name, edit] of [
  ['deletion', (rows) => rows.pop()],
  ['disable', ([row]) => { row.enabled = false; }],
  ['auto-reply opt-out', ([row]) => { row.autoReply = false; }],
  ['new destination', ([row]) => { row.webhookUrl = 'https://fixture.invalid/two'; }],
  ['new local session', ([row]) => { row.sessionId = 'other'; }],
  ['same ID after reconnect', ([row]) => { row.replyRevision = 'replaced'; }],
  ['changed account', ([row]) => { row.appId = 'other'; }],
]) {
  test(`revocation during a pending status read blocks delivery after ${name}`, async () => {
    const { record, follow, done, state } = fixture();
    await follow(record(), async () => {
      edit(state.rows);
      return done();
    });
    assert.equal(state.intents.length, 0);
  });
}

for (const [name, changes] of [
  ['different run', { id: 'other' }],
  ['different session', { session_id: 'other' }],
  ['different conversation', { context: { kind: 'channel', attrs: { conversation_id: 'other' } } }],
  ['different agent', { agent_id: 'other' }],
  ['unconfirmed result', { needs_reconciliation: true }],
  ['uncertain original outcome', { original_outcome_unconfirmed: true }],
  ['cancel requested', { status: 'cancel_requested' }],
  ['cancelled', { status: 'cancelled' }],
  ['failed', { status: 'failed' }],
  ['empty response', { output: '  ' }],
]) {
  test(`${name} cannot be followed by a late success`, async () => {
    const { record, follow, done, state } = fixture();
    let probes = 0;
    await follow(record(), async () => ++probes === 1 ? done(changes) : done());
    assert.equal(probes, 1);
    assert.equal(state.intents.length, 0);
  });
}

test('a slow status response cannot extend the reply deadline', async () => {
  const { record, follow, done, state } = fixture();
  await follow(record(), async (_, remaining) => {
    assert.equal(remaining, 89_000);
    state.time += remaining;
    return done();
  });
  assert.equal(state.intents.length, 0);
});

test('a refused read never falls back to the latest session message', async () => {
  const { record, follow, state } = fixture();
  await follow(record(), async () => null);
  assert.equal(state.intents.length, 0);
});

test('two authorized turns can finish out of order without replacing the latest binding metadata', async () => {
  const { record, follow, run, state, done } = fixture();
  state.rows.push({ id: 'unrelated', enabled: false });
  const second = record({ ...run, id: 'second' });
  const first = record();
  await follow(second, async () => done({ id: 'second', output: 'B' }));
  await follow(first, async () => done({ output: 'A' }));
  assert.deepEqual(state.intents, [['bot', 'B'], ['bot', 'A']]);
  assert.equal(state.rows[0].lastRunId, 'second');
  assert.equal(state.rows[1].enabled, false);
});

test('later server admission times still advance the visible task', () => {
  const { record, state, run } = fixture();
  assert.ok(record({ ...run, created_at: '2026-01-01T00:00:00Z' }));
  assert.ok(record({ ...run, id: 'second', created_at: '2026-01-01T00:00:01Z' }));
  assert.equal(state.rows[0].lastRunId, 'second');
});

test('an uncertain delivery is never repeated by the poller', async () => {
  const { record, done } = fixture();
  let attempts = 0;
  await assert.rejects(followBotReply(record(), {
    readBindings: () => [{ ...fixture().binding, sessionId }],
    wait: async () => {},
    readRun: async () => done(),
    deliver: async () => { attempts += 1; throw new Error('unconfirmed'); },
  }), /unconfirmed/);
  assert.equal(attempts, 1);
});

test('a late platform receipt cannot confirm a replacement binding', async () => {
  const { record, state, done } = fixture();
  const result = await followBotReply(record(), {
    readBindings: () => structuredClone(state.rows),
    wait: async () => {},
    readRun: async () => done(),
    deliver: async () => {
      state.rows[0].replyRevision = 'replaced';
      return { delivered: true };
    },
  });
  assert.deepEqual(result, { delivered: false, reason: 'stale' });
});

test('HTTP 200 alone cannot confirm a WeCom or WeChat webhook', async () => {
  const http = (body, status = 200) => ({ ok: status === 200, status, json: async () => body });
  for (const platform of ['wecom', 'wechat']) {
    for (const body of [{}, null, { errcode: 40001 }, { errcode: 1, message_id: 'id' }]) {
      assert.equal((await webhookReceipt(platform, http(body))).delivered, false);
    }
  }
  assert.equal((await webhookReceipt('wecom', http({ errcode: 0 }))).delivered, true);
  assert.equal((await webhookReceipt('wechat', http({ message_id: 'id' }))).delivered, true);
  assert.equal((await webhookReceipt('wecom', http({ errcode: 0 }, 403))).delivered, false);
  assert.equal((await webhookReceipt('wecom', http({ errcode: 0, ok: 0 }))).delivered, false);
  assert.equal((await webhookReceipt('wechat', http({ message_id: 'id', success: 'false' }))).delivered, false);
  assert.equal((await webhookReceipt('WeChat', http({}))).delivered, false);
  assert.equal((await webhookReceipt('wecom', { ok: true, status: 200, json: async () => {
    throw new Error('invalid response');
  } })).delivered, false);
});

test('a callback requires one enabled grant for its own platform and supported agent', () => {
  const { binding } = fixture();
  const route = (rows, action = 'wecom/webhook') => resolveBotCallback(rows, binding.id, action);
  for (const rows of [[], [binding, binding], [{ ...binding, enabled: false }],
    [{ ...binding, sessionId: 'different' }], [{ ...binding, agentId: 'other' }]]) {
    assert.throws(() => route(rows), /unavailable/);
  }
  assert.throws(() => route([binding], 'dingtalk/webhook'), /unavailable/);
  assert.deepEqual(route([binding]), binding);
  assert.deepEqual(route([binding], 'test'), binding);
});

test('a replacement while receiving the callback cannot start a task', () => {
  const { state } = fixture();
  const binding = resolveBotCallback(state.rows, 'bot', 'wecom/webhook');
  state.rows[0].replyRevision = 'new';
  assert.throws(() => botTurnRequest(binding, 'test', 'user', 'thread', 'request', () => state.rows),
    /unavailable/);
});

test('distinct conversation identifiers stay distinct and empty input is rejected', () => {
  const { binding, state } = fixture();
  const request = (thread, text = 'test') =>
    botTurnRequest(binding, text, 'user', thread, 'sample', () => state.rows);
  for (const id of ['group:A', 'group/A', 'x'.repeat(48) + '1', 'x'.repeat(48) + '2']) {
    const attrs = request(id).context.attrs;
    assert.equal(attrs.conversation_id, id);
    assert.equal(attrs.binding_id, binding.id);
    assert.equal(attrs.request_id, 'sample');
  }
  for (const id of ['', ' ', null, {}, 2]) assert.throws(() => request(id), /unavailable/);
  assert.throws(() => request('thread', ' '), /unavailable/);
});

test('another request on the same personal session cannot authorize a reply', async () => {
  const { run, record, follow, done, state } = fixture();
  const target = record();
  for (const context of [
    { ...run.context, app: 'wechat' },
    { ...run.context, attrs: { ...run.context.attrs, request_id: 'not-this-request' } },
    { ...run.context, attrs: { ...run.context.attrs, binding_id: 'another' } },
    { ...run.context, attrs: { ...run.context.attrs, conversation_id: 'another' } },
  ]) {
    assert.throws(() => record({ ...run, context }), /Invalid CueMesh/);
    await follow(target, async () => done({ context }));
  }
  assert.equal(state.intents.length, 0);
});
