// Stable releases stay private until all uploaded assets have been read back.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, createReadStream, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { changelogSection, githubReleaseBody, releaseVersion } from './release-notes.mjs';
import { compareSemver } from './release-promotion.mjs';
import { previewPlan } from './release-preview.mjs';

const sha = /^[a-f0-9]{40}$/;
const positiveId = /^[1-9]\d*$/;

// Query merged, unreleased PRs against main. Never infer a release from a version edit alone.
export function pendingRelease(pulls, tag) {
  const matches = pulls.filter(pr => pr.isCrossRepository === false && pr.mergedAt &&
    pr.headRefName === 'release-please--branches--main--components--dcc-mcp-desktop' &&
    pr.title === `chore(main): release ${releaseVersion(tag)}` &&
    !(pr.labels ?? []).some(label => (typeof label === 'string' ? label : label?.name) === 'autorelease: tagged'));
  if (matches.length > 1) throw new Error('Ambiguous pending release PRs');
  const pr = matches[0];
  if (pr && (!sha.test(pr.mergeCommit?.oid) || !positiveId.test(pr.number))) {
    throw new Error('Missing release PR merge identity');
  }
  return pr;
}

export function releasePlan(env, version, api) {
  const { GITHUB_EVENT_NAME: event, GITHUB_REF: ref, GITHUB_SHA: commit } = env;
  const tagPush = event === 'push' && ref.startsWith('refs/tags/v');
  const manual = event === 'workflow_dispatch';
  let channel = manual ? env.REQUESTED_CHANNEL || 'nightly' : event === 'schedule' ? 'nightly' : 'stable';
  if (channel === 'preview') return previewPlan(env, api);
  if (env.PREVIEW_COMMIT || env.PREVIEW_PR) throw new Error('Preview inputs require the private preview channel');
  const nightly = channel === 'nightly';
  let tag = nightly ? 'nightly' : `v${version}`;
  let checkout = commit;
  let draftId = '';
  let build = tagPush || manual || event === 'schedule';

  if (!['stable', 'beta', 'nightly', 'dry-run'].includes(channel)) throw new Error('Invalid release channel');
  if (manual && env.CUSTOM_TAG) tag = env.CUSTOM_TAG;
  if (tagPush) tag = ref.slice('refs/tags/'.length);
  if (nightly) {
    if (tag !== 'nightly') throw new Error('Nightly must use the rolling nightly tag');
  } else {
    const parsed = releaseVersion(tag);
    if (channel !== 'dry-run' && !/^\d+\.\d+\.\d+$/.test(parsed)) throw new Error('Expected a stable version');
    if (channel !== 'dry-run' && env.CANDIDATE_FROM) {
      const floor = releaseVersion(env.CANDIDATE_FROM);
      if (!/^\d+\.\d+\.\d+$/.test(floor)) throw new Error('Expected a final candidate rollout version');
      if (compareSemver(parsed, floor) >= 0) channel = 'beta';
      else if (channel === 'beta') throw new Error('Beta tag is below the candidate rollout version');
    }
    if (channel === 'beta' && (!env.CANDIDATE_FROM || tag !== 'v' + parsed ||
        env.GITHUB_REPOSITORY !== 'dcc-mcp/dcc-mcp-desktop' ||
        (ref !== 'refs/heads/main' && ref !== 'refs/tags/' + tag))) {
      throw new Error('Beta requires an enabled canonical version on main or its release tag');
    }
  }

  const beta = channel === 'beta';
  const pending = (channel === 'stable' || beta) && api.pending(tag);
  let reconcile = false;
  // Once a Beta draft exists, only the original upload job may resume it.
  // A new run must never replace the tested bytes or mark a prerelease tagged.
  if (beta && (pending || build)) {
    const pointed = api.tagCommit(tag);
    checkout = pending?.mergeCommit.oid ?? pointed;
    if (!sha.test(checkout) || (pointed && pointed !== checkout) || (tagPush && checkout !== commit)) {
      throw new Error('Beta requires an exact release PR or tag commit');
    }
    const existing = api.find(tag);
    if (existing) {
      if (existing.draft !== false || existing.target_commitish !== checkout || pointed !== checkout ||
          ![true, false].includes(existing.prerelease)) {
        throw new Error('Refusing to rebuild an existing candidate or replace a release');
      }
      // A qualification callback owns both promotion and its lost-response recovery.
    }
    return {
      should_build: !existing, should_publish: !existing, should_reconcile: false,
      channel, tag, checkout_ref: checkout, draft_id: '', release_pr: String(pending?.number ?? ''),
      manifest_name: 'latest-beta.json',
    };
  }
  if (pending) {
    if (tagPush && checkout !== pending.mergeCommit.oid) throw new Error('Tag differs from release PR');
    checkout = pending.mergeCommit.oid;
    const existing = api.find(tag);
    if (existing) {
      if (existing.draft === false && !existing.prerelease &&
          existing.target_commitish === pending.mergeCommit.oid && api.tagCommit(tag) === pending.mergeCommit.oid) {
        // Promotion was accepted but its response was lost: only reconcile the PR labels.
        reconcile = true;
        build = false;
      } else if (!existing.draft || existing.prerelease || !sha.test(existing.target_commitish)) {
        throw new Error('Refusing to replace a public release or an unpinned draft');
      } else if (existing.target_commitish !== checkout) {
        throw new Error('Draft commit mismatch');
      } else {
        checkout = existing.target_commitish;
        draftId = String(existing.id);
        build = true;
      }
    } else {
      build = true;
    }
  } else if (channel === 'stable' && build) {
    const existing = api.find(tag);
    if (tagPush && existing?.draft === false) {
      // A tag event for a release already promoted by the main job is a no-op.
      build = false;
    } else if (existing) {
      if (!existing.draft || existing.prerelease || !sha.test(existing.target_commitish)) {
        throw new Error('Refusing to replace a public release or an unpinned draft');
      }
      if (!manual && existing.target_commitish !== checkout) throw new Error('Draft commit mismatch');
      checkout = existing.target_commitish;
      draftId = String(existing.id);
    } else if (manual) {
      checkout = `refs/tags/${tag}`;
    }
  }
  if (draftId && !positiveId.test(draftId)) throw new Error('Invalid draft ID');
  return {
    should_build: build, should_publish: build && channel !== 'dry-run',
    should_reconcile: reconcile,
    channel, tag, checkout_ref: checkout, draft_id: draftId, release_pr: String(pending?.number ?? ''),
    manifest_name: nightly ? 'latest-nightly.json' : 'latest.json',
  };
}

