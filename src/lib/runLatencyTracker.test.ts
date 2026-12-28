import { describe, expect, it } from 'vitest';
import type { CueMeshPromptEvent } from '../api/cuemeshClient';
import {
  computeLatencyPercentiles,
  resolveRunStageFromEvents,
  RunLatencyTracker,
} from './runLatencyTracker';

function ev(
  seq: number,
  event_type: string,
  createdAtMs: number,
  data: CueMeshPromptEvent['data'] = {},
  session_id = 'ses_1',
): CueMeshPromptEvent {
  return {
    seq,
    event_type,
    created_at: new Date(createdAtMs).toISOString(),
    session_id,
    data: { run_id: 'run_1', ...data },
  };
}

describe('RunLatencyTracker', () => {
  it('separates pre-delta stages, tool union time, and quiet gaps without storing message contents', () => {
    const t0 = Date.parse('2026-12-28T10:00:00.000Z');
    const tracker = new RunLatencyTracker({
      turnId: 'turn_1',
      sessionId: 'ses_1',
      isFollowUp: true,
      gestureEpochMs: t0,
      gesturePerfMs: 1000,
    });

    tracker.markPermissionReady(1050);
    tracker.markAdmitted('run_1', 1200, t0 + 200);

    // Events mirror real session timings from #344 (in ms).
    tracker.observeEvents([ev(1, 'prompt.queued', t0 + 200)], t0 + 210, 1210);
    tracker.observeEvents([ev(2, 'prompt.started', t0 + 2609)], t0 + 2630, 3630);
    tracker.observeEvents([ev(3, 'prompt.options.accepted', t0 + 2638)], t0 + 2650, 3650);
    // Empty delta must NOT start TTFT.
    tracker.observeEvents([ev(4, 'prompt.delta', t0 + 3000, { delta: '' })], t0 + 3010, 4010);
    expect(tracker.firstDeltaMs).toBeUndefined();

    // First non-empty delta arrives 8.048 s after options.accepted.
    tracker.observeEvents(
      [ev(5, 'prompt.delta', t0 + 10686, { delta: 'SECRET_PROMPT_TEXT_MUST_NOT_APPEAR' })],
      t0 + 10700,
      11700,
    );
    expect(tracker.firstDeltaMs).toBe(10700);

    // Duplicate seq and foreign run/session events are ignored.
    tracker.observeEvents([
      ev(5, 'prompt.delta', t0 + 11000, { delta: 'dup' }),
      ev(6, 'prompt.tool.started', t0 + 11000, { run_id: 'other_run', tool_id: 'x' }),
      ev(7, 'prompt.tool.started', t0 + 11000, { tool_id: 'y' }, 'other_ses'),
    ], t0 + 11010, 12010);

    // Promote after a 40.326 s silent gap.
    tracker.observeEvents(
      [ev(8, 'prompt.reply.promote_to_thought', t0 + 51012)],
      t0 + 51020,
      52020,
    );

    // Two overlapping tools (parallel): [52s, 57s] and [54s, 60s] => union = 8000 ms, not 11000 ms.
    tracker.observeEvents([
      ev(9, 'prompt.tool.started', t0 + 52000, { tool_id: 't1', tool_name: 'mcp__maya__inspect' }),
      ev(10, 'prompt.tool.started', t0 + 54000, { tool_id: 't2', tool_name: 'mcp__maya__query' }),
      ev(11, 'prompt.tool.completed', t0 + 57000, { tool_id: 't1', status: 'completed' }),
      ev(12, 'prompt.tool.completed', t0 + 60000, { tool_id: 't2', status: 'failed' }),
    ], t0 + 60050, 61050);

    const metrics = tracker.snapshot('completed', 62000, t0 + 61000);
    expect(metrics.runId).toBe('run_1');
    expect(metrics.isFollowUp).toBe(true);
    expect(metrics.gestureToPermissionMs).toBe(50);
    expect(metrics.gestureToAdmitMs).toBe(200);
    expect(metrics.queuedToStartedMs).toBe(2409);
    expect(metrics.startedToOptionsAcceptedMs).toBe(29);
    expect(metrics.optionsAcceptedToFirstDeltaMs).toBe(8048);
    expect(metrics.gestureToFirstDeltaMs).toBe(10700);
    expect(metrics.maxDeltaToPromoteGapMs).toBe(40326);
    expect(metrics.toolSpanCount).toBe(2);
    expect(metrics.toolFailureCount).toBe(1);
    expect(metrics.toolUnionMs).toBe(8000);
    // Earliest event in the last batch (t1 started at t0+52000) arrived at t0+60050 -> 8050 ms lag.
    expect(metrics.maxEventDeliveryLagMs).toBe(8050);
    expect(metrics.totalMs).toBe(61000);
    expect(metrics.eventCount).toBe(10);
    expect(JSON.stringify(metrics)).not.toContain('SECRET_PROMPT_TEXT_MUST_NOT_APPEAR');
    expect(JSON.stringify(metrics)).not.toContain('mcp__maya__inspect');
  });

  it('computes deterministic p50 and p95 percentiles without mutating input', () => {
    expect(computeLatencyPercentiles([])).toEqual({ count: 0, p50: 0, p95: 0 });
    expect(computeLatencyPercentiles([420])).toEqual({ count: 1, p50: 420, p95: 420 });
    const samples = [9500, 1200, 8100, 3400, 10500, 2100];
    const snapshot = [...samples];
    const pct = computeLatencyPercentiles(samples);
    expect(samples).toEqual(snapshot);
    expect(pct.count).toBe(6);
    expect(pct.p50).toBe(3400);
    expect(pct.p95).toBe(9500);
  });

  it('transitions pre-delta stage from queued to awaiting_output to active', () => {
    const t0 = Date.parse('2026-12-28T10:00:00.000Z');
    expect(resolveRunStageFromEvents('queued', [ev(1, 'prompt.started', t0)])).toBe('awaiting_output');
    expect(resolveRunStageFromEvents('awaiting_output', [ev(2, 'prompt.options.accepted', t0)])).toBe('awaiting_output');
    expect(resolveRunStageFromEvents('awaiting_output', [ev(3, 'prompt.delta', t0, { delta: '' })])).toBe('awaiting_output');
    expect(resolveRunStageFromEvents('awaiting_output', [ev(4, 'prompt.delta', t0, { delta: 'Hi' })])).toBe('active');
    expect(resolveRunStageFromEvents('awaiting_output', [ev(5, 'prompt.tool.started', t0, { tool_id: 't1' })])).toBe('active');
    expect(resolveRunStageFromEvents('active', [ev(6, 'prompt.started', t0)])).toBe('active');
  });
});
