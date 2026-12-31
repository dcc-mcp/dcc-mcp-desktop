import { cuemeshClient } from '../../../api/cuemeshClient';
import { bindCueMeshConnection } from '../../../api/cuemeshNextClient';
import type { ClientSurfaceActionEvent } from '../../../api/surfaceBridgeClient';
import { resolveCueMeshOrigin } from '../../../platform/platformAdapter';
import { useWorkbenchStore } from '../../../stores/useWorkbenchStore';
import { materialProject, materialThreads } from '../materialSearch';

export interface DesktopReadScope {
  key: string;
  agentId: string;
  revision: number;
  current: (selectedThread?: string) => boolean;
  roster: () => ReturnType<typeof materialThreads>;
}

export function sameCredentials() {
  try {
    const token = typeof window === 'undefined' ? null : window.localStorage?.getItem('cuemesh_token')?.trim();
    return (token ? 'Bearer ' + token : undefined) === cuemeshClient.getAuthHeaders().Authorization;
  } catch {
    return false;
  }
}

/** Bind reads to the authenticated live roster, never a startup snapshot or parameters supplied by a model. */
export async function bindDesktopRead(event: ClientSurfaceActionEvent, connected = () => true) {
  const initial = useWorkbenchStore.getState();
  const revision = cuemeshClient.getConnectionRevision();
  const agentId = initial.leadAgentId;
  const active = initial.threads.find((thread) => thread.id === initial.activeThreadId);
  if (!connected() || !initial.cuemeshOnline || initial.bootstrapPhase !== 'ready') return { status: 'disconnected' } as const;
  if (initial.liveRosterRevision !== revision) return { status: 'stale' } as const;
  if (!active || !agentId || event.agentId !== agentId || !event.sessionId ||
      event.sessionId !== active.cuemeshSessionId || !materialThreads([active], agentId, true).length ||
      cuemeshClient.getBaseUrl() !== resolveCueMeshOrigin() || !sameCredentials()) {
    return { status: 'denied' } as const;
  }
  const sameConnection = bindCueMeshConnection();
  const studio = cuemeshClient.getStudioBridgeUrl();
  const grants = new Map(materialThreads(initial.threads, agentId, true).map((thread) => [
    thread.id, { session: thread.cuemeshSessionId, project: materialProject(thread) },
  ]));
  const roster = () => materialThreads(useWorkbenchStore.getState().threads, agentId, true);
  const current = (selectedThread = active.id) => {
    const state = useWorkbenchStore.getState();
    const live = roster();
    return connected() && state.cuemeshOnline && state.bootstrapPhase === 'ready' && state.leadAgentId === agentId &&
      state.activeAgentId === initial.activeAgentId &&
      state.liveRosterRevision === revision && cuemeshClient.getConnectionRevision() === revision &&
      studio === cuemeshClient.getStudioBridgeUrl() && sameConnection() && sameCredentials() &&
      state.activeThreadId === selectedThread && live.length === grants.size && live.every((thread) => {
        const grant = grants.get(thread.id);
        return grant?.session === thread.cuemeshSessionId && grant.project === materialProject(thread);
      });
  };
  const account = await cuemeshClient.getDisplayAccountScope();
  if (!current()) return { status: 'stale' } as const;
  if (!account || account.revision !== revision) return { status: 'denied' } as const;
  const scope: DesktopReadScope = {
    key: JSON.stringify([account.account, agentId]), agentId, revision, current, roster,
  };
  return { status: 'ok', scope } as const;
}
