import { afterEach, describe, expect, it, vi } from 'vitest';
import { executeExternalImport, scanExternalSources } from './externalImportClient';
import { loopbackAwareFetch } from './tauriLoopbackFetch';

vi.mock('../platform/platformAdapter', () => ({ resolveCueMeshOrigin: () => 'http://localhost:7474' }));
vi.mock('./tauriLoopbackFetch', () => ({ loopbackAwareFetch: vi.fn() }));

const request = vi.mocked(loopbackAwareFetch);
const selection = {
  agentId: 'lead',
  source: 'claude-code' as const,
  sessionIds: ['selected-session'],
  memoryIds: ['selected-memory'],
};

afterEach(() => {
  vi.unstubAllGlobals();
  request.mockReset();
});

describe('CueMesh external imports', () => {
  it('scans only the requested sources and sends the trimmed token in the header', async () => {
    vi.stubGlobal('window', { localStorage: { getItem: (key: string) => key === 'cuemesh_token' ? '  fixture  ' : null } });
    const sources = [{ source: 'codex', available: true, root_dir: 'sample', sessions: [], memories: [] }];
    request.mockResolvedValueOnce(Response.json({ sources }));

    await expect(scanExternalSources(['codex'], 5)).resolves.toEqual(sources);
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith('http://localhost:7474/api/v1/import/scan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer fixture' },
      body: JSON.stringify({ sources: ['codex'], limit: 5 }),
    });
  });

  it('defaults to a bounded scan without credentials when storage is blocked', async () => {
    vi.stubGlobal('window', { get localStorage() { throw new Error('access denied'); } });
    request.mockResolvedValueOnce(Response.json({ sources: {} }));

    await expect(scanExternalSources()).resolves.toEqual([]);
    expect(request).toHaveBeenCalledWith(expect.stringMatching(/\/scan$/), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ limit: 60 }),
    });
  });

  it('sends only selected identifiers and preserves the partial import receipt', async () => {
    const receipt = {
      source: selection.source,
      imported_sessions: [],
      skipped_sessions: selection.sessionIds,
      imported_memories: 1,
      errors: [],
    };
    request.mockResolvedValueOnce(Response.json(receipt));

    await expect(executeExternalImport(selection)).resolves.toEqual(receipt);
    expect(request).toHaveBeenCalledWith('http://localhost:7474/api/v1/import/execute', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        agent_id: selection.agentId,
        source: selection.source,
        session_ids: selection.sessionIds,
        memory_ids: selection.memoryIds,
      }),
    });
  });

  it('distinguishes a failed scan from an empty result', async () => {
    request.mockResolvedValueOnce(new Response(null, { status: 503 }));
    await expect(scanExternalSources()).rejects.toThrow('Import scan failed (503)');
  });

  it.each([
    ['Unknown session', 'Unknown session'],
    ['', 'Import execute failed (409)'],
  ])('reports the import error with a status fallback for %j', async (body, expected) => {
    request.mockResolvedValueOnce(new Response(body, { status: 409 }));
    await expect(executeExternalImport(selection)).rejects.toThrow(expected);
  });
});
