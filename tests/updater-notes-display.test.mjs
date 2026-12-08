import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const { outputFiles } = await esbuild.build({
  entryPoints: [fileURLToPath(new URL('../src/components/updater/selectReleaseNotes.ts', import.meta.url))],
  bundle: true, format: 'esm', write: false,
});
const { selectReleaseNotes, noteBlocks, inlineParts } = await import(
  `data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`
);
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
});

test('caps protect display bytes and line count without splitting UTF-8 characters', () => {
  const result = selectReleaseNotes('en-US', null, 'a' + '😀'.repeat(5000));
  assert.ok(Buffer.byteLength(result.text, 'utf8') <= 16384);
  assert.equal(result.text.includes('\uFFFD'), false);
  assert.equal(result.truncated, true);
  const manyLines = selectReleaseNotes('ja-JP', null, '# Heading\r\n' + '- Line\n'.repeat(10000));
  assert.equal(manyLines.text.split('\n').length, 256);
  assert.equal(manyLines.truncated, true);
  assert.equal(noteBlocks(manyLines.text).length, 2);
});

test('release notes support simple headings, lists and inline styles, but no actionable markup', () => {
  assert.deepEqual(noteBlocks('### Changes\n\n- Changed\n* Fixed\n1. Next\nHello'), [
    { kind: 'heading', text: 'Changes' }, { kind: 'ul', items: ['Changed', 'Fixed'] },
    { kind: 'ol', items: ['Next'] }, { kind: 'paragraph', text: 'Hello' },
  ]);
  assert.deepEqual(inlineParts('[issue](https://example.invalid)![preview](https://example.invalid/img)'), [
    { kind: 'text', text: 'issue' }, { kind: 'text', text: 'preview' },
  ]);
  assert.deepEqual(inlineParts('**Bold**`cmd`*term*<button>'), [
    { kind: 'strong', text: 'Bold' }, { kind: 'code', text: 'cmd' },
    { kind: 'em', text: 'term' }, { kind: 'text', text: '<button>' },
  ]);
});
