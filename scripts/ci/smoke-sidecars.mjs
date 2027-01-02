import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { chmod, copyFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const target = process.argv[2];
assert.ok(target, 'usage: node scripts/ci/smoke-sidecars.mjs <target-triple>');

const isWindows = target.includes('windows');
const suffix = isWindows ? '.exe' : '';
const { binaries } = JSON.parse(await readFile('config/sidecars.json', 'utf8'));

function findFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      server.close((err) => (err ? reject(err) : resolve(port)));
    });
    server.on('error', reject);
  });
}

async function waitForJson(url, predicate, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const resp = await fetch(url, { headers: { Accept: 'application/json' } });
      if (resp.ok) {
        const body = await resp.json();
        if (!predicate || predicate(body)) {
          return body;
        }
      }
    } catch (err) {
      lastError = err;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for ${url}${lastError ? `: ${lastError}` : ''}`);
}

async function waitForBuddyStatus(executable, args, env, child, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  let lastDetail = 'no output';
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(
        `agent-buddy-daemon exited early with code ${child.exitCode} (signal ${child.signalCode}): ${lastDetail}`,
      );
    }
    const result = spawnSync(executable, args, {
      encoding: 'utf8',
      timeout: 10_000,
      env,
    });
    const raw = (result.stdout || '').trim();
    if (result.status === 0 && raw) {
      const parsed = parseJsonOutput(raw);
      if (parsed.running === true) {
        return { parsed, raw };
      }
      lastDetail = `running=${parsed.running} stdout=${raw}`;
    } else {
      lastDetail = result.error
        ? result.error.message
        : `exit=${result.status} stdout=${raw} stderr=${(result.stderr || '').trim()}`;
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for agent-buddy-daemon status: ${lastDetail}`);
}

function terminateChild(child) {
  return new Promise((resolve) => {
    if (!child || child.exitCode !== null) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // Already exited
      }
      resolve();
    }, 4000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    try {
      child.kill();
    } catch {
      clearTimeout(timer);
      resolve();
    }
  });
}

function parseJsonOutput(raw) {
  const trimmed = raw.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf('{');
    const arrStart = trimmed.indexOf('[');
    const idx =
      start >= 0 && arrStart >= 0
        ? Math.min(start, arrStart)
        : start >= 0
          ? start
          : arrStart;
    return JSON.parse(idx >= 0 ? trimmed.slice(idx) : trimmed);
  }
}

