import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

if (!process.argv[2]) throw new Error('Usage: cuemesh-acp-hook-contract.mjs <cuemesh.exe>');
const executable = resolve(process.argv[2]);
const tempRoot = await realpath(tmpdir());
const root = await realpath(await mkdtemp(join(tempRoot, 'dcc-acp-hook-contract-')));
const relativeRoot = relative(tempRoot, root);
assert.ok(relativeRoot && !isAbsolute(relativeRoot) && !relativeRoot.startsWith('..')
  && basename(root).startsWith('dcc-acp-hook-contract-'));
const modes = ['normal', 'warning', 'text', 'blocked'];
const fixture = resolve('tests/fixtures/acp-hook-contract.mjs');
const manifest = { apiVersion: 'cuemesh.dev/v1', kind: 'Team', agents: modes.map((mode) => ({
  id: mode, type: 'generic', name: mode, capabilities: { sessions: 'supported', acp: 'supported' },
  entrypoints: { acp: { command: [process.execPath, fixture, mode], cwd: root } },
})) };
await writeFile(join(root, 'fixture.cuemesh.yaml'), JSON.stringify(manifest));
const token = randomBytes(32).toString('hex');
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.toUpperCase().startsWith('CUEMESH_')));
Object.assign(env, { CUEMESH_HOME: root, CUEMESH_WORKSPACE: root, CUEMESH_TOKEN: token });
const service = spawn(executable, ['serve', '--dir', root, '--bind', '127.0.0.1:0'],
  { cwd: root, env, windowsHide: true, stdio: 'ignore' });
let spawnFailed = false;
const closed = new Promise((done) => {
  service.once('exit', () => done(true));
  service.once('error', () => { spawnFailed = true; done(true); });
});
let summary;
try {
  let endpoint;
  for (let attempt = 0; attempt < 120; attempt += 1) {
    if (spawnFailed || service.exitCode !== null) throw new Error('Isolated CueMesh service exited before readiness');
    try { endpoint = JSON.parse(await readFile(join(root, 'run', 'cuemesh.endpoint.json'), 'utf8')); } catch { /* not ready */ }
    if (endpoint?.pid === service.pid) break;
    await delay(250);
  }
  assert.equal(endpoint?.pid, service.pid);
  assert.match(endpoint.bind, /^127\.0\.0\.1:[0-9]{1,5}$/u);
  const base = `http://${endpoint.bind}/api/v1`;
  async function request(path, method = 'GET', body) {
    const response = await fetch(base + path, { method, redirect: 'error', signal: AbortSignal.timeout(30_000),
      headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}) });
    if (!response.ok) throw new Error(`Isolated fixture returned HTTP ${response.status}`);
    return response.json();
  }
  const results = {};
  for (const mode of modes) {
    const session = await request('/sessions', 'POST', { agent_id: mode });
    const run = await request(`/sessions/${encodeURIComponent(session.id)}/runs`, 'POST', { content: 'fixture' });
    let result;
    for (let attempt = 0; attempt < 150; attempt += 1) {
      result = await request(`/runs/${encodeURIComponent(run.id)}`);
      if (['completed', 'failed', 'cancelled'].includes(result.status)) break;
      await delay(200);
    }
    if (mode === 'text' && result?.status !== 'completed') {
      const synthesized = /ACP runtime.s UserPromptSubmit hook blocked/i.test(result?.error ?? '');
      throw new Error(`Plain assistant text was rejected; synthesized_hook_block=${synthesized}`);
    }
    assert.equal(result?.status, mode === 'blocked' ? 'failed' : 'completed', `${mode} fixture outcome`);
    if (mode === 'blocked') {
      assert.match(result.error ?? '', /UserPromptSubmit.*blocked/i, 'explicit ACP blocking response must remain an error');
      results.blockedMapping = /ACP runtime.s UserPromptSubmit hook blocked/i.test(result.error ?? '') ? 'sanitized' : 'upstream';
    } else {
      const history = await request(`/sessions/${encodeURIComponent(session.id)}/messages`);
      const expectedText = mode === 'text' ? 'UserPromptSubmit operation blocked by hook: fixture' : 'fixture response';
      assert.ok(history.messages.some((message) => message.role === 'assistant' && message.content === expectedText));
      results[mode] = 'completed';
    }
  }
  summary = `ACP fixture: normal=${results.normal} nonblocking_warning=${results.warning} block_phrase_in_text=${results.text} explicit_block=${results.blockedMapping}.`;
} finally {
  if (service.exitCode === null) service.kill();
  let timeout;
  const exited = await Promise.race([closed, new Promise((done) => { timeout = setTimeout(() => done(false), 5000); })]);
  clearTimeout(timeout);
  if (!exited) throw new Error('Isolated CueMesh did not exit; test directory retained');
  try { await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); }
  catch { throw new Error('Isolated test directory could not be fully removed; it remains for inspection'); }
}
if (summary) console.log(summary);
