// Opt-in only. This launches the linked CueMesh router and a Node instance of
// the production workbench. No WebView, input controller or existing daemon.
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const windows = process.platform === 'win32';
const test = 'cuemesh_host::agent_contract::live_session_contract';
const echo = process.argv.includes('--echo');
const codebuddy = process.argv.includes('--codebuddy');
if (process.argv.slice(2).some(flag => !['--echo', '--codebuddy'].includes(flag))) {
  throw new Error('Only --echo and --codebuddy are supported.');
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
  const result = spawnSync('vx', ['cargo', 'test', '--manifest-path', 'src-tauri/Cargo.toml',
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

function completed(child) {
  return new Promise(resolve => {
    child.once('error', () => resolve(-1));
    child.once('exit', code => resolve(code ?? -1));
  });
}

const codex = codebuddy ? null : codexBin();
const binary = testBinary();
const parent = realpathSync(tmpdir());
const root = mkdtempSync(join(parent, 'dcc-buddy-contract-'));
const secret = randomBytes(32).toString('hex');
const nonce = echo ? randomBytes(12).toString('hex') : '';
let host, client, closed, clientClosed, cleaning;
async function cleanup(signal) {
  if (cleaning) return cleaning;
  cleaning = (async () => {
    if (signal) process.exitCode = process.exitCode || 1;
    if (client && client.exitCode === null && client.signalCode === null) {
      client.kill();
      if (clientClosed) {
        const timer = setTimeout(() => client.kill('SIGKILL'), 3000);
        await clientClosed;
        clearTimeout(timer);
      }
    }
    if (host && closed) {
      try { writeFileSync(join(root, 'stop'), ''); } catch {}
      const timer = setTimeout(() => host.kill(), 8000);
      const status = await closed;
      clearTimeout(timer);
      if (status !== 0) process.exitCode = 1;
    }
    if (dirname(root) === parent && basename(root).startsWith('dcc-buddy-contract-') && realpathSync(root) === root) {
      // Provider processes can release the workspace handle just after the host exits on Windows.
      await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 240 });
    }
  })();
  return cleaning;
}
const onSignal = signal => {
  void cleanup(signal).finally(() => process.exit(process.exitCode || 1));
};
process.once('SIGINT', onSignal);
process.once('SIGTERM', onSignal);
try {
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
    DCC_BUDDY_CONTRACT_TOKEN: secret, DCC_BUDDY_CONTRACT_FALLBACK: find('codebuddy') || find('workbuddy-code') || '',
    ...(codebuddy && { DCC_BUDDY_CONTRACT_AGENT: 'codebuddy' }),
    ...(echo && { DCC_BUDDY_CONTRACT_ECHO: nonce }),
  });
  host = spawn(binary, ['--ignored', '--exact', test, '--test-threads=1'], {
    cwd: root, env, stdio: 'ignore', windowsHide: true,
  });
  closed = completed(host);
  const ready = join(root, 'ready.json');
  for (let i = 0; i < 150 && !existsSync(ready) && host.exitCode === null; i++) await delay(100);
  if (!existsSync(ready)) throw new Error('Isolated CueMesh did not start.');
  const address = JSON.parse(readFileSync(ready, 'utf8'));
  if (address.pid !== host.pid || !/^http:\/\/127\.0\.0\.1:\d+$/.test(address.origin) || !address.instance) {
    throw new Error('Could not bind the isolated service owner.');
  }
  client = spawn(process.execPath, [runner, 'scripts/tests/agent-contract.ts'], {
    env: { ...env, DCC_BUDDY_CONTRACT_TOKEN: '', DCC_BUDDY_CONTRACT_ECHO: '', NODE_ENV: 'test' },
    windowsHide: true, timeout: 200_000, stdio: ['pipe', 'inherit', 'inherit'],
  });
  clientClosed = completed(client);
  client.stdin.on('error', () => {});
  client.stdin.end(JSON.stringify({ ...address, token: secret, nonce, codebuddy }));
  if (await clientClosed !== 0) process.exitCode = 1;
} finally {
  process.removeListener('SIGINT', onSignal);
  process.removeListener('SIGTERM', onSignal);
  await cleanup();
}
