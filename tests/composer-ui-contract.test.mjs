// Source contracts for the live-call and composer regressions that unit tests
// cannot catch: CSS clipping and cross-file wiring. The repository already
// guards IPC and quick-panel behaviour this way (see tauri-ipc-1to1-contract).

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const composer = readFileSync(join(root, 'src/windows/main/HybridComposer.tsx'), 'utf8');
const store = readFileSync(join(root, 'src/stores/useWorkbenchStore.ts'), 'utf8');
const client = readFileSync(join(root, 'src/api/cuemeshClient.ts'), 'utf8');

test('the live composer uses the shared shell, toolbar and popover styles together', () => {
  assert.ok(composer.includes("from '../../vendor/conversation/FocusComposer.js'"));
  assert.ok(composer.includes("import '../../vendor/conversation/focus-composer.css'"));
  assert.match(composer, /<FocusComposer\b[^]*<FocusToolbar\b[^]*<\/FocusToolbar>\s*<\/FocusComposer>/);
  assert.doesNotMatch(composer, /className="dcc-composer-(?:box|toolbar|leading|actions)\b/);
});

test('the conversation start spacer belongs inside the scroll region', () => {
  const layout = readFileSync(join(root, 'src/windows/main/chatLayout.css'), 'utf8');
  assert.match(
    layout,
    /\.dcc-chat-pane\[data-conversation-start\] \.dcc-chat-scroll::after/,
    'welcome spacing must be part of the scrollable transcript',
  );
  assert.doesNotMatch(
    layout,
    /\.dcc-chat-pane\[data-conversation-start\]::after/,
    'a root pseudo element would push the composer away from the bottom',
  );
});

test('the composer keeps editable links as one visible representation', () => {
  assert.ok(
    composer.includes('extractStandaloneComposerHyperlink'),
    'standalone URL preview should be derived by the shared link helper',
  );
  assert.ok(
    composer.includes('showFriendlyComposerLink'),
    'the friendly link preview must be explicit in the composer',
  );
  assert.ok(
    !composer.includes('detectedComposerLinks.map'),
    'mixed drafts must not render a second generated link list above the textarea',
  );
});

test('native clipboard file fallback is explicit and thread-scoped', () => {
  assert.ok(composer.includes("readNativeClipboardFiles"));
  assert.ok(composer.includes('attachNativeFilePaths'));
  assert.ok(store.includes('attachNativeFilePaths: async'));
  assert.match(
    store.slice(store.indexOf('attachNativeFilePaths: async')),
    /get\(\)\.activeThreadId !== threadId/,
    'delayed native clipboard results must not attach to a newly selected thread',
  );
});

test('system patrols are filtered out of the chat queue', () => {
  assert.ok(
    composer.includes("from '../../lib/autonomy'"),
    'composer must import the autonomy filter',
  );
  assert.ok(
    composer.includes('userFacingGoals(personalMemory?.autonomy_tasks)'),
    'the ongoing-goal bar must use userFacingGoals so patrols stay in the goals panel',
  );
});

test('changing the chat model writes through to the agent default', () => {
  assert.ok(
    client.includes('async setAgentModel('),
    'cuemesh client needs a setAgentModel path; updateAgentProfile only accepts four fields',
  );
  const selectStart = store.indexOf('selectModelOption: async');
  assert.notEqual(selectStart, -1, 'selectModelOption not found');
  const body = store.slice(selectStart, store.indexOf('selectEffortOption', selectStart));
  assert.ok(
    body.includes('setAgentModel'),
    'selectModelOption must persist the pick so the next session does not fall back',
  );
});

test('startup refresh is staged instead of one bulk fan-out', () => {
  assert.ok(store.includes('runStages('), 'bootstrap must run staged refreshes');
  assert.ok(store.includes('deferToIdle('), 'workspace scanning must be deferred off the paint path');
  // The previous shape fired six refreshes at once right after the session load.
  const bootstrapTail = store.slice(store.indexOf('await runStages('));
  const bulk = bootstrapTail.slice(0, bootstrapTail.indexOf('refreshLiveDccsAndFiles'));
  assert.ok(
    !bulk.includes('loadFeed(false),\n      get().refreshTraceLogs'),
    'feed and trace logs must not be awaited with the conversation refresh',
  );
});
