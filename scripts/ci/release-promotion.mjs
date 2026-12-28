// Offline frozen-candidate validator and pointer-only Stable promotion simulator.
// Zero network calls, zero rebuilds, zero re-signing, zero mutation of production pointers.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { publicFeedUrl, verifyPublicFeed } from './check-public-updater-feed.mjs';
import { releaseVersion } from './release-notes.mjs';
import { updaterPlatforms, verifySignature } from './verify-release-assets.mjs';

export const FROZEN_MANIFEST_SCHEMA_VERSION = 1;
export const PREVIEW_MAX_RETENTION_DAYS = 90;
export const DEFAULT_SIDECARS_CONFIG_PATH = fileURLToPath(
  new URL('../../config/sidecars.json', import.meta.url),
);

export const VERIFIED_NATIVE_TARGETS = Object.freeze([
  'x86_64-pc-windows-msvc',
  'aarch64-apple-darwin',
  'x86_64-apple-darwin',
  'x86_64-unknown-linux-gnu',
]);

export const UNVERIFIED_ARM64_TARGETS = Object.freeze([
  'aarch64-pc-windows-msvc',
  'aarch64-unknown-linux-gnu',
]);

export const UPDATER_NATIVE_TARGET = Object.freeze({
  'windows-x86_64': 'x86_64-pc-windows-msvc',
  'windows-x86_64-msi': 'x86_64-pc-windows-msvc',
  'darwin-aarch64': 'aarch64-apple-darwin',
  'darwin-x86_64': 'x86_64-apple-darwin',
  'linux-x86_64': 'x86_64-unknown-linux-gnu',
});

export const REQUIRED_UPDATER_TARGETS = Object.freeze(Object.keys(updaterPlatforms));

export const REQUIRED_E2E_GATES = Object.freeze([
  'clean_install',
  'upgrade_and_data_preservation',
  'sidecar_startup_and_health',
  'first_conversation_approval_dcc_receipt',
  'cancel_and_reconnect',
  'channel_isolation',
]);

export const MANUAL_MODULE_ACCEPTANCE_GATE = 'manual_module_acceptance';

const SHA1_RE = /^[a-f0-9]{40}$/;
const SHA256_RE = /^[a-f0-9]{64}$/;
const FINAL_SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const POSITIVE_ID_RE = /^[1-9]\d*$/;
const SAFE_FILENAME_RE = /^[\w.-]+$/;
const REPO_DOWNLOAD_PREFIX = 'dcc-mcp/dcc-mcp-desktop/releases/download';
const REPO_RELEASES_PATH = '/dcc-mcp/dcc-mcp-desktop/releases';

const compareCodePoints = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const clone = (value) => (value === undefined ? undefined : structuredClone(value));

const isPositiveInt = (value) => Number.isSafeInteger(value) && value > 0;
const isPositiveId = (value) =>
  (typeof value === 'string' && POSITIVE_ID_RE.test(value)) || isPositiveInt(value);
const normalizeId = (value) => String(value);

function parseSemverParts(input) {
  const version = releaseVersion(input);
  const withoutBuild = version.split('+', 1)[0];
  const dash = withoutBuild.indexOf('-');
  const core = dash === -1 ? withoutBuild : withoutBuild.slice(0, dash);
  const prerelease = dash === -1 ? [] : withoutBuild.slice(dash + 1).split('.');
  return {
    version,
    core: core.split('.').map(BigInt),
    prerelease,
  };
}

/**
 * Standard SemVer 2.0.0 comparison (build metadata ignored).
 * Returns -1 when a < b, 0 when a == b, 1 when a > b.
 */
export function compareSemver(a, b) {
  const left = parseSemverParts(a);
  const right = parseSemverParts(b);
  for (let i = 0; i < 3; i += 1) {
    if (left.core[i] !== right.core[i]) return left.core[i] < right.core[i] ? -1 : 1;
  }
  if (!left.prerelease.length && !right.prerelease.length) return 0;
  if (!left.prerelease.length) return 1;
  if (!right.prerelease.length) return -1;
  const maxLen = Math.max(left.prerelease.length, right.prerelease.length);
  for (let i = 0; i < maxLen; i += 1) {
    const l = left.prerelease[i];
    const r = right.prerelease[i];
    if (l === undefined) return -1;
    if (r === undefined) return 1;
    if (l === r) continue;
    const lNum = /^\d+$/.test(l);
    const rNum = /^\d+$/.test(r);
    if (lNum && rNum) return BigInt(l) < BigInt(r) ? -1 : 1;
    if (lNum !== rNum) return lNum ? -1 : 1;
    return l < r ? -1 : 1;
  }
  return 0;
}

/**
 * Loads pinned sidecar versions from config/sidecars.json.
 */
export function loadExpectedSidecarVersions(configPath = DEFAULT_SIDECARS_CONFIG_PATH) {
  const config = JSON.parse(readFileSync(configPath, 'utf8'));
  const bins = Array.isArray(config?.binaries) ? config.binaries : [];
  if (!bins.length) throw new Error('Sidecars config contains no binaries');
  const map = {};
  for (const bin of bins) {
    if (typeof bin?.name !== 'string' || !bin.name || typeof bin?.releaseTag !== 'string' || !bin.releaseTag) {
      throw new Error('Malformed sidecar binary entry');
    }
    map[bin.name] = bin.releaseTag;
  }
  return map;
}

/**
 * Computes a deterministic SHA-256 over the immutable asset identity fields.
 * Any change to asset_id, name, sha256, size, signature, target, or url alters this digest.
 */
