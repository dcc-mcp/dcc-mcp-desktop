// Assemble and recheck a complete release using the same staged-file contract.
// The only writer accepted by promoteCandidate is a release metadata PATCH.
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { publicFeedUrl, verifyPublicFeed } from './check-public-updater-feed.mjs';
import { assertFrozenRelease, verifyBetaPromotionPreconditions } from './release-draft.mjs';
import { releaseVersion } from './release-notes.mjs';
import {
  MANUAL_MODULE_ACCEPTANCE_GATE, REQUIRED_E2E_GATES, UPDATER_NATIVE_TARGET, VERIFIED_NATIVE_TARGETS,
  buildBetaOptInPointer, buildFrozenCandidate, compareSemver, evaluateStablePromotion,
  parseSha256Sums, validateE2EReceipts, validateFrozenCandidate,
} from './release-promotion.mjs';
import { verifyAssets } from './verify-release-assets.mjs';

export const repository = 'dcc-mcp/dcc-mcp-desktop';
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const digest = /^[a-f0-9]{64}$/;
const id = /^[1-9]\d*$/;
const read = (dir, name) => readFileSync(join(dir, name));
const downloadUrl = (tag, name) => 'https://github.com/' + repository + '/releases/download/' + tag + '/' + name;

export function checkoutSchema(root = '.') {
  const source = read(root, 'src-tauri/src/app_migration.rs').toString('utf8');
  const disk = Number(source.match(/^pub const CURRENT_DISK_SCHEMA_VERSION: u32 = (\d+);/m)?.[1]);
  if (!Number.isSafeInteger(disk) || disk < 1) throw new Error('Missing checkout migration schema');
  // Never promise an older reader or writer than this checkout supports.
  return { disk_schema_version: disk, min_reader_schema_version: disk, min_writer_schema_version: disk };
}

export function stableSnapshot(release, anonymousBytes) {
  const version = releaseVersion(release.tag_name);
  const files = release.assets.filter(a => a.name === 'latest.json');
  const [file] = files;
  if (release.draft !== false || release.prerelease !== false || !id.test(release.id) ||
      !/^\d+\.\d+\.\d+$/.test(version) || files.length !== 1 || !id.test(file.id) ||
      file.state !== 'uploaded' || file.size !== anonymousBytes.length || !/^sha256:[a-f0-9]{64}$/.test(file.digest)) {
    throw new Error('Invalid latest Stable release or missing manifest digest');
  }
  const receipt = verifyPublicFeed(anonymousBytes, { channel: 'stable', version, sha256: file.digest.slice(7) });
  const schema = JSON.parse(anonymousBytes).disk_schema_version;
  if (schema !== undefined && (!Number.isSafeInteger(schema) || schema < 1)) throw new Error('Invalid Stable disk schema');
  return {
    channel: 'stable', version, tag: release.tag_name, release_id: String(release.id), endpoint: receipt.endpoint,
    manifest_id: String(file.id), manifest_sha256: receipt.sha256, manifest_url: downloadUrl(release.tag_name, file.name),
    ...(schema === undefined ? {} : { schema_compatibility: { disk_schema_version: schema } }),
  };
}

function platformOwners(dir, manifest) {
  const owners = new Map();
  for (const target of VERIFIED_NATIVE_TARGETS) {
    const sums = 'SHA256SUMS-' + target + '.txt';
    const entries = parseSha256Sums(read(dir, sums).toString('utf8'));
    owners.set(sums, target);
    for (const name of entries.keys()) {
      if (owners.has(name)) throw new Error('Duplicate target checksum for ' + name);
      owners.set(name, target);
    }
  }
  // A complete aggregate can still hide a file listed by the wrong runner.
  for (const [platform, entry] of Object.entries(manifest.platforms)) {
    const name = new URL(entry.url).pathname.split('/').pop();
    const expected = UPDATER_NATIVE_TARGET[platform];
    if (owners.get(name) !== expected || owners.get(name + '.sig') !== expected) {
      throw new Error('Updater or signature belongs to the wrong native target: ' + platform);
    }
  }
  for (const [suffix, platform] of [
    ['_x64.dmg', 'darwin-x86_64'], ['_aarch64.dmg', 'darwin-aarch64'], ['_amd64.deb', 'linux-x86_64'],
  ]) {
    const name = [...owners.keys()].find(file => file.endsWith(suffix));
    if (owners.get(name) !== UPDATER_NATIVE_TARGET[platform]) throw new Error('Installer belongs to the wrong native target: ' + suffix);
  }
  return owners;
}

