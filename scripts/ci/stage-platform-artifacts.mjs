import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RELEASE_EXTENSIONS = [
  '.app.tar.gz.sig',
  '.app.tar.gz',
  '.AppImage.sig',
  '.AppImage',
  '.exe.sig',
  '.exe',
  '.msi.sig',
  '.msi',
  '.dmg',
  '.deb',
];

export function archTagForTarget(triple) {
  if (triple.startsWith('aarch64-apple-darwin')) return 'aarch64';
  if (triple.startsWith('x86_64-apple-darwin')) return 'x64';
  if (triple.startsWith('x86_64-pc-windows')) return 'x64';
  if (triple.startsWith('x86_64-unknown-linux')) return 'amd64';
  return triple;
}

/**
 * Normalize bundle asset filename so GitHub Releases upload never rewrites spaces
 * unpredictably and macOS `.app.tar.gz` assets carry an explicit architecture
 * suffix (`aarch64` vs `x64`) instead of colliding across matrix runners.
 */
export function normalizeStagedAssetName(rawBaseName, triple, appVersion) {
  const sanitized = rawBaseName.replace(/\s+/g, '.');
  const arch = archTagForTarget(triple);
  if (
    triple.includes('apple-darwin') &&
    (sanitized.endsWith('.app.tar.gz') || sanitized.endsWith('.app.tar.gz.sig'))
  ) {
    const isSig = sanitized.endsWith('.sig');
    const stem = sanitized.replace(/\.app\.tar\.gz(?:\.sig)?$/, '');
    if (!stem.endsWith(`_${arch}`) && !stem.endsWith(`-${arch}`)) {
      const versionedStem = stem.includes(appVersion) ? stem : `${stem}_${appVersion}`;
      return `${versionedStem}_${arch}.app.tar.gz${isSig ? '.sig' : ''}`;
    }
  }
  return sanitized;
}

export async function stagePlatformArtifacts(target, outputRootArg = 'staged-release') {
  if (!target) {
    throw new Error(
      'usage: node scripts/ci/stage-platform-artifacts.mjs <target-triple> [output-root]',
    );
  }

  const root = process.cwd();
  const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
  const version = pkg.version;

  const cargoTargetDir = process.env.CARGO_TARGET_DIR
    ? path.resolve(process.env.CARGO_TARGET_DIR)
    : path.join(root, 'src-tauri', 'target');
  const bundleDir = path.join(cargoTargetDir, target, 'release', 'bundle');
  const targetStageDir = path.join(path.resolve(outputRootArg), target);
  await mkdir(targetStageDir, { recursive: true });

  const entries = await readdir(bundleDir, { recursive: true });
  const selected = entries
    .filter((rel) => {
      const lower = rel.toLowerCase();
      if (lower.includes(`${path.sep}nsis-`) || lower.includes('/wix/')) {
        return false;
      }
      return RELEASE_EXTENSIONS.some((ext) => lower.endsWith(ext.toLowerCase()));
    })
    .sort();

  if (selected.length === 0) {
    throw new Error(`no release bundle artifacts found under ${bundleDir}`);
  }

  const checksumLines = [];

  for (const rel of selected) {
    const srcPath = path.join(bundleDir, rel);
    const destName = normalizeStagedAssetName(path.basename(rel), target, version);
    const destPath = path.join(targetStageDir, destName);
    await copyFile(srcPath, destPath);
    const bytes = await readFile(destPath);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    checksumLines.push(`${sha256}  ${destName}`);
    console.log(`staged ${target}/${destName} (${bytes.length} bytes)`);
  }

  const sumsPath = path.join(targetStageDir, `SHA256SUMS-${target}.txt`);
  await writeFile(sumsPath, `${checksumLines.join('\n')}\n`, 'utf8');
  console.log(`wrote ${sumsPath}`);
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const [target, outputRootArg = 'staged-release'] = process.argv.slice(2);
  await stagePlatformArtifacts(target, outputRootArg);
}
