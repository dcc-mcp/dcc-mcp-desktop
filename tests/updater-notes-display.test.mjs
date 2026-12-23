import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';
import { createRequire, Module } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const { outputFiles } = await esbuild.build({
  entryPoints: [fileURLToPath(new URL('../src/components/updater/selectReleaseNotes.ts', import.meta.url))],
  bundle: true, format: 'esm', write: false,
});
const { selectReleaseNotes } = await import(
  `data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`
);
const filename = fileURLToPath(new URL('./release-note-renderer.cjs', import.meta.url));
const rendering = await esbuild.build({
  entryPoints: [fileURLToPath(new URL('../src/components/updater/ReleaseNotesMarkdown.tsx', import.meta.url))],
  bundle: true, platform: 'node', format: 'cjs', jsx: 'automatic', write: false,
  external: ['react', 'react/jsx-runtime'], loader: { '.css': 'empty' },
});
const fixture = new Module(filename);
fixture.require = createRequire(filename);
fixture._compile(rendering.outputFiles[0].text, filename);
const { ReleaseNotesMarkdown, ReleaseNotesSummary } = fixture.exports;
const render = (text, Component = ReleaseNotesMarkdown) => renderToStaticMarkup(createElement(Component, { text }));
const published = { 'en-US': 'English', 'ja-JP': '日本語', 'zh-CN': '简体中文' };

test('release-note preference: exact, compatible language/script, labeled English, legacy, empty', () => {
  for (const [requested, language, fallback] of [
    ['ja-jp', 'ja-JP', false], ['ja', 'ja-JP', true], ['en-GB', 'en-US', true],
    ['zh-Hans', 'zh-CN', true], ['zh-SG', 'zh-CN', true], ['zh-TW', 'en-US', true],
    ['zh-Hant-CN', 'en-US', true], ['zh-HK', 'en-US', true], ['fr', 'en-US', true],
    ['not/a/locale', 'en-US', true],
  ]) {
    assert.deepEqual(selectReleaseNotes(requested, published, 'legacy'), {
      text: published[language], language, fallback, truncated: false,
    });
  }
  assert.equal(selectReleaseNotes('ja-JP', { 'ja-JP': '   ', 'en-US': 'Older English' }, 'legacy').text, 'Older English');
  assert.deepEqual(selectReleaseNotes('ja-JP', { 'zh-CN': '简体中文' }, 'Legacy version'), {
    text: 'Legacy version', fallback: true, truncated: false,
  });
  assert.deepEqual(selectReleaseNotes('ja-JP', null, '\n '), { text: '', fallback: false, truncated: false });
  // A long run of leading blank lines must not consume the line budget and
  // masquerade as non-empty content after truncation.
  const leadingBlank = '\n'.repeat(256) + 'Actual notes';
  assert.deepEqual(selectReleaseNotes('en-US', { 'en-US': leadingBlank, 'zh-CN': '中文说明' }, 'legacy'), {
    text: 'Actual notes', language: 'en-US', fallback: false, truncated: false,
  });
  assert.deepEqual(selectReleaseNotes('en-US', null, '\n'.repeat(256)), {
    text: '', fallback: false, truncated: false,
  });
  assert.equal(selectReleaseNotes('en-US', null, '\n\n    **literal**').text, '    **literal**');
});

test('caps protect display bytes and line count without splitting UTF-8 characters', () => {
  const result = selectReleaseNotes('en-US', null, 'a' + '😀'.repeat(5000));
  assert.ok(Buffer.byteLength(result.text, 'utf8') <= 16384);
  assert.equal(result.text.includes('\uFFFD'), false);
  assert.equal(result.truncated, true);
  const manyLines = selectReleaseNotes('ja-JP', null, '# Heading\r\n' + '- Line\n'.repeat(10000));
  assert.equal(manyLines.text.split('\n').length, 256);
  assert.equal(manyLines.truncated, true);
  assert.equal((render(manyLines.text).match(/<li>/g) || []).length, 255);
  const limitedDirect = render('aaaa\n'.repeat(2000) + 'LAST SECTION');
  assert.doesNotMatch(limitedDirect, /LAST SECTION/);
});

