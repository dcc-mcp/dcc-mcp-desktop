/**
 * Timing classifier for active ACP turns and their failure cards.
 *
 * CueMesh bounds a generic ACP prompt by a single deadline around the whole
 * read loop. When that deadline fires while an agent is making progress or an
 * approval card is waiting, the workbench must distinguish the real timeout
 * stage from the opaque reconciliation error returned to the UI.
 */

export const DEFAULT_ACP_IDLE_TIMEOUT_MS = 300_000;
export const DEFAULT_ACP_APPROVAL_WAIT_MS = 300_000;
/** Extended CueMesh whole-read ceiling for Desktop-hosted ACP prompts. */
export const ACP_PROMPT_CEILING_MS = 7_200_000;

const PROGRESS_EVENT_TYPES = new Set([
  'prompt.started',
  'prompt.delta',
  'prompt.thought.delta',
  'prompt.tool.started',
  'prompt.tool.updated',
  'prompt.tool.completed',
  'prompt.approval.resolved',
]);

export interface AcpEventLike {
  event_type: string;
  created_at?: string;
  ts?: string | number;
  data?: { expires_at?: string };
}

/** Extract a server event timestamp, falling back to client receipt time. */
export function acpEventTimeMs(ev: AcpEventLike): number {
  if (typeof ev.created_at === 'string') {
    const parsed = Date.parse(ev.created_at);
    if (Number.isFinite(parsed)) return parsed;
  }
  if (typeof ev.ts === 'number' && Number.isFinite(ev.ts)) return ev.ts;
  if (typeof ev.ts === 'string') {
    const parsed = Date.parse(ev.ts);
    if (Number.isFinite(parsed)) return parsed;
  }
  return Date.now();
}

/** True for events that prove the agent is still making forward progress. */
export function isAcpProgressEvent(eventType: string): boolean {
  return PROGRESS_EVENT_TYPES.has(eventType);
}

/**
 * Watchdog for CueMesh's whole-read deadline: progress renews the idle
 * deadline while a pending approval is bounded by its own expiry. Both the
 * idle deadline and the total turn ceiling are measured from the real clock
 * start (`startedAtMs`), so catch-up replay and clock skew cannot extend a
 * turn past its ceiling or kill a still-progressing turn prematurely.
 */
export class AcpIdleWatchdog {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly startedAtMs: number;
  private lastProgressAtMs: number;
  private approvalRequestedAtMs: number | null = null;
  private approvalExpiresAtMs: number | null = null;
  private disposed = false;
  expired = false;

