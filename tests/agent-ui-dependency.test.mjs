import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { build } from 'esbuild';

const CANONICAL_RELEASE_URL =
  /^https:\/\/github\.com\/try-auroraview\/auroraview-agent-ui\/releases\/download\/v[\d.]+\/auroraview-agent-ui-[\d.]+\.tgz$/;

test('desktop Agent UI consumes canonical try-auroraview/auroraview-agent-ui release without legacy mirrors or @mcp-ui/client', async () => {
  const manifest = JSON.parse(await readFile('package.json', 'utf8'));
  const lock = JSON.parse(await readFile('package-lock.json', 'utf8'));
  const depSpec = manifest.dependencies['@auroraview/agent-ui'];
  const lockEntry = lock.packages['node_modules/@auroraview/agent-ui'];

  assert.equal(existsSync('vendor/auroraview-agent-ui'), false, 'legacy vendor/auroraview-agent-ui snapshot must stay removed');
  assert.equal(existsSync('try-auroraview/auroraview-agent-ui'), false, 'in-repo try-auroraview/auroraview-agent-ui mirror must stay removed');
  assert.match(depSpec, CANONICAL_RELEASE_URL, '@auroraview/agent-ui must point to a pinned try-auroraview/auroraview-agent-ui release tarball');
  assert.equal(lockEntry?.resolved, depSpec, 'package-lock.json must resolve @auroraview/agent-ui from the exact pinned release tarball');
  assert.match(lockEntry?.integrity ?? '', /^sha512-/, 'package-lock.json must record a SHA-512 integrity hash for @auroraview/agent-ui');
  assert.equal(lock.packages['node_modules/@mcp-ui/client'], undefined);
  assert.match(await readFile('node_modules/@auroraview/agent-ui/LICENSE', 'utf8'), /MIT License/);

  for (const file of ['dist/index.js', 'dist/index.d.ts', 'dist/composer-controls.js', 'dist/composer-targets.js', 'src/styles.css']) {
    assert.equal(
      existsSync(`node_modules/@auroraview/agent-ui/${file}`),
      true,
      `installed @auroraview/agent-ui must include ${file}`,
    );
  }

  const bundle = await build({
    stdin: {
      contents: `import { AgentAvatar, AgentThread, AgentWorkspace } from '@auroraview/agent-ui';
      export { AgentAvatar, AgentThread, AgentWorkspace };`,
      resolveDir: process.cwd(),
      loader: 'tsx',
    },
    bundle: true, platform: 'browser', format: 'esm', metafile: true, write: false, logLevel: 'silent',
  });
  const sources = Object.keys(bundle.metafile.inputs).map((filePath) => filePath.replaceAll('\\', '/'));
  const outputText = bundle.outputFiles[0].text;
  assert.ok(sources.some((filePath) => filePath.includes('@auroraview/agent-ui/dist/thread.js')));
  assert.ok(sources.some((filePath) => filePath.includes('@auroraview/agent-ui/dist/workspace.js')));
  assert.ok(!sources.some((filePath) => filePath.includes('@mcp-ui/client')));
  assert.ok(
    !outputText.includes('@modelcontextprotocol/ext-apps'),
    'unused MCP App runtime must be tree-shaken when AgentMcpApp is not imported',
  );
});
