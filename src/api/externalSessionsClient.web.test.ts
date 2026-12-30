import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cuemeshClient } from './cuemeshClient';
import {
  continueExternalSessionViaCueMesh,
  fetchExternalProviders,
  fetchExternalSessionDigest,
  fetchLiveExternalSessionDetail,
  fetchLiveExternalSessions,
  OFFLINE_EXTERNAL_PROVIDERS,
  resumeExternalSessionNative,
} from './externalSessionsClient';
import { useExternalSessionsStore } from '../stores/useExternalSessionsStore';

const origin = 'https://buddy.example';
const root = '/api/v1/external-sessions';
const auth = { Authorization: 'Bearer synthetic' };
const provider = { ...OFFLINE_EXTERNAL_PROVIDERS[1], available: false };
const session = {
  id: 'ext:claude-code:task #1?&',
  source: 'claude-code',
  external_id: 'task #1?&',
  title: 'Synthetic session',
  preview: 'Example',
  icon_id: 'ClaudeCode',
  updated_at: '2026-12-29T00:00:00Z',
  updated_epoch: 1798502400,
  message_count: 1,
  file_path: '/fixtures/a + b/会话#1.jsonl',
  can_native_resume: false,
  native_resume_mode: 'fork_only' as const,
};
const context = { project_dir: null, space_name: null, git_branch: null };
const summary = { ...session, ...context, resume_command: null };
const params = { source: 'claude', externalId: session.external_id, filePath: session.file_path };
const list = {
  generated_at: session.updated_at, sessions: [session], counts: { 'claude-code': 1 },
  truncated: true, scanned_per_provider: 200,
};
const turn = {
  id: 'turn', role: 'user', text: 'Example', attachments: [{ kind: 'image', media_type: 'image/png' }],
};
const projectedTurn = { ...turn, timestamp: null, model: null };
const detail = { mode: 'full', session, messages: [turn], resume_spec: null };
const digest = {
  source: session.source, external_id: session.external_id, icon_id: session.icon_id,
  title: 'Digest title', summary: 'Compressed', recent_turns: [turn], prompt_context: 'Citation',
  message_count: 1, estimated_tokens: 4,
};
const envelope = { mode: 'digest', session, digest, resume_spec: null };
const fetchMock = vi.fn<typeof fetch>();

function web(page: string, base: string) {
  vi.stubGlobal('window', { location: new URL(page) });
  vi.spyOn(cuemeshClient, 'getBaseUrl').mockReturnValue(base);
  return vi.spyOn(cuemeshClient, 'getAuthHeaders').mockReturnValue(auth);
}

