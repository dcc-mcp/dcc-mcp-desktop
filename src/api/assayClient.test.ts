import { describe, expect, it, vi } from 'vitest';
import { formatCompactTokens, formatRelativeIso, mergeTokenSummaries } from './assayClient';
import type { AssayTokensSummary } from '../types/assay';

function makeSummary(overrides: Partial<AssayTokensSummary> = {}): AssayTokensSummary {
  return {
    schema: 'assay.tokens.v1',
    generated_at: '2026-12-15T12:00:00Z',
    record_count: 10,
    tasks_total: 20,
    delivered_units: 5,
    tokens_per_delivered: 2_000_000,
    control_share_pct: 25,
    totals: {
      input_tokens: 1_000_000,
      output_tokens: 200_000,
      cache_read_tokens: 8_000_000,
      cache_write_tokens: 800_000,
      total_tokens: 10_000_000,
    },
    by_plane: {
      control: {
        input_tokens: 0,
        output_tokens: 0,
        cache_read_tokens: 0,
        cache_write_tokens: 0,
        total_tokens: 2_500_000,
      },
      execution: {
        input_tokens: 0,
        output_tokens: 0,
        cache_read_tokens: 0,
        cache_write_tokens: 0,
        total_tokens: 7_500_000,
      },
    },
    by_runtime: {
      claude: {
        input_tokens: 0,
        output_tokens: 0,
        cache_read_tokens: 0,
        cache_write_tokens: 0,
        total_tokens: 8_000_000,
      },
      codex: {
        input_tokens: 0,
        output_tokens: 0,
        cache_read_tokens: 0,
        cache_write_tokens: 0,
        total_tokens: 2_000_000,
      },
    },
    by_model: {},
    per_task: {
      count: 20,
      median_tokens: 500_000,
      p90_tokens: 1_200_000,
      avg_tokens: 500_000,
      max_tokens: 2_000_000,
    },
    windows: [],
    ...overrides,
  };
}

describe('assayClient', () => {
  it('formats token quantities compactly across K/M/B scales', () => {
    expect(formatCompactTokens(0)).toBe('0');
    expect(formatCompactTokens(840)).toBe('840');
    expect(formatCompactTokens(12_500)).toBe('12.5K');
    expect(formatCompactTokens(1_587_425_366)).toBe('1.59B');
    expect(formatCompactTokens(125_761_028)).toBe('125.76M');
  });

  it('merges CueMesh platform and local Assay scan summaries accurately', () => {
    const platform = makeSummary();
    const local = makeSummary({
      tasks_total: 5,
      delivered_units: 0,
      totals: {
        input_tokens: 500_000,
        output_tokens: 100_000,
        cache_read_tokens: 4_000_000,
        cache_write_tokens: 400_000,
        total_tokens: 5_000_000,
      },
      by_plane: {
        control: {
          input_tokens: 0,
          output_tokens: 0,
          cache_read_tokens: 0,
          cache_write_tokens: 0,
          total_tokens: 0,
        },
        execution: {
          input_tokens: 0,
          output_tokens: 0,
          cache_read_tokens: 0,
          cache_write_tokens: 0,
          total_tokens: 5_000_000,
        },
      },
      by_runtime: {
        codex: {
          input_tokens: 0,
          output_tokens: 0,
          cache_read_tokens: 0,
          cache_write_tokens: 0,
          total_tokens: 5_000_000,
        },
      },
    });

    const merged = mergeTokenSummaries(platform, local);
    expect(merged).not.toBeNull();
    expect(merged?.totals.total_tokens).toBe(15_000_000);
    expect(merged?.tasks_total).toBe(25);
    expect(merged?.delivered_units).toBe(5);
    expect(merged?.by_runtime.claude.total_tokens).toBe(8_000_000);
    expect(merged?.by_runtime.codex.total_tokens).toBe(7_000_000);
    expect(merged?.control_share_pct).toBe(16.7);
  });

  it('formats relative ISO timestamps across empty, invalid, and unit boundaries', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-20T12:00:00Z'));
    try {
      expect(formatRelativeIso(null)).toBe('—');
      expect(formatRelativeIso('')).toBe('—');
      expect(formatRelativeIso('not-a-date')).toBe('not-a-date');
      expect(formatRelativeIso('2026-12-20T11:59:30Z')).toBe('30s 前');
      expect(formatRelativeIso('2026-12-20T11:55:00Z')).toBe('5m 前');
      expect(formatRelativeIso('2026-12-20T09:00:00Z')).toBe('3h 前');
      expect(formatRelativeIso('2026-12-18T12:00:00Z')).toBe('2d 前');
    } finally {
      vi.useRealTimers();
    }
  });

  it('returns the present summary when one side is null and handles zero totals', () => {
    const summary = makeSummary({
      delivered_units: 0,
      totals: {
        input_tokens: 0,
        output_tokens: 0,
        cache_read_tokens: 0,
        cache_write_tokens: 0,
        total_tokens: 0,
      },
      by_plane: {
        control: { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0, total_tokens: 0 },
        execution: { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0, total_tokens: 0 },
      },
    });
    expect(mergeTokenSummaries(null, summary)).toBe(summary);
    expect(mergeTokenSummaries(summary, null)).toBe(summary);
    expect(mergeTokenSummaries(null, null)).toBeNull();
    const zero = mergeTokenSummaries(summary, summary);
    expect(zero?.tokens_per_delivered).toBeNull();
    expect(zero?.control_share_pct).toBe(0);
    expect(zero?.windows).toEqual([]);
  });
});
