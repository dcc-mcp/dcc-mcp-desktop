import { cuemeshClient } from '../../../api/cuemeshClient';
import { isSidebarAvailable, manage_sidebar } from '../../../api/manageSidebar';
import type { ClientSurfaceActionEvent } from '../../../api/surfaceBridgeClient';
import { useWorkbenchStore, type WorkbenchState } from '../../../stores/useWorkbenchStore';
import { materialThreads } from '../materialSearch';
import { setWorkbenchPanels } from '../workbenchPanels';
import { bindDesktopRead } from './scope';
import { isConversationAction } from '../../../lib/conversationDisplay';
import { conversationAction } from './conversationActions';

export function scopedSession(state: WorkbenchState) {
  const active = state.threads.find(thread => thread.id === state.activeThreadId);
  if (!active || !state.cuemeshOnline || state.bootstrapPhase !== 'ready' ||
      state.liveRosterRevision !== cuemeshClient.getConnectionRevision() ||
      !state.leadAgentId || (state.activeAgentId && state.activeAgentId !== state.leadAgentId) ||
      !materialThreads([active], state.leadAgentId, true).length) return null;
  return active.cuemeshSessionId || null;
}

export interface ScopedResult {
  ok: boolean;
  result?: Record<string, unknown>;
  error?: string;
}

const reject = (error: string): ScopedResult => ({ ok: false, error });

/** Do not serve replayed or broadcast reads from a second user's window. */
export async function dispatchScopedAction(
  event: ClientSurfaceActionEvent,
  clientId: string,
  current: () => boolean,
): Promise<ScopedResult> {
  if (isConversationAction(event.action)) return conversationAction(event, clientId, current);
  const state = useWorkbenchStore.getState();
  const session = scopedSession(state);
  if (!session || event.targetClientId !== clientId || event.sessionId !== session ||
      event.agentId !== state.leadAgentId) return reject('denied');
  const age = Date.now() - Date.parse(event.createdAt);
  if (!Number.isFinite(age) || age < -5_000 || age > 120_000 || !current()) return reject('stale');
  if (event.action === 'compose_home_art') {
    const bound = await bindDesktopRead(event, current);
    if (bound.status !== 'ok') return reject(bound.status);
    const { composeHomeArt } = await import('../occasion/artDirection');
    if (!bound.scope.current()) return reject('stale');
    return composeHomeArt(event.params, state.leadAgentId, state.liveRosterRevision);
  }
  if (event.action === 'manage_sidebar') {
    if (!isSidebarAvailable()) return reject('profile_unavailable');
    const bound = await bindDesktopRead(event, current);
    if (bound.status !== 'ok') return reject(bound.status);
    if (!bound.scope.current()) return reject('stale');
    const receipt = manage_sidebar(event.params);
    if (receipt.code === 'approval_required' || receipt.code === 'review_pending') {
      await setWorkbenchPanels({ sidebarCollapsed: false });
    }
    if (!bound.scope.current()) return reject('stale');
    return { ok: receipt.ok, result: { ...receipt }, error: receipt.ok ? undefined : receipt.code };
  }
  const { handleAssistantAction } = await import('./desktopActions');
  if (!current()) return reject('stale');
  const result = await handleAssistantAction(event, current);
  if (!result) return reject('unsupported');
  if (!current()) return reject('stale');
  if (result.status !== 'ok' && result.status !== 'empty') return reject(result.status);
  return { ok: true, result: { ...result } };
}
