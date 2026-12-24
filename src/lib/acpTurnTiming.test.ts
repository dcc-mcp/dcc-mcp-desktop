import { describe, expect, it, vi } from 'vitest';
import {
  AcpIdleWatchdog,
  classifyAcpTimeoutStage,
  DEFAULT_ACP_APPROVAL_WAIT_MS,
  DEFAULT_ACP_IDLE_TIMEOUT_MS,
  evaluateAcpTurnTimeline,
} from './acpTurnTiming';

const IDLE_MS = DEFAULT_ACP_IDLE_TIMEOUT_MS;
const APPROVAL_MS = DEFAULT_ACP_APPROVAL_WAIT_MS;

describe('acpTurnTiming', () => {
  it('renews the idle deadline on streamed output and tool progress without a total timeout', () => {
    const events = [
      { kind: 'tool', atMs: 90_000 },
      { kind: 'stream', atMs: 180_000 },
      { kind: 'tool', atMs: 270_000 },
      { kind: 'stream', atMs: 330_000 },
    ] as const;

    // Only 30 s since the last progress event despite 330 s of elapsed time.
    expect(evaluateAcpTurnTimeline({ startedAtMs: 0, nowMs: 360_000, events }))
      .toEqual({ stage: 'active', deadlineAtMs: 330_000 + IDLE_MS, cancelled: false });

    // A silent stretch past the idle deadline is an idle timeout even with total elapsed > 5 min.
    expect(evaluateAcpTurnTimeline({ startedAtMs: 0, nowMs: 330_000 + IDLE_MS, events }).stage)
      .toBe('active');
    expect(classifyAcpTimeoutStage({
      idleTimeoutMs: IDLE_MS,
      lastProgressAtMs: 330_000,
      nowMs: 330_000 + IDLE_MS,
    })).toBe('idle');
  });

  it('bounds pending approvals with their own deadline rather than the idle deadline', () => {
    const events = [
      { kind: 'stream', atMs: 120_000 },
      { kind: 'approval', atMs: 215_000 },
    ] as const;
    const decision = evaluateAcpTurnTimeline({
      startedAtMs: 0,
      nowMs: 300_000,
      idleTimeoutMs: IDLE_MS,
      approvalTimeoutMs: APPROVAL_MS,
      events,
    });
    expect(decision.stage).toBe('pending_approval');
    expect(decision.deadlineAtMs).toBe(215_000 + APPROVAL_MS);
    expect(decision.cancelled).toBe(false);
    expect(classifyAcpTimeoutStage({
      idleTimeoutMs: IDLE_MS,
      approvalTimeoutMs: APPROVAL_MS,
      lastProgressAtMs: 215_000,
      approvalRequestedAtMs: 215_000,
      nowMs: 299_000,
    })).toBe('active');
    expect(classifyAcpTimeoutStage({
      idleTimeoutMs: IDLE_MS,
      approvalTimeoutMs: APPROVAL_MS,
      lastProgressAtMs: 215_000,
      approvalRequestedAtMs: 215_000,
      nowMs: 215_000 + APPROVAL_MS,
    })).toBe('pending_approval');
  });

  it('resumes the idle deadline from the approval resolution time', () => {
    const events = [
      { kind: 'approval', atMs: 215_000 },
      { kind: 'approval_resolved', atMs: 245_000 },
      { kind: 'stream', atMs: 300_000 },
    ] as const;
    expect(evaluateAcpTurnTimeline({ startedAtMs: 0, nowMs: 320_000, events }))
      .toEqual({ stage: 'active', deadlineAtMs: 300_000 + IDLE_MS, cancelled: false });
    expect(evaluateAcpTurnTimeline({ startedAtMs: 0, nowMs: 245_000 + IDLE_MS,
      events: events.slice(0, 2) }))
      .toEqual({ stage: 'active', deadlineAtMs: 245_000 + IDLE_MS, cancelled: false });
  });

  it('keeps cancellation responsive and lets an explicit cancel win over clock boundaries', () => {
    const events = [
      { kind: 'approval', atMs: 10_000 },
      { kind: 'cancel', atMs: 20_000 },
    ] as const;
    expect(evaluateAcpTurnTimeline({ startedAtMs: 0, nowMs: 400_000, events }))
      .toEqual({ stage: 'cancelled', deadlineAtMs: null, cancelled: true });
    expect(classifyAcpTimeoutStage({
      idleTimeoutMs: IDLE_MS,
      approvalTimeoutMs: APPROVAL_MS,
      lastProgressAtMs: 0,
      approvalRequestedAtMs: 10_000,
      nowMs: 400_000,
      cancelled: true,
    })).toBe('cancelled');
  });

  it('honors an explicit approval expiry timestamp', () => {
    expect(classifyAcpTimeoutStage({
      idleTimeoutMs: IDLE_MS,
      lastProgressAtMs: 0,
      approvalRequestedAtMs: 10_000,
      approvalExpiresAtMs: 200_000,
      nowMs: 199_999,
    })).toBe('active');
    expect(classifyAcpTimeoutStage({
      idleTimeoutMs: IDLE_MS,
      lastProgressAtMs: 0,
      approvalRequestedAtMs: 10_000,
      approvalExpiresAtMs: 200_000,
      nowMs: 200_000,
    })).toBe('pending_approval');
  });

  it('classifies real epoch timestamps instead of treating wrapAtMs as an epoch value', () => {
    const startedAtMs = Date.parse('2026-12-24T10:00:00.000Z');
    const approvalRequestedAtMs = startedAtMs + 215_000;
    const approvalExpiresAtMs = approvalRequestedAtMs + APPROVAL_MS;
    const failedAtMs = startedAtMs + 300_000;

    expect(classifyAcpTimeoutStage({
      startedAtMs,
      idleTimeoutMs: IDLE_MS,
      approvalTimeoutMs: APPROVAL_MS,
      lastProgressAtMs: approvalRequestedAtMs,
      approvalRequestedAtMs,
      approvalExpiresAtMs,
      nowMs: failedAtMs,
    })).toBe('pending_approval');

    expect(classifyAcpTimeoutStage({
      startedAtMs,
      idleTimeoutMs: IDLE_MS,
      lastProgressAtMs: startedAtMs + 10_000,
      nowMs: startedAtMs + 10_000 + IDLE_MS,
    })).toBe('idle');

    expect(classifyAcpTimeoutStage({
      startedAtMs,
      idleTimeoutMs: IDLE_MS,
      lastProgressAtMs: startedAtMs + 299_000,
      nowMs: failedAtMs + 4_000,
    })).toBe('active');
  });
});

