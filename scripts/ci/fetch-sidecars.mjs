import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export function resolveArchiveExtractCommand(
  archivePath,
  extractRoot,
  {
    platform = process.platform,
    systemRoot = process.env.SystemRoot || 'C:\\Windows',
    fileExists = existsSync,
  } = {},
) {
  if (platform === 'win32') {
    const windowsBsdtar = path.join(systemRoot, 'System32', 'tar.exe');
    if (fileExists(windowsBsdtar)) {
      return {
        command: windowsBsdtar,
        args: ['-xf', archivePath, '-C', extractRoot],
      };
    }
    if (archivePath.toLowerCase().endsWith('.zip')) {
      const escapedArchive = archivePath.replace(/'/g, "''");
      const escapedDest = extractRoot.replace(/'/g, "''");
      return {
        command: 'powershell.exe',
        args: [
          '-NoLogo',
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          `Expand-Archive -LiteralPath '${escapedArchive}' -DestinationPath '${escapedDest}' -Force`,
        ],
      };
    }
    return {
      command: 'tar',
      args: ['--force-local', '-xf', archivePath, '-C', extractRoot],
    };
  }
  return {
    command: 'tar',
    args: ['-xf', archivePath, '-C', extractRoot],
  };
}

export function extractArchive(archivePath, extractRoot, options) {
  const { command, args } = resolveArchiveExtractCommand(archivePath, extractRoot, options);
  execFileSync(command, args, { stdio: 'pipe' });
}

const MAX_DOWNLOAD_ATTEMPTS = 4;

async function fetchBufferWithRetry(url) {
  let lastError;
  for (let attempt = 1; attempt <= MAX_DOWNLOAD_ATTEMPTS; attempt += 1) {
    try {
      const response = await fetch(url);
      if (response.ok) {
        return Buffer.from(await response.arrayBuffer());
      }
      const retryable = response.status === 429 || response.status >= 500;
      lastError = new Error(`failed to download ${url}: HTTP ${response.status}`);
      if (!retryable || attempt === MAX_DOWNLOAD_ATTEMPTS) {
        throw lastError;
      }
      const delayMs = 1000 * 2 ** (attempt - 1);
      console.warn(
        `attempt ${attempt}/${MAX_DOWNLOAD_ATTEMPTS} failed for ${url} (HTTP ${response.status}); retrying in ${delayMs}ms`,
      );
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    } catch (error) {
      lastError = error;
      if (attempt === MAX_DOWNLOAD_ATTEMPTS || (error instanceof Error && error.message.startsWith('failed to download '))) {
        throw error;
      }
      const delayMs = 1000 * 2 ** (attempt - 1);
      console.warn(
        `attempt ${attempt}/${MAX_DOWNLOAD_ATTEMPTS} failed for ${url} (${error instanceof Error ? error.message : String(error)}); retrying in ${delayMs}ms`,
      );
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw lastError;
}

export async function main() {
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
    if (binary.format !== 'static-executable') {
      throw new Error(`${binary.name} must declare static-executable format`);
    }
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
    const downloadedBuffer = await fetchBufferWithRetry(url);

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
        extractArchive(archivePath, extractRoot);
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
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
