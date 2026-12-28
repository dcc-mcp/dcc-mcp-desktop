import type { PersonaState } from '../vendor/conversation/Persona';
import type { CommandReceipt } from './commandReceipts';

export interface ToolEventData {
  run_id?: string;
  session_id?: string;
  attempt?: number;
  provider?: string;
  tool_id?: string;
  tool_name?: string;
  /** Absent on older CueMesh releases. CUA tool calls still travel over MCP. */
  tool_transport?: 'mcp' | 'native';
  kind?: string;
  status?: string;
  approval_id?: string;
  ended_at?: string | number | null;
  endedAt?: string | number | null;
  delta?: string;
  /** Optional structured command receipt (`cuemesh.command_receipt.v1`). */
  command_receipt?: CommandReceipt;
}

interface ToolEvent {
  session_id?: string;
  seq: number;
  event_type: string;
  data: ToolEventData;
}

type ToolActivity = Extract<PersonaState, 'mcp' | 'cua' | 'searching' | 'executing'>;

function toolActivity({ tool_transport, kind, tool_name }: ToolEventData): ToolActivity {
  if (tool_transport === 'mcp') return kind === 'cua' ? 'cua' : 'mcp';
  if (tool_transport !== undefined) {
    // A native command may itself be spelled like a qualified tool name.
    return tool_transport === 'native' && kind === 'webSearch' ? 'searching' : 'executing';
  }
  if (kind === 'mcp' || kind === 'mcpToolCall') return 'mcp';
  if (kind === 'cua' || kind === 'dcc-cua') return 'cua';
  if (kind === 'search' || kind === 'webSearch') return 'searching';
  if (kind || typeof tool_name !== 'string') return 'executing';
  // Older providers may put an entire shell command in tool_name.
  return ['webSearch', 'WebSearch', 'Grep', 'Glob'].includes(tool_name) ? 'searching' : 'executing';
}

const personaPriority: readonly PersonaState[] = [
  'waiting', 'cua', 'mcp', 'failed', 'searching', 'executing', 'speaking', 'thinking', 'success', 'idle',
];

export function isPersonaState(value: unknown): value is PersonaState {
  return personaPriority.includes(value as PersonaState);
}

/** Only active phases can advertise ongoing work. A waiting stream is still open. */
export function isBusyActivity(state: PersonaState) {
  return state === 'thinking' || state === 'searching' || state === 'executing' ||
    state === 'speaking' || state === 'mcp' || state === 'cua';
}

export function preferActivity(a: PersonaState, b: PersonaState) {
  return personaPriority.indexOf(a) < personaPriority.indexOf(b) ? a : b;
}

/** A run watcher owns this model. Never reconstruct live activity from saved steps. */
export class LiveRunActivity {
  private readonly calls = new Map<string, {
    activity: ToolActivity;
    transport?: ToolEventData['tool_transport'];
    suspended?: boolean;
    confirmed?: boolean;
  }>();
  private readonly approvals = new Set<string>();
  private cursor = -1;
  private settled = false;
  private attempt = -1;
  private phase: PersonaState = 'thinking';
  private readonly runId: string;
  private readonly sessionId?: string;

  constructor(runId: string, sessionId?: string) {
    this.runId = runId;
    this.sessionId = sessionId;
  }

  private reset(phase: PersonaState) {
    this.calls.clear();
    this.approvals.clear();
    this.phase = phase;
  }

