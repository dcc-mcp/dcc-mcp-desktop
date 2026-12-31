#!/usr/bin/env node
/**
 * Real Desktop Window Tier E2E Runner for Windows (#94).
 *
 * Launches:
 *   1. An isolated real CueMesh server (when available) or Desktop's embedded CueMesh host
 *      bound to a fresh isolated temporary data directory (`DCC_BUDDY_HOME`).
 *   2. The real `dcc-mcp-desktop.exe` binary with WebView2 CDP debug bridge enabled on
 *      `http://127.0.0.1:9333` (`CDP_PORT` in `src-tauri/src/debug_bridge.rs`).
 *   3. `scripts/tests/ui-e2e-automation.mjs --cdp http://127.0.0.1:9333` and
 *      `scripts/tests/desktop-e2e-scenarios.mjs --cdp http://127.0.0.1:9333`.
 *
 * Always terminates every spawned process and cleans up its isolated temp directory in `finally`.
 *
 * Usage:
 *   node scripts/tests/desktop-real-window-e2e.mjs
 *   node scripts/tests/desktop-real-window-e2e.mjs --desktop src-tauri/target/debug/dcc-mcp-desktop.exe --out .real-window-e2e
 */

import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  evaluateScenarioStreamingEvidence,
  REQUIRED_E2E_SCENARIO_NAMES,
} from './desktop-e2e-scenarios.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');
const DEFAULT_CDP_PORT = 9333;
const DEFAULT_FIXTURE_AGENT_ID = 'e2e-acp-fixture';
const ACP_FIXTURE_SCRIPT = path.join(REPO_ROOT, 'scripts', 'tests', 'fixtures', 'desktop-e2e-acp-fixture.mjs');

export function writeIsolatedAcpFixtureManifest(
  targetDir,
  fixtureScriptPath = ACP_FIXTURE_SCRIPT,
  { agentId = DEFAULT_FIXTURE_AGENT_ID, nodeExec = process.execPath } = {},
) {
  fs.mkdirSync(targetDir, { recursive: true });
  const manifestPath = path.join(targetDir, `${agentId}.cuemesh.yaml`);
  const manifest = {
    apiVersion: 'cuemesh.dev/v1',
    kind: 'Team',
    metadata: { manifest: agentId },
    agents: [
      {
        id: agentId,
        type: 'generic',
        name: 'Isolated E2E ACP Fixture',
        capabilities: { sessions: 'supported', acp: 'supported' },
        entrypoints: {
          acp: {
            command: [nodeExec, fixtureScriptPath],
            cwd: targetDir,
          },
        },
      },
    ],
  };
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
  return manifestPath;
}

function parseArgs(argv) {
  const opts = {
    desktop: null,
    cuemesh: null,
    outDir: path.join(REPO_ROOT, '.real-window-e2e'),
    timeoutSec: 45,
    cdpPort: DEFAULT_CDP_PORT,
    requireExecuted: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--desktop' && argv[i + 1]) opts.desktop = path.resolve(argv[++i]);
    else if (argv[i] === '--cuemesh' && argv[i + 1]) opts.cuemesh = path.resolve(argv[++i]);
    else if (argv[i] === '--out' && argv[i + 1]) opts.outDir = path.resolve(argv[++i]);
    else if (argv[i] === '--timeout' && argv[i + 1]) opts.timeoutSec = Number(argv[++i]) || 45;
    else if (argv[i] === '--cdp-port' && argv[i + 1]) opts.cdpPort = Number(argv[++i]) || DEFAULT_CDP_PORT;
    else if (argv[i] === '--require-executed') opts.requireExecuted = true;
  }
  return opts;
}

