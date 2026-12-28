import { describe, expect, it, vi } from 'vitest';
import type { PromptEvent, Run, SubagentChild, read } from './client';
import {
  activeSessionRuns, applyRecoveredRunEvents, projectSubagentRun, stopDisplayedSubagent,
} from './recoverRun';

const child: SubagentChild = {
  mode: 'cuemesh-managed', label: 'Reviewer', session_id: 'child', agent_id: 'reviewer',
  proposal_id: 'proposal', run_id: 'followup', status: 'retry_wait',
};
const running: Run = {
  id: 'original', agent_id: child.agent_id, session_id: child.session_id,
  kind: 'prompt', source: 'subagent', status: 'running',
};
const retry: Run = { ...running, id: child.run_id, status: 'retry_wait', source: 'subagent_followup' };
const runs = [retry, running];

describe('run recovery', () => {
  it('restarts the selected reply without losing its user message or appending foreign events', () => {
    const event = (seq: number, event_type: string, data: PromptEvent['data']): PromptEvent => ({
      seq, event_type, data: { run_id: running.id, ...data },
    });
    const first = applyRecoveredRunEvents({ runId: running.id, text: '' }, [
      event(1, 'message.created', { role: 'user', message_id: 'question' }),
      event(2, 'prompt.delta', { delta: 'partial' }),
      event(3, 'prompt.delta', { run_id: retry.id, delta: 'unrelated' }),
    ]);
    const resumed = applyRecoveredRunEvents(first, [
      event(4, 'prompt.started', {}),
      event(5, 'prompt.delta', { delta: 'A\n' }),
      event(6, 'prompt.delta', {}),
      event(7, 'prompt.delta', { delta: 'A\n' }),
      event(8, 'message.created', { role: 'assistant', message_id: 'answer' }),
      event(9, 'message.created', { role: 'user' }),
      event(10, 'prompt.started', { run_id: retry.id }),
    ]);
    expect(resumed).toMatchObject({ runId: running.id, userMessageId: 'question', text: 'A\nA\n' });
    expect(first).toMatchObject({ userMessageId: 'question', text: 'partial' });
  });

  it('scopes active prompts to the session and prioritizes execution over a waiting retry', () => {
    const index = [
      ...runs, { ...running, id: 'team-run', kind: 'team' },
      { ...running, id: 'other-turn', session_id: 'sibling' },
      { ...running, id: 'finished', status: 'completed' },
    ];
    expect(activeSessionRuns(index, '')).toEqual([]);
    expect(activeSessionRuns(index, child.session_id)).toEqual(runs);
    expect(projectSubagentRun(child, index)).toEqual({
      ...child, run_id: running.id, status: 'running', stopDisabled: false,
    });
    expect(projectSubagentRun(child, [retry])).toMatchObject({ status: 'retry_wait', stopDisabled: false });
    expect(projectSubagentRun(child, [{ ...retry, status: 'queued' }]).stopDisabled).toBe(true);
    expect(projectSubagentRun(child, [retry, { ...running, status: 'cancel_requested' }]))
      .toMatchObject({ run_id: running.id, status: 'cancel_requested', stopDisabled: true });
  });

  it('clears stale activity but keeps terminal status when no single run owns the stop', () => {
    expect(projectSubagentRun(child, [retry, { ...retry, id: 'ambiguous' }]).status).toBeNull();
    expect(projectSubagentRun({ ...child, status: null }, [])).toMatchObject({ status: null, stopDisabled: true });
    expect(projectSubagentRun({ ...child, status: 'failed' }, []))
      .toMatchObject({ status: 'failed', stopDisabled: true });
    expect(projectSubagentRun(child, [running, { ...retry, agent_id: 'other' }]).stopDisabled).toBe(true);
  });

  it('does not grant delegated control for external, direct, duplicate or unverified turns', () => {
    expect(projectSubagentRun({ ...child, mode: 'external' }, runs).stopDisabled).toBe(true);
    expect(projectSubagentRun({ ...child, proposal_id: '..' }, runs).stopDisabled).toBe(true);
    expect(projectSubagentRun(child, [retry, { ...running, source: 'web' }]).stopDisabled).toBe(true);
    expect(projectSubagentRun(child, [...runs, { ...running, session_id: 'other' }]).stopDisabled).toBe(true);
    expect(projectSubagentRun(child, [running]).stopDisabled).toBe(true);
  });
});

