import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import http from 'node:http';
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
    assert.equal(description.result.commands.readiness.scope, 'connection');
    assert.equal(description.result.commands.readiness.readOnly, true);
    assert.equal(description.result.commands.readiness.mayConsumeQuota, false);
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

    // Exercise read-only readiness diagnostics against a disposable loopback CueMesh fixture
    // (positive, unauthorized, instance mismatch, degraded scheduler, and recovery).
    let tick = 1;
    let schedulerStatus = 'running';
    let requiredToken = 'fixture-secret-private-marker';
    const server = http.createServer((req, res) => {
      const auth = req.headers.authorization || '';
      if (auth !== `Bearer ${requiredToken}`) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'unauthorized' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      if (url.pathname === '/api/v1/daemon/status') {
        res.end(JSON.stringify({ product: 'CueMesh', instance_id: 'inst_diag', version: '0.12.0-test', status: 'running' }));
      } else if (url.pathname === '/api/v1/scheduler') {
        const lastTick = new Date(1_700_000_000_000 + (schedulerStatus === 'running' ? (tick++) * 1000 : 0)).toISOString();
        res.end(JSON.stringify({ product: 'CueMesh', instance_id: 'inst_diag', status: schedulerStatus, last_tick: lastTick }));
      } else if (url.pathname === '/api/v1/accounts/me') {
        res.end(JSON.stringify({ account_id: 'default', subject_id: 'local:test', roles: ['owner'] }));
      } else if (url.pathname === '/api/v1/agents') {
        res.end(JSON.stringify({
          agents: [
            { id: 'codex', available: true, can_chat: true, enabled: true },
            { id: 'offline-agent', available: false, can_chat: true, enabled: true },
          ],
        }));
      } else if (url.pathname === '/api/v1/runtimes') {
        res.end(JSON.stringify({
          runtimes: [
            { agent_id: 'codex', available: true, entrypoints: { acp: { available: true, configured: true, protocol: 'acp' } } },
            { agent_id: 'offline-agent', available: false, access_mode: 'disabled' },
          ],
        }));
      } else if (url.pathname === '/api/v1/sessions') {
        res.end(JSON.stringify({
          sessions: [{ id: 'ses_diag_1', agent_id: 'codex', status: 'open' }],
        }));
      } else {
        res.writeHead(404);
        res.end(JSON.stringify({ error: 'not_found' }));
      }
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const runAsync = (...requests) => new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [entry, ...(requests.length > 1 ? ['--stream'] : [])], {
        cwd: root, windowsHide: true,
        env: { ...(process.env.SystemRoot && { SystemRoot: process.env.SystemRoot }), DCC_MCP_DESKTOP_STARTUP_LOG: join(root, 'events') },
      });
      let stdout = '';
      let stderr = '';
      const timer = setTimeout(() => { child.kill(); reject(new Error('agent-session timed out')); }, 20_000);
      child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
      child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
      child.on('error', err => { clearTimeout(timer); reject(err); });
      child.on('close', code => {
        clearTimeout(timer);
        if (stdout.includes('private-marker')) return reject(new Error('credential leaked to stdout'));
        const replies = stdout.trim() ? stdout.trim().split(/\r?\n/).map(row => JSON.parse(row)) : [];
        resolve({ code, stderr, replies });
      });
      child.stdin.end(requests.map(request => JSON.stringify(request)).join('\n') + '\n');
    });
    try {
      const { port } = server.address();
      const base = { origin: `http://127.0.0.1:${port}`, instanceId: 'inst_diag', token: requiredToken, operation: 'readiness' };
      const readyRes = await runAsync(base);
      assert.equal(readyRes.code, 0, readyRes.stderr);
      const [ready] = readyRes.replies;
      assert.equal(ready.ok, true);
      assert.equal(ready.result.readOnly, true);
      assert.equal(ready.result.mutatedState, false);
      assert.equal(ready.result.connection.scheduler, 'advancing');
      assert.equal(ready.result.connection.version, '0.12.0-test');
      assert.equal(ready.result.runtime.total, 2);
      assert.equal(ready.result.runtime.available, 1);
      assert.equal(ready.result.runtime.unavailable, 1);
      assert.ok(ready.result.capabilities.totalActions >= ready.result.capabilities.callableCount);
      assert.ok(ready.result.capabilities.callableCount > 0);
      assert.ok(ready.result.issues.some(issue => issue.code === 'runtime_unavailable' && issue.target === 'offline-agent'));

      const badTokenRes = await runAsync({ ...base, token: 'wrong-private-marker' });
      assert.equal(badTokenRes.code, 1, badTokenRes.stderr);
      const [badToken] = badTokenRes.replies;
      assert.equal(badToken.ok, false);
      assert.equal(badToken.code, 'forbidden');

      const wrongInstanceRes = await runAsync({ ...base, instanceId: 'inst_wrong' });
      assert.equal(wrongInstanceRes.code, 1, wrongInstanceRes.stderr);
      const [wrongInstance] = wrongInstanceRes.replies;
      assert.equal(wrongInstance.ok, false);
      assert.equal(wrongInstance.code, 'instance_mismatch');

      schedulerStatus = 'degraded';
      const degradedRes = await runAsync(base);
      assert.equal(degradedRes.code, 0, degradedRes.stderr);
      const [degraded] = degradedRes.replies;
      assert.equal(degraded.ok, true);
      assert.equal(degraded.result.connection.scheduler, 'unavailable');
      assert.ok(degraded.result.issues.some(issue => issue.code === 'scheduler_unavailable'));

      schedulerStatus = 'running';
      const recoveredRes = await runAsync(base);
      assert.equal(recoveredRes.code, 0, recoveredRes.stderr);
      const [recovered] = recoveredRes.replies;
      assert.equal(recovered.ok, true);
      assert.equal(recovered.result.connection.scheduler, 'advancing');
      assert.equal(recovered.result.issues.some(issue => issue.code === 'scheduler_unavailable'), false);
    } finally {
      await new Promise(resolve => server.close(resolve));
    }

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