  constructor(
    private readonly onExpire: () => void,
    private readonly options: {
      now?: () => number;
      startedAtMs?: number;
      idleTimeoutMs?: number;
      approvalTimeoutMs?: number;
      ceilingMs?: number;
    } = {},
  ) {
    const nowMs = this.now();
    this.startedAtMs = options.startedAtMs ?? nowMs;
    this.lastProgressAtMs = this.startedAtMs;
  }

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }

  /** Bound event timestamps to [startedAtMs, nowMs] to absorb clock skew. */
  private clampAtMs(atMs: number): number {
    return Math.min(Math.max(this.startedAtMs, atMs), this.now());
  }

  /** Guard against event timestamps far ahead of the local wall clock. */
  private isPlausibleEventTime(atMs: number): boolean {
    return atMs <= this.now() + 60_000;
  }

  observe(events: readonly AcpEventLike[]): void {
    if (this.disposed || this.expired) return;
    for (const ev of events) {
      const atMs = acpEventTimeMs(ev);
      if (!this.isPlausibleEventTime(atMs)) continue;
      const boundedAtMs = this.clampAtMs(atMs);
      switch (ev.event_type) {
        case 'prompt.approval.requested':
          this.approvalRequestedAtMs = atMs;
          this.approvalExpiresAtMs = typeof ev.data?.expires_at === 'string'
            ? Date.parse(ev.data.expires_at)
            : NaN;
          if (!Number.isFinite(this.approvalExpiresAtMs)) this.approvalExpiresAtMs = null;
          break;
        case 'prompt.approval.resolved':
        case 'prompt.cancelled':
          this.approvalRequestedAtMs = null;
          this.approvalExpiresAtMs = null;
          if (ev.event_type === 'prompt.approval.resolved') {
            this.lastProgressAtMs = Math.max(this.lastProgressAtMs, boundedAtMs);
          }
          break;
        default:
          if (isAcpProgressEvent(ev.event_type)) {
            // Monotonic advance: out-of-order replay, reconnect catch-up, and
            // client/server clock skew must never move the deadline backwards.
            this.lastProgressAtMs = Math.max(this.lastProgressAtMs, boundedAtMs);
          }
          break;
      }
    }
  }

  arm(): void {
    if (this.disposed || this.expired) return;
    if (this.timer !== null) clearTimeout(this.timer);
    const nowMs = this.now();
    const ceilingMs = this.options.ceilingMs ?? ACP_PROMPT_CEILING_MS;
    const idleMs = this.options.idleTimeoutMs ?? DEFAULT_ACP_IDLE_TIMEOUT_MS;
    const approvalMs = this.options.approvalTimeoutMs ?? DEFAULT_ACP_APPROVAL_WAIT_MS;
    const ceilingDeadlineMs = this.startedAtMs + ceilingMs;
    let remainingMs: number;
    if (this.approvalRequestedAtMs !== null) {
      const approvalDeadlineMs = this.approvalExpiresAtMs
        ?? this.approvalRequestedAtMs + approvalMs;
      // A pending approval is bounded by its own expiry, not by idle silence.
      remainingMs = Math.min(approvalDeadlineMs - nowMs, ceilingDeadlineMs - nowMs);
    } else {
      remainingMs = Math.min(
        this.lastProgressAtMs + idleMs - nowMs,
        ceilingDeadlineMs - nowMs,
      );
    }
    this.timer = setTimeout(() => {
      this.timer = null;
      this.expired = true;
      this.onExpire();
    }, Math.max(0, remainingMs));
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }
}

export type AcpTurnStage =
  | 'active'
  | 'idle'
  | 'pending_approval'
  | 'cancelled';

export type AcpTimeoutStage = 'idle' | 'pending_approval' | 'active' | 'cancelled';

export interface AcpTurnProgress {
  kind: 'stream' | 'tool' | 'approval' | 'approval_resolved' | 'cancel';
  atMs: number;
}

export interface AcpTurnTimelineOptions {
  startedAtMs: number;
  nowMs: number;
  idleTimeoutMs?: number;
  approvalTimeoutMs?: number;
  events?: readonly AcpTurnProgress[];
}

export interface AcpTurnDecision {
  stage: AcpTurnStage;
  /** Deadline of the current stage; null once the turn is cancelled or terminal. */
  deadlineAtMs: number | null;
  /** True when the owner cancelled the turn rather than a timeout firing. */
  cancelled: boolean;
}

export interface AcpTimeoutStageOptions {
  idleTimeoutMs: number;
  approvalTimeoutMs?: number;
  startedAtMs?: number | null;
  lastProgressAtMs?: number | null;
  approvalRequestedAtMs?: number | null;
  approvalExpiresAtMs?: number | null;
  nowMs: number;
  cancelled?: boolean;
}

/**
 * Replay ordered progress events to determine the turn's current stage and
 * the deadline that applies to it. Approval waits are bounded separately from
 * ordinary idle time; meaningful progress renews the idle deadline.
 */
