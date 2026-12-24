import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';
import { publicBotBinding, publicBotBindings } from '../src/lib/botBindingView.mjs';

// Never import or start the live bridge. Exercise only its binding CRUD routes
// and the corresponding client methods with in-memory storage and transport.
const source = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
function between(text, start, end) {
  const a = text.indexOf(start);
  const b = text.indexOf(end, a);
  assert.ok(a >= 0 && b > a);
  return text.slice(a, b);
}
const bridge = source('scripts/dcc-buddy-live-bridge.mjs');
const storage = between(bridge, bridge.includes('function readStoredBotBindings()')
  ? 'function readStoredBotBindings()' : 'async function loadBotBindings()', 'async function sendOutboundImReply(');
const routes = between(bridge,
  "if (req.method === 'GET' && urlObj.pathname === '/api/bot-bindings')", 'const botWebhookMatch =');
const methods = between(source('src/api/cuemeshClient.ts'), '  readLocalBotBindings()', '  async dispatchFeedDigestViaCueMeshChannels(');
const clientCode = stripTypeScriptTypes('class Client {\n' + methods + '\n}\nnew Client()');
const path = '/api/bot-bindings';
const fake = {
  id: 'fixture', platform: 'wecom', agentId: 'voxy-lead', botName: 'Example',
  appId: 'PRIVATE-APP', webhookUrl: 'https://private.invalid/PRIVATE-PATH?key=PRIVATE-QUERY',
  verificationToken: 'PRIVATE-TOKEN', secretSign: 'PRIVATE-SIGN',
  enabled: true, autoReply: true, callbackUrl: 'http://127.0.0.1:9000/api/bot-bindings/fixture/wecom/webhook',
};
const privateKeys = ['appId', 'webhookUrl', 'secretSign', 'verificationToken'];
function assertPublic(data) {
  // Avoid printing responses on failure, even though all values here are synthetic.
  assert.ok(!/PRIVATE-|private\.invalid|"(webhookUrl|appId|secretSign|verificationToken|replyRevision)":/.test(
    JSON.stringify(data)), 'Private configuration crossed the display boundary');
}

function studio(rows = [fake], channels = []) {
  let file = JSON.stringify(rows);
  const route = vm.runInNewContext(storage + '\n(async (req, res, urlObj) => {\n' + routes + '\n})', {
    URL, publicBotBinding, publicBotBindings, BOT_BINDINGS_PATH: 'memory', PORT: 9000,
    CUEMESH_URL: 'fixture://cue', AbortSignal: { timeout: () => undefined },
    fs: {
      existsSync: () => true, readFileSync: () => file, writeFileSync: (_, next) => { file = next; },
    },
    crypto: { randomUUID: () => 'mock-revision' },
    readJsonBody: async req => {
      if (req.body instanceof Error) throw req.body;
      return req.body;
    },
    fetch: async url => {
      assert.equal(url, 'fixture://cue/api/v1/channels');
      return { ok: true, json: async () => ({ channels }) };
    },
  });
  return {
    rows: () => JSON.parse(file),
    async call(method, body, suffix = '') {
      let status, data;
      await route({ method, body }, {
        writeHead: code => { status = code; }, end: text => { data = JSON.parse(text); },
      }, { pathname: path + suffix });
      return { status, data };
    },
  };
}

function browser(raw, reply) {
  let cache = raw;
  const storage = {
    getItem: () => cache,
    setItem: (_, text) => { cache = text; },
    removeItem: () => { cache = null; },
  };
  const client = vm.runInNewContext(clientCode, {
    window: { localStorage: storage }, publicBotBindings, publicBotBinding,
    fetch: async (url, init) => {
      assert.ok(!url.includes('PRIVATE-'));
      if (!reply) throw new Error('Offline');
      return reply(init);
    },
  });
  client.studioBridgeUrl = 'fixture://studio';
  client.baseUrl = 'fixture://cue';
  client.requestJson = async () => ({ data: { channels: [] } });
  return { client, storage, cache: () => cache };
}

