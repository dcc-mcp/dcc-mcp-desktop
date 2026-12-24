// Sync one explicit, local dcc-cua checkout. No registry, network or git operations.
import { createHash } from 'node:crypto';
import { readFile, writeFile, mkdir, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const target = fileURLToPath(new URL('../src/vendor/cua/', import.meta.url));
const [source, option] = process.argv.slice(2);
if (!source || (option && option !== '--check')) {
  throw new Error('Usage: node scripts/vendor-cua-overlay.mjs <local-dcc-cua> [--check]');
}

const root = resolve(source);
const overlayPath = resolve(root, 'browser-extension/chrome/swarm-overlay.ts');
const licensePath = resolve(root, 'LICENSE');

const normalize = (text) => text.replaceAll('\r\n', '\n');
const files = new Map([
  ['swarm-overlay.ts', overlayPath],
  ['LICENSE', licensePath],
]);

if (!option) await mkdir(target, { recursive: true });

const digest = createHash('sha256');
const contents = new Map();
for (const name of [...files.keys()].sort()) {
  const value = normalize(await readFile(files.get(name), 'utf8'));
  contents.set(name, value);
  digest.update(name + '\0' + value + '\0');
}
contents.set(
  'SOURCE',
  `dcc-mcp/dcc-cua browser-extension/chrome/swarm-overlay.ts + LICENSE\nSHA256 ${digest.digest('hex')}\n`,
);

for (const item of await readdir(target, { withFileTypes: true })) {
  if (!item.isFile() || !contents.has(item.name)) {
    throw new Error('Review unexpected vendor entry: ' + item.name);
  }
}

for (const [name, value] of contents) {
  const dest = resolve(target, name);
  if (!option) {
    await writeFile(dest, value);
  } else if (normalize(await readFile(dest, 'utf8')) !== value) {
    throw new Error('Vendor drift: ' + name);
  }
}

console.log(contents.get('SOURCE'));
