import { readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const [artifactRoot, tag = process.env.GITHUB_REF_NAME] = process.argv.slice(2);

if (!artifactRoot || !tag) {
  throw new Error('usage: node scripts/ci/create-updater-manifest.mjs <artifact-root> <release-tag>');
}

const root = path.resolve(artifactRoot);
const files = await readdir(root, { recursive: true });

const platforms = [
  { key: 'windows-x86_64', extension: '.exe', preferred: /-setup\.exe$/i },
  { key: 'darwin-aarch64', extension: '.dmg' },
  { key: 'linux-x86_64', extension: '.AppImage' },
];

const assetFor = async ({ key, extension, preferred }) => {
  const candidates = files.filter((file) => file.endsWith(extension) && !file.endsWith('.sig'));
  const selected = preferred ? candidates.find((file) => preferred.test(file)) : candidates[0];
  if (!selected) {
    throw new Error(`no updater asset found for ${key}`);
  }

  const signaturePath = `${selected}.sig`;
  if (!files.includes(signaturePath)) {
    throw new Error(`no updater signature found for ${selected}`);
  }

  return {
    url: `https://github.com/dcc-mcp/dcc-mcp-desktop/releases/download/${tag}/${encodeURIComponent(path.basename(selected))}`,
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
