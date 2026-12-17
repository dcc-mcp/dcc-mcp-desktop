import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

const root = process.cwd();
const read = async (relative) => readFile(path.join(root, relative), 'utf8');
const SHA256 = /^[0-9a-f]{64}$/;

const manifest = async () => JSON.parse(await read('config/voice-runtimes.json'));

test('voice runtime manifest documents runtime, variants, models and sources', async () => {
  const m = await manifest();
  assert.equal(m.schemaVersion, 1);
  assert.equal(m.runtime.kind, 'local-speech-inference');
  assert.match(m.runtime.version, /^[0-9a-z]+$/);
  assert.ok(m.runtime.upstream.includes('/'));
  assert.ok(m.models.length >= 1);
});

test('manifest pins every required platform target with valid checksums', async () => {
  const m = await manifest();
  const required = [
    'x86_64-pc-windows-msvc',
    'aarch64-apple-darwin',
    'x86_64-apple-darwin',
    'x86_64-unknown-linux-gnu',
  ];
  for (const target of required) {
    assert.ok(m.targets[target], `missing target ${target}`);
    const entry = m.targets[target];
    assert.equal(typeof entry.supported, 'boolean');
    assert.ok(entry.variants.length >= 1, `no variants for ${target}`);
  }
  assert.ok(m.targets['aarch64-pc-windows-msvc'] === undefined);

  const win = m.targets['x86_64-pc-windows-msvc'];
  assert.ok(win.variants.some((variant) => variant.id === 'avx2'));
  assert.ok(win.variants.some((variant) => variant.id === 'no-avx2'));

  for (const entry of Object.values(m.targets)) {
    for (const variant of entry.variants) {
      assert.match(variant.sha256, SHA256);
      if (variant.archiveSha256) assert.match(variant.archiveSha256, SHA256);
      if (variant.archiveMember) assert.ok(variant.archiveMember.length > 0);
      assert.ok(variant.sources.length >= 1, 'variant needs an ordered source list');
      for (const source of variant.sources) assert.match(source, /^https:\/\//);
    }
  }
  for (const model of m.models) {
    assert.match(model.sha256, SHA256);
    assert.ok(model.sources.length >= 1);
    assert.equal(model.language, 'multilingual');
    for (const source of model.sources) assert.match(source, /^https:\/\//);
  }
});

test('Windows and Linux variants pin a complete runnable file set', async () => {
  const m = await manifest();
  const win = m.targets['x86_64-pc-windows-msvc'].variants[0];
  assert.ok(win.files?.length >= 1, 'Windows variant needs a file set');
  assert.equal(win.archiveMember, 'Release/whisper-cli.exe');
  const winNames = win.files.map((f) => f.name);
  for (const required of ['whisper-cli.exe', 'whisper.dll', 'ggml.dll', 'ggml-base.dll']) {
    assert.ok(winNames.includes(required), `Windows file set missing ${required}`);
  }
  assert.ok(win.files.some((f) => f.name.startsWith('ggml-cpu-')), 'needs a ggml CPU kernel');

  const linux = m.targets['x86_64-unknown-linux-gnu'].variants[0];
  assert.ok(linux.files?.length >= 1, 'Linux variant needs a file set');
  assert.equal(linux.archiveMember, 'whisper-bin-ubuntu-x64/whisper-cli');
  const linNames = linux.files.map((f) => f.name);
  for (const required of ['whisper-cli', 'libwhisper.so.1', 'libggml.so.1', 'libggml-base.so.1']) {
    assert.ok(linNames.includes(required), `Linux file set missing ${required}`);
  }
  assert.ok(linux.files.some((f) => f.name.startsWith('libggml-cpu-')), 'needs a ggml CPU kernel');

  // Every member is independently SHA-256 pinned, sized, and named by basename.
  for (const variant of [win, linux]) {
    let primaryCount = 0;
    for (const file of variant.files) {
      assert.match(file.sha256, SHA256);
      assert.ok(file.size > 0);
      assert.equal(path.basename(file.name), file.name);
      if (file.primary) primaryCount += 1;
    }
    assert.equal(primaryCount, 1, 'exactly one primary executable');
  }

  // The primary executable hashes match the verified upstream release bytes.
  const winPrimary = win.files.find((f) => f.primary);
  assert.equal(winPrimary.sha256, '5d6dfed3346283b7deda6059540903c9fcffb438bdb9691dbbef8703215e74ab');
  const linPrimary = linux.files.find((f) => f.primary);
  assert.equal(linPrimary.sha256, '83dc7b79be42a240583f83ee7f8ebfe7b5e06b527a8f217c18a1d4101d215dff');
  assert.equal(linux.files.find((f) => f.name === 'whisper-cli').executable, true);
  assert.equal(linux.files.find((f) => f.name === 'libwhisper.so.1').executable, false);
});

test('verification/install code uses complete file-set staging and async install', async () => {
  const rust = await read('src-tauri/src/voice_runtime.rs');
  assert.match(rust, /fn validate_artifact_bytes/);
  assert.match(rust, /fn fetch_verified/);
  assert.match(rust, /fn install_artifact_set/);
  assert.match(rust, /fn sha256_hex/);
  assert.match(rust, /static INSTALL_LOCK: Mutex/);
  assert.match(rust, /MAX_ARTIFACT_TOTAL_BYTES/);
  assert.match(rust, /enforce_body_limit/);
  assert.match(rust, /apply_unix_permissions/);
  assert.match(rust, /ModelInstallResult/);
  assert.match(rust, /staged file checksum mismatch/);
  assert.match(rust, /include_str!\("\.\.\/\.\.\/config\/voice-runtimes\.json"\)/);
});

test('install command runs off the main thread', async () => {
  const commands = await read('src-tauri/src/commands.rs');
  const block = commands.slice(
    commands.indexOf('pub async fn install_local_voice_runtime'),
    commands.indexOf('pub async fn install_local_voice_runtime') + 900,
  );
  assert.match(block, /pub async fn install_local_voice_runtime/);
  assert.match(block, /spawn_blocking/);
  assert.match(block, /install_local/);
});

test('frontend IPC client is registered in the Tauri command handler', async () => {
  const client = await read('src/api/voiceRuntimeClient.ts');
  const main = await read('src-tauri/src/main.rs');
  for (const command of ['get_voice_runtime_manifest', 'install_local_voice_runtime']) {
    assert.match(client, new RegExp(`'${command}'`));
    assert.ok(main.includes(`commands::${command}`), `missing command ${command}`);
  }
  assert.match(client, /InstallVoiceRuntimeReport/);
  assert.match(client, /VoiceModelInstallResult/);
});