test('Studio GET, both POST projections and DELETE of another binding hide private fields', async () => {
  const f = studio([{ ...fake, replyRevision: 'PRIVATE-REV', pluginData: 'PRIVATE-EXTRA' }]);
  const post = await f.call('POST', { ...fake, id:'second' });
  const list = await f.call('GET');
  const removed = await f.call('DELETE', null, '/second');
  for (const response of [post, list, removed]) {
    assert.equal(response.status, 200);
    assertPublic(response.data);
  }
  assert.equal(post.data.binding.id, 'second');
  assert.equal(removed.data.bindings[0].callbackUrl, fake.callbackUrl);
  assert.equal(f.rows()[0].secretSign, fake.secretSign);
});

test('editing a returned view retains omitted settings and clears only explicit blanks', async () => {
  const f = studio([{ ...fake, enabled:false, autoReply:false }]);
  const [view] = (await f.call('GET')).data.bindings;
  await f.call('POST', { ...view, botName:'Updated' });
  await f.call('POST', { id:fake.id, secretSign:'', verificationToken:'  ' });
  const [row] = f.rows();
  assert.equal(row.botName, 'Updated');
  assert.equal(row.platform, fake.platform);
  assert.equal(row.enabled, false);
  assert.equal(row.autoReply, false);
  assert.equal(row.webhookUrl, fake.webhookUrl);
  assert.equal(row.appId, fake.appId);
  assert.equal(row.secretSign, '');
  assert.equal(row.verificationToken, '');
  await f.call('POST', {id:fake.id, webhookUrl:'', appId:''});
  for (const key of privateKeys) assert.equal(f.rows()[0][key], '');
});

test('updating a private field never exposes it or drops hidden bindings or saves discovered channels', async () => {
  const f=studio([fake,{...fake,id:'hidden',agentId:'other'}],[{id:'catalog',type:'wecom'}]);
  const response=await f.call('POST',{id:fake.id,secretSign:'PRIVATE-REPLACED'});
  assert.equal(response.status,200);
  assert.equal(f.rows()[0].secretSign,'PRIVATE-REPLACED');
  assertPublic(response.data);
  assert.deepEqual(f.rows().map(row=>row.id),['fixture','hidden']);
  await f.call('DELETE',null,'/fixture');
  assert.deepEqual(f.rows().map(row=>row.id),['hidden']);
});

test('malformed updates cannot echo values or change stored credentials', async () => {
  const f=studio();
  const response=await f.call('POST',{id:fake.id,verificationToken:{value:'PRIVATE-NOT-TEXT'}});
  assert.equal(response.status,400);
  assertPublic(response.data);
  const invalid=await f.call('POST',new SyntaxError('PRIVATE-BAD-JSON'));
  assert.equal(invalid.status,400);
  assertPublic(invalid.data);
  assert.deepEqual(f.rows(),[fake]);
});

test('non-list storage cannot be overwritten by a new record or deletion', async () => {
  const previous = { unknown: 'PRIVATE-LEGACY' };
  const f = studio(previous);
  for (const result of [
    await f.call('POST', fake),
    await f.call('DELETE', null, '/fixture'),
  ]) {
    assert.ok(result.status >= 400);
    assertPublic(result.data);
    assert.deepEqual(f.rows(), previous);
  }
});

test('a client edit round trip preserves omitted configuration and puts changes only in the POST body', async () => {
  const service = studio();
  const local = browser(null, async init => {
    if (init) {
      assert.equal(init.method, 'POST');
      assert.equal(init.redirect, 'error');
    }
    const response = await service.call(init?.method || 'GET', init && JSON.parse(init.body));
    return { ok: response.status === 200, json: async () => response.data };
  });
  const [row] = await local.client.listBotBindings();
  assertPublic(row);
  const [updated] = await local.client.saveBotBinding({ ...row, botName: 'Renamed' });
  assert.equal(updated.botName, 'Renamed');
  for (const key of privateKeys) assert.equal(service.rows()[0][key], fake[key]);
  const result = await local.client.saveBotBinding({
    ...updated, webhookUrl: '', secretSign: 'PRIVATE-NEW',
  });
  assert.equal(service.rows()[0].webhookUrl, '');
  assert.equal(service.rows()[0].secretSign, 'PRIVATE-NEW');
  assert.equal(service.rows()[0].verificationToken, fake.verificationToken);
  assertPublic(result);
  assertPublic(local.cache());
});