export function computeAssetsDigest(assets) {
  const canonical = [...assets]
    .map((asset) => ({
      target: asset.target ?? null,
      native_target: asset.native_target ?? null,
      asset_id: normalizeId(asset.asset_id),
      name: asset.name,
      sha256: asset.sha256,
      size: asset.size,
      url: asset.url,
      signature: asset.signature ?? null,
    }))
    .sort((a, b) =>
      compareCodePoints(a.name, b.name) ||
      compareCodePoints(String(a.target ?? ''), String(b.target ?? '')) ||
      compareCodePoints(a.asset_id, b.asset_id),
    );
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

function validateSchemaCompatibility(compat, errors) {
  if (!isRecord(compat)) {
    errors.push('schema_compatibility must be an object');
    return;
  }
  const {
    disk_schema_version: disk,
    min_reader_schema_version: minReader,
    min_writer_schema_version: minWriter,
    min_compatible_app_version: minApp,
    required_features: requiredFeatures,
  } = compat;
  if (!isPositiveInt(disk)) errors.push('schema_compatibility.disk_schema_version must be a positive integer');
  if (!isPositiveInt(minReader)) errors.push('schema_compatibility.min_reader_schema_version must be a positive integer');
  if (!isPositiveInt(minWriter)) errors.push('schema_compatibility.min_writer_schema_version must be a positive integer');
  if (isPositiveInt(disk) && isPositiveInt(minReader) && isPositiveInt(minWriter)) {
    if (minReader > minWriter || minWriter > disk) {
      errors.push('schema_compatibility must satisfy min_reader <= min_writer <= disk_schema_version');
    }
  }
  if (minApp !== undefined) {
    try {
      releaseVersion(minApp);
    } catch {
      errors.push('schema_compatibility.min_compatible_app_version must be a valid SemVer');
    }
  }
  if (requiredFeatures !== undefined) {
    if (!Array.isArray(requiredFeatures) || requiredFeatures.some((f) => typeof f !== 'string' || !f.trim())) {
      errors.push('schema_compatibility.required_features must be an array of non-empty strings');
    }
  }
}

function safeVerifySignature(bytes, signature, pubkey) {
  try {
    return verifySignature(bytes, signature, pubkey);
  } catch {
    return false;
  }
}

/**
 * Evaluates ADR 0010 data compatibility mode for a running binary opening targetState.
 * Never blocks solely on last_app_version when schema and capability floors are compatible.
 */
export function evaluateDataCompatibility({
  runningVersion,
  runningSchemaVersion,
  targetState,
  knownFeatures = [],
}) {
  const version = releaseVersion(runningVersion);
  if (!Number.isInteger(runningSchemaVersion) || runningSchemaVersion < 1) {
    throw new Error('runningSchemaVersion must be a positive integer');
  }
  if (!isRecord(targetState)) {
    return { mode: 'blocked', reason: 'invalid_state', allow_writes: false, required_version: null };
  }
  if (targetState.corrupt === true || !isPositiveInt(targetState.schema_version)) {
    return { mode: 'blocked', reason: 'invalid_state', allow_writes: false, required_version: null };
  }
  const hasPendingCheckpoint =
    targetState.pending_migration === true ||
    Boolean(targetState.pending_app_version) ||
    Boolean(targetState.pending_cuemesh_home) ||
    Boolean(targetState.pending_backup_digest) ||
    Boolean(targetState.migration_id) ||
    Boolean(targetState.pending_owner) ||
    Boolean(targetState.pending_id) ||
    Boolean(targetState.checkpoint_schema);
  if (hasPendingCheckpoint) {
    return {
      mode: 'blocked',
      reason: 'pending_migration',
      allow_writes: false,
      required_version: targetState.pending_app_version ?? null,
    };
  }
  const minApp = targetState.min_compatible_app_version;
  if (minApp !== undefined && minApp !== null) {
    if (compareSemver(version, minApp) < 0) {
      return {
        mode: 'blocked',
        reason: 'min_compatible_app_version',
        allow_writes: false,
        required_version: minApp,
      };
    }
  }
  const stateSchema = targetState.schema_version;
  const minReader = targetState.min_reader_schema_version;
  const minWriter = targetState.min_writer_schema_version;
  if (
    (minReader !== undefined && minReader !== null && !isPositiveInt(minReader)) ||
    (minWriter !== undefined && minWriter !== null && !isPositiveInt(minWriter))
  ) {
    return { mode: 'blocked', reason: 'invalid_state', allow_writes: false, required_version: null };
  }

  if (isPositiveInt(minReader) && runningSchemaVersion < minReader) {
    return {
      mode: 'blocked',
      reason: 'min_reader_schema_version',
      allow_writes: false,
      required_version: null,
      required_schema_version: minReader,
    };
  }
  if (stateSchema > runningSchemaVersion && !isPositiveInt(minReader)) {
    return {
      mode: 'blocked',
      reason: 'unknown_future_schema',
      allow_writes: false,
      required_version: null,
      required_schema_version: stateSchema,
    };
  }

  const known = new Set(knownFeatures);
  const requiredFeatures = Array.isArray(targetState.required_features) ? targetState.required_features : [];
  const unknownFeatures = requiredFeatures.filter((feature) => !known.has(feature));
  if (unknownFeatures.length > 0) {
    return {
      mode: 'read_only',
      reason: 'unknown_required_features',
      allow_writes: false,
      unknown_features: unknownFeatures,
      required_version: null,
    };
  }
  // When a newer schema omits min_writer_schema_version, tighten to stateSchema (read-only).
  const effectiveMinWriter = isPositiveInt(minWriter)
    ? minWriter
    : (stateSchema > runningSchemaVersion ? stateSchema : null);
  if (effectiveMinWriter !== null && runningSchemaVersion < effectiveMinWriter) {
    return {
      mode: 'read_only',
      reason: 'min_writer_schema_version',
      allow_writes: false,
      required_version: null,
      required_schema_version: effectiveMinWriter,
    };
  }

  return {
    mode: 'compatible',
    reason: 'schema_compatible',
    allow_writes: true,
    required_version: null,
  };
}

/**
 * Validates a frozen Preview or Beta candidate manifest without mutating it.
 */
export function validateFrozenCandidate(candidate, options = {}) {
  const {
    expectedSidecars = loadExpectedSidecarVersions(),
    pubkey,
    artifactBytesByName,
    requireAllUpdaterTargets = true,
    allowedChannels = ['preview', 'beta'],
    allowUnverifiedArm64 = false,
  } = options;

  const errors = [];
  if (pubkey !== undefined && !artifactBytesByName) {
    errors.push('artifactBytesByName is required when pubkey is provided for signature verification');
  }
  if (!isRecord(candidate)) {
    return { valid: false, errors: ['Candidate manifest must be an object'], summary: null };
  }
  if (candidate.schemaVersion !== FROZEN_MANIFEST_SCHEMA_VERSION) {
    errors.push(`schemaVersion must be ${FROZEN_MANIFEST_SCHEMA_VERSION}`);
  }
  const channel = candidate.channel;
  if (!allowedChannels.includes(channel)) {
    errors.push(`channel must be one of: ${allowedChannels.join(', ')}`);
  }

  let canonicalVersion = null;
  if (typeof candidate.version !== 'string') {
    errors.push('version must be a string');
  } else {
    try {
      canonicalVersion = releaseVersion(candidate.version);
      if (canonicalVersion !== candidate.version) {
        errors.push('version must be canonical SemVer without leading v');
      } else if (channel === 'beta' && !FINAL_SEMVER_RE.test(canonicalVersion)) {
        errors.push('beta candidate must use a final X.Y.Z SemVer without prerelease/build suffix');
      }
    } catch {
      errors.push('version must be valid SemVer');
    }
  }

  if (typeof candidate.tag !== 'string' || !candidate.tag.trim()) {
    errors.push('tag must be a non-empty string');
  } else if (channel === 'preview') {
    if (['nightly', 'latest'].includes(candidate.tag) || candidate.tag.startsWith('v')) {
      errors.push('preview tag must be an isolated revision tag, not nightly, latest, or a v* release tag');
    }
    if (candidate.access_scope !== 'team-private') {
      errors.push('preview candidate must declare access_scope "team-private"');
    }
    if (!isPositiveInt(candidate.retention_days) || candidate.retention_days > PREVIEW_MAX_RETENTION_DAYS) {
      errors.push(`preview candidate must declare bounded retention_days (1..${PREVIEW_MAX_RETENTION_DAYS})`);
    }
    if (candidate.public_feed_url !== undefined) {
      errors.push('preview candidate must not declare a public_feed_url');
    }
  } else if (channel === 'beta') {
    if (canonicalVersion && candidate.tag !== `v${canonicalVersion}`) {
      errors.push(`beta tag must match v${canonicalVersion}`);
    }
    if (candidate.access_scope !== 'public-opt-in') {
      errors.push('beta candidate must declare access_scope "public-opt-in"');
    }
  }

  if (typeof candidate.source_commit !== 'string' || !SHA1_RE.test(candidate.source_commit)) {
    errors.push('source_commit must be a 40-character lowercase hex SHA');
  }
  if (typeof candidate.prepared_notes_sha256 !== 'string' || !SHA256_RE.test(candidate.prepared_notes_sha256)) {
    errors.push('prepared_notes_sha256 must be a 64-character lowercase hex SHA-256');
  }

  const prov = candidate.provenance;
  if (!isRecord(prov)) {
    errors.push('provenance must be an object');
  } else {
    if (typeof prov.workflow !== 'string' || !prov.workflow.trim()) errors.push('provenance.workflow is required');
    if (!isPositiveId(prov.run_id)) errors.push('provenance.run_id must be a positive integer ID');
    if (typeof prov.builder_ref !== 'string' || !prov.builder_ref.trim()) errors.push('provenance.builder_ref is required');
    if (typeof prov.built_at !== 'string' || Number.isNaN(Date.parse(prov.built_at))) {
      errors.push('provenance.built_at must be a valid ISO timestamp');
    }
  }

  const nativeTargets = candidate.supported_native_targets;
  if (!Array.isArray(nativeTargets) || !nativeTargets.length) {
    errors.push('supported_native_targets must be a non-empty array');
  } else {
    const uniqueTargets = new Set(nativeTargets);
    if (uniqueTargets.size !== nativeTargets.length) errors.push('supported_native_targets contains duplicates');
    if (!allowUnverifiedArm64) {
      for (const armTarget of UNVERIFIED_ARM64_TARGETS) {
        if (uniqueTargets.has(armTarget)) {
          errors.push(`Unverified ARM64 target cannot be advertised as supported: ${armTarget}`);
        }
      }
    }
    for (const reqTarget of VERIFIED_NATIVE_TARGETS) {
      if (!uniqueTargets.has(reqTarget)) {
        errors.push(`Missing verified native target: ${reqTarget}`);
      }
    }
  }

  if (expectedSidecars) {
    const sidecars = candidate.sidecar_versions;
    if (!isRecord(sidecars)) {
      errors.push('sidecar_versions must be an object');
    } else {
      const expectedKeys = Object.keys(expectedSidecars).sort();
      const actualKeys = Object.keys(sidecars).sort();
      if (expectedKeys.join(',') !== actualKeys.join(',')) {
        errors.push('sidecar_versions keys do not match config/sidecars.json');
      }
      for (const key of expectedKeys) {
        if (sidecars[key] !== expectedSidecars[key]) {
          errors.push(`sidecar_versions.${key} mismatch (expected ${expectedSidecars[key]}, got ${sidecars[key]})`);
        }
      }
    }
  }

  validateSchemaCompatibility(candidate.schema_compatibility, errors);

  const assets = candidate.assets;
  const assetIds = new Set();
  const assetNames = new Set();
  const updaterTargets = new Set();
  if (!Array.isArray(assets) || !assets.length) {
    errors.push('assets must be a non-empty array');
  } else {
    for (const asset of assets) {
      if (!isRecord(asset)) {
        errors.push('Each asset entry must be an object');
        continue;
      }
      if (!isPositiveId(asset.asset_id)) {
        errors.push(`Asset ${asset.name ?? '<unknown>'} has invalid asset_id`);
      } else {
        const id = normalizeId(asset.asset_id);
        if (assetIds.has(id)) errors.push(`Duplicate asset_id: ${id}`);
        assetIds.add(id);
      }
      if (typeof asset.name !== 'string' || !SAFE_FILENAME_RE.test(asset.name)) {
        errors.push(`Invalid asset filename: ${String(asset.name)}`);
        continue;
      }
      if (assetNames.has(asset.name)) errors.push(`Duplicate asset name: ${asset.name}`);
      assetNames.add(asset.name);

      if (typeof asset.sha256 !== 'string' || !SHA256_RE.test(asset.sha256)) {
        errors.push(`Asset ${asset.name} has invalid or missing sha256 digest`);
      }
      if (!isPositiveInt(asset.size)) {
        errors.push(`Asset ${asset.name} has invalid byte size`);
      }

      if (typeof asset.url !== 'string' || !asset.url.trim()) {
        errors.push(`Asset ${asset.name} is missing url`);
      } else {
        let parsed;
        try {
          parsed = new URL(asset.url);
        } catch {
          errors.push(`Asset ${asset.name} has malformed url`);
        }
        if (parsed) {
          if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.search || parsed.hash) {
            errors.push(`Asset ${asset.name} url must be clean HTTPS without credentials, query, or fragment`);
          }
          const parts = parsed.pathname.split('/');
          if (channel === 'beta') {
            if (
              parsed.origin !== 'https://github.com' ||
              parts.length !== 7 ||
              parts.slice(1, 5).join('/') !== REPO_DOWNLOAD_PREFIX ||
              parts[5] !== candidate.tag ||
              parts[6] !== asset.name
            ) {
              errors.push(`Beta asset ${asset.name} url must match github.com/${REPO_DOWNLOAD_PREFIX}/${candidate.tag}/${asset.name}`);
            }
          } else if (channel === 'preview') {
            const normalizedPath = parsed.pathname.toLowerCase();
            if (
              parsed.origin.toLowerCase() === 'https://github.com' &&
              (normalizedPath === REPO_RELEASES_PATH || normalizedPath.startsWith(`${REPO_RELEASES_PATH}/`))
            ) {
              errors.push(`Preview asset ${asset.name} must not use public GitHub release URL`);
            }
          }
        }
      }

      if (asset.target !== undefined) {
        if (!Object.hasOwn(updaterPlatforms, asset.target)) {
          errors.push(`Unknown updater target: ${asset.target}`);
        } else {
          if (updaterTargets.has(asset.target)) errors.push(`Duplicate updater target: ${asset.target}`);
          updaterTargets.add(asset.target);
          if (!updaterPlatforms[asset.target].test(asset.name)) {
            errors.push(`Asset ${asset.name} does not match expected naming pattern for ${asset.target}`);
          }
          const expectedNativeTarget = UPDATER_NATIVE_TARGET[asset.target];
          if (asset.native_target !== undefined && asset.native_target !== expectedNativeTarget) {
            errors.push(
              `Asset ${asset.name} native_target mismatch for ${asset.target} (expected ${expectedNativeTarget}, got ${String(asset.native_target)})`,
            );
          }
          if (typeof asset.signature !== 'string' || !asset.signature.trim()) {
            errors.push(`Missing updater signature for ${asset.target}`);
          }
        }
      }
      if (asset.native_target !== undefined && Array.isArray(nativeTargets) && !nativeTargets.includes(asset.native_target)) {
        errors.push(`Asset ${asset.name} declares native_target ${String(asset.native_target)} not in supported_native_targets`);
      }

      if (artifactBytesByName) {
        const bytes = artifactBytesByName instanceof Map
          ? artifactBytesByName.get(asset.name)
          : artifactBytesByName[asset.name];
        if (!bytes || !(bytes instanceof Uint8Array) || !bytes.length) {
          errors.push(`Missing artifact bytes for offline verification: ${asset.name}`);
        } else {
          if (bytes.length !== asset.size) {
            errors.push(`Byte size mismatch for ${asset.name} (expected ${asset.size}, got ${bytes.length})`);
          }
          const actualDigest = createHash('sha256').update(bytes).digest('hex');
          if (actualDigest !== asset.sha256) {
            errors.push(`SHA-256 digest mismatch for ${asset.name} (expected ${asset.sha256}, got ${actualDigest})`);
          }
          if (asset.target !== undefined && pubkey && !safeVerifySignature(bytes, asset.signature, pubkey)) {
            errors.push(`Invalid Minisign signature for ${asset.target} (${asset.name})`);
          }
        }
      }
    }
  }

  if (requireAllUpdaterTargets) {
    for (const target of REQUIRED_UPDATER_TARGETS) {
      if (!updaterTargets.has(target)) errors.push(`Missing required updater target: ${target}`);
    }
  }

  const assetsDigest = Array.isArray(assets) && assets.every(isRecord) && assets.every((a) => isPositiveId(a.asset_id) && typeof a.name === 'string')
    ? computeAssetsDigest(assets)
    : null;

  return {
    valid: errors.length === 0,
    errors,
    summary: errors.length === 0
      ? {
          channel,
          version: canonicalVersion,
          tag: candidate.tag,
          source_commit: candidate.source_commit,
          asset_ids: [...assetIds].sort((a, b) => Number(a) - Number(b)),
          assets_digest: assetsDigest,
          supported_native_targets: [...nativeTargets],
          access_scope: candidate.access_scope,
          ...(candidate.retention_days !== undefined ? { retention_days: candidate.retention_days } : {}),
        }
      : null,
  };
}

