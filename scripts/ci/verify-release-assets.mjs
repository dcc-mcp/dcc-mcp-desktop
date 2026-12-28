// Verify the complete updater set before uploading any stable or nightly assets.
import { createHash, createPublicKey, verify } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { verifyPublicFeed } from './check-public-updater-feed.mjs';

export const updaterPlatforms = {
  'windows-x86_64': /_x64-setup\.exe$/,
  'windows-x86_64-msi': /_x64_[\w-]+\.msi$/,
  'darwin-aarch64': /_aarch64\.app\.tar\.gz$/,
  'darwin-x86_64': /_x64\.app\.tar\.gz$/,
  'linux-x86_64': /_amd64\.AppImage$/,
};
const platforms = updaterPlatforms;
const decode = value => Buffer.from(value, 'base64');
const lines = value => decode(value).toString('utf8').trimEnd().split(/\r?\n/);

// Tauri wraps a prehashed Minisign signature (ED) and public key (Ed) in base64.
export function verifySignature(bytes, signature, pubkey) {
  if (typeof signature !== 'string' || typeof pubkey !== 'string' || !signature.trim() || !pubkey.trim()) return false;
  const pubLines = lines(pubkey);
  const sigLines = lines(signature);
  if (pubLines.length < 2 || sigLines.length < 4) return false;
  const key = decode(pubLines[1]);
  const [, raw, comment, global] = sigLines;
  const packet = decode(raw);
  if (key.length !== 42 || packet.length !== 74 || key.toString('ascii', 0, 2) !== 'Ed' ||
      packet.toString('ascii', 0, 2) !== 'ED' || !packet.subarray(2, 10).equals(key.subarray(2, 10)) ||
      !comment.startsWith('trusted comment: ')) return false;
  const publicKey = createPublicKey({
    format: 'jwk', key: { kty: 'OKP', crv: 'Ed25519', x: key.subarray(10).toString('base64url') },
  });
  const sig = packet.subarray(10);
  const trusted = Buffer.from(comment.slice('trusted comment: '.length));
  return verify(null, createHash('blake2b512').update(bytes).digest(), publicKey, sig) &&
    verify(null, Buffer.concat([sig, trusted]), publicKey, decode(global));
}

export function verifyAssets(directory, manifestName, pubkey) {
  const read = name => readFileSync(join(directory, name));
  const files = readdirSync(directory);
  const manifest = JSON.parse(read(manifestName));
  // A candidate ships both immutable feeds. The Stable alias must be ready
  // before Beta goes public, including every migration hint and translation.
  const paired = manifestName === 'latest-beta.json';
  if (paired) {
    const { channel, tag, commit, ...shared } = manifest;
    if (channel !== 'beta' || tag !== 'v' + shared.version || !/^[a-f0-9]{40}$/.test(commit) ||
        !isDeepStrictEqual(shared, JSON.parse(read('latest.json')))) {
      throw new Error('Beta and Stable manifests must share the exact release metadata and signed platforms');
    }
  }
  if (Object.keys(manifest.platforms).length !== Object.keys(platforms).length) {
    throw new Error('Expected all five signed updater targets');
  }
  const hashes = new Map();
  for (const file of files) {
    if (!/^[\w.-]+$/.test(file)) throw new Error(`Unexpected release filename: ${file}`);
    const bytes = read(file);
    if (!bytes.length) throw new Error(`Empty asset: ${file}`);
    hashes.set(file, createHash('sha256').update(bytes).digest('hex'));
  }
  const bundles = new Set();
  for (const suffix of ['_aarch64.dmg', '_x64.dmg', '_amd64.deb']) {
    const matches = files.filter(name => name.endsWith(suffix));
    if (matches.length !== 1) throw new Error(`Expected one installer ending in ${suffix}`);
    bundles.add(matches[0]);
  }
  for (const [platform, suffix] of Object.entries(platforms)) {
    const entry = manifest.platforms[platform];
    if (!entry) throw new Error(`Missing platform: ${platform}`);
    const name = decodeURIComponent(new URL(entry.url).pathname.split('/').pop());
    if (!hashes.has(name) || !suffix.test(name) || !hashes.has(name + '.sig') ||
        read(name + '.sig').toString('utf8').trim() !== entry.signature ||
        !verifySignature(read(name), entry.signature, pubkey)) {
      throw new Error(`Invalid updater asset or signature for ${platform}`);
    }
    bundles.add(name);
    bundles.add(name + '.sig');
  }
  const checksums = [...bundles].map(name => `${hashes.get(name)}  ${name}`).sort();
  const entries = name => read(name).toString('utf8').trimEnd().split(/\r?\n/);
  const sums = files.filter(name => /^SHA256SUMS-.*\.txt$/.test(name));
  if (sums.length !== 4 || files.length !== bundles.size + sums.length + (paired ? 3 : 2) ||
      entries('SHA256SUMS.txt').sort().join('\n') !== checksums.join('\n') ||
      sums.flatMap(entries).sort().join('\n') !== checksums.join('\n')) {
    throw new Error('Incomplete or inconsistent release checksums');
  }
  return Object.fromEntries(hashes);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const directory = process.argv[3] || 'publish-flat';
  const pubkey = JSON.parse(readFileSync('src-tauri/tauri.conf.json')).plugins.updater.pubkey;
  const hashes = verifyAssets(directory, process.argv[2], pubkey);
  if (process.env.CHANNEL !== 'dry-run') {
    verifyPublicFeed(readFileSync(join(directory, process.argv[2])), {
      channel: process.env.CHANNEL, version: JSON.parse(readFileSync('package.json')).version,
      sha256: hashes[process.argv[2]],
    });
  }
  writeFileSync('release-hashes.json', JSON.stringify(hashes));
}