const verifiedAssets = (release, hashes) => {
  const verified = new Map([...hashes].map(([name, digest]) => [name, digest.replace(/^sha256:/, '')]));
  if (!verified.size || release.assets.length !== verified.size ||
      new Set(release.assets.map(a => a.name)).size !== verified.size) return false;
  return release.assets.every(asset =>
    verified.has(asset.name) && asset.state === 'uploaded' && asset.size > 0 &&
    asset.digest === `sha256:${verified.get(asset.name)}`);
};

export function reconcileRelease(api, identity, hashes, expectedFiles) {
  const release = api.find(identity.tag);
  const pointed = api.tagCommit(identity.tag);
  if (!release || release.draft !== false || release.prerelease !== false ||
      release.target_commitish !== identity.commit || pointed !== identity.commit) {
    throw new Error('Expected the public release at the pending PR commit');
  }
  if (!verifiedAssets(release, hashes)) throw new Error('Public release assets do not match the verified manifest');
  if (expectedFiles) {
    const actual = release.assets.map(asset => asset.name).sort();
    if (actual.length !== expectedFiles.length || actual.some((name, index) => name !== expectedFiles[index])) {
      throw new Error('Public release asset set differs from the verified checksum manifest');
    }
  }
  return String(release.id);
}

export function verifyReconciledAssets(assetsFile, directory, hashes = new Map()) {
  const rows = readFileSync(assetsFile, 'utf8').trimEnd().split(/\r?\n/).filter(Boolean);
  const files = readdirSync(directory).sort();
  if (!rows.length || rows.length !== files.length) throw new Error('Incomplete reconciled asset set');
  const expected = new Set();
  const verified = new Map([...hashes].map(([name, digest]) => [name, digest.replace(/^sha256:/, '')]));
  for (const row of rows) {
    const parts = row.split(' ');
    if (parts.length !== 3 || !positiveId.test(parts[0]) || !/^[\w.-]+$/.test(parts[1])) {
      throw new Error('Invalid reconciled asset row');
    }
    if (!/^sha256:[a-f0-9]{64}$/.test(parts[2])) throw new Error('Invalid reconciled asset digest');
    if (expected.has(parts[1])) throw new Error('Duplicate reconciled asset');
    expected.add(parts[1]);
    if (!files.includes(parts[1])) throw new Error(`Missing reconciled asset: ${parts[1]}`);
    const actual = 'sha256:' + createHash('sha256').update(readFileSync(join(directory, parts[1]))).digest('hex');
    if (actual !== parts[2]) throw new Error(`Digest mismatch for reconciled asset: ${parts[1]}`);
    if (verified.has(parts[1]) && verified.get(parts[1]) !== parts[2].slice('sha256:'.length)) {
      throw new Error(`Reconciled asset differs from verified manifest: ${parts[1]}`);
    }
  }
  if (verified.size && (verified.size !== expected.size || [...verified.keys()].some(name => !expected.has(name)))) {
    throw new Error('Incomplete reconciled asset set');
  }
  return [...expected];
}

