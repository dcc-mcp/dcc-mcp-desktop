import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ProjectRegistryError, subscribeProjectRegistry, uniqueProjects,
  type ProjectFailure, type ProjectListing, type ProjectReceipt, type ProjectRegistry, type ProjectScope,
} from '../../../api/projectRegistry';
import { useWorkbenchStore } from '../../../stores/useWorkbenchStore';

interface Snapshot extends ProjectListing {
  loading: boolean;
  failure?: ProjectFailure;
  unconfirmed?: boolean;
}

function failure(error: unknown): ProjectFailure {
  return error instanceof ProjectRegistryError ? error.code : 'unavailable';
}

/** The caller keys this hook's subtree by connection revision and manifest lead. */
export function useProjectRegistry(registry: ProjectRegistry, scope: ProjectScope | null, agentId?: string) {
  const [snapshot, setSnapshot] = useState<Snapshot>({ projects: [], canCreate: false, loading: !!scope });
  const [creating, setCreating] = useState(false);
  const read = useRef<AbortController | null>(null);
  const write = useRef<AbortController | null>(null);
  const refreshPending = useRef(false);

  const refresh = useCallback(async () => {
    if (!scope || scope.connectionRevision !== registry.getConnectionRevision()) return;
    if (write.current) {
      refreshPending.current = true;
      return;
    }
    read.current?.abort();
    const controller = new AbortController();
    read.current = controller;
    setSnapshot(previous => ({ projects: previous.projects, loading: true, canCreate: false }));
    try {
      const listing = await registry.list(scope, controller.signal);
      if (!controller.signal.aborted && registry.getConnectionRevision() === scope.connectionRevision) {
        setSnapshot({ ...listing, loading: false });
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        setSnapshot({ projects: [], canCreate: false, loading: false, failure: failure(error) });
      }
    } finally {
      if (read.current === controller) read.current = null;
    }
  }, [registry, scope]);

  useLayoutEffect(() => () => {
    read.current?.abort();
    write.current?.abort();
    refreshPending.current = false;
  }, [registry, scope]);

  useEffect(() => {
    if (!scope) return;
    const stopNotifications = subscribeProjectRegistry(revision => {
      if (revision === scope.connectionRevision) void refresh();
    });
    // Observe only a fresh terminal receipt. Replaying history or displaying a tool name cannot create a project.
    const stopResults = useWorkbenchStore.subscribe((state, previous) => {
      const result = state.lastResult;
      if (!result || result === previous.lastResult || result.state !== 'success' ||
          state.liveRosterRevision !== scope.connectionRevision || !state.cuemeshOnline ||
          state.bootstrapPhase !== 'ready' || result.runId === previous.lastResult?.runId) return;
      const thread = state.threads.find(row => row.id === state.activeThreadId && row.cuemeshSessionId === result.sessionId);
      const turn = thread?.turns.at(-1);
      if (thread?.agentId !== scope.leadId || !turn || turn.runId !== result.runId ||
          (turn.inputOwner && turn.inputOwner.connection !== scope.connectionRevision)) return;
      if (turn.steps.some(step => step.status === 'done' && !step.cancelled &&
          /^(?:mcp__[\w.-]+__)?create_project$/u.test(step.toolName ?? ''))) void refresh();
    });
    void refresh();
    return () => { stopNotifications(); stopResults(); };
  }, [scope, refresh, agentId]);

  async function create(name: string): Promise<ProjectReceipt | null> {
    if (!scope || write.current || read.current || !snapshot.canCreate ||
        scope.connectionRevision !== registry.getConnectionRevision()) return null;
    const controller = new AbortController();
    write.current = controller;
    setCreating(true);
    try {
      const receipt = await registry.create(scope, name, controller.signal);
      if (controller.signal.aborted || registry.getConnectionRevision() !== scope.connectionRevision) return null;
      const projects = uniqueProjects([...snapshot.projects, receipt.project]);
      setSnapshot({ ...snapshot, projects });
      return receipt;
    } catch (error) {
      if (controller.signal.aborted || registry.getConnectionRevision() !== scope.connectionRevision) return null;
      const code = failure(error);
      if (code === 'invalidName' || code === 'conflict') throw new ProjectRegistryError(code);
      setSnapshot({ projects: [], canCreate: false, loading: false, failure: code, unconfirmed: true });
      return null;
    } finally {
      if (write.current === controller && !controller.signal.aborted) {
        write.current = null;
        setCreating(false);
        if (refreshPending.current) {
          refreshPending.current = false;
          void refresh();
        }
      }
    }
  }

  return { ...snapshot, creating, create, refresh };
}
