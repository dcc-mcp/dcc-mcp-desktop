import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const executable = process.argv[2];
if (!executable) throw new Error('Provide the CueMesh executable path.');
const root = await mkdtemp(join(tmpdir(), 'dcc-desktop-codex-smoke-'));
const manifests = join(root, 'manifests');
const workspace = join(root, 'workspace');
await mkdir(manifests);
await mkdir(workspace);
await copyFile(resolve('scripts/windows/preview-codex.cuemesh.yaml'), join(manifests, 'preview-codex.cuemesh.yaml'));
const token = randomBytes(32).toString('hex');
const service = spawn(resolve(executable), ['serve', '--mode', 'local', '--bind', '127.0.0.1:0'], {
  windowsHide: true, stdio: 'ignore', env: { ...process.env, CUEMESH_HOME: root, CUEMESH_DIR: manifests,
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
  const session = await request('/sessions', 'POST', { agent_id: 'codex' });
  const path = `/sessions/${session.id}/acp-options`;
  const coldStart = performance.now();
  let options = (await request(path)).configOptions;
  const coldReadMs = performance.now() - coldStart;
  const model = options.find((option) => option.category === 'model');
  assert.ok(model && model.currentValue, 'Codex must advertise a confirmed model');
  const hotStart = performance.now();
  const hotOptions = (await request(path)).configOptions;
  const hotReadMs = performance.now() - hotStart;
  assert.equal(hotOptions.find((option) => option.id === model.id)?.currentValue, model.currentValue);
  options = (await request(path, 'PUT', { configId: model.id, value: model.currentValue })).configOptions;
  const effort = options.find((option) => option.category === 'thought_level');
  assert.ok(effort?.options?.length, 'Codex must advertise reasoning efforts');
  const choice = effort.options.find((item) => item.value !== effort.currentValue) ?? effort.options[0];
  options = (await request(path, 'PUT', { configId: effort.id, value: choice.value })).configOptions;
  assert.equal(options.find((item) => item.id === effort.id)?.currentValue, choice.value);
  const run = await request(`/sessions/${session.id}/runs`, 'POST', { content: 'Reply with exactly: CODEX_SMOKE_OK' });
  const complete = await until(async () => {
    const result = await request(`/runs/${run.id}`);
    return ['completed', 'failed', 'cancelled'].includes(result.status) && result;
  }, 'the Codex response', 120_000);
  assert.equal(complete.status, 'completed', 'Codex conversation must complete');
  const events = (await request(`/sessions/${session.id}/events.json?after=-1`)).events;
  const receipt = events.find((event) => event.event_type === 'prompt.options.accepted' && event.data.run_id === run.id);
  assert.ok(receipt, 'Codex must acknowledge options for this run');
  assert.equal(receipt.data.model, model.currentValue);
  assert.equal(receipt.data.effort, choice.value);
  assert.ok(events.some((event) => event.event_type === 'prompt.delta' && event.data.run_id === run.id), 'Codex must stream output');
  const history = await request(`/sessions/${session.id}/messages`);
  assert.ok(history.messages.some((message) => message.role === 'assistant' && message.content.includes('CODEX_SMOKE_OK')));
  const after = (await request(path)).configOptions;
  assert.equal(after.find((item) => item.id === model.id)?.currentValue, model.currentValue);
  assert.equal(after.find((item) => item.id === effort.id)?.currentValue, choice.value);
  console.log(`Codex model options: cold read ${Math.round(coldReadMs)} ms, immediate repeat ${Math.round(hotReadMs)} ms (single run).`);
  console.log('Codex confirmed model and reasoning effort, streamed a reply, and retained the session settings.');
} finally {
  if (service.exitCode === null && service.pid) {
    service.kill();
    await Promise.race([new Promise((resolveExit) => service.once('exit', resolveExit)), delay(5000)]);
  }
}
