import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { blenderReference, blenderSceneHost, dedupeDccEndpoints } from '../scripts/lib/blender-outliner.mjs';
import { blenderSelectionProgram } from '../scripts/lib/blender-legacy-scene.mjs';
import { matchesSceneInstance } from '../src/lib/sceneOutliner.ts';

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
  'blenderOutlinerTools',
  'blenderTools',
  'blenderSelectionProgram',
  'blenderScriptSelection',
  'runBlenderPythonSmart',
  'selectBlenderRow',
  'mcpJsonRpc',
  'readJsonBody',
  'appendTraceLog',
  `let __discoverDccSources = discoverDccSources;
${helperNames.map((name) => extractFunction(name)).join('\n\n')}
${extractFunction('executeDccDeepLink')}
return { ${helperNames.join(', ')}, executeDccDeepLink, setDiscoverSources: (fn) => { __discoverDccSources = fn; } };`,
)(
  blenderReference,
  blenderSceneHost,
  dedupeDccEndpoints,
  () => discoverSourcesImpl(),
  async () => [],
  async () => [],
  blenderSelectionProgram,
  (reply, target) => ({ ok: true, dcc: 'blender', selected: [target], detail: target, _code: reply }),
  async (endpointUrl, py) => ({ endpointUrl, py }),
  async () => ({ ok: true, dcc: 'blender', selected: ['Cube'], detail: 'Cube' }),
  async () => ({}),
  async () => ({}),
  () => {},
);

const {
  parseDccDeepLinkInput,
  normalizeDccEndpointAddress,
  normalizeDccScopeToken,
  resolveScopedDccInstances,
  appendInstanceScopeToUri,
  resolveBlenderDeepLinkInstance,
  resolveUniqueDccInstance,
  executeDccDeepLink,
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

test('duplicate instance parameters are rejected without a typed scope or ref', () => {
  assert.throws(
    () => parseDccDeepLinkInput({ uri: 'dcc://maya/select/Cube?instance=left&instance=right' }),
    /Invalid Blender scene reference/,
  );
  assert.throws(
    () => parseDccDeepLinkInput({ uri: 'dcc://blender/select/Cube?instance=left&id=right' }),
    /Invalid Blender scene reference/,
  );
  assert.equal(
    parseDccDeepLinkInput({ uri: 'dcc://maya/select/Cube?instance=left' }).instanceScope,
    'left',
  );
});

test('resolveUniqueDccInstance never returns an empty endpoint and matches GUI-window scopes', async () => {
  const mayaEndpoint = {
    id: 'maya-127-0-0-1-54358', name: 'Maya', dcc_app: 'maya',
    host: '127.0.0.1', port: 54358, endpoint_url: 'http://127.0.0.1:54358/mcp', online: true,
  };
  const mayaGui = {
    id: 'maya-pid-4242', name: 'Maya (pid 4242)', dcc_app: 'maya',
    endpoint_url: '', online: true,
  };
  const blankEndpoint = {
    id: 'maya-unknown', name: 'Maya', dcc_app: 'maya', endpoint_url: '', online: true,
  };
  discoverSourcesImpl = async () => ({
    visible: [mayaGui],
    endpoints: [{ ...mayaEndpoint, pid: 4242 }, blankEndpoint],
  });
  try {
    const unscoped = await resolveUniqueDccInstance({ dcc: 'maya', scope: null });
    assert.equal(unscoped.ok, true);
    assert.equal(unscoped.instance.endpoint_url, mayaEndpoint.endpoint_url);

    const scoped = await resolveUniqueDccInstance({ dcc: 'maya', scope: 'maya-pid-4242' });
    assert.equal(scoped.ok, true);
    assert.equal(scoped.instance.endpoint_url, mayaEndpoint.endpoint_url);

    const unknown = await resolveUniqueDccInstance({ dcc: 'maya', scope: 'maya-unknown' });
    assert.equal(unknown.ok, false);
    assert.equal(unknown.code, 'invalid_scope');
  } finally {
    discoverSourcesImpl = async () => ({ visible: [], endpoints: [] });
  }
});

test('dedupeDccEndpoints keeps distinct instances and merges equivalent local addresses', () => {
  const rows = [
    { id: 'a', dcc_app: 'maya', endpoint_url: 'http://127.0.0.1:54358/mcp' },
    { id: 'a-dup', dcc_app: 'maya', endpoint_url: 'http://127.0.0.1:54358/mcp/' },
    { id: 'b', dcc_app: 'maya', endpoint_url: 'http://127.0.0.1:54359/mcp' },
    { id: 'gui', dcc_app: 'maya', endpoint_url: '' },
  ];
  assert.deepEqual(dedupeDccEndpoints(rows).map((row) => row.id), ['a', 'b', 'gui']);
});

test('Blender selection passes frame=false through to the generated Python program', async () => {
  discoverSourcesImpl = async () => ({ visible: [blenderA], endpoints: [blenderA] });
  try {
    const res = await executeDccDeepLink({
      uri: 'dcc://blender/select/Cube?instance=blender-127-0-0-1-9876&frame=false',
    });
    assert.equal(res.ok, true);
    assert.equal(res.instance, blenderA.id);
    assert.equal(res._code.endpointUrl, blenderA.endpoint_url);
    assert.match(res._code.py, /if False and obj\.type == 'MESH':/);
    assert.match(res._code.py, /bpy\.ops\.view3d\.view_selected/);

    const framed = await executeDccDeepLink({
      uri: 'dcc://blender/select/Cube?instance=blender-127-0-0-1-9876',
    });
    assert.match(framed._code.py, /if True and obj\.type == 'MESH':/);
  } finally {
    discoverSourcesImpl = async () => ({ visible: [], endpoints: [] });
  }
});

test('matchesSceneInstance binds objects to their owning instance', () => {
  const left = {
    id: 'left', dccApp: 'maya', name: 'Left', online: true, version: '', scene: '',
    protocol: 'mcp', port: '1010', nodes: [], loadedSkills: [], pid: 10,
  };
  const right = { ...left, id: 'right', pid: 11 };
  assert.equal(matchesSceneInstance(left, 'left'), true);
  assert.equal(matchesSceneInstance(left, 'right'), false);
  assert.equal(matchesSceneInstance(right, 'right'), true);
});
