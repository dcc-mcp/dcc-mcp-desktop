import type { LiveDccTarget } from '@dcc-mcp/live-call/types';
import { captureDccRun, resolveDccRun, sameDccTarget } from './dccRunTarget';
import type { WorkbenchThread } from '../types/workbench';
import { isDraftThreadId } from './threadLifecycle';

type Selection = Parameters<typeof captureDccRun>[0] & {
  activeThreadId?: string | null;
  threads: Pick<WorkbenchThread, 'id' | 'cuemeshSessionId'>[];
};

export interface CallBinding {
  dccTarget?: LiveDccTarget;
  stillCurrent: (sessionId: string | null | undefined) => boolean;
}

function resolveSelection(snapshot: Selection) {
  const intent = captureDccRun(snapshot, 'desktop');
  const target = resolveDccRun(intent, snapshot.instances);
  if (intent.target && target.kind !== 'online') return { kind: 'unavailable' } as const;
  if (target.kind === 'online' && (!target.binding.app || target.pid > 0xffff_ffff ||
      !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(target.binding.id))) {
    return { kind: 'unavailable' } as const;
  }
  return target;
}

/** Capture before creating a draft or opening the microphone. The gateway checks it again. */
export function captureCallBinding(snapshot: () => Selection): CallBinding | null {
  const before = snapshot();
  const target = resolveSelection(before);
  if (target.kind === 'unavailable') return null;
  const dccTarget = target.kind === 'online' ? {
    app: target.binding.app, instanceId: target.binding.id, pid: target.pid,
  } : undefined;
  const threadId = before.activeThreadId;
  return {
    dccTarget,
    stillCurrent(sessionId) {
      const current = snapshot();
      if (!sameDccTarget(target, resolveSelection(current))) return false;
      const thread = current.threads.find(row => row.id === current.activeThreadId);
      if (dccTarget && (!sessionId || isDraftThreadId(sessionId))) return false;
      if (threadId === current.activeThreadId && !threadId) return !dccTarget;
      // Materializing a draft can replace the local thread ID. Only the returned
      // server conversation may then own the dial.
      return !!thread && !!sessionId && thread.cuemeshSessionId === sessionId;
    },
  };
}