test('ambiguous binding IDs are never used to reattach private settings', async () => {
  const f = studio([fake, { ...fake, appId: 'PRIVATE-OTHER' }]);
  const response = await f.call('POST', { id: fake.id, botName: 'Renamed' });
  assert.equal(response.status, 400);
  assertPublic(response.data);
  assert.ok(f.rows().every(row => row.botName === fake.botName));
});

test('legacy and native results are sanitized before display and cache writes', async () => {
  const f=browser(JSON.stringify([fake]),async () => ({ok:true,json:async()=>({bindings:[fake]})}));
  assertPublic(f.client.readLocalBotBindings());
  assertPublic(f.cache());
  for (const result of [
    await f.client.listBotBindings([{...fake,id:'native'}]),
    await f.client.saveBotBinding(fake),
    await f.client.deleteBotBinding('other'),
  ]) assertPublic(result);
  assertPublic(f.cache());
  assert.equal(JSON.parse(f.cache())[0].id,fake.id);
});

test('malformed legacy data and quota errors cannot strand the old cache', () => {
  for (const raw of ['{PRIVATE-BROKEN', '{"key":"PRIVATE-OLD"}',JSON.stringify([fake])]) {
    const f=browser(raw);
    f.storage.setItem=()=>{throw new Error('Quota');};
    assertPublic(f.client.readLocalBotBindings());
    assert.equal(f.cache(),null);
  }
});

test('offline metadata still works but saving private configuration never silently succeeds', async () => {
  const f=browser(null);
  const [row]=await f.client.saveBotBinding({agentId:'voxy-lead',platform:'wecom',botName:'Example'});
  assert.equal(row.lastStatus,'local_only');
  await assert.rejects(f.client.saveBotBinding(fake));
  await assert.rejects(f.client.saveBotBinding({id:fake.id,webhookUrl:''}));
  assertPublic(f.cache());
  assert.equal(JSON.parse(f.cache()).length,1);
  const legacy=browser(JSON.stringify([fake]));
  await assert.rejects(legacy.client.saveBotBinding(fake));
  assertPublic(legacy.cache());
});

test('untrusted and credential-bearing callback addresses are not public', () => {
  for (const callbackUrl of [
    fake.webhookUrl, fake.callbackUrl+'?key=PRIVATE-KEY', fake.callbackUrl+'#PRIVATE-FRAGMENT',
    'http://PRIVATE-USER@localhost/api/bot-bindings/fixture/wecom/webhook',
    'https://private.invalid/PRIVATE-PATH', 'not a URL',
  ]) assert.equal(publicBotBinding({...fake,callbackUrl}).callbackUrl,'');
  const callbackUrl = 'http://127.0.0.1:7474/api/v1/channels/fixture/ingress';
  assert.equal(publicBotBinding({...fake,callbackUrl}).callbackUrl,callbackUrl);
});

test('legacy delivery diagnostics cannot copy a private address into the display cache', () => {
  const row = { ...fake, lastStatus: 'Request failed at ' + fake.webhookUrl };
  const local = browser(JSON.stringify([row]));
  assertPublic(local.client.readLocalBotBindings());
  assertPublic(local.cache());
  assert.equal(publicBotBinding(row).lastStatus, null);
  assert.equal(publicBotBinding({ ...fake, lastStatus: 'feed_dispatched' }).lastStatus, 'feed_dispatched');
});

test('native command and JS views expose the same allowlist, keeping private disk serialization separate', () => {
  const rust = source('src-tauri/src/feed_engine.rs');
  const commands = between(rust, 'fn bot_binding_views(', 'pub async fn dispatch_feed_to_channels(');
  const keys = Array.from(commands.matchAll(/"([a-zA-Z]+)": (?:row\.[a-z_]+|callback)/g), m => m[1]);
  assert.deepEqual(keys.sort(), Object.keys(publicBotBinding(fake)).sort());
  assert.match(commands, /bot_binding_views\(load_bot_bindings_local\(\)\)/);
  assert.match(commands, /upsert_bot_binding_local\(&binding\)\.map\(bot_binding_views\)/);
  assert.match(commands, /delete_bot_binding_local\(binding_id\.trim\(\)\)\.map\(bot_binding_views\)/);
});