/**
 * Validates that installed-candidate E2E receipts pass and are strictly bound
 * to the exact frozen candidate commit, version, asset digest, and native targets.
 */
export function validateE2EReceipts(candidate, receipts) {
  const errors = [];
  if (!Array.isArray(candidate?.assets) || !candidate.assets.length) {
    return { valid: false, errors: ['Candidate has no assets to bind receipts against'] };
  }
  const expectedAssetsDigest = computeAssetsDigest(candidate.assets);
  const expectedAssetIds = new Set(candidate.assets.map((a) => normalizeId(a.asset_id)));
  const requiredTargets = Array.isArray(candidate.supported_native_targets) && candidate.supported_native_targets.length
    ? candidate.supported_native_targets
    : [...VERIFIED_NATIVE_TARGETS];

  const byGate = new Map();
  if (Array.isArray(receipts)) {
    for (const receipt of receipts) {
      if (isRecord(receipt) && typeof receipt.gate === 'string') {
        if (byGate.has(receipt.gate)) errors.push(`Duplicate E2E receipt for gate: ${receipt.gate}`);
        byGate.set(receipt.gate, receipt);
      }
    }
  } else if (isRecord(receipts)) {
    for (const [gate, receipt] of Object.entries(receipts)) {
      byGate.set(gate, receipt);
    }
  } else {
    return { valid: false, errors: ['E2E receipts must be an array or gate-keyed object'] };
  }

  const requiredGates = [...REQUIRED_E2E_GATES];
  if (candidate.requires_manual_acceptance === true) requiredGates.push(MANUAL_MODULE_ACCEPTANCE_GATE);

  for (const gate of requiredGates) {
    const receipt = byGate.get(gate);
    if (!isRecord(receipt)) {
      errors.push(`Missing required E2E receipt: ${gate}`);
      continue;
    }
    if (receipt.status !== 'passed') {
      errors.push(`E2E receipt ${gate} is not passed (status: ${String(receipt.status)})`);
    }
    if (receipt.source_commit !== candidate.source_commit) {
      errors.push(`E2E receipt ${gate} source_commit does not match frozen candidate`);
    }
    if (receipt.version !== candidate.version) {
      errors.push(`E2E receipt ${gate} version does not match frozen candidate`);
    }
    if (receipt.assets_digest !== expectedAssetsDigest) {
      errors.push(`E2E receipt ${gate} assets_digest does not match frozen candidate`);
    }
    if (Array.isArray(receipt.asset_ids)) {
      const actualIds = new Set(receipt.asset_ids.map(normalizeId));
      if (actualIds.size !== receipt.asset_ids.length || actualIds.size !== expectedAssetIds.size ||
          [...expectedAssetIds].some((id) => !actualIds.has(id))) {
        errors.push(`E2E receipt ${gate} asset_ids do not match frozen candidate`);
      }
    } else {
      errors.push(`E2E receipt ${gate} must declare asset_ids bound to the frozen candidate`);
    }
    if (isRecord(receipt.target_results)) {
      for (const target of requiredTargets) {
        if (receipt.target_results[target] !== 'passed') {
          errors.push(`E2E receipt ${gate} target ${target} is not passed (${String(receipt.target_results[target])})`);
        }
      }
    } else if (Array.isArray(receipt.targets)) {
      const covered = new Set(receipt.targets);
      for (const target of requiredTargets) {
        if (!covered.has(target)) errors.push(`E2E receipt ${gate} is missing target coverage for ${target}`);
      }
    } else {
      errors.push(`E2E receipt ${gate} must declare target_results or targets`);
    }
  }

  return { valid: errors.length === 0, errors };
}

