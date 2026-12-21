import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const client = readFileSync(join(root, 'src/api/cuemeshClient.ts'), 'utf8');
const store = readFileSync(join(root, 'src/stores/useWorkbenchStore.ts'), 'utf8');
const composer = readFileSync(join(root, 'src/windows/main/HybridComposer.tsx'), 'utf8');
const settings = readFileSync(join(root, 'src/windows/main/settings/CodexSettingsWorkspace.tsx'), 'utf8');
const assistantSetup = readFileSync(join(root, 'src/components/guidance/AssistantSetup.tsx'), 'utf8');
const instanceSidebar = readFileSync(join(root, 'src/windows/main/InstanceSidebar.tsx'), 'utf8');
const magpie = readFileSync(join(root, 'src/components/artifacts/MagpieArtifactSurface.tsx'), 'utf8');

test('the composer never labels an unresolved catalog as ACP Runtime', () => {
  assert.doesNotMatch(client, /label: 'Auto \(ACP Runtime\)'/);
  assert.match(client, /Auto \(Runtime unavailable\)/);
  assert.match(composer, /resolvedCurrentModelLabel/);
});

test('unsupported session APIs fall back to the canonical personal runtime', () => {
  assert.match(client, /isUnsupportedSessionApiError/);
  assert.match(store, /当前 CueMesh 不支持独立会话/);
  assert.match(store, /personalThread\.id/);
});

test('Magpie opens in the embedded artifact surface and AI provider entries stay hidden', () => {
  assert.match(store, /openMagpieTab: \(\) =>/);
  assert.match(store, /ensureMagpieWeb/);
  assert.match(store, /kind: 'browser'/);
  assert.match(store, /kind: 'artifact'/);
  assert.doesNotMatch(store, /id: 'tab-browser-1'/);
  assert.match(store, /customizeSection: 'mcp'/);
  assert.match(composer, /openMagpieTab/);
  assert.doesNotMatch(settings, /id: 'accounts'/);
  assert.doesNotMatch(settings, /id: 'runtimes'/);
  assert.doesNotMatch(assistantSetup, /guidance\.assistant\.accounts/);
  assert.doesNotMatch(instanceSidebar, /customize-nav-runtimes/);
  assert.doesNotMatch(magpie, /target="_blank"/);
});
