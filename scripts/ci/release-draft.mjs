// Stable releases stay private until all uploaded assets have been read back.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, createReadStream, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { changelogSection, githubReleaseBody, releaseVersion } from './release-notes.mjs';

const sha = /^[a-f0-9]{40}$/;
const positiveId = /^[1-9]\d*$/;

// Query merged, pending PRs against main. Never infer a release from a version edit alone.
export function pendingRelease(pulls, tag) {
  const matches = pulls.filter(pr => pr.isCrossRepository === false && pr.mergedAt &&
    pr.headRefName === 'release-please--branches--main--components--dcc-mcp-desktop' &&
    pr.title === `chore(main): release ${releaseVersion(tag)}`);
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
  const channel = manual ? env.REQUESTED_CHANNEL || 'nightly' : event === 'schedule' ? 'nightly' : 'stable';
  const nightly = channel === 'nightly';
  let tag = nightly ? 'nightly' : `v${version}`;
  let checkout = commit;
  let draftId = '';
  let build = tagPush || manual || event === 'schedule';

  if (!['stable', 'nightly', 'dry-run'].includes(channel)) throw new Error('Invalid release channel');
  if (manual && env.CUSTOM_TAG) tag = env.CUSTOM_TAG;
  if (tagPush) tag = ref.slice('refs/tags/'.length);
  if (nightly) {
    if (tag !== 'nightly') throw new Error('Nightly must use the rolling nightly tag');
  } else {
    const parsed = releaseVersion(tag);
    if (channel === 'stable' && !/^\d+\.\d+\.\d+$/.test(parsed)) throw new Error('Expected a stable version');
  }

  const pending = channel === 'stable' && api.pending(tag);
  let reconcile = false;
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

export function checkDraft(release, { id, tag, commit, nightly }) {
  if (!positiveId.test(id) || String(release?.id) !== id || release.tag_name !== tag ||
      release.draft !== true || release.prerelease !== nightly || release.target_commitish !== commit) {
    throw new Error('Expected the original private draft at the build commit');
  }
}

export async function stageRelease(api, { tag, commit, draftId, nightly, releasePr }, hashes) {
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
    if (current || draftId) checkDraft(current, { id: draftId, tag, commit, nightly });
  }
  const draft = draftId ? current : api.create(tag, commit, nightly);
  const id = String(draft.id);
  checkDraft(draft, { id, tag, commit, nightly });
  for (const [name, hash] of hashes) {
    const prior = draft.assets.find(asset => asset.name === name);
    if (prior?.state === 'uploaded' && prior.digest === `sha256:${hash}`) continue;
    if (prior) api.removeAsset(prior.id);
    await api.upload(id, name);
  }
  return id;
}

export function promoteRelease(api, identity, hashes, notes) {
  const { id, tag, commit, nightly } = identity;
  const release = api.find(tag);
  checkDraft(release, identity);
  const pointed = api.tagCommit(tag);
  if (pointed && pointed !== commit) throw new Error('Git tag moved during upload');
  if (!nightly) {
    const latest = api.latest();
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
  const published = api.publish(id, {
    tag_name: tag, target_commitish: commit, draft: false, prerelease: nightly,
    make_latest: nightly ? 'false' : 'true', body,
  });
  if (String(published.id) !== id || published.tag_name !== tag || published.draft !== false ||
      published.prerelease !== nightly) throw new Error('Unexpected response promoting the verified release');
}

function github(repo) {
  const gh = (args, input) => execFileSync('gh', args, {
    encoding: 'utf8', input, maxBuffer: 32 * 1024 * 1024, stdio: ['pipe', 'pipe', 'inherit'],
  });
  const releases = `repos/${repo}/releases`;
  const send = (method, path, data) => JSON.parse(gh(
    ['api', '--method', method, path, '--input', '-'], JSON.stringify(data),
  ));
  return {
    pending: tag => pendingRelease(JSON.parse(gh([
      'pr', 'list', '--repo', repo, '--state', 'merged', '--base', 'main', '--label', 'autorelease: pending',
      '--json', 'number,title,headRefName,mergedAt,mergeCommit,isCrossRepository',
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
    create: (tag, commit, nightly) => send('POST', releases, {
      tag_name: tag, target_commitish: commit, draft: true, prerelease: nightly,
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
  const reconciling = ['reconcile', 'reconcile-assets'].includes(command);
  if (!publishing && !reconciling) throw new Error('Expected plan, stage, publish, reconcile or reconcile-assets');
  if (env.GITHUB_ACTIONS !== 'true' || !env.GH_TOKEN || (publishing && !['stable', 'nightly'].includes(env.CHANNEL))) {
    throw new Error('Publishing requires a release job');
  }
  if (command === 'reconcile-assets') {
    verifyReconciledAssets(process.argv[3], process.argv[4], new Map(Object.entries(json('release-hashes.json'))));
    return;
  }
  const api = github(env.GITHUB_REPOSITORY);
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
  if (env.CHANNEL === 'stable') releaseVersion(env.TAG);
  const identity = { tag: env.TAG, commit, nightly: env.CHANNEL === 'nightly' };
  if (command === 'stage') {
    output('id', await stageRelease(api, { ...identity, draftId: env.DRAFT_ID, releasePr: env.RELEASE_PR }, hashes));
  } else if (command === 'publish') {
    promoteRelease(api, { ...identity, id: env.DRAFT_ID }, hashes, json('release-inputs/prepared-notes.json'));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main();
}
