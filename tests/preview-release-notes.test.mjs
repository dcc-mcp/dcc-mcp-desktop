import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import { writePreview } from '../scripts/preview-release-notes.mjs';

const cli = fileURLToPath(new URL('../scripts/preview-release-notes.mjs', import.meta.url));
const run = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
const version = '1.0.0-rc.1+7';
async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'desktop-notes-proof-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = path.join(root, 'release-notes', version);
  const output = path.join(root, 'review.html');
  return {
    root, dir, output,
    async note(locale, text) {
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(dir, `${locale}.md`), text);
    },
    async render(tag = version) {
      await writePreview(tag, output, { root });
      return readFile(output, 'utf8');
    },
  };
}

function panel(html, locale) {
  const match = html.match(new RegExp(`<details [^>]*data-locale="${locale}"[^>]*>([\\s\\S]*?)</details>`));
  assert.ok(match, `missing panel for ${locale}`);
  return match[1];
}

test('CLI creates one offline HTML file from the maintained release, never overwrites it', async (t) => {
  const { output, root } = await fixture(t);
  const first = run('v0.1.3', '--output', output);
  assert.equal(first.status, 0, first.stderr);
  assert.ok(first.stdout.includes(pathToFileURL(output).href));
  const html = await readFile(output, 'utf8');
  assert.match(html, /<title>[^<]*v0\.1\.3<\/title>/);
  for (const locale of ['en-US', 'zh-CN', 'ja-JP']) {
    const view = panel(html, locale);
    assert.match(view, /class="source">Authored</);
    assert.ok(view.includes(`release-notes/0.1.3/${locale}.md`));
    assert.match(view, /class="release-notes-markdown">/);
  }
  assert.match(html, /<footer><h2>Release history<\/h2>/);
  assert.match(html, /class="origin"/);
  assert.match(html, /<style>[\s\S]*?\.release-notes-markdown/);
  assert.match(html, /Content-Security-Policy/i);
  const second = run('v0.1.3', '--output', output);
  assert.notEqual(second.status, 0);
  assert.match(second.stderr, /already exists/);
  assert.equal(await readFile(output, 'utf8'), html);
  assert.deepEqual(await readdir(root), ['review.html']);
});

test('authored and English fallback panels use the production GFM renderer, never active links or media', async (t) => {
  const f = await fixture(t);
  const unrelated = path.join(f.root, 'unrelated.txt');
  await writeFile(unrelated, 'SECRET-CONTENT-NOT-FOR-PREVIEW');
  const markdown = [
    '### Fixes', '', '> Faster **startup**.', '', '| Stage | Time |', '| --- | --- |', '| Open | 2s |', '',
    '```sh', 'dccmcp --version', '```', '',
    `[guide](https://assets.invalid/doc) ![local image label](${pathToFileURL(unrelated).href})`, '',
    '<script src="https://assets.invalid/injected.js"></script>',
  ].join('\n');
  await f.note('en-US', markdown);
  await f.note('ja-JP', '日本語の変更。');
  const html = await f.render();
  const en = panel(html, 'en-US'), zh = panel(html, 'zh-CN'), ja = panel(html, 'ja-JP');
  assert.match(en, /class="source">Authored</);
  assert.match(zh, /class="source">English fallback</);
  assert.match(zh, /lang="en-US"><div class="release-notes-markdown"/);
  assert.ok(zh.includes(`release-notes/${version}/en-US.md`));
  assert.match(ja, /日本語の変更。/);
  assert.doesNotMatch(ja, /Faster/);
  for (const view of [en, zh]) {
    for (const tag of ['blockquote', 'strong', 'table', 'pre', 'code']) assert.match(view, new RegExp(`<${tag}\\b`));
    assert.match(view, /local image label/);
  }
  const tags = html.match(/<[a-z][^>]*>/gi).join('\n');
  assert.doesNotMatch(tags, /<(?:a|script|img|iframe|link|base|object|form|button|input|video|audio)\b|\s(?:on\w+|href|src|action|srcset)=/i);
  assert.doesNotMatch(html.match(/<style>([\s\S]+?)<\/style>/)[1], /url\(|@import/i);
  assert.doesNotMatch(html, /SECRET-CONTENT-NOT-FOR-PREVIEW|https:\/\/assets\.invalid\/doc/);
  assert.equal(await readFile(path.join(f.dir, 'en-US.md'), 'utf8'), markdown);
  assert.deepEqual((await readdir(f.dir)).sort(), ['en-US.md', 'ja-JP.md']);
});

test('labels exact-version changelog and empty fallback separately; never substitutes release history', async (t) => {
  const f = await fixture(t);
  await f.note('ja-JP', '日本語。');
  await writeFile(path.join(f.root, 'CHANGELOG.md'), `## 1.0.0\n- Other version, not notes.\n## ${version}\n- Candidate only.\n`);
  const html = await f.render();
  assert.doesNotMatch(html, /Other version, not notes/);
  for (const language of ['zh-CN', 'en-US']) {
    const view = panel(html, language);
    assert.match(view, /class="source">Changelog fallback</);
    assert.ok(view.includes(`CHANGELOG.md · v${version}`));
    assert.match(view, /Candidate only\./);
  }
  assert.match(panel(html, 'ja-JP'), /class="source">Authored</);
  await rm(f.output);
  const empty = await f.render('2.0.0');
  for (const language of ['en-US', 'zh-CN', 'ja-JP']) assert.match(panel(empty, language), /class="source">No notes</);
  assert.match(panel(empty, 'en-US'), /No release notes were provided for this version/);
  assert.doesNotMatch(empty, /Candidate only|日本語。/);
  assert.match(empty, /<footer><h2>Release history/);
});

test('rejects missing/unsafe destinations and source directory aliases, invalid notes leave no output', async (t) => {
  const f = await fixture(t);
  await f.note('en-US', '<!-- TEMPLATE: still drafting -->');
  const alias = path.join(f.root, 'alias');
  await symlink(f.dir, alias, process.platform === 'win32' ? 'junction' : 'dir');
  for (const dir of [f.dir, alias]) {
    await assert.rejects(writePreview(version, path.join(dir, 'draft.html'), { root: f.root }), /outside the release-notes/);
  }
  const md = path.join(f.dir, 'en-US.md');
  await assert.rejects(writePreview(version, md, { root: f.root }), /new .html/);
  await assert.rejects(f.render, /invalid release note/);
  await assert.rejects(readFile(f.output), { code: 'ENOENT' });
  assert.deepEqual(await readdir(f.dir), ['en-US.md']);
  assert.equal(await readFile(md, 'utf8'), '<!-- TEMPLATE: still drafting -->');
  assert.notEqual(run('0.1.3').status, 0);
  assert.notEqual(run('../other', '--output', f.output).status, 0);
  assert.equal(run('--help').status, 0);
});
