import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, copyFileSync, writeFileSync, mkdtempSync, readFileSync, unlinkSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const helper = fileURLToPath(new URL('../scripts/ci/windows-upgrade-diagnostics.ps1', import.meta.url));
const workflow = readFileSync(new URL('../.github/workflows/windows-upgrade.yml', import.meta.url), 'utf8');
const pwshProbe = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', '$PSVersionTable.PSVersion.Major'], {
  encoding: 'utf8', windowsHide: true,
});
const skip = pwshProbe.error?.code === 'ENOENT' && process.env.GITHUB_ACTIONS !== 'true' && process.platform !== 'win32'
  ? 'PowerShell 7 is unavailable locally' : false;

const privateSentinel = 'SYNTHETIC PRIVATE CONTENT';
const commit = 'a'.repeat(40);
const fromHash = 'b'.repeat(64);
const toHash = 'c'.repeat(64);
const exeHash = 'd'.repeat(64);
const spec = mode => JSON.stringify({
  mode,
  from: { version: '0.1.19', sha256: fromHash, name: privateSentinel },
  to: { version: '0.1.20', sha256: toHash, name: privateSentinel },
});

// This executes the same pure projection, failure throw and finally writer as the installed gate.
// It never imports windows-upgrade.ps1 (which would install software and write HKCU).
const fixture = String.raw`
$ErrorActionPreference = 'Stop'
. $env:UPGRADE_DIAGNOSTICS_HELPER
$receipt = New-UpgradeDiagnosticReceipt ($env:UPGRADE_FIXTURE_SPEC | ConvertFrom-Json) $env:UPGRADE_FIXTURE_COMMIT
$receipt.phase = 'startup-to'
$receipt.to.payloadVerified = $true
$receipt.to.executableSha256 = $env:UPGRADE_FIXTURE_EXE
$receipt.to.readiness.ledgerSettled = $true
$receipt.to.readiness.serviceBound = $true
$receipt.to.runtimeObservedAtUtc = [DateTime]::UtcNow.ToString('o')
try {
    Update-UpgradeFrontendEvidence $receipt 'to' $env:UPGRADE_FIXTURE_LOG { $env:UPGRADE_FIXTURE_WINDOW -eq 'true' }
    if (!$receipt.to.readiness.frontendCommitted -or !$receipt.to.readiness.windowReady) {
        throw 'Fixture startup did not satisfy the existing frontend gate'
    }
    $receipt.outcome = 'success'
    $receipt.phase = 'complete'
} finally {
    Write-UpgradeDiagnosticReceipt $receipt $env:UPGRADE_FIXTURE_RECEIPT
}
`;

const cleanLog = [
  'startup_phase=ready',
  'main navigation entry_ms=10 origin_ms=20 render_ms=30 commit_ms=40',
  'main window revealed by frontend elapsed_ms=50',
].join('\n');

const cases = [
  { title: 'frontend-error', phase: 'failed', marker: 'main window revealed after frontend error', error: 'frontend-error' },
  { title: 'window-show-failed', phase: 'window_configured', marker: 'main window show failed', error: 'window-show-failed' },
  // A later commit must never turn observed recovery into success.
  { title: 'watchdog even with a later successful-looking commit', phase: 'ready', marker: 'main window revealed by watchdog',
    error: 'window-watchdog', append: cleanLog, window: true },
  { title: 'clean success', phase: 'ready', marker: '', error: null, append: cleanLog, window: true },
];

for (const item of cases) {
  test('installed upgrade diagnostic receipt: ' + item.title, { skip }, () => {
    const dir = mkdtempSync(join(tmpdir(), 'upgrade-diagnostic-fixture-'));
    const file = join(dir, 'installed-upgrade-diagnostics.json');
    try {
      const mode = item.error ? 'published' : 'candidate';
      const log = [
        'startup_phase=setup_entered',
        'startup_phase=' + item.phase,
        item.marker,
        item.append,
        'startup_phase=unrecognized-' + privateSentinel,
        'unrelated detail=' + privateSentinel,
      ].filter(Boolean).join('\n');
      const result = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', fixture], {
        env: { ...process.env, UPGRADE_DIAGNOSTICS_HELPER: helper, UPGRADE_FIXTURE_SPEC: spec(mode),
          UPGRADE_FIXTURE_COMMIT: commit, UPGRADE_FIXTURE_EXE: exeHash, UPGRADE_FIXTURE_LOG: log,
          UPGRADE_FIXTURE_WINDOW: String(Boolean(item.window)), UPGRADE_FIXTURE_RECEIPT: file },
        encoding: 'utf8', windowsHide: true, timeout: 15_000,
      });
      assert.ifError(result.error);
      if (item.error) {
        assert.notEqual(result.status, 0, 'recovery must still fail the process');
        assert.match(result.stderr, /Frontend failed or used recovery at to/);
      } else {
        assert.equal(result.status, 0, result.stderr);
      }
      const raw = readFileSync(file, 'utf8');
      assert.ok(Buffer.byteLength(raw, 'utf8') < 4096, 'bounded diagnostic receipt');
      assert.ok(!raw.includes(privateSentinel));
      assert.ok(!raw.includes('unrelated detail'));
      const receipt = JSON.parse(raw);
      assert.equal(receipt.schemaVersion, 1);
      assert.equal(receipt.mode, mode);
      assert.equal(receipt.sourceCommit, commit);
      assert.equal(receipt.from.version, '0.1.19');
      assert.equal(receipt.from.installerSha256, fromHash);
      assert.equal(receipt.to.version, '0.1.20');
      assert.equal(receipt.to.installerSha256, toHash);
      assert.equal(receipt.to.executableSha256, exeHash);
      assert.equal(receipt.to.payloadVerified, true);
      assert.equal(receipt.to.startupPhase, item.phase);
      assert.equal(receipt.to.frontendErrorKind, item.error);
      assert.equal(receipt.to.frontendMarker, item.marker || null);
      assert.equal(receipt.errorKind, item.error);
      assert.equal(receipt.outcome, item.error ? 'failed' : 'success');
      assert.equal(receipt.phase, item.error ? 'startup-to' : 'complete');
      assert.deepEqual(receipt.to.readiness, {
        frontendCommitted: Boolean(item.window), windowReady: Boolean(item.window),
        ledgerSettled: true, serviceBound: true, runtimeVerified: null,
      });
      assert.equal(receipt.from.readiness.ledgerSettled, null);
      for (const time of [receipt.startedAtUtc, receipt.completedAtUtc,
        receipt.to.frontendObservedAtUtc, receipt.to.runtimeObservedAtUtc]) {
        assert.ok(Number.isFinite(Date.parse(time)));
      }
    } finally {
      // Remove only the known fixture output and its empty, owned temporary directory.
      try { unlinkSync(file); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      rmdirSync(dir);
    }
  });
}

