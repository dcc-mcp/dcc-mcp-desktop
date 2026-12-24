import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { watchRun } from '../../src/windows/main/cuemesh/watchRun.ts';

const executableArgument = process.argv[2];
if (!executableArgument) {
  throw new Error('Usage: vx node scripts/tests/cuemesh-subagents-desktop.mjs <cuemesh.exe>');
}

const executable = resolve(executableArgument);
const tempRoot = await realpath(tmpdir());
const root = await realpath(await mkdtemp(join(tempRoot, 'dcc-desktop-subagents-')));
const relativeRoot = relative(tempRoot, root);
assert.ok(relativeRoot && !isAbsolute(relativeRoot) && !relativeRoot.startsWith('..') &&
  basename(root).startsWith('dcc-desktop-subagents-'), 'fixture directory must remain inside the temporary directory');
const manifests = join(root, 'manifests');
const workspace = join(root, 'workspace');
const fixtureRoot = join(root, 'agent-state');
const database = join(root, 'cuemesh.sqlite');
const endpointFile = join(root, 'run', 'cuemesh.endpoint.json');
const runtimeFixture = resolve('tests/fixtures/cuemesh-subagent-runtime.mjs');
const token = randomUUID().replaceAll('-', '') + randomUUID().replaceAll('-', '');
let service;
let serviceClosed;
let serviceOutput = '';

function capture(chunk) {
  serviceOutput = `${serviceOutput}${chunk}`.slice(-32_768);
}

function runtimeAgent(id, kind, role) {
  return {
    id,
    type: 'generic',
    name: `${kind[0].toUpperCase()}${kind.slice(1)} fixture`,
    instructions: `${kind.toUpperCase()}_INSTRUCTIONS`,
    capabilities: { sessions: 'supported', acp: 'supported', skills: 'supported' },
    skills: { items: [{ ref: 'active' }, { ref: 'other' }] },
    entrypoints: {
      acp: {
        command: [process.execPath, runtimeFixture, kind, fixtureRoot],
        cwd: workspace,
        protocol: 'claude-cli',
        [`delegation_${role}`]: true,
      },
    },
  };
}

async function waitForServiceExit(timeoutMs) {
  if (!service || service.exitCode !== null || service.signalCode !== null) return true;
  return Promise.race([
    serviceClosed.then(() => true),
    delay(timeoutMs, false),
  ]);
}

function terminateOwnedProcessTree() {
  if (!service || service.exitCode !== null || service.signalCode !== null) return;
  if (process.platform === 'win32') {
    const script = String.raw`
$rootPid = [int]$env:DCC_MCP_TEST_SERVICE_PID
$all = @(Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId)
$byParent = @{}
foreach ($process in $all) {
  $parentId = [int]$process.ParentProcessId
  if (!$byParent.ContainsKey($parentId)) { $byParent[$parentId] = [Collections.Generic.List[int]]::new() }
  $byParent[$parentId].Add([int]$process.ProcessId)
}
$descendants = [Collections.Generic.List[int]]::new()
$pending = [Collections.Generic.Queue[int]]::new()
$pending.Enqueue($rootPid)
while ($pending.Count -gt 0) {
  $parentId = $pending.Dequeue()
  if (!$byParent.ContainsKey($parentId)) { continue }
  foreach ($childId in $byParent[$parentId]) {
    $descendants.Add($childId)
    $pending.Enqueue($childId)
  }
}
$ids = $descendants.ToArray()
[Array]::Reverse($ids)
foreach ($childId in $ids) { Stop-Process -Id $childId -Force -ErrorAction SilentlyContinue }
Stop-Process -Id $rootPid -Force -ErrorAction SilentlyContinue
`;
    const result = spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8',
      windowsHide: true,
      env: { ...process.env, DCC_MCP_TEST_SERVICE_PID: String(service.pid) },
    });
    if (result.status !== 0 && service.exitCode === null && service.signalCode === null) {
      service.kill();
    }
    return;
  }
  try {
    process.kill(-service.pid, 'SIGTERM');
  } catch {
    service.kill('SIGTERM');
  }
}

async function terminateService() {
  if (!service || service.exitCode !== null || service.signalCode !== null) {
    service?.stdout?.destroy();
    service?.stderr?.destroy();
    return;
  }
  terminateOwnedProcessTree();
  if (!(await waitForServiceExit(5_000))) {
    service.kill('SIGKILL');
    await waitForServiceExit(5_000);
  }
  service.stdout?.destroy();
  service.stderr?.destroy();
}

