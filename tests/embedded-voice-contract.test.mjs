import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rustRoot = path.join(root, 'src-tauri/src/embedded_assistant');
const previewPath = path.join(rustRoot, 'preview.rs');
const recordingId = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';

async function loadPreviewMount() {
  const source = await readFile(previewPath, 'utf8');
  const match = source.match(/const MOUNT: &str = r#"([\s\S]*?)"#;/);
  assert.ok(match, 'preview.rs must expose the inline MOUNT script');
  // The checked-in mount is an ES module import. Keep the actual body verbatim
  // and replace only the import/export boundary so it can run in this harness.
  const body = match[1]
    .replace(/^\s*import \{ mountHostAssistant \} from '\.\/host\.js';\s*$/m, '')
    .replace(/\bmountHostAssistant\b/g, 'globalThis.__mountHostAssistant');
  return { source, body };
}

async function mountContract(t, read) {
  const { source, body } = await loadPreviewMount();
  const dispatched = [];
  const requests = [];
  let dictationTransport;
  let mountOptions;

  const document = {
    getElementById(id) {
      if (id === 'root') return { dataset: { instanceId: 'instance-1', surface: 'maya' } };
      return { textContent: '', hidden: true, disabled: false, addEventListener() {} };
    },
  };
  const globalThisRef = globalThis;
  const priorMount = globalThisRef.__mountHostAssistant;
  const priorFetch = globalThisRef.fetch;
  globalThisRef.__mountHostAssistant = (root, instanceId, transport, options) => {
    mountOptions = options;
    dictationTransport = transport.dictation;
    assert.equal(instanceId, 'instance-1');
    return () => {};
  };
  globalThisRef.fetch = async (pathname, init) => {
    const payload = JSON.parse(init.body);
    requests.push({ pathname, payload, init });
    if (pathname === '/connect') return { ok: true, json: async () => ({}) };
    if (pathname === '/read') return { ok: true, json: async () => read() };
    if (pathname === '/dispatch') {
      dispatched.push(payload);
      return { ok: true, json: async () => ({}) };
    }
    throw new Error(`unexpected request ${pathname}`);
  };
  t.after(() => {
    globalThisRef.__mountHostAssistant = priorMount;
    globalThisRef.fetch = priorFetch;
  });

  const fakeWindow = { addEventListener() {} };
  const fn = new Function('document', 'globalThis', 'window', 'console', body);
  fn(document, globalThisRef, fakeWindow, console);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(mountOptions.surface, 'maya');
  assert.equal(typeof dictationTransport, 'function');
  return { source, requests, dispatched, dictationTransport };
}

test('preview mount routes real dictation intents through the native broker without a raw command path', async t => {
  const { requests, dispatched, dictationTransport } = await mountContract(t, () => ({
    connected: true,
    sessionId: 'session-1',
    dictation: { supported: true, languages: ['zh-CN', 'en-US'] },
    canSend: true,
  }));
  await dictationTransport({
    type: 'dictation',
    action: 'start',
    sessionId: 'session-1',
    recordingId,
    language: 'zh-CN',
  });
  assert.deepEqual(dispatched.at(-1), {
    type: 'dictation',
    action: 'start',
    sessionId: 'session-1',
    recordingId,
    language: 'zh-CN',
  });
  const dispatch = requests.find(request => request.pathname === '/dispatch');
  assert.equal(dispatch.init.headers['X-DCC-Assistant-Preview'], '1');
  assert.equal(dispatched.some(intent => 'command' in intent || 'code' in intent), false);
});

test('the audio-only entry point rejects non-voice intents', async t => {
  const {dictationTransport, dispatched} = await mountContract(t, () => ({}));
  for (const type of ['send','chooseWorkspace','createSession','openSession']) {
    await assert.rejects(dictationTransport({type}), /Invalid dictation request/);
  }
  assert.equal(dispatched.length, 0);
});

test('finish and cancel remain addressed to the selected recording', async t => {
  const {dictationTransport, dispatched} = await mountContract(t, () => ({}));
  for (const action of ['read','finish','cancel']) {
    const request = {type:'dictation',action,sessionId:'session-1',recordingId};
    await dictationTransport(request);
    assert.deepEqual(dispatched.at(-1),request);
  }
  assert.equal(dispatched.some(command => command.type === 'send'), false);
});
