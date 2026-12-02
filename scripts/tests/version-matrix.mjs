import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { execFileSync } from 'node:child_process';

const root = process.cwd();
const target = process.argv[2] ?? 'x86_64-pc-windows-msvc';
const config = JSON.parse(readFileSync(join(root, 'config', 'sidecars.json'), 'utf8'));
const packageJson = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const cargo = readFileSync(join(root, 'src-tauri', 'Cargo.toml'), 'utf8').match(/^version\s*=\s*"([^"]+)"/m)?.[1];
const tauri = JSON.parse(readFileSync(join(root, 'src-tauri', 'tauri.conf.json'), 'utf8')).version;

assert.equal(packageJson.version, cargo, 'package and Cargo versions differ');
assert.equal(packageJson.version, tauri, 'package and Tauri versions differ');

const results = [];
for (const binary of config.binaries) {
  const descriptor = binary.targets[target];
  assert.ok(descriptor, `${binary.name} has no target descriptor for ${target}`);
  const suffix = target.includes('windows') ? '.exe' : '';
  const path = join(root, 'src-tauri', 'binaries', `${binary.name}-${target}${suffix}`);
  assert.ok(existsSync(path), `missing staged ${binary.name} for ${target}`);
  const digest = createHash('sha256').update(readFileSync(path)).digest('hex');
  assert.equal(digest, descriptor.sha256, `${binary.name} SHA-256 mismatch`);
  let version = 'unprobed';
  try {
    version = execFileSync(path, ['--version'], { encoding: 'utf8', timeout: 15_000 }).trim().split(/\r?\n/)[0] || version;
  } catch {
    version = 'probe-failed';
  }
  results.push({ id: binary.name, target, version, sha256: digest });
}

console.log(JSON.stringify({ client: packageJson.version, core: config.coreVersion, results }, null, 2));