let verificationError;
try {
  await Promise.all([mkdir(manifests), mkdir(workspace), mkdir(fixtureRoot)]);
  const manifest = {
    apiVersion: 'cuemesh.dev/v1',
    kind: 'Team',
    metadata: { name: 'desktop-subagent-contract' },
    catalogs: {
      skills: [
        { id: 'active', prompt_guidance: 'SKILL_GUIDANCE_ON' },
        { id: 'other', prompt_guidance: 'SKILL_GUIDANCE_OFF' },
      ],
    },
    agents: [
      runtimeAgent('main', 'main', 'parent'),
      runtimeAgent('child-alpha', 'alpha', 'target'),
      runtimeAgent('child-beta', 'beta', 'target'),
    ],
  };
  await writeFile(join(manifests, 'desktop-subagents.cuemesh.yaml'), JSON.stringify(manifest));

  const inherited = Object.fromEntries(Object.entries(process.env)
    .filter(([key]) => !key.toUpperCase().startsWith('CUEMESH_')));
  service = spawn(executable, [
    'serve', '--mode', 'local', '--bind', '127.0.0.1:0',
    '--dir', manifests, '--database', database,
  ], {
    cwd: root,
    detached: process.platform !== 'win32',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...inherited,
      CUEMESH_HOME: root,
      CUEMESH_DIR: manifests,
      CUEMESH_WORKSPACE: workspace,
      CUEMESH_DATABASE_URL: database,
      CUEMESH_TOKEN: token,
      CUEMESH_AUTO_UPGRADE: 'off',
    },
  });
  serviceClosed = new Promise((resolveClose) => service.once('close', resolveClose));
  service.stdout.on('data', capture);
  service.stderr.on('data', capture);

  async function until(operation, label, timeout = 30_000) {
    const deadline = Date.now() + timeout;
    let lastError;
    while (Date.now() < deadline) {
      if (service.exitCode !== null) {
        throw new Error(`CueMesh exited while waiting for ${label}.\n${serviceOutput}`);
      }
      try {
        const value = await operation();
        if (value) return value;
      } catch (error) {
        lastError = error;
      }
      await delay(100);
    }
    throw new Error(`Timed out waiting for ${label}.${lastError ? `\n${lastError}` : ''}`);
  }

  const endpoint = await until(async () => {
    try {
      const value = JSON.parse(await readFile(endpointFile, 'utf8'));
      return value.pid === service.pid ? value : undefined;
    } catch {
      return undefined;
    }
  }, 'the isolated CueMesh endpoint');
  const base = `http://${endpoint.bind}/api/v1`;

  async function api(path, { method = 'GET', body, headers = {}, expected } = {}) {
    const response = await fetch(base + path, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(10_000),
    });
    const text = await response.text();
    let data;
    try {
      data = text ? JSON.parse(text) : undefined;
    } catch {
      data = text;
    }
    if (expected !== undefined ? response.status !== expected : !response.ok) {
      throw new Error(`CueMesh ${method} ${path.split('?')[0]} returned ${response.status}: ${text}`);
    }
    return { status: response.status, data };
  }

  const createRun = (sessionId, content, options = {}) => api(`/sessions/${sessionId}/runs`, {
    method: 'POST',
    headers: { 'Idempotency-Key': randomUUID() },
    body: { content, options, context: null },
  });
  const getRun = async (runId) => (await api(`/runs/${runId}`)).data;
  const getMessages = async (sessionId) => (await api(`/sessions/${sessionId}/messages`)).data;
  const getEvents = async (sessionId, after = -1) =>
    (await api(`/sessions/${sessionId}/events.json?after=${after}`)).data;
  const getSubagents = async (sessionId) => (await api(`/sessions/${sessionId}/subagents`)).data;

  const runtime = (await api('/runtime')).data;
  assert.equal(runtime.product, 'CueMesh');
  assert.equal(runtime.api_version, 'v1');
  const { runtimes } = (await api('/runtimes')).data;
  const mainRuntime = runtimes.find(({ agent_id: agentId }) => agentId === 'main');
  const alphaRuntime = runtimes.find(({ agent_id: agentId }) => agentId === 'child-alpha');
  assert.equal(mainRuntime?.subagents?.parent, true);
  assert.equal(alphaRuntime?.subagents?.target, true);

  const skillCatalog = (await api('/agents/main/skills')).data;
  assert.ok(skillCatalog.prompt_guidance?.includes('active'), 'the current Agent must advertise the selected guidance');
  assert.ok(skillCatalog.prompt_guidance?.includes('other'), 'the fixture must expose the unselected guidance too');
  const skillSession = (await api('/sessions', { method: 'POST', body: { agent_id: 'main' }, expected: 201 })).data;
  const skillRun = (await createRun(skillSession.id, 'verify selected guidance', { skill_ids: ['active'] })).data;
  const selectedSkillRun = await until(async () => {
    const result = await getRun(skillRun.id);
    return ['completed', 'failed', 'cancelled'].includes(result.status) ? result : undefined;
  }, 'the per-run Skill selection');
  assert.equal(selectedSkillRun.status, 'completed', selectedSkillRun.error || 'Skill fixture failed');
  assert.ok(selectedSkillRun.output?.includes('SKILL_SELECTION_OK'));

  const parent = (await api('/sessions', {
    method: 'POST', body: { agent_id: 'main' }, expected: 201,
  })).data;
  const parentRun = (await createRun(parent.id,
    'Please create two subagents to validate the Desktop contract.')).data;
  await until(async () => (await getRun(parentRun.id)).status === 'completed', 'the parent plan run');
  const initial = await until(async () => {
    const state = await getSubagents(parent.id);
    return state.children?.length === 2 ? state : undefined;
  }, 'two managed child sessions');
  assert.equal(initial.proposal, null);
  assert.equal(new Set(initial.children.map(({ session_id: id }) => id)).size, 2);
  assert.equal(new Set(initial.children.map(({ run_id: id }) => id)).size, 2);
  for (const child of initial.children) {
    assert.equal(child.mode, 'cuemesh-managed');
    assert.equal(child.can_continue, true);
    const childState = await getSubagents(child.session_id);
    assert.equal(childState.parent.session_id, parent.id);
    assert.equal(childState.parent.proposal_id, child.proposal_id);
    assert.equal(childState.parent.mode, 'cuemesh-managed');
    assert.equal(childState.parent.can_continue, true);
  }

  const proposalId = initial.children[0].proposal_id;
  const repeated = (await api(`/sessions/${parent.id}/subagents`, {
    method: 'POST', body: { proposal_id: proposalId },
  })).data;
  assert.deepEqual(
    new Set(repeated.children.map(({ run_id: id }) => id)),
    new Set(initial.children.map(({ run_id: id }) => id)),
  );
  const createdEvents = (await getEvents(parent.id)).events
    .filter(({ event_type: type }) => type === 'subagent.created');
  assert.equal(createdEvents.length, 2);

  const alpha = initial.children.find(({ label }) => label === 'alpha');
  const beta = initial.children.find(({ label }) => label === 'beta');
  assert.ok(alpha && beta);
  await until(() => access(join(fixtureRoot, 'held-beta')).then(() => true, () => false),
    'the concurrent beta child');

  async function consumeRun(runId, expectedOutput) {
    const events = [];
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30_000);
    let completed;
    try {
      completed = await watchRun({
        runId,
        cursor: -1,
        signal: controller.signal,
        load: async (cursor) => Promise.all([getRun(runId), getEvents(alpha.session_id, cursor)]),
        onEvents: (page) => events.push(...page),
        onDisconnect: () => {},
        onReconnect: () => {},
      });
    } finally {
      clearTimeout(timer);
    }
    assert.equal(completed?.status, 'completed');
    assert.ok(events.some(({ event_type: type, data }) =>
      type === 'prompt.delta' && typeof data.delta === 'string' && data.delta.length > 0));
    const finalRun = await getRun(runId);
    assert.ok(finalRun.output?.includes(expectedOutput), JSON.stringify(finalRun));
    return events;
  }

  await consumeRun(alpha.run_id, 'CHILD_ALPHA_RESULT');
  const parentCursor = (await getEvents(parent.id)).next_after;
  const followupResponse = await createRun(alpha.session_id, 'follow up');
  const followup = followupResponse.data;
  assert.notEqual(followup.id, alpha.run_id, JSON.stringify(followupResponse));
  await consumeRun(followup.id, 'CHILD_ALPHA_FOLLOWUP_OK');
  const notification = await until(async () => {
    const page = await getEvents(parent.id, parentCursor);
    return page.events.find(({ event_type: type, data }) =>
      type === 'subagent.result' && data.run_id === followup.id);
  }, 'the follow-up result notification');
  assert.equal(notification.data.session_id, alpha.session_id);
  assert.equal(notification.data.proposal_id, proposalId);
  assert.match(notification.data.message_id, /^msg_/);
  assert.ok((await getMessages(alpha.session_id)).messages.some((message) =>
    message.id === notification.data.message_id
      && message.role === 'assistant'
      && message.content === 'CHILD_ALPHA_FOLLOWUP_OK'));
  const replay = await getEvents(parent.id, parentCursor);
  assert.ok(replay.events.some((event) => event.seq === notification.seq
    && event.event_type === 'subagent.result'
    && event.data.message_id === notification.data.message_id));

  await until(() => access(join(fixtureRoot, 'held-beta')).then(() => true, () => false),
    'the running beta child before cancellation');
  const betaPath = `/sessions/${parent.id}/subagents/${beta.session_id}`;
  const displayed = (await api(betaPath)).data;
  assert.equal(displayed.parent_session_id, parent.id);
  assert.equal(displayed.subagent.run_id, beta.run_id);
  // Another client adds a turn between inspection and the operator's stop.
  const queued = (await api(`${betaPath}/messages`, {
    method: 'POST', body: { message: 'check the queued turn' },
  })).data;
  assert.notEqual(queued.run_id, beta.run_id);
  assert.equal(queued.subagent.session_id, beta.session_id);
  assert.equal(queued.subagent.run_id, queued.run_id);
  assert.equal((await getRun(queued.run_id)).status, 'queued');
  const ack = (await api(`/runs/${displayed.subagent.run_id}/cancel`, { method: 'POST' })).data;
  assert.equal(ack.id, beta.run_id);
  assert.equal(ack.agent_id, beta.agent_id);
  assert.equal(ack.session_id, beta.session_id);
  assert.ok(['cancel_requested', 'cancelled'].includes(ack.status));
  const cancelled = await until(async () => {
    const run = await getRun(beta.run_id);
    return run.status === 'cancelled' ? run : undefined;
  }, 'the cancelled beta child');
  assert.equal(cancelled.id, beta.run_id);
  // This CLI fixture was already dispatched. Its external outcome cannot be
  // established, so CueMesh must not run a dependent prompt or report success.
  assert.equal(cancelled.needs_reconciliation, true);
  const dependent = await getRun(queued.run_id);
  assert.equal(dependent.status, 'cancelled');
  assert.equal(dependent.attempts, 0);
  assert.match(dependent.error, /^blocked_by_uncertain_predecessor:/);
  assert.equal((await getRun(alpha.run_id)).status, 'completed');
  const terminal = await getSubagents(parent.id);
  assert.equal(terminal.children.find(({ run_id: id }) => id === queued.run_id)?.status, 'cancelled');
  const finalEvents = (await getEvents(parent.id)).events;
  assert.ok(!finalEvents.some(event => event.event_type === 'subagent.result'
    && [queued.run_id, beta.run_id].includes(event.data.run_id)));

  const sha256 = createHash('sha256').update(await readFile(executable)).digest('hex').toUpperCase();
  const version = spawnSync(executable, ['--version'], { encoding: 'utf8', windowsHide: true });
  assert.equal(version.status, 0, version.stderr);
  assert.match(version.stdout.trim(), /^cuemesh \d+\.\d+\.\d+$/);
  console.log(`CueMesh Desktop subagent contract passed with ${version.stdout.trim()} (${sha256}).`);
  console.log('Covered advertised per-run Skill guidance, parent/child polling, Desktop stream watching, idempotent start, continuation notification replay, and cancellation.');
} catch (error) {
  verificationError = error instanceof Error ? error : new Error(String(error));
} finally {
  await terminateService().catch(() => {});
  if (verificationError && serviceOutput.trim()) {
    verificationError.message += `\nCueMesh service log:\n${serviceOutput.trim()}`;
  }
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => {});
}

if (verificationError) throw verificationError;
