import type { CueMeshPromptEvent, cuemeshClient } from '../api/cuemeshClient';
import type { ChatTurn } from '../types/workbench';
import { belongsToRun } from './assistantExecution';
import { assertEventCursor, eventPageLimit } from './cueMeshCursor';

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