const ISO_TIMESTAMP_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/;

export function parseStrictIsoTimestamp(value) {
  if (typeof value !== 'string') return NaN;
  const match = ISO_TIMESTAMP_RE.exec(value);
  if (!match) return NaN;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    return NaN;
  }
  const probe = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (
    probe.getUTCFullYear() !== year
    || probe.getUTCMonth() !== month - 1
    || probe.getUTCDate() !== day
  ) {
    return NaN;
  }
  const tz = match[8];
  if (tz !== 'Z') {
    const tzHour = Number(tz.slice(1, 3));
    const tzMinute = Number(tz.slice(4, 6));
    if (tzHour > 23 || tzMinute > 59) return NaN;
  }
  return Date.parse(value);
}

/**
 * Validates the team-private Preview access contract (auth policy, review binding,
 * bounded retention, and HTTP status simulation).
 */
export function validatePreviewAccessPolicy(candidate, options = {}) {
  const errors = [];
  const {
    simulatedStatus,
    now,
  } = options;

  if (!isRecord(candidate)) {
    return { valid: false, errors: ['Preview candidate must be an object'] };
  }
  if (candidate.access_scope !== 'team-private') {
    errors.push('preview candidate must declare access_scope "team-private"');
  }
  if (candidate.public_feed_url !== undefined) {
    errors.push('preview candidate must not declare a public_feed_url');
  }
  if (candidate.fallback_channel !== undefined || candidate.public_fallback !== undefined) {
    errors.push('preview candidate must not fall back to a public release or nightly channel');
  }
  if (!isPositiveInt(candidate.retention_days) || candidate.retention_days > PREVIEW_MAX_RETENTION_DAYS) {
    errors.push(`preview candidate must declare bounded retention_days (1..${PREVIEW_MAX_RETENTION_DAYS})`);
  }
  if (candidate.expires_at === undefined) {
    errors.push('preview candidate must declare expires_at');
  } else {
    const expiresMs = parseStrictIsoTimestamp(candidate.expires_at);
    const nowMs = now !== undefined ? parseStrictIsoTimestamp(now) : Date.now();
    if (Number.isNaN(nowMs)) {
      errors.push('preview validation now timestamp must be a valid ISO timestamp');
    } else if (Number.isNaN(expiresMs)) {
      errors.push('preview candidate expires_at must be a valid ISO timestamp');
    } else if (expiresMs <= nowMs) {
      errors.push('preview candidate retention has expired');
    } else if (isPositiveInt(candidate.retention_days)) {
      const maxWindowDays = Math.min(candidate.retention_days, PREVIEW_MAX_RETENTION_DAYS);
      if (expiresMs > nowMs + maxWindowDays * 24 * 60 * 60 * 1000) {
        errors.push(`preview candidate expires_at exceeds retention_days window (${maxWindowDays} days)`);
      }
    }
  }

  // Review metadata binding: source_commit must be explicitly reviewed and approved.
  const review = candidate.review;
  if (review !== undefined) {
    if (!isRecord(review)) {
      errors.push('preview candidate review metadata must be an object');
    } else {
      if (review.status !== 'approved') {
        errors.push(`preview candidate review status must be "approved" (got ${String(review.status)})`);
      }
      if (typeof review.reviewer !== 'string' || !review.reviewer.trim()) {
        errors.push('preview candidate review.reviewer is required');
      }
      if (typeof review.reviewed_commit !== 'string' || !SHA1_RE.test(review.reviewed_commit)) {
        errors.push('preview candidate review.reviewed_commit must be a 40-character lowercase hex SHA');
      } else if (review.reviewed_commit !== candidate.source_commit) {
        errors.push('preview candidate review.reviewed_commit does not match source_commit');
      }
      if (typeof review.approved_at !== 'string' || Number.isNaN(parseStrictIsoTimestamp(review.approved_at))) {
        errors.push('preview candidate review.approved_at must be a valid ISO timestamp');
      }
    }
  } else {
    errors.push('preview candidate requires explicit review metadata binding source_commit');
  }

  // Explicit non-public auth policy descriptor.
  const authPolicy = candidate.auth_policy;
  if (authPolicy !== undefined) {
    if (!isRecord(authPolicy)) {
      errors.push('preview candidate auth_policy must be an object');
    } else {
      if (authPolicy.allow_anonymous !== false) {
        errors.push('preview candidate auth_policy.allow_anonymous must be false');
      }
      const scheme = typeof authPolicy.scheme === 'string' ? authPolicy.scheme.trim().toLowerCase() : '';
      if (!scheme || ['none', 'public', 'anonymous'].includes(scheme)) {
        errors.push('preview candidate auth_policy.scheme must declare a non-public auth mechanism');
      }
    }
  } else {
    errors.push('preview candidate requires an explicit non-public auth_policy descriptor');
  }

  // Anonymous access probe simulation: required; only 401/403 are accepted; 200 is a leak.
  if (simulatedStatus === undefined) {
    errors.push('preview anonymous probe result (simulatedStatus) is required (expected 401 or 403)');
  } else if (simulatedStatus === 200 || (simulatedStatus >= 200 && simulatedStatus < 300)) {
    errors.push(`preview anonymous probe returned public status ${simulatedStatus} (expected 401 or 403)`);
  } else if (simulatedStatus !== 401 && simulatedStatus !== 403) {
    errors.push(`preview anonymous probe returned unexpected status ${simulatedStatus} (expected 401 or 403)`);
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}

/**
 * Parses a SHA256SUMS.txt file into a Map<filename, lowercaseHexSha256>.
 */
export function parseSha256Sums(content) {
  if (typeof content !== 'string' || !content.trim()) {
    throw new Error('SHA256SUMS content must be a non-empty string');
  }
  const map = new Map();
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = line.match(/^([a-fA-F0-9]{64})\s+\*?(.+)$/);
    if (!match) throw new Error(`Malformed SHA256SUMS line: ${line}`);
    const digest = match[1].toLowerCase();
    const name = match[2].trim();
    if (map.has(name)) throw new Error(`Duplicate SHA256SUMS entry for ${name}`);
    map.set(name, digest);
  }
  return map;
}

