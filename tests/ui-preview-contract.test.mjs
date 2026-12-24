import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

const root = process.cwd();
const read = (file) => readFile(path.join(root, file), 'utf8');

test('UI Preview workflow builds screenshots and encodes a StageCut ordinary recording', async () => {
  const workflow = await read('.github/workflows/ui-preview.yml');
  const recorder = await read('scripts/ui-preview-record.mjs');
  assert.match(workflow, /pull_request:/);
  assert.match(workflow, /ai-ui-audit\.mjs/);
  assert.match(workflow, /ui-preview-record\.mjs/);
  assert.match(workflow, /"\$STAGECUT_BIN" encode-capture/);
  assert.match(workflow, /"\$STAGECUT_BIN" audit/);
  assert.match(workflow, /upload-artifact@v4/);
  assert.match(recorder, /Page\.startScreencast/);
  assert.match(recorder, /version: 1/);
  assert.match(recorder, /ordinary-ci-ui-preview/);
  assert.match(recorder, /dccCuaEvidence: false/);
  // Clicks must target stable, localized-label-independent selectors and fail
  // loudly when a required UI element is missing or hidden.
  assert.match(recorder, /clickSelector\(cdp, '\[data-testid="sidebar-nav-plugins"\]'/);
  assert.match(recorder, /clickSelector\(cdp, '\[data-testid="plugins-back-to-chat"\]'/);
  assert.match(recorder, /Required UI element not found or not visible/);
  assert.doesNotMatch(recorder, /插件与网关/);
});
