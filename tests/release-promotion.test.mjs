import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  MANUAL_MODULE_ACCEPTANCE_GATE,
  REQUIRED_E2E_GATES,
  UNVERIFIED_ARM64_TARGETS,
  VERIFIED_NATIVE_TARGETS,
  buildBetaOptInPointer,
  compareSemver,
  computeAssetsDigest,
  evaluateDataCompatibility,
  evaluateStablePromotion,
  loadExpectedSidecarVersions,
  simulateRollbackStop,
  simulateStablePromotion,
  validateE2EReceipts,
  validateFrozenCandidate,
  verifyPreviewIsolation,
} from '../scripts/ci/release-promotion.mjs';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
const CLI_PATH = join(REPO_ROOT, 'scripts', 'ci', 'release-promotion.mjs');
const RELEASE_DOWNLOAD_BASE = 'https://github.com/dcc-mcp/dcc-mcp-desktop/releases/download';

const sidecars = loadExpectedSidecarVersions();

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const b64 = (bytes) => Buffer.from(bytes).toString('base64');
const TEST_PUBKEY = b64(
  `untrusted comment: test fixture\n${b64(
    Buffer.concat([Buffer.from('Ed12345678'), Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url')]),
  )}`,
);

function signBytes(bytes) {
  const sig = sign(null, createHash('blake2b512').update(bytes).digest(), privateKey);
  const packet = b64(Buffer.concat([Buffer.from('ED12345678'), sig]));
  const global = sign(null, Buffer.concat([sig, Buffer.from('fixture')]), privateKey);
  return b64(`untrusted comment: fixture\n${packet}\ntrusted comment: fixture\n${b64(global)}\n`);
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function makeAssets(tag, version, { privatePreview = false, baseId = 100 } = {}) {
  const defs = [
    ['windows-x86_64', 'x86_64-pc-windows-msvc', `DCC.Buddy_${version}_x64-setup.exe`],
    ['windows-x86_64-msi', 'x86_64-pc-windows-msvc', `DCC.Buddy_${version}_x64_en-US.msi`],
    ['darwin-aarch64', 'aarch64-apple-darwin', `DCC.Buddy_${version}_aarch64.app.tar.gz`],
    ['darwin-x86_64', 'x86_64-apple-darwin', `DCC.Buddy_${version}_x64.app.tar.gz`],
    ['linux-x86_64', 'x86_64-unknown-linux-gnu', `DCC.Buddy_${version}_amd64.AppImage`],
  ];
  const bytesByName = new Map();
  const assets = defs.map(([target, nativeTarget, name], index) => {
    const bytes = Buffer.from(`fixture-binary:${tag}:${target}:${name}`, 'utf8');
    bytesByName.set(name, bytes);
    const url = privatePreview
      ? `https://team-artifacts.example.invalid/dcc-mcp-desktop/${tag}/${name}`
      : `${RELEASE_DOWNLOAD_BASE}/${tag}/${name}`;
    return {
      target,
      native_target: nativeTarget,
      asset_id: String(baseId + index),
      name,
      sha256: sha256(bytes),
      size: bytes.length,
      url,
      signature: signBytes(bytes),
    };
  });
  return { assets, bytesByName };
}

function makeCandidate({
  channel = 'beta',
  version = '0.1.18',
  tag = channel === 'preview' ? 'preview-abcdef1' : `v${version}`,
  commit = '1'.repeat(40),
  accessScope = channel === 'preview' ? 'team-private' : 'public-opt-in',
  retentionDays = channel === 'preview' ? 14 : undefined,
  baseId = 100,
  schemaCompatibility = {
    disk_schema_version: 3,
    min_reader_schema_version: 3,
    min_writer_schema_version: 3,
  },
  requiresManualAcceptance = false,
} = {}) {
  const { assets, bytesByName } = makeAssets(tag, version, {
    privatePreview: channel === 'preview',
    baseId,
  });
  const candidate = {
    schemaVersion: 1,
    channel,
    access_scope: accessScope,
    ...(retentionDays !== undefined ? { retention_days: retentionDays } : {}),
    version,
    tag,
    source_commit: commit,
    prepared_notes_sha256: '2'.repeat(64),
    provenance: {
      workflow: '.github/workflows/release.yml',
      run_id: '987654321',
      builder_ref: 'refs/heads/main',
      built_at: '2026-12-26T10:00:00Z',
    },
    supported_native_targets: [...VERIFIED_NATIVE_TARGETS],
    sidecar_versions: { ...sidecars },
    schema_compatibility: schemaCompatibility,
    ...(requiresManualAcceptance ? { requires_manual_acceptance: true } : {}),
    assets,
  };
  return { candidate, bytesByName };
}

function makeTargetStates(override = {}) {
  const states = Object.fromEntries(VERIFIED_NATIVE_TARGETS.map((target) => [target, 'passed']));
  return { ...states, ...override };
}

function makeReceipts(candidate, { includeManual = false, overrides = {} } = {}) {
  const assetsDigest = computeAssetsDigest(candidate.assets);
  const assetIds = candidate.assets.map((a) => a.asset_id);
  const gates = includeManual
    ? [...REQUIRED_E2E_GATES, MANUAL_MODULE_ACCEPTANCE_GATE]
    : [...REQUIRED_E2E_GATES];
  const receipts = {};
  for (const gate of gates) {
    receipts[gate] = {
      gate,
      status: 'passed',
      version: candidate.version,
      source_commit: candidate.source_commit,
      assets_digest: assetsDigest,
      asset_ids: [...assetIds],
      target_results: makeTargetStates(),
      ...(overrides[gate] ?? {}),
    };
  }
  return receipts;
}

function makeStablePointer(version = '0.1.17', schemaVersion = 3) {
  return {
    channel: 'stable',
    version,
    tag: `v${version}`,
    source_commit: '0'.repeat(40),
    endpoint: 'https://github.com/dcc-mcp/dcc-mcp-desktop/releases/latest/download/latest.json',
    manifest_sha256: 'a'.repeat(64),
    asset_ids: ['10', '11', '12', '13', '14'],
    assets_digest: 'b'.repeat(64),
    schema_compatibility: {
      disk_schema_version: schemaVersion,
      min_reader_schema_version: schemaVersion,
      min_writer_schema_version: schemaVersion,
    },
  };
}

const defaultNotes = {
  notes: 'Release highlights.',
  notes_i18n: {
    'en-US': 'Release highlights.',
    'zh-CN': '更新亮点。',
    'ja-JP': '更新内容。',
  },
};

test('compareSemver orders final and prerelease versions accurately', () => {
  assert.equal(compareSemver('0.1.9', '0.1.10'), -1);
  assert.equal(compareSemver('0.1.18', '0.1.18'), 0);
  assert.equal(compareSemver('0.1.19', '0.1.18'), 1);
  assert.equal(compareSemver('0.1.18-beta.1', '0.1.18'), -1);
  assert.equal(compareSemver('0.1.18-beta.2', '0.1.18-beta.10'), -1);
  assert.equal(compareSemver('0.1.18+build.1', '0.1.18+build.2'), 0);
});

test('preview stays team-private, retention-bounded, non-anonymous, and absent from public feeds', () => {
  const { candidate, bytesByName } = makeCandidate({ channel: 'preview', version: '0.1.18-preview.1', commit: 'c'.repeat(40) });
  const isolated = verifyPreviewIsolation(candidate, {
    anonymousAccessible: false,
    publicFeeds: {
      stable: makeStablePointer('0.1.17'),
      nightly: { tag: 'nightly', version: '0.1.17', assets: [] },
    },
    pubkey: TEST_PUBKEY,
    artifactBytesByName: bytesByName,
  });
  assert.equal(isolated.isolated, true);
  assert.equal(isolated.access_scope, 'team-private');
  assert.equal(isolated.retention_days, 14);
  assert.equal(isolated.anonymous_accessible, false);

  // Anonymous access fails
  assert.equal(verifyPreviewIsolation(candidate, { anonymousAccessible: true }).isolated, false);

  // Public GitHub release URLs (including /releases/latest/download/) or nightly tag fail
  const publicUrlCandidate = structuredClone(candidate);
  publicUrlCandidate.assets[0].url = `${RELEASE_DOWNLOAD_BASE}/preview-abcdef1/${publicUrlCandidate.assets[0].name}`;
  assert.equal(verifyPreviewIsolation(publicUrlCandidate, { anonymousAccessible: false }).isolated, false);

  const latestReleaseUrlCandidate = structuredClone(candidate);
  latestReleaseUrlCandidate.assets[0].url = `https://github.com/dcc-mcp/dcc-mcp-desktop/releases/latest/download/${latestReleaseUrlCandidate.assets[0].name}`;
  assert.equal(verifyPreviewIsolation(latestReleaseUrlCandidate, { anonymousAccessible: false }).isolated, false);

  const nightlyTagCandidate = structuredClone(candidate);
  nightlyTagCandidate.tag = 'nightly';
  assert.equal(verifyPreviewIsolation(nightlyTagCandidate, { anonymousAccessible: false }).isolated, false);

  // Unbounded or missing retention fails
  const unbounded = structuredClone(candidate);
  unbounded.retention_days = 365;
  assert.equal(verifyPreviewIsolation(unbounded, { anonymousAccessible: false }).isolated, false);

  // Public feed leak fails
  const leaked = verifyPreviewIsolation(candidate, {
    anonymousAccessible: false,
    publicFeeds: { stable: { tag: 'v0.1.17', leaked_digest: candidate.assets[0].sha256 } },
  });
  assert.equal(leaked.isolated, false);
  assert.match(leaked.errors.join('; '), /leaked/);

  // Preview can never promote directly to Stable
  const promo = evaluateStablePromotion({
    candidate,
    currentStable: makeStablePointer('0.1.17'),
    targetStates: makeTargetStates(),
    receipts: makeReceipts(candidate),
  });
  assert.equal(promo.promoted, false);
  assert.equal(promo.invariants.stable_unchanged, true);
  assert.equal(promo.stable_pointer.version, '0.1.17');
  assert.match(promo.reasons.join('; '), /Only frozen beta/);
});

test('beta opt-in reuses frozen assets without touching stable pointer', () => {
  const { candidate, bytesByName } = makeCandidate({ channel: 'beta', version: '0.1.18' });
  const stable = makeStablePointer('0.1.17');
  const stableBefore = structuredClone(stable);
  const optIn = buildBetaOptInPointer(candidate, stable, {
    pubkey: TEST_PUBKEY,
    artifactBytesByName: bytesByName,
  });
  assert.equal(optIn.stable_unchanged, true);
  assert.equal(optIn.reused_frozen_assets, true);
  assert.deepEqual(optIn.stable_pointer, stableBefore);
  assert.deepEqual(stable, stableBefore);
  assert.equal(optIn.beta_pointer.version, '0.1.18');
  assert.equal(optIn.beta_pointer.assets_digest, computeAssetsDigest(candidate.assets));
  assert.deepEqual(optIn.beta_pointer.assets, candidate.assets);
});

test('validator enforces sidecar pins, verified native targets, digests and minisign signatures', () => {
  const { candidate, bytesByName } = makeCandidate({ channel: 'beta', version: '0.1.18' });
  const ok = validateFrozenCandidate(candidate, { pubkey: TEST_PUBKEY, artifactBytesByName: bytesByName });
  assert.equal(ok.valid, true);
  assert.equal(ok.summary.supported_native_targets.length, 4);

  // Sidecar pin mismatch rejected
  const wrongSidecar = structuredClone(candidate);
  wrongSidecar.sidecar_versions['dcc-mcp-server'] = 'v0.0.1';
  assert.match(validateFrozenCandidate(wrongSidecar).errors.join('; '), /sidecar_versions\.dcc-mcp-server/);

  // Unverified ARM64 target rejected before native validation
  for (const armTarget of UNVERIFIED_ARM64_TARGETS) {
    const withArm = structuredClone(candidate);
    withArm.supported_native_targets.push(armTarget);
    assert.match(validateFrozenCandidate(withArm).errors.join('; '), /Unverified ARM64/);
  }

  // Tampered bytes fail SHA-256 and Minisign signature checks
  const tamperedBytes = new Map(bytesByName);
  const winName = candidate.assets[0].name;
  tamperedBytes.set(winName, Buffer.from('tampered-bytes', 'utf8'));
  const tamperedCheck = validateFrozenCandidate(candidate, {
    pubkey: TEST_PUBKEY,
    artifactBytesByName: tamperedBytes,
  });
  assert.equal(tamperedCheck.valid, false);
  assert.match(tamperedCheck.errors.join('; '), /SHA-256 digest mismatch/);
  assert.match(tamperedCheck.errors.join('; '), /Invalid Minisign signature/);

  // Bad/malformed signature rejected even if bytes/digest match
  const badSig = structuredClone(candidate);
  badSig.assets[0].signature = 'not-a-valid-minisign-signature';
  const badSigCheck = validateFrozenCandidate(badSig, {
    pubkey: TEST_PUBKEY,
    artifactBytesByName: bytesByName,
  });
  assert.equal(badSigCheck.valid, false);
  assert.match(badSigCheck.errors.join('; '), /Invalid Minisign signature/);

  // Passing pubkey without artifactBytesByName must fail instead of silently skipping verification
  const missingBytesCheck = validateFrozenCandidate(candidate, { pubkey: TEST_PUBKEY });
  assert.equal(missingBytesCheck.valid, false);
  assert.match(missingBytesCheck.errors.join('; '), /artifactBytesByName is required/);

  // Mismatched native_target mapping must be rejected
  const wrongNativeTarget = structuredClone(candidate);
  wrongNativeTarget.assets[0].native_target = 'x86_64-unknown-linux-gnu';
  const wrongNativeCheck = validateFrozenCandidate(wrongNativeTarget, {
    pubkey: TEST_PUBKEY,
    artifactBytesByName: bytesByName,
  });
  assert.equal(wrongNativeCheck.valid, false);
  assert.match(wrongNativeCheck.errors.join('; '), /native_target mismatch/);

  // Missing required updater target rejected
  const missingTarget = structuredClone(candidate);
  missingTarget.assets.pop();
  assert.match(validateFrozenCandidate(missingTarget).errors.join('; '), /Missing required updater target: linux-x86_64/);
});

test('bad digests, missing targets, red/stale E2E receipts and altered manifests block promotion and leave stable untouched', () => {
  const { candidate, bytesByName } = makeCandidate({ channel: 'beta', version: '0.1.18' });
  const stable = makeStablePointer('0.1.17');

  // Bad SHA-256
  const badDigest = structuredClone(candidate);
  badDigest.assets[2].sha256 = 'deadbeef';
  let res = evaluateStablePromotion({
    candidate: badDigest,
    currentStable: stable,
    targetStates: makeTargetStates(),
    receipts: makeReceipts(candidate),
  });
  assert.equal(res.promoted, false);
  assert.deepEqual(res.stable_pointer, stable);

  // Missing / failed / canceled / unavailable required targets
  for (const badState of [undefined, 'failed', 'canceled', 'unavailable']) {
    const targetStates = makeTargetStates();
    if (badState === undefined) delete targetStates['x86_64-unknown-linux-gnu'];
    else targetStates['x86_64-unknown-linux-gnu'] = badState;
    res = evaluateStablePromotion({
      candidate,
      currentStable: stable,
      targetStates,
      receipts: makeReceipts(candidate),
    });
    assert.equal(res.promoted, false);
    assert.deepEqual(res.stable_pointer, stable);
    assert.match(res.reasons.join('; '), /x86_64-unknown-linux-gnu/);
  }

  // Red / canceled / unavailable E2E receipt
  for (const gate of REQUIRED_E2E_GATES) {
    for (const status of ['failed', 'canceled', 'unavailable']) {
      res = evaluateStablePromotion({
        candidate,
        currentStable: stable,
        targetStates: makeTargetStates(),
        receipts: makeReceipts(candidate, { overrides: { [gate]: { status } } }),
      });
      assert.equal(res.promoted, false);
      assert.deepEqual(res.stable_pointer, stable);
      assert.match(res.reasons.join('; '), new RegExp(gate));
    }
  }

  // Stale receipt bound to a different commit or rebuilt asset digest
  res = evaluateStablePromotion({
    candidate,
    currentStable: stable,
    targetStates: makeTargetStates(),
    receipts: makeReceipts(candidate, {
      overrides: {
        clean_install: { source_commit: '9'.repeat(40), assets_digest: '8'.repeat(64) },
      },
    }),
  });
  assert.equal(res.promoted, false);
  assert.match(res.reasons.join('; '), /source_commit/);
  assert.match(res.reasons.join('; '), /assets_digest/);

  // Major module manual acceptance required when flagged
  const { candidate: majorModule } = makeCandidate({
    channel: 'beta',
    version: '0.2.0',
    requiresManualAcceptance: true,
  });
  assert.equal(validateE2EReceipts(majorModule, makeReceipts(majorModule)).valid, false);
  assert.equal(validateE2EReceipts(majorModule, makeReceipts(majorModule, { includeManual: true })).valid, true);

  // Altered manifest URL (rebuilt binary substitution) blocks promotion
  const rebuiltManifest = Buffer.from(
    JSON.stringify({
      version: candidate.version,
      notes: 'Notes',
      pub_date: '2026-12-26T10:00:00Z',
      platforms: Object.fromEntries(
        candidate.assets.map((asset) => [
          asset.target,
          { url: asset.url.replace(asset.name, `rebuilt-${asset.name}`), signature: asset.signature },
        ]),
      ),
    }),
    'utf8',
  );
  res = evaluateStablePromotion({
    candidate,
    currentStable: stable,
    targetStates: makeTargetStates(),
    receipts: makeReceipts(candidate),
    manifestBytesOverride: rebuiltManifest,
    pubkey: TEST_PUBKEY,
    artifactBytesByName: bytesByName,
  });
  assert.equal(res.promoted, false);
  assert.deepEqual(res.stable_pointer, stable);
  assert.match(res.reasons.join('; '), /altered frozen asset/);

  // Injected extra/unverified platform key in promoted manifest blocks promotion
  const extraPlatformManifest = Buffer.from(
    JSON.stringify({
      version: candidate.version,
      notes: 'Notes',
      pub_date: '2026-12-26T10:00:00Z',
      platforms: {
        ...Object.fromEntries(candidate.assets.map((asset) => [
          asset.target,
          { url: asset.url, signature: asset.signature },
        ])),
        'windows-aarch64': {
          url: `${RELEASE_DOWNLOAD_BASE}/${candidate.tag}/DCC.Buddy_${candidate.version}_arm64-setup.exe`,
          signature: candidate.assets[0].signature,
        },
      },
    }),
    'utf8',
  );
  res = evaluateStablePromotion({
    candidate,
    currentStable: stable,
    targetStates: makeTargetStates(),
    receipts: makeReceipts(candidate),
    manifestBytesOverride: extraPlatformManifest,
    pubkey: TEST_PUBKEY,
    artifactBytesByName: bytesByName,
  });
  assert.equal(res.promoted, false);
  assert.deepEqual(res.stable_pointer, stable);
  assert.match(res.reasons.join('; '), /platform key set does not match/);

  // Throws on simulateStablePromotion wrapper
  assert.throws(
    () =>
      simulateStablePromotion({
        candidate: badDigest,
        currentStable: stable,
        targetStates: makeTargetStates(),
        receipts: makeReceipts(candidate),
      }),
    /Stable promotion blocked/,
  );
});

test('full lifecycle: N-1 Stable -> Beta N -> Promote N -> rollback stop -> N+1 with ADR 0010 compatibility', () => {
  // N-1 Stable (0.1.17, schema 3)
  const stableNMinus1 = makeStablePointer('0.1.17', 3);

  // Build Beta N (0.1.18, schema 3) once and freeze
  const { candidate: betaN, bytesByName: bytesN } = makeCandidate({
    channel: 'beta',
    version: '0.1.18',
    commit: '1'.repeat(40),
    baseId: 200,
    schemaCompatibility: {
      disk_schema_version: 3,
      min_reader_schema_version: 3,
      min_writer_schema_version: 3,
    },
  });

  // Opt-in Beta leaves N-1 Stable untouched
  const optInN = buildBetaOptInPointer(betaN, stableNMinus1, {
    pubkey: TEST_PUBKEY,
    artifactBytesByName: bytesN,
  });
  assert.deepEqual(optInN.stable_pointer, stableNMinus1);
  assert.equal(optInN.beta_pointer.version, '0.1.18');

  // Promote exact frozen Beta N -> Stable N
  const promotedN = simulateStablePromotion({
    candidate: betaN,
    currentStable: stableNMinus1,
    targetStates: makeTargetStates(),
    receipts: makeReceipts(betaN),
    notes: defaultNotes,
    pubkey: TEST_PUBKEY,
    artifactBytesByName: bytesN,
  });
  assert.equal(promotedN.promoted, true);
  assert.equal(promotedN.stable_pointer.version, '0.1.18');
  assert.equal(promotedN.stable_pointer.assets_digest, optInN.beta_pointer.assets_digest);
  assert.deepEqual(promotedN.stable_pointer.asset_ids, optInN.beta_pointer.asset_ids);
  assert.deepEqual(promotedN.promoted_assets, betaN.assets);
  assert.deepEqual(promotedN.previous_pointer, stableNMinus1);
  assert.equal(promotedN.anonymous_readback.endpoint, stableNMinus1.endpoint);
  assert.equal(promotedN.anonymous_readback.version, '0.1.18');
  assert.equal(promotedN.anonymous_readback.sha256, promotedN.stable_pointer.manifest_sha256);
  assert.equal(promotedN.anonymous_readback.platformCount, 5);
  assert.deepEqual(promotedN.invariants, {
    rebuilt: false,
    repackaged: false,
    resigned: false,
    overwritten: false,
    stable_pointer_only: true,
  });
  assert.equal(promotedN.rollback_policy.mode, 'stop_rollout_no_forced_downgrade');
  assert.equal(promotedN.rollback_policy.allow_downgrades, false);
  assert.equal(promotedN.rollback_policy.n_minus_1_compatibility.mode, 'compatible');

  // Stop-rollout rollback retains previous pointer and never forces downgrade
  const halted = simulateRollbackStop({
    currentStable: promotedN.stable_pointer,
    previousPointer: promotedN.previous_pointer,
    clientStates: [
      {
        version: '0.1.18',
        schema_version: 3,
        data_state: { schema_version: 3, min_reader_schema_version: 3, min_writer_schema_version: 3 },
      },
      {
        version: '0.1.17',
        schema_version: 3,
        data_state: {
          schema_version: 3,
          min_reader_schema_version: 3,
          min_writer_schema_version: 3,
          last_app_version: '0.1.18', // Higher SemVer alone must not block!
        },
      },
    ],
  });
  assert.equal(halted.rollout_halted, true);
  assert.equal(halted.force_downgrade, false);
  assert.equal(halted.allow_downgrades, false);
  assert.deepEqual(halted.retained_previous_pointer, stableNMinus1);
  assert.equal(halted.client_evaluations[0].action, 'stay_on_current_no_forced_downgrade');
  assert.equal(halted.client_evaluations[1].compatibility.mode, 'compatible');
  assert.equal(halted.client_evaluations[1].action, 'hold_on_previous_stop_rollout');

  // Refuse equal or downgrade re-promotion
  assert.equal(
    evaluateStablePromotion({
      candidate: betaN,
      currentStable: promotedN.stable_pointer,
      targetStates: makeTargetStates(),
      receipts: makeReceipts(betaN),
    }).promoted,
    false,
  );

  // Subsequent N+1 (0.1.19, bumped schema 4 with expand-contract floor 3) promotes cleanly
  const { candidate: betaNPlus1, bytesByName: bytesNPlus1 } = makeCandidate({
    channel: 'beta',
    version: '0.1.19',
    commit: '3'.repeat(40),
    baseId: 300,
    schemaCompatibility: {
      disk_schema_version: 4,
      min_reader_schema_version: 3,
      min_writer_schema_version: 3,
    },
  });
  const promotedNPlus1 = simulateStablePromotion({
    candidate: betaNPlus1,
    currentStable: promotedN.stable_pointer,
    targetStates: makeTargetStates(),
    receipts: makeReceipts(betaNPlus1),
    notes: defaultNotes,
    pubkey: TEST_PUBKEY,
    artifactBytesByName: bytesNPlus1,
  });
  assert.equal(promotedNPlus1.stable_pointer.version, '0.1.19');
  assert.deepEqual(promotedNPlus1.previous_pointer, promotedN.stable_pointer);
  assert.equal(promotedNPlus1.rollback_policy.n_minus_1_compatibility.mode, 'compatible');

  // Schema decrease is refused
  const { candidate: badSchema } = makeCandidate({
    channel: 'beta',
    version: '0.1.20',
    commit: '4'.repeat(40),
    baseId: 400,
    schemaCompatibility: {
      disk_schema_version: 2,
      min_reader_schema_version: 2,
      min_writer_schema_version: 2,
    },
  });
  assert.match(
    evaluateStablePromotion({
      candidate: badSchema,
      currentStable: promotedNPlus1.stable_pointer,
      targetStates: makeTargetStates(),
      receipts: makeReceipts(badSchema),
    }).reasons.join('; '),
    /disk_schema_version cannot decrease/,
  );
});

test('ADR 0010 compatibility matrix handles read-only, hard block, pending checkpoint and unknown features', () => {
  // Compatible read/write even with higher last_app_version
  assert.equal(
    evaluateDataCompatibility({
      runningVersion: '0.1.17',
      runningSchemaVersion: 3,
      targetState: {
        schema_version: 4,
        min_reader_schema_version: 3,
        min_writer_schema_version: 3,
        last_app_version: '0.1.19',
      },
    }).mode,
    'compatible',
  );

  // Read-only fallback when writer floor exceeds running schema
  assert.equal(
    evaluateDataCompatibility({
      runningVersion: '0.1.17',
      runningSchemaVersion: 3,
      targetState: {
        schema_version: 4,
        min_reader_schema_version: 3,
        min_writer_schema_version: 4,
      },
    }).mode,
    'read_only',
  );

  // Read-only fallback when unknown required_features present
  assert.equal(
    evaluateDataCompatibility({
      runningVersion: '0.1.17',
      runningSchemaVersion: 3,
      targetState: {
        schema_version: 3,
        min_reader_schema_version: 3,
        min_writer_schema_version: 3,
        required_features: ['future-write-index'],
      },
      knownFeatures: [],
    }).mode,
    'read_only',
  );

  // Hard block on min_reader_schema_version > running
  assert.equal(
    evaluateDataCompatibility({
      runningVersion: '0.1.17',
      runningSchemaVersion: 3,
      targetState: {
        schema_version: 5,
        min_reader_schema_version: 4,
        min_writer_schema_version: 4,
      },
    }).mode,
    'blocked',
  );

  // Hard block on min_compatible_app_version > running even if schema matches
  const appBlock = evaluateDataCompatibility({
    runningVersion: '0.1.17',
    runningSchemaVersion: 3,
    targetState: {
      schema_version: 3,
      min_reader_schema_version: 3,
      min_writer_schema_version: 3,
      min_compatible_app_version: '0.1.18',
    },
  });
  assert.equal(appBlock.mode, 'blocked');
  assert.equal(appBlock.required_version, '0.1.18');

  // Hard block on in-flight pending migration
  assert.equal(
    evaluateDataCompatibility({
      runningVersion: '0.1.17',
      runningSchemaVersion: 3,
      targetState: {
        schema_version: 3,
        pending_app_version: '0.1.18',
      },
    }).mode,
    'blocked',
  );

  // Hard block on unknown future schema without compatible floor
  assert.equal(
    evaluateDataCompatibility({
      runningVersion: '0.1.17',
      runningSchemaVersion: 3,
      targetState: { schema_version: 4 },
    }).mode,
    'blocked',
  );

  // Hard block when schema_version is missing or invalid
  for (const invalidState of [{}, { schema_version: null }, { schema_version: 0 }, { schema_version: '3' }]) {
    const invalidResult = evaluateDataCompatibility({
      runningVersion: '0.1.17',
      runningSchemaVersion: 3,
      targetState: invalidState,
    });
    assert.equal(invalidResult.mode, 'blocked');
    assert.equal(invalidResult.reason, 'invalid_state');
    assert.equal(invalidResult.allow_writes, false);
  }

  // Newer schema with min_reader <= running but omitted min_writer tightens to read_only
  const omittedWriter = evaluateDataCompatibility({
    runningVersion: '0.1.17',
    runningSchemaVersion: 3,
    targetState: { schema_version: 4, min_reader_schema_version: 3 },
  });
  assert.equal(omittedWriter.mode, 'read_only');
  assert.equal(omittedWriter.allow_writes, false);
  assert.equal(omittedWriter.required_schema_version, 4);

  // Hard block on all ADR 0010 pending_* / migration_id resume guards
  for (const guardField of [
    ['pending_cuemesh_home', 'cuemesh-pending'],
    ['pending_backup_digest', 'a'.repeat(64)],
    ['migration_id', 'mig-42'],
    ['pending_id', 'pending-7'],
  ]) {
    const guarded = evaluateDataCompatibility({
      runningVersion: '0.1.17',
      runningSchemaVersion: 3,
      targetState: { schema_version: 3, [guardField[0]]: guardField[1] },
    });
    assert.equal(guarded.mode, 'blocked', `expected blocked for ${guardField[0]}`);
    assert.equal(guarded.reason, 'pending_migration');
    assert.equal(guarded.allow_writes, false);
  }

  // Hard block on malformed min_reader/min_writer floor values
  for (const badFloor of [
    { schema_version: 3, min_reader_schema_version: '3' },
    { schema_version: 3, min_writer_schema_version: 0 },
  ]) {
    const badFloorResult = evaluateDataCompatibility({
      runningVersion: '0.1.17',
      runningSchemaVersion: 3,
      targetState: badFloor,
    });
    assert.equal(badFloorResult.mode, 'blocked');
    assert.equal(badFloorResult.reason, 'invalid_state');
    assert.equal(badFloorResult.allow_writes, false);
  }
});

test('computeAssetsDigest uses locale-independent code-point ordering', () => {
  const { candidate } = makeCandidate({ channel: 'beta', version: '0.1.18' });
  const items = [
    { ...candidate.assets[0], name: 'a_asset.exe', target: 'windows-x86_64', asset_id: '1' },
    { ...candidate.assets[1], name: 'B_asset.exe', target: 'windows-x86_64-msi', asset_id: '2' },
    { ...candidate.assets[2], name: 'b_asset.exe', target: 'darwin-aarch64', asset_id: '3' },
  ];
  const expectedCanonical = [items[1], items[0], items[2]].map((asset) => ({
    target: asset.target ?? null,
    native_target: asset.native_target ?? null,
    asset_id: String(asset.asset_id),
    name: asset.name,
    sha256: asset.sha256,
    size: asset.size,
    url: asset.url,
    signature: asset.signature ?? null,
  }));
  const expectedDigest = sha256(JSON.stringify(expectedCanonical));
  assert.equal(computeAssetsDigest(items), expectedDigest);
  assert.equal(computeAssetsDigest([...items].reverse()), expectedDigest);
});

test('CLI validate and dry-run entry points stay offline and return deterministic exit codes', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'release-promo-cli-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const { candidate } = makeCandidate({ channel: 'beta', version: '0.1.18' });
  const candidatePath = join(dir, 'candidate.json');
  writeFileSync(candidatePath, JSON.stringify(candidate), 'utf8');

  const validRun = spawnSync(process.execPath, [CLI_PATH, 'validate', candidatePath], { encoding: 'utf8' });
  assert.equal(validRun.status, 0, validRun.stderr);
  assert.equal(JSON.parse(validRun.stdout).valid, true);

  const greenInputPath = join(dir, 'green.json');
  writeFileSync(
    greenInputPath,
    JSON.stringify({
      candidate,
      currentStable: makeStablePointer('0.1.17'),
      targetStates: makeTargetStates(),
      receipts: makeReceipts(candidate),
      notes: defaultNotes,
    }),
    'utf8',
  );
  const dryRunOk = spawnSync(process.execPath, [CLI_PATH, 'dry-run', greenInputPath], { encoding: 'utf8' });
  assert.equal(dryRunOk.status, 0, dryRunOk.stderr);
  const dryRunOut = JSON.parse(dryRunOk.stdout);
  assert.equal(dryRunOut.promoted, true);
  assert.equal(dryRunOut.dry_run, true);
  assert.equal(dryRunOut.stable_pointer.version, '0.1.18');

  const redInputPath = join(dir, 'red.json');
  writeFileSync(
    redInputPath,
    JSON.stringify({
      candidate,
      currentStable: makeStablePointer('0.1.17'),
      targetStates: makeTargetStates({ 'x86_64-pc-windows-msvc': 'failed' }),
      receipts: makeReceipts(candidate),
      notes: defaultNotes,
    }),
    'utf8',
  );
  const dryRunFail = spawnSync(process.execPath, [CLI_PATH, 'dry-run', redInputPath], { encoding: 'utf8' });
  assert.equal(dryRunFail.status, 1);
  const dryRunFailOut = JSON.parse(dryRunFail.stdout);
  assert.equal(dryRunFailOut.promoted, false);
  assert.equal(dryRunFailOut.stable_pointer.version, '0.1.17');
});
