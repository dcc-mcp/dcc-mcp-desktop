import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

const command = process.argv[2];
const args = process.argv.slice(3);
if (!command) {
  throw new Error('usage: node scripts/ci/node-env.mjs <command> [args...]');
}

const nodeExecutable = process.execPath;
const nodeDir = path.dirname(nodeExecutable);
const isNpm = command === 'npm';
const npmCli = [
  path.join(nodeDir, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  path.join(nodeDir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
].find((candidate) => existsSync(candidate));
if (isNpm && !npmCli) {
  throw new Error('The configured Node.js installation does not include npm');
}
// Use the same runtime as the wrapper even when the Windows shell has no Node on PATH.
const useNode = isNpm || command === 'node';
const spawnCommand = useNode ? nodeExecutable : command;
const spawnArgs = isNpm ? [npmCli, ...args] : args;
const pathSeparator = process.platform === 'win32' ? ';' : ':';
const inheritedEnv = { ...process.env };
const pathEntries = [
  nodeDir,
  path.join(process.cwd(), 'node_modules', '.bin'),
  ...(process.env.Path ?? process.env.PATH ?? '').split(pathSeparator),
].filter(Boolean);
const uniquePathEntries = [...new Set(pathEntries)];
const maxWindowsPathChars = 7900;
const boundedPathEntries = [];
for (const entry of uniquePathEntries) {
  const candidateLength = boundedPathEntries.length === 0
    ? entry.length
    : boundedPathEntries.join(pathSeparator).length + pathSeparator.length + entry.length;
  if (process.platform === 'win32' && candidateLength > maxWindowsPathChars) break;
  boundedPathEntries.push(entry);
}
const nextPath = boundedPathEntries.join(pathSeparator);
if (process.platform === 'win32') {
  // Node sorts duplicate Windows keys before spawning. An inherited PATH
  // would win over Path and discard the selected runtime and local tools.
  for (const key of Object.keys(inheritedEnv)) {
    if (/^path$/i.test(key)) delete inheritedEnv[key];
  }
  inheritedEnv.Path = nextPath;
} else {
  inheritedEnv.PATH = nextPath;
}
const result = spawnSync(spawnCommand, spawnArgs, {
  stdio: 'inherit',
  shell: !useNode && process.platform === 'win32',
  env: inheritedEnv,
});
if (result.error) {
  throw result.error;
}
process.exit(result.status ?? 1);