export function buildRealWindowSummary({
  desktopBin,
  cuemeshOrigin,
  runtimeStatus = null,
  cdpEndpoint,
  bootChecksPassed = false,
  scenariosReport = null,
  runError = null,
  finishedAt = new Date().toISOString(),
}) {
  const summary =
    scenariosReport && typeof scenariosReport === 'object' && scenariosReport.summary
      ? scenariosReport.summary
      : {
          total: 0,
          passed: 0,
          failed: 0,
          skipped: 0,
          requiredTotal: 0,
          requiredPassed: 0,
          requiredSkipped: 0,
          requiredFailed: 0,
          qualificationStatus: 'incomplete',
          releaseQualified: false,
          executedPassed: false,
        };
  const reportError =
    typeof scenariosReport?.error === 'string' && scenariosReport.error.trim().length > 0
      ? scenariosReport.error.trim()
      : null;
  const runnerError =
    runError instanceof Error
      ? runError.message
      : typeof runError === 'string' && runError.trim().length > 0
        ? runError.trim()
        : null;
  const isIncompleteOnlyError = (msg) =>
    typeof msg === 'string' && msg.startsWith('Incomplete E2E qualification:');
  const isIncompleteChildExit = (msg) =>
    msg === 'desktop-e2e-scenarios.mjs exited with code 1' &&
    Boolean(scenariosReport) &&
    isIncompleteOnlyError(reportError) &&
    summary.failed === 0 &&
    summary.requiredFailed === 0 &&
    summary.requiredSkipped > 0;
  const hasFatalError =
    Boolean(reportError && !isIncompleteOnlyError(reportError)) ||
    Boolean(runnerError && !isIncompleteOnlyError(runnerError) && !isIncompleteChildExit(runnerError));
  const scenarioList = Array.isArray(scenariosReport?.scenarios) ? scenariosReport.scenarios : [];
  const missingRequiredScenarios = REQUIRED_E2E_SCENARIO_NAMES.filter(
    (name) => !scenarioList.some((entry) => entry?.name === name && entry?.status === 'pass'),
  );
  const streamingCheck = evaluateScenarioStreamingEvidence(scenarioList, {
    requireRealWindowTransport: bootChecksPassed === true && missingRequiredScenarios.length === 0,
  });
  const hasError =
    hasFatalError ||
    !streamingCheck.ok ||
    (scenariosReport?.passed === false && summary.requiredSkipped === 0) ||
    (scenariosReport?.releaseQualified === false && summary.requiredSkipped === 0);
  const releaseQualified =
    bootChecksPassed === true &&
    !hasError &&
    streamingCheck.ok &&
    missingRequiredScenarios.length === 0 &&
    summary.releaseQualified === true &&
    summary.passed > 0 &&
    summary.failed === 0 &&
    summary.requiredSkipped === 0;
  const qualificationStatus = releaseQualified
    ? 'qualified'
    : hasError ||
        summary.qualificationStatus === 'fail' ||
        summary.failed > 0 ||
        summary.requiredFailed > 0
      ? 'fail'
      : summary.requiredSkipped > 0 || missingRequiredScenarios.length > 0
        ? 'incomplete'
        : summary.qualificationStatus === 'qualified'
          ? 'incomplete'
          : summary.qualificationStatus || 'incomplete';
  const skippedScenarios = scenarioList
    .filter((entry) => entry?.status === 'skipped')
    .map((entry) => ({
      name: entry.name,
      required: entry.required !== false,
      skippedReason: entry.skippedReason ?? entry.detail?.skippedReason ?? null,
    }));
  return {
    passed: releaseQualified,
    bootChecksPassed: bootChecksPassed === true,
    qualificationStatus,
    releaseQualified,
    error: reportError ?? runnerError ?? (streamingCheck.ok ? null : streamingCheck.reason),
    desktopBin,
    cuemeshOrigin: cuemeshOrigin || 'embedded-desktop-cuemesh',
    runtimeVersion: typeof runtimeStatus?.version === 'string' ? runtimeStatus.version : null,
    cdpEndpoint,
    scenariosSummary: {
      ...summary,
      missingRequiredScenarios,
      streamingEvidenceValid: streamingCheck.ok,
      streamingEvidenceError: streamingCheck.ok ? null : streamingCheck.reason,
    },
    skippedScenarios,
    finishedAt,
  };
}

function findFirstExisting(paths) {
  for (const p of paths) {
    if (p && fs.existsSync(p)) return p;
  }
  return null;
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function isLoopbackPortFree(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => {
      srv.close(() => resolve(true));
    });
    srv.listen(port, '127.0.0.1');
  });
}

