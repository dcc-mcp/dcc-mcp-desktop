import { describe, expect, it } from 'vitest';
import { loadContinuousExecution } from './continuousExecutionPrefs';

describe('loadContinuousExecution', () => {
  it('prefers the canonical preference over the retired codex key', () => {
    const cases: Array<[string | null, string | null, boolean]> = [
      [null, null, false],
      [null, '1', true],
      [null, '0', false],
      ['0', '1', false],
      ['1', '0', true],
      ['bogus', '1', false],
    ];
    for (const [current, legacy, expected] of cases) {
      const reads: string[] = [];
      const storage = {
        getItem(key: string) {
          reads.push(key);
          return key === 'dcc.execution.continuous' ? current : legacy;
        },
      };
      expect(loadContinuousExecution(storage)).toBe(expected);
      expect(reads).toEqual(
        current === null
          ? ['dcc.execution.continuous', 'dcc.codex.continuous']
          : ['dcc.execution.continuous'],
      );
    }
  });

  it('returns false when storage access throws', () => {
    expect(loadContinuousExecution({
      getItem() {
        throw new Error('storage denied');
      },
    })).toBe(false);
  });

  it('falls back to false when no storage is provided in a non-window runtime', () => {
    const hadWindow = 'window' in globalThis;
    const savedWindow = (globalThis as { window?: unknown }).window;
    try {
      delete (globalThis as { window?: unknown }).window;
      expect(loadContinuousExecution()).toBe(false);
    } finally {
      if (hadWindow) {
        (globalThis as { window?: unknown }).window = savedWindow;
      }
    }
  });

  it('reads window.localStorage when available and storage is omitted', () => {
    const hadWindow = 'window' in globalThis;
    const savedWindow = (globalThis as { window?: unknown }).window;
    try {
      (globalThis as { window?: unknown }).window = {
        localStorage: {
          getItem(key: string) {
            return key === 'dcc.execution.continuous' ? '1' : null;
          },
        },
      };
      expect(loadContinuousExecution()).toBe(true);
    } finally {
      if (hadWindow) {
        (globalThis as { window?: unknown }).window = savedWindow;
      } else {
        delete (globalThis as { window?: unknown }).window;
      }
    }
  });
});
