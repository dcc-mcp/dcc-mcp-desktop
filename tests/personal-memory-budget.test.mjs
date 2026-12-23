import assert from 'node:assert/strict';
import test from 'node:test';
import { personalMemoryBudget } from '../src/lib/personalMemoryBudget.ts';

test('legacy byte gauge uses the returned limit and the saved index line count', () => {
  const gauge = { used_bytes: 96, max_bytes: 65536, ratio: 0.0015 };
  assert.deepEqual(personalMemoryBudget(gauge, '# Index\n\n- Sample\n'), {
    label: '3 / 200 lines · 0.1 / 64 KB', pct: 0.15,
  });
});

test('complete current fields take precedence over aliases and saved text, including zero', () => {
  const gauge = { lines: 0, max_lines: 80, bytes: 0, max_bytes: 8192, pct: 0,
    used_lines: 4, used_bytes: 200, ratio: 0.7 };
  assert.deepEqual(personalMemoryBudget(gauge, 'other'), {
    label: '0 / 80 lines · 0.0 / 8 KB', pct: 0,
  });
});

test('missing counts follow UTF-8 byte length and Rust line endings', () => {
  const text = '好'.repeat(1024) + '\r\n\r\nend\n';
  assert.deepEqual(personalMemoryBudget({}, text), {
    label: '3 / 200 lines · 3.0 / 24 KB', pct: 13,
  });
  assert.equal(personalMemoryBudget(null, 'one\ntwo').label, '2 / 200 lines · 0.0 / 24 KB');
  assert.equal(personalMemoryBudget(null, '\n').label, '1 / 200 lines · 0.0 / 24 KB');
  assert.deepEqual(personalMemoryBudget(undefined, ''), {
    label: '0 / 200 lines · 0.0 / 24 KB', pct: 0,
  });
});

test('partial measurements remain distinct from zero or an absent snapshot', () => {
  assert.equal(personalMemoryBudget(undefined), null);
  assert.equal(personalMemoryBudget({}, null), null);
  assert.deepEqual(personalMemoryBudget({ used_lines: 15, max_lines: 20 }), {
    label: '15 / 20 lines · — / 24 KB', pct: 75,
  });
  assert.deepEqual(personalMemoryBudget({ bytes: 4096, max_bytes: 8192 }), {
    label: '— / 200 lines · 4.0 / 8 KB', pct: 50,
  });
  assert.deepEqual(personalMemoryBudget({ max_bytes: 32 }, '😀'), {
    label: '1 / 200 lines · 4 / 32 B', pct: 13,
  });
});

test('invalid fields fall back independently without emitting invalid CSS or text', () => {
  for (const invalid of [undefined, null, -1, NaN, Infinity, 'unknown', {}, true]) {
    const budget = personalMemoryBudget({
      lines: invalid, bytes: invalid, max_lines: invalid, max_bytes: invalid, pct: invalid,
    }, 'entry');
    assert.deepEqual(budget, { label: '1 / 200 lines · 0.0 / 24 KB', pct: 1 });
  }
  assert.deepEqual(personalMemoryBudget({ max_lines: 0, max_bytes: 0, bytes: 2048 }, ''), {
    label: '0 / 200 lines · 2.0 / 24 KB', pct: 8,
  });
});

test('without a reported percentage the fuller dimension wins and progress is bounded', () => {
  assert.equal(personalMemoryBudget({ lines: 50, bytes: 240 }).pct, 25);
  assert.equal(personalMemoryBudget({ lines: 50, bytes: 12288 }).pct, 50);
  assert.equal(personalMemoryBudget({ lines: 201, bytes: 0 }).pct, 100);
  assert.equal(personalMemoryBudget({ ratio: 1.5 }).pct, 100);
  assert.equal(personalMemoryBudget({ pct: 250 }).pct, 100);
});
