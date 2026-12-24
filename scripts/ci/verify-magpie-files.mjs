// Optional offline inspection only. This cannot create a bundle or start a process.
import { createHash, createPublicKey, verify } from 'node:crypto';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pins from '../../config/magpie-windows.json' with { type: 'json' };

async function directory(path) {
  if (!path || /^[\\/]{2}/.test(path)) throw new Error('Local directory required');
  const root = resolve(path);
  if (!(await lstat(root)).isDirectory()) {
    throw new Error('Unexpected directory link');
  }
  const canonical = await realpath(root);
  if (/^[\\/]{2}/.test(canonical)) throw new Error('Local directory required');
  return canonical;
}

async function inspect(root, name, limit, hashOnly = false) {
  const path = join(root, name);
  const entry = await lstat(path, { bigint: true });
  if (!entry.isFile() || entry.nlink !== 1n || entry.size < 1n || entry.size > BigInt(limit) ||
      await realpath(path) !== path) throw new Error('Invalid or linked input');
  const file = await open(path, 'r');
  try {
    const stat = await file.stat({ bigint: true });
    if (stat.ino !== entry.ino || stat.dev !== entry.dev) throw new Error('Input changed');
    const hash = createHash('sha256');
    const chunks = [];
    let count = 0;
    for await (const chunk of file.createReadStream({ autoClose: false })) {
      count += chunk.length;
      if (count > limit) throw new Error('Oversized input');
      if (hashOnly) hash.update(chunk);
      else chunks.push(chunk);
    }
    const final = await file.stat({ bigint: true });
    if (BigInt(count) !== entry.size || final.mtimeNs !== entry.mtimeNs || final.size !== entry.size) {
      throw new Error('Input changed');
    }
    return hashOnly ? hash.digest('hex') : Buffer.concat(chunks);
  } finally {
    await file.close();
  }
}

async function verifyReleaseList(root) {
  const sums = await inspect(root, 'SHA256SUMS', 512 * 1024);
  const signature = (await inspect(root, 'SHA256SUMS.sig', 256)).toString('utf8').trim();
  if (!/^[A-Za-z0-9+/]{86}==$/.test(signature)) throw new Error('Invalid release signature');
  const key = createPublicKey({
    format: 'jwk',
    key: { kty: 'OKP', crv: 'Ed25519', x: Buffer.from(pins.releasePublicKey, 'base64').toString('base64url') },
  });
  const message = Buffer.concat([Buffer.from('magpie release ' + pins.version + '\n'), sums]);
  if (!verify(null, message, key, Buffer.from(signature, 'base64'))) throw new Error('Invalid release signature');
  const entries = sums.toString('utf8').split(/\r?\n/).map(line => line.trim().split(/\s+/))
    .filter(fields => fields[1]?.replace(/^\*/, '') === pins.bundle.asset);
  if (entries.length !== 1 || entries[0].length !== 2 || entries[0][0] !== pins.bundle.sha256) {
    throw new Error('Signed checksum mismatch');
  }
}

const files = [
  [pins.bundle.asset, 'magpie.exe', pins.bundle.sha256],
  ['LICENSE', 'LICENSE', pins.notices.LICENSE],
  ['THIRD_PARTY_NOTICES', 'THIRD_PARTY_NOTICES', pins.notices.THIRD_PARTY_NOTICES],
];

function assertPolicy() {
  if (pins.repository !== 'yetone/magpie-releases' || pins.target !== 'x86_64-pc-windows-msvc' ||
      pins.bundle.asset !== 'magpie-cli-windows-amd64.exe' ||
      pins.bundle.sha256 === pins.reuseOnly.sha256 ||
      pins.previous.some(p => [p.cli, p.desktop].includes(pins.bundle.sha256))) {
    throw new Error('Invalid Windows CLI policy');
  }
}

function maxBytes(name) {
  return name === 'magpie.exe' ? 256 * 1024 * 1024 : 4 * 1024 * 1024;
}

export async function verifyMagpieRelease(releaseDir) {
  assertPolicy();
  const source = await directory(releaseDir);
  await verifyReleaseList(source);
  for (const [asset, installed, expected] of files) {
    if (await inspect(source, asset, maxBytes(installed), true) !== expected) throw new Error('Release file mismatch');
  }
  return {
    status: 'release-only', extractedFiles: 'not-checked', version: pins.version, target: pins.target,
    cliSha256: pins.bundle.sha256, notices: pins.notices,
    releaseListSignature: 'verified', installerProvenance: 'not-checked',
    authenticode: 'not-checked', buildAttestation: 'not-checked',
  };
}

// The extracted tree must come from a separate package inspection. Never
// accept the release directory itself or a hard link as a second observation.
export async function verifyMagpieFiles(releaseDir, extractedAppDir) {
  assertPolicy();
  const source = await directory(releaseDir);
  const appRoot = await directory(extractedAppDir);
  const extractedPath = join(appRoot, 'magpie');
  const extracted = await directory(extractedPath);
  if (extracted !== extractedPath) throw new Error('Unexpected directory link');
  if (source === extracted) throw new Error('Separate extracted files required');
  const release = await verifyMagpieRelease(source);
  const contents = await readdir(extracted);
  if (contents.length !== files.length || !files.every(([, name]) => contents.includes(name))) {
    throw new Error('Unexpected installed file set');
  }
  for (const [, installed, expected] of files) {
    if (await inspect(extracted, installed, maxBytes(installed), true) !== expected) {
      throw new Error('Installed file mismatch');
    }
  }
  return { ...release, status: 'file-match', extractedFiles: 'verified' };
}

if (process.argv[1]) {
  let invokedAsEntry = false;
  try {
    invokedAsEntry = await realpath(resolve(process.argv[1])) ===
      await realpath(fileURLToPath(import.meta.url));
  } catch {
    console.error('Magpie file check failed. Unable to resolve the CLI entry path.');
    process.exitCode = 1;
  }
  if (invokedAsEntry) {
    try {
      if (process.argv.length !== 4) throw new Error('Expected two arguments');
      const report = process.argv[2] === '--release-only'
        ? await verifyMagpieRelease(process.argv[3])
        : await verifyMagpieFiles(process.argv[2], process.argv[3]);
      console.log(JSON.stringify(report));
    } catch {
      console.error('Magpie file check failed. Supply original signed release inputs and independently extracted app files.');
      process.exitCode = 1;
    }
  }
}
