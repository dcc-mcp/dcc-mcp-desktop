import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { childEnvironment } from './child-path.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const desktopConfiguration = readFileSync(path.join(root, 'rust-toolchain.toml'), 'utf8');
function pinnedVersion(configuration) {
  const pin = configuration.match(/^\s*channel\s*=\s*"(\d+\.\d+\.\d+)"/m)?.[1];
  if (!pin) throw new Error('rust-toolchain.toml must pin a Rust release');
  return pin;
}

export function hostTarget(platform = process.platform, arch = process.arch) {
  if (platform === 'win32') return 'x86_64-pc-windows-msvc';
  if (platform === 'darwin') return arch === 'arm64' ? 'aarch64-apple-darwin' : 'x86_64-apple-darwin';
  if (platform === 'linux' && arch === 'x64') return 'x86_64-unknown-linux-gnu';
  throw new Error('Unsupported desktop build host: ' + platform + '/' + arch);
}

function rustupBinary(environment) {
  const name = process.platform === 'win32' ? 'rustup.exe' : 'rustup';
  const user = path.join(environment.CARGO_HOME || path.join(homedir(), '.cargo'), 'bin', name);
  return existsSync(user) ? user : name;
}

function readTool(command, args, env) {
  try {
    return execFileSync(command, args, { env, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  } catch (error) {
    throw new Error(path.basename(command) + ' ' + args.join(' ') + ' failed: ' + (error.stderr || error.message));
  }
}

export function resolveRust({ host = hostTarget(), target = host, environment = process.env, read = readTool,
  configuration = desktopConfiguration } = {}) {
  const channel = pinnedVersion(configuration);
  const toolchain = channel + '-' + host;
  const rustup = rustupBinary(environment);
  const env = { ...environment, RUSTUP_AUTO_INSTALL: '0', RUSTUP_TOOLCHAIN: toolchain };
  const instructions = configuration === desktopConfiguration
    ? 'Install the pinned desktop toolchain and target explicitly before running the test.'
    : 'Install the companion toolchain explicitly before running its contract.';
  const installed = read(rustup, ['toolchain', 'list'], env).split(/\r?\n/).map(row => row.trim().split(/\s+/)[0]);
  if (!installed.includes(toolchain)) throw new Error('Missing Rust toolchain ' + toolchain + '. ' + instructions);
  const targets = read(rustup, ['target', 'list', '--installed', '--toolchain', toolchain], env).split(/\s+/);
  if (!targets.includes(target)) throw new Error('Missing Rust target ' + target + '. ' + instructions);

  // Resolve installed binaries before executing any compiler or Cargo proxy.
  const which = name => read(rustup, ['which', '--toolchain', toolchain, name], env);
  const rustc = which('rustc');
  const cargo = which('cargo');
  if (!path.isAbsolute(rustc) || !path.isAbsolute(cargo) || path.dirname(rustc) !== path.dirname(cargo)) {
    throw new Error('Expected rustc and cargo from the same installed toolchain');
  }
  const compiler = read(rustc, ['-vV'], env);
  if (compiler.match(/^host:\s*(.+)$/m)?.[1]?.trim() !== host ||
      compiler.match(/^release:\s*(.+)$/m)?.[1]?.trim() !== channel) {
    throw new Error('Rust version or host mismatch for ' + toolchain);
  }
  const cargoVersion = read(cargo, ['-V'], env);
  if (cargoVersion.split(' ')[1] !== channel) throw new Error('Cargo version mismatch for ' + toolchain);

  // The Tauri process and its children must see the same native tools, even
  // when the parent vx PATH contains an older provider or a GNU rustup proxy.
  const child = childEnvironment(env, [path.dirname(rustc), path.dirname(process.execPath)], { retainVx: true });
  child.CARGO = cargo;
  child.RUSTC = rustc;
  child.DCC_BUDDY_NODE = process.execPath;
  if (child.CARGO_TARGET_DIR) child.CARGO_TARGET_DIR = path.resolve(root, child.CARGO_TARGET_DIR);
  return { cargo, env: child, receipt: { toolchain, host, target, version: channel, cargo: cargoVersion, autoInstall: child.RUSTUP_AUTO_INSTALL } };
}

function run(command, args, env) {
  const result = spawnSync(command, args, { cwd: root, env, stdio: 'inherit', windowsHide: true });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [mode, ...args] = process.argv.slice(2);
  const { cargo, env } = resolveRust();
  if (mode !== 'cargo' || !['test', 'build'].includes(args[0])) throw new Error('Expected a Cargo test or build.');
  run(cargo, args, env);
}
