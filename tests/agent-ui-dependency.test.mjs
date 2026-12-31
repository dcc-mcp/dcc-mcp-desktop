import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { build } from 'esbuild';
import { releasePin, verifyAssistantRelease } from '../scripts/ci/auroraview-release.mjs';

const versions = { 'agent-ui': '0.8.1', icons: '0.1.1' };
const read = async path => JSON.parse(await readFile(path, 'utf8'));

test('the embedded assistant pins both Desktop npm packages and their archive integrity', async () => {
  const { shared_component, shared_icons } = await read('docs/assistant-build-pin.json');
  const packages = verifyAssistantRelease(await read('package.json'), await read('package-lock.json'));
  assert.deepEqual({ shared_component, shared_icons }, packages);
  assert.equal(shared_component.name, '@auroraview/agent-ui');
  assert.equal(shared_icons.name, '@auroraview/icons');
});

for (const key of Object.keys(versions)) {
  test(`assistant sync rejects version drift, URL dependencies and different bytes for ${key}`, async () => {
    const manifest = await read('package.json');
    const lock = await read('package-lock.json');
    const { name, version, integrity } = releasePin(key, manifest, lock);
    const entry = lock.packages['node_modules/' + name];
    const check = () => verifyAssistantRelease(manifest, lock);
    for (const spec of ['latest', '^' + version, 'https://example.invalid/other.tgz']) {
      manifest.dependencies[name] = spec;
      assert.throws(check, /exact npm version/);
    }
    manifest.dependencies[name] = version;
    lock.packages[''].dependencies[name] = 'latest';
    assert.throws(check, /Lock and manifest differ/);
    lock.packages[''].dependencies[name] = version;
    entry.integrity = 'sha512-' + 'a'.repeat(86) + '==';
    assert.throws(check, /same npm package/);
    entry.integrity = integrity;
    entry.resolved = 'https://example.invalid/other.tgz';
    assert.throws(check, /Unexpected npm registry archive/);
    entry.version = '9.9.9';
    manifest.dependencies[name] = entry.version;
    lock.packages[''].dependencies[name] = entry.version;
    entry.resolved = `https://registry.npmjs.org/${name}/-/${key}-9.9.9.tgz`;
    assert.throws(check, /same npm package/);
  });
}

test('missing upstream inputs cannot fall back to the Desktop lockfile', () => {
  assert.throws(() => verifyAssistantRelease(undefined, undefined), /Missing package manifest or lockfile/);
});

test('the lazy workspace shares the global Agent UI stylesheet', async () => {
  const css = '@auroraview/agent-ui/styles.css';
  const globalStyles = await readFile('src/styles/tokens.css', 'utf8');
  const workspace = await readFile('src/windows/main/CueMeshView.tsx', 'utf8');
  assert.ok(globalStyles.includes(css));
  assert.ok(!workspace.includes(css), 'The lazy chunk must not load a second copy of Agent UI styles');
});

test('Desktop imports the public npm packages without legacy mirrors or @mcp-ui/client', async () => {
  const manifest = await read('package.json');
  const lock = await read('package-lock.json');
  const notices = (await readFile('public/agent-component-notices.txt', 'utf8')).replaceAll('\r\n', '\n');
  for (const [module, version] of Object.entries(versions)) {
    const pin = releasePin(module, manifest, lock);
    assert.equal(pin.version, version);
    const installed = await read('node_modules/' + pin.name + '/package.json');
    assert.equal(installed.name, pin.name);
    assert.equal(installed.version, pin.version);
    const license = (await readFile('node_modules/' + pin.name + '/LICENSE', 'utf8')).replaceAll('\r\n', '\n').trim();
    assert.match(license, /MIT License/);
    assert.ok(notices.includes(license), 'Missing bundled license for ' + pin.name);
  }

  assert.equal(existsSync('src/vendor/agent-install-panel/agent-install-panel.tsx'), false);
  assert.equal(existsSync('vendor/auroraview-agent-ui'), false, 'legacy vendor/auroraview-agent-ui snapshot must stay removed');
  assert.equal(existsSync('try-auroraview/auroraview-agent-ui'), false, 'in-repo try-auroraview/auroraview-agent-ui mirror must stay removed');
  assert.equal(lock.packages['node_modules/@mcp-ui/client'], undefined);

  for (const file of ['dist/index.js', 'dist/index.d.ts', 'dist/composer-controls.js', 'dist/composer-targets.js', 'src/styles.css']) {
    assert.equal(
      existsSync(`node_modules/@auroraview/agent-ui/${file}`),
      true,
      `installed @auroraview/agent-ui must include ${file}`,
    );
  }

  const bundle = await build({
    stdin: {
      contents: `export { AgentAvatar, AgentThread, AgentWorkspace, AgentAttachmentCard, AgentAttachmentList,
        AgentActivityList, AgentDiffPreview, CompositionBoundary } from '@auroraview/agent-ui';
      export { AgentActivityDots, AgentStreamingCard, AgentSourcesCard } from '@auroraview/agent-ui/streaming-cards';
      export { AgentA2UISurface } from '@auroraview/agent-ui/a2ui';
      export { AgentInstallPanel } from '@auroraview/agent-ui/agent-install-panel';
      export { AgentSurfaceActionPill, AgentFileReferenceChip } from '@auroraview/agent-ui/surface-controls';
      export { DccBuddyAppIcon } from '@auroraview/icons/brand/dcc-buddy-app-icon';
      export { exactDccKey } from '@auroraview/icons/catalog';
      export { splitMarkdownBlocks } from '@auroraview/agent-ui/performance';`,
      resolveDir: process.cwd(),
      loader: 'tsx',
    },
    bundle: true, platform: 'browser', format: 'esm', metafile: true, write: false, logLevel: 'silent',
  });
  const sources = Object.keys(bundle.metafile.inputs).map((filePath) => filePath.replaceAll('\\', '/'));
  const outputText = bundle.outputFiles[0].text;
  assert.ok(sources.some((filePath) => filePath.includes('@auroraview/agent-ui/dist/thread.js')));
  assert.ok(sources.some((filePath) => filePath.includes('@auroraview/agent-ui/dist/workspace.js')));
  for (const entry of ['agent-ui/dist/agent-install-panel.js', 'agent-ui/dist/a2ui.js', 'agent-ui/dist/surface-controls.js',
    'icons/dist/brand/dcc-buddy-app-icon.js', 'icons/dist/catalog.js']) {
    assert.ok(sources.some(file => file.endsWith('@auroraview/' + entry)), entry);
  }
  assert.ok(!sources.some((filePath) => filePath.includes('@mcp-ui/client')));
  assert.ok(
    !outputText.includes('@modelcontextprotocol/ext-apps'),
    'unused MCP App runtime must be tree-shaken when AgentMcpApp is not imported',
  );
});
