import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const bridge = readFileSync(join(root, 'scripts/dcc-buddy-live-bridge.mjs'), 'utf8');
const client = readFileSync(join(root, 'src/api/cuemeshClient.ts'), 'utf8');
const composer = ['HybridComposer.tsx', 'composer/ComposerModelPicker.tsx']
  .map(file => readFileSync(join(root, 'src/windows/main', file), 'utf8')).join('\n');

test('composer renders the custom runtimes section once', () => {
  assert.equal(
    (composer.match(/data-testid="composer-custom-runtimes-section"/g) || []).length,
    1,
  );
});

test('legacy backend switches synchronize selectedRuntimeId in the bridge and client', () => {
  assert.match(
    bridge,
    /const backendChanged = nextBackend !== prev\.backend;\s*const nextSelectedRuntimeId = backendChanged\s*\? nextBackend/,
  );
  assert.match(
    client,
    /patch\?\.backend && patch\.backend !== saved\.backend\s*\? patch\.backend/,
  );
});
