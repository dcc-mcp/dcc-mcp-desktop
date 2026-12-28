import type { CueMeshPromptEvent } from '../api/cuemeshClient';
import { acpEventTimeMs } from './acpTurnTiming';

export type RunPreDeltaStage = 'queued' | 'connecting' | 'awaiting_output' | 'active';

export interface LatencyPercentiles {
  count: number;
  p50: number;
  p95: number;
}

export interface RunLatencyMetrics {
  runId?: string;
  sessionId: string;
  turnId: string;
  isFollowUp: boolean;
  attempt: number;
  status?: string;
  /** Send gesture → permission mode sync complete. */
  gestureToPermissionMs?: number;
  /** Send gesture → CueMesh run accepted (`startSessionRun` resolved). */
  gestureToAdmitMs?: number;
  /** Send gesture → first event of any type received on the client. */
  gestureToFirstEventMs?: number;
  /** Server `prompt.queued` (or admit) → `prompt.started`. */
  queuedToStartedMs?: number;
  /** Server `prompt.started` → `prompt.options.accepted`. */
  startedToOptionsAcceptedMs?: number;
  /** Server `prompt.options.accepted` → first non-empty `prompt.delta`. */
  optionsAcceptedToFirstDeltaMs?: number;
  /** Send gesture → first non-empty `prompt.delta` (true TTFT). */
  gestureToFirstDeltaMs?: number;
  /** First non-empty `prompt.delta` → first `prompt.tool.started`. */
  firstDeltaToFirstToolMs?: number;
  /** Send gesture → first `prompt.tool.started`. */
  gestureToFirstToolMs?: number;
  /** Longest silence between a `prompt.delta` and `prompt.reply.promote_to_thought`. */
  maxDeltaToPromoteGapMs?: number;
  /** Longest silence between any two consecutive progress events in the run. */
  maxSilentGapMs?: number;
  /** Number of tool spans observed in the current attempt. */
  toolSpanCount: number;
  /** Number of tool spans ending in failure/cancellation. */
  toolFailureCount: number;
  /** Union duration of tool intervals (ms); overlapping parallel tools are not double-counted. */
  toolUnionMs: number;
  /** Max client receipt minus server event timestamp (ms), when plausible. */
  maxEventDeliveryLagMs?: number;
  /** Total gesture → completion elapsed duration (ms). */
  totalMs: number;
  /** Total raw events observed (excluding foreign/duplicate). */
  eventCount: number;
}

function roundMs(value: number): number {
  return Math.max(0, Math.round(value * 10) / 10);
}

function diffMs(start?: number, end?: number): number | undefined {
  if (typeof start !== 'number' || typeof end !== 'number') return undefined;
  if (!Number.isFinite(start) || !Number.isFinite(end)) return undefined;
  return roundMs(Math.max(0, end - start));
}

function toolKey(ev: CueMeshPromptEvent): string | undefined {
  const data = ev.data as Record<string, unknown> | undefined;
  const rawId = data?.tool_id ?? data?.call_id ?? data?.id;
  if (typeof rawId === 'string' && rawId.trim()) return rawId.trim();
  return undefined;
}

function isNonEmptyDelta(ev: CueMeshPromptEvent): boolean {
  return typeof ev.data?.delta === 'string' && ev.data.delta.length > 0;
}

function isTerminalToolStatus(status: unknown): boolean {
  return status === 'completed' || status === 'done' || status === 'failed' || status === 'cancelled';
}

function mergeIntervalsMs(intervals: Array<[number, number]>): number {
  if (intervals.length === 0) return 0;
  const sorted = intervals
    .filter(([s, e]) => Number.isFinite(s) && Number.isFinite(e) && e >= s)
    .sort((a, b) => a[0] - b[0]);
  if (sorted.length === 0) return 0;
  let [curStart, curEnd] = sorted[0];
  let total = 0;
  for (let i = 1; i < sorted.length; i++) {
    const [nextStart, nextEnd] = sorted[i];
    if (nextStart <= curEnd) {
      if (nextEnd > curEnd) curEnd = nextEnd;
    } else {
      total += curEnd - curStart;
      curStart = nextStart;
      curEnd = nextEnd;
    }
  }
  total += curEnd - curStart;
  return roundMs(total);
}

