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
  // Scope routing assertions to the openMagpieTab implementation. The interface
  // also declares `openMagpieTab: () => void;`, and a broad /kind: 'browser'/
  // match is also satisfied by openArtifactTab, so neither can detect a return
  // to the old unauthenticated browser-opening route.
  const normalizedStore = store.replace(/\r\n/g, '\n');
  const start = normalizedStore.indexOf('openMagpieTab: () => {\n');
  assert.notEqual(start, -1, 'openMagpieTab action implementation must exist');
  const tail = normalizedStore.slice(start + 1);
  const end = tail.indexOf('\n  },\n\n  openArtifactTab:');
  assert.notEqual(end, -1, 'openMagpieTab action must have a bounded body');
  const action = tail.slice(0, end);
  assert.match(action, /ensureMagpieWeb/);
  assert.match(action, /kind: 'browser'/);
  assert.match(action, /tab-magpie/);
  assert.match(action, /rightPaneCollapsed: false/);
  // The async resolution may only write the address bar when this launch still
  // owns the focused tab; it must not force focus or railView after a user
  // action. Guard the address-bar write rather than doing it unconditionally.
  assert.match(action, /browserAddressInput: ownsFocus \? status\.url/);
  assert.match(action, /activeRightTabId: ownsFocus \? 'tab-magpie'/);
  assert.doesNotMatch(action, /window\.open|openExternal/);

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

test('first-turn failure card reports a localized reason and copyable diagnostics', () => {
  const pane = readFileSync(join(root, 'src', 'windows', 'main', 'CenterChatPane.tsx'), 'utf8');
  for (const pattern of [
    /runtimeFailureCard\(/,
    /runtimeFailurePayload\(/,
    /chat\.failure\.runtimeTitle/,
    /chat\.failure\.runtimeHiddenHint/,
    /copy-failure-diagnostics/,
    /copyFailureDiagnostics/,
  ]) assert.match(pane, pattern);
  const diagnostics = readFileSync(join(root, 'src', 'lib', 'runtimeTurnDiagnostics.ts'), 'utf8');
  assert.match(diagnostics, /recovered_by_new_context: false/);
  for (const locale of ['en-US', 'zh-CN', 'ja-JP']) {
    const catalog = JSON.parse(readFileSync(join(root, 'src', 'locales', locale + '.json'), 'utf8'));
    for (const key of [
      'runtimeTitle', 'runtimeHiddenHint', 'copyDiagnostics', 'runtimeConfigHint',
      'runtimeAuthHint', 'runtimePermissionHint', 'runtimeTransportHint',
      'runtimeModelHint', 'runtimeDiscoveryHint', 'runtimeTurnHint',
    ]) assert.ok(catalog.chat.failure[key], `${locale} must define chat.failure.${key}`);
    if (locale === 'ja-JP') assert.doesNotMatch(catalog.chat.failure.runtimeTurnHint, /redacted/);
  }
});
