import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { build } from 'esbuild';
import React from 'react';
import { AGENT_DCC_CATALOG, exactDccKey, normalizeDccKey } from '@auroraview/agent-ui/icons-catalog';
import { DCC_ICON_CATALOG } from '@auroraview/icons/catalog';
import { renderToStaticMarkup } from 'react-dom/server';

async function loadModule(entryPoint) {
  const result = await build({
    entryPoints: [entryPoint],
    bundle: true,
    platform: 'node',
    format: 'esm',
    write: false,
    logLevel: 'silent',
    plugins: [
      {
        name: 'externalize-deps',
        setup(builder) {
          builder.onResolve({ filter: /^[^./]/ }, (args) => {
            if (args.kind === 'entry-point' || path.isAbsolute(args.path)) return null;
            return {
              path: import.meta.resolve(args.path),
              external: true,
            };
          });
        },
      },
    ],
  });
  return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);
}

test('config/dcc-catalog.json satisfies dcc-mcp.catalog/v1 contract and uniqueness invariants', () => {
  const catalog = JSON.parse(fs.readFileSync('config/dcc-catalog.json', 'utf8'));
  assert.equal(catalog.schema, 'dcc-mcp.catalog/v1');
  assert.ok(Array.isArray(catalog.products) && catalog.products.length >= 40);

  const seenIds = new Set();
  for (const product of catalog.products) {
    assert.ok(typeof product.id === 'string' && product.id.length > 0);
    assert.ok(!seenIds.has(product.id), `duplicate DCC catalog id: ${product.id}`);
    seenIds.add(product.id);
    assert.ok(typeof product.name === 'string' && product.name.length > 0);
    assert.ok(['3d', 'fx', 'engine', 'comp', 'pipeline'].includes(product.category));
    assert.ok(typeof product.protocol === 'string' && product.protocol.length > 0);
    if (product.logo?.src) {
      const assetPath = path.resolve('public', product.logo.src.replace(/^\//, ''));
      assert.ok(fs.existsSync(assetPath), `missing logo asset for ${product.id}: ${assetPath}`);
    }
  }
});

test('src/config/dccCatalog.ts normalizes aliases, legacy versioned IDs, and derives binding/origin lists', async () => {
  const mod = await loadModule('src/config/dccCatalog.ts');
  assert.deepEqual(AGENT_DCC_CATALOG, DCC_ICON_CATALOG, 'Both release packages must expose the same catalog');
  assert.equal(mod.exactDccKey, exactDccKey);
  assert.equal(mod.normalizeDccKey, normalizeDccKey);
  for (const product of mod.DCC_CATALOG.products) {
    const names = [product.id, product.name, product.shortName, product.adapter, product.bridgeSkill, ...product.aliases ?? []];
    for (const name of names.filter(Boolean)) assert.equal(exactDccKey(name), product.id, name);
  }
  assert.equal(mod.normalizeDccKey('cinema4d'), 'c4d');
  assert.equal(mod.normalizeDccKey('Cinema 4D 2025'), 'c4d');
  assert.equal(mod.normalizeDccKey('UE5'), 'unreal');
  assert.equal(mod.normalizeDccKey('unreal-5.4'), 'unreal');
  assert.equal(mod.normalizeDccKey('maya-2025'), 'maya');
  assert.equal(mod.normalizeDccKey('blender-4.2'), 'blender');
  assert.equal(mod.normalizeDccKey('zbrush-cua'), 'zbrush');
  assert.equal(mod.normalizeDccKey('substance3d_painter'), 'substance-painter');
  assert.equal(mod.normalizeDccKey('Substance 3D Designer'), 'substance-designer');
  // The native viewport reports compact IDs, while the gateway uses underscores.
  assert.equal(mod.normalizeDccKey('substance3dpainter'), 'substance-painter');
  assert.equal(mod.normalizeDccKey('substance3ddesigner'), 'substance-designer');
  assert.equal(mod.normalizeDccKey('substance3d_designer'), 'substance-designer');
  assert.equal(mod.normalizeDccKey('@dcc-target:gaea'), 'gaea');
  assert.equal(mod.normalizeDccKey('gaeaea'), 'gaea');
  assert.equal(mod.normalizeDccKey('QuadSpinner Gaea'), 'gaea');
  const adobe = mod.getOriginHostOptions(['substance3dpainter', 'substance3ddesigner']);
  assert.deepEqual(adobe.slice(0, 3).map(({ id }) => id), ['desktop', 'substance-painter', 'substance-designer']);
  assert.equal(mod.normalizeDccKey(''), 'dcc');

  const featured = mod.getFeaturedBindingTargets();
  assert.ok(featured.length >= 6);
  assert.ok(featured.some((item) => item.id === 'maya'));
  assert.ok(featured.some((item) => item.id === 'blender'));
  assert.ok(featured.some((item) => item.id === 'krita'));

  const origins = mod.getOriginHostOptions(['cinema4d', 'custom-hydra']);
  assert.equal(origins[0].id, 'desktop');
  assert.ok(origins.some((item) => item.id === 'c4d'));
  assert.ok(origins.some((item) => item.id === 'custom-hydra'));
});

test('a Designer reference cannot borrow a live Painter instance', async () => {
  const { resolveDccReferenceMeta } = await loadModule('src/components/DccBrandLogo.tsx');
  const paint = { id: 'paint', name: 'Paint', dccApp: 'substance3dpainter', scene: 'paint.spp' };
  const graph = { id: 'graph', name: 'Graph', dccApp: 'substance3ddesigner', scene: 'graph.sbs' };
  const target = '@dcc-target:substance3ddesigner';
  const offline = resolveDccReferenceMeta(target, [paint]);
  assert.equal(offline.dccId, 'substance-designer');
  assert.equal(offline.online, false);
  assert.equal(offline.scene, undefined);
  for (const instances of [[paint, graph], [graph, paint]]) {
    assert.equal(resolveDccReferenceMeta(target, instances).scene, graph.scene);
    assert.equal(resolveDccReferenceMeta('@dcc-target:substance3d_painter', instances).scene, paint.scene);
  }
});

test('regression guard: Rust dcc_bridges.rs and frontend files do not regress to hardcoded DCC logic', () => {
  const rustBridges = fs.readFileSync('src-tauri/src/provisioner/dcc_bridges.rs', 'utf8');
  assert.doesNotMatch(rustBridges, /const\s+(BLENDER_42|MAYA_2025|UNREAL_54)\b/);
  assert.doesNotMatch(rustBridges, /struct\s+DccCandidate\b/);
  assert.doesNotMatch(rustBridges, /eq_ignore_ascii_case\("blender"\)/);
  assert.match(rustBridges, /dcc_catalog::load_effective_catalog/);

  const workbenchStore = fs.readFileSync('src/stores/useWorkbenchStore.ts', 'utf8');
  assert.doesNotMatch(workbenchStore, /qs\.get\(['"]dcc['"]\)\s*\|\|\s*['"]maya['"]/);
  assert.match(workbenchStore, /resolveAgentHostSurface/);

  const memoryView = fs.readFileSync('src/windows/main/PersonalMemoryView.tsx', 'utf8');
  assert.doesNotMatch(memoryView, /P:\/tmp\/dcc-buddy-cuemesh/);
  assert.match(memoryView, /getOriginHostOptions/);

  const bindingCard = fs.readFileSync('src/windows/main/settings/DccMcpBindingCard.tsx', 'utf8');
  assert.match(bindingCard, /getFeaturedBindingTargets/);
  assert.doesNotMatch(bindingCard, /selected_dccs:\s*\['maya',\s*'blender',\s*'houdini'\]/);

  assert.equal(
    fs.existsSync('vendor/auroraview-agent-ui'),
    false,
    'obsolete vendor/auroraview-agent-ui snapshot must remain removed',
  );
  assert.equal(
    fs.existsSync('try-auroraview/auroraview-agent-ui'),
    false,
    'obsolete in-repository try-auroraview/auroraview-agent-ui mirror must remain removed',
  );

  const gatewayPrototype = fs.readFileSync('src/windows/main/GatewayCenterPrototype.tsx', 'utf8');
  assert.doesNotMatch(gatewayPrototype, /const\s+INITIAL_(DCC_INSTANCES|ECOSYSTEM_ITEMS|ARTIFACTS)\b/);
  assert.doesNotMatch(gatewayPrototype, /inst\.id\s*===\s*'(ue-01|blender-01)'/);
});

test('HubRoutingGraph renders neutral placeholders when idle instead of hardcoded Blender/Maya labels', async () => {
  const { HubRoutingGraph } = await loadModule('src/windows/tray/HubRoutingGraph.tsx');
  const idleHtml = renderToStaticMarkup(
    React.createElement(HubRoutingGraph, { state: 'connected', events: [] }),
  );
  assert.match(idleHtml, /等待 DCC 实例/);
  assert.match(idleHtml, /等待 Agent/);
  assert.doesNotMatch(idleHtml, /Blender 4\.2/);
  assert.doesNotMatch(idleHtml, /Maya 2025/);
});
