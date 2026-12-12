import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const root = process.cwd();
const scriptSource = readFileSync(path.join(root, 'scripts/dcc-mcp-watch.mjs'), 'utf8');

// Import the pure transition detector without running main().
const { detectTransitions } = await import('../scripts/dcc-mcp-watch.mjs');

const pr = (repo, number, mergeable, ci) => ({
  repo,
  number,
  title: `PR ${number}`,
  url: `https://github.com/${repo}/pull/${number}`,
  mergeable,
  ci,
});

test('watcher emits structured events only on CI failed / conflicting / merged transitions', () => {
  const first = detectTransitions({}, [pr('core', 1, 'MERGEABLE', 'SUCCESS')], []);
  assert.deepEqual(first.events, []);
  assert.equal(first.next['core#1'].signature, 'MERGEABLE|SUCCESS');

  const previous = first.next;
  const failed = detectTransitions(
    previous,
    [pr('core', 1, 'MERGEABLE', 'FAILURE')],
    [],
  );
  assert.deepEqual(failed.events.map((e) => e.type), ['ci.failed']);

  const conflict = detectTransitions(
    previous,
    [pr('core', 1, 'CONFLICTING', 'SUCCESS')],
    [],
  );
  assert.deepEqual(conflict.events.map((e) => e.type), ['pr.conflicting']);

  const recovered = detectTransitions(
    { ...previous, 'core#1': { ...previous['core#1'], ci: 'FAILURE', signature: 'MERGEABLE|FAILURE' } },
    [pr('core', 1, 'MERGEABLE', 'SUCCESS')],
    [],
  );
  assert.deepEqual(recovered.events.map((e) => e.type), ['ci.recovered']);

  const merged = detectTransitions(
    { ...previous, 'core#1': { ...previous['core#1'], mergeable: 'MERGEABLE' } },
    [],
    [pr('core', 1, 'MERGED', 'SUCCESS')],
  );
  assert.deepEqual(merged.events.map((e) => e.type), ['pr.merged']);
});

test('watcher is silent on no change and never prints a token or secret', () => {
  const before = { 'core#1': { signature: 'MERGEABLE|SUCCESS', title: 'PR 1', url: 'u' } };
  const result = detectTransitions(before, [pr('core', 1, 'MERGEABLE', 'SUCCESS')], []);
  assert.deepEqual(result.events, []);
  // The script must never embed credential literals; it relies on `gh` auth.
  assert.ok(!/gh[pousr]_[A-Za-z0-9]{10,}|mat_[A-Za-z0-9]{10,}/.test(scriptSource));
});

test('watcher prints the structured stdout protocol document', () => {
  assert.match(scriptSource, /"status":"no_change"/);
  assert.match(scriptSource, /"status":"events"/);
  assert.match(scriptSource, /'api',\s*'graphql'/);
  assert.match(scriptSource, /status: 'error'/);
});

test('Rust scheduler and IPC commands are registered for script automations', () => {
  const main = readFileSync(path.join(root, 'src-tauri/src/main.rs'), 'utf8');
  assert.match(main, /mod script_automation;/);
  for (const command of [
    'script_automation_list',
    'script_automation_upsert',
    'script_automation_delete',
    'script_automation_set_enabled',
    'script_automation_run_now',
    'script_automation_logs',
  ]) {
    assert.ok(main.includes(command), `missing command registration: ${command}`);
  }
});

test('frontend exposes a settings control panel and typed automation client', () => {
  const client = readFileSync(path.join(root, 'src/api/scriptAutomationClient.ts'), 'utf8');
  const panel = readFileSync(
    path.join(root, 'src/windows/main/settings/ScriptAutomationSettings.tsx'),
    'utf8',
  );
  const workspace = readFileSync(
    path.join(root, 'src/windows/main/settings/CodexSettingsWorkspace.tsx'),
    'utf8',
  );
  assert.match(client, /script_automation_upsert/);
  assert.match(client, /ZERO_TOKEN_COST = 0/);
  assert.match(panel, /Schedule|scheduleLabel/);
  assert.match(panel, /Run now|runAutomationNow/);
  assert.match(panel, /0 Token/);
  assert.match(workspace, /activeTab === 'automations'/);
  assert.match(workspace, /ScriptAutomationSettings/);
});

test('silent child process and single-flight are enforced in the Rust runtime', () => {
  const rust = readFileSync(path.join(root, 'src-tauri/src/script_automation.rs'), 'utf8');
  assert.match(rust, /creation_flags\(0x0800_0000\)/);
  assert.match(rust, /single_flight/);
  assert.match(rust, /CREATE_NO_WINDOW/);
  assert.match(rust, /MAX_LOGS_PER_TASK/);
  assert.match(rust, /token_cost_per_poll|TOKEN_COST_PER_POLL/);
  assert.match(rust, /OnEventAction::Agent|script_automation_agent_wakeup/);
});
