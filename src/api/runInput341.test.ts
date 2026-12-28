import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cuemeshClient, RunInputUnsupportedError } from './cuemeshClient';

const fetchMock = vi.fn();
vi.mock('./tauriLoopbackFetch', () => ({ loopbackAwareFetch: (...args: unknown[]) => fetchMock(...args) }));

function response(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

beforeEach(() => {
  vi.stubGlobal('window', undefined);
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockResolvedValue(response({ run_id: 'run-341', input_id: 'input-341', outcome: 'queued' }));
  cuemeshClient.setEndpoint('http://127.0.0.1:7474', 'fixture-token');
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('CueMesh standard run input contract #341', () => {
  it('posts one exact run input with stable idempotency and no retry', async () => {
    const receipt = await cuemeshClient.submitRunInput('run-341', 'follow up', 'key-341');
    expect(receipt).toMatchObject({ run_id: 'run-341', input_id: 'input-341', outcome: 'queued' });
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe('http://127.0.0.1:7474/api/v1/runs/run-341/inputs');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({ content: 'follow up', idempotency_key: 'key-341' });
  });

  it.each([404, 405, 501])('classifies HTTP %s as unsupported without retrying', async status => {
    fetchMock.mockReset().mockResolvedValue(response({ error: 'fixture' }, status));
    await expect(cuemeshClient.submitRunInput('run-341', 'follow up', 'key-341'))
      .rejects.toBeInstanceOf(RunInputUnsupportedError);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('rejects a receipt for another run or missing input identity', async () => {
    for (const payload of [{ run_id: 'other', input_id: 'input' }, { run_id: 'run-341' }]) {
      fetchMock.mockReset().mockResolvedValueOnce(response(payload));
      await expect(cuemeshClient.submitRunInput('run-341', 'follow up', 'key-341'))
        .rejects.toThrow(/unconfirmed/);
    }
  });
});
