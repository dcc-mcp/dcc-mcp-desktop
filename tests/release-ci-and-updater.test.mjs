import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';
import { releasePlan } from '../scripts/ci/release-draft.mjs';
import { normalizeStagedAssetName } from '../scripts/ci/stage-platform-artifacts.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

async function importTsModule(relPath) {
  const absPath = path.resolve(rootDir, relPath);
  const built = await esbuild.build({
    entryPoints: [absPath],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'neutral',
    external: ['@tauri-apps/api/core', '@tauri-apps/api/event'],
  });
  const code = built.outputFiles[0].text;
  const dataUrl = `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`;
  return import(dataUrl);
}

test('release-please config keeps package.json, Cargo.toml, and tauri.conf.json in strict lockstep', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
  const tauriConf = JSON.parse(
    fs.readFileSync(path.join(rootDir, 'src-tauri/tauri.conf.json'), 'utf8'),
  );
  const cargoToml = fs.readFileSync(path.join(rootDir, 'src-tauri/Cargo.toml'), 'utf8');
  const cargoVer = cargoToml.match(/^version\s*=\s*"([^"]+)"/m)?.[1];
  const manifest = JSON.parse(
    fs.readFileSync(path.join(rootDir, '.release-please-manifest.json'), 'utf8'),
  );
  const rpConfig = JSON.parse(
    fs.readFileSync(path.join(rootDir, 'release-please-config.json'), 'utf8'),
  );

  assert.equal(pkg.version, tauriConf.version);
  assert.equal(pkg.version, cargoVer);
  assert.equal(manifest['.'], pkg.version);

  const extraPaths = (rpConfig.packages['.']['extra-files'] || []).map((e) => e.path);
  assert.ok(extraPaths.includes('src-tauri/Cargo.toml'));
  const lock = rpConfig.packages['.']['extra-files'].find((entry) => entry.path === 'src-tauri/Cargo.lock');
  assert.equal(lock?.type, 'toml');
  // Release Please's TOML updater wraps scalar values with source positions.
  assert.equal(
    lock.jsonpath,
    "$.package[?(!@.source && (@.name.value == 'dcc-mcp-desktop' || @.name.value == 'dcc-voice-bridge'))].version",
  );
  assert.ok(extraPaths.includes('src-tauri/tauri.conf.json'));

  const releaseWorkflow = fs.readFileSync(
    path.join(rootDir, '.github/workflows/release.yml'),
    'utf8',
  );
  for (const target of [
    'x86_64-pc-windows-msvc',
    'aarch64-apple-darwin',
    'x86_64-apple-darwin',
    'x86_64-unknown-linux-gnu',
  ]) {
    assert.ok(
      releaseWorkflow.includes(target),
      `release.yml must build multi-platform target ${target}`,
    );
  }
  assert.ok(releaseWorkflow.includes('release-please-action'));
  assert.ok(releaseWorkflow.includes('release-draft.mjs plan'));
  assert.equal(releasePlan({ GITHUB_EVENT_NAME: 'schedule' }, '0.1.0').manifest_name, 'latest-nightly.json');
});

test('version check rejects drift in either workspace crate and ignores external namesakes', (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-versions-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const write = (file, data) => {
    const dest = path.join(cwd, file);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, data);
  };
  const run = (tag) => spawnSync(process.execPath, [
    path.join(rootDir, 'scripts/ci/check-version.mjs'), tag,
  ], { cwd, encoding: 'utf8' });
  const desktop = 'dcc-mcp-desktop';
  const voice = 'dcc-voice-bridge';
  const voiceManifest = 'src-tauri/crates/dcc-voice-bridge/Cargo.toml';
  const fields = (name, version) => `name = "${name}"\nversion = "${version}"\n`;
  const entry = (name, version = '1.2.3') => '[[package]]\n' + fields(name, version);
  const external = entry(desktop, '9.0.0') + 'source = "registry+https://example.invalid"\n'
    + entry(voice, '8.0.0') + 'source = "git+https://example.invalid"\n';
  write('package.json', '{"version":"1.2.3"}');
  write('src-tauri/tauri.conf.json', '{"version":"1.2.3"}');
  write('src-tauri/Cargo.toml', '[package]\n' + fields(desktop, '1.2.3'));
  write(voiceManifest, '[package]\n' + fields(voice, '1.2.3'));
  const lock = (rows) => write('src-tauri/Cargo.lock', 'version = 4\n' + external + rows);
  for (const [name, other] of [[desktop, voice], [voice, desktop]]) {
    lock(entry(name, '1.2.2') + entry(other));
    const drifted = run('v1.2.3');
    assert.equal(drifted.status, 1);
    assert.equal(JSON.parse(drifted.stderr).versions[`src-tauri/Cargo.lock (${name})`], '1.2.2');
    lock(entry(other));
    assert.equal(run('v1.2.3').status, 1);
    lock(entry(name) + entry(other) + entry(name));
    assert.equal(run('v1.2.3').status, 1);
  }
  lock(entry(desktop) + entry(voice));
  assert.equal(run('v1.2.3').status, 0);
  assert.equal(run('v1.2.4').status, 1);
  write(voiceManifest, '[package]\n' + fields(voice, '1.2.2'));
  assert.equal(run('v1.2.3').status, 1);
  write(voiceManifest, '[package]\n' + fields(voice, '1.2.3'));
  write('src-tauri/Cargo.toml', '[package]\n' + fields(desktop, '1.2.2'));
  assert.equal(run('v1.2.3').status, 1);
});

