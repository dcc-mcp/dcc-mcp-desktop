// Private, offline handoff for authorized DCC Buddy clients. No vendor assets enter public SDK packages.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import studio from '@auroraview/icons/manifest.json' with { type: 'json' };
import { createAgentHostIconResolver } from '@auroraview/icons/host';
import { surfaceAliases, workspaceToolIcons } from './workspace-tool-icons.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = file => readFileSync(path.join(root, file));
const json = file => JSON.parse(read(file));
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const slug = id => id.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();

function studioSvg(icon) {
  const bytes = readFileSync(new URL(import.meta.resolve('@auroraview/icons/' + icon.svgPath)));
  assert.equal(sha256(bytes), icon.sha256, 'Shared icon drift: ' + icon.id);
  return bytes;
}

function monogramTile({ monogram, bg, fg }) {
  assert.match(bg, /^#[a-f0-9]{6}$/i);
  assert.match(fg, /^#[a-f0-9]{6}$/i);
  assert.match(monogram, /^[a-z0-9]{1,4}$/i);
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="32" height="32">` +
    `<rect width="32" height="32" rx="7" fill="${bg}"/>` +
    `<text x="16" y="21" text-anchor="middle" font-family="monospace" font-weight="bold" font-size="15" fill="${fg}">${monogram}</text></svg>\n`);
}

// Resolve the same typed host registry used by IntegrationIcon and the installer.
async function loadBrandCatalog() {
  const result = await build({
    absWorkingDir: root,
    stdin: {
      contents: `export { agentBrandCatalog } from './src/components/agentBrandMarks';
        export { modelBrandMarks } from './src/components/ModelProviderLogo';`,
      resolveDir: root, loader: 'tsx',
    },
    platform: 'node', bundle: true, write: false, format: 'esm',
    plugins: [{
      name: 'react-peer',
      setup(builder) {
        builder.onResolve({ filter: /^[^./]/ }, ({ path: name, kind }) => kind === 'entry-point' ? null : ({
          path: import.meta.resolve(name), external: true,
        }));
      },
    }],
  });
  const source = Buffer.from(result.outputFiles[0].contents).toString('base64');
  return import('data:text/javascript;base64,' + source);
}

function renderIcon(Icon, id, size = 32) {
  const svg = renderToStaticMarkup(createElement(Icon, { size }));
  assert.match(svg, /^<svg\b[^>]*\bviewBox=/, id);
  return Buffer.from((svg.includes('xmlns=') ? svg : svg.replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" ')) + '\n');
}

export async function packHostIcons(out) {
  const files = new Map();
  const fileByDigest = new Map();
  const icons = [];
  const ids = new Set();
  function add(kind, id, label, file, bytes, aliases = [], details = {}) {
    assert.match(file, /^(?:dcc|agent|brand|provider|ui)\/[a-z0-9_-]+\.(?:svg|png|jpg)$/i);
    assert(!ids.has(kind + ':' + id), 'Duplicate icon key');
    ids.add(kind + ':' + id);
    const digest = sha256(bytes);
    const asset = fileByDigest.get(digest) ?? file;
    if (files.has(asset)) assert.deepEqual(files.get(asset), bytes);
    files.set(asset, bytes);
    fileByDigest.set(digest, asset);
    const tint = kind === 'ui' || (['agent', 'provider'].includes(kind)
      && /<svg[^>]+fill="currentColor"/.test(bytes.toString()));
    icons.push({ kind, id, label, file: asset, aliases: [...new Set(aliases.filter(Boolean))],
      sha256: digest, ...(tint && { monochrome: true }), ...details });
  }
  for (const entry of json('config/dcc-catalog.json').products) {
    const { id, name, logo, shortName, aliases, adapter, bridgeSkill } = entry;
    const keys = [name, shortName, adapter, bridgeSkill, ...aliases ?? []];
    if (!logo) {
      const glyph = studio.dcc.find(item => item.id === id);
      add('dcc', id, name, 'dcc/' + id + '.svg', glyph ? studioSvg(glyph) : monogramTile(entry), keys,
        glyph ? { fallback: 'workflow', monochrome: true } : { fallback: 'monogram' });
      continue;
    }
    assert.match(logo.src, /^\/dcc-logos\/[a-z0-9_-]+\.(?:svg|png|jpg)$/i);
    add('dcc', id, name, 'dcc/' + path.basename(logo.src), read('public' + logo.src),
      keys, { pad: logo.pad, tileBg: logo.tileBg });
  }

  const tools = json('public/branding/tools/sources.json');
  const { agentBrandCatalog, modelBrandMarks } = await loadBrandCatalog();
  for (const { id, label, aliases, Icon } of agentBrandCatalog()) {
    const asset = tools.find(entry => entry.product === label);
    let bytes;
    if (asset) {
      bytes = read('public/branding/tools/' + asset.file);
      assert.equal(sha256(bytes), asset.sha256, 'Tool mark drift: ' + id);
    } else {
      bytes = renderIcon(Icon, id);
    }
    add('agent', id, label, 'agent/' + id + '.svg', bytes, aliases);
  }
  for (const [id, { label, Icon }] of Object.entries(modelBrandMarks)) {
    add('provider', id, label, 'provider/' + id + '.svg', renderIcon(Icon, id), [label]);
  }
  // Keep one asset per tool. Preserve existing Lucide names as aliases where Studio supplies the geometry.
  const toolsById = new Map(studio.ui.map(item => [item.id, { item, aliases: new Set([item.exportName]) }]));
  const toolsByName = new Map(toolsById);
  for (const [id, aliases] of surfaceAliases) {
    const tool = toolsById.get(id);
    assert(tool, 'Missing Studio tool: ' + id);
    for (const alias of aliases) {
      tool.aliases.add(alias).add(slug(alias));
      toolsByName.set(slug(alias), tool);
    }
  }
  for (const { id, Icon, aliases } of workspaceToolIcons(root)) {
    const key = slug(id);
    const names = [id, key, ...aliases];
    const shared = names.map(name => toolsByName.get(slug(name))).find(Boolean);
    if (shared) {
      names.forEach(name => shared.aliases.add(name));
    } else {
      add('ui', key, id, 'ui/' + key + '.svg', renderIcon(Icon, id, 24), names);
    }
  }
  for (const { item, aliases } of toolsById.values()) {
    add('ui', item.id, item.title, 'ui/' + item.id + '.svg', studioSvg(item), [...aliases]);
  }

  // A released mark needs no local copy just to be discoverable in the offline pack.
  const studioMarks = new Map(studio.brand.map(item => [item.id, item]));
  const brandFiles = new Set(readdirSync(path.join(root, 'public/branding')));
  for (const id of studioMarks.keys()) brandFiles.add(id + '.svg');
  for (const file of [...brandFiles].sort()) {
    if (!/^(?:dcc-buddy|dcc-mcp-desktop|cuemesh)-[a-z0-9-]+\.svg$/.test(file)) continue;
    const original = path.basename(file, '.svg');
    const id = original.replace(/^dcc-mcp-desktop-/, 'dcc-buddy-desktop-');
    const shared = studioMarks.get(id);
    const bytes = shared ? studioSvg(shared) : read('public/branding/' + file);
    const svg = bytes.toString();
    const [, width, height] = svg.match(/viewBox="0 0 ([\d.]+) ([\d.]+)"/) ?? [];
    const label = svg.match(/<title>([^<]+)<\/title>/)?.[1];
    assert(label && Number(width) > 0 && Number(height) > 0, file);
    add('brand', id, label, 'brand/' + id + '.svg', bytes, id === original ? [] : [original],
      { aspectRatio: Number(width) / Number(height) });
  }

  files.set('NOTICE.md', read('public/dcc-logos/NOTICE.md'));
  files.set('auroraview-icons-LICENSE', read('node_modules/@auroraview/icons/LICENSE'));
  files.set('lobe-icons-LICENSE', read('node_modules/@lobehub/icons/LICENSE'));
  files.set('lucide-LICENSE', read('node_modules/lucide-react/LICENSE'));
  files.set('tool-sources.json', read('public/branding/tools/sources.json'));
  const manifest = {
    schema: 'auroraview.host-icons/v1', version: json('package.json').version,
    sources: { artwork: json('docs/artwork.lock.json').revision,
      studioIcons: json('node_modules/@auroraview/icons/package.json').version,
      studioArtwork: studio.artwork.revision,
      providerIcons: json('node_modules/@lobehub/icons/package.json').version,
      uiIcons: json('node_modules/lucide-react/package.json').version,
      catalogSha256: sha256(read('config/dcc-catalog.json')) },
    icons,
  };
  const resolve = createAgentHostIconResolver(manifest, entry => entry.file);
  for (const icon of icons) {
    for (const key of [icon.id, ...icon.aliases]) assert.equal(resolve(icon.kind, key)?.src, icon.file, key);
  }
  files.set('manifest.json', JSON.stringify(manifest, null, 2) + '\n');
  files.set('package.json', JSON.stringify({
    name: '@dcc-mcp/host-icons', private: true, version: manifest.version,
    description: 'Offline DCC Buddy identity assets for authorized hosts. See NOTICE.md.',
    exports: { './manifest.json': './manifest.json', './agent/*': './agent/*', './dcc/*': './dcc/*',
      './brand/*': './brand/*', './ui/*': './ui/*', './provider/*': './provider/*' },
  }, null, 2) + '\n');
  // Always write to a new directory. Never erase an existing delivery or source tree.
  mkdirSync(path.dirname(out), { recursive: true });
  mkdirSync(out);
  for (const [name, bytes] of files) {
    const target = path.join(out, name);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, bytes, { flag: 'wx' });
  }
  return manifest;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  assert(process.argv[2], 'Usage: npm run pack:icons -- <new-output-directory>');
  const manifest = await packHostIcons(path.resolve(process.argv[2]));
  console.log('Packed', manifest.icons.length, 'private host icon entries');
}
