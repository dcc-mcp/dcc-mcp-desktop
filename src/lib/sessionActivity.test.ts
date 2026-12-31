import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { cuemeshClient, type CueMeshPromptEvent } from '../api/cuemeshClient';
import { readRecentActivity } from '../windows/main/useThreadActivity';
import { SessionActivity } from './sessionActivity';
import { publicCommandLabel, publicToolName } from './publicOperation.mjs';

const event = (seq: number, event_type: string, data: Record<string, unknown> = {}, session = 's'): CueMeshPromptEvent => ({
  seq, session_id: session, event_type, data: { run_id: 'r', attempt: 1, ...data },
});
const command = { tool_id: 'c', kind: 'commandExecution', title: 'git status --short --branch -- ignored-argument' };
const receipt = { schema: 'cuemesh.command_receipt.v1', state: 'exited', attempt: 1,
  command_id: 'c', run_id: 'r', exit_code: 2, elapsed_ms: 1050, output_summary: 'Failed' };
const include = (id: string) => id === 'r';

describe('activity history ownership and display', () => {
  let trace: SessionActivity;
  beforeEach(() => { trace = new SessionActivity('s'); });
  afterEach(() => { vi.restoreAllMocks(); });

  it('deduplicates events and attaches only matching public output, never private reasoning', () => {
    const first = [
      event(0, 'prompt.started'), event(1, 'prompt.delta', { delta: 'Reviewing the folder.' }),
      event(2, 'prompt.thought.delta', { delta: 'private-output' }),
      event(3, 'prompt.reply.promote_to_thought'),
      event(4, 'prompt.tool.started', command),
      event(5, 'prompt.tool.completed', { tool_id: 'c', command_receipt: receipt }),
      event(6, 'prompt.progress', { visibility: 'private', summary: 'private-output' }),
      event(7, 'prompt.progress', { visibility: 'public', status: 'completed', summary: 'Finished checking.' }),
      event(8, 'prompt.tool.completed', { tool_id: 'd', kind: 'fileChange' }),
      event(9, 'prompt.tool.completed', { tool_id: 'e', kind: 'webSearch', title: 'https://example.org/docs' }),
    ];
    expect([...trace.append(first, include)]).toEqual(['r']);
    expect(trace.append(first, include).size).toBe(0);
    expect(trace.steps('r')).toMatchObject([
      { kind: 'summary', text: 'Reviewing the folder.' },
      { text: 'git status --short --branch …', command: { exitCode: 2, elapsedMs: 1050 }, status: 'failed' },
      { text: 'Finished checking.' }, { toolName: 'fileChange' }, { toolName: 'webSearch' },
    ]);
    expect(JSON.stringify(trace.steps('r'))).not.toMatch(/private-output|ignored-argument/);
    expect(trace.steps('r').at(-1).text).toContain('https://example.org/docs');
  });

  it('rejects foreign sessions, runs and attempts and leaves a missing tool result unconfirmed', () => {
    trace.append([event(1, 'prompt.tool.started', command)], include);
    const before = trace.snapshot();
    trace.append([event(2, 'prompt.tool.started', { tool_id: 'f', attempt: 2, tool_name: 'read_file' }),
      event(3, 'prompt.tool.completed', { tool_id: 'c', command_receipt: receipt }),
      event(4, 'prompt.tool.completed', { tool_id: 'f', attempt: 2 }, 'other'),
      event(5, 'prompt.tool.completed', { tool_id: 'f', attempt: 2, session_id: 'other' }),
      event(6, 'prompt.tool.completed', { tool_id: 'f', attempt: 2, run_id: 'other' }),
      event(7, 'prompt.completed', { attempt: 2 })], include);
    expect(trace.steps('r')).toMatchObject([{ resultUnknown: true, text: 'read_file' }]);
    expect(before.get('r')[0].status).toBe('running');
    expect(trace.steps('other')).toBeUndefined();
  });

  it('reads at most four pages and never initiates a run', async () => {
    const get = vi.spyOn(cuemeshClient, 'getSessionEvents').mockImplementation(async (_, after) => ({
      events: Array.from({ length: 128 }, (__, i) => event(after + 1 + i, 'prompt.tool.completed',
        { tool_id: 'i' + (after + i), tool_name: 'read' })),
      next_after: after + 128,
    }));
    const controller = new AbortController();
    const result = await readRecentActivity('s', 700, new Set(['r']), controller.signal);
    expect(get.mock.calls.map(row => row[1])).toEqual([188, 316, 444, 572]);
    expect(result.steps('r')).toHaveLength(256);
    controller.abort();
    await readRecentActivity('s', 700, new Set(['r']), controller.signal);
    expect(get).toHaveBeenCalledTimes(4);
  });

  it('discards the whole history read when a page changes owner', async () => {
    vi.spyOn(cuemeshClient, 'getSessionEvents').mockResolvedValue({
      events: [event(1, 'prompt.tool.started', command, 'foreign')], next_after: 1,
    });
    await expect(readRecentActivity('s', 1, new Set(['r']), new AbortController().signal)).rejects.toThrow('different session');
  });

  it('retains run failure separately from tool outcomes and keeps unknown command outcomes unconfirmed', () => {
    const unknownReceipt = { schema: 'cuemesh.command_receipt.v1', state: 'exited', termination_reason: 'unknown',
      attempt: 1, command_id: 'u', run_id: 'r' };
    const exitZeroReceipt = { schema: 'cuemesh.command_receipt.v1', state: 'exited', termination_reason: 'exit',
      attempt: 1, command_id: 'u', run_id: 'r', exit_code: 0 };
    expect([...trace.append([
      event(1, 'prompt.tool.updated', { tool_id: 'u', kind: 'commandExecution', title: 'git status', command_receipt: unknownReceipt }),
    ], include)]).toEqual(['r']);
    expect(trace.steps('r')).toMatchObject([{ status: 'done', resultUnknown: true }]);
    trace.append([
      event(2, 'prompt.tool.updated', { tool_id: 'u', kind: 'commandExecution', title: 'git status', command_receipt: exitZeroReceipt }),
    ], include);
    expect(trace.steps('r')?.[0]?.resultUnknown).toBeUndefined();
    expect(trace.failed('r')).toBe(false);
    expect([...trace.append([event(3, 'prompt.failed')], include)]).toEqual(['r']);
    expect(trace.failed('r')).toBe(true);
    expect(trace.steps('r')?.[0]?.status).toBe('done');
  });

  it('marks unsupported command receipts as resultUnknown instead of confirmed completion', () => {
    const unsupportedReceipt = { schema: 'cuemesh.command_receipt.v1', state: 'unsupported',
      attempt: 1, command_id: 'unsup', run_id: 'r' };
    const exitZeroReceipt = { schema: 'cuemesh.command_receipt.v1', state: 'exited', termination_reason: 'exit',
      attempt: 1, command_id: 'ok', run_id: 'r', exit_code: 0 };
    trace.append([
      event(1, 'prompt.tool.updated', { tool_id: 'unsup', kind: 'commandExecution', title: 'git status', command_receipt: unsupportedReceipt }),
      event(2, 'prompt.tool.updated', { tool_id: 'ok', kind: 'commandExecution', title: 'git status', command_receipt: exitZeroReceipt }),
    ], include);
    expect(trace.steps('r')).toMatchObject([
      { id: 'tool_unsup', status: 'done', resultUnknown: true },
      { id: 'tool_ok', status: 'done' },
    ]);
    expect(trace.steps('r')?.[1]?.resultUnknown).toBeUndefined();
  });

  it('retries short replay-only pages and rejects history when replays exhaust the budget', async () => {
    const replayPage = { events: [{ ...event(188, 'prompt.tool.completed', { tool_id: 'old', tool_name: 'read' }), id: 'evt-188' }], next_after: 188 };
    const get = vi.spyOn(cuemeshClient, 'getSessionEvents')
      .mockResolvedValueOnce(replayPage)
      .mockResolvedValueOnce({
        events: [event(189, 'prompt.tool.completed', { tool_id: 'fresh', tool_name: 'read' })],
        next_after: 189,
      });
    const recovered = await readRecentActivity('s', 700, new Set(['r']), new AbortController().signal);
    expect(get).toHaveBeenCalledTimes(2);
    expect(recovered.steps('r')).toMatchObject([{ id: 'tool_fresh', status: 'done' }]);

    get.mockReset().mockResolvedValue(replayPage);
    await expect(readRecentActivity('s', 700, new Set(['r']), new AbortController().signal))
      .rejects.toThrow('replay did not drain');
    expect(get).toHaveBeenCalledTimes(4);

    // One replay followed by three full advancing pages stops at 572 (< 700)
    // with consecutiveReplays reset to 0; must reject rather than silently drop tail events.
    get.mockReset()
      .mockResolvedValueOnce(replayPage)
      .mockImplementation(async (_, after) => ({
        events: Array.from({ length: 128 }, (__, i) => event(after + 1 + i, 'prompt.tool.completed',
          { tool_id: 'j' + (after + i), tool_name: 'read' })),
        next_after: after + 128,
      }));
    await expect(readRecentActivity('s', 700, new Set(['r']), new AbortController().signal))
      .rejects.toThrow('did not reach cursor');
    expect(get).toHaveBeenCalledTimes(4);
  });

  it('keeps only recognized command tokens', () => {
    expect(publicCommandLabel('vx cargo test -- ignored-argument')).toBe('vx cargo test …');
    expect(publicCommandLabel('git status --short --branch')).toBe('git status --short --branch');
    expect(publicCommandLabel('git -C ./private status')).toBe('git …');
    expect(publicCommandLabel('unknown --flag')).toBeUndefined();
    expect(publicToolName('ghp_placeholder')).toBeUndefined();
    expect(publicToolName('tool --flag')).toBeUndefined();
  });
});