test('failure upload is unconditional and contains only qualification receipts', () => {
  assert.match(workflow, /- uses: actions\/upload-artifact@v4\s+if: always\(\)[\s\S]*?path: \|\s+installed-upgrade\.json\s+installed-upgrade-diagnostics\.json\s+if-no-files-found: error/);
  assert.match(workflow, /Retain preflight diagnostics if qualification did not start\s+if: failure\(\)/);
  assert.doesNotMatch(workflow, /continue-on-error:/);
  const script = readFileSync(new URL('../scripts/ci/windows-upgrade.ps1', import.meta.url), 'utf8');
  assert.match(script, /finally \{\s+Write-UpgradeDiagnosticReceipt \$diagnostic 'installed-upgrade-diagnostics\.json'\s+\}/);
  assert.match(script, /if \(\$committed -and \$windowReady -and \$settled -and \$bound\)/);
  assert.match(script, /installer_sha256=\$\(\$after\.installerSha256\)/);
});

test('preflight fallback retains an explicit unknown receipt when checkout never provided the helper', { skip }, () => {
  const match = workflow.match(/name: Retain preflight diagnostics if qualification did not start[\s\S]*?        run: \|\r?\n([\s\S]*?)(?=\r?\n      - uses: actions\/upload-artifact)/);
  assert.ok(match);
  const command = match[1].split(/\r?\n/).map(line => line.slice(10)).join('\n');
  const dir = mkdtempSync(join(tmpdir(), 'upgrade-preflight-fixture-'));
  const file = join(dir, 'installed-upgrade-diagnostics.json');
  try {
    const result = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', command], {
      cwd: dir, env: { ...process.env, MODE: 'published', SOURCE_COMMIT: commit, PREPARE_OUTCOME: 'skipped' },
      encoding: 'utf8', windowsHide: true, timeout: 15_000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    const receipt = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(receipt.outcome, 'failed');
    assert.equal(receipt.phase, 'checkout');
    assert.equal(receipt.errorKind, 'qualification-not-started');
    assert.equal(receipt.from, null);
    assert.equal(receipt.to, null);
    assert.ok(Number.isFinite(Date.parse(receipt.completedAtUtc)));
  } finally {
    try { unlinkSync(file); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    rmdirSync(dir);
  }
});

test('preflight fallback preserves verified versions and hashes without claiming startup', { skip }, () => {
  const match = workflow.match(/name: Retain preflight diagnostics if qualification did not start[\s\S]*?        run: \|\r?\n([\s\S]*?)(?=\r?\n      - uses: actions\/upload-artifact)/);
  assert.ok(match);
  const command = match[1].split(/\r?\n/).map(line => line.slice(10)).join('\n');
  const dir = mkdtempSync(join(tmpdir(), 'upgrade-verified-preflight-fixture-'));
  const receipt = join(dir, 'installed-upgrade-diagnostics.json');
  const inputs = join(dir, 'upgrade-inputs.json');
  const checkout = join(dir, 'release-tools');
  const scripts = join(checkout, 'scripts');
  const ci = join(scripts, 'ci');
  const copied = join(ci, 'windows-upgrade-diagnostics.ps1');
  try {
    mkdirSync(ci, { recursive: true });
    copyFileSync(helper, copied);
    writeFileSync(inputs, spec('candidate'));
    const result = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', command], {
      cwd: dir, env: { ...process.env, MODE: 'candidate', SOURCE_COMMIT: commit, PREPARE_OUTCOME: 'success' },
      encoding: 'utf8', windowsHide: true, timeout: 15_000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    const raw = readFileSync(receipt, 'utf8');
    assert.ok(!raw.includes(privateSentinel));
    const data = JSON.parse(raw);
    assert.equal(data.outcome, 'failed');
    assert.equal(data.phase, 'preflight');
    assert.equal(data.mode, 'candidate');
    assert.equal(data.sourceCommit, commit);
    assert.equal(data.from.installerSha256, fromHash);
    assert.equal(data.to.installerSha256, toHash);
    assert.equal(data.to.payloadVerified, false);
    assert.equal(data.to.readiness.frontendCommitted, null);
    assert.equal(data.to.readiness.runtimeVerified, null);
  } finally {
    for (const file of [receipt, inputs, copied]) {
      try { unlinkSync(file); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    for (const folder of [ci, scripts, checkout, dir]) {
      try { rmdirSync(folder); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
  }
});
