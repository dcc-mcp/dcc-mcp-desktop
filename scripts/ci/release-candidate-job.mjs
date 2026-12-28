// GitHub Actions adapter. All release decisions are exercised with local
// fixtures in release-candidate.test.mjs without a GitHub token or network.
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readAnonymousFeed } from './check-public-updater-feed.mjs';
import { checkoutSchema, freezeCandidate, promoteCandidate, repository, sha256, stableSnapshot } from './release-candidate.mjs';
import { github } from './release-draft.mjs';
import { compareSemver, loadExpectedSidecarVersions } from './release-promotion.mjs';
import { releaseVersion } from './release-notes.mjs';

const workflow = '.github/workflows/release.yml';
const read = file => readFileSync(file, 'utf8');
const json = file => JSON.parse(read(file));
const save = (file, data) => writeFileSync(file, JSON.stringify(data, null, 2) + '\n', { flag: 'wx' });
function checkout(root, exec) {
  return {
    commit: exec('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    version: json(join(root, 'package.json')).version,
    sidecars: loadExpectedSidecarVersions(join(root, 'config/sidecars.json')),
    pubkey: json(join(root, 'src-tauri/tauri.conf.json')).plugins.updater.pubkey, schema: checkoutSchema(root),
  };
}

export function qualificationEvent(env, event) {
  const data = event.client_payload;
  if (env.GITHUB_EVENT_NAME !== 'repository_dispatch' || event.action !== 'dcc-buddy-installed-candidate' ||
      env.GITHUB_REF !== 'refs/heads/main' || env.GITHUB_REPOSITORY !== repository ||
      !env.RELEASE_QUALIFIER || event.sender?.login !== env.RELEASE_QUALIFIER ||
      env.GITHUB_ACTOR !== env.RELEASE_QUALIFIER || !env.CANDIDATE_FROM ||
      !/^[1-9]\d*$/.test(data?.run_id) || !/^[1-9]\d*$/.test(data.run_attempt) ||
      !/^[a-f0-9]{64}$/.test(data.frozen_sha256)) throw new Error('Untrusted or incomplete installed qualification event');
  return data;
}

export function verifyOrigin(run, evidence, raw, floor) {
  if (sha256(raw) !== evidence.frozen_sha256) throw new Error('Frozen candidate digest differs from qualification');
  const record = JSON.parse(raw);
  const { candidate } = record;
  const p = candidate.provenance;
  const minimum = releaseVersion(floor);
  if (!/^\d+\.\d+\.\d+$/.test(minimum) || compareSemver(candidate.version, minimum) < 0 ||
      run.path !== workflow || p.workflow !== workflow || run.repository?.full_name !== repository ||
      run.head_repository?.full_name !== repository || run.status !== 'completed' || run.conclusion !== 'success' ||
      !['push', 'workflow_dispatch'].includes(run.event) || run.head_sha !== p.workflow_sha ||
      !['refs/heads/main', 'refs/tags/' + candidate.tag].includes(p.builder_ref) ||
      p.builder_ref !== (run.head_branch === 'main' ? 'refs/heads/main' : 'refs/tags/' + run.head_branch) ||
      String(run.id) !== String(evidence.run_id) || p.run_id !== String(run.id) ||
      p.run_attempt !== String(evidence.run_attempt) || !(run.run_attempt >= Number(p.run_attempt)) ||
      !/^[a-f0-9]{40}$/.test(candidate.source_commit) || !/^v\d+\.\d+\.\d+$/.test(candidate.tag) ||
      candidate.tag !== 'v' + candidate.version || candidate.channel !== 'beta' ||
      !/^(\d+)?$/.test(record.release_pr)) throw new Error('Unverified release run, version or source identity');
  return record;
}

function downloadPublicAssets(candidate, dir, exec) {
  mkdirSync(dir);
  for (const asset of candidate.assets) {
    if (!/^[\w-][\w.-]*$/.test(asset.name) ||
        asset.url !== 'https://github.com/' + repository + '/releases/download/' + candidate.tag + '/' + asset.name) {
      throw new Error('Unexpected public asset path');
    }
    exec('curl', ['-q', '--fail', '--silent', '--show-error', '--location', '--max-redirs', '5',
      '--proto', '=https', '--proto-redir', '=https', '--connect-timeout', '8', '--max-time', '300',
      '--max-filesize', String(asset.size), '--output', join(dir, asset.name), asset.url]);
  }
}

export function runCandidateJob(command, env, { root, api, exec, readFeed, now }) {
  const path = file => join(root, file);
  const output = (name, value) => appendFileSync(env.GITHUB_OUTPUT, name + '=' + value + '\n');
  if (command === 'schema') {
    console.log(checkoutSchema(root).disk_schema_version);
    return;
  }
  if (env.GITHUB_ACTIONS !== 'true' || !env.GH_TOKEN || env.GITHUB_REPOSITORY !== repository) {
    throw new Error('Expected the DCC Buddy release workflow');
  }
  const stable = () => stableSnapshot(api.get('/releases/latest'), readFeed('stable'));
  if (command === 'freeze') {
    if (env.CHANNEL !== 'beta' || !env.CANDIDATE_FROM || !/^[1-9]\d*$/.test(env.DRAFT_ID) ||
        !['', 'true', 'false'].includes(env.MANUAL_ACCEPTANCE ?? '')) throw new Error('Expected an enabled Beta draft');
    const record = freezeCandidate({
      ...checkout(root, exec), tag: env.TAG, releasePr: env.RELEASE_PR, release: api.get('/releases/' + env.DRAFT_ID),
      dir: path('publish-flat'), preparedNotes: read(path('release-inputs/prepared-notes.json')), notesSha256: env.NOTES_SHA256,
      previous: stable(), requiresManualAcceptance: env.MANUAL_ACCEPTANCE === 'true',
      provenance: {
        workflow, workflow_sha: env.GITHUB_SHA, run_id: env.GITHUB_RUN_ID, run_attempt: env.GITHUB_RUN_ATTEMPT,
        builder_ref: env.GITHUB_REF, built_at: now(),
      },
    });
    save(path('frozen-candidate.json'), record);
    const pin = sha256(read(path('frozen-candidate.json')));
    appendFileSync(env.GITHUB_STEP_SUMMARY, 'Frozen Beta ' + env.TAG + ' SHA-256: ' + pin + '\n');
    return;
  }
  if (!['resolve', 'promote'].includes(command)) throw new Error('Expected schema, freeze, resolve or promote');
  const evidence = qualificationEvent(env, json(env.GITHUB_EVENT_PATH));
  const run = api.get('/actions/runs/' + evidence.run_id);
  if (command === 'resolve') {
    exec('gh', ['run', 'download', String(evidence.run_id), '--repo', repository, '--dir', path('frozen'),
      '--name', 'frozen-candidate-' + evidence.run_attempt]);
  }
  const record = verifyOrigin(run, evidence, read(path('frozen/frozen-candidate.json')), env.CANDIDATE_FROM);
  const { candidate } = record;
  if (command === 'resolve') {
    output('commit', candidate.source_commit);
    output('tag', candidate.tag);
    return;
  }
  const source = checkout(path('candidate-source'), exec);
  if (candidate.source_commit !== source.commit || candidate.version !== source.version) {
    throw new Error('Qualification checkout does not match the frozen candidate');
  }
  if (record.release_pr) {
    const pending = api.pending(candidate.tag);
    if (pending && (String(pending.number) !== record.release_pr || pending.mergeCommit.oid !== source.commit)) {
      throw new Error('Release PR changed during qualification');
    }
    if (!pending && api.find(candidate.tag)?.prerelease !== false) throw new Error('Missing pending release PR');
  }
  const result = promoteCandidate({
    record, evidence, dir: path('qualified-assets'), api: { ...api, readFeed, stable }, ...source,
    download: (data, dir) => downloadPublicAssets(data, dir, exec),
  });
  save(path('promotion-receipt.json'), { ...result, frozen_sha256: evidence.frozen_sha256, receipts: evidence.receipts });
  output('release_pr', record.release_pr);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  runCandidateJob(process.argv[2], process.env, {
    root: process.cwd(), api: github(repository), exec: execFileSync,
    readFeed: readAnonymousFeed, now: () => new Date().toISOString(),
  });
}
