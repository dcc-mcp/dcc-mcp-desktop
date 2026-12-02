import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  access, copyFile, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import net from 'node:net';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  supportsCueMeshConversation,
  supportsSessionOptionCategory,
} from '../../src/windows/main/cuemesh/chatRequests.ts';

const execFileAsync = promisify(execFile);
const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = path.resolve(scriptDirectory, '..', '..');
const fixtureRoot = path.join(scriptDirectory, 'provider-fixture');
const executable = path.join(
  process.env.DCC_MCP_PROVIDER_FIXTURE_TARGET_DIR
    ?? path.join(tmpdir(), 'dcc-mcp-desktop-cuemesh-provider-fixture-target'),
  'debug',
  `cuemesh-provider-fixture${process.platform === 'win32' ? '.exe' : ''}`,
);

function configuredBackendRoot() {
  const value = process.env.CUEMESH_BACKEND_ROOT?.trim();
  if (!value) {
    throw new Error(
      'CUEMESH_BACKEND_ROOT must name an explicit CueMesh checkout containing crates/cuemesh-server',
    );
  }
  return path.resolve(value);
}

function isolatedEnvironment(extra = {}) {
  const blocked = new Set([
    'ALL_PROXY', 'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY',
    'DCC_MCP_DESKTOP_CUEMESH_TOKEN',
  ]);
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) => {
    const upper = name.toUpperCase();
    return !upper.startsWith('CUEMESH_') && !blocked.has(upper);
  }));
  return { ...inherited, CUEMESH_FIXTURE_ID: 'loopback-only', ...extra };
}

async function waitForEndpoint(server, root) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (server.spawnError) throw server.spawnError;
    if (server.exitInfo) {
      throw new Error(`Fixture exited during startup (${JSON.stringify(server.exitInfo)}): ${server.stderr}`);
    }
    try {
      const endpoint = JSON.parse(await readFile(path.join(root, 'endpoint.json'), 'utf8'));
      if (endpoint.pid === server.child.pid && endpoint.product === 'CueMesh') return endpoint;
    } catch {
      // The fixture publishes the endpoint after migrations and provider registration.
    }
    await delay(100);
  }
  throw new Error(`Fixture endpoint was not published: ${server.stderr}`);
}

function startFixture(root, manifests, token, environment = {}) {
  const child = spawn(executable, [
    'serve',
    '--manifest-dir', manifests,
    '--data-dir', root,
    '--token', token,
  ], {
    cwd: repositoryRoot,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: isolatedEnvironment(environment),
  });
  const state = { child, stdout: '', stderr: '', spawnError: null, exitInfo: null };
  const append = (stream, chunk) => {
    state[stream] = `${state[stream]}${chunk}`.slice(-64 * 1024);
  };
  child.stdout.on('data', (chunk) => append('stdout', chunk));
  child.stderr.on('data', (chunk) => append('stderr', chunk));
  child.once('error', (error) => { state.spawnError = error; });
  child.once('exit', (code, signal) => { state.exitInfo = { code, signal }; });
  return state;
}

async function stopFixture(server) {
  if (!server || server.exitInfo) return;
  server.child.kill('SIGTERM');
  const deadline = Date.now() + 5_000;
  while (!server.exitInfo && Date.now() < deadline) await delay(50);
  if (!server.exitInfo) {
    server.child.kill('SIGKILL');
    const forcedDeadline = Date.now() + 5_000;
    while (!server.exitInfo && Date.now() < forcedDeadline) await delay(50);
  }
  assert.ok(server.exitInfo, 'fixture process must exit during teardown');
}

function canConnect(address) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: address.host, port: address.port });
    const finish = (reachable) => {
      socket.destroy();
      resolve(reachable);
    };
    socket.setTimeout(500, () => finish(false));
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
}

