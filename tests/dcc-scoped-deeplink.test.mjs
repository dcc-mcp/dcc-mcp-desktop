import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { blenderReference } from '../scripts/lib/blender-outliner.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bridgeSource = fs.readFileSync(
  path.join(root, 'scripts', 'dcc-buddy-live-bridge.mjs'),
  'utf8',
);

function extractFunction(name) {
  const lines = bridgeSource.split(/\r?\n/);
  const startLine = lines.findIndex((line) => /^function |^async function /.test(line)
    && line.includes(`${name}(`));
  assert.ok(startLine >= 0, `Missing helper ${name}`);
  let depth = 0;
  let started = false;
  const body = [];
  for (let i = startLine; i < lines.length; i += 1) {
    const line = lines[i];
    body.push(line);
    for (const char of line) {
      if (char === '{') { depth += 1; started = true; }
      else if (char === '}') { depth -= 1; }
    }
    if (started && depth === 0) return body.join('\n');
  }
  throw new Error(`Unterminated helper ${name}`);
}

const helperNames = [
  'parseDccDeepLinkInput',
  'normalizeDccEndpointAddress',
  'normalizeDccScopeToken',
  'instanceScopeCandidates',
  'resolveScopedDccInstances',
  'appendInstanceScopeToUri',
  'resolveGuiWindowEndpoint',
  'resolveBlenderDeepLinkInstance',
  'resolveUniqueDccInstance',
];

let discoverSourcesImpl = async () => ({ visible: [], endpoints: [] });
const bridge = new Function(
  'blenderReference',
  'blenderSceneHost',
  'dedupeDccEndpoints',
  'discoverDccSources',
  `${helperNames.map((name) => extractFunction(name)).join('\n\n')}
return { ${helperNames.join(', ')} };`,
)(
  blenderReference,
  (rows, instanceId) => {
    const live = rows.filter((row) => row.dcc_app === 'blender' && row.online === true
      && typeof row.id === 'string' && row.id.trim()
      && typeof row.endpoint_url === 'string' && row.endpoint_url.trim());
    const matches = instanceId == null ? live : live.filter((row) => row.id === instanceId);
    if (!matches.length && instanceId == null) return null;
    if (matches.length !== 1) throw new Error('Select a unique registered Blender instance');
    return matches[0];
  },
  (rows) => {
    const seen = new Set();
    return (rows || []).filter((row) => {
      if (!row?.endpoint_url) return true;
      const key = `${row.dcc_app}\0${row.endpoint_url.replace(/\/+$/, '')}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  },
  () => discoverSourcesImpl(),
);

const {
  parseDccDeepLinkInput,
  normalizeDccEndpointAddress,
  normalizeDccScopeToken,
  resolveScopedDccInstances,
  appendInstanceScopeToUri,
  resolveBlenderDeepLinkInstance,
  resolveUniqueDccInstance,
} = bridge;

const blenderA = {
  id: 'blender-127-0-0-1-9876', name: 'Blender A', dcc_app: 'blender',
  endpoint_url: 'http://127.0.0.1:9876/mcp', online: true,
};
const blenderB = {
  id: 'blender-127-0-0-1-9877', name: 'Blender B', dcc_app: 'blender',
  endpoint_url: 'http://127.0.0.1:9877/mcp', online: true,
};

test('scoped dcc:// links parse with real Blender reference validation', () => {
  const parsed = parseDccDeepLinkInput({
    uri: 'dcc://blender/select/Cube?instance=blender-127-0-0-1-9876&frame=false',
  });
  assert.equal(parsed.dcc, 'blender');
  assert.equal(parsed.target, 'Cube');
  assert.equal(parsed.instanceScope, 'blender-127-0-0-1-9876');
  assert.equal(parsed.objectScope, null);
  assert.equal(parsed.frame, false);
  assert.equal(parsed.focusWindow, true);

  const ref = 'a'.repeat(64);
  const typed = parseDccDeepLinkInput({
    uri: `dcc://blender/select/Cube?instance=blender-127-0-0-1-9876&ref=${ref}`,
  });
  assert.deepEqual(typed, {
    dcc: 'blender', action: 'select', target: 'Cube',
    instanceId: 'blender-127-0-0-1-9876', ref,
    instanceScope: 'blender-127-0-0-1-9876', objectScope: null,
    scope: 'blender-127-0-0-1-9876', frame: true, focusWindow: true,
  });
  assert.throws(
    () => parseDccDeepLinkInput({ uri: `dcc://blender/select/Cube?instance=blender-b&scope=${ref}&ref=${ref}` }),
    /Invalid Blender scene reference/,
  );
  assert.equal(
    parseDccDeepLinkInput({ dcc: 'blender', target: 'Sphere', instance: 'blender-b' }).instanceScope,
    'blender-b',
  );
});

test('normalized endpoint addresses deduplicate native and bridge rows', () => {
  assert.equal(
    normalizeDccEndpointAddress('http://localhost:9876/mcp', 'localhost', 9876),
    normalizeDccEndpointAddress('http://127.0.0.1:9876/mcp', '127.0.0.1', 9876),
  );
  assert.notEqual(
    normalizeDccEndpointAddress('http://127.0.0.1:9876/mcp', '127.0.0.1', 9876),
    normalizeDccEndpointAddress('http://127.0.0.1:9877/mcp', '127.0.0.1', 9877),
  );
  assert.equal(normalizeDccEndpointAddress('', '', ''), '');
  assert.equal(normalizeDccScopeToken('Blender-01'), 'blender-01');
});

