import assert from 'node:assert/strict';
import { chmod, copyFile, mkdir, stat } from 'node:fs/promises';
import path from 'node:path';

const target = process.argv[2];
assert.ok(target, 'usage: node scripts/ci/stage-voice-bridge.mjs <target-triple>');

const root = process.cwd();
const isWindows = target.includes('windows');
const suffix = isWindows ? '.exe' : '';
const cargoTargetDir = process.env.CARGO_TARGET_DIR
  ? path.resolve(process.env.CARGO_TARGET_DIR)
  : path.join(root, 'src-tauri', 'target');

const builtBinary = path.join(cargoTargetDir, target, 'release', `dcc-voice-bridge${suffix}`);
const builtStat = await stat(builtBinary).catch(() => null);
assert.ok(
  builtStat && builtStat.size > 0,
  `Built dcc-voice-bridge binary not found or empty at ${builtBinary}. Build it first with cargo build -p dcc-voice-bridge --target ${target} --release.`,
);

const binariesDir = path.join(root, 'src-tauri', 'binaries');
await mkdir(binariesDir, { recursive: true });
const stagedPath = path.join(binariesDir, `dcc-voice-bridge-${target}${suffix}`);
await copyFile(builtBinary, stagedPath);
if (!isWindows) {
  await chmod(stagedPath, 0o755);
}
console.log(`staged dcc-voice-bridge -> ${path.relative(root, stagedPath)} (${builtStat.size} bytes)`);
