import { readFile } from 'node:fs/promises';

const [manifestPath, assetNamesPath] = process.argv.slice(2);

if (!manifestPath || !assetNamesPath) {
  throw new Error('usage: node scripts/ci/verify-updater-manifest.mjs <latest.json> <asset-names.json>');
}

const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
const assetNames = new Set(JSON.parse(await readFile(assetNamesPath, 'utf8')));
const entries = Object.entries(manifest.platforms ?? {});

if (entries.length === 0) {
  throw new Error('the updater manifest lists no platforms');
}

const problems = entries.flatMap(([platform, { url, signature }]) => {
  const assetName = decodeURIComponent(new URL(url).pathname.split('/').pop());
  const found = [];
  if (!assetNames.has(assetName)) {
    found.push(`${platform} points at ${assetName}, which was not uploaded`);
  }
  if (!signature) {
    found.push(`${platform} has an empty signature`);
  }
  return found;
});

if (problems.length > 0) {
  throw new Error(`updater manifest does not match the release assets: ${problems.join('; ')}`);
}
console.log(`updater manifest matches ${entries.length} uploaded assets`);
