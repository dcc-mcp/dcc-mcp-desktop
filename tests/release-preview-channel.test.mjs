import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { releasePlan } from '../scripts/ci/release-draft.mjs';
import { verifyPrivateArchives } from '../scripts/ci/release-preview.mjs';
import { loadExpectedSidecarVersions, VERIFIED_NATIVE_TARGETS, verifyPreviewIsolation } from '../scripts/ci/release-promotion.mjs';

const repo = 'team/private-desktop';
const commit = 'a'.repeat(40);
const env = {
  GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REF: 'refs/heads/main', GITHUB_REPOSITORY: repo,
  REQUESTED_CHANNEL: 'preview', PREVIEW_REPOSITORY: repo, PREVIEW_COMMIT: commit, PREVIEW_PR: '42',
};
const metadata = { full_name: repo, private: true, visibility: 'private' };
const pull = {
  head: { repo: metadata, sha: commit }, base: { ref: 'main' }, user: { login: 'author' },
  merged_at: '2026-08-01T02:00:00Z',
};
const review = {
  user: { login: 'reviewer' }, state: 'APPROVED', commit_id: commit, author_association: 'MEMBER',
  submitted_at: '2026-08-01T01:00:00Z',
};
const source = ({ repository = metadata, pr = pull, reviews = [review] } = {}) => ({
  get: path => {
    if (!path) return repository;
    assert.equal(path, '/pulls/42');
    return pr;
  },
  list: path => {
    assert.equal(path, '/pulls/42/reviews?per_page=100');
    return reviews;
  },
});
const plan = (change = {}, context) => releasePlan({ ...env, ...change }, '1.2.3', source(context));

test('Preview requires private repository, manual event, same-repo merged PR and effective exact-head approval', () => {
  const result = plan();
  assert.equal(result.channel, 'preview');
  assert.equal(result.checkout_ref, commit);
  assert.equal(result.tag, 'preview-' + commit);
  assert.equal(result.should_publish || result.should_reconcile, false);
  assert.equal(result.manifest_name, '');
  assert.equal(JSON.parse(result.review).reviewer, 'reviewer');
  for (const overrides of [
    { PREVIEW_COMMIT: 'main' }, { PREVIEW_COMMIT: commit.slice(0, 8) }, { PREVIEW_COMMIT: 'b'.repeat(40) },
    { PREVIEW_PR: '' }, { PREVIEW_PR: '42\nx=1' }, { CUSTOM_TAG: 'nightly' }, { GITHUB_REF: 'refs/heads/topic' },
    { GITHUB_EVENT_NAME: 'schedule' }, { REQUESTED_CHANNEL: 'nightly' }, { PREVIEW_REPOSITORY: '' },
    { PREVIEW_REPOSITORY: 'dcc-mcp/dcc-mcp-desktop', GITHUB_REPOSITORY: 'dcc-mcp/dcc-mcp-desktop' },
  ]) assert.throws(() => plan(overrides), /[Pp]review/);
  for (const context of [
    { repository: { ...metadata, private: false } }, { repository: { ...metadata, visibility: 'internal' } },
    { pr: { ...pull, merged_at: null } }, { pr: { ...pull, head: { ...pull.head, repo: { full_name: 'someone/fork' } } } },
    { reviews: [] }, { reviews: [{ ...review, user: pull.user }] }, { reviews: [{ ...review, author_association: 'NONE' }] },
    { reviews: [{ ...review, commit_id: 'c'.repeat(40) }] }, { reviews: [review, { ...review, state: 'DISMISSED' }] },
    { reviews: [review, { ...review, state: 'CHANGES_REQUESTED' }] },
    { reviews: [{ ...review, submitted_at: '2026-08-01T03:00:00Z' }] },
  ]) assert.throws(() => plan({}, context), /[Pp]review/);
});

function fixture() {
  const archives = VERIFIED_NATIVE_TARGETS.map((target, i) => ({
    id: i + 1, name: 'preview-' + target, size_in_bytes: 200 + i, digest: 'sha256:' + String(i).repeat(64),
    expired: false, expires_at: '2026-08-08T02:00:00Z', workflow_run: { id: 89 },
    archive_download_url: 'https://api.github.com/repos/' + repo + '/actions/artifacts/' + (i + 1) + '/zip',
  }));
  const current = plan();
  return {
    plan: current, archives, runId: '89', repo, sidecars: loadExpectedSidecarVersions(), now: '2026-08-01T03:00:00Z',
    schema: { disk_schema_version: 3, min_reader_schema_version: 3, min_writer_schema_version: 3 },
    preparedNotes: { schemaVersion: 1, source: { channel: 'preview', tag: current.tag, commit, version: '1.2.3' } },
    probe: () => 403,
  };
}