async function removeWithRetry(target) {
  const details = await lstat(target);
  const [temporaryDirectory, resolvedTarget] = await Promise.all([realpath(tmpdir()), realpath(target)]);
  const samePath = (left, right) => process.platform === 'win32'
    ? left.toLowerCase() === right.toLowerCase()
    : left === right;
  if (!details.isDirectory() || details.isSymbolicLink()
    || !samePath(path.dirname(resolvedTarget), temporaryDirectory)
    || !path.basename(resolvedTarget).startsWith('dcc-desktop-cuemesh-provider-')) {
    throw new Error('Refusing to remove an unrecognized provider fixture directory');
  }
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      await rm(resolvedTarget, { recursive: true, force: true });
      return;
    } catch (error) {
      if (attempt === 19) throw error;
      await delay(100);
    }
  }
}

async function invokeDesktop(baseUrl, token, request, audit) {
  const requestArguments = [
    'request',
    '--base-url', baseUrl,
    '--request', JSON.stringify(request),
  ];
  if (token != null) requestArguments.splice(3, 0, '--token', token);
  const { stdout, stderr } = await execFileAsync(executable, requestArguments, {
    cwd: repositoryRoot,
    windowsHide: true,
    timeout: 30_000,
    maxBuffer: 2 * 1024 * 1024,
    env: isolatedEnvironment(),
  });
  audit?.push(stdout, stderr);
  try {
    return JSON.parse(stdout.trim());
  } catch {
    throw new Error(`Desktop bridge returned invalid JSON: ${stdout}\n${stderr}`);
  }
}

async function desktop(baseUrl, token, request, audit) {
  const result = await invokeDesktop(baseUrl, token, request, audit);
  if (!result.ok) throw new Error(result.error);
  return result.reply.data;
}

function assertNoPrivateValues(content, privateValues, location) {
  const bytes = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8');
  for (const { label, value } of privateValues) {
    assert.equal(bytes.includes(Buffer.from(value, 'utf8')), false, `${location} leaked ${label}`);
  }
}

async function assertTreeHasNoPrivateValues(root, privateValues) {
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const target = path.join(root, entry.name);
    if (entry.isDirectory()) {
      await assertTreeHasNoPrivateValues(target, privateValues);
    } else if (entry.isFile()) {
      assertNoPrivateValues(await readFile(target), privateValues, `persisted file ${entry.name}`);
    }
  }
}

function runtimeFor(payload, agentId) {
  return payload.runtimes.find((runtime) => runtime.agent_id === agentId);
}

function option(payload, id) {
  return payload.configOptions.find((entry) => entry.id === id);
}

async function runEvents(baseUrl, token, sessionId, runId) {
  let cursor = -1;
  const events = [];
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const page = await desktop(baseUrl, token, {
      kind: 'events', session_id: sessionId, after: cursor,
    });
    const related = page.events.filter((event) => event.data?.run_id === runId);
    events.push(...related);
    cursor = page.next_after;
    if (related.some((event) => ['prompt.completed', 'prompt.failed', 'prompt.cancelled'].includes(event.event_type))) {
      return events;
    }
    await delay(75);
  }
  throw new Error(`run ${runId} did not reach a terminal event`);
}

