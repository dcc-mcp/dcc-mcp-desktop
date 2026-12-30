import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

// Exercise the shipped mount without opening a WebView, a socket or an audio device.
async function mount(reject = false) {
  const source = await readFile(new URL('../src-tauri/src/embedded_assistant/preview.rs', import.meta.url), 'utf8');
  const script = source.match(/const MOUNT: &str = r#"([\s\S]*?)"#;/)?.[1];
  assert.ok(script);
  const requests = [];
  const root = { dataset: { instanceId: 'bound', surface: 'maya' } };
  let transport;
  vm.runInNewContext(script.replace(/^\s*import \{ mountHostAssistant \} from '\.\/host\.js';/m, ''), {
    document: { getElementById: id => id === 'root' ? root : { addEventListener() {} } },
    window: { addEventListener() {} },
    mountHostAssistant(element, id, api) {
      assert.equal(element, root);
      assert.equal(id, root.dataset.instanceId);
      transport = api;
      return () => {};
    },
    async fetch(path, init) {
      assert.equal(init.method, 'POST');
      assert.equal(init.headers['X-DCC-Assistant-Preview'], '1');
      requests.push({ path, body: JSON.parse(init.body) });
      if (path === '/connect') return { ok: true, json: async () => null };
      assert.equal(path, '/dispatch');
      return reject
        ? { ok: false, status: 409, json: async () => ({ error: 'Refresh this session.' }) }
        : { ok: true, json: async () => null };
    },
  });
  return { requests, transport };
}

test('the dedicated preview model transport only sends the selected conversation and comparison pair', async () => {
  const { requests, transport } = await mount();
  assert.equal(typeof transport.dictation, 'function');
  await transport.selectModel('s', 'hy-eval/hy4-flash', '@default', { pid: 999, global: true });
  assert.deepEqual(requests, [
    { path: '/connect', body: {} },
    { path: '/dispatch', body: {
      type: 'selectModel', sessionId: 's', modelId: 'hy-eval/hy4-flash', expectedModelId: '@default',
    } },
  ]);
  await assert.rejects(transport.dispatch(requests[1].body), /session model selector/);
  await assert.rejects(transport.dictation(requests[1].body), /Invalid dictation request/);
  assert.equal(requests.length, 2);
});

test('a stale comparison is surfaced once without automatic retry or a global fallback', async () => {
  const { requests, transport } = await mount(true);
  await assert.rejects(transport.selectModel('s', '@default', 'previous'), { status: 409 });
  assert.equal(requests.length, 2);
  assert.equal(requests[1].body.modelId, '@default');
});