/**
 * Compute deterministic p50/p95 percentiles over a sample array (ms).
 * Never mutates the input array.
 */
export function computeLatencyPercentiles(values: readonly number[]): LatencyPercentiles {
  const finite = values.filter((v) => Number.isFinite(v) && v >= 0).sort((a, b) => a - b);
  if (finite.length === 0) return { count: 0, p50: 0, p95: 0 };
  const at = (p: number) =>
    roundMs(finite[Math.min(finite.length - 1, Math.floor((finite.length - 1) * p))]!);
  return {
    count: finite.length,
    p50: at(0.5),
    p95: at(0.95),
  };
}

/**
 * Privacy-safe per-run lifecycle latency tracker.
 *
 * Strictly records numeric timestamps, event types, attempt numbers, and tool
 * span identities. Never stores or emits message contents, prompts, deltas,
 * tool arguments, or file paths.
 */
export class RunLatencyTracker {
  readonly turnId: string;
  readonly sessionId: string;
  readonly isFollowUp: boolean;
  private runId?: string;
  private readonly gestureEpochMs: number;
  private readonly gesturePerfMs: number;

  private permissionReadyPerfMs?: number;
  private admitPerfMs?: number;
  private admitEpochMs?: number;
  private firstEventPerfMs?: number;
  private firstDeltaPerfMs?: number;
  private firstToolPerfMs?: number;

  private queuedEpochMs?: number;
  private startedEpochMs?: number;
  private optionsAcceptedEpochMs?: number;
  private firstDeltaEpochMs?: number;
  private firstToolEpochMs?: number;

  private lastProgressEpochMs?: number;
  private lastDeltaEpochMs?: number;
  private maxDeltaToPromoteGapMs = 0;
  private maxSilentGapMs = 0;
  private maxEventDeliveryLagMs?: number;

  private attempt = 1;
  private eventCount = 0;
  private toolFailureCount = 0;
  private readonly seenSeqs = new Set<number>();
  private readonly toolStarts = new Map<string, number>();
  private readonly toolIntervals: Array<[number, number]> = [];
  private anonToolSeq = 0;

  constructor(opts: {
    turnId: string;
    sessionId: string;
    isFollowUp: boolean;
    gestureEpochMs?: number;
    gesturePerfMs?: number;
  }) {
    this.turnId = opts.turnId;
    this.sessionId = opts.sessionId;
    this.isFollowUp = opts.isFollowUp;
    this.gestureEpochMs = opts.gestureEpochMs ?? Date.now();
    this.gesturePerfMs = opts.gesturePerfMs ?? (typeof performance !== 'undefined' ? performance.now() : this.gestureEpochMs);
  }

  private nowPerf(): number {
    return typeof performance !== 'undefined' ? performance.now() : Date.now();
  }

  get firstDeltaMs(): number | undefined {
    return diffMs(this.gesturePerfMs, this.firstDeltaPerfMs);
  }

  markPermissionReady(perfMs = this.nowPerf()): void {
    if (this.permissionReadyPerfMs === undefined) this.permissionReadyPerfMs = perfMs;
  }

  markAdmitted(runId: string, perfMs = this.nowPerf(), epochMs = Date.now()): void {
    this.runId = runId;
    if (this.admitPerfMs === undefined) {
      this.admitPerfMs = perfMs;
      this.admitEpochMs = epochMs;
    }
  }

