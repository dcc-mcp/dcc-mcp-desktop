import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { copyFile, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { supportsCueMeshConversation } from '../../src/windows/main/cuemesh/chatRequests.ts';
import { managedWorkBuddyRuntime } from '../../src/windows/main/cuemesh/managedWorkBuddyRuntime.ts';

if (!process.argv[2] || (process.argv[3] && !['--initialize', '--component', '--component-auth'].includes(process.argv[3]))) {
  throw new Error('Usage: node scripts/tests/cuemesh-workbuddy-readiness.mjs <cuemesh.exe> [--initialize|--component|--component-auth]');
}
const initialize = process.argv[3] === '--initialize' || process.argv[3] === '--component' || process.argv[3] === '--component-auth';
const executable = resolve(process.argv[2]);
const tempRoot = await realpath(tmpdir());
const root = await realpath(await mkdtemp(join(tempRoot, 'dcc-workbuddy-readiness-')));
const pathWithinTemp = relative(tempRoot, root);
assert.ok(pathWithinTemp && !isAbsolute(pathWithinTemp) && !pathWithinTemp.startsWith('..')
  && basename(root).startsWith('dcc-workbuddy-readiness-'));
const token = randomUUID().replaceAll('-', '') + randomUUID().replaceAll('-', '');
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.toUpperCase().startsWith('CUEMESH_')));
Object.assign(env, { CUEMESH_HOME: root, CUEMESH_TOKEN: token, CUEMESH_WORKSPACE: root });
await copyFile('scripts/windows/preview-workbuddy-acp.cuemesh.yaml', join(root, 'workbuddy.cuemesh.yaml'));
const service = spawn(executable, ['serve', '--dir', root, '--bind', '127.0.0.1:0'], {
  cwd: root, env, windowsHide: true, stdio: 'ignore',
});
let spawnFailed = false;
const closed = new Promise((done) => {
  service.once('exit', () => done(true));
  service.once('error', () => { spawnFailed = true; done(true); });
});
let stopRuntime;
try {
  let endpoint;
  for (let attempt = 0; attempt < 120; attempt += 1) {
    if (spawnFailed || service.exitCode !== null) throw new Error('Isolated CueMesh service exited before readiness');
    try { endpoint = JSON.parse(await readFile(join(root, 'run', 'cuemesh.endpoint.json'), 'utf8')); } catch { /* not ready */ }
    if (endpoint?.pid === service.pid) break;
    await delay(250);
  }
  assert.equal(endpoint?.pid, service.pid, 'the endpoint must belong to the test-owned service');
  assert.match(endpoint.bind, /^127\.0\.0\.1:[0-9]{1,5}$/u, 'the test endpoint must be literal IPv4 loopback');
  assert.ok(Number(endpoint.bind.split(':')[1]) > 0 && Number(endpoint.bind.split(':')[1]) <= 65535, 'the test port must be valid');
  const base = `http://${endpoint.bind}/api/v1`;
  const get = async (path) => {
    const response = await fetch(base + path, { headers: { Authorization: `Bearer ${token}` },
      redirect: 'error', signal: AbortSignal.timeout(5000) });
    assert.equal(response.status, 200, `${path} should be readable`);
    return response.json();
  };
  const [agents, runtimes] = await Promise.all([get('/agents'), get('/runtimes')]);
  const agent = agents.agents.find(({ id }) => id === 'workbuddy-acp');
  const runtime = runtimes.runtimes.find(({ agent_id }) => agent_id === 'workbuddy-acp');
  assert.ok(agent && runtime, 'the test manifest must expose the WorkBuddy Agent and runtime');
  assert.equal(runtime.entrypoints.acp.transport, 'workbuddy-http-acp');
  assert.equal(runtime.entrypoints.acp.available, false, 'an unverified managed runtime must be unavailable');
  assert.equal(managedWorkBuddyRuntime(runtimes.runtimes, agent.id), true,
    'Desktop settings must recognize the real managed runtime discovery contract');
  assert.equal(supportsCueMeshConversation(agent, runtime), false, 'Desktop must not enable unverified chat');
  const status = await get('/agents/workbuddy-acp/workbuddy-http/runtime');
  assert.notEqual(status.stage, 'initialized', 'the readiness check must not start the WorkBuddy runtime');
  if (initialize) {
    assert.equal(status.stage, 'installed', 'the isolated runtime must be installed before initialization');
    const runtimePath = '/agents/workbuddy-acp/workbuddy-http/runtime';
    const requestRuntime = (method, timeout) => fetch(base + runtimePath, {
      method, headers: { Authorization: `Bearer ${token}` }, redirect: 'error', signal: AbortSignal.timeout(timeout),
    });
    // Even if startup times out, request shutdown of only this test-owned runtime.
    stopRuntime = async () => {
      const response = await requestRuntime('DELETE', 10_000);
      assert.equal(response.status, 204, 'the isolated managed runtime must stop');
    };
    if (process.argv[3] === '--component' || process.argv[3] === '--component-auth') {
      const { testWorkbuddySettings } = await import('./workbuddy-settings-component.mjs');
      await testWorkbuddySettings({ baseUrl: `http://${endpoint.bind}`, token, agent, runtime,
        testAuth: process.argv[3] === '--component-auth' });
      assert.equal((await get(runtimePath)).stage, process.argv[3] === '--component-auth' ? 'installed' : 'initialized');
    } else {
      const started = await requestRuntime('POST', 100_000);
      assert.equal(started.status, 200, 'the isolated managed runtime must initialize');
      assert.equal((await started.json()).stage, 'initialized');
    }
    const updated = await get('/runtimes');
    const activeRuntime = updated.runtimes.find(({ agent_id }) => agent_id === agent.id);
    assert.equal(activeRuntime?.entrypoints.acp.stage, process.argv[3] === '--component-auth' ? 'stopped' : 'initialized');
    assert.equal(managedWorkBuddyRuntime(updated.runtimes, agent.id), true,
      'Desktop settings must recognize the initialized runtime');
    assert.equal(supportsCueMeshConversation(agent, activeRuntime), false,
      'initialization alone must not enable unverified chat');
    if (process.argv[3] !== '--component-auth') {
      const auth = await get('/agents/workbuddy-acp/workbuddy-http/auth');
      assert.equal(auth.status, 'unknown');
      assert.ok(auth.methods.includes('external'), 'the official external login method must be advertised');
    }
    console.log(process.argv[3] === '--component-auth'
      ? 'Desktop settings observed an official action and confirmed cancellation; browser opening was mocked and no login completed.'
      : process.argv[3] === '--component'
      ? 'Desktop settings started the isolated runtime and displayed the unverified login entry; no login was started.'
      : 'Desktop recognized the initialized managed runtime and its login method; no login was started.');
  } else {
    console.log('Desktop recognized the actual managed WorkBuddy runtime; unverified chat remains unavailable. Runtime was not started.');
  }
} finally {
  let cleanupFailed = false;
  if (stopRuntime) {
    try { await stopRuntime(); } catch { cleanupFailed = true; }
  }
  if (service.exitCode === null) service.kill();
  let timeout;
  const exited = await Promise.race([closed, new Promise((done) => { timeout = setTimeout(() => done(false), 5000); })]);
  clearTimeout(timeout);
  if (!exited) throw new Error('Isolated CueMesh service did not exit; test directory was retained');
  if (cleanupFailed) throw new Error('Isolated WorkBuddy runtime stop could not be confirmed; test directory was retained');
  await rm(root, { recursive: true, force: true });
}
