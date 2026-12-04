import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = process.cwd();
const configPath = path.join(root, 'config', 'sidecars.json');
const outputDir = path.join(root, 'src-tauri', 'binaries');
const target = process.argv[2] ?? process.env.TARGET_TRIPLE;
const ZERO_SHA256 = '0'.repeat(64);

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
  const canReuseSourceFallback =
    existing &&
    existing.length > 0 &&
    descriptor.sha256 === ZERO_SHA256 &&
    Boolean(binary.sourceFallback);
  if (
    existing &&
    (createHash('sha256').update(existing).digest('hex') === descriptor.sha256 ||
      canReuseSourceFallback)
  ) {
    if (!target.includes('windows')) {
      await chmod(destination, 0o755);
    }
    console.log(`verified cached ${path.relative(root, destination)}`);
    continue;
  }

  const url = `https://github.com/${binary.repository}/releases/download/${binary.releaseTag}/${descriptor.asset}`;
  const response = await fetch(url);
  if (!response.ok) {
    if (response.status === 404 && binary.sourceFallback) {
      const { git, rev, package: pkg, bin } = binary.sourceFallback;
      const stagingRoot = await mkdtemp(path.join(os.tmpdir(), `${binary.name}-sidecar-`));
      try {
        console.log(`release ${binary.releaseTag} not published yet; building ${binary.name} from ${git}@${rev}`);
        execFileSync(
          'vx',
          [
            'cargo',
            'install',
            '--git',
            git,
            '--rev',
            rev,
            '--locked',
            pkg,
            '--bin',
            bin,
            '--target',
            target,
            '--root',
            stagingRoot,
            '--force',
          ],
          { stdio: 'inherit' },
        );
        const built = path.join(stagingRoot, 'bin', `${bin}${extension}`);
        const temporary = `${destination}.download`;
        await copyFile(built, temporary);
        if (!target.includes('windows')) {
          await chmod(temporary, 0o755);
        }
        await rename(temporary, destination);
        console.log(`prepared ${path.relative(root, destination)} (built from ${rev.slice(0, 8)})`);
        continue;
      } finally {
        await rm(stagingRoot, { recursive: true, force: true });
      }
    }
    throw new Error(`failed to download ${url}: HTTP ${response.status}`);
  }

  const buffer = Buffer.from(await response.arrayBuffer());
  const hash = createHash('sha256').update(buffer).digest('hex');
  if (hash !== descriptor.sha256) {
    throw new Error(`${descriptor.asset} checksum mismatch: expected ${descriptor.sha256}, got ${hash}`);
  }
  const temporary = `${destination}.download`;
  await writeFile(temporary, buffer);
  if (!target.includes('windows')) {
    await chmod(temporary, 0o755);
  }
  await rename(temporary, destination);
  console.log(`prepared ${path.relative(root, destination)}`);
}
