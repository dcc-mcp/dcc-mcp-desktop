import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = process.cwd();
const configPath = path.join(root, 'config', 'sidecars.json');
const outputDir = path.join(root, 'src-tauri', 'binaries');
const target = process.argv[2] ?? process.env.TARGET_TRIPLE;

if (!target) {
  throw new Error('usage: node scripts/ci/fetch-sidecars.mjs <target-triple>');
}

const config = JSON.parse(await readFile(configPath, 'utf8'));
await mkdir(outputDir, { recursive: true });

for (const binary of config.binaries) {
  const descriptor = binary.targets[target];
  if (!descriptor) {
    throw new Error(`no ${binary.name} sidecar configured for ${target}`);
  }
  const extension = target.includes('windows') ? '.exe' : '';
  const destination = path.join(outputDir, `${binary.name}-${target}${extension}`);
  const existing = await readFile(destination).catch(() => null);
  if (existing && createHash('sha256').update(existing).digest('hex') === descriptor.sha256) {
    if (!target.includes('windows')) {
      await chmod(destination, 0o755);
    }
    console.log(`verified cached ${path.relative(root, destination)}`);
    continue;
  }

  const url = `https://github.com/${binary.repository}/releases/download/${binary.releaseTag}/${descriptor.asset}`;
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`failed to download ${url}: HTTP ${response.status}`);
  }
  const downloadedBuffer = Buffer.from(await response.arrayBuffer());

  let binaryBuffer = downloadedBuffer;
  if (descriptor.archiveMember) {
    const expectedArchiveHash = descriptor.archiveSha256;
    if (expectedArchiveHash) {
      const archiveHash = createHash('sha256').update(downloadedBuffer).digest('hex');
      if (archiveHash !== expectedArchiveHash) {
        throw new Error(
          `${descriptor.asset} archive checksum mismatch: expected ${expectedArchiveHash}, got ${archiveHash}`,
        );
      }
    }
    const extractRoot = await mkdtemp(path.join(os.tmpdir(), `dcc-sidecar-${binary.name}-`));
    try {
      const archivePath = path.join(extractRoot, descriptor.asset);
      await writeFile(archivePath, downloadedBuffer);
      execFileSync('tar', ['-xf', archivePath, '-C', extractRoot], { stdio: 'pipe' });
      const extractedMember = path.join(extractRoot, descriptor.archiveMember);
      binaryBuffer = await readFile(extractedMember);
    } finally {
      await rm(extractRoot, { recursive: true, force: true });
    }
  }

  const hash = createHash('sha256').update(binaryBuffer).digest('hex');
  if (hash !== descriptor.sha256) {
    throw new Error(
      `${binary.name} (${descriptor.asset}) binary checksum mismatch: expected ${descriptor.sha256}, got ${hash}`,
    );
  }
  const temporary = `${destination}.download`;
  await writeFile(temporary, binaryBuffer);
  if (!target.includes('windows')) {
    await chmod(temporary, 0o755);
  }
  await rename(temporary, destination);
  console.log(`prepared ${path.relative(root, destination)}`);
}
