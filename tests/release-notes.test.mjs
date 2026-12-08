import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { changelogSection, githubReleaseBody, releaseVersion, resolveReleaseNotes } from '../scripts/ci/release-notes.mjs';

const repo = fileURLToPath(new URL('../', import.meta.url));
const notesCli = path.join(repo, 'scripts/ci/release-notes.mjs');
const manifestCli = path.join(repo, 'scripts/ci/create-updater-manifest.mjs');
const run = (cwd, ...args) => spawnSync(process.execPath, args, { cwd, encoding: 'utf8' });
async function fixture(t, version = '0.1.3') {
  const root = await mkdtemp(path.join(os.tmpdir(), 'desktop-release-notes-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, 'release-notes'));
  await writeFile(path.join(root, 'package.json'), JSON.stringify({ version }));
  const dir = path.join(root, 'release-notes', version);
  const note = async (locale, text) => {
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, `${locale}.md`), text);
  };
  return { root, dir, note };
}

const changelog = `# Changelog

## [0.1.30](https://example.test/30) (2030-03-01)
- Thirty, not three.
## [0.1.3-rc.10](https://example.test/rc10)
- Candidate ten.
## [v0.1.3-rc.1+build.2](https://example.test/rc1)
- Exact prerelease and build.
## [0.1.3](https://example.test/3) (2030-02-20)

### Fixes

- Three.

## Unreleased
- Future.
## v0.1.2 - 2030-02-10
- Legacy.
`;

test('extracts only an exact version section from linked, legacy and prerelease headings', () => {
  assert.equal(changelogSection(changelog, '0.1.3'), '### Fixes\n\n- Three.');
  assert.equal(changelogSection(changelog, '0.1.2'), '- Legacy.');
  assert.equal(changelogSection(changelog, '0.1.3-rc.1+build.2'), '- Exact prerelease and build.');
  assert.equal(changelogSection(changelog, '0.1.3-rc.1'), '');
  assert.equal(changelogSection(changelog, '0.1.1'), '');
  assert.equal(changelogSection('## [0.1.3] - date\n\n## 0.1.2\nold\n', '0.1.3'), '');
  const excerpt = changelogSection(`## 1.0.0\n${'文'.repeat(20000)}`, '1.0.0');
  assert.ok(excerpt.endsWith('…') && !excerpt.includes('\uFFFD'));
  assert.ok(Buffer.byteLength(excerpt) <= 16384);
});

test('exact authored files beat fallback; omissions are not labeled as translations', async (t) => {
  const { root, note } = await fixture(t);
  await writeFile(path.join(root, 'CHANGELOG.md'), changelog);
  assert.deepEqual(await resolveReleaseNotes('v0.1.3', { root }), { notes: '### Fixes\n\n- Three.' });
  await note('ja-JP', '  日本語\r\n');
  assert.deepEqual(await resolveReleaseNotes('0.1.3', { root }), { notes: '### Fixes\n\n- Three.', notes_i18n: { 'ja-JP': '日本語' } });
  await note('en-US', '- Handwritten English');
  assert.deepEqual(await resolveReleaseNotes('0.1.3', { root }), { notes: '- Handwritten English', notes_i18n: { 'en-US': '- Handwritten English', 'ja-JP': '日本語' } });
  assert.deepEqual(await resolveReleaseNotes('0.1.31', { root }), { notes: '' });
  await rm(path.join(root, 'CHANGELOG.md'));
  assert.deepEqual(await resolveReleaseNotes('0.2.0', { root }), { notes: '' });
});

test('only valid SemVer versions can select a directory', () => {
  assert.equal(releaseVersion('v0.2.0-rc.1+windows.19'), '0.2.0-rc.1+windows.19');
  for (const input of ['nightly', '../0.1.3', '0.1.3/other', '0.1.3\\other', '0.1.3\ntag=foo', '0.1.3\n', '0.01.3', '0.1.3-01', '0.1.3+', 'v1', '1.2.3-☃', 'v0.1.3' + '.'.repeat(300)]) {
    assert.throws(() => releaseVersion(input), /Expected a semantic version/);
  }
});

test('an authored directory cannot silently publish a typo, empty/unfinished note, invalid UTF-8 or oversized file', async (t) => {
  const { root, dir, note } = await fixture(t);
  const resolve = () => resolveReleaseNotes('0.1.3', { root });
  await mkdir(dir);
  await assert.rejects(resolve, /Empty release notes directory/);
  await note('zh', 'wrong filename');
  await assert.rejects(resolve, /Unsupported release note/);
  await rm(path.join(dir, 'zh.md'));
  for (const invalid of [' \r\n', '<!-- still drafting -->', 'text\u0000', 'hello\n<!-- dcc-buddy:release-highlights -->', '<!-- TEMPLATE: replace me -->\n- TBD']) {
    await note('en-US', invalid);
    await assert.rejects(resolve, /invalid release note/);
  }
  await note('en-US', Buffer.from([0xc3, 0x28]));
  await assert.rejects(resolve, /UTF-8|utf-8/i);
  await note('en-US', 'x'.repeat(16384));
  assert.equal((await resolve()).notes.length, 16384);
  await note('zh-CN', '中'.repeat(5500));
  await assert.rejects(resolve, /exceeds 16384 bytes/);
});