describe('stopping a recovered subagent', () => {
  const connection = { baseUrl: 'http://127.0.0.1:7474', token: '' };
  const shown = projectSubagentRun(child, runs);
  const roster = { parent: null, children: [child] };
  const receipt = { ...running, status: 'cancel_requested' };
  const expectedCalls = [
    [connection, { kind: 'subagents', session_id: 'parent' }],
    [connection, { kind: 'runs' }],
    [connection, { kind: 'cancel_run', id: running.id }],
  ];
  const preflight = () => vi.fn().mockResolvedValueOnce(roster).mockResolvedValueOnce({ runs });
  const stop = (request: typeof read, current = () => true) =>
    stopDisplayedSubagent(connection, 'parent', shown, current, request);

  it.each(['cancel_requested', 'cancelled', 'completed', 'failed'])('accepts a matching %s receipt', async status => {
    const result = { ...running, status };
    const request = preflight().mockResolvedValueOnce(result);
    await expect(stop(request)).resolves.toEqual(result);
    expect(request.mock.calls).toEqual(expectedCalls);
  });

  it('rejects unverified rows and unsafe parent IDs before reading anything', async () => {
    const request = vi.fn();
    await stopDisplayedSubagent(connection, 'parent', child, () => true, request);
    for (const parent of ['', '.', ' parent', child.session_id]) {
      await stopDisplayedSubagent(connection, parent, shown, () => true, request);
    }
    expect(request).not.toHaveBeenCalled();
  });

  it.each([0, 1, 2, 3])('discards stale work after %i requests when the session changes', async count => {
    const request = preflight().mockResolvedValueOnce(receipt);
    await expect(stop(request, () => request.mock.calls.length < count)).resolves.toBeUndefined();
    expect(request.mock.calls).toEqual(expectedCalls.slice(0, count));
  });

  it.each([
    { parent: { session_id: 'another-parent' }, children: [child] },
    { parent: null, children: null },
    { parent: null, children: [child, child] },
    { parent: null, children: [{ ...child, proposal_id: 'replaced' }] },
    { parent: null, children: [{ ...child, agent_id: 'other' }] },
  ])('stops at an invalid or changed roster %#', async updated => {
    const request = vi.fn().mockResolvedValueOnce(updated);
    await expect(stop(request)).resolves.toBeUndefined();
    expect(request.mock.calls).toEqual(expectedCalls.slice(0, 1));
  });

  it.each([
    { runs: null }, { runs: [] }, { runs: [retry] }, { runs: [{ ...retry, status: 'running' }] },
    { runs: [retry, { ...running, status: 'cancel_requested' }] },
  ])('does not retarget the stop after the run index changes %#', async index => {
    const request = vi.fn().mockResolvedValueOnce(roster).mockResolvedValueOnce(index);
    await expect(stop(request)).resolves.toBeUndefined();
    expect(request.mock.calls).toEqual(expectedCalls.slice(0, 2));
  });

  it('requires a fresh selection when a waiting retry starts during preflight', async () => {
    const waiting = projectSubagentRun(child, [retry]);
    const request = vi.fn().mockResolvedValueOnce(roster)
      .mockResolvedValueOnce({ runs: [{ ...retry, status: 'running' }] });
    await expect(stopDisplayedSubagent(connection, 'parent', waiting, () => true, request)).resolves.toBeUndefined();
    expect(request.mock.calls).toEqual(expectedCalls.slice(0, 2));
  });

  it.each([
    { kind: 'team' }, { agent_id: 'other' }, { session_id: 'other' },
    { source: 'web' }, { id: retry.id }, { status: 'running' },
  ])('does not confirm a cancellation receipt with %j', async change => {
    const request = preflight().mockResolvedValueOnce({ ...receipt, ...change });
    await expect(stop(request)).resolves.toBeUndefined();
    expect(request.mock.calls).toEqual(expectedCalls);
  });

  it.each([0, 1, 2])('propagates a disconnect at step %i without retrying the write', async step => {
    const request = vi.fn();
    for (const response of [roster, { runs }].slice(0, step)) request.mockResolvedValueOnce(response);
    request.mockRejectedValueOnce(new Error('Connection lost'));
    await expect(stop(request)).rejects.toThrow('Connection lost');
    expect(request.mock.calls).toEqual(expectedCalls.slice(0, step + 1));
  });
});
