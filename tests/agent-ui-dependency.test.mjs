import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { build } from 'esbuild';

test('desktop Agent UI builds from the repository without the optional MCP App client', async () => {
  const manifest = JSON.parse(await readFile('package.json', 'utf8'));
  const lock = JSON.parse(await readFile('package-lock.json', 'utf8'));
  assert.equal(manifest.dependencies['@auroraview/agent-ui'], 'file:try-auroraview/auroraview-agent-ui');
  assert.equal(lock.packages['node_modules/@auroraview/agent-ui'].resolved, 'file:try-auroraview/auroraview-agent-ui');
  assert.equal(lock.packages['node_modules/@mcp-ui/client'], undefined);
  assert.match(await readFile('try-auroraview/auroraview-agent-ui/LICENSE', 'utf8'), /MIT License/);
  for (const file of ['thread.tsx', 'activity.tsx', 'activity-model.ts', 'composer-targets.tsx', 'styles.css']) {
    assert.equal(await readFile(`node_modules/@auroraview/agent-ui/src/${file}`, 'utf8'),
      await readFile(`try-auroraview/auroraview-agent-ui/src/${file}`, 'utf8'),
      `installed AuroraView ${file} must match the in-repository core`);
  }
  const bundle = await build({
    stdin: { contents: `import { AgentAvatar, AgentThread, AgentWorkspace } from '@auroraview/agent-ui';
      export { AgentAvatar, AgentThread, AgentWorkspace };`, resolveDir: process.cwd(), loader: 'tsx' },
    bundle: true, platform: 'browser', format: 'esm', metafile: true, write: false, logLevel: 'silent',
  });
  const sources = Object.keys(bundle.metafile.inputs).map((path) => path.replaceAll('\\', '/'));
  assert.ok(sources.some((path) => path.includes('@auroraview/agent-ui/src/thread.tsx')));
  assert.ok(sources.some((path) => path.includes('@auroraview/agent-ui/src/workspace.tsx')));
  assert.ok(!sources.some((path) => path.includes('@mcp-ui/client') || path.endsWith('/mcp-app.tsx')));
});