test('GFM release notes keep hierarchy, paragraph boundaries and nested lists', () => {
  const html = render('### Changes\n\n#### Details\n\nFirst paragraph\nwraps here.\n\nSecond paragraph.\n\n- Parent\n  1. Nested step\n  2. Next step\n- Final item\n\n> **Bold** with *emphasis* and ~~old wording~~.\n\nInline `git status`.\n\n```shell\ngit status --short\n```');
  assert.match(html, /<h4>Changes<\/h4>\s*<h5>Details<\/h5>/);
  assert.match(html, /<p>First paragraph\nwraps here\.<\/p>\s*<p>Second paragraph\.<\/p>/);
  assert.match(html, /<ul>\s*<li>Parent\s*<ol>\s*<li>Nested step<\/li>\s*<li>Next step<\/li>\s*<\/ol>\s*<\/li>\s*<li>Final item/);
  assert.match(html, /<blockquote>\s*<p><strong>Bold<\/strong> with <em>emphasis<\/em> and <del>old wording<\/del>/);
  assert.match(html, /<code>git status<\/code>/);
  assert.match(html, /<pre><code[^>]*>git status --short\n<\/code><\/pre>/);
});

test('GFM table has accessible overflow and task list markers are static', () => {
  const html = render('| Feature | Status |\n| --- | --- |\n| Release | Ready |\n\n- [x] Complete item\n- [ ] Planned item');
  assert.match(html, /class="release-notes-table-wrap" role="region" tabindex="0" aria-label="Release notes table"/i);
  assert.match(html, /<table>\s*<thead>\s*<tr>\s*<th>Feature<\/th>/);
  assert.match(html, /<tbody>\s*<tr>\s*<td>Release<\/td>/);
  assert.match(html, /role="img" aria-label="Completed">☑/);
  assert.match(html, /role="img" aria-label="Not completed">☐/);
  assert.doesNotMatch(html, /<(?:button|input|a)\b/i);
});

test('link text, reference link text, image alt and literal HTML stay inert, including during SSR', () => {
  const html = render('[issue](https://example.invalid) ![preview](https://example.invalid/image) [details][ref]\n\n[ref]: https://example.invalid/version\n\nLiteral <button>label</button> and <img src="example.invalid/sample">.');
  assert.match(html, /issue preview details/);
  assert.match(html, /&lt;button&gt;label&lt;\/button&gt;/);
  assert.match(html, /&lt;img src=/);
  assert.doesNotMatch(html, /<(?:a|img|link|script|iframe|embed|form|input|button|audio|video)\b|\b(?:src|href)="/i);
  assert.doesNotMatch(html, /https:\/\/example\.invalid/);
});

test('collapsed summary is bounded prose from GFM, not raw Markdown or a URL', () => {
  const summary = render('### Changes\n\n```sh\ngit status\n```\n\n> [Release guide](https://example.invalid) adds **offline** previews and `v1` support.\n\n- More details', ReleaseNotesSummary);
  assert.equal(summary, 'Release guide adds offline previews and v1 support.');
  assert.equal(render('## Fallback title\n\n<https://example.invalid/path>', ReleaseNotesSummary), 'Fallback title');
  assert.equal(render('```sh\ngit log --oneline\n```', ReleaseNotesSummary), 'git log --oneline');
});

test('unusually complex documents use readable bounded plain text instead of a deep or dense DOM', () => {
  // A normal maintenance checklist expanded into nested review sections.
  const text = Array.from({length: 22}, (_, depth) => '  '.repeat(depth) + '- Review section ' + depth).join('\n');
  const html = render(text);
  assert.match(html, /shown as plain text/);
  assert.match(html, /Review section 21/);
  assert.doesNotMatch(html, /<li>/);
});


test('release blockquotes keep normal formatting and deep ones downgrade to readable text', () => {
  const ordinary = render('>   Build notes\n>\n>   > More detail');
  assert.match(ordinary, /<blockquote>/);
  assert.match(ordinary, /More detail/);
  const deep = render('> '.repeat(24) + 'Release highlights');
  assert.match(deep, /shown as plain text/);
  assert.match(deep, /Release highlights/);
  assert.doesNotMatch(deep, /<blockquote>/);
});