test('instance scope resolves one unique discovered instance', () => {
  const instances = [blenderA, blenderB];
  assert.equal(resolveScopedDccInstances(instances, 'blender-127-0-0-1-9876').length, 1);
  assert.equal(resolveScopedDccInstances(instances, 'BLENDER_127_0_0_1_9876').length, 1);
  assert.deepEqual(resolveScopedDccInstances(instances, 'missing'), []);
  assert.equal(
    appendInstanceScopeToUri('dcc://blender/select/Cube', blenderA),
    'dcc://blender/select/Cube?instance=blender-127-0-0-1-9876',
  );
});

test('Blender deep-link resolution filters by app and returns structured scope errors', async () => {
  const endpoints = [
    { ...blenderA, endpoint_url: 'http://localhost:9876/mcp' },
    { ...blenderB, endpoint_url: 'http://127.0.0.1:9877/mcp' },
    { id: 'maya-main', dcc_app: 'maya', endpoint_url: 'http://127.0.0.1:9876/mcp', online: true },
  ];
  const onlyBlender = await resolveBlenderDeepLinkInstance([blenderA], null);
  assert.equal(onlyBlender.ok, true);
  assert.equal(onlyBlender.instance.id, blenderA.id);

  const scoped = await resolveBlenderDeepLinkInstance(endpoints, 'blender-127-0-0-1-9877');
  assert.equal(scoped.ok, true);
  assert.equal(scoped.instance.id, blenderB.id);

  const missing = await resolveBlenderDeepLinkInstance(endpoints, 'unknown');
  assert.equal(missing.ok, false);
  assert.equal(missing.code, 'invalid_scope');

  const ambiguous = await resolveBlenderDeepLinkInstance(endpoints, null);
  assert.equal(ambiguous.ok, false);
  assert.equal(ambiguous.code, 'ambiguous_instance');
});

test('scene instance resolution uses endpoints and links GUI-only visible rows', async () => {
  const visibleOnly = {
    id: 'blender-pid-42', name: 'Blender (pid 42)', dcc_app: 'blender', online: true, endpoint_url: '',
  };
  discoverSourcesImpl = async () => ({
    visible: [{ ...visibleOnly, endpoint_url: blenderA.endpoint_url }],
    endpoints: [blenderA],
  });
  try {
    const resolved = await resolveUniqueDccInstance({ dcc: 'blender', scope: null });
    assert.equal(resolved.ok, true);
    assert.equal(resolved.instance.id, blenderA.id);

    const scopedToGui = await resolveUniqueDccInstance({ dcc: 'blender', scope: visibleOnly.id });
    assert.equal(scopedToGui.ok, true);
    assert.equal(scopedToGui.instance.endpoint_url, blenderA.endpoint_url);

    const invalid = await resolveUniqueDccInstance({ dcc: 'blender', scope: 'missing' });
    assert.equal(invalid.ok, false);
    assert.equal(invalid.code, 'invalid_scope');
  } finally {
    discoverSourcesImpl = async () => ({ visible: [], endpoints: [] });
  }
});

test('client and store preserve the live view on failed scope and never rebind chat target', async () => {
  const calls = [];
  const previousFetch = globalThis.fetch;
  globalThis.localStorage = { getItem: () => null, setItem: () => {} };
  globalThis.window = {
    location: { protocol: 'http:', hostname: '127.0.0.1', port: '1420', origin: 'http://127.0.0.1:1420', search: '', pathname: '/' },
    setTimeout: () => 0,
  };

  const bundle = await build({
    entryPoints: [path.join(root, 'src', 'api', 'cuemeshClient.ts')],
    bundle: true,
    platform: 'node',
    format: 'esm',
    write: false,
    logLevel: 'silent',
  });
  const { CueMeshClient } = await import(
    `data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`
  );

  const client = new CueMeshClient('http://127.0.0.1:7474', 'http://127.0.0.1:17475');
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return new Response(
      JSON.stringify({
        ok: false,
        dcc: 'blender',
        objects: [],
        error: 'Multiple blender instances are online; specify one via ?instance=<id>',
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  };

  try {
    const refreshed = await client.refreshDccScene('blender', 'blender-b');
    assert.equal(refreshed.ok, false);
    assert.match(calls[0].url, /\/api\/dcc\/refresh-scene$/);
    assert.equal(JSON.parse(calls[0].init.body).instance, 'blender-b');

    await client.executeDccDeepLink({
      uri: 'dcc://blender/select/Cube?instance=blender-b',
      focusWindow: true,
    });
    assert.equal(JSON.parse(calls[1].init.body).uri, 'dcc://blender/select/Cube?instance=blender-b');

    const items = await client.listDccSceneObjects('blender', 'blender-b');
    assert.deepEqual(items, []);
    assert.match(calls[2].url, /instance=blender-b/);
  } finally {
    globalThis.fetch = previousFetch;
  }
});
