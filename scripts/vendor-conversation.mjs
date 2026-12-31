// Sync one explicit, local dcc-assistant checkout. No registry, network or git operations.
import { createHash } from 'node:crypto';
import { readFile, writeFile, mkdir, readdir, lstat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const target = fileURLToPath(new URL('../src/vendor/conversation/', import.meta.url));
const [source, option] = process.argv.slice(2);
if (!source || (option && option !== '--check')) {
  throw new Error('Usage: node scripts/vendor-conversation.mjs <local-dcc-assistant> [--check]');
}
const root = resolve(source);
for (const name of ['package.json', 'LICENSE', 'src', 'src/conversation']) {
  const entry = await lstat(resolve(root, name));
  const directory = name === 'src' || name === 'src/conversation';
  if (!(directory ? entry.isDirectory() : entry.isFile())) throw new Error('Unexpected source type: ' + name);
}
const manifest = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'));
if (manifest.name !== '@dcc-mcp/dcc-assistant') throw new Error('Expected a local dcc-assistant checkout');
const files = new Map();
for (const entry of await readdir(resolve(root, 'src/conversation'), { withFileTypes: true })) {
  if (!entry.isFile() || !/^[\w-]+\.(?:tsx?|css)$/.test(entry.name)) throw new Error('Unexpected entry: ' + entry.name);
  files.set(entry.name, resolve(root, 'src/conversation', entry.name));
}
files.set('LICENSE', resolve(root, 'LICENSE'));
for (const name of [
  'Reply.tsx', 'Gallery.tsx', 'conversation.css', 'Persona.tsx', 'persona-motion.ts', 'persona.css',
  'DocumentPreviewCard.tsx', 'sourceBadge.ts',
  'ActivityDots.tsx', 'activity-dots.css', 'useActivityClock.ts', 'HostTheme.ts', 'host.css',
]) {
  if (!files.has(name)) throw new Error('Incomplete source: ' + name);
}
if (!option) await mkdir(target, { recursive: true });
const normalize = text => text.replaceAll('\r\n', '\n');
const digest = createHash('sha256');
const contents = new Map();
for (const name of [...files.keys()].sort()) {
  const value = normalize(await readFile(files.get(name), 'utf8'));
  contents.set(name, value);
  digest.update(name + '\0' + value + '\0');
}
contents.set('SOURCE', 'dcc-mcp/dcc-assistant src/conversation + LICENSE\nSHA256 ' + digest.digest('hex') + '\n');
for (const item of await readdir(target, { withFileTypes: true })) {
  if (!item.isFile() || !contents.has(item.name)) throw new Error('Review unexpected vendor entry: ' + item.name);
}
for (const [name, value] of contents) {
  const path = resolve(target, name);
  if (!option) await writeFile(path, value);
  else if (normalize(await readFile(path, 'utf8')) !== value) throw new Error('Vendor drift: ' + name);
}
console.log(contents.get('SOURCE'));
