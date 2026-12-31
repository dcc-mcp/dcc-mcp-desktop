import { useMemo } from 'react';
import { ActivityTraceDisclosure } from '../../components/chat/ActivityTraceDisclosure';
import { publicToolName } from '../../lib/publicOperation.mjs';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import type { ExecutionStep } from '../../types/workbench';

/** Imported tool names are evidence of an invocation only. */
export function ExternalActivityTrace({ sessionId, messageId, tools, duration }: {
  sessionId: string; messageId: string; tools?: readonly string[] | null; duration?: string | null;
}) {
  const mode = useWorkbenchStore(state => state.reasoningDisplayMode);
  const steps = useMemo<ExecutionStep[]>(() => mode === 'hidden' || !Array.isArray(tools) ? [] :
    tools.slice(0, 256).map((name, index) => {
      const toolName = publicToolName(name);
      return { id: 'external_' + index, text: toolName ?? '', toolName, status: 'done', resultUnknown: true };
    }), [mode, tools]);
  if (mode === 'hidden' || (!duration && !steps.length)) return null;
  return <>
    {duration && <span className="text-xs tabular-nums text-[var(--dcc-secondary)]">{duration}</span>}
    {!!steps.length && <ActivityTraceDisclosure key={mode} sessionId={sessionId} runKey={messageId}
      steps={steps} displayMode={mode} streaming={false} />}
  </>;
}