  observeEvents(events: readonly CueMeshPromptEvent[], receivedEpochMs = Date.now(), receivedPerfMs = this.nowPerf()): void {
    for (const ev of events) {
      if (this.sessionId && ev.session_id && ev.session_id !== this.sessionId) continue;
      if (this.runId && ev.data?.run_id && ev.data.run_id !== this.runId) continue;
      if (typeof ev.seq === 'number' && Number.isFinite(ev.seq)) {
        if (this.seenSeqs.has(ev.seq)) continue;
        this.seenSeqs.add(ev.seq);
      }

      this.eventCount += 1;
      if (this.firstEventPerfMs === undefined) this.firstEventPerfMs = receivedPerfMs;

      const evEpochMs = acpEventTimeMs(ev);
      // Only record delivery lag when server timestamp is plausibly within [gesture - 60s, received + 60s].
      if (ev.created_at && Number.isFinite(evEpochMs)) {
        const lag = receivedEpochMs - evEpochMs;
        if (lag >= 0 && lag <= 600_000) {
          this.maxEventDeliveryLagMs =
            this.maxEventDeliveryLagMs === undefined ? roundMs(lag) : Math.max(this.maxEventDeliveryLagMs, roundMs(lag));
        }
      }

      const evAttempt = typeof ev.data?.attempt === 'number' && Number.isSafeInteger(ev.data.attempt)
        ? ev.data.attempt
        : undefined;
      if (evAttempt !== undefined && evAttempt > this.attempt) {
        this.attempt = evAttempt;
        this.lastDeltaEpochMs = undefined;
      }

      switch (ev.event_type) {
        case 'prompt.queued':
          if (this.queuedEpochMs === undefined) this.queuedEpochMs = evEpochMs;
          break;
        case 'prompt.started':
          if (this.startedEpochMs === undefined) this.startedEpochMs = evEpochMs;
          this.lastProgressEpochMs = Math.max(this.lastProgressEpochMs ?? evEpochMs, evEpochMs);
          break;
        case 'prompt.options.accepted':
          if (this.optionsAcceptedEpochMs === undefined) this.optionsAcceptedEpochMs = evEpochMs;
          break;
        case 'prompt.delta':
          if (isNonEmptyDelta(ev)) {
            if (this.firstDeltaPerfMs === undefined) this.firstDeltaPerfMs = receivedPerfMs;
            if (this.firstDeltaEpochMs === undefined) this.firstDeltaEpochMs = evEpochMs;
            this.lastDeltaEpochMs = evEpochMs;
            if (this.lastProgressEpochMs !== undefined && evEpochMs > this.lastProgressEpochMs) {
              this.maxSilentGapMs = Math.max(this.maxSilentGapMs, roundMs(evEpochMs - this.lastProgressEpochMs));
            }
            this.lastProgressEpochMs = Math.max(this.lastProgressEpochMs ?? evEpochMs, evEpochMs);
          }
          break;
        case 'prompt.reply.promote_to_thought':
          if (this.lastDeltaEpochMs !== undefined && evEpochMs >= this.lastDeltaEpochMs) {
            this.maxDeltaToPromoteGapMs = Math.max(
              this.maxDeltaToPromoteGapMs,
              roundMs(evEpochMs - this.lastDeltaEpochMs),
            );
          }
          break;
        case 'prompt.tool.started': {
          if (this.firstToolPerfMs === undefined) this.firstToolPerfMs = receivedPerfMs;
          if (this.firstToolEpochMs === undefined) this.firstToolEpochMs = evEpochMs;
          const id = toolKey(ev) ?? `__anon_${++this.anonToolSeq}`;
          if (!this.toolStarts.has(id)) this.toolStarts.set(id, evEpochMs);
          if (this.lastProgressEpochMs !== undefined && evEpochMs > this.lastProgressEpochMs) {
            this.maxSilentGapMs = Math.max(this.maxSilentGapMs, roundMs(evEpochMs - this.lastProgressEpochMs));
          }
          this.lastProgressEpochMs = Math.max(this.lastProgressEpochMs ?? evEpochMs, evEpochMs);
          break;
        }
        case 'prompt.tool.updated':
        case 'prompt.tool.completed':
        case 'prompt.tool.failed': {
          const status = ev.data?.status;
          const terminal =
            ev.event_type === 'prompt.tool.completed' ||
            ev.event_type === 'prompt.tool.failed' ||
            isTerminalToolStatus(status);
          if (terminal) {
            const id = toolKey(ev);
            const start = id ? this.toolStarts.get(id) : undefined;
            if (id && start !== undefined) {
              this.toolStarts.delete(id);
              this.toolIntervals.push([start, Math.max(start, evEpochMs)]);
            }
            if (ev.event_type === 'prompt.tool.failed' || status === 'failed' || status === 'cancelled') {
              this.toolFailureCount += 1;
            }
          }
          if (this.lastProgressEpochMs !== undefined && evEpochMs > this.lastProgressEpochMs) {
            this.maxSilentGapMs = Math.max(this.maxSilentGapMs, roundMs(evEpochMs - this.lastProgressEpochMs));
          }
          this.lastProgressEpochMs = Math.max(this.lastProgressEpochMs ?? evEpochMs, evEpochMs);
          break;
        }
        default:
          break;
      }
    }
  }

