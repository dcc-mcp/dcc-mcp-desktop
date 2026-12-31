import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { build } from 'esbuild';
import { releasePin, verifyAssistantRelease } from '../scripts/ci/auroraview-release.mjs';

test('the embedded assistant and Desktop use the same verified Agent UI release', async () => {
  const embedded = JSON.parse(await readFile('docs/assistant-build-pin.json', 'utf8')).shared_component;
  const { name, version, resolved } = releasePin('agent-ui');
  assert.deepEqual(embedded, { name, version, resolved });
});

test('pin synchronization rejects alternate origins, versions and differing archive bytes', async () => {
  const manifest = JSON.parse(await readFile('package.json', 'utf8'));
  const lock = JSON.parse(await readFile('package-lock.json', 'utf8'));
  const pin = verifyAssistantRelease(manifest, lock);
  assert.equal(pin.version, '0.8.0');
  const entry = lock.packages['node_modules/' + pin.name];
  entry.integrity = 'sha512-' + 'a'.repeat(86) + '==';
  assert.throws(() => verifyAssistantRelease(manifest, lock), /same Agent UI release/);
  entry.integrity = pin.integrity;
  entry.version = '0.7.0';
  assert.throws(() => verifyAssistantRelease(manifest, lock), /release URL/);
  entry.version = pin.version;
  entry.resolved = 'https://example.invalid/other.tgz';
  assert.throws(() => verifyAssistantRelease(manifest, lock), /Unexpected tarball/);
});

test('desktop Agent UI consumes canonical try-auroraview/auroraview-agent-ui release without legacy mirrors or @mcp-ui/client', async () => {
  const manifest = JSON.parse(await readFile('package.json', 'utf8'));
  const lock = JSON.parse(await readFile('package-lock.json', 'utf8'));
  for (const module of ['agent-ui', 'icons']) {
    const pin = releasePin(module, manifest, lock);
    const installed = JSON.parse(await readFile('node_modules/' + pin.name + '/package.json', 'utf8'));
    assert.equal(installed.name, pin.name);
    assert.equal(installed.version, pin.version);
    assert.match(await readFile('node_modules/' + pin.name + '/LICENSE', 'utf8'), /MIT License/);
  }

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
  for (const entry of ['agent-ui/dist/a2ui.js', 'agent-ui/dist/surface-controls.js',
    'icons/dist/brand/dcc-buddy-app-icon.js', 'icons/dist/catalog.js']) {
    assert.ok(sources.some(file => file.endsWith('@auroraview/' + entry)), entry);
  }
  assert.ok(!sources.some((filePath) => filePath.includes('@mcp-ui/client')));
  assert.ok(
    !outputText.includes('@modelcontextprotocol/ext-apps'),
    'unused MCP App runtime must be tree-shaken when AgentMcpApp is not imported',
  );
});
