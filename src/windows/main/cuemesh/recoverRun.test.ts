import { describe, expect, it, vi } from 'vitest';
import type { Message, PromptEvent, Run, SubagentChild, read } from './client';
import {
  activeSessionRuns, applyRecoveredRunEvents, projectSubagentRun, stopDisplayedSubagent,
} from './recoverRun';

describe('recovered chat turns', () => {
  const current = { runId: 'turn', text: '' };
  const event = (seq: number, event_type: string, data: PromptEvent['data']): PromptEvent => ({
    id: 'event-' + seq, session_id: 'chat', seq, event_type, data: { run_id: 'turn', attempt: 1, ...data },
  });
  const message: Message = {
    id: 'plan', run_id: 'turn', session_id: 'chat', role: 'assistant', content: 'A\nB\n',
    images: [{ id: 'preview', name: 'preview.png', mimeType: 'image/png', data: 'iVBORw0KGgo=' }],
  };
  const snapshot = event(33, 'message.created', { role: 'assistant', message_id: message.id });

  it('keeps equal deltas, replaces them with the persisted reply and ignores late replay', () => {
    const second = event(32, 'prompt.delta', { delta: 'A\n' });
    const partial = applyRecoveredRunEvents(current, [
      event(30, 'message.created', { role: 'user', message_id: 'question' }),
      event(31, 'prompt.delta', { delta: 'A\n' }), second, second,
    ], [], 'chat');
    expect(partial.text).toBe('A\nA\n');
    const reply = applyRecoveredRunEvents(partial, [snapshot], [message], 'chat');
    expect(reply).toEqual({
      runId: 'turn', userMessageId: 'question', text: 'A\nB\n', images: message.images,
      replySource: {
        assistantMessageId: 'plan', attempt: 1, event: { seq: 33, id: 'event-33', session_id: 'chat' },
      },
    });
    expect(applyRecoveredRunEvents(reply, [second], [], 'chat')).toEqual(reply);
  });

  it('ignores unrelated user messages and deltas before advancing the recovered cursor', () => {
    const foreign = event(1, 'message.created', { role: 'user', message_id: 'other' });
    const recovered = applyRecoveredRunEvents(current, [
      { ...foreign, session_id: 'another-chat' },
      event(2, 'prompt.delta', { session_id: 'another-chat', delta: 'wrong session' }),
      event(3, 'prompt.delta', { run_id: 'another-turn', delta: 'wrong run' }),
    ], [], 'chat');
    expect(recovered).toEqual(current);
  });

  it('does not rebind a recovered prompt to a replayed user message or an older attempt', () => {
    const currentAttempt = { ...current, userMessageId: 'current', replySource: { event: { seq: 32 }, attempt: 2 } };
    const old = { message_id: 'old', role: 'user' };
    const recovered = applyRecoveredRunEvents(currentAttempt, [
      event(31, 'message.created', { ...old, attempt: 2 }),
      event(33, 'message.created', old),
    ], [], 'chat');
    expect(recovered).toEqual(currentAttempt);
  });

  it('clears the prior reply and its images on retry without losing the user message', () => {
    const prior = applyRecoveredRunEvents({ ...current, userMessageId: 'question' }, [snapshot], [message]);
    const retry = applyRecoveredRunEvents(prior, [
      event(34, 'prompt.started', { attempt: 2 }),
      event(35, 'prompt.delta', { attempt: 2, delta: 'replacement' }),
      event(36, 'prompt.delta', { attempt: 1, delta: 'stale' }),
    ]);
    expect(retry).toMatchObject({
      userMessageId: 'question', text: 'replacement', replySource: { attempt: 2, event: { seq: 35 } },
    });
    expect(retry.images).toBeUndefined();
    expect(retry.replySource.assistantMessageId).toBeUndefined();
  });
});

const child: SubagentChild = {
  mode: 'cuemesh-managed', label: 'Reviewer', session_id: 'child', agent_id: 'reviewer',
  proposal_id: 'proposal', run_id: 'followup', status: 'retry_wait',
};
const running: Run = {
  id: 'original', agent_id: child.agent_id, session_id: child.session_id,
  kind: 'prompt', source: 'subagent', status: 'running',
};
const retry: Run = { ...running, id: child.run_id, status: child.status, source: 'subagent_followup' };
const runs = [retry, running];

describe('delegated stop authority', () => {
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

describe('stopDisplayedSubagent', () => {
  const connection = { baseUrl: 'https://gateway.invalid', token: 'fixture' };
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

  it('revalidates the original connection and cancels only the displayed turn', async () => {
    const request = preflight().mockResolvedValueOnce(receipt);
    await expect(stop(request)).resolves.toEqual(receipt);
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

  it('propagates a lost cancellation receipt without retrying a write', async () => {
    const request = preflight().mockRejectedValueOnce(new Error('connection lost'));
    await expect(stop(request)).rejects.toThrow('connection lost');
    expect(request.mock.calls).toEqual(expectedCalls);
  });
});