export function selectRelease(releases, tag) {
  const matches = releases.filter(r => r.tag_name === tag);
  if (matches.length > 1) throw new Error('Ambiguous releases for this tag');
  return matches[0];
}

export function checkDraft(release, { id, tag, commit, nightly, beta = false }) {
  if (!positiveId.test(id) || String(release?.id) !== id || release.tag_name !== tag ||
      release.draft !== true || release.prerelease !== (nightly || beta) || release.target_commitish !== commit) {
    throw new Error('Expected the original private draft at the build commit');
  }
}

/**
 * Pure precondition check for promoting an existing verified Beta prerelease/draft
 * to Stable while reusing exact asset IDs, SHA-256 digests, and signatures with zero
 * re-upload, overwrite, rebuild, or re-sign.
 */
export function verifyBetaPromotionPreconditions({
  betaRelease,
  tag,
  commit,
  hashes,
  expectedAssetIds = {},
  expectedSignatures = {},
}) {
  const reasons = [];
  if (!betaRelease || typeof betaRelease !== 'object') {
    return {
      eligible: false,
      reasons: ['Beta release object is required'],
      reused_asset_ids: [],
      reupload_required: false,
      overwrite_allowed: false,
      rebuild_required: false,
      resign_required: false,
    };
  }
  const canonicalStableTag = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
  const hexSha256 = /^[0-9a-f]{64}$/;
  if (!canonicalStableTag.test(String(tag ?? ''))) {
    reasons.push(`Promotion tag must be a canonical stable SemVer tag (vX.Y.Z), got ${String(tag)}`);
  }
  if (!positiveId.test(String(betaRelease.id ?? ''))) {
    reasons.push(`Beta release ID must be a positive integer, got ${String(betaRelease.id)}`);
  }
  if (!betaRelease.prerelease && !betaRelease.draft) {
    reasons.push('Source Beta release must be a prerelease or draft before promoting to Stable');
  }
  if (betaRelease.tag_name !== tag) {
    reasons.push(`Beta release tag mismatch (expected ${tag}, got ${String(betaRelease.tag_name)})`);
  }
  if (!sha.test(commit) || betaRelease.target_commitish !== commit) {
    reasons.push(`Beta release commit mismatch (expected ${String(commit)}, got ${String(betaRelease.target_commitish)})`);
  }
  const verified = hashes instanceof Map
    ? new Map([...hashes].map(([name, digest]) => [name, String(digest).replace(/^sha256:/, '')]))
    : new Map(Object.entries(hashes ?? {}).map(([name, digest]) => [name, String(digest).replace(/^sha256:/, '')]));
  const assets = Array.isArray(betaRelease.assets) ? betaRelease.assets : [];
  if (!verified.size) {
    reasons.push('Verified SHA-256 hashes map must be non-empty');
  }
  for (const [name, digest] of verified) {
    if (!hexSha256.test(digest)) {
      reasons.push(`Verified hash for ${name} must be a 64-character lowercase hex SHA-256 digest`);
    }
  }
  if (assets.length !== verified.size || new Set(assets.map(a => a.name)).size !== verified.size) {
    reasons.push('Beta release asset set does not match the verified manifest set');
  }
  const seenAssetIds = new Set();
  const reusedAssetIds = [];
  for (const asset of assets) {
    const id = String(asset?.id ?? '');
    if (!positiveId.test(id)) {
      reasons.push(`Beta asset ${String(asset?.name)} has invalid asset ID`);
      continue;
    }
    if (seenAssetIds.has(id)) {
      reasons.push(`Duplicate Beta asset ID detected: ${id}`);
      continue;
    }
    seenAssetIds.add(id);
    if (!verified.has(asset.name)) {
      reasons.push(`Unexpected Beta asset not in verified hashes: ${asset.name}`);
      continue;
    }
    if (asset.state !== 'uploaded' || !(asset.size > 0)) {
      reasons.push(`Beta asset ${asset.name} is not in uploaded state with positive size`);
      continue;
    }
    const expectedDigest = `sha256:${verified.get(asset.name)}`;
    if (asset.digest !== expectedDigest) {
      reasons.push(`Beta asset ${asset.name} digest mismatch (expected ${expectedDigest}, got ${String(asset.digest)})`);
      continue;
    }
    if (!expectedAssetIds || typeof expectedAssetIds !== 'object' || !Object.hasOwn(expectedAssetIds, asset.name) || !positiveId.test(String(expectedAssetIds[asset.name] ?? ''))) {
      reasons.push(`Beta asset ${asset.name} is missing a valid expected asset ID`);
      continue;
    }
    if (String(expectedAssetIds[asset.name]) !== id) {
      reasons.push(`Beta asset ${asset.name} ID mismatch (expected ${String(expectedAssetIds[asset.name])}, got ${id})`);
      continue;
    }
    const expectedSig = expectedSignatures && typeof expectedSignatures === 'object' && Object.hasOwn(expectedSignatures, asset.name)
      ? expectedSignatures[asset.name]
      : undefined;
    if (typeof expectedSig !== 'string' || !expectedSig.trim()) {
      reasons.push(`Beta asset ${asset.name} is missing a non-empty expected signature`);
      continue;
    }
    if (asset.signature !== expectedSig) {
      reasons.push(`Beta asset ${asset.name} signature mismatch`);
      continue;
    }
    reusedAssetIds.push(id);
  }
  return {
    eligible: reasons.length === 0,
    reasons,
    reused_asset_ids: reasons.length === 0 ? reusedAssetIds.sort((a, b) => Number(a) - Number(b)) : [],
    reupload_required: false,
    overwrite_allowed: false,
    rebuild_required: false,
    resign_required: false,
  };
}

