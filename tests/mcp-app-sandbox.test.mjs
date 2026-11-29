
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../src-tauri/src/mcp_sandbox.html', import.meta.url), 'utf8')
  .match(/<script>([\s\S]*?)<\/script>/)[1];

function sandbox(hostOrigin = 'http://tauri.localhost') {
  const toHost = [];
  const toApp = [];
  const host = { postMessage: (value, origin) => toHost.push({ value, origin }) };
  const inner = { srcdoc: '', contentWindow: { postMessage: (value, origin) => toApp.push({ value, origin }) } };
  const listeners = new Map();
  const window = { parent: host, addEventListener: (name, handle) => listeners.set(name, handle) };
  runInNewContext(source, {
    window,
    document: { querySelector: () => inner },
    location: { origin: 'http://127.0.0.1:30000', hash: '#' + encodeURIComponent(hostOrigin) },
  });
  return { host, inner, toHost, toApp, dispatch: (event) => listeners.get('message')?.(event) };
}

test('MCP Apps sandbox loads one scoped resource and relays only between pinned frames', () => {
  const hostOrigin = 'http://tauri.localhost';
  const { host, inner, toHost, toApp, dispatch } = sandbox(hostOrigin);
  assert.equal(toHost[0].origin, hostOrigin);
  assert.equal(toHost[0].value.method, 'ui/notifications/sandbox-proxy-ready');

  const data = { jsonrpc: '2.0', method: 'ui/notifications/sandbox-resource-ready', params: { html: '<p>Fixture</p>' } };
  dispatch({ source: {}, origin: hostOrigin, data });
  dispatch({ source: host, origin: 'https://example.com', data });
  assert.equal(inner.srcdoc, '');

  dispatch({ source: host, origin: hostOrigin, data });
  assert.match(inner.srcdoc, /connect-src 'none'/);
  assert.match(inner.srcdoc, /<p>Fixture<\/p>/);
  dispatch({ source: host, origin: hostOrigin, data: { ...data, params: { html: '<p>Replacement</p>' } } });
  assert.doesNotMatch(inner.srcdoc, /Replacement/);

  const call = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'fixture' } };
  dispatch({ source: {}, origin: 'null', data: call });
  dispatch({ source: inner.contentWindow, origin: 'https://example.com', data: call });
  dispatch({ source: inner.contentWindow, origin: 'null', data });
  assert.equal(toHost.length, 1);

  dispatch({ source: inner.contentWindow, origin: 'null', data: call });
  assert.deepEqual(toHost.at(-1), { value: call, origin: hostOrigin });
  const result = { jsonrpc: '2.0', id: 1, result: { content: [] } };
  dispatch({ source: host, origin: hostOrigin, data: result });
  assert.deepEqual(toApp, [{ value: result, origin: '*' }]);
});

test('the MCP Apps proxy ignores an unapproved embedding origin', () => {
  const { toHost } = sandbox('https://example.com');
  assert.equal(toHost.length, 0);
});
