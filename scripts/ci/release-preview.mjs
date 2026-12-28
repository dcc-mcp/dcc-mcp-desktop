// Preview runs only in a designated, access-controlled private repository.
// No release, public updater or fallback destination is part of this adapter.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  VERIFIED_NATIVE_TARGETS, buildFrozenCandidate, loadExpectedSidecarVersions, parseStrictIsoTimestamp, verifyPreviewIsolation,
} from './release-promotion.mjs';

const retentionDays = 7;

export function previewPlan(env, api) {
  const { PREVIEW_COMMIT: commit, PREVIEW_PR: number, GITHUB_REPOSITORY: repo } = env;
  if (env.GITHUB_EVENT_NAME !== 'workflow_dispatch' || env.GITHUB_REF !== 'refs/heads/main' ||
      env.CUSTOM_TAG || !/^[a-f0-9]{40}$/.test(commit) || !/^[1-9]\d*$/.test(number)) {
    throw new Error('Preview requires manual dispatch on main, an explicit reviewed SHA and a PR number, without a tag');
  }
  if (!repo || repo !== env.PREVIEW_REPOSITORY || repo === 'dcc-mcp/dcc-mcp-desktop') {
    throw new Error('Preview requires the designated private team repository');
  }
  const repository = api.get('');
  if (repository.full_name !== repo || repository.private !== true || repository.visibility !== 'private') {
    throw new Error('Preview requires private repository visibility');
  }
  const path = '/pulls/' + number;
  const pull = api.get(path);
  if (!pull.merged_at || pull.base?.ref !== 'main' || pull.head?.repo?.full_name !== repo ||
      pull.head.sha !== commit) throw new Error('Preview commit must be the merged same-repository PR head');
  const reviews = new Map();
  for (const review of api.list(path + '/reviews?per_page=100')) {
    if (['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(review.state)) {
      reviews.set(review.user?.login, review);
    }
  }
  const approved = [...reviews.values()].find(review =>
    review.state === 'APPROVED' && review.commit_id === commit && review.user?.login &&
    review.user.login !== pull.user?.login && ['OWNER', 'MEMBER', 'COLLABORATOR'].includes(review.author_association) &&
    parseStrictIsoTimestamp(review.submitted_at) <= parseStrictIsoTimestamp(pull.merged_at));
  if (!approved) throw new Error('Missing team approval for the exact Preview commit');
  return {
    channel: 'preview', checkout_ref: commit, tag: 'preview-' + commit,
    should_build: true, should_publish: false, should_reconcile: false,
    manifest_name: '', release_pr: '', draft_id: '',
    review: JSON.stringify({
      status: 'approved', reviewed_commit: commit, reviewer: approved.user.login, approved_at: approved.submitted_at,
    }),
  };
}

export function verifyPrivateArchives({ plan, archives, repo, runId, preparedNotes, sidecars, schema, now, probe }) {
  let earliestExpiry = Infinity;
  const hashes = new Map();
  const artifacts = VERIFIED_NATIVE_TARGETS.map(target => {
    const name = 'preview-' + target;
    const matches = archives.filter(a => a.name === name);
    const [a] = matches;
    const url = 'https://api.github.com/repos/' + repo + '/actions/artifacts/' + a?.id + '/zip';
    const expires = parseStrictIsoTimestamp(a?.expires_at);
    const observed = parseStrictIsoTimestamp(now);
    if (matches.length !== 1 || a.expired !== false || !/^[1-9]\d*$/.test(a.id) ||
        a.archive_download_url !== url || !/^sha256:[a-f0-9]{64}$/.test(a.digest) ||
        String(a.workflow_run?.id) !== runId || !(expires > observed) ||
        expires > observed + retentionDays * 86400000) {
      throw new Error('Missing or invalid private Preview archive for ' + target);
    }
    earliestExpiry = Math.min(expires, earliestExpiry);
    hashes.set(name, a.digest.slice(7));
    return { name, asset_id: a.id, size: a.size_in_bytes, url, native_target: target };
  });
  const candidate = buildFrozenCandidate({
    channel: 'preview', tag: plan.tag, source_commit: plan.checkout_ref,
    artifacts, sha256sums: hashes, preparedNotes, sidecars,
    review: JSON.parse(plan.review), auth_policy: { scheme: 'github-private-repository', allow_anonymous: false },
    retention_days: retentionDays,
    expires_at: new Date(earliestExpiry).toISOString(),
    provenance: { workflow: '.github/workflows/release.yml', run_id: runId, builder_ref: 'refs/heads/main', built_at: now },
    schema_compatibility: schema,
  });
  for (const { url } of artifacts) {
    const status = probe(url);
    const result = verifyPreviewIsolation(candidate, {
      expectedSidecars: sidecars, anonymousAccessible: status === 200, simulatedStatus: status, now,
    });
    if (!result.isolated) throw new Error(result.errors.join('; '));
  }
  return candidate;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const env = process.env;
  const { github } = await import('./release-draft.mjs');
  const { checkoutSchema } = await import('./release-candidate.mjs');
  const api = github(env.GITHUB_REPOSITORY);
  const plan = previewPlan(env, api);
  const preparedNotes = readFileSync('release-inputs/prepared-notes.json', 'utf8');
  if (JSON.parse(preparedNotes).source.commit !== plan.checkout_ref) throw new Error('Preview source changed');
  const candidate = verifyPrivateArchives({
    plan, repo: env.GITHUB_REPOSITORY, runId: env.GITHUB_RUN_ID,
    archives: api.get('/actions/runs/' + env.GITHUB_RUN_ID + '/artifacts?per_page=100').artifacts,
    preparedNotes, sidecars: loadExpectedSidecarVersions('config/sidecars.json'), schema: checkoutSchema(),
    now: new Date().toISOString(),
    probe: url => Number(execFileSync('curl', ['-q', '--silent', '--show-error', '--max-time', '15',
      '--proto', '=https', '--output', '/dev/null', '--write-out', '%{http_code}', url], { encoding: 'utf8' })),
  });
  console.log(JSON.stringify(candidate, null, 2));
}