// 1. Verify exact pinned versions on every staged sidecar binary
const stagedRoot = await mkdtemp(path.join(os.tmpdir(), 'dcc-packaged-sidecars-1to1-'));
try {
  for (const binary of binaries) {
    assert.ok(binary.targets[target], `unknown target ${target} for ${binary.name}`);
    const executable = path.resolve('src-tauri/binaries', `${binary.name}-${target}${suffix}`);
    const version = execFileSync(executable, ['--version'], {
      encoding: 'utf8',
      timeout: 20_000,
      env: {
        ...process.env,
        DCC_MCP_CLI_NO_UPDATE_MAINTENANCE: 'true',
        DCC_MCP_CLI_AUTO_UPDATE: 'false',
        AGENT_BUDDY_DISABLE: '1',
        DCC_BUDDY_DISABLE: '1',
      },
    })
      .trim()
      .split(/\r?\n/)[0];
    const expectedVersion = binary.releaseTag.slice(1);
    assert.equal(version.split(/\s+/).at(-1), expectedVersion, `${binary.name}: ${version}`);
    console.log(`[1to1:version] ${version}`);

    // Stage into target-stripped layout matching installed Tauri package directory
    const packagedPath = path.join(stagedRoot, `${binary.name}${suffix}`);
    await copyFile(executable, packagedPath);
    if (!isWindows) {
      await chmod(packagedPath, 0o755);
    }
  }

  const packagedServer = path.join(stagedRoot, `dcc-mcp-server${suffix}`);
  const packagedCli = path.join(stagedRoot, `dccmcp${suffix}`);
  const packagedBuddy = path.join(stagedRoot, `agent-buddy-daemon${suffix}`);
  const packagedCua = path.join(stagedRoot, `dcc-cua${suffix}`);

  const baseEnv = {
    ...process.env,
    DCC_MCP_CLI_NO_UPDATE_MAINTENANCE: 'true',
    DCC_MCP_CLI_AUTO_UPDATE: 'false',
  };

  // 2. 1-to-1: Packaged `dccmcp` discovers sibling packaged `dcc-cua` and `agent-buddy`
  const cuaComponentRaw = execFileSync(
    packagedCli,
    ['--no-update-maintenance', '--output', 'json', 'components', 'status', 'dcc-cua'],
    { encoding: 'utf8', timeout: 20_000, env: baseEnv },
  ).trim();
  const cuaComponent = parseJsonOutput(cuaComponentRaw);
  assert.equal(
    cuaComponent.status,
    'ready',
    `packaged dccmcp must see sibling dcc-cua as ready, got: ${cuaComponentRaw}`,
  );
  const expectedCuaVer = binaries.find((b) => b.name === 'dcc-cua').releaseTag.slice(1);
  assert.equal(cuaComponent.version, expectedCuaVer);
  console.log(`[1to1:dccmcp->dcc-cua] ready (${cuaComponent.version})`);

  // 3. 1-to-1: Packaged `dcc-cua` loads embedded semantic profiles with headless zero-block (`AGENT_BUDDY_DISABLE=1`)
  const profilesRaw = execFileSync(packagedCua, ['profiles'], {
    encoding: 'utf8',
    timeout: 20_000,
    env: { ...baseEnv, AGENT_BUDDY_DISABLE: '1', DCC_BUDDY_DISABLE: '1' },
  }).trim();
  const profiles = JSON.parse(profilesRaw);
  assert.ok(Array.isArray(profiles) && profiles.length >= 6, 'dcc-cua profiles must return built-in DCC profiles');
  for (const requiredProfile of ['blender', 'maya', 'houdini', '3dsmax']) {
    assert.ok(
      profiles.some((p) => p.id === requiredProfile && p.status === 'ready'),
      `dcc-cua profile ${requiredProfile} must be ready`,
    );
  }
  console.log(`[1to1:dcc-cua:profiles] verified ${profiles.length} built-in semantic profiles`);

  // 4. 1-to-1: Packaged `agent-buddy-daemon` headless lifecycle, Protocol v2 emit, and HTTP /v1/snapshot
  const buddyPort = await findFreePort();
  const buddyHttpAddr = `127.0.0.1:${buddyPort}`;
  const buddySession = `packaged-1to1-session-${process.pid}-${buddyPort}`;
  const buddyEndpoint = isWindows
    ? `\\\\.\\pipe\\agent-buddy-ci-1to1-${process.pid}-${buddyPort}`
    : path.join(stagedRoot, 'buddy.sock');

  const buddyDaemon = spawn(
    packagedBuddy,
    ['daemon', '--endpoint', buddyEndpoint, '--http-addr', buddyHttpAddr, '--headless'],
    {
      stdio: 'ignore',
      env: {
        ...baseEnv,
        HOME: stagedRoot,
        USERPROFILE: stagedRoot,
      },
    },
  );
  try {
    const initialSnap = await waitForJson(
      `http://${buddyHttpAddr}/v1/snapshot`,
      (body) => typeof body === 'object' && body !== null,
      15_000,
    );
    assert.ok(initialSnap, 'agent-buddy-daemon /v1/snapshot must respond');

    // HTTP readiness does not prove the named pipe is accepting clients.
    // Establish IPC readiness before the single emit, whose CLI may silently no-op.
    // Windows named-pipe probes can transiently report running:false when the
    // daemon is between accept() and recreating the next pipe instance, or
    // when the single 150ms ping probe runs under heavy CI load.
    const { parsed: buddyStatus, raw: statusRaw } = await waitForBuddyStatus(
      packagedBuddy,
      ['status', '--endpoint', buddyEndpoint, '--http-addr', buddyHttpAddr, '--json'],
      baseEnv,
      buddyDaemon,
    );
    assert.equal(buddyStatus.protocol_version, 2, `expected protocol_version 2, got ${statusRaw}`);

    execFileSync(
      packagedBuddy,
      [
        'emit',
        '--endpoint',
        buddyEndpoint,
        '--status',
        'busy',
        '--session',
        buddySession,
        '--role',
        'lead',
        '--detail',
        'Verifying packaged companion protocol',
      ],
      { encoding: 'utf8', timeout: 10_000, env: baseEnv },
    );

    const updatedSnap = await waitForJson(
      `http://${buddyHttpAddr}/v1/snapshot`,
      (body) => Array.isArray(body?.sessions) &&
        body.sessions.some((session) => session.session === buddySession && session.status === 'busy'),
      10_000,
    );
    assert.ok(updatedSnap, 'emitted session must appear in /v1/snapshot');
    console.log(`[1to1:agent-buddy-daemon] protocol v${buddyStatus.protocol_version} IPC + HTTP snapshot verified`);
  } finally {
    await terminateChild(buddyDaemon);
  }

  // 5. 1-to-1: Packaged `dcc-mcp-server` Gateway + FileRegistry sentinel + packaged `dccmcp` CLI query
  const gatewayPort = await findFreePort();
  const registryDir = path.join(stagedRoot, 'registry');
  const gatewayBase = `http://127.0.0.1:${gatewayPort}`;
  const gatewayProc = spawn(
    packagedServer,
    [
      'gateway',
      '--host',
      '127.0.0.1',
      '--port',
      String(gatewayPort),
      '--remote-port',
      '0',
      '--registry-dir',
      registryDir,
      '--gateway-persist',
      '--name',
      'packaged-1to1-smoke',
    ],
    {
      stdio: 'ignore',
      env: {
        ...baseEnv,
        DCC_MCP_GATEWAY_ADMIN_DB: path.join(stagedRoot, 'gateway-admin.sqlite'),
      },
    },
  );
  try {
    const health = await waitForJson(
      `${gatewayBase}/admin/api/health`,
      (body) => Boolean(body?.gateway?.current?.instance_id),
      20_000,
    );
    const servicesRaw = await readFile(path.join(registryDir, 'services.json'), 'utf8');
    const services = JSON.parse(servicesRaw);
    const sentinel = services.find((row) => row.dcc_type === '__gateway__');
    assert.ok(sentinel, 'services.json must record __gateway__ sentinel');
    assert.equal(sentinel.instance_id, health.gateway.current.instance_id);
    assert.equal(sentinel.port, gatewayPort);

    const searchRaw = execFileSync(
      packagedCli,
      [
        '--no-update-maintenance',
        '--no-auto-gateway',
        '--base-url',
        gatewayBase,
        '--output',
        'json',
        'search',
        'scene',
      ],
      {
        encoding: 'utf8',
        timeout: 20_000,
        env: { ...baseEnv, DCC_MCP_REGISTRY_DIR: registryDir },
      },
    ).trim();
    const searchResult = parseJsonOutput(searchRaw);
    assert.ok(Array.isArray(searchResult.hits), 'packaged dccmcp search against packaged gateway must return hits array');
    console.log(
      `[1to1:gateway<->dccmcp] sentinel ${sentinel.instance_id} verified on ${gatewayBase}`,
    );
  } finally {
    await terminateChild(gatewayProc);
  }
} finally {
  await rm(stagedRoot, { recursive: true, force: true });
}
