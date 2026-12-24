import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const script = (name) => fileURLToPath(new URL(`../scripts/ci/${name}.mjs`, import.meta.url));
const preparedCli = script('prepared-release-notes');
const createCli = script('create-updater-manifest');
const notesCli = script('release-notes');
const exec = (root, exe, args) => execFileSync(exe, args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const node = (root, ...args) => exec(root, process.execPath, args);
const git = (root, ...args) => exec(root, 'git', args);
const reject = (root, args, pattern) => {
  const result = spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, pattern);
};
const json = async (root, name) => JSON.parse(await readFile(path.join(root, name), 'utf8'));
const saveJson = (root, name, value) => writeFile(path.join(root, name), JSON.stringify(value));
const version = '0.2.1-rc.1';
const tag = `v${version}`;
const notes = '- Workbench improvements.';
const translations = { 'en-US': notes, 'ja-JP': 'ワークベンチを改善しました。' };

async function fixture(t, authored = translations) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'prepared-buddy-release-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  git(root, 'init', '--quiet');
  await saveJson(root, 'package.json', { version });
  await writeFile(path.join(root, 'CHANGELOG.md'), `## [${version}](https://example.test/compare)\n- Actual technical change.\n`);
  const dir = path.join(root, 'release-notes', version);
  for (const [locale, text] of Object.entries(authored)) {
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, `${locale}.md`), `${text}\n`);
  }
  commit(root);
  await mkdir(path.join(root, 'bundles'));
  await writeFile(path.join(root, 'bundles', 'Example-setup.exe'), 'fixture only');
  await writeFile(path.join(root, 'bundles', 'Example-setup.exe.sig'), 'fixture-signature');
  return { root, dir };
}
function commit(root) {
  git(root, 'add', '.');
  git(root, '-c', 'user.name=Release fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgSign=false', 'commit', '--quiet', '-m', 'test source');
}

const prepare = (root, channel = 'stable', releaseTag = tag) => node(root, preparedCli, 'prepare', channel, releaseTag, 'prepared.json');
const create = (root, releaseTag = tag, name = 'latest.json') => node(root, createCli, 'bundles', releaseTag, 'studio/desktop', '--prepared', 'prepared.json', '--allow-partial', '--output', name);
const verifyArgs = (channel = 'stable', releaseTag = tag, manifest = 'bundles/latest.json') => [preparedCli, 'verify', channel, releaseTag, 'prepared.json', manifest];

test('prepare records exact package and release commit; manifest and GitHub body consume that snapshot without re-resolving source', async (t) => {
  const { root, dir } = await fixture(t);
  prepare(root);
  const prepared = await json(root, 'prepared.json');
  assert.deepEqual(prepared, { schemaVersion: 1, source: { channel: 'stable', tag, version, commit: git(root, 'rev-parse', 'HEAD') }, notes, notes_i18n: translations });
  reject(root, [preparedCli, 'prepare', 'stable', tag, 'prepared.json'], /EEXIST/);
  for (const sourceOutput of ['package.json', 'CHANGELOG.md', `release-notes/${version}/zh-CN.md`]) {
    reject(root, [preparedCli, 'prepare', 'stable', tag, sourceOutput], /outside the release source paths/);
  }
  await writeFile(path.join(dir, 'en-US.md'), 'uncommitted working copy change');
  create(root);
  node(root, ...verifyArgs());
  const manifest = await json(root, 'bundles/latest.json');
  assert.deepEqual(manifest.notes_i18n, translations);
  assert.equal(manifest.notes, notes);
  assert.ok(!Object.hasOwn(manifest, 'source'));
  await writeFile(path.join(root, 'technical.md'), 'Existing release-please body');
  const body = node(root, notesCli, 'github-body', 'prepared.json', 'technical.md');
  for (const text of [notes, translations['ja-JP'], 'Existing release-please body']) assert.ok(body.includes(text));
  assert.ok(!body.includes('uncommitted working copy change'));
  reject(root, [preparedCli, 'prepare', 'stable', tag, 'other.json'], /Uncommitted release inputs/);
  reject(root, [createCli, 'bundles', tag, 'studio/desktop', '--prepared', 'prepared.json', '--changelog', 'fake.md'], /Cannot override/);
});