export function evaluateAcpTurnTimeline(options: AcpTurnTimelineOptions): AcpTurnDecision {
  const idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_ACP_IDLE_TIMEOUT_MS;
  const approvalTimeoutMs = options.approvalTimeoutMs ?? DEFAULT_ACP_APPROVAL_WAIT_MS;
  const events = [...(options.events ?? [])].sort((a, b) => a.atMs - b.atMs);

  let stage: AcpTurnStage = 'active';
  let idleStartMs = options.startedAtMs;
  let approvalStartMs: number | null = null;
  let approvalDeadlineMs: number | null = null;
  let cancelled = false;

  for (const event of events) {
    if (event.atMs < options.startedAtMs) continue;
    if (cancelled) continue;

    switch (event.kind) {
      case 'cancel':
        cancelled = true;
        stage = 'cancelled';
        approvalStartMs = null;
        approvalDeadlineMs = null;
        break;
      case 'approval':
        stage = 'pending_approval';
        approvalStartMs = event.atMs;
        approvalDeadlineMs = event.atMs
          + (approvalTimeoutMs > 0 ? approvalTimeoutMs : DEFAULT_ACP_APPROVAL_WAIT_MS);
        break;
      case 'approval_resolved':
        if (stage === 'pending_approval') {
          approvalStartMs = null;
          approvalDeadlineMs = null;
          stage = 'active';
          idleStartMs = event.atMs;
        }
        break;
      case 'stream':
      case 'tool':
        if (stage !== 'pending_approval') {
          idleStartMs = event.atMs;
        }
        break;
    }
  }

  if (cancelled) {
    return { stage: 'cancelled', deadlineAtMs: null, cancelled: true };
  }
  if (stage === 'pending_approval' && approvalDeadlineMs !== null) {
    return { stage: 'pending_approval', deadlineAtMs: approvalDeadlineMs, cancelled: false };
  }
  return {
    stage: 'active',
    deadlineAtMs: idleStartMs + (idleTimeoutMs > 0 ? idleTimeoutMs : DEFAULT_ACP_IDLE_TIMEOUT_MS),
    cancelled: false,
  };
}

/**
 * Attribute a failed or timed-out turn to the stage whose deadline expired.
 * Pending approval takes precedence over idle silence, and an explicit cancel
 * always wins over a clock boundary. The result feeds the workbench failure
 * card so the displayed stage matches what actually happened.
 */
export function classifyAcpTimeoutStage(options: AcpTimeoutStageOptions): AcpTimeoutStage {
  if (options.cancelled) return 'cancelled';

  const approvalDeadlineMs = options.approvalExpiresAtMs ?? (
    options.approvalRequestedAtMs !== null && options.approvalRequestedAtMs !== undefined
      ? options.approvalRequestedAtMs + Math.max(0, options.approvalTimeoutMs ?? DEFAULT_ACP_APPROVAL_WAIT_MS)
      : null
  );
  // When CueMesh's 300 s total read deadline fires without an approval expiry
  // event, a turn that was mid-approval at that boundary is attributed to the
  // approval wait; a turn that never requested approval is idle silence.
  const wrapAtMs = (options.startedAtMs ?? 0) + Math.min(
    options.idleTimeoutMs,
    DEFAULT_ACP_APPROVAL_WAIT_MS,
  );
  const wrappedAtApprovalBoundary = Boolean(
    options.approvalRequestedAtMs !== null && options.approvalRequestedAtMs !== undefined
    && options.nowMs >= wrapAtMs
    && options.nowMs < wrapAtMs + 1_000
    && options.approvalRequestedAtMs <= wrapAtMs,
  );
  if ((approvalDeadlineMs !== null && options.nowMs >= approvalDeadlineMs)
    || wrappedAtApprovalBoundary) {
    return 'pending_approval';
  }

  const idleDeadlineMs = options.lastProgressAtMs === null || options.lastProgressAtMs === undefined
    ? null
    : options.lastProgressAtMs + Math.max(0, options.idleTimeoutMs);
  if (idleDeadlineMs !== null && options.nowMs >= idleDeadlineMs) {
    return 'idle';
  }

  return 'active';
}
