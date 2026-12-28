import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { publicFeedUrl, verifyPublicFeed } from '../scripts/ci/check-public-updater-feed.mjs';
import { qualificationEvent, runCandidateJob, verifyOrigin } from '../scripts/ci/release-candidate-job.mjs';
import {
  checkoutSchema, freezeCandidate, promoteCandidate, repository, sha256, stableSnapshot,
} from '../scripts/ci/release-candidate.mjs';
import {
  detectPublishedBeta, promoteRelease, releasePlan, selectFrozenArtifact, stageRelease,
  verifyRestoredFrozenManifest,
} from '../scripts/ci/release-draft.mjs';
import {
  MANUAL_MODULE_ACCEPTANCE_GATE, REQUIRED_E2E_GATES, VERIFIED_NATIVE_TARGETS, compareSemver,
  loadExpectedSidecarVersions, simulateRollbackStop,
} from '../scripts/ci/release-promotion.mjs';
import { verifyAssets } from '../scripts/ci/verify-release-assets.mjs';

const sidecars = loadExpectedSidecarVersions();
const schema = checkoutSchema();
const commit = 'a'.repeat(40);
const workflow = '.github/workflows/release.yml';
const time = '2026-08-01T00:00:00.000Z';
const byTarget = value => Object.fromEntries(VERIFIED_NATIVE_TARGETS.map(target => [target, value]));
const serialize = data => JSON.stringify(data, null, 2) + '\n';
const read = (dir, file) => readFileSync(join(dir, file));
const write = (dir, file, bytes) => writeFileSync(join(dir, file), bytes);
const url = (tag, file) => 'https://github.com/' + repository + '/releases/download/' + tag + '/' + file;
const dirFor = t => {
  const dir = mkdtempSync(join(tmpdir(), 'dcc-candidate-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

// Deterministic test-only Ed25519 seed. No system keyring or signing secret.
const key = createPrivateKey({
  format: 'der', type: 'pkcs8',
  key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.alloc(32, 7)]),
});
const b64 = bytes => Buffer.from(bytes).toString('base64');
const rawKey = Buffer.from(createPublicKey(key).export({ format: 'jwk' }).x, 'base64url');
const pubkey = b64('untrusted comment: fixture\n' + b64(Buffer.concat([Buffer.from('Ed12345678'), rawKey])));
function signature(data) {
  const sig = sign(null, createHash('blake2b512').update(data).digest(), key);
  const packet = b64(Buffer.concat([Buffer.from('ED12345678'), sig]));
  const global = b64(sign(null, Buffer.concat([sig, Buffer.from('fixture')]), key));
  return b64('untrusted comment: fixture\n' + packet + '\ntrusted comment: fixture\n' + global + '\n');
}

function bundles(dir, version) {
  const tag = 'v' + version;
  const defs = [
    [['windows-x86_64', 'x64-setup.exe'], ['windows-x86_64-msi', 'x64_en-US.msi']],
    [['darwin-aarch64', 'aarch64.app.tar.gz'], [null, 'aarch64.dmg']],
    [['darwin-x86_64', 'x64.app.tar.gz'], [null, 'x64.dmg']],
    [['linux-x86_64', 'amd64.AppImage'], [null, 'amd64.deb']],
  ];
  const platforms = {};
  const all = [];
  for (const [index, target] of VERIFIED_NATIVE_TARGETS.entries()) {
    const checks = [];
    const file = (name, data) => {
      write(dir, name, data);
      checks.push(sha256(data) + '  ' + name);
    };
    for (const [platform, suffix] of defs[index]) {
      const name = 'DCC.Buddy_' + version + '_' + suffix;
      const bytes = Buffer.from('offline fixture for ' + name);
      file(name, bytes);
      if (platform) {
        const sig = signature(bytes);
        file(name + '.sig', sig + '\n');
        platforms[platform] = { url: url(tag, name), signature: sig };
      }
    }
    write(dir, 'SHA256SUMS-' + target + '.txt', checks.join('\n') + '\n');
    all.push(...checks);
  }
  write(dir, 'SHA256SUMS.txt', all.sort().join('\n') + '\n');
  return platforms;
}

function previousRelease() {
  const bytes = Buffer.from(serialize({
    version: '1.2.2', notes: 'previous', disk_schema_version: schema.disk_schema_version,
    platforms: { 'windows-x86_64': { url: url('v1.2.2', 'previous.exe'), signature: 'previous' } },
  }));
  return { bytes, release: {
    id: 5, tag_name: 'v1.2.2', draft: false, prerelease: false,
    assets: [{ id: 6, name: 'latest.json', state: 'uploaded', size: bytes.length, digest: 'sha256:' + sha256(bytes) }],
  } };
}

function previousStable() {
  const { release, bytes } = previousRelease();
  return stableSnapshot(release, bytes);
}

function qualification(record) {
  const { candidate } = record;
  const gates = [...REQUIRED_E2E_GATES];
  if (candidate.requires_manual_acceptance) gates.push(MANUAL_MODULE_ACCEPTANCE_GATE);
  const receipts = Object.fromEntries(gates.map(gate => [gate, {
    gate, status: 'passed', target_results: byTarget('passed'), source_commit: candidate.source_commit,
    version: candidate.version, assets_digest: record.assets_digest, asset_ids: candidate.assets.map(a => a.asset_id),
    evidence_sha256: Object.fromEntries(VERIFIED_NATIVE_TARGETS.map(t => [t, sha256(record.assets_digest + t + gate)])),
    ...(gate === MANUAL_MODULE_ACCEPTANCE_GATE ? { isolated: true, reviewer: 'reviewer' } : {}),
  }]));
  return {
    run_id: candidate.provenance.run_id, run_attempt: '1', frozen_sha256: sha256(serialize(record)),
    from_version: record.previous_pointer.version, receipts, targetStates: byTarget('passed'),
  };
}

function fixture(t, { previous = previousStable(), version = '1.2.3', major = false, base = 100 } = {}) {
  const dir = dirFor(t);
  const tag = 'v' + version;
  const source = { version, tag, commit, channel: 'beta' };
  const notes = { notes: 'Release', notes_i18n: { 'en-US': 'Release', 'ja-JP': 'Release JP' } };
  const preparedNotes = serialize({ schemaVersion: 1, source, ...notes });
  const stable = {
    version, ...notes, pub_date: time, disk_schema_version: schema.disk_schema_version,
    min_direct_from: '1.0.0', bridge_release: { version: '1.1.0', url: 'https://github.com/' + repository + '/releases/tag/v1.1.0' },
    platforms: bundles(dir, version),
  };
  write(dir, 'latest.json', serialize(stable));
  write(dir, 'latest-beta.json', serialize({ ...source, ...stable }));
  const files = new Map(readdirSync(dir).map(name => [name, read(dir, name)]));
  const hashes = new Map([...files].map(([name, bytes]) => [name, sha256(bytes)]));
  const release = {
    id: base, tag_name: tag, target_commitish: commit, draft: true, prerelease: true, body: 'Technical notes',
    assets: [...files].map(([name, bytes], i) => ({
      id: base + i + 1, name, state: 'uploaded', size: bytes.length, digest: 'sha256:' + hashes.get(name),
      browser_download_url: url(tag, name),
    })),
  };
  const provenance = {
    workflow, workflow_sha: 'c'.repeat(40), run_id: String(base + 50), run_attempt: '1', builder_ref: 'refs/heads/main', built_at: time,
  };
  const inputs = {
    dir, release, releasePr: '42', version, commit, tag, preparedNotes, notesSha256: sha256(preparedNotes),
    sidecars, schema, pubkey, provenance, previous, requiresManualAcceptance: major,
  };
  const record = freezeCandidate(inputs);
  const evidence = qualification(record);
  const patches = [];
  const api = {
    find: () => release, tagCommit: () => commit, latest: () => previous.tag,
    readFeed: channel => files.get(channel === 'beta' ? 'latest-beta.json' : 'latest.json'),
    stable: () => release.prerelease ? structuredClone(previous) : stableSnapshot(release, api.readFeed('stable')),
    publish: (releaseId, patch) => {
      assert.equal(releaseId, record.release_id);
      patches.push(patch);
      return Object.assign(release, patch);
    },
  };
  const optIn = () => promoteRelease(api, {
    id: String(base), tag, commit, nightly: false, beta: true, frozen: record,
  }, hashes, notes);
  const promote = (overrides = {}) => promoteCandidate({ record, evidence, dir, pubkey, sidecars, schema, api, ...overrides });
  return { inputs, release, record, evidence, files, patches, api, optIn, promote };
}

test('Release Please and tag plans build exactly once, preserving the pre-migration, nightly and dry-run paths', () => {
  const env = {
    GITHUB_REPOSITORY: repository, GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/heads/main',
    GITHUB_SHA: 'b'.repeat(40), CANDIDATE_FROM: '1.2.3',
  };
  const pending = { number: 42, mergeCommit: { oid: commit } };
  const api = { pending: () => pending, tagCommit: () => undefined, find: () => undefined };
  const plan = (change, adapter = api) => releasePlan({ ...env, ...change }, '1.2.3', adapter);
  const first = plan({});
  assert.equal(first.checkout_ref, commit);
  assert.equal(first.channel, 'beta');
  assert.equal(first.should_build, true);
  assert.equal(first.manifest_name, 'latest-beta.json');
  assert.equal(first.release_pr, '42');
  assert.equal(plan({}, { pending: () => undefined }).should_build, false);
  const manual = { GITHUB_EVENT_NAME: 'workflow_dispatch', REQUESTED_CHANNEL: 'stable' };
  assert.equal(plan(manual).channel, 'beta');
  assert.equal(plan({ ...manual, REQUESTED_CHANNEL: 'dry-run' }).should_publish, false);
  assert.equal(plan({ GITHUB_EVENT_NAME: 'schedule' }).channel, 'nightly');
  assert.equal(plan({ CANDIDATE_FROM: '' }).channel, 'stable');
  assert.equal(plan({ CANDIDATE_FROM: '1.3.0' }).channel, 'stable');
  assert.throws(() => plan({ ...manual, CUSTOM_TAG: '1.2.3' }), /canonical/);
  assert.throws(() => plan({ ...manual, REQUESTED_CHANNEL: 'beta', CANDIDATE_FROM: '' }), /enabled/);
  assert.throws(() => plan({ ...manual, GITHUB_REF: 'refs/heads/topic' }), /canonical/);
  assert.throws(() => plan({ ...manual, CUSTOM_TAG: 'v1.2.3-rc.1' }), /stable version/);
  assert.throws(() => plan({}, { ...api, tagCommit: () => '1'.repeat(40) }), /exact/);
  const tag = { GITHUB_REF: 'refs/tags/v1.2.3', GITHUB_SHA: commit };
  const tagged = { ...api, pending: () => undefined, tagCommit: () => commit };
  assert.equal(plan(tag, tagged).should_build, true);
  assert.throws(() => plan({ ...tag, GITHUB_SHA: '2'.repeat(40) }, tagged), /exact/);
  for (const prerelease of [true, false]) {
    const found = { target_commitish: commit, draft: false, prerelease };
    const existing = { ...tagged, pending: api.pending, find: () => found };
    for (const event of [{}, manual, tag]) {
      const next = plan(event, existing);
      assert.equal(next.should_build || next.should_publish || next.should_reconcile, false);
    }
    found.draft = true;
    assert.throws(() => plan({}, existing), /rebuild/);
  }
  assert.equal(compareSemver('9007199254740992.0.0', '9007199254740993.0.0'), -1);
});

test('Beta retries may complete private uploads but cannot delete, overwrite or repair tested binaries', async () => {
  const request = { tag: 'v1.2.3', commit, nightly: false, beta: true };
  const draft = { id: 1, tag_name: request.tag, target_commitish: commit, draft: true, prerelease: true, assets: [] };
  let current;
  const api = {
    find: () => current, tagCommit: () => commit,
    create: (_tag, _commit, nightly, beta) => {
      assert.equal(nightly, false);
      assert.equal(beta, true);
      return current = draft;
    },
    upload: (draftId, name) => draft.assets.push({ name, state: 'uploaded', digest: 'sha256:' + sha256(name) }),
  };
  const hashes = new Map([['bundle', sha256('bundle')]]);
  await stageRelease(api, request, hashes);
  await stageRelease(api, request, hashes);
  assert.equal(draft.assets.length, 1);
  await assert.rejects(stageRelease(api, request, new Map([['bundle', sha256('replacement')]])), /overwrite/);
  assert.throws(() => promoteRelease(api, { ...request, id: '1' }, hashes, {}), /frozen Beta/);
  draft.draft = false;
  await assert.rejects(stageRelease(api, request, hashes), /private draft/);
});

test('N-1 to opt-in Beta, Stable N, stop rollout and N+1 reuse every byte and exact GitHub asset ID', t => {
  const prior = previousStable();
  let previous = prior;
  for (const [version, base] of [['1.2.3', 100], ['1.2.4', 200]]) {
    const f = fixture(t, { previous, version, base });
    const before = structuredClone(f.release.assets);
    assert.equal(before.length, 20);
    assert.equal(f.record.candidate.assets.filter(a => a.target).length, 5);
    assert.deepEqual(f.record.candidate.sidecar_versions, sidecars);
    assert.deepEqual(f.record.candidate.supported_native_targets, VERIFIED_NATIVE_TARGETS);
    assert.equal(f.record.candidate.prepared_notes_sha256, f.inputs.notesSha256);
    f.optIn();
    assert.equal(f.release.prerelease, true);
    assert.equal(f.patches[0].make_latest, 'false');
    assert.deepEqual(f.api.stable(), previous);
    const receipt = f.promote();
    assert.deepEqual(f.patches.slice(1), [{ prerelease: false, make_latest: 'true' }]);
    assert.equal(receipt.beta.endpoint, publicFeedUrl('beta', version));
    assert.equal(receipt.stable_pointer.endpoint, publicFeedUrl('stable'));
    assert.deepEqual(receipt.previous_pointer, previous);
    assert.equal(receipt.stable_pointer.manifest_sha256, sha256(f.files.get('latest.json')));
    assert.deepEqual(f.release.assets, before);
    assert.equal(receipt.assets_digest, f.record.assets_digest);
    for (const asset of f.record.candidate.assets) {
      assert.equal(sha256(f.files.get(asset.name)), asset.sha256);
      assert.equal(asset.asset_id, String(before.find(a => a.name === asset.name).id));
    }
    const rollback = simulateRollbackStop({ currentStable: receipt.stable_pointer, previousPointer: previous });
    assert.equal(rollback.force_downgrade, false);
    assert.deepEqual(rollback.retained_previous_pointer, previous);
    assert.equal(f.promote().reconciled, true);
    assert.equal(f.patches.length, 2);
    previous = receipt.stable_pointer;
  }
  assert.equal(prior.version, '1.2.2');
  assert.equal(previous.version, '1.2.4');
});

test('missing, canceled, failed, stale and unavailable installed evidence never writes Stable', t => {
  const f = fixture(t, { major: true });
  f.optIn();
  const reject = (mutate, reason) => {
    const evidence = structuredClone(f.evidence);
    mutate(evidence);
    assert.throws(() => f.promote({ evidence }), reason);
    assert.equal(f.patches.length, 1);
    assert.deepEqual(f.api.stable(), f.inputs.previous);
  };
  for (const gate of [...REQUIRED_E2E_GATES, MANUAL_MODULE_ACCEPTANCE_GATE]) {
    reject(e => delete e.receipts[gate], /Incomplete/);
    for (const target of VERIFIED_NATIVE_TARGETS) {
      for (const state of ['failed', 'canceled', 'unavailable', 'skipped']) {
        reject(e => { e.receipts[gate].target_results[target] = state; }, /not passed/);
      }
      reject(e => delete e.receipts[gate].target_results[target], /per-target/);
      reject(e => delete e.receipts[gate].evidence_sha256[target], /per-target/);
    }
  }
  for (const target of VERIFIED_NATIVE_TARGETS) {
    reject(e => delete e.targetStates[target], /Incomplete/);
    reject(e => { e.targetStates[target] = 'unavailable'; }, /not passed/);
  }
  reject(e => { e.receipts.clean_install.status = 'canceled'; }, /not passed/);
  reject(e => { e.receipts.clean_install.source_commit = 'f'.repeat(40); }, /source_commit/);
  reject(e => { e.receipts.clean_install.assets_digest = '3'.repeat(64); }, /assets_digest/);
  reject(e => e.receipts.clean_install.asset_ids.push(e.receipts.clean_install.asset_ids[0]), /asset_ids/);
  reject(e => { e.receipts.manual_module_acceptance.isolated = false; }, /isolated/);
  reject(e => { e.from_version = '1.0.1'; }, /upgrade source/);
  assert.equal(f.promote().reconciled, false);
});

test('complete aggregate checksums cannot conceal cross-platform installer or signature substitutions', t => {
  const { inputs } = fixture(t);
  const { dir } = inputs;
  const first = 'SHA256SUMS-aarch64-apple-darwin.txt';
  const second = 'SHA256SUMS-x86_64-apple-darwin.txt';
  const lines = name => read(dir, name).toString().trimEnd().split('\n');
  for (const suffix of ['.sig', '.dmg']) {
    const a = lines(first);
    const b = lines(second);
    const ai = a.findIndex(line => line.endsWith(suffix));
    const bi = b.findIndex(line => line.endsWith(suffix));
    [a[ai], b[bi]] = [b[bi], a[ai]];
    write(dir, first, a.join('\n') + '\n');
    write(dir, second, b.join('\n') + '\n');
    assert.equal(Object.keys(verifyAssets(dir, 'latest-beta.json', pubkey)).length, 20);
    assert.throws(() => freezeCandidate(inputs), /wrong native target/);
    [a[ai], b[bi]] = [b[bi], a[ai]];
    write(dir, first, a.join('\n') + '\n');
    write(dir, second, b.join('\n') + '\n');
  }
  assert.throws(() => verifyAssets(dir, 'latest.json', pubkey), /checksums/);
});

test('Beta refuses a moved previous pointer, a missing tag without its PR, or an unverified previous feed', t => {
  const f = fixture(t);
  const { bytes, release } = previousRelease();
  assert.throws(() => stableSnapshot({ ...release, draft: true }, bytes), /Invalid latest/);
  assert.throws(() => stableSnapshot({ ...release, prerelease: true }, bytes), /Invalid latest/);
  assert.throws(() => stableSnapshot({ ...release, assets: [] }, bytes), /Invalid latest/);
  assert.throws(() => stableSnapshot(release, Buffer.alloc(bytes.length)), /differs/);
  delete release.assets[0].digest;
  assert.throws(() => stableSnapshot(release, bytes), /missing manifest digest/);
  f.api.latest = () => 'v1.2.1';
  assert.throws(f.optIn, /Stable changed/);
  f.api.latest = () => f.inputs.previous.tag;
  f.api.tagCommit = () => undefined;
  f.api.pending = () => undefined;
  assert.throws(f.optIn, /pending release PR/);
  assert.equal(f.patches.length, 0);
  f.api.pending = () => ({ number: 42, mergeCommit: { oid: commit } });
  f.optIn();
  assert.equal(f.release.prerelease, true);
});

test('wrong detached signatures, missing files and substituted IDs, digests or manifests block promotion', t => {
  const f = fixture(t);
  const { release, inputs, record } = f;
  const dir = inputs.dir;
  const asset = release.assets.find(a => a.name.endsWith('.msi'));
  const entries = Object.entries({ id: 0, digest: undefined, state: 'starter', size: asset.size + 1 });
  for (const [key, value] of entries) {
    const original = asset[key];
    asset[key] = value;
    assert.throws(() => freezeCandidate(inputs));
    assert.throws(f.optIn);
    asset[key] = original;
  }
  assert.throws(() => freezeCandidate({ ...inputs, notesSha256: '0'.repeat(64) }), /digest/);
  assert.throws(() => freezeCandidate({ ...inputs, version: '1.2.4' }), /identity/);
  assert.throws(() => freezeCandidate({ ...inputs, previous: { ...inputs.previous, version: '1.2.3' } }), /older/);
  f.optIn();
  const reject = (change, pattern) => {
    const saved = structuredClone(release);
    change();
    assert.throws(f.promote, pattern);
    Object.assign(release, saved);
    assert.equal(f.patches.length, 1);
  };
  for (const [key, value] of [...entries, ['id', 999], ['browser_download_url', 'https://example.invalid/other']]) {
    reject(() => { release.assets.find(a => a.name === asset.name)[key] = value; }, /Frozen asset/);
  }
  reject(() => release.assets.pop(), /identity/);
  reject(() => { release.id++; }, /identity/);
  reject(() => { release.target_commitish = '1'.repeat(40); }, /identity/);
  for (const name of ['latest.json', 'latest-beta.json', 'SHA256SUMS.txt', asset.name, asset.name + '.sig']) {
    const original = read(dir, name);
    rmSync(join(dir, name));
    assert.throws(f.promote);
    write(dir, name, name.endsWith('.json') ? serialize({ ...JSON.parse(original), notes: 'Edited' }) : 'corrupt');
    assert.throws(f.promote);
    write(dir, name, original);
  }
  for (const name of ['latest.json', 'latest-beta.json']) {
    write(dir, name, serialize({ ...JSON.parse(f.files.get(name)), min_direct_from: '0.0.0' }));
  }
  assert.throws(f.promote, /Frozen file/);
  for (const name of ['latest.json', 'latest-beta.json']) write(dir, name, f.files.get(name));
  assert.throws(() => f.promote({ api: { ...f.api, tagCommit: () => 'f'.repeat(40) } }), /tag moved/);
  assert.throws(() => f.promote({ api: { ...f.api, stable: () => ({ ...inputs.previous, manifest_id: '321' }) } }), /Stable changed/);
  assert.throws(() => f.promote({ api: { ...f.api, readFeed: () => Buffer.from('{}') } }), /differs/);
  assert.throws(() => f.promote({ record: { ...record, assets_digest: '1'.repeat(64) } }), /digest changed/);
  assert.throws(() => f.promote({ sidecars: {} }), /sidecar_versions/);
  assert.equal(f.patches.length, 1);
  assert.deepEqual(f.api.stable(), inputs.previous);
});

test('lost Beta response recovers only the exact public prerelease and never retries the write', t => {
  for (const state of ['accepted', 'rejected', 'substitution']) {
    const f = fixture(t);
    const publish = f.api.publish;
    let calls = 0;
    f.api.publish = (...args) => {
      calls++;
      if (state !== 'rejected') publish(...args);
      if (state === 'substitution') f.release.assets[0].id = 900;
      throw new Error('Lost Beta response');
    };
    if (state === 'accepted') f.optIn();
    else assert.throws(f.optIn, state === 'rejected' ? /Lost Beta/ : /Frozen asset/);
    assert.equal(calls, 1);
    assert.deepEqual(f.api.stable(), f.inputs.previous);
  }
});

test('lost PATCH response and stale anonymous readback reconcile without a second write', t => {
  for (const lost of [true, false]) {
    const f = fixture(t);
    f.optIn();
    const api = {
      ...f.api,
      publish: (...args) => {
        f.api.publish(...args);
        if (lost) throw new Error('Response lost');
      },
      stable: () => f.inputs.previous,
    };
    assert.throws(() => f.promote({ api }), lost ? /Response lost/ : /Stable readback mismatch/);
    const recovered = f.promote();
    assert.equal(recovered.reconciled, true);
    assert.equal(recovered.promotion_state, 'reconciled_confirmed');
    assert.equal(recovered.anonymous_readback_verified, true);
    assert.equal(f.patches.length, 2);
  }
});

test('legacy Stable publish refuses versions at or above candidateFrom after opt-in', t => {
  const f = fixture(t);
  const hashes = new Map(f.record.candidate.assets.map(a => [a.name, a.sha256]));
  const notes = JSON.parse(f.inputs.preparedNotes);
  const draft = { ...f.release, draft: true, prerelease: false };
  const api = {
    ...f.api,
    find: () => draft,
    latest: () => f.inputs.previous.tag,
    publish: () => { throw new Error('must not publish'); },
  };
  assert.throws(
    () => promoteRelease(api, { id: String(draft.id), tag: f.inputs.tag, commit, nightly: false, beta: false, candidateFrom: f.inputs.version }, hashes, notes),
    /covered version directly to Stable/
  );
  assert.throws(
    () => promoteRelease(api, { id: String(draft.id), tag: f.inputs.tag, commit, nightly: false, beta: false, candidateFrom: '1.2.2' }, hashes, notes),
    /covered version directly to Stable/
  );
  let called = false;
  const belowFloorApi = {
    ...api,
    publish: () => {
      called = true;
      return { ...draft, draft: false, prerelease: false };
    },
  };
  promoteRelease(belowFloorApi, { id: String(draft.id), tag: f.inputs.tag, commit, nightly: false, beta: false, candidateFrom: '1.2.4' }, hashes, notes);
  assert.equal(called, true);
});

test('promoteRelease reconciles an already-public exact Beta prerelease without re-patching', t => {
  const f = fixture(t);
  f.optIn();
  assert.equal(f.patches.length, 1);
  const hashes = new Map(f.record.candidate.assets.map(a => [a.name, a.sha256]));
  const notes = JSON.parse(f.inputs.preparedNotes);
  const result = promoteRelease(
    {
      ...f.api,
      publish: () => { throw new Error('must not re-patch public Beta'); },
    },
    { id: String(f.release.id), tag: f.inputs.tag, commit, nightly: false, beta: true, frozen: f.record },
    hashes,
    notes
  );
  assert.deepEqual(result, { reconciled: true });
  assert.equal(f.patches.length, 1);

  assert.throws(
    () => promoteRelease(
      { ...f.api, tagCommit: () => 'f'.repeat(40) },
      { id: String(f.release.id), tag: f.inputs.tag, commit, nightly: false, beta: true, frozen: f.record },
      hashes,
      notes
    ),
    /tag moved/
  );
  assert.throws(
    () => promoteRelease(
      { ...f.api, latest: () => 'v9.9.9' },
      { id: String(f.release.id), tag: f.inputs.tag, commit, nightly: false, beta: true, frozen: f.record },
      hashes,
      notes
    ),
    /Stable changed/
  );
});

test('promoteCandidate recovery records unconfirmed publication when Stable pointer moved', t => {
  const f = fixture(t);
  f.optIn();
  const movedStable = {
    ...f.inputs.previous,
    release_id: '999999',
    version: '1.2.4',
    tag: 'v1.2.4',
    manifest_id: '888888',
  };
  const apiFirst = {
    ...f.api,
    publish: (...args) => {
      f.api.publish(...args);
      throw new Error('Response lost');
    },
  };
  assert.throws(() => f.promote({ api: apiFirst }), /Response lost/);
  assert.equal(f.patches.length, 2);

  const recovered = f.promote({
    api: {
      ...f.api,
      stable: () => movedStable,
      publish: () => { throw new Error('must not move Stable back'); },
    },
  });
  assert.equal(recovered.reconciled, true);
  assert.equal(recovered.promotion_state, 'publication_unconfirmed_pointer_moved');
  assert.equal(recovered.anonymous_readback_verified, false);
  assert.equal(recovered.stable_pointer, null);
  assert.deepEqual(recovered.current_stable_pointer, movedStable);
  assert.deepEqual(recovered.previous_pointer, f.inputs.previous);
  assert.equal(f.patches.length, 2);
});

test('qualification trusts a pinned successful release run and named producer, never an arbitrary JSON artifact', t => {
  const { record, evidence } = fixture(t);
  const raw = serialize(record);
  const env = {
    GITHUB_EVENT_NAME: 'repository_dispatch', GITHUB_REPOSITORY: repository, GITHUB_REF: 'refs/heads/main',
    GITHUB_ACTOR: 'qualification-bot', RELEASE_QUALIFIER: 'qualification-bot', CANDIDATE_FROM: '1.2.3',
  };
  const event = { action: 'dcc-buddy-installed-candidate', sender: { login: env.GITHUB_ACTOR }, client_payload: evidence };
  assert.equal(qualificationEvent(env, event), evidence);
  for (const bad of [{ GITHUB_ACTOR: 'other' }, { RELEASE_QUALIFIER: '' }, { CANDIDATE_FROM: '' },
    { GITHUB_REF: 'refs/heads/topic' }, { GITHUB_EVENT_NAME: 'workflow_dispatch' }]) {
    assert.throws(() => qualificationEvent({ ...env, ...bad }, event), /Untrusted/);
  }
  const run = {
    id: Number(evidence.run_id), run_attempt: 1, path: workflow, event: 'push', head_branch: 'main',
    repository: { full_name: repository }, head_repository: { full_name: repository },
    status: 'completed', conclusion: 'success', head_sha: record.candidate.provenance.workflow_sha,
  };
  const verify = overrides => verifyOrigin({ ...run, ...overrides }, evidence, raw, env.CANDIDATE_FROM);
  assert.deepEqual(verify({}), record);
  for (const bad of [{ path: 'ci.yml' }, { head_branch: 'topic' }, { conclusion: 'cancelled' }, { head_sha: commit },
    { run_attempt: 0 }, { id: 9 }, { event: 'pull_request' }, { head_repository: { full_name: 'someone/fork' } }]) {
    assert.throws(() => verify(bad), /Unverified/);
  }
  assert.throws(() => verifyOrigin(run, evidence, raw + ' ', env.CANDIDATE_FROM), /digest/);
  assert.throws(() => verifyOrigin(run, evidence, raw, '2.0.0'), /Unverified/);
});

test('Actions adapter freezes and recovers the original run, validates installed evidence and downloads anonymously', t => {
  const f = fixture(t);
  const root = dirFor(t);
  const prior = previousRelease();
  const { provenance } = f.inputs;
  const run = {
    id: Number(provenance.run_id), run_attempt: 1, event: 'push', status: 'completed', conclusion: 'success',
    head_branch: 'main', head_sha: provenance.workflow_sha, path: workflow,
    repository: { full_name: repository }, head_repository: { full_name: repository },
  };
  for (const source of [root, join(root, 'candidate-source')]) {
    mkdirSync(join(source, 'src-tauri/src'), { recursive: true });
    mkdirSync(join(source, 'config'));
    write(source, 'package.json', serialize({ version: f.inputs.version }));
    write(source, 'src-tauri/tauri.conf.json', serialize({ plugins: { updater: { pubkey } } }));
    for (const file of ['config/sidecars.json', 'src-tauri/src/app_migration.rs']) write(source, file, readFileSync(file));
  }
  mkdirSync(join(root, 'publish-flat'));
  for (const [name, bytes] of f.files) write(root, 'publish-flat/' + name, bytes);
  mkdirSync(join(root, 'release-inputs'));
  write(root, 'release-inputs/prepared-notes.json', f.inputs.preparedNotes);
  const env = {
    GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: repository, GITHUB_REF: provenance.builder_ref,
    GITHUB_RUN_ID: provenance.run_id, GITHUB_RUN_ATTEMPT: '1', GITHUB_SHA: provenance.workflow_sha,
    GH_TOKEN: 'offline', GITHUB_STEP_SUMMARY: join(root, 'summary'), GITHUB_OUTPUT: join(root, 'outputs'),
    CHANNEL: 'beta', TAG: f.inputs.tag, NOTES_SHA256: f.inputs.notesSha256, CANDIDATE_FROM: f.inputs.version,
    RELEASE_PR: '42', DRAFT_ID: String(f.release.id),
  };
  const downloads = [];
  const io = {
    root, now: () => time,
    api: {
      ...f.api, pending: () => ({ number: 42, mergeCommit: { oid: commit } }),
      get: path => {
        if (path === '/releases/latest') return f.release.prerelease ? prior.release : f.release;
        if (path === '/releases/' + f.release.id) return f.release;
        assert.equal(path, '/actions/runs/' + run.id);
        return run;
      },
    },
    readFeed: channel => channel === 'stable' && f.release.prerelease ? prior.bytes : f.api.readFeed(channel),
    exec: (cmd, args) => {
      if (cmd === 'git') {
        assert.deepEqual(args.slice(-2), ['rev-parse', 'HEAD']);
        return commit;
      }
      if (cmd === 'gh') {
        assert.deepEqual(args, ['run', 'download', String(run.id), '--repo', repository,
          '--dir', join(root, 'frozen'), '--name', 'frozen-candidate-1']);
        mkdirSync(join(root, 'frozen'));
        write(root, 'frozen/frozen-candidate.json', read(root, 'frozen-candidate.json'));
        return;
      }
      assert.equal(cmd, 'curl');
      assert.equal(args[0], '-q');
      assert.equal(args.includes('-H') || args.includes('--header') || args.includes('--user'), false);
      const asset = f.release.assets.find(a => a.browser_download_url === args.at(-1));
      assert.ok(asset);
      assert.equal(args.at(-2), join(root, 'qualified-assets', asset.name));
      assert.equal(args[args.indexOf('--max-filesize') + 1], String(asset.size));
      downloads.push(asset.id);
      writeFileSync(args.at(-2), f.files.get(asset.name));
    },
  };
  const execute = (cmd, change) => runCandidateJob(cmd, { ...env, ...change }, io);
  assert.throws(() => execute('freeze', { GH_TOKEN: '' }), /release workflow/);
  assert.throws(() => execute('freeze', { MANUAL_ACCEPTANCE: 'maybe' }), /Beta draft/);
  execute('freeze');
  assert.deepEqual(JSON.parse(read(root, 'frozen-candidate.json')), f.record);
  assert.ok(read(root, 'summary').toString().includes(f.evidence.frozen_sha256));
  f.optIn();
  const callback = {
    GITHUB_EVENT_NAME: 'repository_dispatch', GITHUB_ACTOR: 'qualification-bot', RELEASE_QUALIFIER: 'qualification-bot',
    GITHUB_EVENT_PATH: join(root, 'event.json'),
  };
  const event = { action: 'dcc-buddy-installed-candidate', sender: { login: callback.GITHUB_ACTOR }, client_payload: f.evidence };
  write(root, 'event.json', serialize(event));
  execute('resolve', callback);
  assert.equal(read(root, 'outputs').toString(), 'commit=' + commit + '\ntag=' + env.TAG + '\n');
  const bad = structuredClone(event);
  bad.client_payload.receipts.sidecar_startup_and_health.status = 'failed';
  write(root, 'event.json', serialize(bad));
  assert.throws(() => execute('promote', callback), /sidecar_startup_and_health/);
  assert.deepEqual(downloads, []);
  assert.deepEqual(f.api.stable(), f.inputs.previous);
  write(root, 'event.json', serialize(event));
  const original = io.api.pending;
  io.api.pending = () => ({ number: 42, mergeCommit: { oid: '9'.repeat(40) } });
  assert.throws(() => execute('promote', callback), /Release PR changed/);
  io.api.pending = () => undefined;
  assert.throws(() => execute('promote', callback), /Missing pending release PR/);
  io.api.pending = original;
  write(root, 'candidate-source/package.json', serialize({ version: '9.9.9' }));
  assert.throws(() => execute('promote', callback), /checkout does not match/);
  write(root, 'candidate-source/package.json', serialize({ version: f.inputs.version }));
  assert.equal(downloads.length, 0);
  execute('promote', callback);
  assert.equal(new Set(downloads).size, 20);
  const receipt = JSON.parse(read(root, 'promotion-receipt.json'));
  assert.deepEqual(receipt.receipts, f.evidence.receipts);
  assert.deepEqual(receipt.previous_pointer, f.inputs.previous);
  assert.equal(receipt.stable_pointer.manifest_sha256, sha256(f.files.get('latest.json')));
  assert.match(read(root, 'outputs').toString(), /\nrelease_pr=42\n$/);
  assert.deepEqual(f.patches.slice(1), [{ prerelease: false, make_latest: 'true' }]);
});

test('real prepared-note and manifest CLIs freeze identical bytes on two retries without touching the checkout', t => {
  const root = dirFor(t);
  const exec = (file, ...args) => execFileSync(process.execPath, ['scripts/ci/' + file + '.mjs', ...args], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  });
  const { version } = JSON.parse(readFileSync('package.json'));
  const tag = 'v' + version;
  const notes = join(root, 'prepared.json');
  exec('prepared-release-notes', 'prepare', 'beta', tag, notes);
  const manifests = [];
  for (const attempt of ['first', 'retry']) {
    const dir = join(root, attempt);
    mkdirSync(dir);
    bundles(dir, version);
    const args = [dir, tag, repository, '--prepared', notes, '--channel', 'beta', '--freeze-stable',
      '--disk-schema-version', String(schema.disk_schema_version)];
    exec('create-updater-manifest', ...args);
    exec('prepared-release-notes', 'verify', 'beta', tag, notes, join(dir, 'latest-beta.json'), repository);
    const hashes = verifyAssets(dir, 'latest-beta.json', pubkey);
    assert.equal(Object.keys(hashes).length, 20);
    for (const [channel, name] of [['beta', 'latest-beta.json'], ['stable', 'latest.json']]) {
      assert.equal(verifyPublicFeed(read(dir, name), { channel, version, sha256: hashes[name] }).platformCount, 5);
    }
    manifests.push(hashes);
    assert.throws(() => exec('create-updater-manifest', ...args), /EEXIST/);
  }
  assert.deepEqual(manifests[1], manifests[0]);
});

