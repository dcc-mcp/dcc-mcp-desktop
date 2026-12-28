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
  assert.match(send, /desired: state\.permissionMode/,
    'sendMessage must negotiate using the original composer snapshot');
  assert.match(send, /const permission = await policy\.resolve\(!!engineTurn\)/,
    'sendMessage must verify the source session even for a confirmed engine change');
  assert.match(send, /if \(permission && !selected\) runOptions\.permission_mode = permission/,
    'a different engine cannot inherit the source session permission override');
  assert.ok(send.indexOf('await policy.resolve(') < send.indexOf('await syncWorkbenchPermissionMode('),
    'resolve the server policy before negotiating a native runtime');
  const dispatch = region(store, 'admission.submitted = true;', 'void get().refreshActiveLanes();');
  assert.match(dispatch, /startPersonalRun|startSessionRun/);
});

test('workbench steer negotiates the native permission mode before steering', () => {
  const steer = region(store, 'const steerAllowed = await syncWorkbenchPermissionMode', 'steerPersonalRun({');
  assert.match(steer, /buildRunOptions\(/,
    'steer must build run options after permission-mode negotiation');
  assert.match(steer, /pendingStops\.delete\(targetRunId\)/,
    'steer must roll back pendingStops when negotiation blocks dispatch');
  assert.match(steer, /\.filter\(\(turn\) => turn !== optimisticTurn\)/,
    'steer must remove the optimistic turn when negotiation blocks dispatch');
  assert.match(steer, /settledTurnIds\.has\(turn\.id\) \? \{ \.\.\.turn, streaming: true \}/,
    'steer must restore the preempted turn streaming state when negotiation blocks dispatch');
  assert.match(steer, /restoreOriginatingDraft\(\)/,
    'steer must restore the originating draft when negotiation blocks dispatch');
});

test('CueMeshView subscribes to same-window mode changes and only reuses loaded options', () => {
  assert.match(view, /subscribeWorkbenchPermissionMode\(syncMode\)/,
    'CueMeshView must react to same-window composer permission-mode changes');
  assert.match(view, /addEventListener\(WORKBENCH_PERMISSION_MODE_EVENT, onModeEvent\)/,
    'CueMeshView must also handle same-window custom mode events');
  assert.match(store, /notifyWorkbenchPermissionMode\(permissionMode\)/,
    'setPermissionMode must broadcast same-window composer changes');
  assert.match(view, /acpOptionsLoaded && !acpOptionsStale && acpOptions\.length > 0/,
    'an empty acpOptions cache must not skip GET acp-options');
  assert.match(view, /permissionModeSyncBlocksDispatch\(result, desiredPermissionMode\)/,
    'approval mode must be confirmed before the next prompt');
  assert.match(view, /currentValue: result\.negotiation\.effectiveMode/,
    'an unconfirmed mode must clear the displayed current value');
});

test('the workbench client exposes a single native acp-options request entrypoint', () => {
  assert.match(client, /requestAcpOptions<T>/);
  assert.match(client, /requestJsonAt<T>/);
});
