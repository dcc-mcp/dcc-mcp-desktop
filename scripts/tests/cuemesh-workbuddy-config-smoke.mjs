import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const executable = process.argv[2];
if (!executable) throw new Error('Provide the CueMesh executable path.');
const root = await mkdtemp(join(tmpdir(), 'dcc-desktop-enterprise-config-'));
const manifests = join(root, 'manifests');
const workspace = join(root, 'workspace');
await mkdir(manifests);
await mkdir(workspace);
await copyFile(resolve('scripts/windows/preview-workbuddy-enterprise.cuemesh.yaml'), join(manifests, 'enterprise.cuemesh.yaml'));
const gatewayToken = randomBytes(32).toString('hex');
const secret = `fixture-token-${randomBytes(16).toString('hex')}`;
const session = `fixture-session-${randomBytes(8).toString('hex')}`;
const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.toUpperCase().startsWith('CUEMESH_')));
let service;
let spawnError;
let base;

async function start() {
  spawnError = undefined;
  service = spawn(resolve(executable), ['serve', '--mode', 'local', '--bind', '127.0.0.1:0'], {
    windowsHide: true, stdio: 'ignore', env: { ...inherited, CUEMESH_HOME: root, CUEMESH_DIR: manifests,
      CUEMESH_WORKSPACE: workspace, CUEMESH_DATABASE_URL: join(root, 'cue.db'), CUEMESH_TOKEN: gatewayToken },
  });
  service.on('error', (error) => { spawnError = error; });
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (spawnError) throw spawnError;
    if (service.exitCode !== null) throw new Error('CueMesh exited during startup.');
    try {
      const endpoint = JSON.parse(await readFile(join(root, 'run', 'cuemesh.endpoint.json'), 'utf8'));
      if (endpoint.pid === service.pid) { base = `http://${endpoint.bind}/api/v1`; return; }
    } catch { /* Endpoint has not been published yet. */ }
    await delay(100);
  }
  throw new Error('Timed out waiting for the isolated CueMesh service.');
}

async function stop() {
  if (service?.exitCode === null && service.pid) {
    service.kill();
    await Promise.race([new Promise((resolveExit) => service.once('exit', resolveExit)), delay(5000)]);
  }
}

async function request(path, method = 'GET', body, authenticated = true) {
  const response = await fetch(`${base}${path}`, { method, headers: { ...(authenticated ? { Authorization: `Bearer ${gatewayToken}` } : {}),
    ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const text = await response.text();
  return { status: response.status, cache: response.headers.get('cache-control'), text, data: text ? JSON.parse(text) : undefined };
}

try {
  await start();
  const path = '/agents/workbuddy-enterprise/workbuddy-enterprise/connection';
  assert.equal((await request(path, 'GET', undefined, false)).status, 401);
  const initial = await request(path);
  assert.equal(initial.data.configured, false);
  assert.equal(initial.data.runtime_configurable, true);
  const saved = await request(path, 'PUT', { agent_url: 'https://00000000000000000000000000.ma.workbuddy.cn', session_id: session, token: secret });
  assert.equal(saved.status, 200);
  assert.equal(saved.data.configured, true);
  assert.equal(saved.data.source, 'memory');
  assert.match(saved.cache, /no-store/);
  const status = await request(path);
  assert.ok(!status.text.includes(secret) && !status.text.includes(session));
  const runtime = await request('/runtimes');
  assert.equal(runtime.data.runtimes.find((item) => item.agent_id === 'workbuddy-enterprise').entrypoints.acp.available, true);
  for (const name of ['cue.db', 'cue.db-wal', 'cue.db-shm']) {
    const bytes = await readFile(join(root, name)).catch(() => Buffer.alloc(0));
    assert.ok(!bytes.includes(secret) && !bytes.includes(session), `${name} must not contain remote credentials`);
  }
  assert.equal((await request(path, 'DELETE')).data.configured, false);
  assert.equal((await request(path, 'PUT', { agent_url: 'https://00000000000000000000000000.ma.workbuddy.cn', session_id: session, token: secret })).status, 200);
  await stop();
  await start();
  const afterRestart = await request(path);
  assert.equal(afterRestart.data.configured, false);
  assert.ok(!afterRestart.text.includes(secret) && !afterRestart.text.includes(session));
  console.log('WorkBuddy template configuration, authentication, redaction, clear, and restart passed without a cloud connection.');
} finally { await stop(); }