  private apply(event: ToolEvent) {
    const { event_type: type, data, seq } = event;
    if (!belongsToRun(event, this.runId, this.sessionId) || !Number.isSafeInteger(seq) || seq <= this.cursor) return;
    this.cursor = seq;
    if (data.attempt != null) {
      if (!Number.isSafeInteger(data.attempt) || data.attempt < 0 || data.attempt < this.attempt) return;
      if (data.attempt > this.attempt) {
        this.reset('thinking');
        this.attempt = data.attempt;
      }
    }
    if (type === 'prompt.started') {
      return this.reset('thinking');
    }
    if (this.phase === 'idle') return;
    switch (type) {
      case 'prompt.cancel_requested':
      case 'prompt.cancelled':
      case 'prompt.failed':
      case 'prompt.completed':
      case 'prompt.retry_wait':
        return this.reset('idle');
      case 'prompt.approval.requested':
        this.approvals.add(data.approval_id ?? '');
        // Approval alone cannot prove that an interrupted call is still running.
        // Keep its identity only so fresh running progress can confirm it again.
        for (const call of this.calls.values()) call.suspended = true;
        this.phase = 'thinking';
        break;
      case 'prompt.approval.resolved':
        this.approvals.delete(data.approval_id ?? '');
        break;
      case 'prompt.thought.delta':
      case 'prompt.reply.promote_to_thought':
        this.phase = 'thinking';
        break;
      case 'prompt.delta':
        if (data.delta) this.phase = 'speaking';
        break;
      case 'prompt.tool.started':
      case 'prompt.tool.updated':
      case 'prompt.tool.completed':
      case 'prompt.tool.failed':
      case 'prompt.tool.cancelled': {
        const id = data.tool_id;
        if (typeof id !== 'string' || !id.trim()) break;
        const started = type === 'prompt.tool.started';
        const updated = type === 'prompt.tool.updated';
        if ((!started && !updated) || data.ended_at != null || data.endedAt != null ||
            (data.status != null && data.status !== 'running')) {
          if (this.calls.delete(id)) {
            this.phase = type === 'prompt.tool.failed' || data.status === 'failed' ? 'failed' : 'thinking';
          }
          break;
        }
        if (this.approvals.size) break;
        const current = updated ? this.calls.get(id) : undefined;
        if (updated) {
          if (!current) break;
          if (current.suspended) {
            if (data.status !== 'running') break;
            current.suspended = false;
          }
          // Sparse progress labels cannot undo the producer's typed classification.
          if (!data.tool_transport && (current.transport || !data.kind)) break;
          if (data.tool_transport === 'mcp' && !data.kind && current.activity === 'cua') break;
        }
        // A legacy start is evidence of execution, but a work pet requires running status.
        const unconfirmed = started && data.status !== 'running';
        const activity = unconfirmed ? 'executing' : toolActivity(data);
        this.calls.set(id, {
          activity, transport: unconfirmed ? undefined : data.tool_transport,
          confirmed: current?.confirmed && current.activity === activity,
        });
        this.phase = 'thinking';
        break;
      }
    }
  }

  update(events: readonly ToolEvent[], status: string, catchingUp = false): PersonaState {
    if (this.settled) return 'idle';
    if (status === 'completed' || status === 'cancelled' || status === 'failed' || status === 'cancel_requested') {
      this.settled = true;
      this.reset('idle');
      return 'idle';
    }
    for (const event of events) this.apply(event);
    if (status === 'disconnected') {
      this.reset('thinking');
      return 'idle';
    }
    if (status !== 'running') {
      this.reset(status === 'queued' || status === 'retry_wait' ? 'thinking' : 'idle');
      return this.phase;
    }
    if (this.approvals.size) return 'waiting';
    let activity = this.phase;
    for (const call of this.calls.values()) {
      if (call.suspended) continue;
      if (!catchingUp) call.confirmed = true;
      if (call.confirmed) activity = preferActivity(activity, call.activity);
    }
    return activity;
  }
}

export function assertRunOwner(
  run: { id?: string; session_id?: string | null },
  runId: string,
  sessionId?: string,
) {
  if ((run.id != null && run.id !== runId) || (sessionId && run.session_id && run.session_id !== sessionId)) {
    throw new Error('CueMesh returned a different run or session');
  }
}

export function belongsToRun(event: ToolEvent, runId: string, sessionId?: string) {
  return event.data?.run_id === runId &&
    (!sessionId || !event.session_id || event.session_id === sessionId) &&
    (!sessionId || !event.data.session_id || event.data.session_id === sessionId);
}

export interface LiveRunOptions {
  runId: string;
  sessionId?: string;
  signal: AbortSignal;
  onActivity?: (state: PersonaState) => void;
}

export type ReportExecution = (events: readonly ToolEvent[], runStatus: string, catchingUp?: boolean) => void;

/** Publish one state per complete page and always clear on abort, error or return. */
export async function withLiveExecution<T>(
  { runId, sessionId, signal, onActivity }: LiveRunOptions,
  watch: (report: ReportExecution) => Promise<T>,
): Promise<T> {
  if (!onActivity) return watch(() => {});
  const model = new LiveRunActivity(runId, sessionId);
  let previous: PersonaState = 'idle';
  const publish = (value: PersonaState) => {
    if (previous === value) return;
    previous = value;
    onActivity(value);
  };
  const reset = () => publish('idle');
  signal.addEventListener('abort', reset, { once: true });
  try {
    return await watch((events, status, catchingUp) => {
      if (signal.aborted) return;
      const current = model.update(events, status, catchingUp);
      // Never announce starts from backlog. An unrelated full page must not
      // unmount an already confirmed live portrait. Retire it on actual change.
      if (!catchingUp || current === 'waiting' || current === 'idle') publish(current);
      else if (current !== previous) publish('idle');
    });
  } finally {
    signal.removeEventListener('abort', reset);
    reset();
  }
}
