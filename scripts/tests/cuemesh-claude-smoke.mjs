import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const executable = process.argv[2];
if (!executable) throw new Error('Provide the CueMesh executable path.');
const root = await mkdtemp(join(tmpdir(), 'dcc-desktop-claude-smoke-'));
const manifests = join(root, 'manifests');
const workspace = join(root, 'workspace');
await mkdir(manifests);
await mkdir(workspace);
await copyFile(resolve('scripts/windows/preview.cuemesh.yaml'), join(manifests, 'preview.cuemesh.yaml'));
const token = randomBytes(32).toString('hex');
const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.toUpperCase().startsWith('CUEMESH_')));
const service = spawn(resolve(executable), ['serve', '--mode', 'local', '--bind', '127.0.0.1:0'], {
  windowsHide: true, stdio: 'ignore', env: { ...inherited, CUEMESH_HOME: root, CUEMESH_DIR: manifests,
    CUEMESH_WORKSPACE: workspace, CUEMESH_DATABASE_URL: join(root, 'cue.db'), CUEMESH_TOKEN: token },
});
let spawnError;
service.on('error', (error) => { spawnError = error; });

async function until(operation, label, timeout = 30_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (spawnError) throw spawnError;
    if (service.exitCode !== null) throw new Error(`CueMesh exited while waiting for ${label}.`);
    const result = await operation();
    if (result) return result;
    await delay(250);
  }
  throw new Error(`Timed out waiting for ${label}.`);
}

try {
  const endpoint = await until(async () => {
    try { const data = JSON.parse(await readFile(join(root, 'run', 'cuemesh.endpoint.json'), 'utf8')); return data.pid === service.pid && data; }
    catch { return false; }
  }, 'the isolated service');
  const base = `http://${endpoint.bind}/api/v1`;
  async function request(path, method = 'GET', body) {
    const response = await fetch(`${base}${path}`, { method, headers: { Authorization: `Bearer ${token}`,
      ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    if (!response.ok) throw new Error(`CueMesh request ${path.split('?')[0]} failed: ${response.status} ${await response.text()}`);
    const text = await response.text();
    return text ? JSON.parse(text) : undefined;
  }

  const catalog = await request('/agents/dcc-main/run-options');
  assert.ok(catalog.models?.length, 'Claude must advertise models');
  assert.ok(catalog.efforts?.length, 'Claude must advertise reasoning efforts');
  const chosen = { model: catalog.models[0], effort: catalog.efforts[0], ...(catalog.tiers?.[0] ? { tier: catalog.tiers[0] } : {}) };
  const session = await request('/sessions', 'POST', { agent_id: 'dcc-main' });
  const run = await request(`/sessions/${session.id}/runs`, 'POST', {
    content: 'Reply with exactly: CLAUDE_SMOKE_OK', options: chosen,
  });
  const complete = await until(async () => {
    const result = await request(`/runs/${run.id}`);
    return ['completed', 'failed', 'cancelled'].includes(result.status) && result;
  }, 'the Claude response', 120_000);
  assert.equal(complete.status, 'completed', 'Claude conversation must complete');

  const events = (await request(`/sessions/${session.id}/events.json?after=-1`)).events;
  assert.ok(events.some((event) => event.event_type === 'prompt.started' && event.data.run_id === run.id));
  assert.ok(events.some((event) => event.event_type === 'prompt.delta' && event.data.run_id === run.id), 'Claude must stream output');
  const history = await request(`/sessions/${session.id}/messages`);
  assert.ok(history.messages.some((message) => message.role === 'assistant' && message.content.includes('CLAUDE_SMOKE_OK')));
  console.log(`Claude accepted model ${chosen.model} and effort ${chosen.effort}, streamed a reply, and completed the run.`);
} finally {
  if (service.exitCode === null && service.pid) {
    service.kill();
    await Promise.race([new Promise((resolveExit) => service.once('exit', resolveExit)), delay(5000)]);
  }
}
