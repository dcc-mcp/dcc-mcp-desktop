// Opt-in only. This launches the linked CueMesh router and a Node instance of
// the production workbench. No WebView, input controller or existing daemon.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync } from 'node:fs';
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import { runContract } from './agent-contract-lifecycle.mjs';

const windows = process.platform === 'win32';
const test = 'cuemesh_host::agent_contract::live_session_contract';
const echo = process.argv.includes('--echo');
const codebuddy = process.argv.includes('--codebuddy');
const drafts = process.argv.includes('--drafts');
if ((drafts && (echo || codebuddy)) ||
    process.argv.slice(2).some(flag => !['--echo', '--codebuddy', '--drafts'].includes(flag))) {
  throw new Error('Use --drafts alone or a supported service check.');
}
const runner = resolve('node_modules/vite-node/vite-node.mjs');
if (!existsSync(runner)) throw new Error('Prepare desktop dependencies before running the live contract.');

function find(name) {
  for (const root of (process.env.PATH || '').split(delimiter).filter(isAbsolute)) {
    for (const ext of windows ? ['.exe', '.cmd', '.bat', '.com'] : ['']) {
      const file = join(root, name + ext);
      if (existsSync(file)) return file;
    }
  }
}

function codexBin() {
  const found = process.env.DCC_BUDDY_TEST_CODEX_BIN || find('codex');
  if (!found || !isAbsolute(found)) throw new Error('Missing local Codex installation.');
  if (!windows || found.toLowerCase().endsWith('.exe')) return realpathSync(found);
  const arch = process.arch === 'arm64' ? 'aarch64' : 'x86_64';
  const file = join(dirname(found), 'node_modules/@openai/codex/node_modules/@openai',
    'codex-win32-' + process.arch, 'vendor', arch + '-pc-windows-msvc', 'bin/codex.exe');
  if (!existsSync(file)) throw new Error('Set DCC_BUDDY_TEST_CODEX_BIN to the installed native executable.');
  return realpathSync(file);
}

function testBinary() {
  const result = spawnSync(process.execPath, ['scripts/ci/verify-rust-toolchain.mjs', 'cargo', 'test',
    '--manifest-path', 'src-tauri/Cargo.toml',
    '--locked', '--bin', 'dcc-mcp-desktop', '--no-run', '--message-format=json'], {
    env: { ...process.env, RUSTUP_AUTO_INSTALL: '0' }, encoding: 'utf8', windowsHide: true,
    maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'inherit'],
  });
  const artifacts = (result.stdout || '').split('\n').flatMap(line => {
    try { return [JSON.parse(line)]; } catch { return []; }
  });
  const executables = artifacts.filter(row => row.reason === 'compiler-artifact' &&
    row.target.name === 'dcc-mcp-desktop' && row.profile.test && row.executable);
  if (result.status !== 0 || executables.length !== 1) throw new Error('Build the desktop test binary and required sidecars first.');
  return realpathSync(executables[0].executable);
}

const codex = codebuddy ? null : codexBin();
// Tauri embeds the frontend even in an ignored Rust test. Use the already
// prepared dependency tree on a clean checkout without running npm again.
if (!existsSync(resolve('dist/index.html'))) {
  const build = spawnSync(process.execPath, [resolve('node_modules/vite/bin/vite.js'), 'build'], {
    windowsHide: true, stdio: ['ignore', 'inherit', 'inherit'],
  });
  if (build.status !== 0 || !existsSync(resolve('dist/index.html'))) throw new Error('Frontend build failed.');
}
const binary = testBinary();
const secret = randomBytes(32).toString('hex');
const nonce = echo ? randomBytes(12).toString('hex') : '';
await runContract(async ({ root, launchHost, launchClient }) => {
  const path = [];
  if (windows) {
    if (codex) path.push(dirname(codex));
    path.push(join(process.env.SystemRoot, 'System32'), process.env.SystemRoot);
  } else {
    const bin = join(root, 'bin');
    mkdirSync(bin);
    if (codex) symlinkSync(codex, join(bin, 'codex'));
    symlinkSync(process.execPath, join(bin, 'node'));
    path.push(bin, '/usr/bin', '/bin');
  }
  const env = Object.fromEntries(['PATH', 'PATHEXT', 'SystemRoot', 'WINDIR', 'ComSpec', 'ProgramFiles',
    'ProgramData', 'ProgramW6432', 'OS', 'PROCESSOR_ARCHITECTURE', 'USERPROFILE', 'USERDOMAIN',
    'HOME', 'USER', 'USERNAME', 'LOCALAPPDATA', 'APPDATA', 'NVM_HOME', 'NVM_SYMLINK', 'LANG',
    'WORKBUDDY_CODE_BIN'].filter(key => process.env[key]).map(key => [key, process.env[key]]));
  Object.assign(env, {
    CUEMESH_HOME: root, CUEMESH_DIR: join(root, 'manifests'), CUEMESH_WORKSPACE: join(root, 'workspace'),
    CUEMESH_PERSONAL_DIR: join(root, 'personal'), CUEMESH_ARTIFACTS_DIR: join(root, 'artifacts'),
    CUEMESH_AUTO_UPGRADE: 'false', DCC_MCP_DISABLE_UPDATE_CHECK: '1', DISABLE_AUTOUPDATER: '1',
    TEMP: root, TMP: root, TMPDIR: root, DCC_BUDDY_CONTRACT_PATH: path.join(delimiter),
    DCC_BUDDY_CONTRACT_TOKEN: secret,
    ...(!windows && { DCC_BUDDY_CONTRACT_FALLBACK: find('codebuddy') || find('workbuddy-code') || '' }),
    ...(codebuddy && { DCC_BUDDY_CONTRACT_AGENT: 'codebuddy' }),
    ...(echo && { DCC_BUDDY_CONTRACT_ECHO: nonce }),
  });
  const host = await launchHost(binary, ['--ignored', '--exact', test, '--test-threads=1'], { env });
  if (!host) return;
  const address = JSON.parse(readFileSync(host.file, 'utf8'));
  if (address.pid !== host.pid || !/^http:\/\/127\.0\.0\.1:\d+$/.test(address.origin) || !address.instance) {
    throw new Error('Could not bind the isolated service owner.');
  }
  const storage = drafts ? ['--experimental-webstorage', '--localstorage-file=' + join(root, 'preferences.db')] : [];
  return launchClient(process.execPath, [...storage, runner, 'scripts/tests/agent-contract.ts'], {
    env: { ...env, DCC_BUDDY_CONTRACT_TOKEN: '', DCC_BUDDY_CONTRACT_ECHO: '', NODE_ENV: 'test' },
  }, JSON.stringify({ ...address, token: secret, nonce, codebuddy, drafts }));
});
