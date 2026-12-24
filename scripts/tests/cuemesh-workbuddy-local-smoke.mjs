import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const executable = process.argv[2];
if (!executable) throw new Error('Provide the CueMesh executable path.');
const root = await mkdtemp(join(tmpdir(), 'dcc-desktop-workbuddy-local-'));
const manifests = join(root, 'manifests');
const workspace = join(root, 'workspace');
await mkdir(manifests); await mkdir(workspace);
await copyFile(resolve('scripts/windows/preview-workbuddy-local.cuemesh.yaml'), join(manifests, 'local.cuemesh.yaml'));
const token = randomBytes(32).toString('hex');
const secret = `fixture-secret-${randomBytes(16).toString('hex')}`;
const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.toUpperCase().startsWith('CUEMESH_')));
const service = spawn(resolve(executable), ['serve', '--mode', 'local', '--bind', '127.0.0.1:0'], {
  windowsHide: true, stdio: 'ignore', env: { ...inherited, CUEMESH_HOME: root, CUEMESH_DIR: manifests,
    CUEMESH_WORKSPACE: workspace, CUEMESH_DATABASE_URL: join(root, 'cue.db'), CUEMESH_TOKEN: token },
});
let spawnError;
service.on('error', (error) => { spawnError = error; });
let base;
async function request(path, method = 'GET', body, authenticated = true) {
  const response = await fetch(`${base}${path}`, { method, headers: { ...(authenticated ? { Authorization: `Bearer ${token}` } : {}),
    ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const text = await response.text();
  return { status: response.status, text, data: text ? JSON.parse(text) : undefined };
}
try {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (spawnError) throw spawnError;
    if (service.exitCode !== null) throw new Error('CueMesh exited during startup.');
    try {
      const endpoint = JSON.parse(await readFile(join(root, 'run', 'cuemesh.endpoint.json'), 'utf8'));
      if (endpoint.pid === service.pid) { base = `http://${endpoint.bind}/api/v1`; break; }
    } catch { /* Wait for this isolated process to publish its endpoint. */ }
    await delay(100);
  }
  assert.ok(base, 'CueMesh endpoint was not published');
  const path = '/connectors/workbuddy-local';
  assert.equal((await request(path, 'GET', undefined, false)).status, 401);
  assert.equal((await request(path)).data.configured, false);
  const saved = await request(path, 'PUT', { client_id: 'fixture-app', client_secret: secret, redirect_uri: 'http://127.0.0.1:1234/callback' });
  assert.equal(saved.status, 200); assert.equal(saved.data.configured, true); assert.equal(saved.data.authorized, false);
  assert.ok(!(await request(path)).text.includes(secret));
  const runtime = await request('/runtimes');
  assert.equal(runtime.data.runtimes.find((item) => item.agent_id === 'workbuddy-local').entrypoints.acp.transport, 'workbuddy-local-assistant');
  const session = await request('/sessions', 'POST', { agent_id: 'workbuddy-local' });
  assert.equal(session.status, 201);
  assert.notEqual((await request(`/sessions/${session.data.id}/workbuddy-local/messages`, 'POST', { content: 'test' })).status, 200);
  const authorization = await request(`${path}/authorization`, 'POST');
  assert.equal(authorization.status, 200);
  assert.equal(new URL(authorization.data.authorization_url).hostname, 'www.workbuddy.cn');
  assert.equal((await request(`${path}/authorization`, 'DELETE')).status, 200);
  assert.equal((await request(path, 'DELETE')).data.configured, false);
  for (const name of ['cue.db', 'cue.db-wal', 'cue.db-shm']) {
    const bytes = await readFile(join(root, name)).catch(() => Buffer.alloc(0));
    assert.ok(!bytes.includes(secret), `${name} must not contain the application secret`);
  }
  console.log('WorkBuddy Local template, authenticated setup, isolated session, cancellation and secret redaction passed; no real OAuth attempted.');
} finally {
  if (service.exitCode === null && service.pid) {
    service.kill();
    await Promise.race([new Promise((done) => service.once('exit', done)), delay(5000)]);
  }
}
