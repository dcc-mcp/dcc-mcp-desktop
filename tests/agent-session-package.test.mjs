import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import { buildAgentSession } from '../scripts/ci/build-agent-session.mjs';

test('the agent command runs outside the project with no dependency tree or saved account', async () => {
  const parent = realpathSync(tmpdir());
  const root = mkdtempSync(join(parent, 'dcc-buddy-agent-test-'));
  try {
    const out = join(root, 'portable');
    const entry = await buildAgentSession(out);
    const run = (...requests) => {
      const probe = spawnSync(process.execPath, [entry, ...(requests.length > 1 ? ['--stream'] : [])], {
        cwd: root, windowsHide: true, encoding: 'utf8', timeout: 20_000,
        input: requests.map(request => JSON.stringify(request)).join('\n') + '\n',
        env: { ...(process.env.SystemRoot && { SystemRoot: process.env.SystemRoot }), DCC_MCP_DESKTOP_STARTUP_LOG: join(root, 'events') },
      });
      assert.equal(probe.status, 0, probe.stderr);
      assert.ok(!probe.stdout.includes('private-marker'));
      const replies = probe.stdout.trim().split(/\r?\n/).map(row => JSON.parse(row));
      assert.equal(replies.length, requests.length);
      return replies;
    };
    const contract = { operation: 'describe' };
    const [description] = run(contract);
    assert.equal(description.result.commands.select.scope, 'session');
    assert.equal(description.result.commands.preflight.readOnly, true);
    assert.equal(description.result.commands.preflight.mayConsumeQuota, false);
    assert.equal(description.result.commands.submit.mayConsumeQuota, true);
    assert.equal(description.result.commands.switch.streamOnly, true);
    const replies = run(contract, { origin: 'https://invalid.example', token: 'private-marker', operation: 'targets' }, contract);
    assert.deepEqual(replies.map(result => result.ok), [true, false, true]);
    assert.equal(replies[1].code, 'invalid_input');
    const incident = { pid: 101, kind: 'delivery', status: 403, at: 81, seq: 8, arbitrary: 'private-marker' };
    writeFileSync(join(root, 'events'), 'dcc_buddy_issue ' + JSON.stringify(incident));
    assert.deepEqual(run({ operation: 'diagnostics', pid: 101 })[0].result.incidents,
      [{ kind: 'delivery', status: 403, at: 81, seq: 8 }]);
    assert.ok(!readdirSync(out).includes('node_modules'));
    assert.ok(readFileSync(join(out, 'DCC-Buddy-agent-NOTICES.txt'), 'utf8').includes('i18next'));
    writeFileSync(join(out, 'unrelated'), 'preserved');
    await assert.rejects(buildAgentSession(out), /empty directory/);
    assert.equal(readFileSync(join(out, 'unrelated'), 'utf8'), 'preserved');
  } finally {
    if (dirname(root) === parent && basename(root).startsWith('dcc-buddy-agent-test-') &&
        realpathSync(root) === root) rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