export async function stageRelease(api, { tag, commit, draftId, nightly, beta = false, releasePr }, hashes) {
  const current = api.find(tag);
  if (nightly) {
    if (tag !== 'nightly' || (current && !current.prerelease)) throw new Error('Invalid nightly release');
    if (current) api.removeNightly(current.id);
    if (api.tagCommit(tag)) api.removeNightlyTag();
  } else {
    const pointed = api.tagCommit(tag);
    if (releasePr) {
      const pending = api.pending(tag);
      if (String(pending?.number) !== releasePr || pending.mergeCommit.oid !== commit) {
        throw new Error('Release PR changed during the build');
      }
    }
    if (pointed !== commit && (pointed || !releasePr)) throw new Error('Git tag does not match build commit');
    // A retry of just the publish job may already have created the tag's draft.
    if (current && !draftId) draftId = String(current.id);
    if (current || draftId) checkDraft(current, { id: draftId, tag, commit, nightly, beta });
  }
  const draft = draftId ? current : api.create(tag, commit, nightly, beta);
  const id = String(draft.id);
  checkDraft(draft, { id, tag, commit, nightly, beta });
  for (const [name, hash] of hashes) {
    const prior = draft.assets.find(asset => asset.name === name);
    if (prior?.state === 'uploaded' && prior.digest === `sha256:${hash}`) continue;
    if (prior && beta) throw new Error('Refusing to overwrite a frozen candidate asset: ' + name);
    if (prior) api.removeAsset(prior.id);
    await api.upload(id, name);
  }
  return id;
}

