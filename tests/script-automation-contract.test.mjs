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

test('watcher never reports pr.closed on the poll after a merge age-out', () => {
  // Round N: a PR merges.
  const known = { 'core#7': { signature: 'MERGEABLE|SUCCESS', title: 'PR 7', url: 'u', mergeable: 'MERGEABLE', ci: 'SUCCESS' } };
  const merged = detectTransitions(known, [], [pr('core', 7, 'MERGED', 'SUCCESS')]);
  assert.deepEqual(merged.events.map((e) => e.type), ['pr.merged']);
  assert.equal(merged.next['core#7'].mergeable, 'MERGED');

  // Round N+1: the merged PR is still within the merged-search window, so it is
  // seen again as merged but must NOT become pr.closed.
  const nextRound = detectTransitions(merged.next, [], [pr('core', 7, 'MERGED', 'SUCCESS')]);
  assert.deepEqual(nextRound.events, []);

  // Round N+2: the PR has aged out of the merged-search window entirely.
  const agedOut = detectTransitions(merged.next, [], []);
  assert.deepEqual(agedOut.events, []);
});

test('watcher GraphQL binds the search query as a variable, not an unused $org', () => {
  // `$org` inside a quoted GraphQL string is a literal and leaves the declared
  // variable unused, which GitHub rejects during validation.
  assert.doesNotMatch(scriptSource, /search\(query: "org:\$org/);
  assert.match(scriptSource, /search\(query: \$searchQuery/);
  assert.match(scriptSource, /\$searchQuery: String!/);
  assert.match(scriptSource, /org:\$\{org\}/);
  // Variables must be sent typed via -F, and transient 502/429 must be retried.
  assert.match(scriptSource, /'-F',\s*`searchQuery=\$\{searchQuery\}`/);
  assert.match(scriptSource, /HTTP \(429\|5\\d\\d\)/);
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

test('watcher merged query uses a valid sort and absolute time range', () => {
  // GitHub rejects `sort: updated-desc` as a GraphQL argument with
  // `malformed: "-desc"` (the search field has no sort argument). Sorting must
  // live inside the search query string, and `merged:<=1h` is not a valid
  // qualifier (it silently matches nothing), so an absolute ISO range is used.
  assert.doesNotMatch(scriptSource, /after: \$cursor, sort:/);
  assert.match(scriptSource, /sort:updated-desc/);
  assert.match(scriptSource, /merged:>=\$\{since\}/);
  assert.match(scriptSource, /toISOString\(\)/);
});

test('watcher never treats a failed or truncated merged lookup as no merges', () => {
  // A swallowed merged-query error or a truncated result set would hide new
  // merges; on the next poll the vanished open PR misreports `pr.closed`.
  assert.doesNotMatch(scriptSource, /catch \{\s*return \[\];/);
  assert.match(scriptSource, /verified:\s*'error'/);
  assert.match(scriptSource, /verified:\s*truncated/);
  assert.match(scriptSource, /status: 'needs_verification'/);
  // State must not be mutated when verification is incomplete.
  assert.ok(
    scriptSource.indexOf("status: 'needs_verification'") < scriptSource.indexOf('saveState(next)'),
  );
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

test('notify action is local-only by default and external delivery is an explicit allow-list', () => {
  const rust = readFileSync(path.join(root, 'src-tauri/src/script_automation.rs'), 'utf8');
  // The variant carries an optional channel allow-list; no broadcast over all bindings.
  assert.match(rust, /Notify\s*\{[^}]*channel_ids/);
  assert.match(rust, /rename_all_fields = "camelCase"/);
  assert.match(rust, /channel_ids\.is_empty\(\)/);
  assert.match(rust, /binding\.enabled && channel_ids\.contains\(&binding\.id\)/);
  assert.doesNotMatch(rust, /filter\(\|binding\| binding\.enabled\)\s*\.collect/);

  const client = readFileSync(path.join(root, 'src/api/scriptAutomationClient.ts'), 'utf8');
  assert.match(client, /kind: 'notify'; channelIds\?: string\[\]/);
  const panel = readFileSync(
    path.join(root, 'src/windows/main/settings/ScriptAutomationSettings.tsx'),
    'utf8',
  );
  assert.match(panel, /Desktop notification \(local by default\)/);
  assert.match(panel, /channelIds: next/);
});
