import { describe, expect, it, vi } from 'vitest';
import { acceptedAgentRequest, requestDetails } from './turnReceipt';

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
