import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  pendingRelease, promoteRelease, reconcileRelease, releasePlan, selectRelease,
  stageRelease, verifyReconciledAssets,
} from '../scripts/ci/release-draft.mjs';
import { verifyAssets } from '../scripts/ci/verify-release-assets.mjs';
import { verifyPublishedUpdates } from '../scripts/ci/verify-published-updates.mjs';
import { assertUpgrade, checkPublishBinding, previousPublicInstaller, previousRelease, verifyInstaller } from '../scripts/ci/windows-upgrade.mjs';

const version = '0.1.18';
const tag = `v${version}`;
const commit = 'a'.repeat(40);
const main = { GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/heads/main', GITHUB_SHA: commit };
const identity = { tag, commit, id: '42', nightly: false };
const draft = { id: 42, tag_name: tag, target_commitish: commit, draft: true, prerelease: false };
const notes = { notes_i18n: { 'en-US': 'Localized highlights' } };

const merged = {
  number: 42, title: `chore(main): release ${version}`, isCrossRepository: false,
  headRefName: 'release-please--branches--main--components--dcc-mcp-desktop',
  mergedAt: '2026-01-01T00:00:00Z', mergeCommit: { oid: commit },
};
const source = (release, pending) => ({ find: () => release, pending: () => pending });

test('only a merged pending version PR can start a tagless main build', () => {
  const event = { ...main, GITHUB_SHA: 'b'.repeat(40) };
  assert.equal(pendingRelease([merged], tag), merged);
  assert.equal(pendingRelease([merged], 'v0.1.17'), undefined);
  const pending = { ...merged, labels: [{ name: 'autorelease: pending' }] };
  assert.equal(pendingRelease([pending], tag), pending);
  assert.equal(pendingRelease([{ ...merged, labels: [{ name: 'autorelease: tagged' }] }], tag), undefined);
  for (const invalid of [{ isCrossRepository: true }, { mergedAt: null }, { headRefName: 'unrelated' }]) {
    assert.equal(pendingRelease([{ ...merged, ...invalid }], tag), undefined);
  }
  assert.throws(() => pendingRelease([merged, merged], tag), /Ambiguous/);
  assert.throws(() => selectRelease([draft, draft], tag), /Ambiguous/);
  assert.equal(releasePlan(main, version, source()).should_build, false);
  const plan = releasePlan(event, version, source(undefined, merged));
  assert.equal(plan.checkout_ref, commit);
  assert.equal(plan.release_pr, '42');
  assert.equal(plan.should_publish, true);
  assert.equal(releasePlan(event, version, source(draft, merged)).draft_id, '42');
  assert.equal(releasePlan(event, version, source(draft, merged)).should_build, true);
  assert.throws(() => releasePlan(event, version, source({ ...draft, target_commitish: event.GITHUB_SHA }, merged)), /mismatch/);
});

test('manual recovery, tag pushes, dry runs and nightly use distinct checkout and publication rules', () => {
  const manual = { ...main, GITHUB_EVENT_NAME: 'workflow_dispatch', REQUESTED_CHANNEL: 'stable', CUSTOM_TAG: tag };
  const push = { ...main, GITHUB_REF: `refs/tags/${tag}` };
  const published = { ...draft, draft: false };
  assert.equal(releasePlan(manual, version, source(draft, merged)).checkout_ref, commit);
  assert.equal(releasePlan(manual, version, source()).checkout_ref, push.GITHUB_REF);
  assert.equal(releasePlan(push, version, source()).checkout_ref, commit);
  assert.equal(releasePlan(push, version, source(published)).should_build, false);
  assert.throws(() => releasePlan(manual, version, source(published)), /public/);
  assert.throws(() => releasePlan({ ...manual, CUSTOM_TAG: tag + '\nx=y' }, version));
  assert.equal(releasePlan({ ...manual, REQUESTED_CHANNEL: 'dry-run' }, version).should_publish, false);
  assert.throws(() => releasePlan({ ...manual, REQUESTED_CHANNEL: 'nightly' }, version), /rolling/);
  assert.equal(releasePlan({ ...main, GITHUB_EVENT_NAME: 'schedule' }, version).tag, 'nightly');
});

function fixture() {
  const hashes = new Map([['bundle', '1'.repeat(64)], ['latest.json', '2'.repeat(64)]]);
  const api = {
    hashes, release: { ...draft, assets: [], body: 'Technical notes' }, promotions: [], pointed: undefined,
    pending: () => merged, find: () => api.release, tagCommit: () => api.pointed, latest: () => 'v0.1.17',
    notes: () => 'Generated notes',
    create: (name, target, nightly) => {
      assert.equal(api.release, undefined);
      return api.release = { ...draft, tag_name: name, target_commitish: target, prerelease: nightly, assets: [] };
    },
    upload: (id, name) => {
      assert.equal(String(api.release.id), id);
      assert.equal(api.release.draft, true);
      const digest = 'sha256:' + hashes.get(name);
      api.release.assets.push({ id: api.release.assets.length + 1, name, state: 'uploaded', size: 1, digest });
    },
    removeAsset: id => { api.release.assets = api.release.assets.filter(asset => asset.id !== id); },
    publish: (id, data) => {
      assert.equal(id, String(api.release.id));
      api.promotions.push(data);
      return Object.assign(api.release, data);
    },
  };
  return api;
}

test('cancelled upload stays private, retries only damaged assets, and promotes at most once', async () => {
  const api = fixture();
  const upload = api.upload;
  api.upload = (id, name) => {
    if (name === 'latest.json') throw new Error('Interrupted');
    upload(id, name);
  };
  const stage = () => stageRelease(api, { ...identity, releasePr: '42', draftId: '42' }, api.hashes);
  const promote = () => promoteRelease(api, identity, api.hashes, notes);
  await assert.rejects(stage(), /Interrupted/);
  assert.throws(promote, /asset set/);
  assert.equal(api.release.draft, true);
  api.upload = upload;
  assert.equal(await stage(), '42');
  api.release.assets[0].digest = 'sha256:wrong';
  assert.throws(promote, /Invalid uploaded/);
  assert.equal(api.promotions.length, 0);
  await stage();
  api.pointed = 'b'.repeat(40);
  assert.throws(promote, /tag moved/);
  api.pointed = commit;
  assert.throws(() => promoteRelease({ ...api, latest: () => 'v0.1.20' }, identity, api.hashes, notes), /supersede/);
  promote();
  assert.match(api.release.body, /Localized highlights[\s\S]*Technical notes/);
  assert.equal(api.release.make_latest, 'true');
  assert.throws(promote, /private draft/);
  await assert.rejects(stage(), /private draft/);
  assert.equal(api.promotions.length, 1);
});

test('a failed publish job for a tag can resume its draft without the original ID', async () => {
  const api = fixture();
  api.release = undefined;
  await assert.rejects(stageRelease(api, identity, api.hashes), /Git tag/);
  await assert.rejects(stageRelease(api, { ...identity, releasePr: '43' }, api.hashes), /Release PR changed/);
  await stageRelease(api, { ...identity, releasePr: '42' }, api.hashes);
  api.pointed = commit;
  await stageRelease(api, identity, api.hashes);
  await stageRelease(api, identity, api.hashes);
  assert.equal(api.release.assets.length, 2);
  assert.equal(api.promotions.length, 0);
});

test('nightly only replaces the rolling prerelease and never claims latest', async () => {
  const api = fixture();
  const nightly = { ...identity, tag: 'nightly', nightly: true };
  await assert.rejects(stageRelease(api, nightly, api.hashes), /Invalid nightly/);
  api.release = { ...draft, tag_name: 'nightly', draft: false, prerelease: true };
  api.pointed = 'b'.repeat(40);
  api.removeNightly = () => { api.release = undefined; };
  api.removeNightlyTag = () => { api.pointed = undefined; };
  await stageRelease(api, nightly, api.hashes);
  promoteRelease(api, nightly, api.hashes, {});
  assert.equal(api.release.body, 'Generated notes');
  assert.equal(api.release.prerelease, true);
  assert.equal(api.release.make_latest, 'false');
});

test('an accepted promotion with a lost response reconciles labels without republishing', () => {
  const sourceWith = (release, pointed = commit) => ({
    find: () => release, pending: () => merged, tagCommit: () => pointed,
  });
  const published = {
    ...draft, draft: false,
    assets: [
      { name: 'bundle', state: 'uploaded', size: 1, digest: 'sha256:' + '1'.repeat(64) },
      { name: 'latest.json', state: 'uploaded', size: 1, digest: 'sha256:' + '2'.repeat(64) },
    ],
  };
  const hashes = new Map([['bundle', '1'.repeat(64)], ['latest.json', '2'.repeat(64)]]);
  const recovery = { ...main, GITHUB_SHA: commit, GITHUB_REF: `refs/tags/${tag}` };
  for (const event of [main, recovery, { ...main, GITHUB_EVENT_NAME: 'workflow_dispatch', REQUESTED_CHANNEL: 'stable' }]) {
    const plan = releasePlan(event, version, sourceWith(published));
    assert.equal(plan.should_reconcile, true);
    assert.equal(plan.should_build, false);
    assert.equal(plan.should_publish, false);
    assert.equal(plan.checkout_ref, commit);
    assert.equal(plan.release_pr, '42');
  }
  const api = { ...sourceWith(published), latest: () => 'v0.1.19' };
  assert.equal(reconcileRelease(api, identity, hashes, ['bundle', 'latest.json']), '42');
  assert.throws(() => reconcileRelease(api, identity, hashes, ['bundle']), /verified checksum manifest/);
  assert.throws(() => releasePlan(main, version, sourceWith({ ...published, prerelease: true })), /public/);
  assert.throws(() => releasePlan(main, version, sourceWith({ ...published, target_commitish: 'b'.repeat(40) })), /public/);
  assert.throws(() => releasePlan(main, version, sourceWith(published, 'b'.repeat(40))), /public/);
  assert.throws(() => reconcileRelease(api, identity, new Map()), /assets/);
  assert.throws(() => reconcileRelease(api, identity, new Map([...hashes, ['extra', '3'.repeat(64)]])), /assets/);
  assert.throws(() => reconcileRelease({ ...api, find: () => undefined }, identity, hashes), /public release/);
  assert.equal(releasePlan({ ...main, GITHUB_EVENT_NAME: 'workflow_dispatch', REQUESTED_CHANNEL: 'dry-run', CUSTOM_TAG: tag }, version, sourceWith(published)).should_reconcile, false);
});

test('reconciled assets must match their downloaded bytes and GitHub digests', () => {
  const dir = mkdtempSync(join(tmpdir(), 'release-reconcile-'));
  const rows = join(dir, 'assets.txt');
  const flat = join(dir, 'flat');
  mkdirSync(flat);
  try {
    writeFileSync(join(flat, 'bundle'), 'verified');
    writeFileSync(join(flat, 'latest.json'), '{}');
    const digest = createHash('sha256').update('verified').digest('hex');
    const manifestDigest = createHash('sha256').update('{}').digest('hex');
    writeFileSync(rows, `11 bundle sha256:${digest}\n12 latest.json sha256:${manifestDigest}\n`);
    const hashes = new Map([['bundle', digest], ['latest.json', 'sha256:' + manifestDigest]]);
    assert.equal(verifyReconciledAssets(rows, flat, hashes).length, 2);
    assert.throws(() => verifyReconciledAssets(rows, flat, new Map([['bundle', digest]])), /Incomplete/);
    assert.throws(() => verifyReconciledAssets(rows, flat, new Map([...hashes, ['bundle', '0'.repeat(64)]])), /verified manifest/);
    writeFileSync(rows, `11 bundle sha256:short\n12 latest.json sha256:${manifestDigest}\n`);
    assert.throws(() => verifyReconciledAssets(rows, flat, hashes), /Invalid reconciled asset digest/);
    writeFileSync(rows, `11 bundle sha256:${digest}\n12 latest.json sha256:${manifestDigest}\n`);
    writeFileSync(join(flat, 'bundle'), 'tampered');
    assert.throws(() => verifyReconciledAssets(rows, flat, hashes), /Digest mismatch/);
    writeFileSync(join(flat, 'bundle'), 'verified');
    writeFileSync(join(flat, 'extra'), 'unexpected');
    assert.throws(() => verifyReconciledAssets(rows, flat, hashes), /Incomplete/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('release workflow requires every build, private readback and a single promotion', () => {
  const workflow = readFileSync(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8');
  assert.match(workflow, /skip-github-release: true/);
  assert.match(workflow, /mark-released:[\s\S]*needs.publish.result == 'success'[\s\S]*autorelease: tagged/);
  const reconcile = workflow.slice(workflow.indexOf('\n  reconcile-promotion:'), workflow.indexOf('\n  mark-released:'));
  assert.match(reconcile, /should_reconcile == 'true'/);
  assert.match(reconcile, /permissions:\s+contents: write\s+pull-requests: write/);
  assert.match(reconcile, /ref: \$\{\{ needs\.plan\.outputs\.checkout_ref \}\}/);
  assert.match(reconcile, /CHANNEL: stable/);
  assert.match(reconcile, /release-tools\/scripts\/ci\/verify-release-assets\.mjs latest\.json reconcile-flat/);
  assert.match(reconcile, /release-tools\/scripts\/ci\/release-draft\.mjs reconcile "\$CHECKOUT_REF" reconcile-releases\.json/);
  assert.match(reconcile, /> reconcile-digests\.txt/);
  assert.match(reconcile, /release-tools\/scripts\/ci\/release-draft\.mjs reconcile-assets reconcile-assets\.txt reconcile-flat/);
  assert.match(reconcile, /sha256sum --check --strict \.\.\/reconcile-digests\.txt/);
  assert.match(reconcile, /autorelease: tagged/);
  const publish = workflow.slice(workflow.indexOf('\n  publish:'), workflow.indexOf('\n  reconcile-promotion:'));
  assert.match(publish, /!cancelled\(\).*needs\.build\.result == 'success'/);
  assert.match(publish, /verify-release-assets\.mjs[\s\S]+release-draft\.mjs stage[\s\S]+cmp --[\s\S]+verify-updater-manifest\.mjs[\s\S]+steps.readback.outcome == 'success'[\s\S]+release-draft\.mjs publish/);
  assert.equal(workflow.match(/release-draft\.mjs publish/g).length, 1);
  assert.doesNotMatch(workflow, /action-gh-release|gh release (create|edit)/);
});

test('upgrades skip empty tags but never skip a partial release or allow a replay', () => {
  const release = (tag_name, extra) => ({ tag_name, assets: [{ name: 'latest.json' }], ...extra });
  const previous = release('v0.1.9');
  assert.equal(previousRelease([
    release('v0.1.10', { assets: [] }), release('v0.1.11'), release('v0.1.8'), previous,
    release('v0.1.12', { prerelease: true }), release('v0.1.10', { draft: true }),
  ], '0.1.11'), previous);
  assert.throws(() => previousRelease([release('nightly')], '0.1.11'), /No earlier/);
  const pages = [];
  assert.equal(previousPublicInstaller('0.1.11', resource => {
    pages.push(resource);
    return pages.length === 1 ? Array(100).fill(release('nightly')) : [previous];
  }), previous);
  assert.deepEqual(pages, ['?per_page=100&page=1', '?per_page=100&page=2']);
  const before = { version: '0.1.9', sha256: 'a' };
  const after = { version: '0.1.10', sha256: 'b' };
  assertUpgrade(before, after);
  assert.throws(() => assertUpgrade(after, before), /increasing/);
  assert.throws(() => assertUpgrade(before, { ...after, sha256: 'a' }), /distinct/);
});

test('all five signatures, two DMGs, DEB and complete checksums are required', t => {
  const dir = mkdtempSync(join(tmpdir(), 'release-assets-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const put = (name, data) => writeFileSync(join(dir, name), data);
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const b64 = bytes => Buffer.from(bytes).toString('base64');
  const header = Buffer.from('Ed12345678');
  const rawKey = Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url');
  const key = b64('untrusted comment: fixture\n' + b64(Buffer.concat([header, rawKey])));
  const targets = {
    'windows-x86_64': 'DCC.Buddy_' + version + '_x64-setup.exe', 'windows-x86_64-msi': 'app_x64_en-US.msi',
    'linux-x86_64': 'app_amd64.AppImage', 'darwin-aarch64': 'app_aarch64.app.tar.gz',
    'darwin-x86_64': 'app_x64.app.tar.gz',
  };
  const platforms = {};
  const checksums = [];
  function bundle(name, data) {
    put(name, data);
    checksums.push(createHash('sha256').update(data).digest('hex') + '  ' + name);
  }
  for (const [target, name] of Object.entries(targets)) {
    const sig = sign(null, createHash('blake2b512').update(name).digest(), privateKey);
    const packet = b64(Buffer.concat([Buffer.from('ED12345678'), sig]));
    const global = sign(null, Buffer.concat([sig, Buffer.from('fixture')]), privateKey);
    const signature = b64(`untrusted comment: fixture\n${packet}\ntrusted comment: fixture\n${b64(global)}\n`);
    bundle(name, name);
    bundle(name + '.sig', signature);
    platforms[target] = { signature, url: 'https://github.com/dcc-mcp/dcc-mcp-desktop/releases/download/' + tag + '/' + name };
  }
  for (const suffix of ['_aarch64.dmg', '_x64.dmg', '_amd64.deb']) bundle('app' + suffix, suffix);
  for (let i = 0; i < 4; i++) put(`SHA256SUMS-${i}.txt`, checksums.filter((_, j) => j % 4 === i).join('\n'));
  put('SHA256SUMS.txt', checksums.join('\n'));
  const manifest = JSON.stringify({ version, notes: 'Release notes', platforms });
  put('latest.json', manifest);
  const verify = () => verifyAssets(dir, 'latest.json', key);
  assert.equal(Object.keys(verify()).length, 19);
  const hashes = verify();
  const feed = Buffer.from(manifest);
  const options = { version, channel: 'stable', sha256: hashes['latest.json'] };
  const fetch = url => readFileSync(join(dir, new URL(url).pathname.split('/').pop()));
  const packages = verifyPublishedUpdates(feed, options, hashes, key, fetch).packages;
  assert.equal(Object.keys(packages).length, 5);
  const installed = verifyInstaller(dir, version, key);
  assert.equal(installed.sha256, packages['windows-x86_64'].sha256);
  checkPublishBinding(JSON.parse(feed), hashes, installed.sha256);
  assert.throws(() => checkPublishBinding(JSON.parse(feed), hashes, 'f'.repeat(64)), /exact installer/);
  assert.throws(() => verifyPublishedUpdates(feed, options, hashes, key, () => Buffer.from('other')), /differs/);
  assert.throws(() => verifyPublishedUpdates(feed, options, hashes, '', fetch), /signature/);
  const platformSums = 'SHA256SUMS-x86_64-pc-windows-msvc.txt';
  put(platformSums, checksums.filter(line => line.includes('setup.exe')).join('\n'));
  assert.deepEqual(verifyInstaller(dir, version, key, false), installed);
  put(platformSums, [...checksums, checksums[0]].join('\n'));
  assert.throws(() => verifyInstaller(dir, version, key, false), /duplicate checksum/);
  rmSync(join(dir, platformSums));
  const wrong = JSON.parse(manifest);
  wrong.platforms['windows-x86_64'].signature = 'mismatch';
  put('latest.json', JSON.stringify(wrong));
  assert.throws(() => verifyInstaller(dir, version, key), /signature/);
  put('latest.json', manifest);
  delete platforms['darwin-x86_64'];
  put('latest.json', JSON.stringify({ platforms }));
  assert.throws(verify, /five signed/);
  put('latest.json', manifest);
  const intel = targets['darwin-x86_64'];
  put(intel, 'tampered');
  assert.throws(verify, /signature for darwin-x86_64/);
  put(intel, intel);
  put('SHA256SUMS.txt', checksums.slice(1).join('\n'));
  assert.throws(verify, /checksums/);
  rmSync(join(dir, 'app_x64.dmg'));
  assert.throws(verify, /_x64.dmg/);
});

function reconciliationFixture(t) {
  const tagVersion = version;
  const dir = mkdtempSync(join(tmpdir(), 'release-cli-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const remote = join(dir, 'origin.git');
  execFileSync('git', ['init', '--bare', remote]);
  writeFileSync(join(remote, `refs/tags/${tag}`), commit + '\n');
  const root = fileURLToPath(new URL('..', import.meta.url));
  const script = join(root, 'scripts', 'ci', 'release-draft.mjs');
  const verify = join(root, 'scripts', 'ci', 'verify-release-assets.mjs');
  const flat = join(dir, 'reconcile-flat');
  mkdirSync(flat);

  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const b64 = bytes => Buffer.from(bytes).toString('base64');
  const rawKey = Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url');
  const key = b64('untrusted comment: fixture\n' + b64(Buffer.concat([Buffer.from('Ed12345678'), rawKey])));
  const targets = {
    'windows-x86_64': 'app_x64-setup.exe', 'windows-x86_64-msi': 'app_x64_en-US.msi',
    'linux-x86_64': 'app_amd64.AppImage', 'darwin-aarch64': 'app_aarch64.app.tar.gz',
    'darwin-x86_64': 'app_x64.app.tar.gz',
  };
  const platforms = {};
  const checksums = [];
  const write = (name, data) => writeFileSync(join(flat, name), data);
  function bundle(name, data) {
    write(name, data);
    checksums.push(createHash('sha256').update(data).digest('hex') + '  ' + name);
  }
  for (const [target, name] of Object.entries(targets)) {
    const sig = sign(null, createHash('blake2b512').update(name).digest(), privateKey);
    const packet = b64(Buffer.concat([Buffer.from('ED12345678'), sig]));
    const global = sign(null, Buffer.concat([sig, Buffer.from('fixture')]), privateKey);
    const signature = b64(`untrusted comment: fixture\n${packet}\ntrusted comment: fixture\n${b64(global)}\n`);
    bundle(name, name);
    bundle(name + '.sig', signature);
    platforms[target] = { signature, url: 'https://example.invalid/' + name };
  }
  for (const suffix of ['_aarch64.dmg', '_x64.dmg', '_amd64.deb']) bundle('app' + suffix, suffix);
  for (let i = 0; i < 4; i++) write(`SHA256SUMS-${i}.txt`, checksums.filter((_, j) => j % 4 === i).join('\n'));
  write('SHA256SUMS.txt', checksums.join('\n'));
  const manifest = JSON.stringify({ version: tagVersion, notes: 'Notes', notes_i18n: { 'en-US': 'Notes' }, platforms });
  write('latest.json', manifest);
  mkdirSync(join(dir, 'src-tauri'));
  writeFileSync(join(dir, 'src-tauri', 'tauri.conf.json'), JSON.stringify({ plugins: { updater: { pubkey: key } } }));
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ version: tagVersion }));

  const files = readdirSync(flat).sort();
  const assets = files.map((name, index) => {
    const data = readFileSync(join(flat, name));
    return {
      id: index + 1, name, state: 'uploaded', size: data.length,
      digest: 'sha256:' + createHash('sha256').update(data).digest('hex'),
    };
  });
  const release = {
    id: 42, tag_name: `v${tagVersion}`, draft: false, prerelease: false,
    target_commitish: commit, assets,
  };
  writeFileSync(join(dir, 'reconcile-releases.json'), JSON.stringify([release]));
  writeFileSync(join(dir, 'reconcile-assets.txt'),
    assets.map(asset => `${asset.id} ${asset.name} ${asset.digest}`).join('\n') + '\n');

  const run = (file, args, extra = {}) => spawnSync(process.execPath, [file, ...args], {
    cwd: dir, encoding: 'utf8',
    env: {
      ...process.env, GITHUB_ACTIONS: 'true', GH_TOKEN: 'fixture',
      CHANNEL: 'stable', TAG: `v${tagVersion}`, CHECKOUT_REF: commit, RELEASE_GIT_REMOTE: remote,
      ...extra,
    },
  });
  return { dir, flat, script, verify, release, assets, run };
}

test('reconcile CLI entry points verify downloaded assets against the verified manifest', t => {
  const f = reconciliationFixture(t);
  const runVerify = () => f.run(f.verify, ['latest.json', 'reconcile-flat'], { CHANNEL: 'dry-run' });
  const verified = runVerify();
  assert.equal(verified.status, 0, verified.stderr);
  assert.equal(Object.keys(JSON.parse(readFileSync(join(f.dir, 'release-hashes.json'), 'utf8'))).length, f.assets.length);

  const reconciled = f.run(f.script, ['reconcile', commit, 'reconcile-releases.json']);
  assert.equal(reconciled.status, 0, reconciled.stderr);
  const checked = f.run(f.script, ['reconcile-assets', 'reconcile-assets.txt', 'reconcile-flat']);
  assert.equal(checked.status, 0, checked.stderr);

  const mismatchedCommit = f.run(f.script, ['reconcile', '', 'reconcile-releases.json'], { CHECKOUT_REF: 'b'.repeat(40) });
  assert.notEqual(mismatchedCommit.status, 0);
  assert.match(mismatchedCommit.stderr, /public release/);

  const wrongChannel = f.run(f.script, ['reconcile', commit, 'reconcile-releases.json'], { CHANNEL: 'nightly' });
  assert.notEqual(wrongChannel.status, 0);
  assert.match(wrongChannel.stderr, /stable channel/);

  const tampered = f.run(f.script, ['reconcile-assets', 'reconcile-assets.txt', 'reconcile-flat'], {
    CHECKOUT_REF: commit,
  });
  assert.equal(tampered.status, 0, tampered.stderr);
  writeFileSync(join(f.flat, 'latest.json'), '{}');
  const corrupted = f.run(f.script, ['reconcile-assets', 'reconcile-assets.txt', 'reconcile-flat']);
  assert.notEqual(corrupted.status, 0);
  assert.match(corrupted.stderr, /Digest mismatch/);
});
