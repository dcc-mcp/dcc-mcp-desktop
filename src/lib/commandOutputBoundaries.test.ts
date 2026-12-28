import { describe, expect, it } from 'vitest';
import { commandSummary, parseReceiptCapability, type ToolOutputRef } from './commandReceipts';
import { outputPage, type OutputCursor } from './workspaceReceipts';

const grant: ToolOutputRef = {
  id: 'qa', session_id: 'session', run_id: 'run', file: 'tool-output.txt', version: 1,
  sha256: 'fixture', bytes: 40000, chars: 20000, read_token: 'qa-only-read-marker',
};
const start = { line: 0, offset: 0 };
function page(lines: string[], cursor: OutputCursor = start, next?: OutputCursor) {
  return outputPage({
    id: grant.id, file: grant.file, version: grant.version, lines, start_line: cursor.line,
    truncated: !!next, next_line: next?.line, next_char_offset: next?.offset,
  }, grant, cursor);
}
const userinfo = 'https://' + 'reader:';
const host = '@example.invalid/fixture';

// Only synthetic delimiter fragments and QA markers are used as test data.
function testDelimiter(edge: 'BEGIN' | 'END', kind = '') {
  return '-----' + edge + ' ' + kind + 'PRIVATE KEY-----';
}

describe('bounded output redaction', () => {
  it('masks clipped userinfo in the capability reason without hiding ordinary long paths', () => {
    const reason = (text: string) => parseReceiptCapability({ status: 'partial', reason: text })!.reason!;
    const clipped = reason('before ' + userinfo + 'QA_SEGMENT'.repeat(160) + host);
    expect(clipped.includes('QA_SEGMENT')).toBe(false);
    expect(clipped).toContain('before ');
    expect(clipped).toContain('[redacted]');
    const ordinary = 'https://' + 'example.invalid/' + 'a'.repeat(1500);
    expect(reason(ordinary) === ordinary.slice(0, 1024)).toBe(true);
  });

  it.each(['\x1b[38;5;42m', '\x1b]0;qa-title\x07', '\x1b]0;qa-title\x1b\\'])(
    'never displays either side of a grant split inside a terminal escape %#', escape => {
      const left = 'qa-only-';
      const right = 'read-marker';
      for (let cut = 1; cut < escape.length; cut++) {
        const prefix = left + escape.slice(0, cut);
        const next = { line: 1, offset: Array.from(prefix).length };
        const a = page(['line one', prefix], start, next);
        const b = page([escape.slice(cut) + right, 'line three'], a.next!);
        expect(a.text.includes(left)).toBe(false);
        expect(b.text.includes(right)).toBe(false);
        expect(a.text.startsWith('line one\n')).toBe(true);
        expect(b.text.endsWith('\nline three')).toBe(true);
        expect(a.next).toMatchObject(next);
      }
    },
  );

  it('strips a partial color sequence before testing a bounded summary for a grant prefix', () => {
    const tail = 'qa-only-\x1b[3';
    const padding = '\x1b[0m'.repeat(Math.floor((1536 - tail.length) / 4));
    const summary = commandSummary((padding + tail).padStart(1536, ' ') + '1mread-marker', grant)!;
    expect(summary.truncated).toBe(true);
    expect(summary.text.includes('qa-only-')).toBe(false);
    expect(summary.text).toContain('[redacted]');
  });

  it.each([
    ['password="', '"'],
    ['--api-key ', ''],
    ['Authorization: Bearer ', ''],
    [userinfo, host],
    ['token=', '&public=1'],
  ])('withholds a sensitive value on either side of any character split %#', (label, end) => {
    const marker = 'QA_UNPRINTABLE';
    for (let cut = 0; cut < marker.length; cut++) {
      const prefix = label + marker.slice(0, cut);
      const a = page(['before', prefix], start, { line: 1, offset: prefix.length });
      const b = page([marker.slice(cut) + end, 'after'], a.next!);
      expect(a.text.startsWith('before\n')).toBe(true);
      if (cut) expect(a.text.includes(marker.slice(0, cut))).toBe(false);
      expect(b.text.split('\n')[0]).toBe('[redacted]');
      expect(b.text.endsWith('\nafter')).toBe(true);
      expect(JSON.stringify(a.next).includes('QA_')).toBe(false);
    }
  });

  it('suppresses an unowned continuation through its line break, including intermediate pages', () => {
    const mid = page(['QA_MIDDLE'], { line: 7, offset: 200 }, { line: 7, offset: 209 });
    expect(mid.text).toBe('[redacted]');
    const last = page(['QA_FINAL', 'complete', '', 'next'], mid.next!);
    expect(last.text).toBe('[redacted]\ncomplete\n\nnext');
    expect(last.next).toBeUndefined();
  });

  it('keeps a private-key block masked across whole-line and mid-line continuations', () => {
    const a = page(['before', testDelimiter('BEGIN'), 'QA_HEAD'], start, { line: 3, offset: 0 });
    const b = page(['QA_MIDDLE'], a.next!, { line: 3, offset: 9 });
    const c = page(['QA_SUFFIX', testDelimiter('END'), 'after'], b.next!);
    expect([a, b, c].every(part => !part.text.includes('QA_'))).toBe(true);
    expect(a.text).toContain('before');
    expect(c.text).toContain('after');
    expect(c.next).toBeUndefined();
  });

  it('does not treat an incidental one-character grant suffix as proof of a safe continuation', () => {
    const result = page(['rQA_UNKNOWN', 'public row'], { line: 3, offset: 42 });
    expect(result.text).toBe('[redacted]\npublic row');
  });

  it('keeps an interrupted control string hidden across more than one page', () => {
    const a = page(['public row', '\x1b]0;QA_START'], start, { line: 2, offset: 0 });
    const b = page(['QA_MIDDLE'], a.next!, { line: 3, offset: 0 });
    const c = page(['QA_END\x07', 'next public row'], b.next!);
    expect([a, b, c].every(part => !part.text.includes('QA_'))).toBe(true);
    expect(a.text).toContain('public row');
    expect(c.text).toContain('next public row');
  });

  it('keeps the body hidden if an opening private-key delimiter is itself split', () => {
    const a = page(['before', '-----BEGIN PRIVATE'], start, { line: 1, offset: 18 });
    const b = page([' KEY-----', 'QA_PRIVATE_ROW'], a.next!, { line: 3, offset: 0 });
    const c = page(['QA_LAST_ROW', testDelimiter('END'), 'after'], b.next!);
    expect([a, b, c].every(part => !part.text.includes('QA_'))).toBe(true);
    expect(c.text).toContain('after');
  });

  it('carries a quoted value across a page ending immediately after an escape', () => {
    const prefix = 'token="QA_START\\';
    const a = page([prefix], start, { line: 0, offset: prefix.length });
    const b = page(['" QA_MIDDLE', 'QA_END"', 'normal row'], a.next!);
    expect(b.text).toBe('[redacted]\nnormal row');
  });

  it('withholds the next row if an authorization scheme is separated from its value', () => {
    const a = page(['ordinary row', 'Authorization: Bearer'], start, { line: 2, offset: 0 });
    const b = page(['QA_CREDENTIAL', 'next public row'], a.next!);
    expect(b.text).toBe('[redacted]\nnext public row');
  });

  it('hides clipped token-shaped fragments even before the usual minimum length', () => {
    const prefix = 'status ' + 'sk-' + 'QA';
    const a = page([prefix], start, { line: 0, offset: prefix.length });
    expect(a.text.includes('QA')).toBe(false);
    expect(a.text).toContain('status ');
  });

  it('returns to normal output after the closing row and keeps safe page breaks readable', () => {
    const a = page(['alpha', '', 'beta'], start, { line: 3, offset: 0 });
    expect(a.text).toBe('alpha\n\nbeta');
    const b = page(['gamma', 'delta'], a.next!);
    expect(b.text).toBe('gamma\ndelta');
  });

  it('withholds a multiline value even when the opening quote is on the next page', () => {
    const a = page(['public row', 'password='], start, { line: 1, offset: 9 });
    const b = page(['"QA_FIRST', 'QA_MIDDLE'], a.next!, { line: 3, offset: 0 });
    const c = page(['QA_LAST"', 'after'], b.next!);
    expect([a, b, c].every(part => !part.text.includes('QA_'))).toBe(true);
    expect(c.text).toContain('after');
  });

  it('never treats an interrupted escape terminator as evidence that the following row is safe', () => {
    const a = page(['status', 'password=\x1b]0;QA_START'], start, { line: 2, offset: 0 });
    const b = page(['QA_TITLE', 'QA_MORE\x07QA_FIRST', 'public'], a.next!);
    expect([a, b].every(part => !part.text.includes('QA_'))).toBe(true);
    expect(b.text).toContain('public');
  });

  it('detects a private-key opener across every split in its header', () => {
    const header = testDelimiter('BEGIN');
    const footer = testDelimiter('END');
    for (let cut = 1; cut < header.length; cut++) {
      const a = page([header.slice(0, cut)], start, { line: 0, offset: cut });
      const b = page([header.slice(cut), 'QA_BODY'], a.next!, { line: 2, offset: 0 });
      const c = page(['QA_TAIL', footer, 'done'], b.next!);
      expect(b.text.includes('QA_BODY')).toBe(false);
      expect(c.text.includes('QA_TAIL')).toBe(false);
      expect(c.text).toContain('done');
    }
  });

  it('does not repeat an uncertain fragment if a marker overlaps a grant suffix', () => {
    const a = page(['before', 'qa-only-\x1b[1'], start, { line: 1, offset: 11 });
    const b = page(['rread-marker', 'after'], a.next!);
    expect(a.text.includes('qa-only-')).toBe(false);
    expect(b.text).toBe('[redacted]\nafter');
  });

  it.each(['', 'RSA '])('resumes readable rows after any split in a verified closing delimiter %#', kind => {
    const heading = testDelimiter('BEGIN', kind);
    const footer = testDelimiter('END', kind);
    for (let cut = 1; cut < footer.length; cut++) {
      const a = page(['before', heading, 'QA_BODY', footer.slice(0, cut)], start, { line: 3, offset: cut });
      const b = page([footer.slice(cut), 'next row', 'last row'], a.next!);
      expect(a.text.includes('QA_BODY')).toBe(false);
      expect(b.text).toBe('[redacted]\nnext row\nlast row');
    }
  });

  it('does not accept a partial or unrelated footer as the end of a protected block', () => {
    const a = page([testDelimiter('BEGIN'), 'QA_HEAD', '-----EN'], start, { line: 2, offset: 7 });
    const b = page(['D DATA-----', 'QA_BODY'], a.next!, { line: 4, offset: 0 });
    const c = page(['QA_LAST', testDelimiter('END'), 'after'], b.next!);
    expect([a, b, c].every(part => !part.text.includes('QA_'))).toBe(true);
    expect(c.text).toContain('after');
  });

  it('keeps a withheld fragment private across multiple pages even when a later fragment contains the grant', () => {
    const a = page(['token=QA_HEAD'], start, { line: 0, offset: 13 });
    const b = page(['QA_MIDDLE'], a.next!, { line: 0, offset: 22 });
    const c = page(['QA_TAIL ' + grant.read_token + ' QA_END', 'clear'], b.next!);
    expect(c.text).toBe('[redacted]\nclear');
  });

  it('keeps genuine complete rows when a long quoted assignment continues on the next page', () => {
    const a = page(['before', 'password="QA_FIRST'], start, { line: 2, offset: 0 });
    const b = page(['QA_MIDDLE', 'QA_LAST"', 'normal output'], a.next!);
    expect(a.text.includes('QA_')).toBe(false);
    expect(b.text.includes('QA_')).toBe(false);
    expect(b.text).toContain('normal output');
  });
});
