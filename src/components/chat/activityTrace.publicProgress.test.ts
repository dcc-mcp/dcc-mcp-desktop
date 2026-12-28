import { describe, expect, it } from 'vitest';
import { traceGroups } from './activityTrace';
import { publicProgressStep, type PublicProgressContext } from '../../lib/publicProgress';
import type { ExecutionStep } from '../../types/workbench';

const context: PublicProgressContext = { sessionId: 's', runId: 'r', attempt: 1 };
const labels = { command: 'Command', read: 'Read file', tool: 'Tool call', delegate: 'Assign subagent', progress: 'Progress' };

function progress(seq: number, summary: string): ExecutionStep {
  return publicProgressStep({ event_type: 'prompt.progress', session_id: 's', seq,
    data: { run_id: 'r', attempt: 1, visibility: 'public', summary } } as never, context)!;
}

describe('public progress activity grouping', () => {
  it('keeps progress summaries as their own ordered groups around tool steps', () => {
    const groups = traceGroups([
      progress(4, 'Opening the scene'),
      { id: 'tool-1', status: 'running', text: 'Inspect scene', toolName: 'inspect' },
      progress(5, 'Waiting for the scene result'),
    ], true, labels);
    expect(groups.map(group => group.kind)).toEqual(['progress', 'tool', 'progress']);
    expect((groups[0].items[0] as { name?: string }).name).toBe('Opening the scene');
    expect((groups[2].items[0] as { name?: string }).name).toBe('Waiting for the scene result');
  });
});