test('all four actual archive URLs must deny anonymous access and expire within seven days', () => {
  const input = fixture();
  const probes = [];
  const candidate = verifyPrivateArchives({ ...input, probe: url => {
    probes.push(url);
    return probes.length % 2 ? 403 : 401;
  } });
  assert.deepEqual(probes, input.archives.map(a => a.archive_download_url));
  assert.equal(candidate.access_scope, 'team-private');
  assert.equal(candidate.retention_days, 7);
  assert.equal(candidate.expires_at, new Date(input.archives[0].expires_at).toISOString());
  assert.equal(candidate.public_feed_url, undefined);
  assert.equal(candidate.assets.length, 4);
  for (const channel of ['stable', 'nightly', 'beta']) {
    const result = verifyPreviewIsolation(candidate, {
      now: input.now, anonymousAccessible: false, simulatedStatus: 403,
      publicFeeds: { [channel]: { url: candidate.assets[0].url } },
    });
    assert.equal(result.isolated, false);
    assert.match(result.errors.join(' '), /leaked/);
  }
  for (const status of [200, 204, 302, 404, 500, undefined]) {
    assert.throws(() => verifyPrivateArchives({
      ...input, probe: url => url === probes.at(-1) ? status : 403,
    }), /anonymous probe/);
  }
  for (const change of [
    { expired: true }, { expires_at: '2026-08-01T03:00:00Z' }, { expires_at: '2026-09-01T03:00:00Z' },
    { expires_at: 'invalid' }, { digest: '' }, { workflow_run: { id: 90 } },
    { archive_download_url: 'https://github.com/dcc-mcp/dcc-mcp-desktop/releases/latest/download/latest.json' },
  ]) {
    const f = fixture();
    Object.assign(f.archives[0], change);
    assert.throws(() => verifyPrivateArchives(f), /archive/);
  }
  assert.throws(() => verifyPrivateArchives({ ...input, archives: input.archives.slice(1) }), /archive/);
  assert.throws(() => verifyPrivateArchives({ ...input, archives: [...input.archives, input.archives[1]] }), /archive/);
});

test('workflow keeps Preview out of public jobs and Stable promotion out of build and signing jobs', () => {
  const read = name => readFileSync(new URL('../.github/workflows/' + name + '.yml', import.meta.url), 'utf8');
  const release = read('release');
  const preview = release.slice(release.indexOf('\n  verify-preview:'), release.indexOf('\n  publish:'));
  const publish = release.slice(release.indexOf('\n  publish:'), release.indexOf('\n  reconcile-promotion:'));
  assert.match(preview, /github\.event\.repository\.private.*DCC_BUDDY_PREVIEW_REPOSITORY/);
  assert.match(preview, /contents: read[\s\S]*release-preview\.mjs[\s\S]*retention-days: 7/);
  assert.doesNotMatch(preview, /contents: write|release-draft\.mjs|public-feed|latest\.json/);
  assert.match(publish, /channel != 'preview'/);
  assert.match(publish, /--freeze-stable[\s\S]*verify-release-assets\.mjs[\s\S]*release-draft\.mjs stage[\s\S]*cmp -- release-artifacts\/latest\.json[\s\S]*release-candidate-job\.mjs freeze[\s\S]*frozen-candidate-[\s\S]*release-draft\.mjs publish/);
  assert.match(release, /mark-released:[\s\S]*channel != 'beta'/);
  const promotion = read('release-promotion');
  assert.match(promotion, /repository_dispatch:[\s\S]*dcc-buddy-installed-candidate/);
  assert.match(promotion, /group: desktop-publish-stable/);
  assert.match(promotion, /github\.actor == vars\.DCC_BUDDY_RELEASE_QUALIFIER/);
  assert.match(promotion, /release-candidate-job\.mjs resolve[\s\S]*check-version\.mjs[\s\S]*release-candidate-job\.mjs promote[\s\S]*promotion-receipt\.json[\s\S]*needs\.promote\.result == 'success'/);
  assert.doesNotMatch(promotion, /desktop-bundle|SIGNING|create-updater-manifest|release-draft\.mjs|gh release|workflow_dispatch/);
});