export function assertFrozenRelease(record, release, draft, prerelease) {
  const { candidate, release_id } = record;
  if (!positiveId.test(release_id) || String(release?.id) !== release_id ||
      release.tag_name !== candidate.tag || release.target_commitish !== candidate.source_commit ||
      release.draft !== draft || release.prerelease !== prerelease ||
      release.assets?.length !== candidate.assets.length) throw new Error('Candidate release identity or asset set changed');
  const byName = new Map(release.assets.map(a => [a.name, a]));
  for (const asset of candidate.assets) {
    const remote = byName.get(asset.name);
    if (!remote || remote.state !== 'uploaded' || remote.size !== asset.size ||
        String(remote.id) !== asset.asset_id || remote.digest !== 'sha256:' + asset.sha256 ||
        (!draft && remote.browser_download_url !== asset.url)) {
      throw new Error('Frozen asset ID, digest, size or URL changed for ' + asset.name);
    }
  }
}

export function detectPublishedBeta(api, { tag, commit }) {
  const release = api.find(tag);
  if (!release || release.draft !== false || release.prerelease !== true) {
    return { published: false, id: '' };
  }
  if (!positiveId.test(String(release.id ?? '')) || release.target_commitish !== commit || api.tagCommit(tag) !== commit) {
    throw new Error('Existing public Beta release does not match build commit');
  }
  return { published: true, id: String(release.id) };
}

export function selectFrozenArtifact(artifacts, currentAttempt) {
  const attempt = Number(currentAttempt);
  if (!Number.isSafeInteger(attempt) || attempt < 2) {
    throw new Error('Reconciling a published Beta requires a retry run attempt');
  }
  const matches = (Array.isArray(artifacts) ? artifacts : [])
    .filter(a => a && a.expired === false && /^frozen-candidate-([1-9]\d*)$/.test(a.name))
    .map(a => ({ name: a.name, attempt: Number(a.name.slice('frozen-candidate-'.length)) }))
    .filter(a => a.attempt < attempt)
    .sort((a, b) => b.attempt - a.attempt);
  if (!matches.length) {
    throw new Error('Missing original frozen-candidate artifact for Beta reconciliation');
  }
  return matches[0].name;
}

