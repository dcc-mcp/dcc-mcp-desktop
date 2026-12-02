import { readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const [artifactRoot, tag = process.env.GITHUB_REF_NAME] = process.argv.slice(2);

if (!artifactRoot || !tag) {
  throw new Error('usage: node scripts/ci/create-updater-manifest.mjs <artifact-root> <release-tag>');
}

const root = path.resolve(artifactRoot);
const files = await readdir(root, { recursive: true });

// Tauri updates Windows from the NSIS installer, macOS from the zipped app bundle
// and Linux from the AppImage. Each is accompanied by a detached `.sig` file.
const platforms = [
  { key: 'windows-x86_64', suffix: '-setup.exe' },
  { key: 'darwin-aarch64', suffix: '.app.tar.gz' },
  { key: 'linux-x86_64', suffix: '.AppImage' },
];

// GitHub replaces whitespace in an uploaded asset name with a period.
const releaseAssetName = (fileName) => fileName.replace(/\s/g, '.');

const assetFor = async ({ key, suffix }) => {
  const selected = files.find((file) => file.endsWith(suffix));
  if (!selected) {
    throw new Error(`no updater asset found for ${key}`);
  }

  const signaturePath = `${selected}.sig`;
  if (!files.includes(signaturePath)) {
    throw new Error(`no updater signature found for ${selected}`);
  }

  return {
    url: `https://github.com/dcc-mcp/dcc-mcp-desktop/releases/download/${tag}/${encodeURIComponent(releaseAssetName(path.basename(selected)))}`,
    signature: (await readFile(path.join(root, signaturePath), 'utf8')).trim(),
  };
};

const version = tag.replace(/^v/, '');
const manifest = {
  version,
  notes: `dcc-mcp Desktop ${tag}`,
  pub_date: new Date().toISOString(),
  platforms: {},
};

for (const platform of platforms) {
  manifest.platforms[platform.key] = await assetFor(platform);
}

await writeFile(path.join(root, 'latest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
console.log(`wrote ${path.join(root, 'latest.json')}`);
