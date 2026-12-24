import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

if (!process.argv[2]) throw new Error('Provide the CueMesh executable path.');
const executable = resolve(process.argv[2]);
const tempRoot = await realpath(tmpdir());
const root = await realpath(await mkdtemp(join(tempRoot, 'dcc-desktop-main-plugin-')));
const rel = relative(tempRoot, root);
assert.ok(rel && !isAbsolute(rel) && !rel.startsWith('..') && basename(root).startsWith('dcc-desktop-main-plugin-'));
const manifests = join(root, 'manifests');
const workspace = join(root, 'workspace');
const token = randomBytes(32).toString('hex');
const inherited = Object.fromEntries(Object.entries(process.env)
  .filter(([name]) => !name.toUpperCase().startsWith('CUEMESH_') && name.toUpperCase() !== 'DCC_MCP_DESKTOP_CUEMESH_TOKEN'));
let service;

async function start() {
  service = spawn(executable, ['serve', '--mode', 'local', '--bind', '127.0.0.1:0'], {
    windowsHide: true, stdio: 'ignore', env: { ...inherited, CUEMESH_HOME: root, CUEMESH_DIR: manifests,
      CUEMESH_WORKSPACE: workspace, CUEMESH_DATABASE_URL: join(root, 'cue.db'), CUEMESH_TOKEN: token,
      CUEMESH_AUTO_UPGRADE: 'off' },
  });
  let spawnError;
  service.once('error', (error) => { spawnError = error; });
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (spawnError) throw spawnError;
    if (service.exitCode !== null) throw new Error('Isolated CueMesh exited during startup.');
    try {
      const endpoint = JSON.parse(await readFile(join(root, 'run', 'cuemesh.endpoint.json'), 'utf8'));
      if (endpoint.pid === service.pid && /^127\.0\.0\.1:\d+$/.test(endpoint.bind)) return `http://${endpoint.bind}/api/v1`;
    } catch { /* Wait for this process to publish its endpoint. */ }
    await delay(100);
  }
  throw new Error('Isolated CueMesh did not publish its endpoint.');
}

async function stop() {
  if (!service || service.exitCode !== null || service.signalCode !== null) return;
  const stopped = new Promise((resolveExit) => service.once('exit', resolveExit));
  service.kill();
  await Promise.race([stopped, delay(5000)]);
  assert.ok(service.exitCode !== null || service.signalCode !== null, 'fixture service did not stop');
}

async function request(base, path, method = 'GET', body) {
  const response = await fetch(`${base}${path}`, { method, headers: { Authorization: `Bearer ${token}`,
    ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  assert.ok(response.ok, `${method} ${path} returned HTTP ${response.status}`);
  return response.status === 204 ? null : response.json();
}

try {
  await Promise.all([mkdir(manifests), mkdir(workspace)]);
  await copyFile(resolve('scripts/windows/preview.cuemesh.yaml'), join(manifests, 'preview.cuemesh.yaml'));
  let base = await start();
  const registration = { id: 'example.org/desktop-fixture', version: '1.0.0', endpoint: 'https://fixture.invalid/mcp' };
  await request(base, '/plugins/installed', 'POST', registration);
  const connection = await request(base, '/connections', 'POST', { agent_id: 'dcc-main', plugin_id: registration.id });
  assert.equal(connection.agent_id, 'dcc-main');
  assert.equal(connection.plugin_id, registration.id);
  assert.equal(connection.enabled, true);
  assert.ok(connection.id);
  await stop();
  base = await start();
  const installed = await request(base, '/plugins/installed');
  assert.equal(installed.plugins[registration.id].endpoint, registration.endpoint);
  const restored = await request(base, '/connections');
  assert.ok(restored.connections.some((item) => item.id === connection.id && item.agent_id === 'dcc-main'
    && item.plugin_id === registration.id && item.enabled === true), 'main Agent binding must survive restart');
  await request(base, `/connections/${encodeURIComponent(connection.id)}`, 'DELETE');
  const after = await request(base, '/connections');
  assert.ok(after.connections.some((item) => item.id === connection.id && item.enabled === false));
  console.log('PASS default main Agent plugin registration, binding, restart recovery, and unbinding; no plugin endpoint was contacted.');
} finally {
  await stop();
  assert.equal(await realpath(root), root, 'fixture root changed');
  await rm(root, { recursive: true, force: true });
}