describe('AcpIdleWatchdog', () => {
  it('uses server created_at timestamps and renews the idle deadline on progress', () => {
    vi.useFakeTimers();
    try {
      const startedAtMs = Date.parse('2026-12-24T10:00:00.000Z');
      vi.setSystemTime(startedAtMs);
      const onExpire = vi.fn();
      const watchdog = new AcpIdleWatchdog(onExpire, {
        ceilingMs: 7_200_000,
      });
      try {
        watchdog.observe([
          { event_type: 'prompt.started', created_at: new Date(startedAtMs).toISOString() },
        ]);
        watchdog.arm();
        vi.advanceTimersByTime(180_000);
        vi.setSystemTime(startedAtMs + 180_000);
        watchdog.observe([
          { event_type: 'prompt.tool.started', created_at: new Date(startedAtMs + 180_000).toISOString() },
        ]);
        watchdog.arm();
        vi.advanceTimersByTime(IDLE_MS - 1);
        expect(onExpire).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);
        expect(onExpire).toHaveBeenCalledTimes(1);
        expect(watchdog.expired).toBe(true);
      } finally {
        watchdog.dispose();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('bounds a pending approval by its expiry even while the agent is otherwise silent', () => {
    vi.useFakeTimers();
    try {
      const startedAtMs = Date.parse('2026-12-24T10:00:00.000Z');
      vi.setSystemTime(startedAtMs);
      const onExpire = vi.fn();
      const watchdog = new AcpIdleWatchdog(onExpire);
      try {
        vi.setSystemTime(startedAtMs + 215_000);
        watchdog.observe([{
          event_type: 'prompt.approval.requested',
          created_at: new Date(startedAtMs + 215_000).toISOString(),
          data: { expires_at: new Date(startedAtMs + 245_000).toISOString() },
        } as never]);
        watchdog.arm();
        vi.advanceTimersByTime(29_999);
        expect(onExpire).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);
        expect(onExpire).toHaveBeenCalledTimes(1);
      } finally {
        watchdog.dispose();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('falls back to the approval wait window when the approval has no explicit expiry', () => {
    vi.useFakeTimers();
    try {
      const startedAtMs = Date.parse('2026-12-24T10:00:00.000Z');
      vi.setSystemTime(startedAtMs);
      const onExpire = vi.fn();
      const watchdog = new AcpIdleWatchdog(onExpire);
      try {
        vi.advanceTimersByTime(10_000);
        watchdog.observe([{
          event_type: 'prompt.approval.requested',
          created_at: new Date(startedAtMs + 10_000).toISOString(),
        } as never]);
        watchdog.arm();
        vi.advanceTimersByTime(APPROVAL_MS - 1);
        expect(onExpire).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);
        expect(onExpire).toHaveBeenCalledTimes(1);
      } finally {
        watchdog.dispose();
      }
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('AcpIdleWatchdog ceiling and replay boundaries', () => {
  it('enforces startedAtMs + ceilingMs even when progress events keep arriving', () => {
    vi.useFakeTimers();
    try {
      const startedAtMs = Date.parse('2026-12-24T10:00:00.000Z');
      vi.setSystemTime(startedAtMs);
      const onExpire = vi.fn();
      const watchdog = new AcpIdleWatchdog(onExpire, {
        startedAtMs,
        ceilingMs: 600_000,
        idleTimeoutMs: 120_000,
      });
      try {
        for (let step = 1; step <= 5; step += 1) {
          vi.advanceTimersByTime(100_000);
          watchdog.observe([{
            event_type: 'prompt.delta',
            created_at: new Date(startedAtMs + step * 100_000).toISOString(),
          }]);
          watchdog.arm();
        }
        expect(onExpire).not.toHaveBeenCalled();
        vi.advanceTimersByTime(99_999);
        expect(onExpire).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);
        expect(onExpire).toHaveBeenCalledTimes(1);
        expect(watchdog.expired).toBe(true);
      } finally {
        watchdog.dispose();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('ignores out-of-order or ahead-of-clock created_at values from replay', () => {
    vi.useFakeTimers();
    try {
      const startedAtMs = Date.parse('2026-12-24T10:00:00.000Z');
      vi.setSystemTime(startedAtMs);
      const onExpire = vi.fn();
      const watchdog = new AcpIdleWatchdog(onExpire, {
        startedAtMs,
        idleTimeoutMs: 300_000,
        ceilingMs: 7_200_000,
      });
      try {
        watchdog.observe([
          { event_type: 'prompt.started', created_at: new Date(startedAtMs - 3_600_000).toISOString() },
          { event_type: 'prompt.delta', created_at: new Date(startedAtMs + 86_400_000).toISOString() },
          { event_type: 'prompt.tool.completed', created_at: new Date(startedAtMs - 180_000).toISOString() },
        ]);
        watchdog.arm();
        vi.advanceTimersByTime(299_999);
        expect(onExpire).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);
        expect(onExpire).toHaveBeenCalledTimes(1);
      } finally {
        watchdog.dispose();
      }
    } finally {
      vi.useRealTimers();
    }
  });
});