test('does not follow linked notes directories, or symlinked Markdown on Unix', async (t) => {
  const { root, dir } = await fixture(t);
  const outside = path.join(root, 'unrelated');
  await mkdir(outside);
  await writeFile(path.join(outside, 'en-US.md'), 'unrelated text');
  await symlink(outside, dir, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(() => resolveReleaseNotes('0.1.3', { root }), /Expected a directory/);
  // File symlinks need optional privileges on Windows; the junction case above does not.
  if (process.platform === 'win32') return;
  await rm(dir);
  await mkdir(dir);
  await symlink(path.join(outside, 'en-US.md'), path.join(dir, 'en-US.md'));
  await assert.rejects(() => resolveReleaseNotes('0.1.3', { root }), /Unsupported release note/);
});

test('scaffold does not overwrite, and preview is the same offline payload as the resolver', async (t) => {
  const { root, note } = await fixture(t);
  await copyFile(path.join(repo, 'release-notes/TEMPLATE.md'), path.join(root, 'release-notes/TEMPLATE.md'));
  assert.equal(run(root, notesCli, 'scaffold', 'v0.1.3', 'en-US', 'zh-CN').status, 0);
  assert.notEqual(run(root, notesCli, 'preview', '0.1.3').status, 0);
  await note('en-US', 'New workbench.');
  await note('zh-CN', '新工作台。');
  assert.notEqual(run(root, notesCli, 'scaffold', '0.1.3').status, 0);
  assert.deepEqual(JSON.parse(run(root, notesCli, 'preview', '0.1.3').stdout), {
    notes: 'New workbench.', notes_i18n: { 'en-US': 'New workbench.', 'zh-CN': '新工作台。' },
  });
});

test('stable and rolling nightly use the real candidate version and keep the signed asset intact', async (t) => {
  const version = '0.1.4-rc.1';
  const { root, note } = await fixture(t, version);
  await note('en-US', 'Candidate notes.');
  await note('ja-JP', '候補版。');
  const artifacts = path.join(root, 'artifacts');
  await mkdir(artifacts);
  const installer = 'DCC Buddy-setup.exe';
  await writeFile(path.join(artifacts, installer), 'test-only bundle');
  await writeFile(path.join(artifacts, `${installer}.sig`), 'fixture signature');
  const expectedNotes = await resolveReleaseNotes(version, { root });
  for (const [tag, output] of [[`v${version}`, 'latest.json'], ['nightly', 'latest-nightly.json'], ['nightly', 'latest-nightly.json']]) {
    const result = run(root, manifestCli, artifacts, tag, 'studio/desktop', '--allow-partial', '--output', output);
    assert.equal(result.status, 0, result.stderr);
    const { version: candidate, platforms, pub_date, ...notes } = JSON.parse(await readFile(path.join(artifacts, output), 'utf8'));
    assert.equal(candidate, version); // A repeated nightly with unchanged binaries is not a newer SemVer.
    assert.ok(!Number.isNaN(Date.parse(pub_date)));
    assert.deepEqual(notes, expectedNotes);
    assert.deepEqual(platforms, { 'windows-x86_64': { url: `https://github.com/studio/desktop/releases/download/${tag}/DCC.Buddy-setup.exe`, signature: 'fixture signature' } });
  }
  assert.notEqual(run(root, manifestCli, artifacts, '../nightly', 'studio/desktop', '--allow-partial').status, 0);
});

test('GitHub summary is the manifest copy, retains technical notes and manual edits, and is idempotent', () => {
  const manifest = { notes: 'English.', notes_i18n: { 'en-US': 'English.', 'zh-CN': '中文。', 'ja-JP': '日本語。' } };
  const technical = '### Fixes\n- Release-please item (#1)\n\n**Full changelog:** [compare](https://example.test/compare)';
  const body = githubReleaseBody(manifest, technical);
  assert.ok(body.endsWith(technical));
  for (const text of Object.values(manifest.notes_i18n)) assert.equal(body.split(text).length, 2);
  assert.equal(githubReleaseBody(manifest, body), body);
  const rerun = githubReleaseBody({ notes_i18n: { 'ja-JP': '更新版。' } }, `${body}\nManual postscript.`);
  assert.ok(!rerun.includes('English.') && !rerun.includes('中文。') && rerun.includes('更新版。'));
  assert.ok(rerun.endsWith(`${technical}\nManual postscript.`));
  assert.equal(githubReleaseBody({ notes: technical }, technical), technical);
  assert.equal(githubReleaseBody({ notes: '' }, body), technical);
  assert.throws(() => githubReleaseBody(manifest, '<!-- dcc-buddy:release-highlights -->\nManual!'), /Ambiguous/);
});
