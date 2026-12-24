import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  pendingRelease, promoteRelease, reconcileRelease, releasePlan, selectRelease,
  stageRelease, verifyReconciledAssets,
} from '../scripts/ci/release-draft.mjs';
import { verifyAssets } from '../scripts/ci/verify-release-assets.mjs';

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
  assert.equal(reconcileRelease(api, identity, hashes), '42');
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
    assert.equal(verifyReconciledAssets(rows, flat).length, 2);
    writeFileSync(join(flat, 'bundle'), 'tampered');
    assert.throws(() => verifyReconciledAssets(rows, flat), /Digest mismatch/);
    writeFileSync(join(flat, 'bundle'), 'verified');
    writeFileSync(join(flat, 'extra'), 'unexpected');
    assert.throws(() => verifyReconciledAssets(rows, flat), /Incomplete/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('release workflow requires every build, private readback and a single promotion', () => {
  const workflow = readFileSync(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8');
  assert.match(workflow, /skip-github-release: true/);
  assert.match(workflow, /mark-released:[\s\S]*needs.publish.result == 'success'[\s\S]*autorelease: tagged/);
  assert.match(workflow, /reconcile-promotion:[\s\S]*should_reconcile == 'true'[\s\S]*release-draft\.mjs reconcile[\s\S]*verify-release-assets\.mjs[\s\S]*reconcile-assets[\s\S]*autorelease: tagged/);
  const publish = workflow.slice(workflow.indexOf('\n  publish:'), workflow.indexOf('\n  public-feed:'));
  assert.match(publish, /!cancelled\(\).*needs\.build\.result == 'success'/);
  assert.match(publish, /verify-release-assets\.mjs[\s\S]+release-draft\.mjs stage[\s\S]+cmp --[\s\S]+verify-updater-manifest\.mjs[\s\S]+steps.readback.outcome == 'success'[\s\S]+release-draft\.mjs publish/);
  assert.equal(workflow.match(/release-draft\.mjs publish/g).length, 1);
  assert.doesNotMatch(workflow, /action-gh-release|gh release (create|edit)/);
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
    'windows-x86_64': 'app_x64-setup.exe', 'windows-x86_64-msi': 'app_x64_en-US.msi',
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
    platforms[target] = { signature, url: 'https://example.invalid/' + name };
  }
  for (const suffix of ['_aarch64.dmg', '_x64.dmg', '_amd64.deb']) bundle('app' + suffix, suffix);
  for (let i = 0; i < 4; i++) put(`SHA256SUMS-${i}.txt`, checksums.filter((_, j) => j % 4 === i).join('\n'));
  put('SHA256SUMS.txt', checksums.join('\n'));
  const manifest = JSON.stringify({ platforms });
  put('latest.json', manifest);
  const verify = () => verifyAssets(dir, 'latest.json', key);
  assert.equal(Object.keys(verify()).length, 19);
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