test('Desktop bridge proves provider streaming and WorkBuddy Cloud configuration isolation', {
  timeout: 240_000,
}, async () => {
  const backendRoot = configuredBackendRoot();
  const temporaryRoot = await mkdtemp(path.join(tmpdir(), 'dcc-desktop-cuemesh-provider-'));
  let server;
  let baseUrl;
  let teardown;
  try {
    await access(path.join(backendRoot, 'crates', 'cuemesh-server', 'Cargo.toml'));
    const cargoProject = path.join(temporaryRoot, 'cargo-project');
    await mkdir(cargoProject);
    await mkdir(path.join(cargoProject, 'src'));
    await Promise.all([
      copyFile(path.join(fixtureRoot, 'build.rs'), path.join(cargoProject, 'build.rs')),
      copyFile(path.join(fixtureRoot, 'Cargo.lock'), path.join(cargoProject, 'Cargo.lock')),
      copyFile(path.join(fixtureRoot, 'src', 'main.rs'), path.join(cargoProject, 'src', 'main.rs')),
    ]);
    const tomlPath = backendRoot.replaceAll('\\', '/').replaceAll('"', '\\"');
    const cargoTemplate = await readFile(path.join(fixtureRoot, 'Cargo.toml'), 'utf8');
    const isolatedFixtureManifest = path.join(cargoProject, 'Cargo.toml');
    await writeFile(
      isolatedFixtureManifest,
      cargoTemplate.replaceAll('{{CUEMESH_BACKEND_ROOT}}', tomlPath),
    );
    await execFileAsync('cargo', [
      'build',
      '--offline',
      '--locked',
      '--manifest-path', isolatedFixtureManifest,
      '--bin', 'cuemesh-provider-fixture',
    ], {
      cwd: repositoryRoot,
      windowsHide: true,
      timeout: 180_000,
      maxBuffer: 12 * 1024 * 1024,
      env: isolatedEnvironment({
        CARGO_NET_OFFLINE: 'true',
        CARGO_TARGET_DIR: path.dirname(path.dirname(executable)),
        CUEMESH_BACKEND_ROOT: backendRoot,
        DCC_MCP_DESKTOP_ROOT: repositoryRoot,
      }),
    });

    const manifests = path.join(temporaryRoot, 'manifests');
    const data = path.join(temporaryRoot, 'data');
    await mkdir(manifests);
    await mkdir(data);
    await writeFile(path.join(manifests, 'provider.cuemesh.yaml'), `
apiVersion: cuemesh.dev/v1
kind: Team
metadata: {name: desktop-provider-integration}
agents:
  - id: stream-agent
    type: generic
    name: Streaming fixture
    entrypoints:
      runtime: {provider: stream-fixture}
      acp: {command: [missing-managed-legacy-acp]}
  - id: cloud-memory
    type: workbuddy
    name: WorkBuddy cloud memory fixture
    capabilities: {sessions: supported, acp: supported}
    entrypoints:
      acp:
        protocol: workbuddy-cloud-task-acp
        task_env: CUEMESH_WORKBUDDY_CLOUD_MEMORY_TASK_ID
        token_env: CUEMESH_WORKBUDDY_CLOUD_MEMORY_ACCESS_TOKEN
  - id: cloud-environment
    type: workbuddy
    name: WorkBuddy cloud environment fixture
    capabilities: {sessions: supported, acp: supported}
    entrypoints:
      acp:
        protocol: workbuddy-cloud-task-acp
        task_env: CUEMESH_WORKBUDDY_CLOUD_ENVIRONMENT_TASK_ID
        token_env: CUEMESH_WORKBUDDY_CLOUD_ENVIRONMENT_ACCESS_TOKEN
  - id: unsupported-agent
    type: generic
    name: Unsupported fixture
    entrypoints:
      runtime: {provider: unsupported-fixture}
  - id: unregistered-agent
    type: generic
    name: Unregistered fixture
    entrypoints:
      runtime: {provider: unregistered-fixture}
`, 'utf8');

    const token = 'fixture-token-no-external-credentials';
    const suffix = randomBytes(12).toString('hex');
    const memoryTaskId = `task_memory_${suffix}`;
    const environmentTaskId = `task_environment_${suffix}`;
    const invalidTaskId = `task_invalid_${suffix}`;
    const memoryAccessToken = `virtual-cloud-memory-${randomBytes(18).toString('hex')}`;
    const environmentAccessToken = `virtual-cloud-environment-${randomBytes(18).toString('hex')}`;
    const invalidAccessToken = `virtual-cloud-invalid-${randomBytes(18).toString('hex')}`;
    const delegatedAcpHost = 'delegated.fixture.invalid';
    const privateValues = [
      { label: 'gateway bearer token', value: token },
      { label: 'memory cloud task id', value: memoryTaskId },
      { label: 'environment cloud task id', value: environmentTaskId },
      { label: 'invalid cloud task id', value: invalidTaskId },
      { label: 'memory cloud access token', value: memoryAccessToken },
      { label: 'environment cloud access token', value: environmentAccessToken },
      { label: 'invalid cloud access token', value: invalidAccessToken },
      { label: 'delegated ACP host', value: delegatedAcpHost },
    ];
    server = startFixture(data, manifests, token, {
      CUEMESH_WORKBUDDY_CLOUD_ENVIRONMENT_TASK_ID: environmentTaskId,
      CUEMESH_WORKBUDDY_CLOUD_ENVIRONMENT_ACCESS_TOKEN: environmentAccessToken,
    });
    const endpoint = await waitForEndpoint(server, data);
    assert.equal(endpoint.pid, server.child.pid);
    assert.match(endpoint.bind, /^127\.0\.0\.1:\d+$/);
    baseUrl = `http://${endpoint.bind}`;

    const runtimes = await desktop(baseUrl, token, { kind: 'runtimes' });
    const streamRuntime = runtimeFor(runtimes, 'stream-agent');
    const unsupportedRuntime = runtimeFor(runtimes, 'unsupported-agent');
    const unregisteredRuntime = runtimeFor(runtimes, 'unregistered-agent');
    assert.ok(streamRuntime && unsupportedRuntime && unregisteredRuntime);
    assert.equal(streamRuntime.runtime_provider.capabilities.prompt, true);
    assert.equal(streamRuntime.runtime_provider.capabilities.model_options, true);
    assert.equal(streamRuntime.runtime_provider.capabilities.thought_level_options, true);
    assert.equal(streamRuntime.entrypoints.acp.available, false,
      'the fixture retains an unrelated, unavailable legacy ACP entry');
    for (const feature of [
      'dcc_context', 'reference_images', 'runtime_approvals',
      'subagent_parent', 'subagent_target', 'subagent_dcc_read_target',
    ]) {
      assert.equal(streamRuntime.runtime_provider.capabilities[feature], false,
        `${feature} must remain explicit for managed stream providers`);
    }
    assert.equal(streamRuntime.runtime_provider.id, 'stream-fixture');
    assert.equal(streamRuntime.runtime_provider.registered, true);
    assert.equal(unsupportedRuntime.runtime_provider.id, 'unsupported-fixture');
    assert.equal(unsupportedRuntime.runtime_provider.registered, true);
    assert.equal(unsupportedRuntime.runtime_provider.capabilities.prompt, false);
    assert.equal(unregisteredRuntime.runtime_provider.id, 'unregistered-fixture');
    assert.equal(unregisteredRuntime.runtime_provider.registered, false);
    assert.equal(unregisteredRuntime.runtime_provider.capabilities.prompt, false);

    const streamAgent = { id: 'stream-agent', type: 'generic', capabilities: {} };
    const unsupportedAgent = { id: 'unsupported-agent', type: 'generic', capabilities: {} };
    const unregisteredAgent = { id: 'unregistered-agent', type: 'generic', capabilities: {} };
    assert.equal(supportsCueMeshConversation(streamAgent, streamRuntime), true);
    assert.equal(supportsSessionOptionCategory(streamRuntime, 'model', streamAgent), true);
    assert.equal(supportsSessionOptionCategory(streamRuntime, 'thought_level', streamAgent), true);
    assert.equal(supportsCueMeshConversation(unsupportedAgent, unsupportedRuntime), false);
    assert.equal(supportsCueMeshConversation(unregisteredAgent, unregisteredRuntime), false);

    const cloudAudit = [];
    const cloudMemoryPath = '/api/v1/agents/cloud-memory/workbuddy-cloud/connection';
    for (const authorization of [undefined, 'Bearer wrong-loopback-token']) {
      const response = await fetch(`${baseUrl}${cloudMemoryPath}`, {
        headers: authorization ? { Authorization: authorization } : {},
      });
      const body = await response.text();
      cloudAudit.push(body);
      assert.equal(response.status, 401, 'Cloud connection reads require loopback bearer auth');
    }

    const missingCredential = await invokeDesktop(baseUrl, null, {
      kind: 'workbuddy_cloud_connection', id: 'cloud-memory',
    }, cloudAudit);
    assert.deepEqual(missingCredential, {
      ok: false,
      error: 'WorkBuddy connection settings require an authenticated local CueMesh service',
    });
    const wrongCredential = await invokeDesktop(baseUrl, 'wrong-loopback-token', {
      kind: 'workbuddy_cloud_connection', id: 'cloud-memory',
    }, cloudAudit);
    assert.equal(wrongCredential.ok, false);
    assert.match(wrongCredential.error, /HTTP 401/);
    const localhostCredential = await invokeDesktop(`http://localhost:${new URL(baseUrl).port}`, token, {
      kind: 'workbuddy_cloud_connection', id: 'cloud-memory',
    }, cloudAudit);
    assert.deepEqual(localhostCredential, {
      ok: false,
      error: 'WorkBuddy connection settings require an authenticated local CueMesh service',
    });

    const initialCloudRuntime = runtimeFor(runtimes, 'cloud-memory');
    const environmentCloudRuntime = runtimeFor(runtimes, 'cloud-environment');
    assert.ok(initialCloudRuntime && environmentCloudRuntime);
    assert.equal(initialCloudRuntime.entrypoints.acp.source, 'unconfigured');
    assert.equal(initialCloudRuntime.entrypoints.acp.available, false);
    assert.equal(initialCloudRuntime.entrypoints.acp.runtime_configurable, true);
    assert.equal(initialCloudRuntime.runtime_provider.availability.can_submit, false);
    assert.equal(environmentCloudRuntime.entrypoints.acp.source, 'environment');
    assert.equal(environmentCloudRuntime.entrypoints.acp.available, true);
    assert.equal(environmentCloudRuntime.entrypoints.acp.runtime_configurable, true);
    assert.equal(environmentCloudRuntime.runtime_provider.availability.can_submit, true);

    const initialCloud = await desktop(baseUrl, token, {
      kind: 'workbuddy_cloud_connection', id: 'cloud-memory',
    }, cloudAudit);
    assert.deepEqual(initialCloud, {
      source: 'unconfigured', configured: false, can_submit: false,
      connection: 'unverified', login: 'unknown',
    });

    const configuredCloud = await desktop(baseUrl, token, {
      kind: 'update_workbuddy_cloud_connection',
      id: 'cloud-memory',
      task_id: memoryTaskId,
      access_token: memoryAccessToken,
      delegated_acp_host: delegatedAcpHost,
    }, cloudAudit);
    assert.deepEqual(configuredCloud, {
      source: 'memory', configured: true, can_submit: true,
      connection: 'unverified', login: 'unknown',
    });
    assert.deepEqual(await desktop(baseUrl, token, {
      kind: 'workbuddy_cloud_connection', id: 'cloud-memory',
    }, cloudAudit), configuredCloud);

    const runtimesAfterConfigure = await desktop(baseUrl, token, { kind: 'runtimes' }, cloudAudit);
    const configuredRuntime = runtimeFor(runtimesAfterConfigure, 'cloud-memory');
    assert.equal(configuredRuntime.entrypoints.acp.transport, 'workbuddy-cloud-task-acp');
    assert.equal(configuredRuntime.entrypoints.acp.source, 'memory');
    assert.equal(configuredRuntime.entrypoints.acp.configured, true);
    assert.equal(configuredRuntime.entrypoints.acp.available, true,
      'runtime available must refresh from can_submit after PUT');
    assert.equal(configuredRuntime.runtime_provider.availability.can_submit, true);
    assert.equal(configuredRuntime.runtime_provider.availability.source, 'memory');

    const authorizedRead = await fetch(`${baseUrl}${cloudMemoryPath}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const authorizedBody = await authorizedRead.text();
    cloudAudit.push(authorizedBody);
    assert.equal(authorizedRead.status, 200);
    assert.equal(authorizedRead.headers.get('cache-control'), 'no-store');
    assert.deepEqual(JSON.parse(authorizedBody), configuredCloud);

    const invalidUpdate = await invokeDesktop(baseUrl, token, {
      kind: 'update_workbuddy_cloud_connection',
      id: 'cloud-memory',
      task_id: invalidTaskId,
      access_token: invalidAccessToken,
      delegated_acp_host: `https://${delegatedAcpHost}`,
    }, cloudAudit);
    assert.deepEqual(invalidUpdate, {
      ok: false,
      error: 'CueMesh connection settings returned HTTP 400 Bad Request',
    });
    assert.deepEqual(await desktop(baseUrl, token, {
      kind: 'workbuddy_cloud_connection', id: 'cloud-memory',
    }, cloudAudit), configuredCloud, 'invalid PUT must preserve the previous memory config');
    const runtimesAfterInvalid = await desktop(baseUrl, token, { kind: 'runtimes' }, cloudAudit);
    assert.equal(runtimeFor(runtimesAfterInvalid, 'cloud-memory').entrypoints.acp.available, true,
      'invalid PUT must not clear runtime can_submit');
    assert.equal(
      runtimeFor(runtimesAfterInvalid, 'cloud-memory').runtime_provider.availability.can_submit,
      true,
    );

    const environmentCloud = await desktop(baseUrl, token, {
      kind: 'workbuddy_cloud_connection', id: 'cloud-environment',
    }, cloudAudit);
    assert.deepEqual(environmentCloud, {
      source: 'environment', configured: true, can_submit: true,
      connection: 'unverified', login: 'unknown',
    });
    const clearedEnvironment = await desktop(baseUrl, token, {
      kind: 'clear_workbuddy_cloud_connection', id: 'cloud-environment',
    }, cloudAudit);
    assert.deepEqual(clearedEnvironment, {
      source: 'disabled', configured: false, can_submit: false,
      connection: 'unverified', login: 'unknown',
    });
    assert.deepEqual(await desktop(baseUrl, token, {
      kind: 'workbuddy_cloud_connection', id: 'cloud-environment',
    }, cloudAudit), clearedEnvironment, 'DELETE must override the still-present environment');
    const runtimesAfterClear = await desktop(baseUrl, token, { kind: 'runtimes' }, cloudAudit);
    const clearedRuntime = runtimeFor(runtimesAfterClear, 'cloud-environment').entrypoints.acp;
    assert.equal(clearedRuntime.source, 'disabled');
    assert.equal(clearedRuntime.configured, false);
    assert.equal(clearedRuntime.available, false, 'runtime available must refresh from can_submit after DELETE');
    assert.equal(
      runtimeFor(runtimesAfterClear, 'cloud-environment').runtime_provider.availability.can_submit,
      false,
    );

    assert.deepEqual(await desktop(baseUrl, token, {
      kind: 'clear_workbuddy_cloud_connection', id: 'cloud-memory',
    }, cloudAudit), {
      source: 'disabled', configured: false, can_submit: false,
      connection: 'unverified', login: 'unknown',
    });
    for (const output of cloudAudit) {
      assertNoPrivateValues(output, privateValues, 'Desktop or loopback response/log output');
    }
    assertNoPrivateValues(`${server.stdout}\n${server.stderr}`, privateValues, 'fixture server logs');
    await assertTreeHasNoPrivateValues(data, privateValues);

    const sessionA = await desktop(baseUrl, token, { kind: 'create_session', agent_id: 'stream-agent' });
    const sessionB = await desktop(baseUrl, token, { kind: 'create_session', agent_id: 'stream-agent' });
    assert.notEqual(sessionA.id, sessionB.id);

    const initialA = await desktop(baseUrl, token, { kind: 'session_acp_options', session_id: sessionA.id });
    assert.equal(option(initialA, 'model').currentValue, 'small');
    assert.equal(option(initialA, 'thought_level').currentValue, 'low');

    await desktop(baseUrl, token, {
      kind: 'set_session_acp_option', session_id: sessionA.id, config_id: 'model', value: 'large',
    });
    await desktop(baseUrl, token, {
      kind: 'set_session_acp_option', session_id: sessionA.id, config_id: 'thought_level', value: 'high',
    });
    await desktop(baseUrl, token, {
      kind: 'set_session_acp_option', session_id: sessionB.id, config_id: 'model', value: 'small',
    });
    await desktop(baseUrl, token, {
      kind: 'set_session_acp_option', session_id: sessionB.id, config_id: 'thought_level', value: 'high',
    });

    const isolatedA = await desktop(baseUrl, token, { kind: 'session_acp_options', session_id: sessionA.id });
    const isolatedB = await desktop(baseUrl, token, { kind: 'session_acp_options', session_id: sessionB.id });
    assert.equal(option(isolatedA, 'model').currentValue, 'large');
    assert.equal(option(isolatedA, 'thought_level').currentValue, 'high');
    assert.equal(option(isolatedB, 'model').currentValue, 'small');
    assert.equal(option(isolatedB, 'thought_level').currentValue, 'high');

    const promptA = 'alpha-only-marker';
    const promptB = 'beta-only-marker';
    const runA = await desktop(baseUrl, token, {
      kind: 'create_run', session_id: sessionA.id, content: promptA, key: 'fixture-run-a', options: {},
    });
    const runB = await desktop(baseUrl, token, {
      kind: 'create_run', session_id: sessionB.id, content: promptB, key: 'fixture-run-b', options: {},
    });
    const [eventsA, eventsB] = await Promise.all([
      runEvents(baseUrl, token, sessionA.id, runA.id),
      runEvents(baseUrl, token, sessionB.id, runB.id),
    ]);

    const deltas = (events) => events.filter((event) => event.event_type === 'prompt.delta').map((event) => event.data.delta);
    assert.equal(eventsA.at(-1).event_type, 'prompt.completed');
    assert.equal(eventsB.at(-1).event_type, 'prompt.completed');
    assert.equal(deltas(eventsA).length, 2);
    assert.equal(deltas(eventsB).length, 2);
    assert.equal(deltas(eventsA).join(''), `model=large;thought=high; session=${sessionA.id};prompt=${promptA}`);
    assert.equal(deltas(eventsB).join(''), `model=small;thought=high; session=${sessionB.id};prompt=${promptB}`);

    const historyA = await desktop(baseUrl, token, { kind: 'messages', session_id: sessionA.id });
    const historyB = await desktop(baseUrl, token, { kind: 'messages', session_id: sessionB.id });
    const assistantA = historyA.messages.find((message) => message.role === 'assistant');
    const assistantB = historyB.messages.find((message) => message.role === 'assistant');
    assert.match(assistantA.content, new RegExp(`model=large;thought=high; session=${sessionA.id}`));
    assert.doesNotMatch(assistantA.content, new RegExp(sessionB.id));
    assert.match(assistantB.content, new RegExp(`model=small;thought=high; session=${sessionB.id}`));
    assert.doesNotMatch(assistantB.content, new RegExp(sessionA.id));

    for (const [agentId, providerId] of [
      ['unsupported-agent', 'unsupported-fixture'],
      ['unregistered-agent', 'unregistered-fixture'],
    ]) {
      const session = await desktop(baseUrl, token, { kind: 'create_session', agent_id: agentId });
      const options = await invokeDesktop(baseUrl, token, {
        kind: 'session_acp_options', session_id: session.id,
      });
      const run = await invokeDesktop(baseUrl, token, {
        kind: 'create_run', session_id: session.id, content: `rejected-${agentId}`,
        key: `rejected-${agentId}`, options: {},
      });
      assert.equal(options.ok, false, `${providerId} options must be rejected`);
      assert.match(options.error, /HTTP 501/);
      assert.equal(run.ok, false, `${providerId} prompts must be rejected`);
      assert.match(run.error, /HTTP 501/);
    }
    for (const output of cloudAudit) {
      assertNoPrivateValues(output, privateValues, 'final Desktop or loopback response/log output');
    }
    assertNoPrivateValues(`${server.stdout}\n${server.stderr}`, privateValues, 'final fixture server logs');
    await assertTreeHasNoPrivateValues(data, privateValues);
  } finally {
    if (server) await stopFixture(server);
    teardown = {
      reachable: baseUrl
        ? await canConnect({
          host: new URL(baseUrl).hostname,
          port: Number(new URL(baseUrl).port),
        })
        : false,
      exit: server?.exitInfo,
      output: server ? `${server.stdout}\n${server.stderr}` : '',
    };
    await removeWithRetry(temporaryRoot);
  }

  assert.ok(server);
  assert.equal(teardown.reachable, false, 'fixture port must close');
  assert.ok(teardown.exit?.code !== undefined);
  assert.match(teardown.output, /READY/);
  console.log('CueMesh provider integration passed through the Desktop bridge on loopback.');
});
