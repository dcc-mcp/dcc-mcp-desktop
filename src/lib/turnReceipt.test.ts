import { describe, expect, it, vi } from 'vitest';
import type { ChatTurn } from '../types/workbench';
import {
  acceptedAgentRequest,
  applyRunReceiptsToTurns,
  parseTerminalTimestampMs,
  requestDetails,
} from './turnReceipt';

const turn = { id: 'm', agentId: 'lead', runId: 'run_a', streaming: false, modelUsed: 'model', effortUsed: 'high' };
const accepted = { seq: 1, event_type: 'prompt.options.accepted',
  data: { run_id: 'run_a', session_id: 's', provider: 'codex-app-server', turn_id: 'original-123' } };
const client = () => ({ getConnectionRevision: vi.fn(() => 1), getSessionEvents: vi.fn() });

describe('Agent request receipts', () => {
  it('copies the provider turn alongside the run without fetching a cached receipt', async () => {
    const source = client();
    const agentRequestId = acceptedAgentRequest(accepted);
    expect(JSON.parse(await requestDetails(source, { ...turn, agentRequestId }, 's'))).toEqual({
      request_id: 'run_a', agent_request_id: 'original-123', session_id: 's', agent_id: 'lead', model: 'model', effort: 'high',
    });
    expect(source.getSessionEvents).not.toHaveBeenCalled();
  });
  it('recovers historical provider IDs only from matching accepted events', async () => {
    const source = client();
    source.getSessionEvents.mockResolvedValue({ events: [accepted,
      { ...accepted, seq: 2, data: { ...accepted.data, session_id: 'elsewhere', turn_id: 'wrong' } },
      { ...accepted, seq: 3, data: { ...accepted.data, run_id: 'other', turn_id: 'bad' } },
      { ...accepted, seq: 4, event_type: 'prompt.tool.completed', data: { ...accepted.data, turn_id: 'tool' } },
    ], next_after: 4 });
    expect(JSON.parse(await requestDetails(source, turn, 's')).agent_request_id).toBe('original-123');
  });
  it('does not invent an ID on absent, untrusted or truncated receipts', async () => {
    const source = client();
    source.getSessionEvents.mockRejectedValue(new Error('offline'));
    expect(JSON.parse(await requestDetails(source, turn, 's')).agent_request_id).toBeNull();
    expect(acceptedAgentRequest({ ...accepted, data: { ...accepted.data, provider: 'acp' } })).toBeUndefined();
    expect(acceptedAgentRequest({ ...accepted, data: { ...accepted.data, turn_id: 'private/file' } })).toBeUndefined();
  });
  it('discards a result from a replaced connection', async () => {
    const source = client();
    source.getSessionEvents.mockImplementationOnce(async () => {
      source.getConnectionRevision.mockReturnValue(2);
      return { events: [accepted], next_after: 1 };
    });
    await expect(requestDetails(source, turn, 's')).rejects.toThrow('connection changed');
  });
});

function chatTurn(overrides: Partial<ChatTurn>): ChatTurn {
  return {
    id: 'msg-1',
    agentId: 'lead',
    userText: 'same prompt',
    fileRefs: [],
    imageRefs: [],
    dccRefs: [],
    skillChips: [],
    thoughtText: '',
    thoughtDurationSec: '0.0',
    steps: [],
    steeredNotes: [],
    replyMarkdown: '',
    streaming: false,
    timestamp: '12:00',
    ...overrides,
  };
}

