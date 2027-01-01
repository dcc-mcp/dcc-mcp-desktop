import type { CueMeshPromptEvent, CueMeshRunRecord, cuemeshClient } from '../api/cuemeshClient';
import type { ChatTurn } from '../types/workbench';
import { belongsToRun } from './assistantExecution';
import { assertEventCursor, eventPageLimit } from './cueMeshCursor';
import { storedTurnFailure } from './turnDiagnostic';

/** Parse an authoritative terminal timestamp from CueMesh; never substitute wall-clock time. */
export function parseTerminalTimestampMs(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value;
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

/**
 * Reconcile persisted turns against authoritative CueMesh run records for one session.
 * Matches strictly by exact `(session_id, run_id)` — never by prompt text, ordering, or
 * partial output. Missing/mismatched receipts leave turns unchanged.
 */
export function applyRunReceiptsToTurns(
  turns: ChatTurn[],
  runs: readonly CueMeshRunRecord[] | null | undefined,
  sessionId: string,
): ChatTurn[] {
  const cleanSession = sessionId.trim();
  if (!cleanSession || !Array.isArray(runs) || runs.length === 0) return turns;
  const owned = new Map<string, CueMeshRunRecord>();
  for (const run of runs) {
    if (!run || typeof run.id !== 'string' || !run.id.trim()) continue;
    if (run.session_id !== cleanSession) continue;
    owned.set(run.id, run);
  }
  if (owned.size === 0) return turns;
  let changed = false;
  const next = turns.map((turn) => {
    if (turn.streaming || !turn.runId) return turn;
    const run = owned.get(turn.runId);
    if (!run) return turn;
    const status = run.status;
    if (status === 'failed') {
      const errorText = run.error ? storedTurnFailure(run.error) : (turn.errorText ? storedTurnFailure(turn.errorText) : 'Failed');
      const authoritativeMs = parseTerminalTimestampMs(run.completed_at);
      const failedAtMs = authoritativeMs ?? (
        typeof turn.failedAtMs === 'number' && Number.isFinite(turn.failedAtMs) && turn.failedAtMs > 0
          ? turn.failedAtMs
          : undefined
      );
      if (turn.errorText === errorText && turn.failedAtMs === failedAtMs && !turn.interrupted) return turn;
      changed = true;
      return { ...turn, errorText, failedAtMs, interrupted: false };
    }
    if (status === 'cancelled') {
      const authoritativeMs = parseTerminalTimestampMs(run.completed_at);
      const failedAtMs = authoritativeMs ?? (
        typeof turn.failedAtMs === 'number' && Number.isFinite(turn.failedAtMs) && turn.failedAtMs > 0
          ? turn.failedAtMs
          : undefined
      );
      if (turn.interrupted && turn.errorText === undefined && turn.failedAtMs === failedAtMs) return turn;
      changed = true;
      return { ...turn, interrupted: true, errorText: undefined, failedAtMs };
    }
    if (status === 'completed') {
      if (turn.errorText === undefined && turn.failedAtMs === undefined && !turn.interrupted) return turn;
      changed = true;
      return { ...turn, errorText: undefined, failedAtMs: undefined, interrupted: false };
    }
    return turn;
  });
  return changed ? next : turns;
}

type Receipt = Pick<ChatTurn, 'id' | 'agentId' | 'runId' | 'agentRequestId' | 'modelUsed' | 'effortUsed' | 'streaming'>;
type Client = Pick<typeof cuemeshClient, 'getSessionEvents' | 'getConnectionRevision'>;

export function acceptedAgentRequest(event: CueMeshPromptEvent): string | undefined {
  if (event.event_type !== 'prompt.options.accepted') return;
  const { provider, turn_id, agent_request_id } = event.data;
  const id = agent_request_id ?? (provider === 'codex-app-server' ? turn_id : undefined);
  if (typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id)) return id;
}

// Older persisted messages carry a run ID but no provider ID. Read only this
// session on explicit copy. Never infer an ID from tool output or message text.
async function historicalId(client: Client, runId: string, session: string) {
  const revision = client.getConnectionRevision();
  const signal = AbortSignal.timeout(5000);
  let cursor = -1;
  let id: string | undefined;
  for (let pageIndex = 0; pageIndex < 16; pageIndex++) {
    if (signal.aborted || revision !== client.getConnectionRevision()) return;
    const page = await client.getSessionEvents(session, cursor, signal);
    assertEventCursor(cursor, page);
    for (const event of page.events) {
      if (!belongsToRun(event, runId, session)) continue;
      if (event.event_type === 'prompt.started') id = undefined;
      if (event.event_type === 'prompt.options.accepted') id = acceptedAgentRequest(event);
      if (['prompt.completed', 'prompt.failed', 'prompt.cancelled'].includes(event.event_type)) return id;
    }
    if (page.events.length < eventPageLimit) return id;
    cursor = page.next_after;
  }
  return undefined;
}

export async function requestDetails(client: Client, turn: Receipt, session: string) {
  const revision = client.getConnectionRevision();
  let id = turn.agentRequestId;
  if (!id && turn.runId && session && !turn.streaming) {
    id = await historicalId(client, turn.runId, session).catch(() => undefined);
  }
  if (revision !== client.getConnectionRevision()) throw new Error('CueMesh connection changed');
  return JSON.stringify({
    request_id: turn.runId || turn.id,
    agent_request_id: id ?? null,
    session_id: session || null,
    agent_id: turn.agentId,
    model: turn.modelUsed || null,
    effort: turn.effortUsed || null,
  }, null, 2);
}
