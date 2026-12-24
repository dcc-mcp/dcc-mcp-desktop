// Contract checks for the desktop workbench's native permission-mode wiring.
// CueMeshView alone is not the main composer dispatch path; the workbench store
// owns sendMessage/steerPersonalRun and must negotiate before either request.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const store = readFileSync(join(root, 'src/stores/useWorkbenchStore.ts'), 'utf8');
const client = readFileSync(join(root, 'src/api/cuemeshClient.ts'), 'utf8');
const view = readFileSync(join(root, 'src/windows/main/CueMeshView.tsx'), 'utf8');

function region(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  assert.notEqual(start, -1, `missing marker: ${startMarker}`);
  const end = source.indexOf(endMarker, start);
  assert.notEqual(end, -1, `missing end marker: ${endMarker}`);
  return source.slice(start, end);
}

test('workbench sendMessage negotiates the native permission mode before run dispatch', () => {
  const send = region(store, 'const runOptions = buildRunOptions({', 'admission.submitted = true;');
  assert.match(send, /syncWorkbenchPermissionMode\(/,
    'sendMessage must negotiate the native ACP permission mode');
  assert.match(send, /desired: get\(\)\.permissionMode/,
    'sendMessage must use the live composer mode');
  const dispatch = region(store, 'admission.submitted = true;', 'void get().refreshActiveLanes();');
  assert.match(dispatch, /startPersonalRun|startSessionRun/);
});

test('workbench steer negotiates the native permission mode before steering', () => {
  const steer = region(store, 'const runOptions = buildRunOptions({', 'steerPersonalRun({');
  assert.match(steer, /syncWorkbenchPermissionMode\(/,
    'steer must negotiate the native ACP permission mode');
});

test('CueMeshView subscribes to mode changes and only reuses loaded options', () => {
  assert.match(view, /window\.addEventListener\('storage', syncMode\)/,
    'CueMeshView must react to composer permission-mode changes');
  assert.match(view, /acpOptionsLoaded && !acpOptionsStale && acpOptions\.length > 0/,
    'an empty acpOptions cache must not skip GET acp-options');
  assert.match(view, /effectiveModeMatchesDesired\(result\.negotiation\.effectiveMode, 'approval'\)/,
    'approval mode must be confirmed before the next prompt');
});

test('the workbench client exposes a single native acp-options request entrypoint', () => {
  assert.match(client, /requestAcpOptions<T>/);
  assert.match(client, /requestJsonAt<T>/);
});
