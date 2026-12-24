// Inspect an unpacked Windows app offline. Never execute the installer or the app.
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { brotliDecompressSync } from 'node:zlib';

const [executable, assets, ...rest] = process.argv.slice(2);
if (!assets || rest.length) {
  throw new Error('Usage: check-embedded-portraits.mjs <extracted-desktop-exe> <tauri-codegen-assets-dir>');
}
const { sha256 } = JSON.parse(await readFile(new URL('../src/lib/portraitAssets.json', import.meta.url), 'utf8'));
const binary = await readFile(executable);
if (binary.toString('ascii', 0, 2) !== 'MZ') throw new Error('Expected a Windows executable');

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const expected = new Set(Object.values(sha256));
const byDigest = new Map();
for (const file of await readdir(assets)) {
  if (!/\.(webp|json)$/.test(file)) continue;
  const packed = await readFile(resolve(assets, file));
  // Tauri can be built with or without compression.
  const raw = hash(packed);
  if (expected.has(raw)) {
    byDigest.set(raw, packed);
    continue;
  }
  try {
    const bytes = brotliDecompressSync(packed, { maxOutputLength: 16 * 1024 * 1024 });
    const digest = hash(bytes);
    if (expected.has(digest)) byDigest.set(digest, packed);
  } catch {
    // Unrelated files can be uncompressed. Missing expected bytes fail below.
  }
}

const missing = [];
for (const [path, digest] of Object.entries(sha256)) {
  const packed = byDigest.get(digest);
  if (!packed || !binary.includes('/branding/portraits/' + path) || !binary.includes(packed)) missing.push(path);
}
if (missing.length) throw new Error('Missing or different embedded portraits: ' + missing.join(', '));
console.log('Verified ' + Object.keys(sha256).length + ' embedded portrait assets. Executable SHA-256 ' + hash(binary));