test('publish-job retry detects an already-public Beta, restores its frozen record, and reconciles without restaging or PATCH', t => {
  const f = fixture(t);
  const hashes = new Map(f.record.candidate.assets.map(a => [a.name, a.sha256]));
  const betaManifestBytes = f.files.get('latest-beta.json');
  const notes = JSON.parse(f.inputs.preparedNotes);

  // Unpublished private draft keeps normal staging/readback path.
  assert.deepEqual(detectPublishedBeta(f.api, { tag: f.inputs.tag, commit }), { published: false, id: '' });

  // Publish Beta on attempt 1, then simulate a post-publish job failure and rerun on attempt 2.
  f.optIn();
  const patchCountAfterPublish = f.patches.length;
  const detected = detectPublishedBeta(f.api, { tag: f.inputs.tag, commit });
  assert.deepEqual(detected, { published: true, id: String(f.release.id) });

  // Commit mismatch on an existing public Beta fails closed.
  assert.throws(
    () => detectPublishedBeta(f.api, { tag: f.inputs.tag, commit: 'b'.repeat(40) }),
    /does not match build commit/,
  );

  // Artifact selection picks the latest non-expired frozen-candidate-<n> prior to attempt 2.
  const artifactName = selectFrozenArtifact([
    { name: 'desktop-x86_64-pc-windows-msvc', expired: false },
    { name: 'frozen-candidate-1', expired: false },
    { name: 'frozen-candidate-2', expired: false },
    { name: 'frozen-candidate-0', expired: false },
  ], '2');
  assert.equal(artifactName, 'frozen-candidate-1');
  assert.throws(() => selectFrozenArtifact([{ name: 'frozen-candidate-1', expired: true }], '2'), /Missing original/);
  assert.throws(() => selectFrozenArtifact([{ name: 'frozen-candidate-1', expired: false }], '1'), /retry run attempt/);

  // Restored frozen record matches the published release ID, tag, commit, and manifest bytes.
  const manifestSha = verifyRestoredFrozenManifest(f.record, {
    id: detected.id,
    tag: f.inputs.tag,
    commit,
    manifestName: 'latest-beta.json',
    manifestBytes: betaManifestBytes,
  });
  assert.equal(manifestSha, sha256(betaManifestBytes));
  assert.throws(
    () => verifyRestoredFrozenManifest(f.record, {
      id: detected.id,
      tag: f.inputs.tag,
      commit,
      manifestName: 'latest-beta.json',
      manifestBytes: Buffer.from('tampered'),
    }),
    /differs from the restored frozen candidate/,
  );

  // Passing the detected release ID and restored frozen record into promoteRelease reconciles without PATCH.
  const result = promoteRelease({ ...f.api, latest: () => f.inputs.previous.tag }, {
    id: detected.id,
    tag: f.inputs.tag,
    commit,
    nightly: false,
    beta: true,
    frozen: f.record,
    candidateFrom: f.inputs.version,
  }, hashes, notes);
  assert.deepEqual(result, { reconciled: true });
  assert.equal(f.patches.length, patchCountAfterPublish);

  // Workflow wires detection and artifact restoration ahead of draft-only steps.
  const workflowText = readFileSync('.github/workflows/release.yml', 'utf8');
  assert.match(workflowText, /id:\s*detect[\s\S]*?release-draft\.mjs detect-beta/);
  assert.match(workflowText, /id:\s*restore-frozen[\s\S]*?steps\.detect\.outputs\.published == 'true'/);
  assert.match(workflowText, /id:\s*stage[\s\S]*?steps\.detect\.outputs\.published != 'true'/);
  assert.match(workflowText, /id:\s*readback[\s\S]*?steps\.detect\.outputs\.published != 'true'/);
  assert.match(workflowText, /Freeze both feeds and every verified Beta asset before opt-in[\s\S]*?steps\.detect\.outputs\.published != 'true'/);
  assert.match(workflowText, /Retain immutable candidate identity separately from release assets[\s\S]*?steps\.detect\.outputs\.published != 'true'/);
  assert.match(workflowText, /manifest_sha256: \$\{\{ steps\.detect\.outputs\.published == 'true' && steps\.restore-frozen\.outputs\.manifest_sha256 \|\| steps\.readback\.outputs\.manifest_sha256 \}\}/);
});
