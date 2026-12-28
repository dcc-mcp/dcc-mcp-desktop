import { describe, expect, it } from 'vitest';
import {
  buildCommandDiagnosticPrompt, commandSummary, COMMAND_SUMMARY_MAX_CHARS,
  parseCommandReceipt, RECEIPT_SCHEMA, redactCommandOutput, type ToolOutputRef,
} from './commandReceipts';
import { outputPage } from './workspaceReceipts';

const grant: ToolOutputRef = {
  id: 'log', version: 1, file: 'tool-output.txt', sha256: 'fixture', bytes: 9000, chars: 9000,
  session_id: 'chat', run_id: 'run', read_token: 'qa-grant.+_42-XYZ',
};
const page = { id: grant.id, version: 1, file: grant.file, start_line: 0 };
const first = { line: 0, offset: 0 };

describe('command output masking', () => {
  it.each([
    ['PASSWORD=first\\ second cmd', 'PASSWORD=[redacted] cmd'],
    ["SECRET='first'\\''second' cmd", 'SECRET=[redacted] cmd'],
    ['--api-key "first\\" part"suffix\\;end; next', '--api-key [redacted]; next'],
    ['token=bare" middle "\'end\'&safe=1', 'token=[redacted]&safe=1'],
    ['{"password": "two words", "ok": 1}', '{"password": [redacted], "ok": 1}'],
    ["secret='two words' cmd", 'secret=[redacted] cmd'],
    ['password="partial\\', 'password=[redacted]'],
  ])('masks the complete shell or quoted value %#', (input, expected) => {
    expect(redactCommandOutput(input)).toBe(expected);
  });

  it('consumes long separators even when the 32 KiB task file ends without a value', () => {
    // Exercise the worst no-match inputs directly. Do not tie correctness to the CI clock.
    for (const length of [8000, 16000, 32760]) {
      const empty = 'password' + ' '.repeat(length);
      expect(redactCommandOutput(empty) === empty).toBe(true);
    }
    const prefix = 'password ' + '=' + '\t'.repeat(32750);
    expect(redactCommandOutput(prefix) === prefix).toBe(true);
    expect(redactCommandOutput(prefix + 'sample') === prefix + '[redacted]').toBe(true);
  });

  it('masks userinfo whose closing delimiter lies outside the bounded preview and prompt', () => {
    const marker = 'qa-clipped-segment';
    const summary = 'failed https://reader:' + marker.repeat(120) + '@example.invalid/task';
    const receipt = parseCommandReceipt({
      schema: RECEIPT_SCHEMA, command_id: 'cmd', run_id: 'run', attempt: 1,
      state: 'exited', exit_code: 1, output_summary: summary,
    })!;
    expect(receipt.output_bounded).toBe(true);
    expect(receipt.output_summary?.includes(marker)).toBe(false);
    expect(receipt.output_summary).toContain('failed https://[redacted]');
    expect(buildCommandDiagnosticPrompt({ ...receipt, output_summary: summary }).includes(marker)).toBe(false);
    expect(commandSummary('https://reader:sample@example.invalid/a', null)?.text)
      .toBe('https://[redacted]@example.invalid/a');
    const ordinary = 'http://localhost:8080/long/' + 'x'.repeat(2000);
    expect(commandSummary(ordinary, null)).toEqual({ text: ordinary.slice(0, COMMAND_SUMMARY_MAX_CHARS), truncated: true });
  });

  it('hides both halves of every grant split at the 8,000-character boundary without moving the cursor', () => {
    for (let cut = 1; cut < grant.read_token.length; cut++) {
      const before = 'x'.repeat(8000 - cut);
      const head = outputPage({
        ...page, lines: [before + grant.read_token.slice(0, cut)],
        truncated: true, next_line: 0, next_char_offset: 8000,
      }, grant, first);
      expect(head.next).toEqual({ line: 0, offset: 8000 });
      expect(head.text.slice(before.length)).toBe('[redacted]');
      expect(head.text.startsWith(before)).toBe(true);
      const tail = outputPage({
        ...page, lines: [grant.read_token.slice(cut) + ' continued'], truncated: false,
      }, grant, { line: 0, offset: 8000 });
      expect(tail).toEqual({ text: '[redacted] continued', next: undefined });
    }
  });

  it('keeps complete lines and ordinary continuations readable', () => {
    const rows = ['XYZ report', 'qa-grant.'];
    const full = outputPage({ ...page, lines: rows, truncated: false }, grant, first);
    expect(full.text).toBe(rows.join('\n'));
    expect(outputPage({ ...page, lines: ['plain ' + grant.read_token + ' end'], truncated: false },
      grant, { line: 0, offset: 8000 }).text).toBe('plain [redacted] end');
  });

  it('uses the original character offsets when ANSI codes and non-BMP characters precede a split', () => {
    const head = 'qa-\x1b[32mgrant';
    const padding = '🍂'.repeat(8000 - head.length);
    const left = outputPage({
      ...page, lines: [padding + head], truncated: true, next_line: 0, next_char_offset: 8000,
    }, grant, first);
    expect(left.next).toEqual({ line: 0, offset: 8000 });
    expect(left.text === padding + '[redacted]').toBe(true);
    const right = outputPage({
      ...page, lines: ['\x1b[0m.+_42-XYZ complete'], truncated: false,
    }, grant, left.next!);
    expect(right.text).toBe('[redacted] complete');
  });

  it('covers short interior ranges and overlapping copies of the same grant', () => {
    const repeated = { ...grant, read_token: 'abcabc' };
    const middle = (text: string) => outputPage({
      ...page, lines: [text], truncated: true, next_line: 0, next_char_offset: 8000 + text.length,
    }, repeated, { line: 0, offset: 8000 }).text;
    expect(middle('bcab')).toBe('[redacted]');
    expect(middle('abcabcabc')).toBe('[redacted]');
    expect(middle('bc / abcabc / ab')).toBe('[redacted] / [redacted] / [redacted]');
  });

  it('masks a clipped grant even when control stripping moves it into the visible preview', () => {
    const summary = '\x1b[31m'.repeat(306) + grant.read_token + ' done';
    expect(commandSummary(summary, grant)).toEqual({ text: '[redacted]', truncated: true });
  });
});
