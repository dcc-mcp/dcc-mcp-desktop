import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import test from 'node:test';
import vm from 'node:vm';
import * as guard from '../scripts/lib/bot-reply.mjs';

// Never import the live bridge. These sections have no startup code.
const source = readFileSync(new URL('../scripts/dcc-buddy-live-bridge.mjs', import.meta.url), 'utf8');
function section(first, next) {
  const start = source.indexOf(first);
  const end = source.indexOf(next, start);
  assert.ok(start >= 0 && end > start);
  return source.slice(start, end);
}
const route = new vm.Script([
  section('function readStoredBotBindings()', '// ===================================='),
  section('function readJsonBody(req', 'const server ='),
  '(async (req, res, urlObj) => {',
  section('const botWebhookMatch =', "if (req.method === 'GET' && urlObj.pathname === '/api/image-preview')"),
  '})',
].join('\n'));

async function callback(chunks, { platform = 'wecom', action = platform + '/webhook', edit } = {}) {
  let rows = [{ id: 'bot', platform, enabled: true, autoReply: false, replyRevision: 'initial' }];
  const admitted = [];
  const run = route.runInNewContext({
    ...guard, TextDecoder, BOT_BINDINGS_PATH: 'memory', CUEMESH_URL: 'fixture://cue',
    crypto: { randomUUID: () => 'sample' }, AbortSignal: { timeout: () => undefined },
    fs: {
      readFileSync: () => JSON.stringify(rows),
      writeFileSync: (_, raw) => { rows = JSON.parse(raw); },
    },
    fetch: async (url, init) => {
      assert.equal(url, 'fixture://cue/api/v1/personal/voxy-lead/runs');
      const { source, context } = JSON.parse(init.body);
      admitted.push(context.attrs.conversation_id);
      if (edit) edit(rows[0]);
      return { ok: true, json: async () => ({
        id: 'sample-run', status: 'queued', agent_id: 'voxy-lead',
        session_id: 'personal_voxy-lead', source, context,
      }) };
    },
  }, { contextCodeGeneration: { strings: false, wasm: false } });
  let status, data;
  const req = Object.assign(Readable.from(chunks), { method: 'POST' });
  await run(req, {
    writeHead: code => { status = code; }, end: raw => { data = JSON.parse(raw); },
  }, { pathname: '/api/bot-bindings/bot/' + action });
  return { admitted, status, data };
}

const encoded = fields => Buffer.from(JSON.stringify({ text: 'sample', conversation_id: 'room', ...fields }));

test('inconsistent event origins stop before admission', async () => {
  for (const [platform, fields] of [
    ['wecom', { platform: 'feishu' }],
    ['wecom', { binding_id: 'other' }],
    ['dingtalk', { conversationId: 'other', text: { content: 'sample' } }],
    ['feishu', { event: { message: { content: '{"text":"sample"}', chat_id: '' } } }],
  ]) {
    const result = await callback([encoded(fields)], { platform });
    assert.deepEqual(result.admitted, []);
    assert.ok(result.status >= 400);
  }
});

test('conversation IDs survive UTF-8 chunk boundaries and reject invalid input', async () => {
  for (const suffix of ['一', '丁']) {
    const id = 'p'.repeat(64) + suffix;
    const raw = encoded({ conversation_id: id });
    const cut = raw.indexOf(suffix) + 1;
    const result = await callback([raw.subarray(0, cut), raw.subarray(cut)]);
    assert.deepEqual(result.admitted, [id]);
    assert.equal(result.status, 202);
  }
  const corrupt = encoded({});
  corrupt[corrupt.indexOf('room')] = 0xff;
  for (const raw of [corrupt, encoded({ conversation_id: 'x\ud800' })]) {
    assert.deepEqual((await callback([raw])).admitted, []);
  }
});

test('late admission cannot select an obsolete session, including with automatic reply off', async () => {
  for (const action of ['test', 'wecom/webhook']) {
    for (const edit of [row => { row.enabled = false; }, row => { row.replyRevision = 'new'; }]) {
      const result = await callback([encoded({})], { action, edit });
      assert.deepEqual(result.admitted, ['room']);
      assert.equal(result.status, action === 'test' ? 409 : 202);
      assert.equal(result.data.ok, false);
      assert.equal(result.data.runId, undefined);
      assert.equal(result.data.sessionId, undefined);
    }
  }
  const stillCurrent = await callback([encoded({})], { action: 'test' });
  assert.equal(stillCurrent.status, 202);
  assert.equal(stillCurrent.data.runId, 'sample-run');
});
