import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

const root = process.cwd();
const read = async (relative) => readFile(path.join(root, relative), 'utf8');
const SHA256 = /^[0-9a-f]{64}$/;

test('voice runtime manifest documents runtime, variants, models and sources', async () => {
  const manifest = JSON.parse(await read('config/voice-runtimes.json'));
  assert.equal(manifest.schemaVersion, 1);
  assert.equal(manifest.runtime.kind, 'local-speech-inference');
  assert.match(manifest.runtime.version, /^[0-9a-z]+$/);
  assert.ok(manifest.runtime.upstream.includes('/'));
  assert.ok(manifest.models.length >= 1);
});

test('manifest pins every required platform target with valid checksums', async () => {
  const manifest = JSON.parse(await read('config/voice-runtimes.json'));
  const required = [
    'x86_64-pc-windows-msvc',
    'aarch64-apple-darwin',
    'x86_64-apple-darwin',
    'x86_64-unknown-linux-gnu',
  ];
  for (const target of required) {
    assert.ok(manifest.targets[target], `missing target ${target}`);
    const entry = manifest.targets[target];
    assert.equal(typeof entry.supported, 'boolean');
    assert.ok(entry.variants.length >= 1, `no variants for ${target}`);
  }
  assert.ok(manifest.targets['aarch64-pc-windows-msvc'] === undefined);

  const win = manifest.targets['x86_64-pc-windows-msvc'];
  assert.ok(win.variants.some((variant) => variant.id === 'avx2'));
  assert.ok(win.variants.some((variant) => variant.id === 'no-avx2'));

  for (const entry of Object.values(manifest.targets)) {
    for (const variant of entry.variants) {
      assert.match(variant.sha256, SHA256);
      if (variant.archiveSha256) assert.match(variant.archiveSha256, SHA256);
      if (variant.archiveMember) assert.ok(variant.archiveMember.length > 0);
      assert.ok(variant.sources.length >= 1, 'variant needs an ordered source list');
      for (const source of variant.sources) assert.match(source, /^https:\/\//);
    }
  }
  for (const model of manifest.models) {
    assert.match(model.sha256, SHA256);
    assert.ok(model.sources.length >= 1);
    assert.equal(model.language, 'multilingual');
    for (const source of model.sources) assert.match(source, /^https:\/\//);
  }
});

test('verification and install code reuse checksum gates and staged install', async () => {
  const rust = await read('src-tauri/src/voice_runtime.rs');
  assert.match(rust, /fn validate_artifact_bytes/);
  assert.match(rust, /fn fetch_verified/);
  assert.match(rust, /fn install_verified/);
  assert.match(rust, /fn sha256_hex/);
  assert.match(rust, /staged file checksum mismatch/);
  assert.match(rust, /fs::rename\(&active, &backup\)/);
  assert.match(rust, /include_str!\("\.\.\/\.\.\/config\/voice-runtimes\.json"\)/);
});

test('frontend IPC client is registered in the Tauri command handler', async () => {
  const client = await read('src/api/voiceRuntimeClient.ts');
  const main = await read('src-tauri/src/main.rs');
  for (const command of ['get_voice_runtime_manifest', 'install_local_voice_runtime']) {
    assert.match(client, new RegExp(`'${command}'`));
    assert.ok(main.includes(`commands::${command}`), `missing command ${command}`);
  }
});
