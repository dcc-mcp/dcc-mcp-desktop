import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bridgeSource = fs.readFileSync(
  path.join(root, 'scripts', 'dcc-buddy-live-bridge.mjs'),
  'utf8',
);

function loadBridgeHelpers(names) {
  const helperSources = names
    .map((name) => {
      const start = bridgeSource.indexOf(`function ${name}(`);
      assert.ok(start >= 0, `Missing helper ${name}`);
      let depth = 0;
      let started = false;
      for (let i = start; i < bridgeSource.length; i += 1) {
        if (bridgeSource[i] === '{') {
          depth += 1;
          started = true;
        } else if (bridgeSource[i] === '}') {
          depth -= 1;
          if (started && depth === 0) {
            return bridgeSource.slice(start, i + 1);
          }
        }
      }
      throw new Error(`Unterminated helper ${name}`);
    })
    .join('\n\n');
  return new Function(`blenderReference = () => ({});\n${helperSources}\nreturn { ${names.join(', ')} };`)();
}

const {
  parseDccDeepLinkInput,
  normalizeDccEndpointAddress,
  normalizeDccScopeToken,
  resolveScopedDccInstances,
  appendInstanceScopeToUri,
} = loadBridgeHelpers([
  'parseDccDeepLinkInput',
  'normalizeDccEndpointAddress',
  'normalizeDccScopeToken',
  'resolveScopedDccInstances',
  'appendInstanceScopeToUri',
]);

test('scoped dcc:// links parse and preserve the instance query parameter', () => {
  const parsed = parseDccDeepLinkInput({
    uri: 'dcc://blender/select/Cube?instance=blender-b&frame=false',
  });
  assert.equal(parsed.dcc, 'blender');
  assert.equal(parsed.target, 'Cube');
  assert.equal(parsed.scope, 'blender-b');
  assert.equal(parsed.frame, false);
  assert.equal(parsed.focusWindow, true);

  const params = parseDccDeepLinkInput({ dcc: 'blender', target: 'Sphere', instance: 'blender-a' });
  assert.equal(params.scope, 'blender-a');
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
  assert.equal(normalizeDccScopeToken('Blender-01'), 'blender-01');
});

test('instance scope resolves one unique discovered instance', () => {
  const instances = [
    { id: 'native-blender-a', endpoint_url: 'http://127.0.0.1:9876/mcp' },
    { id: 'bridge-blender-b', endpoint_url: 'http://127.0.0.1:9877/mcp' },
  ];
  assert.equal(resolveScopedDccInstances(instances, 'blender-a').length, 1);
  assert.equal(resolveScopedDccInstances(instances, 'BLENDER_A').length, 1);
  assert.deepEqual(resolveScopedDccInstances(instances, 'missing'), []);
  assert.equal(appendInstanceScopeToUri('dcc://blender/select/Cube', instances[0]), 'dcc://blender/select/Cube?instance=native-blender-a');
});

test('client passes instance scope and store preserves the view on failed scene refresh', async () => {
  const calls = [];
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
});