beforeEach(() => {
  fetchMock.mockReset().mockRejectedValue(new Error('Unexpected network request'));
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('external session reads', () => {
  it.each(['101', '0'])('allows citations but never resumes, forks or replays from a linked panel (PID %s)', async pid => {
    const base = 'http://127.0.0.1:7474';
    web(base + '/?workbench=personal&surface=auroraview&dcc=maya&dccPid=' + pid +
      '&instanceId=12345678-0000-4000-8000-000000000001', base);
    fetchMock.mockResolvedValueOnce(Response.json(envelope));
    expect((await fetchExternalSessionDigest(summary)).prompt_context).toBe('Citation');
    for (const mode of ['resume', 'fork'] as const) {
      await expect(continueExternalSessionViaCueMesh({
        source: 'codex', externalId: 'example', request: { prompt: 'Example', mode },
        idempotencyKey: 'previous-submit',
      })).rejects.toMatchObject({ code: 'invalid_request', uncertain: false });
    }
    const invoke = vi.fn();
    Object.assign(window, { __TAURI_INTERNALS__: { invoke } });
    await expect(resumeExternalSessionNative({
      source: 'codex', externalId: 'example', prompt: 'Example',
    })).rejects.toMatchObject({ code: 'invalid_request', uncertain: false });
    expect(invoke).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toMatch(/\/digest$/);
  });

  it.each([
    ['desktop web', 'http://127.0.0.1:7474', '/'],
    ['AuroraView', origin, '/workbench?surface=auroraview&dccHost=maya'],
    ['mobile relay', origin + '/r/node_7', '/workbench?mobile=1'],
  ])('uses the authenticated CueMesh contract on %s', async (_, base, page) => {
    web(base + page, base + '/');
    fetchMock
      .mockResolvedValueOnce(Response.json({ contract_version: 'cuemesh.external-sessions.v1', providers: [provider] }))
      .mockResolvedValueOnce(Response.json(list))
      .mockResolvedValueOnce(Response.json(detail))
      .mockResolvedValueOnce(Response.json(envelope));

    expect(await fetchExternalProviders()).toEqual([provider]);
    const result = await fetchLiveExternalSessions(12, { source: 'claude', q: 'a & b', space: '项目' });
    expect(result).toEqual({ ...list, sessions: [summary] });
    expect(await fetchLiveExternalSessionDetail(params)).toEqual({ session: summary, messages: [projectedTurn] });
    expect(await fetchExternalSessionDigest(result.sessions[0], 900)).toEqual({
      ...digest, ...context, recent_turns: [projectedTurn],
    });

    const api = base + root;
    const path = api + '/claude-code/' + encodeURIComponent(session.external_id);
    const query = new URLSearchParams({ limit: '12', source: 'claude-code', q: 'a & b', space: '项目' });
    expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual([
      api + '/providers', api + '?' + query,
      path + '?' + new URLSearchParams({ file_path: session.file_path }), path + '/digest',
    ]);
    for (const [, init] of fetchMock.mock.calls) {
      expect(init).toMatchObject({
        mode: 'same-origin', credentials: 'same-origin', cache: 'no-store', redirect: 'error',
        referrerPolicy: 'origin', headers: { Accept: 'application/json', ...auth },
      });
    }
    expect(fetchMock.mock.calls.map(([, init]) => init?.method)).toEqual(['GET', 'GET', 'GET', 'POST']);
    const post = fetchMock.mock.calls[3][1];
    expect(post.headers).toMatchObject({ 'Content-Type': 'application/json' });
    expect(JSON.parse(String(post.body))).toEqual({ file_path: session.file_path, max_chars: 900 });
  });

  it('keeps the server catalog, including unavailable sources and an empty index', async () => {
    web(origin, origin);
    const providers = OFFLINE_EXTERNAL_PROVIDERS.map((item, i) => ({ ...item, available: i % 2 === 0 }));
    const empty = { generated_at: list.generated_at, sessions: [], counts: {}, truncated: false };
    fetchMock
      .mockResolvedValueOnce(Response.json({ providers }))
      .mockResolvedValueOnce(Response.json({ providers: [] }))
      .mockResolvedValueOnce(Response.json(empty));
    expect(await fetchExternalProviders()).toEqual(providers);
    expect(await fetchExternalProviders()).toEqual([]);
    expect(await fetchLiveExternalSessions(40, { source: 'all' })).toEqual(empty);
    expect(fetchMock.mock.calls[2][0]).toBe(origin + root + '?limit=40');
  });

  it('preserves metadata but never turns web attachments or resume specs into executable data', async () => {
    web(origin, origin);
    const metadata = {
      project_dir: '/fixtures/scene', space_name: 'Scene', git_branch: 'work',
      can_native_resume: true, native_resume_mode: 'cli_resume', resume_command: 'example',
    };
    const message = {
      id: 'photo', role: 'assistant', text: '', timestamp: list.generated_at, model: 'mock',
      attachments: [{ kind: 'image' }],
    };
    fetchMock.mockResolvedValueOnce(Response.json({
      ...detail, session: { ...session, ...metadata },
      messages: [{ ...message, images: [{ src: 'https://other.example/' }], extra: 'private' }],
      resume_spec: { command: 'private' },
    })).mockResolvedValueOnce(Response.json(envelope));
    expect(await fetchLiveExternalSessionDetail({ ...params, filePath: '' })).toEqual({
      session: { ...session, ...metadata }, messages: [message],
    });
    await fetchExternalSessionDigest({ ...summary, file_path: '' });
    expect(String(fetchMock.mock.calls[0][0])).not.toContain('?');
    expect(JSON.parse(String(fetchMock.mock.calls[1][1].body))).toEqual({ max_chars: 4200 });
  });

  it('rejects path traversal and missing identities before sending file hints', async () => {
    web(origin, origin);
    for (const externalId of ['', '.', '..']) {
      await expect(fetchLiveExternalSessionDetail({ ...params, externalId })).rejects.toThrow(/identity/);
    }
    await expect(fetchExternalSessionDigest({ ...summary, source: '..' })).rejects.toThrow(/identity/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects a redirected response and unexpected envelope types', async () => {
    web(origin, origin);
    const redirected = Response.json(list);
    Object.defineProperty(redirected, 'redirected', { value: true });
    fetchMock
      .mockResolvedValueOnce(redirected)
      .mockResolvedValueOnce(Response.json({ ...detail, messages: [{ ...turn, role: 'system' }] }))
      .mockResolvedValueOnce(Response.json({ ...envelope, mode: 'full' }))
      .mockResolvedValueOnce(Response.json({ providers: [{ ...provider, capabilities: null }] }));
    await expect(fetchLiveExternalSessions()).rejects.toThrow(/Invalid/);
    await expect(fetchLiveExternalSessionDetail(params)).rejects.toThrow(/Invalid/);
    await expect(fetchExternalSessionDigest(summary)).rejects.toThrow(/Invalid/);
    await expect(fetchExternalProviders()).rejects.toThrow(/Invalid/);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('feeds the shared workbench store with cookie-only reads and no continuation', async () => {
    web(origin + '/?mobile=1', origin).mockReturnValue({});
    fetchMock
      .mockResolvedValueOnce(Response.json(list))
      .mockResolvedValueOnce(Response.json({ providers: [provider] }))
      .mockResolvedValueOnce(Response.json(detail))
      .mockResolvedValueOnce(Response.json(envelope));
    const store = useExternalSessionsStore;
    const initial = store.getState();
    try {
      await initial.refreshSessions();
      expect(store.getState()).toMatchObject({ sessions: [summary], providers: [provider], counts: list.counts });
      await initial.openExternalSession(store.getState().sessions[0]);
      expect(store.getState()).toMatchObject({ detailLoaded: true, activeMessages: [projectedTurn] });
      await initial.attachExternalRef(summary, 'example');
      expect(initial.getExternalRefsForDraft('example')[0]).toMatchObject({
        loading: false, failed: false, promptContext: 'Citation', estimatedTokens: 4,
      });
      expect(fetchMock).toHaveBeenCalledTimes(4);
      for (const [url, init] of fetchMock.mock.calls) {
        expect(String(url)).toMatch(/^https:\/\/buddy\.example\/api\/v1\/external-sessions/);
        expect(String(url)).not.toContain('/continue');
        expect(init.credentials).toBe('same-origin');
        expect(new Headers(init.headers).has('Authorization')).toBe(false);
      }
    } finally {
      store.setState(initial, true);
    }
  });

  it.each([
    [origin, 'https://other.example'],
    [origin, origin + ':9443'],
    [origin + '/r/first', origin + '/r/second'],
    [origin, 'https://name@buddy.example'],
    [origin, origin + '/?target=elsewhere'],
    [origin, 'invalid-url'],
    ['file:///fixtures/index.html', origin],
  ])('refuses a mismatched connection before reading credentials (%s, %s)', async (page, base) => {
    const getAuth = web(page, base);
    await expect(fetchExternalProviders()).rejects.toThrow();
    await expect(fetchLiveExternalSessions()).rejects.toThrow();
    await expect(fetchLiveExternalSessionDetail(params)).rejects.toThrow();
    await expect(fetchExternalSessionDigest(summary)).rejects.toThrow();
    expect(getAuth).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('matches a canonical HTTPS origin but rejects a response from another URL', async () => {
    web(origin, 'https://BUDDY.example:443/');
    const result = Response.json(list);
    Object.defineProperty(result, 'url', { value: origin + root + '?limit=40' });
    const other = Response.json(list);
    Object.defineProperty(other, 'url', { value: 'https://other.example' + root + '?limit=40' });
    fetchMock.mockResolvedValueOnce(result).mockResolvedValueOnce(other);
    expect((await fetchLiveExternalSessions()).sessions).toEqual([summary]);
    await expect(fetchLiveExternalSessions()).rejects.toThrow(/Invalid/);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('discards the response if navigation switches relay nodes during the request', async () => {
    const base = origin + '/r/first';
    web(base + '/chat', base);
    fetchMock.mockResolvedValueOnce(Response.json(list));
    const pending = fetchLiveExternalSessions();
    window.location.pathname = '/r/second/chat';
    await expect(pending).rejects.toThrow(/connection changed/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('never interprets an HTML shell, transport errors or response text as index data', async () => {
    web(origin, origin);
    fetchMock
      .mockResolvedValueOnce(new Response('<html>private</html>', { headers: { 'Content-Type': 'text/html' } }))
      .mockResolvedValueOnce(Response.json({ sessions: 'private' }))
      .mockResolvedValueOnce(new Response('private', { headers: { 'Content-Type': 'application/json' } }))
      .mockRejectedValueOnce(new Error('private'));
    await expect(fetchExternalProviders()).rejects.toThrow(/^Invalid external sessions response$/);
    await expect(fetchLiveExternalSessions()).rejects.toThrow(/^Invalid external sessions response$/);
    await expect(fetchLiveExternalSessionDetail(params)).rejects.toThrow(/^Invalid external sessions response$/);
    await expect(fetchExternalSessionDigest(summary)).rejects.toThrow(/^External sessions request failed$/);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it.each([401, 403, 500])('does not retry HTTP %i through the dev bridge or read a full transcript', async (status) => {
    web(origin, origin);
    fetchMock.mockImplementation(async () => Response.json({ error: 'private' }, { status }));
    await expect(fetchExternalProviders()).rejects.toThrow(new RegExp('HTTP ' + status + '$'));
    await expect(fetchExternalSessionDigest(summary)).rejects.toThrow(new RegExp('HTTP ' + status + '$'));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('rejects responses for another session and a changed account', async () => {
    web(origin, origin);
    fetchMock
      .mockResolvedValueOnce(Response.json({ ...detail, session: { ...session, external_id: 'other' } }))
      .mockResolvedValueOnce(Response.json({ ...envelope, digest: { ...digest, source: 'codex' } }))
      .mockResolvedValueOnce(Response.json(list));
    await expect(fetchLiveExternalSessionDetail(params)).rejects.toThrow();
    await expect(fetchExternalSessionDigest(summary)).rejects.toThrow();
    const revision = vi.spyOn(cuemeshClient, 'getConnectionRevision').mockReturnValue(1);
    const pending = fetchLiveExternalSessions();
    revision.mockReturnValue(2);
    await expect(pending).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('uses the Vite bridge only on the local development surface without CueMesh credentials', async () => {
    const getAuth = web('http://localhost:1420/', 'http://127.0.0.1:7474');
    fetchMock
      .mockResolvedValueOnce(Response.json({ providers: [provider] }))
      .mockResolvedValueOnce(Response.json({ ...list, sessions: [summary] }))
      .mockResolvedValueOnce(Response.json({ session: summary, messages: [] }))
      .mockResolvedValueOnce(Response.json({ digest }));
    expect(await fetchExternalProviders()).toEqual([provider]);
    await fetchLiveExternalSessions(8, { source: 'all' });
    await fetchLiveExternalSessionDetail(params);
    await fetchExternalSessionDigest(summary);
    expect(fetchMock.mock.calls.map(([url]) => String(url).split('?')[0])).toEqual([
      '/__external/providers', '/__external/sessions', '/__external/session', '/__external/digest',
    ]);
    expect(fetchMock.mock.calls[1][0]).toBe('/__external/sessions?limit=8');
    expect(JSON.parse(String(fetchMock.mock.calls[3][1].body))).toMatchObject({
      source: session.source, external_id: session.external_id, max_chars: 4200,
    });
    expect(getAuth).not.toHaveBeenCalled();
  });

  it('keeps native list and detail IPC and constructs the digest locally', async () => {
    const invoke = vi.fn()
      .mockResolvedValueOnce({ ...list, sessions: [summary] })
      .mockResolvedValue({ session: summary, messages: [projectedTurn] });
    vi.stubGlobal('window', { __TAURI_INTERNALS__: { invoke } });
    expect(await fetchExternalProviders()).toEqual(OFFLINE_EXTERNAL_PROVIDERS);
    expect((await fetchLiveExternalSessions(15)).sessions).toEqual([summary]);
    expect((await fetchLiveExternalSessionDetail(params)).messages).toEqual([projectedTurn]);
    expect((await fetchExternalSessionDigest(summary)).prompt_context).toContain('Example');
    expect(invoke.mock.calls.map(([cmd, args]) => [cmd, args])).toEqual([
      ['list_live_external_sessions', { limit: 15 }],
      ['read_live_external_session', params],
      ['read_live_external_session', { ...params, source: session.source }],
    ]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not downgrade a preview bridge denial to a local digest', async () => {
    web('http://127.0.0.1:4173/', 'http://127.0.0.1:7474');
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 403 }));
    await expect(fetchExternalSessionDigest(summary)).rejects.toThrow('HTTP 403');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