async function waitForHttpOk(url, timeoutMs, label) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const resp = await fetch(url);
      if (resp.ok) return await resp.json().catch(() => ({}));
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label} (${url})`);
}

/**
 * Ensure the Windows WebView2 per-executable CDP policy key is set for `exeName` so both
 * debug and release desktop executables expose `--remote-debugging-port=9333`.
 */
function ensureWindowsCdpPolicy(exePath, cdpPort) {
  if (process.platform !== 'win32') return () => {};
  const exeName = path.basename(exePath);
  const regKey = 'HKCU\\Software\\Policies\\Microsoft\\Edge\\WebView2\\AdditionalBrowserArguments';
  let hadPrev = false;
  let prevValue = '';
  try {
    const out = execFileSync('reg', ['query', regKey, '/v', exeName], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const m = out.match(/REG_SZ\s+(.+)/);
    if (m) {
      hadPrev = true;
      prevValue = m[1].trim();
    }
  } catch {
    hadPrev = false;
  }

  execFileSync(
    'reg',
    ['add', regKey, '/v', exeName, '/t', 'REG_SZ', '/d', `--remote-debugging-port=${cdpPort}`, '/f'],
    { stdio: 'ignore' },
  );

  return () => {
    try {
      if (hadPrev) {
        execFileSync('reg', ['add', regKey, '/v', exeName, '/t', 'REG_SZ', '/d', prevValue, '/f'], {
          stdio: 'ignore',
        });
      } else {
        execFileSync('reg', ['delete', regKey, '/v', exeName, '/f'], { stdio: 'ignore' });
      }
    } catch {
      // ignore cleanup failure
    }
  };
}

function killProcessTree(proc) {
  if (!proc?.pid) return;
  try {
    proc.stderr?.destroy();
    proc.stdout?.destroy();
  } catch {
    // ignore stream cleanup failure
  }
  if (process.platform === 'win32') {
    try {
      execFileSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], {
        stdio: 'ignore',
        timeout: 5000,
      });
    } catch {
      // Fall back to direct termination when taskkill is unavailable or intercepted
    }
    try {
      proc.kill('SIGKILL');
    } catch {
      // already exited
    }
  } else {
    try {
      proc.kill('SIGTERM');
    } catch {
      // already exited
    }
  }
  try {
    proc.unref();
  } catch {
    // ignore
  }
}

function runNodeScript(scriptPath, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [scriptPath, ...args], {
      cwd: REPO_ROOT,
      stdio: 'inherit',
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${path.basename(scriptPath)} exited with code ${code}`));
    });
  });
}