describe('Historical run receipt reconciliation', () => {
  it('attaches redacted failure only to failed run A when run B shares identical prompt text', () => {
    const failedAt = '2026-12-31T03:00:00.000Z';
    const turnA = chatTurn({ id: 'u-a', runId: 'run-a', userText: 'Inspect scene', replyMarkdown: 'Partial output...' });
    const turnB = chatTurn({ id: 'u-b', runId: 'run-b', userText: 'Inspect scene', replyMarkdown: 'Done!' });

    const reconciled = applyRunReceiptsToTurns(
      [turnA, turnB],
      [
        {
          id: 'run-a',
          session_id: 'ses-1',
          status: 'failed',
          error: 'HTTP 429 rate_limit_exceeded Bearer secret-token C:\\Users\\alice\\scene.mb',
          completed_at: failedAt,
        },
        {
          id: 'run-b',
          session_id: 'ses-1',
          status: 'completed',
          completed_at: '2026-12-31T03:01:00.000Z',
        },
      ],
      'ses-1',
    );

    expect(reconciled[0]).toMatchObject({
      runId: 'run-a',
      replyMarkdown: 'Partial output...',
      errorText: 'HTTP 429 (rate_limit_exceeded)',
      failedAtMs: Date.parse(failedAt),
      interrupted: false,
    });
    expect(reconciled[0].errorText).not.toContain('secret-token');
    expect(reconciled[0].errorText).not.toContain('alice');
    expect(reconciled[1]).toMatchObject({
      runId: 'run-b',
      replyMarkdown: 'Done!',
    });
    expect(reconciled[1].errorText).toBeUndefined();
    expect(reconciled[1].failedAtMs).toBeUndefined();
  });

  it('never borrows errors across sessions or missing receipts and ignores non-terminal runs', () => {
    const turns = [
      chatTurn({ id: 'u-missing', runId: 'run-missing', replyMarkdown: 'Partial' }),
      chatTurn({ id: 'u-active', runId: 'run-running', replyMarkdown: 'Working' }),
      chatTurn({ id: 'u-other', runId: 'run-a', replyMarkdown: 'Other session turn' }),
    ];
    const result = applyRunReceiptsToTurns(
      turns,
      [
        { id: 'run-a', session_id: 'ses-other', status: 'failed', error: 'HTTP 500 server_error', completed_at: '2026-12-31T03:00:00Z' },
        { id: 'run-running', session_id: 'ses-1', status: 'running', error: 'transient warning' },
      ],
      'ses-1',
    );
    expect(result).toBe(turns);
    expect(result.every((item) => item.errorText === undefined && item.failedAtMs === undefined)).toBe(true);
  });

  it('leaves failedAtMs undefined when terminal timestamp is absent or invalid (never uses wall clock)', () => {
    expect(parseTerminalTimestampMs(undefined)).toBeUndefined();
    expect(parseTerminalTimestampMs('')).toBeUndefined();
    expect(parseTerminalTimestampMs('not-a-date')).toBeUndefined();
    expect(parseTerminalTimestampMs(0)).toBeUndefined();

    const turnA = chatTurn({ id: 'u-a', runId: 'run-a', replyMarkdown: 'Partial' });
    const [reconciled] = applyRunReceiptsToTurns(
      [turnA],
      [{ id: 'run-a', session_id: 'ses-1', status: 'failed', error: 'timeout', completed_at: null }],
      'ses-1',
    );
    expect(reconciled.errorText).toBe('timeout');
    expect(reconciled.failedAtMs).toBeUndefined();
  });

  it('marks cancelled runs as interrupted and clears stale cached errors for completed runs', () => {
    const cancelledAt = '2026-12-31T03:02:00.000Z';
    const [cancelled, completed] = applyRunReceiptsToTurns(
      [
        chatTurn({ id: 'u-cancel', runId: 'run-cancel', errorText: 'stale' }),
        chatTurn({ id: 'u-done', runId: 'run-done', errorText: 'stale', failedAtMs: 1234, interrupted: true }),
      ],
      [
        { id: 'run-cancel', session_id: 'ses-1', status: 'cancelled', completed_at: cancelledAt },
        { id: 'run-done', session_id: 'ses-1', status: 'completed', completed_at: '2026-12-31T03:03:00Z' },
      ],
      'ses-1',
    );
    expect(cancelled).toMatchObject({ interrupted: true, errorText: undefined, failedAtMs: Date.parse(cancelledAt) });
    expect(completed).toMatchObject({ errorText: undefined, failedAtMs: undefined, interrupted: false });
  });
});