test('verification detects missing, extra, stale and malformed translated text, changed default, and wrong candidate version', async (t) => {
  const { root } = await fixture(t);
  prepare(root);
  create(root);
  const original = await json(root, 'bundles/latest.json');
  for (const delta of [
    { version: '0.2.10' }, { notes: '' }, { notes_i18n: null }, { notes_i18n: undefined },
    { notes_i18n: { 'en-US': notes } }, { notes_i18n: { ...translations, 'zh-CN': 'extra' } },
    { notes_i18n: { ...translations, 'ja-JP': 'old version' } },
  ]) {
    await saveJson(root, 'candidate.json', { ...original, ...delta });
    reject(root, verifyArgs('stable', tag, 'candidate.json'), /differ from the prepared release/);
  }
  const wrongRepo = structuredClone(original);
  wrongRepo.platforms['windows-x86_64'].url = wrongRepo.platforms['windows-x86_64'].url.replace('/studio/desktop/', '/other/desktop/');
  await saveJson(root, 'candidate.json', wrongRepo);
  reject(root, [...verifyArgs('stable', tag, 'candidate.json'), 'studio/desktop'], /of studio\/desktop/);
  node(root, ...verifyArgs(), 'studio/desktop');
  const prepared = await json(root, 'prepared.json');
  await saveJson(root, 'prepared.json', { ...prepared, notes: 'default differs from English' });
  reject(root, verifyArgs(), /invalid default fallback/);
  await saveJson(root, 'prepared.json', { ...prepared, source: { ...prepared.source, commit: 'c'.repeat(40) } });
  reject(root, verifyArgs(), /source identity/);
});

test('nightly is pinned to package SemVer and independent checkout identity, not the tag, a later checkout or another channel', async (t) => {
  const { root } = await fixture(t);
  prepare(root, 'nightly', 'nightly');
  create(root, 'nightly', 'latest-nightly.json');
  node(root, ...verifyArgs('nightly', 'nightly', 'bundles/latest-nightly.json'));
  const nightly = await json(root, 'bundles/latest-nightly.json');
  assert.equal(nightly.version, version);
  assert.match(nightly.platforms['windows-x86_64'].url, /\/download\/nightly\//);
  const wrongChannel = structuredClone(nightly);
  wrongChannel.platforms['windows-x86_64'].url = wrongChannel.platforms['windows-x86_64'].url.replace('/nightly/', `/${tag}/`);
  await saveJson(root, 'candidate.json', wrongChannel);
  reject(root, verifyArgs('nightly', 'nightly', 'candidate.json'), /asset URLs do not target nightly/);
  reject(root, verifyArgs('stable', tag, 'bundles/latest-nightly.json'), /source identity/);
  reject(root, [preparedCli, 'prepare', 'nightly', tag, 'bad.json'], /channel\/tag/);
  reject(root, [preparedCli, 'prepare', 'stable', 'v9.0.0', 'bad.json'], /does not match package/);
  await saveJson(root, 'candidate.json', { ...nightly, version: 'nightly' });
  reject(root, verifyArgs('nightly', 'nightly', 'candidate.json'), /differ from the prepared release/);
  commit(root); // Different commit with the same version and notes.
  reject(root, verifyArgs('nightly', 'nightly', 'bundles/latest-nightly.json'), /source identity/);
});

test('legacy changelog fallback and an absent authored locale map survive prepare / create / verify even in a dry run', async (t) => {
  const { root } = await fixture(t, {});
  prepare(root, 'dry-run');
  create(root);
  node(root, ...verifyArgs('dry-run'));
  const legacy = await json(root, 'bundles/latest.json');
  assert.equal(legacy.notes, '- Actual technical change.');
  assert.ok(!Object.hasOwn(legacy, 'notes_i18n'));
  await saveJson(root, 'candidate.json', { ...legacy, notes: 'DCC Buddy v0.2.1', notes_i18n: {} });
  reject(root, verifyArgs('dry-run', tag, 'candidate.json'), /differ from the prepared release/);
});

test('PR preflight validates upcoming version folders while ignoring repository guides', async (t) => {
  const { root } = await fixture(t);
  const noteRoot = path.join(root, 'release-notes');
  await writeFile(path.join(noteRoot, 'README.zh-CN.md'), 'Authoring guide');
  const upcoming = path.join(noteRoot, '1.0.0');
  await mkdir(upcoming);
  await writeFile(path.join(upcoming, 'zh-CN.md'), '');
  reject(root, [preparedCli, 'validate'], /invalid release note/);
  await writeFile(path.join(upcoming, 'zh-CN.md'), '新的功能');
  assert.match(node(root, preparedCli, 'validate'), /Validated 2/);
  await mkdir(path.join(noteRoot, 'v1.2.0'));
  reject(root, [preparedCli, 'validate'], /canonical release version/);
});
