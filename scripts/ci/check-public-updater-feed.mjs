// Compare what an anonymous Desktop client can fetch with bytes independently verified
// before publication. Never fetch a platform artifact or mutate a release on failure.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { releaseVersion } from './release-notes.mjs';

const releaseRoot = 'https://github.com/dcc-mcp/dcc-mcp-desktop/releases';
const byteLimit = 1024 * 1024;

export function publicFeedUrl(channel) {
  if (channel === 'stable') return `${releaseRoot}/latest/download/latest.json`;
  if (channel === 'nightly') return `${releaseRoot}/download/nightly/latest-nightly.json`;
  throw new Error('Expected stable or nightly');
}

function expectation({channel, version, sha256}) {
  const endpoint = publicFeedUrl(channel);
  if (typeof version !== 'string' || releaseVersion(version) !== version) throw new Error('Expected exact package SemVer (without v)');
  if (typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(sha256)) throw new Error('Expected the SHA-256 of the pre-publication manifest');
  return {endpoint, digest: sha256.toLowerCase()};
}

export function verifyPublicFeed(bytes, options) {
  const {channel, version} = options;
  const {endpoint, digest} = expectation(options);
  if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > byteLimit) throw new Error('Empty or oversized public manifest');
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  if (sha256 !== digest) throw new Error(`Public ${channel} feed differs from verified release bytes (expected ${digest}, got ${sha256}). Check which release is current and whether the CDN has propagated. Do not republish to retry this check.`);
  const manifest = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes));
  if (manifest?.version !== version || typeof manifest.notes !== 'string') throw new Error('Unexpected release version or missing default notes');
  const map = manifest.notes_i18n;
  const locales = map === undefined ? [] : Object.keys(map ?? {});
  if (map !== undefined && (!map || typeof map !== 'object' || Array.isArray(map) || !locales.length || locales.some(code =>
    !['en-US', 'zh-CN', 'ja-JP'].includes(code) || typeof map[code] !== 'string' || !map[code].trim() || Buffer.byteLength(map[code]) > 16 * 1024))) {
    throw new Error('Invalid localized notes in public manifest');
  }
  if (!manifest.platforms || typeof manifest.platforms !== 'object' || Array.isArray(manifest.platforms)) throw new Error('No updater platforms');
  const platforms = Object.values(manifest.platforms);
  const tags = channel === 'nightly' ? ['nightly'] : [`v${version}`, version];
  if (!platforms.length || platforms.some(asset => {
    if (typeof asset?.url !== 'string' || typeof asset.signature !== 'string' || !asset.signature.trim()) return true;
    const u = new URL(asset.url);
    const parts = u.pathname.split('/');
    return u.origin !== 'https://github.com' || !!(u.username || u.password || u.search || u.hash) || parts.length !== 7 ||
      parts.slice(1, 5).join('/') !== 'dcc-mcp/dcc-mcp-desktop/releases/download' || !tags.includes(parts[5]) || !parts[6];
  })) throw new Error('Unexpected repository, tag, or missing signature in platform metadata');
  return {channel, endpoint, version, sha256, locales: locales.sort(), platformCount: platforms.length};
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const [channel, version, sha256, ...extra] = process.argv.slice(2);
    if (extra.length || !sha256) throw new Error('Usage: check-public-updater-feed.mjs <stable|nightly> <package-version> <expected-sha256>');
    const options = {channel, version, sha256};
    const {endpoint} = expectation(options);
    // -q must be the first option: ignore local curl startup files (e.g. auth, cookies).
    // No retries, credentials, custom endpoint, query-string cache buster, or TLS override.
    const bytes = execFileSync('curl', ['-q', '--fail', '--silent', '--show-error', '--location', '--max-redirs', '5',
      '--proto', '=https', '--proto-redir', '=https', '--connect-timeout', '8', '--max-time', '30',
      '--max-filesize', String(byteLimit), endpoint], {maxBuffer: byteLimit, timeout: 35_000, stdio: ['ignore', 'pipe', 'inherit']});
    console.log(JSON.stringify(verifyPublicFeed(bytes, options), null, 2));
  } catch (error) {
    console.error(`Public update feed check failed: ${error.message}`);
    process.exitCode = 1;
  }
}
