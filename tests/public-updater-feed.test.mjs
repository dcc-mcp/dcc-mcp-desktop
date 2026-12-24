import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { publicFeedUrl, verifyPublicFeed } from '../scripts/ci/check-public-updater-feed.mjs';

// Pure byte-verifier tests. No public endpoint, provider API, or installer is contacted.
const releases = 'https://github.com/dcc-mcp/dcc-mcp-desktop/releases';
const endpoints = {
  stable: `${releases}/latest/download/latest.json`,
  nightly: `${releases}/download/nightly/latest-nightly.json`,
};
const version = '1.2.3'; // The rolling tag and stable tag may carry the same package version.
const locales = { 'en-US': 'Release highlights.', 'zh-CN': '更新亮点。', 'ja-JP': '更新内容。' };
const windows = 'windows-x86_64';
const linux = 'linux-x86_64';

function manifest(channel = 'stable') {
  const base = `${releases}/download/${channel === 'nightly' ? 'nightly' : `v${version}`}`;
  return {
    version, notes: locales['en-US'], notes_i18n: { ...locales }, pub_date: '2026-01-01T00:00:00Z',
    platforms: {
      [windows]: { url: `${base}/DCC.Buddy_${version}_x64-setup.exe`, signature: 'test-signature-windows' },
      [linux]: { url: `${base}/DCC.Buddy_${version}_amd64.AppImage`, signature: 'test-signature-linux' },
    },
  };
}
const encode = (value) => Buffer.from(`${JSON.stringify(value, null, 2)}\n`, 'utf8');
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const expectation = (trustedBytes, channel = 'stable') => ({ channel, version, sha256: hash(trustedBytes) });

// Re-hash the candidate on purpose: tests using this helper exercise metadata checks *after*
// byte equality, never use a wrong hash that could mask an ineffective metadata check.
async function rejectMetadata(value, options = {}) {
  const bytes = encode(value);
  await assert.rejects(async () => verifyPublicFeed(bytes, { ...expectation(bytes), ...options }));
}

test('public feed URLs are fixed and match the native channel constants', async () => {
  const rust = await readFile(new URL('../src-tauri/src/app_updater.rs', import.meta.url), 'utf8');
  for (const [channel, expected] of Object.entries(endpoints)) {
    const pattern = new RegExp(`const ${channel.toUpperCase()}_UPDATER_ENDPOINT:\\s*&str\\s*=\\s*"([^"]+)";`);
    assert.equal(rust.match(pattern)?.[1], expected);
    assert.equal(publicFeedUrl(channel), expected);
  }
  assert.throws(() => publicFeedUrl('beta'));
  assert.throws(() => publicFeedUrl('https://example.invalid/feed.json'));
});

for (const channel of ['stable', 'nightly']) {
  test(`${channel}: verified receipt identifies endpoint, exact bytes, package and locales`, async () => {
    const bytes = encode(manifest(channel));
    const trusted = expectation(bytes, channel);
    const receipt = await verifyPublicFeed(bytes, trusted);
    assert.equal(receipt.endpoint, endpoints[channel]);
    assert.equal(receipt.channel, channel);
    assert.equal(receipt.version, version);
    assert.equal(receipt.sha256, trusted.sha256);
    assert.deepEqual([...receipt.locales].sort(), Object.keys(locales).sort());
    assert.equal(receipt.platformCount, 2);
  });
}

test('compares raw feed bytes rather than normalized JSON or release notes alone', async () => {
  const approved = manifest();
  const bytes = encode(approved);
  const trusted = expectation(bytes);
  const rebuilt = manifest();
  rebuilt.platforms[linux].url = rebuilt.platforms[linux].url.replace('.AppImage', '-rebuild.AppImage');
  const legacy = manifest();
  delete legacy.notes_i18n;
  for (const candidate of [Buffer.from(JSON.stringify(approved)), encode(rebuilt), encode(legacy)]) {
    await assert.rejects(async () => verifyPublicFeed(candidate, trusted));
  }
  await assert.rejects(async () => verifyPublicFeed(bytes, { ...trusted, sha256: '0'.repeat(64) }));
});

test('untrusted malformed bytes fail the digest check before metadata parsing', async () => {
  const malformed = Buffer.from('not a JSON document');
  const trusted = expectation(encode(manifest()));
  await assert.rejects(async () => verifyPublicFeed(malformed, trusted),
    (error) => error.message.includes(trusted.sha256) && error.message.includes(hash(malformed)));
  await assert.rejects(async () => verifyPublicFeed(malformed, expectation(malformed)));
});

test('legacy release with only notes is accepted when specifically pinned', async () => {
  const legacy = manifest();
  delete legacy.notes_i18n;
  const bytes = encode(legacy);
  const receipt = await verifyPublicFeed(bytes, expectation(bytes));
  assert.deepEqual(receipt.locales, []);
});

test('requires an explicit canonical package version and full SHA-256 pin', async () => {
  for (const options of [{ version: `v${version}` }, { version: 'nightly' }, { sha256: '' }, { sha256: '0123abcd' }]) {
    await rejectMetadata(manifest(), options);
  }
});

test('even pinned bytes must belong to the exact package and channel', async () => {
  await rejectMetadata(manifest(), { version: '1.2.4' });
  await rejectMetadata(manifest('nightly'), { channel: 'stable' });
  await rejectMetadata(manifest('stable'), { channel: 'nightly' });
  const mixed = manifest();
  mixed.platforms[linux].url = manifest('nightly').platforms[linux].url;
  await rejectMetadata(mixed);
});

test('a match on notes, version and hash does not excuse off-repo, wrong-tag or unsigned assets', async () => {
  const original = manifest().platforms[linux].url;
  for (const url of [
    original.replace('https://github.com', 'https://example.invalid'),
    original.replace('/dcc-mcp/dcc-mcp-desktop/', '/other/dcc-mcp-desktop/'),
    original.replace(`/v${version}/`, '/v1.2.2/'),
    original.replace('https:', 'http:'),
  ]) {
    const value = manifest();
    value.platforms[linux].url = url;
    await rejectMetadata(value);
  }
  for (const signature of [undefined, '', ' \t ']) {
    const value = manifest();
    value.platforms[linux].signature = signature;
    await rejectMetadata(value);
  }
});

test('malformed platform and localized note structures do not yield verified receipts', async () => {
  for (const platforms of [undefined, {}, [], { [windows]: null }]) {
    await rejectMetadata({ ...manifest(), platforms });
  }
  for (const notes_i18n of [[], {}, { 'fr-FR': 'unsupported' }, { 'zh-CN': 42 }, { 'ja-JP': 'あ'.repeat(5500) }]) {
    await rejectMetadata({ ...manifest(), notes_i18n });
  }
});