export function verifyRestoredFrozenManifest(frozen, { id, tag, commit, manifestName, manifestBytes }) {
  if (!frozen || frozen.candidate?.channel !== 'beta' || String(frozen.release_id) !== String(id) ||
      frozen.candidate.tag !== tag || frozen.candidate.source_commit !== commit) {
    throw new Error('Restored frozen candidate does not match the published Beta release');
  }
  const asset = frozen.candidate.assets?.find(a => a.name === manifestName);
  if (!asset) throw new Error('Restored frozen candidate is missing ' + manifestName);
  const actual = createHash('sha256').update(manifestBytes).digest('hex');
  if (actual !== asset.sha256) throw new Error('Local manifest differs from the restored frozen candidate');
  return actual;
}

export function promoteRelease(api, identity, hashes, notes) {
  const { id, tag, commit, nightly, beta = false, frozen, candidateFrom = '' } = identity;
  const prerelease = nightly || beta;
  if (!nightly && !beta && candidateFrom) {
    const floor = releaseVersion(candidateFrom);
    if (!/^\d+\.\d+\.\d+$/.test(floor)) throw new Error('Expected a final candidate rollout version');
    if (compareSemver(releaseVersion(tag), floor) >= 0) {
      throw new Error('Refusing to publish a covered version directly to Stable after candidate opt-in');
    }
  }
  const release = api.find(tag);
  if (beta && release?.draft === false && release?.prerelease === true) {
    if (!frozen || frozen.candidate?.channel !== 'beta') throw new Error('Missing frozen Beta draft');
    assertFrozenRelease(frozen, release, false, true);
    if (api.tagCommit(tag) !== commit) throw new Error('Git tag moved during upload');
    if (!verifiedAssets(release, hashes)) throw new Error('Published Beta assets do not match the verified manifest');
    if (api.latest() !== frozen.previous_pointer.tag) throw new Error('Stable changed during Beta publication');
    return { reconciled: true };
  }
  checkDraft(release, identity);
  if (beta) {
    if (!frozen || frozen.candidate?.channel !== 'beta') throw new Error('Missing frozen Beta draft');
    assertFrozenRelease(frozen, release, true, true);
  }
  const pointed = api.tagCommit(tag);
  if (pointed && pointed !== commit) throw new Error('Git tag moved during upload');
  if (beta && !pointed) {
    const pending = api.pending(tag);
    if (!frozen.release_pr || String(pending?.number) !== frozen.release_pr || pending.mergeCommit.oid !== commit) {
      throw new Error('Missing Beta tag or matching pending release PR');
    }
  }
  if (!nightly) {
    const latest = api.latest();
    if (beta && latest !== frozen.previous_pointer.tag) throw new Error('Stable changed before Beta publication');
    if (releaseVersion(tag).localeCompare(releaseVersion(latest), 'en', { numeric: true }) <= 0) {
      throw new Error('Refusing to supersede a newer or equal stable version');
    }
  }
  if (!verifiedAssets(release, hashes)) {
    for (const asset of release.assets) {
      if (!hashes.has(asset.name) || asset.state !== 'uploaded' || !(asset.size > 0) ||
          asset.digest !== `sha256:${hashes.get(asset.name)}`) throw new Error(`Invalid uploaded asset: ${asset.name}`);
    }
    throw new Error('Unexpected draft asset set');
  }
  const technical = release.body?.trim() ? release.body : api.notes(tag, commit);
  const body = githubReleaseBody(notes, technical);
  if (body.length > 125000) throw new Error('Release notes too long');
  let published;
  try {
    published = api.publish(id, {
      tag_name: tag, target_commitish: commit, draft: false, prerelease,
      make_latest: prerelease ? 'false' : 'true', body,
    });
  } catch (error) {
    // A lost Beta response must not strand the frozen run or retry the write.
    // Legacy Stable reconciliation is handled by the existing plan job.
    if (!beta) throw error;
    published = api.find(tag);
    if (published?.draft !== false || api.tagCommit(tag) !== commit) throw error;
  }
  if (String(published.id) !== id || published.tag_name !== tag || published.draft !== false ||
      published.prerelease !== prerelease) throw new Error('Unexpected response promoting the verified release');
  if (beta) {
    assertFrozenRelease(frozen, published, false, true);
    if (published.body !== body) throw new Error('Beta release notes differ from the prepared release');
    if (api.latest() !== frozen.previous_pointer.tag) throw new Error('Stable changed during Beta publication');
  }
}

