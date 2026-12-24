import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const root = process.cwd();
const scriptSource = readFileSync(path.join(root, 'scripts/dcc-mcp-watch.mjs'), 'utf8');

// Import the pure helpers without running main().
const { detectTransitions, resolveDataDir, stateFileFor } = await import('../scripts/dcc-mcp-watch.mjs');

const pr = (repo, number, mergeable, ci) => ({
  repo,
  number,
  title: `PR ${number}`,
  url: `https://github.com/${repo}/pull/${number}`,
  mergeable,
  ci,
});

test('watcher state file honors DCC_BUDDY_DATA_DIR when no override is given', () => {
  // The Rust runtime stores data under DCC_BUDDY_DATA_DIR; the watcher must use
  // the same directory so separate configurations do not share a baseline.
  assert.equal(resolveDataDir({ DCC_BUDDY_DATA_DIR: '/custom/dcc-buddy' }), '/custom/dcc-buddy');
  assert.equal(resolveDataDir({}), path.join(os.homedir(), '.dcc-buddy'));
  assert.equal(
    stateFileFor('/custom/dcc-buddy', 'dcc-mcp'),
    path.join('/custom/dcc-buddy', 'dcc-mcp-watch-dcc-mcp.json'),
  );
  // Behavior lives in shared helpers; --state-file still overrides explicitly.
  assert.match(scriptSource, /arg\('state-file',\s*stateFileFor\(resolveDataDir\(process\.env\),\s*org\)\)/);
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

test('watcher carries unseen PRs forward instead of closing them on a truncated list', () => {
  // A paginated open list capped at MAX_PR can drop a tracked PR from the page
  // without it being closed. Closure detection must be suppressed in that round.
  const known = {
    'core#9': { signature: 'MERGEABLE|SUCCESS', title: 'PR 9', url: 'u', mergeable: 'MERGEABLE', ci: 'SUCCESS' },
    'core#10': { signature: 'MERGEABLE|SUCCESS', title: 'PR 10', url: 'u', mergeable: 'MERGEABLE', ci: 'SUCCESS' },
  };
  // Only PR 10 is visible in a truncated page; PR 9 must NOT become pr.closed.
  const partial = detectTransitions(known, [pr('core', 10, 'MERGEABLE', 'SUCCESS')], [], false);
  assert.deepEqual(partial.events, []);
  assert.ok('core#9' in partial.next, 'unseen PR must be carried forward');
  // With a complete list the same disappearance is a real close.
  const complete = detectTransitions(known, [pr('core', 10, 'MERGEABLE', 'SUCCESS')], [], true);
  assert.deepEqual(complete.events.map((e) => e.type), ['pr.closed']);
});

test('watcher merges are bounded by the last successful poll, not a fixed hour', () => {
  // The merged query must use a caller-supplied boundary so a pause longer than
  // an hour cannot let a merge age out and be misreported as pr.closed.
  assert.match(scriptSource, /lastSuccessfulPoll/);
  assert.match(scriptSource, /fetchRecentlyMerged\(since\)/);
  assert.match(scriptSource, /merged:>=\$\{since\}/);
  assert.match(scriptSource, /open\.verified !== 'ok'/);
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
    'script_automation_channels',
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
  assert.match(rust, /CREATE_NO_WINDOW/);
  assert.match(rust, /MAX_LOGS_PER_TASK/);
  assert.match(rust, /token_cost_per_poll|TOKEN_COST_PER_POLL/);
  assert.match(rust, /OnEventAction::Agent|script_automation_agent_wakeup/);
  // Single-flight is a behavior, not a keyword: the atomic reserve + release
  // logic is covered by the Rust unit test `active_runs_reserve_atomically...`.
  assert.match(rust, /fn reserve\(&mut self, task_id: &str, single_flight: bool\)/);
  assert.match(rust, /struct ActiveRunGuard/);
  assert.match(rust, /capture_incomplete/);
  assert.match(rust, /MAX_CAPTURE_BYTES/);
  assert.match(rust, /rename_all_fields = "camelCase"/);
  assert.match(rust, /should_route/);
  assert.match(rust, /persist\(&state\)\?;\s*\n\s*\*guard = state/);
  assert.match(rust, /fn shutdown\(&self\)[\s\S]*?process\.kill\(\)/);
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