/**
 * Pure offline builder that assembles a Slice 1 FROZEN_MANIFEST_SCHEMA_VERSION = 1
 * candidate from local/injected inputs with zero network, rebuild, or re-sign steps.
 */
export function buildFrozenCandidate({
  channel,
  tag,
  version,
  source_commit,
  artifacts,
  sha256sums,
  preparedNotes,
  updaterManifest,
  sidecars,
  provenance,
  schema_compatibility,
  supported_native_targets = [...VERIFIED_NATIVE_TARGETS],
  access_scope,
  retention_days,
  expires_at,
  review,
  auth_policy,
  requires_manual_acceptance = false,
}) {
  if (!['preview', 'beta'].includes(channel)) {
    throw new Error(`buildFrozenCandidate expects channel "preview" or "beta" (got ${String(channel)})`);
  }
  const sumsMap = typeof sha256sums === 'string'
    ? parseSha256Sums(sha256sums)
    : sha256sums instanceof Map
      ? sha256sums
      : isRecord(sha256sums)
        ? new Map(Object.entries(sha256sums).map(([k, v]) => [k, String(v).toLowerCase()]))
        : null;
  if (!sumsMap || sumsMap.size === 0) {
    throw new Error('buildFrozenCandidate requires non-empty sha256sums');
  }

  if (preparedNotes === undefined || preparedNotes === null || (typeof preparedNotes === 'string' && !preparedNotes.trim())) {
    throw new Error('buildFrozenCandidate requires preparedNotes');
  }
  const preparedObj = typeof preparedNotes === 'string' ? JSON.parse(preparedNotes) : preparedNotes;
  if (!isRecord(preparedObj)) {
    throw new Error('buildFrozenCandidate requires preparedNotes to be an object or JSON object string');
  }
  const preparedBytes = typeof preparedNotes === 'string'
    ? Buffer.from(preparedNotes, 'utf8')
    : Buffer.from(`${JSON.stringify(preparedObj, null, 2)}\n`, 'utf8');
  const prepared_notes_sha256 = createHash('sha256').update(preparedBytes).digest('hex');

  const resolvedVersion = version ?? preparedObj?.source?.version ?? updaterManifest?.version;
  const resolvedTag = tag ?? preparedObj?.source?.tag;
  const resolvedCommit = source_commit ?? preparedObj?.source?.commit;

  if (preparedObj?.source !== undefined) {
    if (!isRecord(preparedObj.source)) {
      throw new Error('buildFrozenCandidate preparedNotes.source must be an object');
    }
    if (preparedObj.source.channel !== undefined && preparedObj.source.channel !== channel) {
      throw new Error(`preparedNotes.source.channel mismatch (expected ${channel}, got ${String(preparedObj.source.channel)})`);
    }
    if (preparedObj.source.tag !== undefined && preparedObj.source.tag !== resolvedTag) {
      throw new Error(`preparedNotes.source.tag mismatch (expected ${String(resolvedTag)}, got ${String(preparedObj.source.tag)})`);
    }
    if (preparedObj.source.version !== undefined && preparedObj.source.version !== resolvedVersion) {
      throw new Error(`preparedNotes.source.version mismatch (expected ${String(resolvedVersion)}, got ${String(preparedObj.source.version)})`);
    }
    if (preparedObj.source.commit !== undefined && preparedObj.source.commit !== resolvedCommit) {
      throw new Error(`preparedNotes.source.commit mismatch (expected ${String(resolvedCommit)}, got ${String(preparedObj.source.commit)})`);
    }
  }
  if (updaterManifest !== undefined) {
    if (!isRecord(updaterManifest)) {
      throw new Error('buildFrozenCandidate updaterManifest must be an object');
    }
    if (updaterManifest.channel !== undefined && updaterManifest.channel !== channel) {
      throw new Error(`updaterManifest.channel mismatch (expected ${channel}, got ${String(updaterManifest.channel)})`);
    }
    if (updaterManifest.tag !== undefined && updaterManifest.tag !== resolvedTag) {
      throw new Error(`updaterManifest.tag mismatch (expected ${String(resolvedTag)}, got ${String(updaterManifest.tag)})`);
    }
    if (updaterManifest.version !== undefined && updaterManifest.version !== resolvedVersion) {
      throw new Error(`updaterManifest.version mismatch (expected ${String(resolvedVersion)}, got ${String(updaterManifest.version)})`);
    }
    if (updaterManifest.commit !== undefined && updaterManifest.commit !== resolvedCommit) {
      throw new Error(`updaterManifest.commit mismatch (expected ${String(resolvedCommit)}, got ${String(updaterManifest.commit)})`);
    }
  }

  const sidecarVersions = (() => {
    if (!sidecars) return loadExpectedSidecarVersions();
    if (Array.isArray(sidecars.binaries)) {
      const map = {};
      for (const bin of sidecars.binaries) {
        map[bin.name] = bin.releaseTag;
      }
      return map;
    }
    if (isRecord(sidecars)) return clone(sidecars);
    throw new Error('buildFrozenCandidate received invalid sidecars config');
  })();

  const platforms = updaterManifest?.platforms ?? {};
  const urlToTarget = new Map();
  for (const [target, entry] of Object.entries(platforms)) {
    if (entry?.url) urlToTarget.set(entry.url, { target, signature: entry.signature });
  }

  if (!Array.isArray(artifacts) || !artifacts.length) {
    throw new Error('buildFrozenCandidate requires a non-empty artifacts array');
  }

  const builtAssets = artifacts.map((artifact) => {
    const expectedSha = sumsMap.get(artifact.name);
    if (!expectedSha) {
      throw new Error(`Missing SHA-256 checksum in SHA256SUMS for ${artifact.name}`);
    }
    const sha256 = artifact.sha256 ? artifact.sha256.toLowerCase() : expectedSha;
    if (sha256 !== expectedSha) {
      throw new Error(`SHA-256 mismatch for ${artifact.name} between artifact and SHA256SUMS`);
    }
    const manifestEntry = urlToTarget.get(artifact.url);
    const target = artifact.target ?? manifestEntry?.target;
    if (artifact.signature !== undefined && manifestEntry?.signature !== undefined && artifact.signature !== manifestEntry.signature) {
      throw new Error(`Signature mismatch for ${artifact.name} between artifact and updater manifest`);
    }
    const signature = artifact.signature ?? manifestEntry?.signature;
    const native_target = artifact.native_target ?? (target ? UPDATER_NATIVE_TARGET[target] : undefined);
    return {
      asset_id: normalizeId(artifact.asset_id),
      name: artifact.name,
      sha256,
      size: artifact.size,
      url: artifact.url,
      ...(target !== undefined ? { target } : {}),
      ...(native_target !== undefined ? { native_target } : {}),
      ...(signature !== undefined ? { signature } : {}),
    };
  });

  if (updaterManifest !== undefined) {
    for (const [target, entry] of Object.entries(platforms)) {
      const matched = builtAssets.find((asset) =>
        asset.target === target && asset.url === entry?.url && asset.signature === entry?.signature,
      );
      if (!matched) {
        throw new Error(`updaterManifest.platforms.${target} has no matching artifact with identical url and signature`);
      }
    }
    for (const asset of builtAssets) {
      if (asset.target !== undefined && !Object.hasOwn(platforms, asset.target)) {
        throw new Error(`Artifact ${asset.name} declares target ${asset.target} missing from updaterManifest.platforms`);
      }
      if (asset.target !== undefined && builtAssets.filter((other) => other.target === asset.target).length > 1) {
        throw new Error(`Multiple artifacts declare updater target ${asset.target}`);
      }
    }
  }

  const resolvedScope = access_scope ?? (channel === 'preview' ? 'team-private' : 'public-opt-in');

  return {
    schemaVersion: FROZEN_MANIFEST_SCHEMA_VERSION,
    channel,
    version: resolvedVersion,
    tag: resolvedTag,
    source_commit: resolvedCommit,
    access_scope: resolvedScope,
    ...(retention_days !== undefined ? { retention_days } : {}),
    ...(expires_at !== undefined ? { expires_at } : {}),
    ...(review !== undefined ? { review: clone(review) } : {}),
    ...(auth_policy !== undefined ? { auth_policy: clone(auth_policy) } : {}),
    prepared_notes_sha256,
    provenance: clone(provenance),
    supported_native_targets: [...supported_native_targets],
    sidecar_versions: sidecarVersions,
    schema_compatibility: clone(schema_compatibility),
    requires_manual_acceptance: Boolean(requires_manual_acceptance),
    assets: builtAssets,
  };
}

