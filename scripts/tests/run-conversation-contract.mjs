// Compile only the companion's opt-in test host. The installed service,
// desktop process, user profiles and model providers are never selected.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { resolveRust } from '../ci/verify-rust-toolchain.mjs';
import { runContract } from './agent-contract-lifecycle.mjs';

if (process.argv.length !== 3 || !process.argv[2]) throw new Error('Provide the matching CueMesh checkout.');
const service = realpathSync(process.argv[2]);
const test = 'automation_mcp::desktop_actions::targeted_tests::conversation_contract::desktop_display_contract';
const source = 'crates/cuemesh-server/src/automation_mcp/desktop_actions/targeted_tests/conversation_contract.rs';
if (!existsSync(join(service, source))) throw new Error('This CueMesh checkout lacks the conversation contract.');
const { cargo, env } = resolveRust({ configuration: readFileSync(join(service, 'rust-toolchain.toml'), 'utf8') });
// Isolate the two toolchain caches when an outer build sets CARGO_TARGET_DIR.
if (process.env.DCC_BUDDY_CONTRACT_TARGET_DIR) {
  env.CARGO_TARGET_DIR = resolve(process.env.DCC_BUDDY_CONTRACT_TARGET_DIR);
}
const built = spawnSync(cargo, ['test', '--locked', '-p', 'cuemesh-server', '--lib', '--no-run', '--message-format=json'], {
  cwd: service, env, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 64 * 1024 * 1024,
});
const executables = (built.stdout || '').split('\n').flatMap(line => {
  try {
    const row = JSON.parse(line);
    if (row.reason === 'compiler-message' && row.message.level === 'error') console.error(row.message.rendered);
    return row.reason === 'compiler-artifact' && row.target.name === 'cuemesh_server' && row.executable && row.profile.test
      ? [realpathSync(row.executable)] : [];
  } catch { return []; }
});
if (built.status !== 0 || executables.length !== 1) throw new Error('Companion test build failed.');
const runner = resolve('node_modules/vitest/vitest.mjs');
if (!existsSync(runner)) throw new Error('Run vx just install first.');

await runContract(async ({ root, launchHost, launchClient }) => {
  const token = randomBytes(32).toString('hex');
  const system = Object.fromEntries(['SystemRoot', 'WINDIR', 'ComSpec', 'LANG', 'LC_ALL', 'PATHEXT', 'OS', 'PROCESSOR_ARCHITECTURE']
    .filter(key => process.env[key]).map(key => [key, process.env[key]]));
  const isolated = {
    ...system, HOME: root, USERPROFILE: root, LOCALAPPDATA: root, APPDATA: root, TMP: root, TEMP: root, TMPDIR: root,
    PATH: process.platform === 'win32' ? join(process.env.SystemRoot, 'System32') : '/usr/bin:/bin',
  };
  const hostEnv = {
    ...isolated, DCC_BUDDY_CONTRACT_TOKEN: token, CUEMESH_HOME: root, CUEMESH_DIR: join(root, 'manifests'),
    CUEMESH_WORKSPACE: join(root, 'workspace'), CUEMESH_PERSONAL_DIR: join(root, 'personal'),
  };
  function stage() {
    const location = join(root, 'stage');
    if (!existsSync(location)) return 'startup';
    const current = readFileSync(location, 'utf8');
    return ['history', 'binding', 'inspect', 'expanded', 'minimal', 'steps_only', 'hidden', 'stale_check'].includes(current)
      ? current : 'unknown';
  }
  const started = await launchHost(executables[0], ['--exact', '--ignored', test], { env: hostEnv })
    .catch(() => { throw new Error('Isolated service failed during ' + stage()); });
  if (!started) return 1;
  const { origin, pid } = JSON.parse(readFileSync(started.file, 'utf8'));
  if (pid !== started.pid || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin)) throw new Error('Invalid isolated binding.');
  const result = await launchClient(process.execPath, [runner, 'run', 'src/windows/main/ConversationDisplay.bridge.test.tsx'], {
    env: { ...isolated, CI: 'true', DCC_BUDDY_DISPLAY_ORIGIN: origin, DCC_BUDDY_DISPLAY_TOKEN: token,
      DCC_BUDDY_DISPLAY_ROOT: root, DCC_BUDDY_DISPLAY_PID: String(pid) },
  });
  if (result !== 0 || !existsSync(join(root, 'verified')) || readFileSync(join(root, 'verified'), 'utf8') !== 'ok') {
    throw new Error('No verified conversation receipt. Last isolated stage: ' + stage());
  }
  console.log('Verified stored history, all four display modes and a stale update over the private surface connection.');
  return 0;
});