  snapshot(status?: string, endPerfMs = this.nowPerf(), endEpochMs = Date.now()): RunLatencyMetrics {
    const intervals = [...this.toolIntervals];
    for (const start of this.toolStarts.values()) {
      intervals.push([start, Math.max(start, endEpochMs)]);
    }
    const queueAnchor = this.queuedEpochMs ?? this.admitEpochMs ?? this.gestureEpochMs;
    return {
      ...(this.runId ? { runId: this.runId } : {}),
      sessionId: this.sessionId,
      turnId: this.turnId,
      isFollowUp: this.isFollowUp,
      attempt: this.attempt,
      ...(status ? { status } : {}),
      gestureToPermissionMs: diffMs(this.gesturePerfMs, this.permissionReadyPerfMs),
      gestureToAdmitMs: diffMs(this.gesturePerfMs, this.admitPerfMs),
      gestureToFirstEventMs: diffMs(this.gesturePerfMs, this.firstEventPerfMs),
      queuedToStartedMs: diffMs(queueAnchor, this.startedEpochMs),
      startedToOptionsAcceptedMs: diffMs(this.startedEpochMs, this.optionsAcceptedEpochMs),
      optionsAcceptedToFirstDeltaMs: diffMs(this.optionsAcceptedEpochMs, this.firstDeltaEpochMs),
      gestureToFirstDeltaMs: this.firstDeltaMs,
      firstDeltaToFirstToolMs: diffMs(this.firstDeltaEpochMs, this.firstToolEpochMs),
      gestureToFirstToolMs: diffMs(this.gesturePerfMs, this.firstToolPerfMs),
      ...(this.maxDeltaToPromoteGapMs > 0 ? { maxDeltaToPromoteGapMs: this.maxDeltaToPromoteGapMs } : {}),
      ...(this.maxSilentGapMs > 0 ? { maxSilentGapMs: this.maxSilentGapMs } : {}),
      toolSpanCount: this.toolIntervals.length + this.toolStarts.size,
      toolFailureCount: this.toolFailureCount,
      toolUnionMs: mergeIntervalsMs(intervals),
      ...(this.maxEventDeliveryLagMs !== undefined ? { maxEventDeliveryLagMs: this.maxEventDeliveryLagMs } : {}),
      totalMs: diffMs(this.gesturePerfMs, endPerfMs) ?? 0,
      eventCount: this.eventCount,
    };
  }
}

/** Determine the real pre-delta UI stage from ordered live events. */
export function resolveRunStageFromEvents(
  current: RunPreDeltaStage | undefined,
  events: readonly CueMeshPromptEvent[],
): RunPreDeltaStage | undefined {
  let stage: RunPreDeltaStage | undefined = current;
  for (const ev of events) {
    if (ev.event_type === 'prompt.queued' && stage !== 'active') {
      stage = 'queued';
    } else if (
      (ev.event_type === 'prompt.started' || ev.event_type === 'prompt.options.accepted') &&
      stage !== 'active'
    ) {
      stage = 'awaiting_output';
    } else if (ev.event_type === 'prompt.delta' && isNonEmptyDelta(ev)) {
      stage = 'active';
    } else if (ev.event_type === 'prompt.tool.started') {
      stage = 'active';
    }
  }
  return stage;
}
