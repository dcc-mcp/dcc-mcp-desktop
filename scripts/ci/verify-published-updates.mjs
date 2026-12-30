// Download as an ordinary updater client. Never pass GitHub credentials to the release CDN.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readAnonymousFeed, verifyPublicFeed } from './check-public-updater-feed.mjs';
import { updaterPlatforms, verifySignature } from './verify-release-assets.mjs';

export function downloadPublicAsset(url, file, limit) {
  execFileSync('curl', ['-q', '--fail', '--silent', '--show-error', '--location', '--max-redirs', '5',
    '--proto', '=https', '--proto-redir', '=https', '--connect-timeout', '10', '--max-time', '180',
    '--retry', '2', '--max-filesize', String(limit), '--output', file, url],
  { timeout: 570_000, windowsHide: true });
}

export function verifyPublishedUpdates(feed, options, hashes, publicKey, download) {
  const receipt = verifyPublicFeed(feed, options);
  const { platforms } = JSON.parse(feed);
  assert.deepEqual(Object.keys(platforms).sort(), Object.keys(updaterPlatforms).sort(), 'Missing updater platform');
  const packages = {};
  for (const [platform, suffix] of Object.entries(updaterPlatforms)) {
    const { url, signature } = platforms[platform];
    const name = decodeURIComponent(new URL(url).pathname.split('/').pop());
    assert.ok(/^[\w.-]+$/.test(name) && suffix.test(name), 'Unexpected filename for ' + platform);
    assert.match(hashes[name], /^[0-9a-f]{64}$/);
    const bytes = download(url);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    assert.equal(sha256, hashes[name], 'Public package differs from the staged file for ' + platform);
    assert.ok(verifySignature(bytes, signature, publicKey), 'Invalid public updater signature for ' + platform);
    packages[platform] = { name, size: bytes.length, sha256 };
  }
  return { ...receipt, packages };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [, , channel, version, sha256] = process.argv;
  const key = JSON.parse(readFileSync('src-tauri/tauri.conf.json')).plugins.updater.pubkey;
  const hashes = JSON.parse(process.env.ASSET_HASHES);
  const scratch = mkdtempSync(join(tmpdir(), 'public-updater-'));
  try {
    const feed = readAnonymousFeed(channel, version);
    const report = verifyPublishedUpdates(feed, { channel, version, sha256 }, hashes, key, url => {
      const file = join(scratch, 'package');
      downloadPublicAsset(url, file, 512 * 1024 * 1024);
      return readFileSync(file);
    });
    console.log(JSON.stringify(report, null, 2));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