/**
 * Verifies Preview remains team-private, retention-bounded, non-anonymous,
 * and absent from all public updater feeds.
 */
export function verifyPreviewIsolation(candidate, { anonymousAccessible, simulatedStatus, publicFeeds = {}, now, ...validateOptions } = {}) {
  const checked = validateFrozenCandidate(candidate, {
    ...validateOptions,
    allowedChannels: ['preview'],
    requireAllUpdaterTargets: false,
  });
  const accessCheck = validatePreviewAccessPolicy(candidate, {
    simulatedStatus,
    now,
  });
  const errors = [...checked.errors, ...accessCheck.errors.filter((e) => !checked.errors.includes(e))];
  if (anonymousAccessible !== false) {
    errors.push('Preview channel must not be anonymously accessible');
  }
  const previewIds = new Set((candidate?.assets ?? []).map((a) => normalizeId(a.asset_id)));
  const previewDigests = new Set((candidate?.assets ?? []).map((a) => a.sha256));
  const previewUrls = new Set((candidate?.assets ?? []).map((a) => a.url));

  for (const [feedName, feed] of Object.entries(publicFeeds)) {
    if (!feed) continue;
    const raw = typeof feed === 'string' ? feed : JSON.stringify(feed);
    if (candidate?.tag && raw.includes(candidate.tag)) {
      errors.push(`Preview tag leaked into public feed: ${feedName}`);
    }
    if (candidate?.source_commit && raw.includes(candidate.source_commit)) {
      errors.push(`Preview source_commit leaked into public feed: ${feedName}`);
    }
    for (const url of previewUrls) {
      if (url && raw.includes(url)) errors.push(`Preview asset URL leaked into public feed: ${feedName}`);
    }
    for (const digest of previewDigests) {
      if (digest && raw.includes(digest)) errors.push(`Preview asset digest leaked into public feed: ${feedName}`);
    }
    for (const assetId of previewIds) {
      if (Array.isArray(feed?.asset_ids) && feed.asset_ids.map(normalizeId).includes(assetId)) {
        errors.push(`Preview asset_id leaked into public feed: ${feedName}`);
      }
    }
  }

  return {
    isolated: errors.length === 0,
    errors,
    access_scope: candidate?.access_scope ?? null,
    retention_days: candidate?.retention_days ?? null,
    anonymous_accessible: anonymousAccessible,
  };
}