export function github(repo) {
  const gh = (args, input) => execFileSync('gh', args, {
    encoding: 'utf8', input, maxBuffer: 32 * 1024 * 1024, stdio: ['pipe', 'pipe', 'inherit'],
  });
  const releases = `repos/${repo}/releases`;
  const send = (method, path, data) => JSON.parse(gh(
    ['api', '--method', method, path, '--input', '-'], JSON.stringify(data),
  ));
  return {
    get: path => JSON.parse(gh(['api', 'repos/' + repo + path])),
    list: path => JSON.parse(gh(['api', '--paginate', '--slurp', 'repos/' + repo + path])).flat(),
    pending: tag => pendingRelease(JSON.parse(gh([
      'pr', 'list', '--repo', repo, '--state', 'merged', '--base', 'main', '--limit', '100',
      '--json', 'number,title,headRefName,mergedAt,mergeCommit,isCrossRepository,labels',
    ])), tag),
    // GET /releases/tags/... does not reliably find a draft with a pending tag.
    find: tag => selectRelease(JSON.parse(gh(['api', '--paginate', '--slurp', `${releases}?per_page=100`])).flat(), tag),
    latest: () => gh(['api', `${releases}/latest`, '--jq', '.tag_name']).trim(),
    tagCommit(tag) {
      const ref = `refs/tags/${tag}`;
      const remote = process.env.RELEASE_GIT_REMOTE || 'origin';
      const lines = execFileSync('git', ['ls-remote', remote, ref, ref + '^{}'], { encoding: 'utf8' });
      const refs = new Map(lines.trim().split('\n').map(row => row.split('\t').reverse()));
      return refs.get(ref + '^{}') || refs.get(ref);
    },
    create: (tag, commit, nightly, beta) => send('POST', releases, {
      tag_name: tag, target_commitish: commit, draft: true, prerelease: nightly || beta,
      body: nightly ? '' : changelogSection(readFileSync('CHANGELOG.md', 'utf8'), releaseVersion(tag), Infinity),
      name: nightly ? 'DCC Buddy Nightly Preview' : `DCC Buddy ${tag}`,
    }),
    removeNightly: id => gh(['api', '--method', 'DELETE', `${releases}/${id}`]),
    removeNightlyTag: () => gh(['api', '--method', 'DELETE', `repos/${repo}/git/refs/tags/nightly`]),
    removeAsset: id => gh(['api', '--method', 'DELETE', `${releases}/assets/${id}`]),
    async upload(id, name) {
      // Address only this draft. A pending tag may not even have a public Git ref.
      const path = `publish-flat/${name}`;
      const url = `https://uploads.github.com/${releases}/${id}/assets?name=${encodeURIComponent(name)}`;
      const response = await fetch(url, {
        method: 'POST', redirect: 'error', body: createReadStream(path), duplex: 'half',
        headers: {
          Authorization: `Bearer ${process.env.GH_TOKEN}`,
          'Content-Type': 'application/octet-stream', 'Content-Length': String(statSync(path).size),
        },
      });
      if (response.status !== 201) throw new Error(`Upload failed for ${name} (${response.status})`);
      await response.body?.cancel();
    },
    notes: (tag, commit) => send('POST', `${releases}/generate-notes`, { tag_name: tag, target_commitish: commit }).body,
    publish: (id, data) => send('PATCH', `${releases}/${id}`, data),
  };
}

