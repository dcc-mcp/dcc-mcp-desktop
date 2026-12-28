import { describe, expect, it } from 'vitest';
import type { CueMeshPromptEvent } from '../api/cuemeshClient';
import {
  isPublicProgressStep,
  mergePublicProgressSteps,
  publicProgressStep,
  type PublicProgressContext,
} from './publicProgress';

const context: PublicProgressContext = { sessionId: 'session-a', runId: 'run-a', attempt: 2 };

function event(seq: number, summary: string, extra: Record<string, unknown> = {}): CueMeshPromptEvent {
  return {
    event_type: 'prompt.progress', session_id: context.sessionId, seq,
    data: {
      run_id: context.runId,
      attempt: context.attempt,
      visibility: 'public',
      summary,
      ...extra,
    } as CueMeshPromptEvent['data'],
  };
}

describe('public progress projection', () => {
  it('accepts only the exact public run contract and keeps status truthful', () => {
    const step = publicProgressStep(event(8, 'Preparing the scene'), context);
    expect(step).toMatchObject({ text: 'Preparing the scene', status: 'running', toolName: 'public_progress' });
    expect(step && isPublicProgressStep(step)).toBe(true);
    expect(publicProgressStep(event(9, 'Finished the scene', { status: 'completed' }), context)?.status).toBe('done');
    expect(publicProgressStep(event(10, 'The operation failed', { status: 'failed' }), context)?.status).toBe('failed');
  });

  it('fails closed for private or raw payload-like summaries and mismatched ownership', () => {
    for (const summary of ['private reasoning', 'Read C:\\secret\\scene.mb', 'args: { token: secret }', 'https://example.test']) {
      expect(publicProgressStep(event(1, summary), context)).toBeUndefined();
    }
    expect(publicProgressStep(event(1, 'Other run', { run_id: 'run-b' }), context)).toBeUndefined();
    const internal = event(1, 'No visibility');
    (internal.data as Record<string, unknown>).visibility = 'internal';
    expect(publicProgressStep(internal, context)).toBeUndefined();
  });

  it('sorts by event identity, deduplicates replays and retains equal distinct summaries', () => {
    const first = mergePublicProgressSteps([], [event(12, 'Same summary'), event(10, 'Earlier'), event(12, 'Same summary')], context);
    const second = mergePublicProgressSteps(first, [event(11, 'Same summary'), event(10, 'Earlier')], context);
    expect(second.filter(isPublicProgressStep).map(step => [step.publicProgress.seq, step.text])).toEqual([
      [10, 'Earlier'], [11, 'Same summary'], [12, 'Same summary'],
    ]);
  });
});
