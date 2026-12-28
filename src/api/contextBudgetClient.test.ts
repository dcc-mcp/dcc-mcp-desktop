import { afterEach, describe, expect, it, vi } from 'vitest';
import { compactSessionNow, fetchSessionUsage, formatCompactTokens, updateCompactionConfig } from './contextBudgetClient';
import { loopbackAwareFetch } from './tauriLoopbackFetch';

vi.mock('./tauriLoopbackFetch', () => ({ loopbackAwareFetch: vi.fn() }));
vi.mock('../platform/platformAdapter', () => ({ resolveCueMeshOrigin: () => 'http://127.0.0.1:7474' }));

const request = vi.mocked(loopbackAwareFetch);
const session = 'studio/a #2';
const endpoint = 'http://127.0.0.1:7474/api/v1/sessions/studio%2Fa%20%232';
afterEach(() => { vi.resetAllMocks(); });

describe('chat context budget', () => {
  it('reads the requested conversation and does not reuse missing or unreadable usage', async () => {
    expect(await fetchSessionUsage('  ')).toBeNull();
    expect(request).not.toHaveBeenCalled();
    const receipt = { sessionId: session, usage: { total: { inputTokens: 4100 } } };
    request.mockResolvedValueOnce(Response.json(receipt))
      .mockResolvedValueOnce(new Response(null, { status: 403 }))
      .mockResolvedValueOnce(new Response('incomplete'));
    expect(await fetchSessionUsage(session)).toEqual(receipt);
    expect(request.mock.calls[0][0]).toBe(endpoint + '/usage');
    expect(await fetchSessionUsage(session)).toBeNull();
    expect(await fetchSessionUsage(session)).toBeNull();
  });

  it('distinguishes the host refusal from an unreadable compaction failure', async () => {
    const receipt = { ok: true, sessionId: session, compaction: { savedTokens: 1520 } };
    request.mockResolvedValueOnce(Response.json(receipt))
      .mockResolvedValueOnce(Response.json({ error: 'Busy' }, { status: 409 }))
      .mockResolvedValueOnce(new Response('unavailable', { status: 503 }));
    expect(await compactSessionNow(session, { mode: 'managed', keepRecent: 6 })).toEqual(receipt);
    expect(request).toHaveBeenCalledWith(endpoint + '/compact', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ mode: 'managed', keepRecent: 6 }),
    }));
    await expect(compactSessionNow(session)).rejects.toThrow('Busy');
    await expect(compactSessionNow(session)).rejects.toThrow('Compaction failed (503)');
  });

  it('uses only the returned configuration after a patch', async () => {
    const config = { autoCompactEnabled: true, autoCompactThreshold: 75, keepRecent: 4 };
    request.mockResolvedValueOnce(Response.json(config))
      .mockResolvedValueOnce(new Response(null, { status: 409 }))
      .mockRejectedValueOnce(new TypeError('offline'));
    expect(await updateCompactionConfig(session, { keepRecent: 4 })).toEqual(config);
    expect(request).toHaveBeenCalledWith(endpoint + '/usage', expect.objectContaining({
      method: 'PATCH', body: JSON.stringify({ keepRecent: 4 }),
    }));
    expect(await updateCompactionConfig(session, {})).toBeNull();
    expect(await updateCompactionConfig(session, {})).toBeNull();
  });

  it.each([[null, '0'], [0, '0'], [-1, '0'], [250, '250'], [1500, '1.5k'], [120000, '120k'],
    [2000000, '2.0M']] as const)('formats the composer counter for %s', (count, label) => {
    expect(formatCompactTokens(count)).toBe(label);
  });
});