async function main() {
  const env = process.env;
  const json = file => JSON.parse(readFileSync(file, 'utf8'));
  const output = (key, value) => appendFileSync(env.GITHUB_OUTPUT, `${key}=${value}\n`);
  const command = process.argv[2];
  if (command === 'plan') {
    const plan = releasePlan(env, json('package.json').version, github(env.GITHUB_REPOSITORY));
    for (const [key, value] of Object.entries(plan)) output(key, value);
    return;
  }
  const publishing = ['stage', 'publish'].includes(command);
  const detecting = ['detect-beta', 'select-frozen-artifact', 'verify-restored-frozen'].includes(command);
  const reconciling = ['reconcile', 'reconcile-assets'].includes(command);
  if (!publishing && !detecting && !reconciling) {
    throw new Error('Expected plan, detect-beta, select-frozen-artifact, verify-restored-frozen, stage, publish, reconcile or reconcile-assets');
  }
  if (env.GITHUB_ACTIONS !== 'true' || !env.GH_TOKEN || ((publishing || detecting) && !['stable', 'beta', 'nightly'].includes(env.CHANNEL))) {
    throw new Error('Publishing requires a release job');
  }
  if (command === 'reconcile-assets') {
    verifyReconciledAssets(process.argv[3], process.argv[4], new Map(Object.entries(json('release-hashes.json'))));
    return;
  }
  if (command === 'select-frozen-artifact') {
    const payload = json(process.argv[3]);
    const name = selectFrozenArtifact(payload.artifacts, env.GITHUB_RUN_ATTEMPT);
    output('name', name);
    console.log(name);
    return;
  }
  if (command === 'verify-restored-frozen') {
    if (env.CHANNEL !== 'beta') throw new Error('Restored frozen verification requires the beta channel');
    const commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    releaseVersion(env.TAG);
    const sha256 = verifyRestoredFrozenManifest(json('frozen-candidate.json'), {
      id: env.DRAFT_ID,
      tag: env.TAG,
      commit,
      manifestName: env.MANIFEST,
      manifestBytes: readFileSync(join('release-artifacts', env.MANIFEST)),
    });
    output('manifest_sha256', sha256);
    return;
  }
  const api = github(env.GITHUB_REPOSITORY);
  if (command === 'detect-beta') {
    if (env.CHANNEL !== 'beta') throw new Error('Beta detection requires the beta channel');
    const commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    releaseVersion(env.TAG);
    const detected = detectPublishedBeta(api, { tag: env.TAG, commit });
    output('published', String(detected.published));
    output('id', detected.id);
    return;
  }
  if (command === 'reconcile') {
    if (env.CHANNEL !== 'stable') throw new Error('Reconciliation requires the stable channel');
    const expectedFiles = Object.keys(json('release-hashes.json')).sort();
    const release = selectRelease(json(process.argv[4]).flat(), env.TAG);
    const commit = env.CHECKOUT_REF;
    if (!sha.test(commit)) throw new Error('Expected a resolved commit for CHECKOUT_REF');
    releaseVersion(env.TAG);
    const assets = new Map(release.assets.map(a => [a.name, a.digest]));
    reconcileRelease({ find: () => release, tagCommit: () => api.tagCommit(env.TAG) },
      { tag: env.TAG, commit }, assets, expectedFiles);
    return;
  }
  const hashes = new Map(Object.entries(json('release-hashes.json')));
  const commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  if (env.CHANNEL !== 'nightly') releaseVersion(env.TAG);
  const identity = { tag: env.TAG, commit, nightly: env.CHANNEL === 'nightly', beta: env.CHANNEL === 'beta' };
  if (command === 'stage') {
    output('id', await stageRelease(api, { ...identity, draftId: env.DRAFT_ID, releasePr: env.RELEASE_PR }, hashes));
  } else if (command === 'publish') {
    const frozen = identity.beta ? json('frozen-candidate.json') : undefined;
    promoteRelease(api, { ...identity, id: env.DRAFT_ID, frozen, candidateFrom: env.CANDIDATE_FROM || '' }, hashes, json('release-inputs/prepared-notes.json'));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main();
}