test('stage-platform-artifacts disambiguates Apple Silicon vs Intel macOS .app.tar.gz names', () => {
  const armTar = normalizeStagedAssetName(
    'DCC Buddy.app.tar.gz',
    'aarch64-apple-darwin',
    '0.2.0',
  );
  const armSig = normalizeStagedAssetName(
    'DCC Buddy.app.tar.gz.sig',
    'aarch64-apple-darwin',
    '0.2.0',
  );
  const intelTar = normalizeStagedAssetName(
    'DCC Buddy.app.tar.gz',
    'x86_64-apple-darwin',
    '0.2.0',
  );
  const intelSig = normalizeStagedAssetName(
    'DCC Buddy.app.tar.gz.sig',
    'x86_64-apple-darwin',
    '0.2.0',
  );

  assert.equal(armTar, 'DCC.Buddy_0.2.0_aarch64.app.tar.gz');
  assert.equal(armSig, 'DCC.Buddy_0.2.0_aarch64.app.tar.gz.sig');
  assert.equal(intelTar, 'DCC.Buddy_0.2.0_x64.app.tar.gz');
  assert.equal(intelSig, 'DCC.Buddy_0.2.0_x64.app.tar.gz.sig');
  assert.notEqual(armTar, intelTar);
});

test('create-updater-manifest and verify-updater-manifest validate 4-platform stable & nightly manifests', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dcc-updater-manifest-'));
  try {
    const simulatedAssets = [
      ['desktop-x86_64-pc-windows-msvc', 'DCC.Buddy_0.2.0_x64-setup.exe'],
      ['desktop-x86_64-pc-windows-msvc', 'DCC.Buddy_0.2.0_x64-setup.exe.sig'],
      ['desktop-x86_64-pc-windows-msvc', 'DCC.Buddy_0.2.0_x64_en-US.msi'],
      ['desktop-x86_64-pc-windows-msvc', 'DCC.Buddy_0.2.0_x64_en-US.msi.sig'],
      ['desktop-aarch64-apple-darwin', 'DCC.Buddy_0.2.0_aarch64.app.tar.gz'],
      ['desktop-aarch64-apple-darwin', 'DCC.Buddy_0.2.0_aarch64.app.tar.gz.sig'],
      ['desktop-x86_64-apple-darwin', 'DCC.Buddy_0.2.0_x64.app.tar.gz'],
      ['desktop-x86_64-apple-darwin', 'DCC.Buddy_0.2.0_x64.app.tar.gz.sig'],
      ['desktop-x86_64-unknown-linux-gnu', 'DCC.Buddy_0.2.0_amd64.AppImage'],
      ['desktop-x86_64-unknown-linux-gnu', 'DCC.Buddy_0.2.0_amd64.AppImage.sig'],
    ];

    for (const [sub, file] of simulatedAssets) {
      const dir = path.join(tmpRoot, sub);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        path.join(dir, file),
        file.endsWith('.sig') ? `MINISIG_${file}` : `BINARY_${file}`,
      );
    }

    const changelogFile = path.join(tmpRoot, 'CHANGELOG.md');
    fs.writeFileSync(
      changelogFile,
      '# Changelog\n\n## [0.2.0] - 2026-12-08\n\n- Added multi-arch signed updater support.\n',
    );

    execFileSync(
      process.execPath,
      [
        path.join(rootDir, 'scripts/ci/create-updater-manifest.mjs'),
        tmpRoot,
        'v0.2.0',
        'dcc-mcp/dcc-mcp-desktop',
        '--output',
        'latest.json',
        '--changelog',
        changelogFile,
      ],
      { stdio: 'pipe' },
    );

    const latest = JSON.parse(fs.readFileSync(path.join(tmpRoot, 'latest.json'), 'utf8'));
    assert.equal(latest.version, '0.2.0');
    assert.ok(latest.notes.includes('multi-arch signed updater support'));
    for (const key of [
      'windows-x86_64',
      'windows-x86_64-msi',
      'darwin-aarch64',
      'darwin-x86_64',
      'linux-x86_64',
    ]) {
      assert.ok(latest.platforms[key], `missing platform key ${key}`);
      assert.ok(latest.platforms[key].signature.startsWith('MINISIG_'));
    }
    assert.notEqual(
      latest.platforms['darwin-aarch64'].url,
      latest.platforms['darwin-x86_64'].url,
    );

    const uploadedNamesPath = path.join(tmpRoot, 'uploaded-assets.json');
    fs.writeFileSync(
      uploadedNamesPath,
      JSON.stringify(simulatedAssets.map(([, file]) => file)),
    );
    execFileSync(
      process.execPath,
      [
        path.join(rootDir, 'scripts/ci/verify-updater-manifest.mjs'),
        path.join(tmpRoot, 'latest.json'),
        uploadedNamesPath,
      ],
      { stdio: 'pipe' },
    );
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('desktopUpdater store handles web-mode gracefully, unreleased 404s cleanly, and silent auto-upgrade toggle', async () => {
  const mod = await importTsModule('src/services/desktopUpdater.ts');
  const { useDesktopUpdaterStore, __setUpdaterInvokeForTests, endpointForChannel } = mod;

  assert.ok(endpointForChannel('stable').endsWith('/latest.json'));
  assert.ok(endpointForChannel('nightly').endsWith('/latest-nightly.json'));

  // 1. Web / Mobile HTTP mode (no `__TAURI_INTERNALS__`) -> sets `web-mode` without throwing
  delete globalThis.window;
  __setUpdaterInvokeForTests(null);
  await useDesktopUpdaterStore.getState().checkForUpdate();
  assert.equal(useDesktopUpdaterStore.getState().phase, 'web-mode');

  // 2. Unreleased GitHub 404 before first tag -> clean `no-release` phase (not error)
  const invokedCalls = [];
  __setUpdaterInvokeForTests(async (cmd, args) => {
    invokedCalls.push({ cmd, args });
    if (cmd === 'check_desktop_app_update') {
      return {
        channel: args?.channel || 'stable',
        endpoint: endpointForChannel(args?.channel || 'stable'),
        currentVersion: '0.1.1',
        available: false,
        noReleasePublished: true,
      };
    }
    return { installed: true, version: '0.2.0', restarting: true };
  });

  await useDesktopUpdaterStore.getState().checkForUpdate();
  assert.equal(useDesktopUpdaterStore.getState().phase, 'no-release');
  assert.equal(useDesktopUpdaterStore.getState().errorMessage, null);

  // 3. Available update with `autoUpdateEnabled = false` -> stops at `available` without auto-installing
  useDesktopUpdaterStore.getState().setAutoUpdateEnabled(false);
  __setUpdaterInvokeForTests(async (cmd, args) => {
    invokedCalls.push({ cmd, args });
    if (cmd === 'check_desktop_app_update') {
      return {
        channel: args?.channel || 'stable',
        endpoint: endpointForChannel(args?.channel || 'stable'),
        currentVersion: '0.1.1',
        available: true,
        availableVersion: '0.2.0',
        notes: 'Signed multi-platform release',
        noReleasePublished: false,
      };
    }
    return { installed: true, version: '0.2.0', restarting: true };
  });

  await useDesktopUpdaterStore.getState().checkForUpdate({ silentAutoInstall: true });
  assert.equal(useDesktopUpdaterStore.getState().phase, 'available');
  assert.equal(useDesktopUpdaterStore.getState().availableVersion, '0.2.0');
  assert.ok(!invokedCalls.some((c) => c.cmd === 'install_desktop_app_update'));

  // 4. Enable background auto-update -> `silentAutoInstall: true` triggers `install_desktop_app_update`
  useDesktopUpdaterStore.getState().setAutoUpdateEnabled(true);
  await useDesktopUpdaterStore.getState().checkForUpdate({ silentAutoInstall: true });
  assert.equal(useDesktopUpdaterStore.getState().phase, 'ready');
  assert.ok(invokedCalls.some((c) => c.cmd === 'install_desktop_app_update'));

  __setUpdaterInvokeForTests(null);
});