/**
 * Builds the opt-in Beta feed pointer directly from frozen candidate assets
 * without mutating or touching the current Stable pointer.
 */
export function buildBetaOptInPointer(candidate, currentStablePointer, validateOptions = {}) {
  const checked = validateFrozenCandidate(candidate, {
    ...validateOptions,
    allowedChannels: ['beta'],
  });
  if (!checked.valid) {
    throw new Error(`Invalid Beta candidate: ${checked.errors.join('; ')}`);
  }
  const assets = clone(candidate.assets);
  const stableSnapshot = clone(currentStablePointer);
  return {
    beta_pointer: {
      channel: 'beta',
      access_scope: 'public-opt-in',
      version: candidate.version,
      tag: candidate.tag,
      source_commit: candidate.source_commit,
      asset_ids: assets.map((a) => normalizeId(a.asset_id)).sort((a, b) => Number(a) - Number(b)),
      assets_digest: computeAssetsDigest(assets),
      assets,
      schema_compatibility: clone(candidate.schema_compatibility),
    },
    stable_pointer: stableSnapshot,
    stable_unchanged: true,
    reused_frozen_assets: true,
  };
}

/**
 * Composes the Stable updater manifest JSON bytes referencing the exact frozen Beta
 * asset URLs and Minisign signatures without recompiling, repackaging, or re-signing.
 */
export function buildStableManifestBytes(candidate, notes = {}) {
  const platforms = {};
  for (const asset of candidate.assets) {
    if (asset.target && Object.hasOwn(updaterPlatforms, asset.target)) {
      platforms[asset.target] = {
        url: asset.url,
        signature: asset.signature,
      };
    }
  }
  const manifest = {
    version: candidate.version,
    notes: typeof notes.notes === 'string' ? notes.notes : '',
    ...(notes.notes_i18n !== undefined ? { notes_i18n: notes.notes_i18n } : {}),
    pub_date: notes.pub_date ?? candidate.provenance.built_at,
    disk_schema_version: candidate.schema_compatibility.disk_schema_version,
    platforms,
  };
  return Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
}

/**
 * Evaluates a pointer-only promotion from a frozen Beta candidate to Stable.
 * Never throws on gate rejections; always preserves an untouched clone of currentStable.
 */
