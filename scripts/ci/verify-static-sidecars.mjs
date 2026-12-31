import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, readFile, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = process.cwd();
const target = process.argv[2] ?? process.env.TARGET_TRIPLE;
assert.ok(target, 'usage: node scripts/ci/verify-static-sidecars.mjs <target-triple>');

const isWindows = target.includes('windows');
const suffix = isWindows ? '.exe' : '';
const targetFamily = isWindows ? 'windows' : target.includes('apple') ? 'macos' : target.includes('linux') ? 'linux' : 'other';
const hostFamily = os.platform() === 'win32' ? 'windows' : os.platform() === 'darwin' ? 'macos' : os.platform() === 'linux' ? 'linux' : 'other';
const canExecute = targetFamily === hostFamily;
const config = JSON.parse(await readFile(path.join(root, 'config', 'sidecars.json'), 'utf8'));

function platformMagic(bytes) {
  if (isWindows) {
    if (bytes.length < 64 || bytes[0] !== 0x4d || bytes[1] !== 0x5a) return false;
    const peOffset = bytes.readUInt32LE(0x3c);
    if (peOffset + 24 > bytes.length) return false;
    if (
      bytes[peOffset] !== 0x50 ||
      bytes[peOffset + 1] !== 0x45 ||
      bytes[peOffset + 2] !== 0x00 ||
      bytes[peOffset + 3] !== 0x00
    ) {
      return false;
    }
    const characteristics = bytes.readUInt16LE(peOffset + 22);
    return (characteristics & 0x2000) === 0;
  }
  if (target.includes('linux')) {
    if (
      bytes.length < 5 ||
      bytes[0] !== 0x7f ||
      bytes[1] !== 0x45 ||
      bytes[2] !== 0x4c ||
      bytes[3] !== 0x46
    ) {
      return false;
    }
    if (bytes[4] === 1) return bytes.length >= 52;
    if (bytes[4] === 2) return bytes.length >= 64;
    return false;
  }
  if (target.includes('apple')) {
    const isMachO64 =
      (bytes[0] === 0xcf && bytes[1] === 0xfa && bytes[2] === 0xed && bytes[3] === 0xfe) ||
      (bytes[0] === 0xfe && bytes[1] === 0xed && bytes[2] === 0xfa && bytes[3] === 0xcf);
    if (isMachO64) return bytes.length >= 32;
    const isFat =
      (bytes[0] === 0xca && bytes[1] === 0xfe && bytes[2] === 0xba && bytes[3] === 0xbe) ||
      (bytes[0] === 0xbe && bytes[1] === 0xba && bytes[2] === 0xfe && bytes[3] === 0xca);
    return isFat && bytes.length >= 8;
  }
  return false;
}

const receipt = {
  schema: 1,
  target,
  host: `${os.platform()}-${os.arch()}`,
  format: 'static-executable',
  binaries: [],
};

for (const binary of config.binaries) {
  assert.equal(binary.format, 'static-executable', `${binary.name} must declare static-executable format`);
  const descriptor = binary.targets[target];
  assert.ok(descriptor, `no ${binary.name} sidecar configured for ${target}`);
  const executable = path.resolve(root, 'src-tauri', 'binaries', `${binary.name}-${target}${suffix}`);
  const bytes = await readFile(executable);
  assert.ok(bytes.length > 0, `${binary.name} is empty`);
  assert.ok(platformMagic(bytes), `${binary.name} is not a native ${target} executable`);
  const digest = createHash('sha256').update(bytes).digest('hex');
  assert.equal(digest, descriptor.sha256, `${binary.name} checksum mismatch`);
  if (!isWindows && canExecute) {
    const mode = (await stat(executable)).mode;
    assert.ok((mode & 0o111) !== 0, `${binary.name} is not executable`);
    await chmod(executable, mode | 0o111);
  }
  const expectedVersion = binary.releaseTag.replace(/^v/, '');
  if (canExecute) {
    const versionOutput = execFileSync(executable, ['--version'], {
      encoding: 'utf8',
      timeout: 20_000,
      env: {
        ...process.env,
        DCC_MCP_CLI_NO_UPDATE_MAINTENANCE: 'true',
        DCC_MCP_CLI_AUTO_UPDATE: 'false',
        AGENT_BUDDY_DISABLE: '1',
        DCC_BUDDY_DISABLE: '1',
      },
    }).trim();
    assert.ok(versionOutput.split(/\s+/).includes(expectedVersion),
      `${binary.name} version mismatch, expected ${expectedVersion}, got ${versionOutput}`);
    receipt.binaries.push({ name: binary.name, path: executable, sha256: digest, version: expectedVersion });
    console.log(`[static-sidecar] ${binary.name} ${expectedVersion} ${target} ${digest}`);
  } else {
    receipt.binaries.push({ name: binary.name, path: executable, sha256: digest, version: expectedVersion, execution: 'cross-target-skipped' });
    console.log(`[static-sidecar] ${binary.name} ${expectedVersion} ${target} ${digest} (cross-target header/checksum only)`);
  }
}

console.log(JSON.stringify(receipt));
