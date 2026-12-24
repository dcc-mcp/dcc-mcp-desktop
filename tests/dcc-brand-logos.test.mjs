import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);

const reactExternalPlugin = {
  name: 'react-external',
  setup(builder) {
    builder.onResolve({ filter: /^react(?:\/jsx-runtime)?$/ }, (args) => ({
      path: pathToFileURL(require.resolve(args.path)).href,
      external: true,
    }));
  },
};

async function loadBrandLogoModule() {
  const result = await build({
    entryPoints: ['src/components/DccBrandLogo.tsx'],
    bundle: true,
    platform: 'node',
    format: 'esm',
    write: false,
    plugins: [reactExternalPlugin],
    logLevel: 'silent',
  });
  const src = result.outputFiles[0].text;
  return import(`data:text/javascript;base64,${Buffer.from(src).toString('base64')}`);
}

test('every entry in DCC_OFFICIAL_LOGO_MAP resolves to an existing crisp asset with valid SVG viewBox', async () => {
  const mod = await loadBrandLogoModule();
  const entries = Object.entries(mod.DCC_OFFICIAL_LOGO_MAP);
  assert.ok(entries.length >= 30, `expected >= 30 official DCC logos, found ${entries.length}`);

  for (const [dccId, meta] of entries) {
    const rel = meta.src.replace(/^\//, '');
    const abs = path.resolve('public', rel);
    assert.ok(fs.existsSync(abs), `missing logo asset for ${dccId}: ${abs}`);
    const stat = fs.statSync(abs);
    assert.ok(stat.size > 200, `empty or truncated logo asset for ${dccId}: ${abs}`);
    if (abs.endsWith('.svg')) {
      const svgText = fs.readFileSync(abs, 'utf8');
      assert.match(svgText, /<svg\b/i, `invalid SVG root in ${abs}`);
      assert.match(svgText, /viewBox="/i, `missing viewBox attribute in ${abs}`);
    }
  }
});

test('normalizeDccKey normalizes Maya, Blender, 3ds Max, Houdini, Unreal, Krita, and Adobe targets', async () => {
  const { normalizeDccKey } = await loadBrandLogoModule();
  assert.equal(normalizeDccKey('@Maya 2026'), 'maya');
  assert.equal(normalizeDccKey('@Blender 5.1'), 'blender');
  assert.equal(normalizeDccKey('Autodesk 3ds Max 2024'), '3dsmax');
  assert.equal(normalizeDccKey('SideFX Houdini 21.0'), 'houdini');
  assert.equal(normalizeDccKey('UE5'), 'unreal');
  assert.equal(normalizeDccKey('@dcc-target:krita'), 'krita');
  assert.equal(normalizeDccKey('Substance 3D Painter'), 'substance-painter');
  assert.equal(normalizeDccKey('Substance 3D Designer'), 'substance-designer');
});