export function evaluateStablePromotion({
  candidate,
  currentStable,
  targetStates,
  receipts,
  notes = { notes: '' },
  pubkey,
  artifactBytesByName,
  expectedSidecars,
  knownFeatures = [],
  manifestBytesOverride,
}) {
  const untouchedStable = clone(currentStable);
  const reasons = [];

  if (candidate?.channel !== 'beta') {
    reasons.push(`Only frozen beta candidates can promote to stable (got ${String(candidate?.channel)})`);
  }

  const checked = validateFrozenCandidate(candidate, {
    expectedSidecars,
    pubkey,
    artifactBytesByName,
    allowedChannels: ['beta'],
    requireAllUpdaterTargets: true,
  });
  reasons.push(...checked.errors);

  if (!isRecord(currentStable) || typeof currentStable.version !== 'string') {
    reasons.push('currentStable pointer with a valid version is required');
  } else if (checked.summary) {
    try {
      if (compareSemver(candidate.version, currentStable.version) <= 0) {
        reasons.push(`Refusing to supersede equal or newer stable version (${currentStable.version} -> ${candidate.version})`);
      }
    } catch {
      reasons.push('Unable to compare candidate version with currentStable version');
    }
    const prevSchema = currentStable.schema_compatibility?.disk_schema_version;
    const nextSchema = candidate.schema_compatibility?.disk_schema_version;
    if (isPositiveInt(prevSchema) && isPositiveInt(nextSchema) && nextSchema < prevSchema) {
      reasons.push(`disk_schema_version cannot decrease (${prevSchema} -> ${nextSchema})`);
    }
  }

  const requiredTargets = Array.isArray(candidate?.supported_native_targets) && candidate.supported_native_targets.length
    ? candidate.supported_native_targets
    : [...VERIFIED_NATIVE_TARGETS];
  if (!isRecord(targetStates)) {
    reasons.push('targetStates map is required');
  } else {
    for (const target of requiredTargets) {
      const state = targetStates[target];
      if (state !== 'passed') {
        reasons.push(`Required target ${target} is not passed (state: ${String(state)})`);
      }
    }
  }

  if (checked.valid) {
    const receiptCheck = validateE2EReceipts(candidate, receipts);
    reasons.push(...receiptCheck.errors);
  }

  if (reasons.length > 0) {
    return {
      promoted: false,
      dry_run: true,
      reasons,
      stable_pointer: untouchedStable,
      previous_pointer: untouchedStable,
      invariants: {
        rebuilt: false,
        repackaged: false,
        resigned: false,
        overwritten: false,
        stable_unchanged: true,
      },
    };
  }

  const manifestBytes = manifestBytesOverride ?? buildStableManifestBytes(candidate, notes);
  const manifestSha256 = candidate.assets.find(asset => asset.name === 'latest.json')?.sha256
    ?? createHash('sha256').update(manifestBytes).digest('hex');

  let anonymousReadback;
  try {
    anonymousReadback = verifyPublicFeed(manifestBytes, {
      channel: 'stable',
      version: candidate.version,
      sha256: manifestSha256,
    });
  } catch (error) {
    return {
      promoted: false,
      dry_run: true,
      reasons: [`Anonymous manifest readback failed: ${error.message}`],
      stable_pointer: untouchedStable,
      previous_pointer: untouchedStable,
      invariants: {
        rebuilt: false,
        repackaged: false,
        resigned: false,
        overwritten: false,
        stable_unchanged: true,
      },
    };
  }

  // Verify the promoted manifest contains the exact frozen Beta platform key set, URLs, and signatures.
  const decodedManifest = JSON.parse(manifestBytes.toString('utf8'));
  const frozenByTarget = new Map(candidate.assets.filter((a) => a.target).map((a) => [a.target, a]));
  const manifestTargets = Object.keys(decodedManifest.platforms ?? {});
  if (
    manifestTargets.length !== frozenByTarget.size ||
    manifestTargets.some((target) => !frozenByTarget.has(target))
  ) {
    return {
      promoted: false,
      dry_run: true,
      reasons: ['Promoted manifest platform key set does not match frozen candidate targets'],
      stable_pointer: untouchedStable,
      previous_pointer: untouchedStable,
      invariants: {
        rebuilt: false,
        repackaged: false,
        resigned: false,
        overwritten: false,
        stable_unchanged: true,
      },
    };
  }
  for (const [target, frozen] of frozenByTarget) {
    const promotedEntry = decodedManifest.platforms?.[target];
    if (!promotedEntry || promotedEntry.url !== frozen.url || promotedEntry.signature !== frozen.signature) {
      return {
        promoted: false,
        dry_run: true,
        reasons: [`Promoted manifest altered frozen asset for ${target}`],
        stable_pointer: untouchedStable,
        previous_pointer: untouchedStable,
        invariants: {
          rebuilt: false,
          repackaged: false,
          resigned: false,
          overwritten: false,
          stable_unchanged: true,
        },
      };
    }
  }

  const nMinus1Compat = evaluateDataCompatibility({
    runningVersion: currentStable.version,
    runningSchemaVersion: currentStable.schema_compatibility?.disk_schema_version ?? candidate.schema_compatibility.disk_schema_version,
    targetState: {
      schema_version: candidate.schema_compatibility.disk_schema_version,
      min_reader_schema_version: candidate.schema_compatibility.min_reader_schema_version,
      min_writer_schema_version: candidate.schema_compatibility.min_writer_schema_version,
      min_compatible_app_version: candidate.schema_compatibility.min_compatible_app_version,
      required_features: candidate.schema_compatibility.required_features ?? [],
    },
    knownFeatures,
  });

  const promotedAssets = clone(candidate.assets);
  const assetsDigest = computeAssetsDigest(promotedAssets);

  return {
    promoted: true,
    dry_run: true,
    channel: 'stable',
    reasons: [],
    stable_pointer: {
      channel: 'stable',
      version: candidate.version,
      tag: candidate.tag,
      source_commit: candidate.source_commit,
      endpoint: publicFeedUrl('stable'),
      manifest_sha256: manifestSha256,
      asset_ids: promotedAssets.map((a) => normalizeId(a.asset_id)).sort((a, b) => Number(a) - Number(b)),
      assets_digest: assetsDigest,
      schema_compatibility: clone(candidate.schema_compatibility),
    },
    previous_pointer: untouchedStable,
    promoted_assets: promotedAssets,
    anonymous_readback: anonymousReadback,
    rollback_policy: {
      mode: 'stop_rollout_no_forced_downgrade',
      allow_downgrades: false,
      prior_pointer_retained: true,
      n_minus_1_compatibility: nMinus1Compat,
    },
    invariants: {
      rebuilt: false,
      repackaged: false,
      resigned: false,
      overwritten: false,
      stable_pointer_only: true,
    },
  };
}

/**
 * Same as evaluateStablePromotion, but throws an Error listing all blocking reasons on failure.
 */
export function simulateStablePromotion(input) {
  const result = evaluateStablePromotion(input);
  if (!result.promoted) {
    throw new Error(`Stable promotion blocked: ${result.reasons.join('; ')}`);
  }
  return result;
}

/**
 * Halts further rollout while retaining previous_pointer and refusing forced downgrades.
 */
export function simulateRollbackStop({ currentStable, previousPointer, clientStates = [] }) {
  if (!isRecord(currentStable) || !isRecord(previousPointer)) {
    throw new Error('currentStable and previousPointer objects are required');
  }
  const evaluations = clientStates.map((client) => ({
    version: client.version,
    compatibility: evaluateDataCompatibility({
      runningVersion: client.version,
      runningSchemaVersion: client.schema_version,
      targetState: client.data_state,
      knownFeatures: client.known_features ?? [],
    }),
    action: compareSemver(client.version, currentStable.version) >= 0
      ? 'stay_on_current_no_forced_downgrade'
      : 'hold_on_previous_stop_rollout',
  }));
  return {
    rollout_halted: true,
    allow_downgrades: false,
    force_downgrade: false,
    halted_pointer: clone(currentStable),
    retained_previous_pointer: clone(previousPointer),
    client_evaluations: evaluations,
  };
}

function main() {
  const [command, file, ...extra] = process.argv.slice(2);
  if (!command || !file || extra.length) {
    throw new Error('Usage: release-promotion.mjs <validate|dry-run> <json-file>');
  }
  const payload = JSON.parse(readFileSync(resolve(file), 'utf8'));
  if (command === 'validate') {
    const result = validateFrozenCandidate(payload);
    console.log(JSON.stringify(result, null, 2));
    if (!result.valid) process.exitCode = 1;
    return;
  }
  if (command === 'dry-run') {
    const result = evaluateStablePromotion(payload);
    console.log(JSON.stringify(result, null, 2));
    if (!result.promoted) process.exitCode = 1;
    return;
  }
  throw new Error(`Unknown command: ${command} (expected validate or dry-run)`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main();
}
