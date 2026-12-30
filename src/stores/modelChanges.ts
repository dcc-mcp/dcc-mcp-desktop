import type { SessionModelCatalog, WorkbenchThread } from '../types/workbench';
import { isProactiveTurn } from '../lib/autonomy';
import type { WorkbenchState } from './useWorkbenchStore';

export interface ModelChange {
  sequence: number;
  connection: number;
  session: string;
  agent: string;
  turn: string;
  run?: string;
  from: string;
  to: string;
}

type Source = Pick<WorkbenchState, 'activeThreadId' | 'activeAgentId' | 'threads' | 'modelChanges'>;

/** Store presentation metadata separately. A change never becomes a chat message or model input. */
export function confirmedModelChange(state: Source, connection: number,
  before: SessionModelCatalog, after: SessionModelCatalog): Partial<Pick<Source, 'modelChanges'>> {
  const prior = before.currentModel;
  const current = after.currentModel;
  if (!prior || !current || prior === current || before.unconfirmed || after.unconfirmed ||
      before.source === 'default' || after.source === 'default') return {};
  const thread = state.threads.find(item => item.id === state.activeThreadId);
  if (!thread?.turns?.length || thread.isDraft || thread.personalPlaceholder || !thread.cuemeshSessionId ||
      thread.agentId !== state.activeAgentId) return {};
  let index = thread.turns.length - 1;
  while (index >= 0 && isProactiveTurn(thread.turns[index])) index--;
  const anchor = thread.turns[index];
  if (!anchor) return {};
  const from = before.models.find(item => item.value === prior)?.label || prior;
  const to = after.models.find(item => item.value === current)?.label || current;
  const entry: ModelChange = {
    sequence: (state.modelChanges.at(-1)?.sequence ?? 0) + 1,
    connection, session: thread.cuemeshSessionId, agent: thread.agentId, turn: anchor.id,
    run: anchor.runId || undefined, from: from === to ? prior : from, to: from === to ? current : to,
  };
  const recent = state.modelChanges.filter(item => item.connection === connection).slice(-127);
  return { modelChanges: [...recent, entry] };
}

/** Bind an optimistic anchor only after admission to the same session and agent. */
export function bindModelChangeRun(events: ModelChange[], connection: number, session: string,
  agent: string, turn: string, receipt: { id: string; session_id?: string | null; agent_id?: string | null }) {
  if (!events.length || !receipt.id || receipt.session_id !== session || receipt.agent_id !== agent) return events;
  const matches = (event: ModelChange) => !event.run && event.connection === connection &&
    event.session === session && event.agent === agent && event.turn === turn;
  if (!events.some(matches)) return events;
  return events.map(event => matches(event) ? { ...event, run: receipt.id } : event);
}

/** Server history can replace an optimistic turn ID. Its native run ID stays stable. */
export function modelChangesByTurn(events: readonly ModelChange[] | undefined,
  thread: WorkbenchThread | null, connection: number) {
  const rows = new Map<string, ModelChange[]>();
  if (!thread?.turns?.length || !events?.length) return rows;
  const scoped = events.filter(event => event.connection === connection &&
    event.session === thread.cuemeshSessionId && event.agent === thread.agentId);
  if (!scoped.length) return rows;
  const byRun = new Map(thread.turns.filter(turn => turn.runId).map(turn => [turn.runId, turn.id]));
  for (const event of scoped) {
    const key = (event.run && byRun.get(event.run)) || event.turn;
    const existing = rows.get(key);
    if (existing) existing.push(event);
    else rows.set(key, [event]);
  }
  return rows;
}