// GitHub has no signature field on release assets. Compare the five detached
// signatures read from disk after verifyAssets has authenticated their bytes.
function verifySignedTargets(candidate, release, dir) {
  const signed = candidate.assets.filter(a => a.target);
  const byName = new Map(release.assets.map(a => [a.name, a]));
  const observed = signed.map(({ name }) => ({
    ...byName.get(name), signature: read(dir, name + '.sig').toString('utf8').trim(),
  }));
  const result = verifyBetaPromotionPreconditions({
    betaRelease: { ...release, assets: observed }, tag: candidate.tag, commit: candidate.source_commit,
    hashes: Object.fromEntries(signed.map(a => [a.name, a.sha256])),
    expectedAssetIds: Object.fromEntries(signed.map(a => [a.name, a.asset_id])),
    expectedSignatures: Object.fromEntries(signed.map(a => [a.name, a.signature])),
  });
  if (!result.eligible) throw new Error(result.reasons.join('; '));
}

function verifyFiles(candidate, dir, hashes) {
  if (candidate.assets.length !== Object.keys(hashes).length) throw new Error('Incomplete candidate file set');
  for (const asset of candidate.assets) {
    if (hashes[asset.name] !== asset.sha256 || statSync(join(dir, asset.name)).size !== asset.size ||
        asset.url !== downloadUrl(candidate.tag, asset.name)) {
      throw new Error('Frozen file differs from verified bytes for ' + asset.name);
    }
  }
  for (const [channel, file] of [['beta', 'latest-beta.json'], ['stable', 'latest.json']]) {
    verifyPublicFeed(read(dir, file), { channel, version: candidate.version, sha256: hashes[file] });
  }
}

export function freezeCandidate({
  dir, release, releasePr = '', version, commit, tag, preparedNotes, notesSha256,
  sidecars, schema, pubkey, provenance, previous, requiresManualAcceptance = false,
}) {
  if (sha256(preparedNotes) !== notesSha256) throw new Error('Prepared notes digest differs from the preparation job');
  const notes = JSON.parse(preparedNotes);
  const beta = JSON.parse(read(dir, 'latest-beta.json'));
  if (notes.schemaVersion !== 1 || !isDeepStrictEqual(notes.source, { channel: 'beta', tag, version, commit }) ||
      beta.notes !== notes.notes || !isDeepStrictEqual(beta.notes_i18n, notes.notes_i18n) ||
      beta.disk_schema_version !== schema.disk_schema_version || typeof requiresManualAcceptance !== 'boolean' ||
      (releasePr !== '' && !id.test(releasePr))) throw new Error('Prepared candidate identity, notes, schema or policy mismatch');
  if (previous?.channel !== 'stable' || !digest.test(previous.manifest_sha256) ||
      compareSemver(version, previous.version) <= 0) throw new Error('Expected an older verified Stable pointer');
  const hashes = verifyAssets(dir, 'latest-beta.json', pubkey);
  const owners = platformOwners(dir, beta);
  const artifacts = release.assets.map(a => ({
    name: a.name, asset_id: a.id, size: a.size, native_target: owners.get(a.name), url: downloadUrl(tag, a.name),
  })).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  const candidate = buildFrozenCandidate({
    channel: 'beta', tag, version, source_commit: commit, artifacts, sha256sums: hashes,
    preparedNotes, updaterManifest: beta, sidecars, provenance, schema_compatibility: schema,
    requires_manual_acceptance: requiresManualAcceptance,
  });
  const { beta_pointer } = buildBetaOptInPointer(candidate, previous, { expectedSidecars: sidecars });
  const record = {
    candidate, release_id: String(release.id), release_pr: releasePr,
    assets_digest: beta_pointer.assets_digest, previous_pointer: structuredClone(previous),
  };
  assertFrozenRelease(record, release, true, true);
  verifyFiles(candidate, dir, hashes);
  verifySignedTargets(candidate, release, dir);
  return record;
}

