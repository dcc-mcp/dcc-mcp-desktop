import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const client = readFileSync(join(root, 'src/api/cuemeshClient.ts'), 'utf8');
const store = readFileSync(join(root, 'src/stores/useWorkbenchStore.ts'), 'utf8');
const composer = readFileSync(join(root, 'src/windows/main/HybridComposer.tsx'), 'utf8');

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
