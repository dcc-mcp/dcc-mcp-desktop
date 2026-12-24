import { readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { releaseVersion, resolveReleaseNotes } from './release-notes.mjs';
import { readPreparedNotes } from './prepared-release-notes.mjs';

const args = process.argv.slice(2);
const positional = [];
let outputName = 'latest.json';
let changelogPath;
let preparedPath;
let allowOptionalTargets = false;
let minDirectFrom;
let bridgeVersion;
let bridgeUrl;
let diskSchemaVersion;

for (let i = 0; i < args.length; i += 1) {
  if (args[i] === '--output' && args[i + 1]) {
    outputName = args[i + 1];
    i += 1;
  } else if (args[i] === '--prepared') {
    preparedPath = args[++i];
    if (!preparedPath || preparedPath.startsWith('--')) throw new Error('--prepared requires a prepared notes file');
  } else if (args[i] === '--changelog' && args[i + 1]) {
    changelogPath = path.resolve(args[i + 1]);
    i += 1;
  } else if (args[i] === '--min-direct-from' && args[i + 1]) {
    minDirectFrom = args[++i];
  } else if (args[i] === '--bridge-version' && args[i + 1]) {
    bridgeVersion = args[++i];
  } else if (args[i] === '--bridge-url' && args[i + 1]) {
    bridgeUrl = args[++i];
  } else if (args[i] === '--disk-schema-version' && args[i + 1]) {
    const parsed = Number(args[++i]);
    if (Number.isInteger(parsed) && parsed > 0) diskSchemaVersion = parsed;
  } else if (args[i] === '--allow-partial') {
    allowOptionalTargets = true;
  } else {
    positional.push(args[i]);
  }
}

const [
  artifactRoot,
  tag = process.env.GITHUB_REF_NAME,
  repoSlug = process.env.GITHUB_REPOSITORY || 'dcc-mcp/dcc-mcp-desktop',
] = positional;

if (!artifactRoot || !tag) {
  throw new Error(
    'usage: node scripts/ci/create-updater-manifest.mjs <artifact-root> <release-tag> [owner/repo] [--output latest.json] [--prepared notes.json | --changelog path]',
  );
}

const root = path.resolve(artifactRoot);
const rawFiles = await readdir(root, { recursive: true });
const files = rawFiles.map((f) => f.replace(/\\/g, '/'));

// GitHub replaces whitespace in an uploaded asset name with a period.
const releaseAssetName = (fileName) => fileName.replace(/\s+/g, '.');

/**
 * Platform descriptors covering all 4 desktop targets plus Tauri v2 installer-specific keys
 * (`{os}-{arch}-{installer}` and `{os}-{arch}`).
 */
const platformSpecs = [
  {
    keys: ['windows-x86_64'],
    required: true,
    match: (f) => f.endsWith('-setup.exe'),
  },
  {
    keys: ['windows-x86_64-msi'],
    required: false,
    match: (f) => f.toLowerCase().endsWith('.msi'),
  },
  {
    keys: ['darwin-aarch64'],
    required: true,
    match: (f) =>
      f.endsWith('.app.tar.gz') &&
      (f.includes('aarch64') || f.includes('arm64')) &&
      !f.includes('x86_64'),
  },
  {
    keys: ['darwin-x86_64'],
    required: false,
    match: (f) =>
      f.endsWith('.app.tar.gz') &&
      (f.includes('x86_64') || f.includes('_x64.') || f.includes('-x64.')),
  },
  {
    keys: ['linux-x86_64'],
    required: true,
    match: (f) => f.endsWith('.AppImage'),
  },
];

// Fallback for legacy single-arch macOS `.app.tar.gz` without arch tag in path
const fallbackDarwinApp = (f) => f.endsWith('.app.tar.gz');

// A rolling tag is a download address, not a version. Use the very same
// checkout/package identity that check-version verified before bundling.
const version = releaseVersion(tag === 'nightly'
  ? JSON.parse(await readFile('package.json', 'utf8')).version
  : tag);
if (preparedPath && changelogPath) throw new Error('Cannot override prepared release notes with --changelog');
const fields = preparedPath
  ? await readPreparedNotes(preparedPath, tag === 'nightly' ? 'nightly' : 'stable', tag)
  : await resolveReleaseNotes(version, { changelog: changelogPath }); // Legacy/offline callers.
const manifest = {
  version,
  ...fields,
  pub_date: new Date().toISOString(),
  ...(diskSchemaVersion ? { disk_schema_version: diskSchemaVersion } : {}),
  ...(minDirectFrom ? { min_direct_from: minDirectFrom } : {}),
  ...(bridgeVersion && bridgeUrl
    ? { bridge_release: { version: bridgeVersion, url: bridgeUrl } }
    : {}),
  platforms: {},
};

for (const spec of platformSpecs) {
  let selected = files.find(spec.match);
  if (!selected && spec.keys.includes('darwin-aarch64')) {
    selected = files.find(fallbackDarwinApp);
  }
  if (!selected) {
    if (spec.required && !allowOptionalTargets) {
      throw new Error(`no updater asset found for ${spec.keys[0]}`);
    }
    continue;
  }

  const signaturePath = `${selected}.sig`;
  if (!files.includes(signaturePath)) {
    if (spec.required && !allowOptionalTargets) {
      throw new Error(`no updater signature found for ${selected}`);
    }
    continue;
  }

  const signature = (await readFile(path.join(root, signaturePath), 'utf8')).trim();
  const entry = {
    url: `https://github.com/${repoSlug}/releases/download/${tag}/${encodeURIComponent(
      releaseAssetName(path.basename(selected)),
    )}`,
    signature,
  };
  for (const key of spec.keys) {
    manifest.platforms[key] = entry;
  }
}

if (Object.keys(manifest.platforms).length === 0) {
  throw new Error('updater manifest generated zero signed platform entries');
}

const outPath = path.join(root, outputName);
await writeFile(outPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
console.log(`wrote ${outPath} (${Object.keys(manifest.platforms).length} platform keys)`);
