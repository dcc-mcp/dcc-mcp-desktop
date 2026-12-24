import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

const manifestScript = path.join(process.cwd(), 'scripts/ci/create-updater-manifest.mjs');
const verifyScript = path.join(process.cwd(), 'scripts/ci/verify-updater-manifest.mjs');

// Mirrors the layout of the aggregated release artifacts, including bundle names with spaces.
const windowsInstaller = 'desktop-x86_64-pc-windows-msvc/nsis/dcc-mcp Desktop_0.1.1_x64-setup.exe';
const macosUpdaterBundle = 'desktop-aarch64-apple-darwin/macos/dcc-mcp Desktop.app.tar.gz';
const linuxAppImage = 'desktop-x86_64-unknown-linux-gnu/appimage/dcc-mcp Desktop_0.1.1_amd64.AppImage';
const updaterAssets = [windowsInstaller, macosUpdaterBundle, linuxAppImage];
const otherBundles = [
  'desktop-x86_64-pc-windows-msvc/msi/dcc-mcp Desktop_0.1.1_x64_en-US.msi',
  'desktop-aarch64-apple-darwin/dmg/dcc-mcp Desktop_0.1.1_aarch64.dmg',
  'desktop-x86_64-unknown-linux-gnu/deb/dcc-mcp Desktop_0.1.1_amd64.deb',
];

const createArtifactRoot = ({ unsigned = [] } = {}) => {
  const root = mkdtempSync(path.join(tmpdir(), 'dcc-updater-manifest-'));
  for (const file of [...updaterAssets, ...otherBundles]) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), 'bundle');
    if (updaterAssets.includes(file) && !unsigned.includes(file)) {
      writeFileSync(path.join(root, `${file}.sig`), `signature of ${path.basename(file)}\n`);
    }
  }
  return root;
};

const run = (script, args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });

test('the manifest selects the updater asset of each platform and names it as GitHub does', () => {
  const root = createArtifactRoot();
  try {
    assert.equal(run(manifestScript, [root, 'v0.1.1']).status, 0);
    const manifest = JSON.parse(readFileSync(path.join(root, 'latest.json'), 'utf8'));
    const base = 'https://github.com/dcc-mcp/dcc-mcp-desktop/releases/download/v0.1.1';
    assert.equal(manifest.version, '0.1.1');
    assert.deepEqual(Object.keys(manifest.platforms).sort(), ['darwin-aarch64', 'linux-x86_64', 'windows-x86_64']);
    assert.equal(manifest.platforms['windows-x86_64'].url, `${base}/dcc-mcp.Desktop_0.1.1_x64-setup.exe`);
    assert.equal(manifest.platforms['darwin-aarch64'].url, `${base}/dcc-mcp.Desktop.app.tar.gz`);
    assert.equal(manifest.platforms['linux-x86_64'].url, `${base}/dcc-mcp.Desktop_0.1.1_amd64.AppImage`);
    assert.equal(manifest.platforms['darwin-aarch64'].signature, 'signature of dcc-mcp Desktop.app.tar.gz');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the manifest refuses a platform whose updater asset is unsigned', () => {
  const root = createArtifactRoot({ unsigned: [macosUpdaterBundle] });
  try {
    const result = run(manifestScript, [root, 'v0.1.1']);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /no updater signature found/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the manifest check passes only when every referenced asset was uploaded', () => {
  const root = createArtifactRoot();
  try {
    assert.equal(run(manifestScript, [root, 'v0.1.1']).status, 0);
    const manifestPath = path.join(root, 'latest.json');
    const assetsPath = path.join(root, 'asset-names.json');
    const uploaded = ['dcc-mcp.Desktop_0.1.1_x64-setup.exe', 'dcc-mcp.Desktop.app.tar.gz', 'dcc-mcp.Desktop_0.1.1_amd64.AppImage'];

    writeFileSync(assetsPath, JSON.stringify(uploaded));
    assert.equal(run(verifyScript, [manifestPath, assetsPath]).status, 0);

    writeFileSync(assetsPath, JSON.stringify(uploaded.filter((name) => !name.endsWith('.app.tar.gz'))));
    const result = run(verifyScript, [manifestPath, assetsPath]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /darwin-aarch64 points at dcc-mcp\.Desktop\.app\.tar\.gz/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