function assertEvidence(record, evidence) {
  const { candidate, previous_pointer: previous } = record;
  const gates = [...REQUIRED_E2E_GATES];
  if (candidate.requires_manual_acceptance) gates.push(MANUAL_MODULE_ACCEPTANCE_GATE);
  const exactKeys = (value, keys) => isDeepStrictEqual(Object.keys(value ?? {}).sort(), [...keys].sort());
  if (evidence.from_version !== previous.version || !exactKeys(evidence.targetStates, VERIFIED_NATIVE_TARGETS) ||
      !exactKeys(evidence.receipts, gates)) throw new Error('Incomplete installed qualification or incorrect upgrade source');
  for (const target of VERIFIED_NATIVE_TARGETS) {
    if (evidence.targetStates[target] !== 'passed') throw new Error('Required target ' + target + ' is not passed');
  }
  for (const gate of gates) {
    const receipt = evidence.receipts[gate];
    if (receipt?.gate !== gate || !exactKeys(receipt.target_results, VERIFIED_NATIVE_TARGETS) ||
        !exactKeys(receipt.evidence_sha256, VERIFIED_NATIVE_TARGETS) ||
        VERIFIED_NATIVE_TARGETS.some(target => !digest.test(receipt.evidence_sha256[target]))) {
      throw new Error('Missing per-target installed evidence for ' + gate);
    }
    if (gate === MANUAL_MODULE_ACCEPTANCE_GATE &&
        (receipt.isolated !== true || typeof receipt.reviewer !== 'string' || !receipt.reviewer.trim())) {
      throw new Error('Major modules require isolated manual acceptance');
    }
  }
  const checked = validateE2EReceipts(candidate, evidence.receipts);
  if (!checked.valid) throw new Error(checked.errors.join('; '));
}

// The caller downloads public files into a new directory. Never generate a
// manifest, upload an asset or accept an update URL from the event payload.
export function promoteCandidate({ record, evidence, dir, pubkey, sidecars, schema, api, download }) {
  const { candidate, previous_pointer: previous, release_id: releaseId } = record;
  const checked = validateFrozenCandidate(candidate, { allowedChannels: ['beta'], expectedSidecars: sidecars });
  if (!checked.valid) throw new Error(checked.errors.join('; '));
  if (record.assets_digest !== checked.summary.assets_digest ||
      !isDeepStrictEqual(candidate.supported_native_targets, VERIFIED_NATIVE_TARGETS) ||
      !isDeepStrictEqual(candidate.schema_compatibility, schema)) throw new Error('Frozen targets, schema or asset digest changed');
  assertEvidence(record, evidence);
  if (download) download(candidate, dir);
  const hashes = verifyAssets(dir, 'latest-beta.json', pubkey);
  verifyFiles(candidate, dir, hashes);
  const result = evaluateStablePromotion({
    candidate, currentStable: previous, expectedSidecars: sidecars,
    receipts: evidence.receipts, targetStates: evidence.targetStates, manifestBytesOverride: read(dir, 'latest.json'),
  });
  if (!result.promoted) throw new Error(result.reasons.join('; '));
  const beta = verifyPublicFeed(api.readFeed('beta', candidate.version), {
    channel: 'beta', version: candidate.version, sha256: hashes['latest-beta.json'],
  });
  const release = api.find(candidate.tag);
  const recovery = release?.prerelease === false;
  assertFrozenRelease(record, release, false, !recovery);
  if (api.tagCommit(candidate.tag) !== candidate.source_commit) throw new Error('Candidate Git tag moved');
  if (!recovery) {
    verifySignedTargets(candidate, release, dir);
    if (!isDeepStrictEqual(api.stable(), previous)) throw new Error('Stable changed since Beta was frozen');
    // Do not retry an ambiguous write. A later attempt can only reconcile
    // this exact public release or fail without changing any other pointer.
    api.publish(releaseId, { prerelease: false, make_latest: 'true' });
  }
  assertFrozenRelease(record, api.find(candidate.tag), false, false);
  const stable = api.stable();
  const manifest = candidate.assets.find(a => a.name === 'latest.json');
  const matchesCandidate =
    stable.release_id === releaseId &&
    stable.manifest_id === manifest.asset_id &&
    stable.manifest_sha256 === manifest.sha256 &&
    stable.version === candidate.version &&
    stable.tag === candidate.tag &&
    stable.endpoint === publicFeedUrl('stable');
  if (!matchesCandidate) {
    if (recovery && stable.release_id !== releaseId) {
      return {
        reconciled: true,
        promotion_state: 'publication_unconfirmed_pointer_moved',
        anonymous_readback_verified: false,
        beta,
        stable_pointer: null,
        current_stable_pointer: stable,
        previous_pointer: previous,
        assets_digest: record.assets_digest,
        rollback_policy: result.rollback_policy,
        invariants: result.invariants,
      };
    }
    throw new Error('Stable readback mismatch after publication. Reconcile without republishing.');
  }
  return {
    reconciled: recovery,
    promotion_state: recovery ? 'reconciled_confirmed' : 'promoted',
    anonymous_readback_verified: true,
    beta,
    stable_pointer: stable,
    current_stable_pointer: stable,
    previous_pointer: previous,
    assets_digest: record.assets_digest,
    rollback_policy: result.rollback_policy,
    invariants: result.invariants,
  };
}
