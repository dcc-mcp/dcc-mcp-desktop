// Read-only release selection and signed NSIS validation for the disposable Windows job.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readAnonymousFeed, verifyPublicFeed } from './check-public-updater-feed.mjs';
import { verifySignature } from './verify-release-assets.mjs';
import { compareSemver } from './release-promotion.mjs';
import { downloadPublicAsset } from './verify-published-updates.mjs';

const repository = 'dcc-mcp/dcc-mcp-desktop';
const root = 'https://github.com/' + repository + '/releases/download/';
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const target = 'x86_64-pc-windows-msvc';

export function previousRelease(releases, current) {
  // Some historical tags were published with no files. Never skip a damaged package set.
  const eligible = releases.filter(r => !r.draft && !r.prerelease && /^v\d+\.\d+\.\d+$/.test(r.tag_name) &&
    r.assets.length > 0 && compareSemver(r.tag_name.slice(1), current) < 0);
  eligible.sort((a, b) => compareSemver(b.tag_name.slice(1), a.tag_name.slice(1)));
  assert.ok(eligible.length, 'No earlier public release with assets');
  return eligible[0];
}

function installerName(version) {
  assert.match(version, /^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}$/, 'Expected a final release version');
  return 'DCC.Buddy_' + version + '_x64-setup.exe';
}

export function verifyInstaller(directory, version, publicKey, published = true) {
  const name = installerName(version);
  const read = file => readFileSync(join(directory, file));
  const sums = read(published ? 'SHA256SUMS.txt' : 'SHA256SUMS-' + target + '.txt')
    .toString('utf8').trimEnd().split(/\r?\n/);
  const checked = file => {
    const bytes = read(file);
    const records = sums.filter(line => line.endsWith('  ' + file));
    assert.deepEqual(records, [sha256(bytes) + '  ' + file], 'Invalid or duplicate checksum for ' + file);
    return bytes;
  };
  const bytes = checked(name);
  const signature = checked(name + '.sig').toString('utf8').trim();
  assert.ok(verifySignature(bytes, signature, publicKey), 'Invalid Tauri updater signature');
  if (published) {
    const feed = read('latest.json');
    verifyPublicFeed(feed, { channel: 'stable', version, sha256: sha256(feed) });
    const entry = JSON.parse(feed).platforms['windows-x86_64'];
    assert.equal(entry?.url, root + 'v' + version + '/' + name, 'Unexpected Windows installer URL');
    assert.equal(entry.signature, signature, 'Updater signature does not match installer');
  }
  return { version, name, sha256: sha256(bytes), size: bytes.length };
}

function github(resource) {
  return JSON.parse(execFileSync('gh', ['api', 'repos/' + repository + '/releases' + resource],
    { maxBuffer: 12 * 1024 * 1024, timeout: 60_000, windowsHide: true }));
}

export function previousPublicInstaller(version, read = github) {
  const candidates = [];
  for (let page = 1; ; page++) {
    const releases = read('?per_page=100&page=' + page);
    assert.ok(Array.isArray(releases), 'Expected a release history page');
    candidates.push(...releases);
    if (releases.length < 100) return previousRelease(candidates, version);
  }
}

function publishedInstaller(release, directory, publicKey, current) {
  assert.ok(release.draft === false && release.prerelease === false && release.tag_name.startsWith('v'));
  const version = release.tag_name.slice(1);
  const installer = installerName(version);
  mkdirSync(directory);
  for (const name of ['latest.json', 'SHA256SUMS.txt', installer + '.sig', installer]) {
    const assets = release.assets.filter(item => item.name === name);
    assert.equal(assets.length, 1, 'Missing or ambiguous release asset ' + name);
    const [asset] = assets;
    const limit = name === installer ? 512 * 1024 * 1024 : 1024 * 1024;
    const url = root + release.tag_name + '/' + name;
    assert.equal(asset.browser_download_url, url);
    assert.ok(asset.state === 'uploaded' && asset.size > 0 && asset.size <= limit);
    const file = join(directory, name);
    if (current && name === 'latest.json') {
      writeFileSync(file, readAnonymousFeed('stable', version), { flag: 'wx' });
    } else {
      downloadPublicAsset(url, file, limit);
    }
    const bytes = readFileSync(file);
    assert.equal(bytes.length, asset.size);
    assert.equal('sha256:' + sha256(bytes), asset.digest, 'Release metadata mismatch for ' + name);
  }
  return { ...verifyInstaller(directory, version, publicKey), releaseId: release.id };
}

export function assertUpgrade(from, to) {
  assert.ok(compareSemver(from.version, to.version) < 0 && from.sha256 !== to.sha256,
    'A real upgrade requires two distinct, increasing releases');
}

export function checkPublishBinding(manifest, hashes, testedDigest) {
  const name = installerName(manifest.version);
  assert.match(testedDigest, /^[0-9a-f]{64}$/);
  assert.equal(manifest.platforms['windows-x86_64']?.url, root + 'v' + manifest.version + '/' + name);
  assert.equal(hashes[name], testedDigest, 'The updater must publish the exact installer that passed the upgrade');
}

function prepare(mode) {
  assert.ok(mode === 'published' || mode === 'candidate');
  const config = JSON.parse(readFileSync('src-tauri/tauri.conf.json'));
  const pubkey = config.plugins.updater.pubkey;
  const latest = github('/latest');
  const stable = publishedInstaller(latest, mode === 'published' ? 'to' : 'from', pubkey, true);
  const from = mode === 'published'
    ? publishedInstaller(previousPublicInstaller(stable.version), 'from', pubkey, false)
    : stable;
  const to = mode === 'published' ? stable : verifyInstaller('to', config.version, pubkey, false);
  assertUpgrade(from, to);
  writeFileSync('upgrade-inputs.json', JSON.stringify({ mode, from, to }), { flag: 'wx' });
  console.log('Verified signed installers', from.version, '->', to.version, to.sha256);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [, , command, arg] = process.argv;
  if (command === 'prepare') prepare(arg);
  else if (command === 'bind') {
    checkPublishBinding(JSON.parse(readFileSync(join('publish-flat', arg))),
      JSON.parse(readFileSync('release-hashes.json')), process.env.TESTED_INSTALLER_SHA256);
  } else throw new Error('Expected prepare published|candidate or bind <manifest>');
}
