import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const target = fileURLToPath(new URL('../src/vendor/agent-install-panel/', import.meta.url));
const [source, option] = process.argv.slice(2);
if (!source || (option && option !== '--check')) {
  throw new Error('Usage: node scripts/vendor-agent-install-panel.mjs <local-agent-ui-checkout> [--check]');
}
const root = resolve(source);
const packageJson = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'));
if (packageJson.name !== '@auroraview/agent-ui') throw new Error('Expected auroraview-agent-ui checkout');
const sourceCommit = '43e74e510c6f7eaf77f2a8dea11d6fadc086d6c9';
const headCommit = execFileSync('git', ['rev-parse', 'HEAD'], {
  cwd: root,
  encoding: 'utf8',
}).trim();
if (headCommit !== sourceCommit) {
  throw new Error(`Expected @auroraview/agent-ui checkout at ${sourceCommit}, found ${headCommit}`);
}
const files = ['agent-install-panel.tsx', 'agent-install-panel.css', 'LICENSE'];
const contents = new Map();
for (const name of files) {
  const repoPath = name === 'LICENSE' ? 'LICENSE' : `src/${name}`;
  const sourcePath = resolve(root, repoPath);
  const actual = (await readFile(sourcePath, 'utf8')).replaceAll('\r\n', '\n');
  const pinned = execFileSync('git', ['show', `${sourceCommit}:${repoPath}`], {
    cwd: root,
    encoding: 'utf8',
  }).replaceAll('\r\n', '\n');
  if (actual !== pinned) {
    throw new Error(`Source file differs from pinned revision ${sourceCommit}: ${repoPath}`);
  }
  contents.set(name, actual);
}
const manifest = [
  'try-auroraview/auroraview-agent-ui',
  `commit ${sourceCommit}`,
  ...files.map((name) => `${name} ${createHash('sha256').update(contents.get(name)).digest('hex')}`),
  '',
].join('\n');
contents.set('SOURCE', manifest);
if (!option) await mkdir(target, { recursive: true });
for (const [name, value] of contents) {
  const path = resolve(target, name);
  if (option === '--check') {
    if ((await readFile(path, 'utf8')).replaceAll('\r\n', '\n') !== value) throw new Error(`Vendor drift: ${name}`);
  } else {
    await writeFile(path, value);
  }
}
console.log(manifest);
