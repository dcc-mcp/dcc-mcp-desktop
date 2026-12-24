import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  compareWithBaseline,
  findHardcodedColors,
  isColorScannedFile,
} from './hardcodedColors';

const sourceDirectory = path.resolve(import.meta.dirname, '..');
const baselinePath = path.join(import.meta.dirname, 'hardcoded-colors.baseline.json');

function listFiles(directory: string): string[] {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = path.join(directory, entry.name);
    return entry.isDirectory() ? listFiles(entryPath) : [entryPath];
  });
}

function countHardcodedColors(): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const file of listFiles(sourceDirectory)) {
    const relativePath = path.relative(sourceDirectory, file).split(path.sep).join('/');
    if (!isColorScannedFile(relativePath)) {
      continue;
    }
    const count = findHardcodedColors(relativePath, fs.readFileSync(file, 'utf8')).length;
    if (count > 0) {
      counts[relativePath] = count;
    }
  }
  return counts;
}

describe('hardcodedColors ratchet gate', () => {
  it('adds no hardcoded colors beyond the recorded baseline', () => {
    const baseline = JSON.parse(fs.readFileSync(baselinePath, 'utf8')) as Record<string, number>;
    const counts = countHardcodedColors();
    if (process.env.UPDATE_COLOR_BASELINE === '1') {
      const sorted = Object.fromEntries(
        Object.keys(counts)
          .sort()
          .map((k) => [k, counts[k]]),
      );
      fs.writeFileSync(baselinePath, `${JSON.stringify(sorted, null, 2)}\n`, 'utf8');
      return;
    }
    expect(compareWithBaseline(counts, baseline)).toEqual([]);
  });

  it('flags arbitrary hex/rgba and Tailwind palette utilities while accepting --dcc-* tokens', () => {
    const bad = [
      'className="bg-[#1f2937] text-amber-500 border-emerald-400/30"',
      'className="shadow-[0_1px_2px_rgba(0,0,0,0.2)]"',
    ].join('\n');
    expect(findHardcodedColors('components/Sample.tsx', bad)).toEqual([
      { line: 1, match: 'bg-[#1f2937]', rule: 'arbitrary-color' },
      { line: 1, match: 'text-amber-500', rule: 'palette-utility' },
      { line: 1, match: 'border-emerald-400', rule: 'palette-utility' },
      { line: 2, match: 'shadow-[0_1px_2px_rgba(0,0,0,0.2)]', rule: 'arbitrary-color' },
    ]);

    const good = [
      'className="bg-[var(--dcc-card)] text-[var(--dcc-text)] border-[var(--dcc-divider)]"',
      'className="h-[28px] text-[12px] z-50"',
    ].join('\n');
    expect(findHardcodedColors('components/Sample.tsx', good)).toEqual([]);
  });

  it('enforces ratchet direction in both directions (blocks growth and requires lowering stale entries)', () => {
    expect(compareWithBaseline({ 'a.tsx': 2 }, { 'a.tsx': 2 })).toEqual([]);
    expect(compareWithBaseline({ 'a.tsx': 3, 'new.tsx': 1 }, { 'a.tsx': 2 })).toEqual([
      'a.tsx: 3 hardcoded colors, baseline allows 2. Use a --dcc-* token.',
      'new.tsx: 1 hardcoded colors, baseline allows 0. Use a --dcc-* token.',
    ]);
    expect(compareWithBaseline({ 'a.tsx': 1 }, { 'a.tsx': 2, 'gone.tsx': 4 })).toEqual([
      'a.tsx: down to 1 (baseline 2). Lower its entry in hardcoded-colors.baseline.json.',
      'gone.tsx: now clean. Remove it from hardcoded-colors.baseline.json.',
    ]);
  });
});
