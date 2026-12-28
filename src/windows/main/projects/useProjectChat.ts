import { useLayoutEffect, useRef, useState } from 'react';
import type { ProjectRegistry, ProjectScope, RegisteredProject } from '../../../api/projectRegistry';
import type { WorkspaceModeId } from '../../../config/workspaceModes';
import { useExternalSessionsStore } from '../../../stores/useExternalSessionsStore';
import { captureDraftGuard, useWorkbenchStore } from '../../../stores/useWorkbenchStore';
import { projectAgents } from './projectGroups';

export type StartProjectChat = (agentId: string, projectDir: string, revision: number) => Promise<string | null>;

interface ChatOptions {
  mode: WorkspaceModeId;
  registry: ProjectRegistry;
  scope: ProjectScope | null;
  agentId?: string;
  projects: readonly RegisteredProject[];
  onStart: StartProjectChat;
}

export function useProjectChat({ mode, registry, scope, agentId, projects, onStart }: ChatOptions) {
  const [starting, setStarting] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const latestProjects = useRef(projects);
  const generation = useWorkbenchStore(state => state.draftGeneration);
  const selectedThread = useWorkbenchStore(state => state.activeThreadId);

  // A refresh can replace every row object while the store is opening a session.
  // Keep that request locked, and only revalidate the target before dispatch.
  useLayoutEffect(() => {
    latestProjects.current = projects;
  }, [projects]);

  useLayoutEffect(() => {
    setStarting(null);
    setFailed(false);
    return () => {
      pending.current?.abort();
      pending.current = null;
    };
  }, [agentId, generation, mode, registry, scope, selectedThread]);

  async function start(project: RegisteredProject) {
    if (!scope || !agentId || pending.current || !projects.includes(project)) return;
    const controller = new AbortController();
    const before = useWorkbenchStore.getState();
    const ownsDraft = captureDraftGuard(before);
    const external = useExternalSessionsStore.getState().activeSession;
    const current = () => {
      const state = useWorkbenchStore.getState();
      const { owner, chat } = projectAgents(state.cuemeshAgents, mode, state.leadAgentId, state.activeAgentId);
      return !controller.signal.aborted && registry.getConnectionRevision() === scope.connectionRevision &&
        state.liveRosterRevision === scope.connectionRevision && state.bootstrapPhase === 'ready' && state.cuemeshOnline &&
        state.workspaceMode === mode && state.railView === before.railView && ownsDraft(state) &&
        state.activeThreadId === selectedThread && state.draftGeneration === generation &&
        state.activeAgentId === before.activeAgentId && state.leadAgentId === before.leadAgentId &&
        owner?.id === scope.leadId && chat?.id === agentId &&
        useExternalSessionsStore.getState().activeSession === external;
    };
    if (!current()) return;
    pending.current = controller;
    setStarting(project.id);
    setFailed(false);
    try {
      await registry.verify(scope, controller.signal);
      if (!current() || !latestProjects.current.some(row => row.id === project.id && row.path === project.path)) return;
      // The store atomically saves the prior composer and selects a new, validated session.
      const id = await onStart(agentId, project.path, scope.connectionRevision);
      if (!id && current()) setFailed(true);
    } catch {
      if (current()) setFailed(true);
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setStarting(null);
      }
    }
  }

  return { start, starting, failed };
}
