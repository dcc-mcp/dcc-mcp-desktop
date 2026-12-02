import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { prepareSessionReplayPage } from '../../src/windows/main/cuemesh/sessionReplay.ts';
import { watchRun } from '../../src/windows/main/cuemesh/watchRun.ts';

const executable = process.argv[2];
if (!executable) throw new Error('Provide the CueMesh executable path.');
const root = await mkdtemp(join(tmpdir(), 'dcc-desktop-replay-'));
const manifests = join(root, 'manifests');
const workspace = join(root, 'workspace');
await mkdir(manifests);
await mkdir(workspace);
const manifest = {
  apiVersion: 'cuemesh.dev/v1', kind: 'Team', metadata: { name: 'desktop-replay-fixture' },
  agents: [{ id: 'fixture', type: 'workbuddy', name: 'Fixture',
    entrypoints: { acp: { command: [process.execPath, resolve('tests/fixtures/acp-approval-fixture.mjs')], cwd: workspace } },
    capabilities: { sessions: 'supported', acp: 'supported' } }],
};
await writeFile(join(manifests, 'fixture.cuemesh.yaml'), JSON.stringify(manifest));
const token = randomBytes(32).toString('hex');
const service = spawn(resolve(executable), ['serve', '--mode', 'local', '--bind', '127.0.0.1:0'], {
  windowsHide: true, stdio: 'ignore', env: { ...process.env, CUEMESH_HOME: root,
    CUEMESH_DIR: manifests, CUEMESH_WORKSPACE: workspace, CUEMESH_DATABASE_URL: join(root, 'cue.db'), CUEMESH_TOKEN: token },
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
    await delay(100);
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
    if (!response.ok) throw new Error(`CueMesh fixture request failed: ${response.status}`);
    const text = await response.text();
    return text ? JSON.parse(text) : undefined;
  }
  const makeSession = () => request('/sessions', 'POST', { agent_id: 'fixture' });
  const makeRun = (sessionId) => request(`/sessions/${sessionId}/runs`, 'POST', { content: 'Run the isolated fixture.' });
  const getRun = (runId) => request(`/runs/${runId}`);
  const getHistory = (sessionId) => request(`/sessions/${sessionId}/messages`);
  const getEvents = (sessionId, after = -1) => request(`/sessions/${sessionId}/events.json?after=${after}`);
  const waitForApproval = (sessionId, runId) => until(async () => {
    const page = await getEvents(sessionId);
    const approval = page.events.find((event) => event.event_type === 'prompt.approval.requested' && event.data.run_id === runId);
    return approval && { page, approval };
  }, 'the fixture approval');

  const session = await makeSession();
  const run = await makeRun(session.id);
  const { page, approval } = await waitForApproval(session.id, run.id);
  assert.equal((await getRun(run.id)).status, 'running');
  const initial = { cursor: -1, initialized: false, restoring: true, recovered: { runId: run.id, text: '' } };
  await assert.rejects(prepareSessionReplayPage(initial, session.id, page, getRun,
    async () => { throw new Error('simulated history disconnect'); }), /simulated history disconnect/);
  assert.equal(initial.recovered.text, '');
  const replay = await prepareSessionReplayPage(initial, session.id, page, getRun, () => getHistory(session.id));
  assert.equal(replay.state.recovered.text, 'first ');
  assert.ok(replay.history.messages.some((message) => message.id === replay.state.recovered.userMessageId && message.role === 'user'));
  assert.equal(replay.state.approval.approval_id, approval.data.approval_id);
  await request(`/runs/${run.id}/approvals/${approval.data.approval_id}`, 'POST', { option_id: 'allow' });
  const events = [];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30_000);
  let completed;
  try {
    completed = await watchRun({ runId: run.id, cursor: replay.state.cursor, signal: controller.signal,
      load: (cursor) => Promise.all([getRun(run.id), getEvents(session.id, cursor)]),
      onEvents: (next) => events.push(...next), onDisconnect: () => {}, onReconnect: () => {} });
  } finally { clearTimeout(timer); }
  assert.equal(completed?.status, 'completed');
  assert.ok(events.some((event) => event.event_type === 'prompt.approval.resolved'));
  assert.ok(events.some((event) => event.event_type === 'prompt.delta' && event.data.delta === 'second'));
  assert.ok((await getHistory(session.id)).messages.some((message) => message.role === 'assistant' && message.content === 'first second'));

  const second = await makeSession();
  const cancelling = await makeRun(second.id);
  const waiting = await waitForApproval(second.id, cancelling.id);
  await request(`/runs/${cancelling.id}/cancel`, 'POST');
  const cancelled = await until(async () => {
    const result = await getRun(cancelling.id);
    return ['cancelled', 'failed', 'completed'].includes(result.status) && result;
  }, 'cancellation');
  assert.equal(cancelled.status, 'cancelled');
  const lateDecision = await fetch(`${base}/runs/${cancelling.id}/approvals/${waiting.approval.data.approval_id}`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ option_id: 'allow' }),
  });
  assert.equal(lateDecision.status, 404);
  assert.ok(!(await getHistory(second.id)).messages.some((message) => message.role === 'assistant'));
  console.log('Isolated CueMesh stream, replay, explicit approval and cancellation passed.');
} finally {
  if (service.exitCode === null && service.pid) {
    service.kill();
    await Promise.race([new Promise((resolveExit) => service.once('exit', resolveExit)), delay(5000)]);
  }
}