async function main() {
  if (process.platform !== 'win32') {
    console.log(
      'Real-window CDP tier runs on Windows (WebView2 port 9333). See docs/testing/real-window-e2e.md for Linux tauri-driver evaluation.',
    );
    process.exit(0);
  }

  const opts = parseArgs(process.argv.slice(2));
  const desktopBin = findFirstExisting([
    opts.desktop,
    path.join(REPO_ROOT, 'src-tauri', 'target', 'debug', 'dcc-mcp-desktop.exe'),
    path.join(REPO_ROOT, 'src-tauri', 'target', 'x86_64-pc-windows-msvc', 'release', 'dcc-mcp-desktop.exe'),
    path.join(REPO_ROOT, 'src-tauri', 'target', 'release', 'dcc-mcp-desktop.exe'),
  ]);
  assert.ok(
    desktopBin,
    'dcc-mcp-desktop.exe not found. Build desktop first or pass --desktop <path/to/dcc-mcp-desktop.exe>',
  );

  const cuemeshBin = findFirstExisting([
    opts.cuemesh,
    path.join(REPO_ROOT, 'src-tauri', 'binaries', 'cuemesh-x86_64-pc-windows-msvc.exe'),
  ]);

  const cdpFree = await isLoopbackPortFree(opts.cdpPort);
  assert.ok(
    cdpFree,
    `Requested CDP port 127.0.0.1:${opts.cdpPort} is already occupied by another process. Stop the existing instance or pass --cdp-port <free-port> so the runner never attaches to a different desktop window.`,
  );

  const cdpEndpoint = `http://127.0.0.1:${opts.cdpPort}`;
  fs.mkdirSync(opts.outDir, { recursive: true });
  const summaryPath = path.join(opts.outDir, 'real-window-summary.json');
  fs.rmSync(summaryPath, { force: true });
  const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'dcc-real-window-e2e-'));
  const startupLogPath = path.join(opts.outDir, 'desktop-startup.log');
  const restorePolicy = ensureWindowsCdpPolicy(desktopBin, opts.cdpPort);

  let cuemeshProc = null;
  let desktopProc = null;
  let cuemeshOrigin = null;
  let runtimeStatus = null;
  let bootChecksPassed = false;
  let summaryWritten = false;
  const stderrChunks = [];

  const writeSummary = (scenariosReport, runError = null) => {
    const summary = buildRealWindowSummary({
      desktopBin,
      cuemeshOrigin,
      runtimeStatus,
      cdpEndpoint,
      bootChecksPassed,
      scenariosReport,
      runError,
    });
    fs.writeFileSync(path.join(opts.outDir, 'real-window-summary.json'), JSON.stringify(summary, null, 2));
    summaryWritten = true;
    return summary;
  };

  try {
    const gatewayPort = await getFreePort();
    const buddyPort = await getFreePort();
    const cuemeshPort = await getFreePort();
    const registryDir = path.join(tempHome, 'registry');
    const cueHome = path.join(tempHome, 'cuemesh-home');
    const cueManifestsDir = path.join(cueHome, 'manifests');
    fs.mkdirSync(registryDir, { recursive: true });
    fs.mkdirSync(cueManifestsDir, { recursive: true });
    cuemeshOrigin = `http://127.0.0.1:${cuemeshPort}`;

    // Always install the isolated local stdio ACP fixture manifest (zero user accounts,
    // zero paid models) so Desktop's embedded CueMesh and any isolated sidecar load it.
    writeIsolatedAcpFixtureManifest(cueManifestsDir, ACP_FIXTURE_SCRIPT);

    if (cuemeshBin) {
      const cmDataDir = path.join(tempHome, 'cuemesh-data');
      fs.mkdirSync(cmDataDir, { recursive: true });
      writeIsolatedAcpFixtureManifest(cmDataDir, ACP_FIXTURE_SCRIPT);
      cuemeshProc = spawn(
        cuemeshBin,
        [
          'serve',
          '--mode',
          'local',
          '--bind',
          `127.0.0.1:${cuemeshPort}`,
          '--dir',
          cmDataDir,
          '--database',
          path.join(cmDataDir, 'cuemesh.sqlite'),
        ],
        {
          env: {
            ...process.env,
            DCC_BUDDY_HOME: tempHome,
            CUEMESH_HOME: cueHome,
            CUEMESH_AUTO_UPGRADE: 'off',
          },
          stdio: 'ignore',
        },
      );
      runtimeStatus = await waitForHttpOk(
        `${cuemeshOrigin}/api/v1/daemon/status`,
        20000,
        'isolated CueMesh server',
      );
      console.log(`  READY  Isolated CueMesh process on ${cuemeshOrigin}`);
    }

    const runToken = path.basename(tempHome);
    const buddyPipe = `\\\\.\\pipe\\agent-buddy-e2e-${runToken}`;
    const desktopEnv = {
      ...process.env,
      DCC_MCP_DESKTOP_ISOLATED: '1',
      DCC_MCP_CDP_PORT: String(opts.cdpPort),
      DCC_MCP_DESKTOP_STARTUP_LOG: startupLogPath,
      DCC_BUDDY_HOME: tempHome,
      DCC_BUDDY_DATA_DIR: tempHome,
      DCC_MCP_GATEWAY_PORT: String(gatewayPort),
      DCC_MCP_REMOTE_PORT: '0',
      DCC_MCP_REGISTRY_DIR: registryDir,
      DCC_MCP_GATEWAY_ADMIN_DB: path.join(tempHome, 'gateway-admin.sqlite'),
      AGENT_BUDDY_ENDPOINT: buddyPipe,
      AGENT_BUDDY_HTTP_ADDR: `127.0.0.1:${buddyPort}`,
      DCC_BUDDY_ENDPOINT: buddyPipe,
      DCC_BUDDY_HTTP_ADDR: `127.0.0.1:${buddyPort}`,
      DCC_BUDDY_CUEMESH_PORT: String(cuemeshPort),
      CUEMESH_HOME: cueHome,
      CUEMESH_AUTO_UPGRADE: 'off',
    };

    desktopProc = spawn(desktopBin, [], {
      cwd: path.dirname(desktopBin),
      env: desktopEnv,
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    desktopProc.stderr?.on('data', (chunk) => {
      if (stderrChunks.length < 64) stderrChunks.push(chunk.toString('utf8'));
    });

    try {
      await waitForHttpOk(
        `${cdpEndpoint}/json/list`,
        opts.timeoutSec * 1000,
        `Desktop WebView2 CDP debug bridge (port ${opts.cdpPort})`,
      );
    } catch (waitErr) {
      const startupLog = fs.existsSync(startupLogPath) ? fs.readFileSync(startupLogPath, 'utf8') : '(no startup log)';
      const stderrText = stderrChunks.join('').trim() || '(empty stderr)';
      console.error(`  DIAG  desktop exited=${desktopProc.exitCode} pid=${desktopProc.pid}`);
      console.error(`  DIAG  startup log:\n${startupLog}`);
      console.error(`  DIAG  stderr:\n${stderrText}`);
      throw waitErr;
    }
    console.log(`  READY  Real desktop window WebView2 CDP bridge at ${cdpEndpoint}`);

    if (!cuemeshBin) {
      runtimeStatus = await waitForHttpOk(
        `${cuemeshOrigin}/api/v1/daemon/status`,
        25000,
        `embedded in-process CueMesh server (${cuemeshOrigin})`,
      );
      console.log(`  READY  Embedded in-process CueMesh server on ${cuemeshOrigin}`);
    }

    const uiE2eArgs = ['--cdp', cdpEndpoint, '--out', path.join(opts.outDir, 'ui-e2e')];
    if (cuemeshOrigin) uiE2eArgs.push('--cuemesh-origin', cuemeshOrigin);
    await runNodeScript(path.join(REPO_ROOT, 'scripts', 'tests', 'ui-e2e-automation.mjs'), uiE2eArgs);
    bootChecksPassed = true;

    const scenariosOutDir = path.join(opts.outDir, 'scenarios');
    const scenariosReportPath = path.join(scenariosOutDir, 'scenarios-report.json');
    fs.rmSync(scenariosReportPath, { force: true });
    const scenariosStartedAtMs = Date.now();
    const scenarioArgs = ['--cdp', cdpEndpoint, '--out', scenariosOutDir];
    if (cuemeshOrigin) {
      scenarioArgs.push('--cuemesh-origin', cuemeshOrigin, '--fixture-agent-id', DEFAULT_FIXTURE_AGENT_ID);
    }
    if (opts.requireExecuted) scenarioArgs.push('--require-executed');
    let scenariosRunError = null;
    try {
      await runNodeScript(path.join(REPO_ROOT, 'scripts', 'tests', 'desktop-e2e-scenarios.mjs'), scenarioArgs);
    } catch (err) {
      scenariosRunError = err;
    }

    const scenariosReport =
      fs.existsSync(scenariosReportPath) && fs.statSync(scenariosReportPath).mtimeMs >= scenariosStartedAtMs - 1000
        ? JSON.parse(fs.readFileSync(scenariosReportPath, 'utf8'))
        : null;
    const summary = writeSummary(scenariosReport, scenariosRunError);
    if (scenariosRunError) {
      console.error(
        `\nREAL DESKTOP WINDOW E2E FAILED OR INCOMPLETE (bootChecksPassed=${summary.bootChecksPassed}, qualification=${summary.qualificationStatus}, runtimeVersion=${summary.runtimeVersion ?? 'unknown'}, artifacts: ${opts.outDir}).`,
      );
      throw scenariosRunError;
    }

    if (summary.releaseQualified) {
      console.log(`\nREAL DESKTOP WINDOW E2E TIER PASSED (qualified: all required scenarios executed, artifacts: ${opts.outDir}).`);
    } else {
      console.log(
        `\nREAL DESKTOP WINDOW E2E BOOT CHECKS PASSED, QUALIFICATION ${summary.qualificationStatus.toUpperCase()} (${summary.scenariosSummary.passed} passed, ${summary.scenariosSummary.skipped} skipped, ${summary.scenariosSummary.failed} failed; artifacts: ${opts.outDir}).`,
      );
    }
  } catch (err) {
    if (!summaryWritten) {
      try {
        writeSummary(null, err);
      } catch (summaryErr) {
        console.error('Failed to write real-window-summary.json:', summaryErr);
      }
    }
    throw err;
  } finally {
    killProcessTree(desktopProc);
    killProcessTree(cuemeshProc);
    restorePolicy();
    try {
      fs.rmSync(tempHome, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup errors on Windows handle release
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
