import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  continueExternalSessionViaCueMesh,
  createContinuationIdempotencyKey,
  ExternalContinueError,
  fetchExternalProviders,
  fetchExternalSessionDigest,
  fetchLiveExternalSessionDetail,
  fetchLiveExternalSessions,
  OFFLINE_EXTERNAL_PROVIDERS,
  parsePromptOptionsAcceptedReceipt,
  resolveContinuePlanChecked,
  resolveContinuePlanLocal,
  resolveWorkspaceContextApi,
  resumeExternalSessionNative,
  sourceDisplayName,
} from './externalSessionsClient';
import { normalizeExternalSourceId } from '../components/ExternalSourceIcon';
import { cuemeshClient } from './cuemeshClient';
import {
  loadUncertainContinuations,
  resolveExternalRefDraftKey,
  sanitizeUncertainContinuation,
  UNCERTAIN_CONTINUATIONS_STORAGE_KEY,
  useExternalSessionsStore,
} from '../stores/useExternalSessionsStore';
import { buildExternalContinuationRunContext } from '../windows/main/ExternalSessionLiveView';
import type { LiveExternalSessionSummary } from '../types/externalSessions';

function makeExternalSummary(id: string, title: string): LiveExternalSessionSummary {
  return {
    id: `ext:codex:${id}`,
    source: 'codex',
    external_id: id,
    title,
    preview: title,
    project_dir: null,
    space_name: null,
    git_branch: null,
    updated_at: '2026-12-16T00:00:00.000Z',
    updated_epoch: 1765843200,
    message_count: 1,
    file_path: `/fake/${id}.jsonl`,
    resume_command: `codex resume ${id}`,
  };
}

beforeEach(() => {
  // These fixtures exercise the existing Vite bridge and mocked continuation receipts.
  vi.stubGlobal('window', { location: new URL('http://localhost:1420/') });
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Unexpected network request')));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  try {
    globalThis.localStorage?.removeItem(UNCERTAIN_CONTINUATIONS_STORAGE_KEY);
  } catch {
    // Ignore when localStorage is unavailable
  }
  useExternalSessionsStore.getState().closeExternalSession();
  useExternalSessionsStore.setState({
    pendingExternalRefsByDraft: {},
    draftKeyAliases: {},
    localContinuations: {},
    uncertainContinuationsBySession: {},
  });
});

describe('externalSessions federation client & store', () => {
  it('normalizes canonical provider IDs and maps clear display names', () => {
    expect(normalizeExternalSourceId('claude')).toBe('claude-code');
    expect(normalizeExternalSourceId('agy')).toBe('antigravity');
    expect(normalizeExternalSourceId('workbuddy-code')).toBe('workbuddy');
    expect(sourceDisplayName('claude-code')).toBe('Claude Code');
    expect(sourceDisplayName('codex')).toBe('Codex');
    expect(normalizeExternalSourceId('反重力')).toBe('antigravity');
    expect(sourceDisplayName('antigravity')).toBe('Google Antigravity');
    expect(sourceDisplayName('codebuddy')).toBe('CodeBuddy');
    expect(sourceDisplayName('workbuddy')).toBe('WorkBuddy');
    expect(sourceDisplayName('openmausbot')).toBe('OpenMausBot');
  });

  it('auto-routes same-engine to bidirectional resume and cross-engine to one-way fork', () => {
    const sameCodex = resolveContinuePlanLocal('codex', 'codex', true);
    expect(sameCodex.mode).toBe('resume');
    expect(sameCodex.bidirectional).toBe(true);

    const crossCodexToClaude = resolveContinuePlanLocal('codex', 'claude-code', true);
    expect(crossCodexToClaude.mode).toBe('fork');
    expect(crossCodexToClaude.bidirectional).toBe(false);

    const agyReadOnly = resolveContinuePlanLocal('antigravity', 'antigravity', false);
    expect(agyReadOnly.mode).toBe('fork');
    expect(agyReadOnly.bidirectional).toBe(false);

    // CodeBuddy and WorkBuddy are fork-only per CueMesh #206 contract matrix.
    const sameWorkBuddy = resolveContinuePlanLocal('workbuddy', 'workbuddy');
    expect(sameWorkBuddy.mode).toBe('fork');
    expect(sameWorkBuddy.bidirectional).toBe(false);

    const sameCodeBuddy = resolveContinuePlanLocal('codebuddy', 'codebuddy', true);
    expect(sameCodeBuddy.mode).toBe('fork');
    expect(sameCodeBuddy.bidirectional).toBe(false);

    const sameClaude = resolveContinuePlanLocal('claude', 'claude-code', true);
    expect(sameClaude.mode).toBe('resume');
    expect(sameClaude.bidirectional).toBe(true);

    // Explicit fork must stay fork even when native resume is supported.
    const explicitFork = resolveContinuePlanChecked('codex', 'codex', 'fork', true);
    expect(explicitFork.mode).toBe('fork');
    expect(explicitFork.bidirectional).toBe(false);
    const explicitCrossFork = resolveContinuePlanChecked('codex', 'claude-code', 'fork', true);
    expect(explicitCrossFork.mode).toBe('fork');
    expect(explicitCrossFork.bidirectional).toBe(false);
  });

  it('keeps offline provider catalog aligned with CueMesh #206 (only codex and claude-code resumable)', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('offline'));
    const providers = await fetchExternalProviders();
    expect(providers).toHaveLength(OFFLINE_EXTERNAL_PROVIDERS.length);
    const byId = Object.fromEntries(providers.map((p) => [p.id, p]));
    expect(byId['codex']?.capabilities.can_native_resume).toBe(true);
    expect(byId['codex']?.capabilities.native_resume_mode).toBe('acp_thread_resume');
    expect(byId['claude-code']?.capabilities.can_native_resume).toBe(true);
    expect(byId['claude-code']?.capabilities.native_resume_mode).toBe('cli_resume');
    for (const id of ['antigravity', 'codebuddy', 'workbuddy', 'openmausbot', 'grok-bot', 'dsh']) {
      expect(byId[id]?.capabilities.can_native_resume).toBe(false);
    }
    expect(byId['codebuddy']?.capabilities.native_resume_mode).toBe('fork_only');
    expect(byId['workbuddy']?.capabilities.native_resume_mode).toBe('fork_only');
  });

  it('fails closed on provider mismatch or unsupported native resume without silent fork', () => {
    expect(() => resolveContinuePlanChecked('codex', 'claude-code', 'resume', true)).toThrowError(
      /provider mismatch.*refusing silent fork/i,
    );
    expect(() => resolveContinuePlanChecked('codebuddy', 'codebuddy', 'resume', true)).toThrowError(
      /unsupported.*refusing silent fork/i,
    );
    expect(() => resolveContinuePlanChecked('workbuddy', 'workbuddy', 'resume')).toThrowError(
      /unsupported.*refusing silent fork/i,
    );
    expect(() => resolveContinuePlanChecked('antigravity', 'antigravity', 'resume', false)).toThrowError(
      /unsupported.*refusing silent fork/i,
    );
  });

  it('posts to /api/v1/external-sessions/{source}/{external_id}/continue with Idempotency-Key and handles replay/conflict/uncertain', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          executed: true,
          planned_only: false,
          replayed: true,
          plan: {
            mode: 'resume',
            bidirectional: true,
            source: 'claude-code',
            target_backend: 'claude-code',
            reason: 'Native resume',
          },
          cuemesh_session: { id: 'cm-s-9' },
          run: { id: 'cm-r-9', status: 'running' },
        }),
        { status: 202, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const resp = await continueExternalSessionViaCueMesh({
      source: 'claude',
      externalId: 'claude-42',
      baseUrl: 'http://127.0.0.1:19999',
      idempotencyKey: 'idem-abc-1',
      request: {
        prompt: 'Keep going',
        mode: 'resume',
      },
    });
    expect(resp.replayed).toBe(true);
    expect(resp.cuemesh_session?.id).toBe('cm-s-9');
    expect(resp.run?.id).toBe('cm-r-9');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('http://127.0.0.1:19999/api/v1/external-sessions/claude-code/claude-42/continue');
    expect((init?.headers as Record<string, string>)['Idempotency-Key']).toBe('idem-abc-1');
    const sent = JSON.parse(String(init?.body)) as Record<string, unknown>;
    expect(sent).toEqual({ prompt: 'Keep going', mode: 'resume' });

    // 409 Conflict is non-uncertain fail-closed.
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'Idempotency-Key conflict' }), { status: 409 }),
    );
    await expect(
      continueExternalSessionViaCueMesh({
        source: 'codex',
        externalId: 'thr-1',
        baseUrl: 'http://127.0.0.1:19999',
        idempotencyKey: 'idem-abc-1',
        request: { prompt: 'Different body', mode: 'resume' },
      }),
    ).rejects.toMatchObject({ code: 'idempotency_conflict', uncertain: false });

    // Network drop / 500 marks uncertain=true with NO automatic retry.
    fetchMock.mockRejectedValueOnce(new TypeError('network lost'));
    const callCountBefore = fetchMock.mock.calls.length;
    await expect(
      continueExternalSessionViaCueMesh({
        source: 'codex',
        externalId: 'thr-2',
        baseUrl: 'http://127.0.0.1:19999',
        idempotencyKey: 'idem-net-1',
        request: { prompt: 'Check status', mode: 'resume' },
      }),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof ExternalContinueError &&
        err.code === 'uncertain' &&
        err.uncertain === true &&
        err.idempotencyKey === 'idem-net-1',
    );
    expect(fetchMock.mock.calls.length).toBe(callCountBefore + 1);
  });

  it('parses prompt.options.accepted receipts for both Codex and Claude Code', () => {
    const codex = parsePromptOptionsAcceptedReceipt({
      event_type: 'prompt.options.accepted',
      data: {
        run_id: 'r-1',
        provider: 'codex-app-server',
        model: 'gpt-5-codex',
        reasoning_effort: 'high',
        cwd: 'P:/repo/demo',
        sandbox: 'workspace-write',
        approval_policy: 'on-request',
        thread_id: 'thr-1',
        turn_id: 'turn-7',
        resumed: true,
      },
    });
    expect(codex).toEqual({
      provider: 'codex-app-server',
      run_id: 'r-1',
      model: 'gpt-5-codex',
      effort: 'high',
      cwd: 'P:/repo/demo',
      sandbox: 'workspace-write',
      approval_policy: 'on-request',
      permission_mode: undefined,
      thread_id: 'thr-1',
      session_id: undefined,
      turn_id: 'turn-7',
      resumed: true,
    });

    const claude = parsePromptOptionsAcceptedReceipt({
      event_type: 'prompt.options.accepted',
      data: {
        provider: 'claude-cli',
        session_id: 'claude-native-42',
        model: 'claude-sonnet-4-5',
        cwd: 'P:/repo/demo',
        permission_mode: 'default',
        resumed: true,
      },
    });
    expect(claude?.provider).toBe('claude-cli');
    expect(claude?.session_id).toBe('claude-native-42');
    expect(claude?.permission_mode).toBe('default');
    expect(claude?.resumed).toBe(true);
  });

  it('persists minimal uncertain continuation identity without raw prompt text and recovers across restart', () => {
    const backing = new Map<string, string>();
    const memoryStorage: Storage = {
      get length() {
        return backing.size;
      },
      clear: () => backing.clear(),
      getItem: (key) => backing.get(key) ?? null,
      key: (index) => Array.from(backing.keys())[index] ?? null,
      removeItem: (key) => {
        backing.delete(key);
      },
      setItem: (key, value) => {
        backing.set(key, String(value));
      },
    };
    vi.stubGlobal('localStorage', memoryStorage);

    const store = useExternalSessionsStore.getState();
    store.setUncertainContinuation('ext:codex:thr-1', {
      idempotencyKey: 'idem-u-1',
      mode: 'resume',
      targetBackend: 'codex',
      cuemeshSessionId: 'cm-s-1',
      runId: 'cm-r-1',
      status: 'recovering',
      error: 'awaiting receipt',
      createdAtIso: '2026-12-26T00:00:00.000Z',
    });

    const rawSaved = localStorage.getItem(UNCERTAIN_CONTINUATIONS_STORAGE_KEY);
    expect(rawSaved).toBeTruthy();
    expect(rawSaved).not.toContain('prompt');
    const parsed = JSON.parse(rawSaved!) as Record<string, Record<string, unknown>>;
    expect(parsed['ext:codex:thr-1']).toEqual({
      idempotencyKey: 'idem-u-1',
      mode: 'resume',
      targetBackend: 'codex',
      cuemeshSessionId: 'cm-s-1',
      runId: 'cm-r-1',
      status: 'recovering',
      error: 'awaiting receipt',
      createdAtIso: '2026-12-26T00:00:00.000Z',
    });

    // Simulated full Desktop restart downgrades in-flight 'recovering' to 'unresolved'
    // and keeps durable run identity without any raw prompt.
    const reloaded = loadUncertainContinuations();
    expect(reloaded['ext:codex:thr-1']).toMatchObject({
      idempotencyKey: 'idem-u-1',
      cuemeshSessionId: 'cm-s-1',
      runId: 'cm-r-1',
      status: 'unresolved',
    });

    // Legacy stored entries containing raw `prompt` are sanitized and rewritten cleanly.
    localStorage.setItem(
      UNCERTAIN_CONTINUATIONS_STORAGE_KEY,
      JSON.stringify({
        'ext:codex:legacy': {
          idempotencyKey: 'idem-legacy',
          prompt: 'SECRET USER PROMPT',
          mode: 'resume',
          targetBackend: 'codex',
          error: 'network drop',
          createdAtIso: '2026-12-26T00:00:00.000Z',
        },
        invalid: { broken: true },
      }),
    );
    const cleaned = loadUncertainContinuations();
    expect(Object.keys(cleaned)).toEqual(['ext:codex:legacy']);
    expect('prompt' in cleaned['ext:codex:legacy']!).toBe(false);
    expect(localStorage.getItem(UNCERTAIN_CONTINUATIONS_STORAGE_KEY)).not.toContain(
      'SECRET USER PROMPT',
    );
    expect(sanitizeUncertainContinuation(null)).toBeNull();
    expect(sanitizeUncertainContinuation({ idempotencyKey: '', mode: 'resume' })).toBeNull();
    expect(
      sanitizeUncertainContinuation({
        idempotencyKey: 'idem-agent-1',
        mode: 'resume',
        targetBackend: 'codex',
        agentId: 'codex-worker',
        prompt: 'must be stripped',
        status: 'unresolved',
        error: 'net drop',
        createdAtIso: '2026-12-26T00:00:00.000Z',
      }),
    ).toMatchObject({
      idempotencyKey: 'idem-agent-1',
      agentId: 'codex-worker',
    });

    store.appendLocalContinuation('ext:codex:thr-1', {
      id: 'a-1',
      role: 'assistant',
      text: 'streaming...',
      timestamp: '2026-12-26T00:00:01.000Z',
      mode: 'resume',
      targetBackend: 'codex',
      status: 'streaming',
    });
    store.updateLocalContinuation('ext:codex:thr-1', 'a-1', (turn) => ({
      ...turn,
      status: 'completed',
      receipt: { provider: 'codex-app-server', model: 'gpt-5-codex', resumed: true },
    }));
    const updated = useExternalSessionsStore.getState().localContinuations['ext:codex:thr-1']?.[0];
    expect(updated?.status).toBe('completed');
    expect(updated?.receipt?.model).toBe('gpt-5-codex');

    store.setUncertainContinuation('ext:codex:thr-1', undefined);
    expect(
      useExternalSessionsStore.getState().uncertainContinuationsBySession['ext:codex:thr-1'],
    ).toBeUndefined();
    expect(localStorage.getItem(UNCERTAIN_CONTINUATIONS_STORAGE_KEY)).toBeNull();
  });

  it('forwards cuemeshClient bearer auth only for matching origin and preserves explicit Authorization override', async () => {
    vi.spyOn(cuemeshClient, 'getBaseUrl').mockReturnValue('http://127.0.0.1:17474');
    vi.spyOn(cuemeshClient, 'getAuthHeaders').mockReturnValue({
      Authorization: 'Bearer test-token-123',
    });

    const mkOk = () =>
      new Response(
        JSON.stringify({
          executed: true,
          planned_only: false,
          plan: {
            mode: 'resume',
            bidirectional: true,
            source: 'codex',
            target_backend: 'codex',
            reason: 'Native resume',
          },
        }),
        { status: 202, headers: { 'Content-Type': 'application/json' } },
      );

    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(mkOk())
      .mockResolvedValueOnce(mkOk())
      .mockResolvedValueOnce(mkOk());

    // Matching default origin attaches bearer auth from cuemeshClient.
    await continueExternalSessionViaCueMesh({
      source: 'codex',
      externalId: 'thr-auth-1',
      request: { prompt: 'hello', mode: 'resume' },
    });
    expect(
      (fetchMock.mock.calls[0]?.[1]?.headers as Record<string, string>).Authorization,
    ).toBe('Bearer test-token-123');

    // Different explicit baseUrl MUST NOT receive cuemeshClient's bearer token.
    await continueExternalSessionViaCueMesh({
      source: 'codex',
      externalId: 'thr-auth-2',
      baseUrl: 'http://127.0.0.1:19999',
      request: { prompt: 'hello', mode: 'resume' },
    });
    expect(
      (fetchMock.mock.calls[1]?.[1]?.headers as Record<string, string>).Authorization,
    ).toBeUndefined();

    // Explicit caller Authorization header overrides client auth.
    await continueExternalSessionViaCueMesh({
      source: 'codex',
      externalId: 'thr-auth-3',
      headers: { Authorization: 'Bearer override-token' },
      request: { prompt: 'hello', mode: 'resume' },
    });
    expect(
      (fetchMock.mock.calls[2]?.[1]?.headers as Record<string, string>).Authorization,
    ).toBe('Bearer override-token');

    // 2xx body read failure and malformed JSON must stay uncertain with preserved Idempotency-Key.
    fetchMock.mockResolvedValueOnce(
      new Response('{"plan":', { status: 202, headers: { 'Content-Type': 'application/json' } }),
    );
    await expect(
      continueExternalSessionViaCueMesh({
        source: 'codex',
        externalId: 'thr-bad-json',
        idempotencyKey: 'idem-bad-json-1',
        request: { prompt: 'hello', mode: 'resume' },
      }),
    ).rejects.toMatchObject({
      code: 'uncertain',
      uncertain: true,
      idempotencyKey: 'idem-bad-json-1',
    });

    const brokenBodyResp = new Response('ok', { status: 202 });
    vi.spyOn(brokenBodyResp, 'text').mockRejectedValueOnce(new Error('stream interrupted'));
    fetchMock.mockResolvedValueOnce(brokenBodyResp);
    await expect(
      continueExternalSessionViaCueMesh({
        source: 'codex',
        externalId: 'thr-bad-stream',
        idempotencyKey: 'idem-bad-stream-1',
        request: { prompt: 'hello', mode: 'resume' },
      }),
    ).rejects.toMatchObject({
      code: 'uncertain',
      uncertain: true,
      idempotencyKey: 'idem-bad-stream-1',
    });
  });

  it('supports continuation turns, space overrides, and @ reference removal', () => {
    const store = useExternalSessionsStore.getState();
    store.setSourceFilter('workbuddy');
    expect(useExternalSessionsStore.getState().sourceFilter).toBe('workbuddy');

    store.updateSessionSpace('workbuddy:sess-123', {
      spaceName: 'cuemesh',
      projectDir: 'F:/github/cuemesh',
      gitBranch: 'main',
    });
    expect(useExternalSessionsStore.getState().customSpaces['workbuddy:sess-123']).toEqual({
      spaceName: 'cuemesh',
      projectDir: 'F:/github/cuemesh',
      gitBranch: 'main',
    });

    store.appendLocalContinuation('workbuddy:sess-123', {
      id: 'turn-1',
      role: 'user',
      text: '继续帮我检查 PR 门禁',
      timestamp: '2026-12-16T00:40:00.000Z',
      mode: 'resume',
      targetBackend: 'workbuddy',
    });
    const list = useExternalSessionsStore.getState().localContinuations['workbuddy:sess-123'];
    expect(list).toHaveLength(1);
    expect(list[0]?.mode).toBe('resume');
  });

  it('clears previous messages on switch and rejects superseded open/close/error detail writes', async () => {
    const sessA = makeExternalSummary('sess-a', 'Session A');
    const sessB = makeExternalSummary('sess-b', 'Session B');

    let resolveA!: (value: Response) => void;
    let resolveB!: (value: Response) => void;
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = String(input);
      if (url.includes('external_id=sess-a')) {
        return new Promise<Response>((resolve) => {
          resolveA = resolve;
        });
      }
      if (url.includes('external_id=sess-b')) {
        return new Promise<Response>((resolve) => {
          resolveB = resolve;
        });
      }
      return Promise.reject(new Error(`unexpected url: ${url}`));
    });

    // Seed active messages from an earlier session, then switch to A -> messages clear immediately.
    useExternalSessionsStore.setState({
      activeSession: sessA,
      activeMessages: [{ id: 'old', role: 'user', text: 'stale msg', timestamp: null, model: null }],
    });

    const openAPromise = useExternalSessionsStore.getState().openExternalSession(sessA);
    expect(useExternalSessionsStore.getState().activeMessages).toEqual([]);

    // Switch to B before A resolves.
    const openBPromise = useExternalSessionsStore.getState().openExternalSession(sessB);
    expect(useExternalSessionsStore.getState().activeSession?.external_id).toBe('sess-b');
    expect(useExternalSessionsStore.getState().activeMessages).toEqual([]);

    // Resolve B first, then resolve stale A -> A must NOT overwrite B.
    resolveB(
      new Response(
        JSON.stringify({
          session: sessB,
          messages: [{ id: 'b-1', role: 'user', text: 'Message from B', timestamp: null, model: null }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    await openBPromise;
    expect(useExternalSessionsStore.getState().activeMessages[0]?.text).toBe('Message from B');

    resolveA(new Response('boom', { status: 500 }));
    await openAPromise;
    expect(useExternalSessionsStore.getState().activeSession?.external_id).toBe('sess-b');
    expect(useExternalSessionsStore.getState().activeMessages[0]?.text).toBe('Message from B');
    expect(useExternalSessionsStore.getState().detailError).toBeNull();

    // Closing while a request is pending must prevent reopening when the response arrives.
    let resolveC!: (value: Response) => void;
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          resolveC = resolve;
        }),
    );
    const openCPromise = useExternalSessionsStore.getState().openExternalSession(sessA);
    useExternalSessionsStore.getState().closeExternalSession();
    resolveC(
      new Response(
        JSON.stringify({
          session: sessA,
          messages: [{ id: 'a-late', role: 'user', text: 'Late A', timestamp: null, model: null }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    await openCPromise;
    expect(useExternalSessionsStore.getState().activeSession).toBeNull();
    expect(useExternalSessionsStore.getState().activeMessages).toEqual([]);
  });

  it('keeps refreshActiveSession single-flight so slow reads are never cancelled by overlapping polls', async () => {
    const sess = makeExternalSummary('slow-sess', 'Slow Session');
    let resolvePoll!: (value: Response) => void;
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          resolvePoll = resolve;
        }),
    );

    useExternalSessionsStore.setState({
      activeSession: sess,
      activeMessages: [],
      detailLoading: false,
      detailLoaded: false,
      detailRefreshing: false,
      detailError: 'previous transient error',
    });

    const firstPoll = useExternalSessionsStore.getState().refreshActiveSession();
    const overlappingPoll = useExternalSessionsStore.getState().refreshActiveSession();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    resolvePoll(
      new Response(
        JSON.stringify({
          session: sess,
          messages: [{ id: 'm1', role: 'user', text: 'Recovered', timestamp: null, model: null }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    await Promise.all([firstPoll, overlappingPoll]);
    expect(useExternalSessionsStore.getState().detailError).toBeNull();
    expect(useExternalSessionsStore.getState().detailLoaded).toBe(true);
    expect(useExternalSessionsStore.getState().detailRefreshing).toBe(false);
    expect(useExternalSessionsStore.getState().activeMessages[0]?.text).toBe('Recovered');
  });

  it('isolates attached external refs per draft key, tracks failed state, and guards stale requestId completions', async () => {
    const sess = makeExternalSummary('ref-1', 'Ref Session');
    const draftA = resolveExternalRefDraftKey('thread-A');
    const draftB = resolveExternalRefDraftKey('thread-B');

    let resolveFirst!: (value: Response) => void;
    let resolveSecond!: (value: Response) => void;
    let callNum = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
      callNum += 1;
      if (callNum === 1) {
        return new Promise<Response>((resolve) => {
          resolveFirst = resolve;
        });
      }
      if (callNum === 2) {
        return new Promise<Response>((resolve) => {
          resolveSecond = resolve;
        });
      }
      return Promise.resolve(new Response('digest unavailable', { status: 500 }));
    });

    // Attach to thread A, then remove and reattach before first compression resolves.
    const firstAttach = useExternalSessionsStore.getState().attachExternalRef(sess, draftA);
    expect(useExternalSessionsStore.getState().getExternalRefsForDraft(draftA)).toHaveLength(1);
    expect(useExternalSessionsStore.getState().getExternalRefsForDraft(draftB)).toHaveLength(0);

    useExternalSessionsStore.getState().removeExternalRef('codex:ref-1', draftA);
    const secondAttach = useExternalSessionsStore.getState().attachExternalRef(sess, draftA);

    resolveSecond(
      new Response(
        JSON.stringify({
          digest: {
            source: 'codex',
            icon_id: 'Codex',
            external_id: 'ref-1',
            title: 'Ref Session',
            space_name: null,
            project_dir: null,
            git_branch: null,
            summary: 'Fresh digest',
            recent_turns: [],
            prompt_context: 'Fresh digest context',
            message_count: 1,
            estimated_tokens: 42,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    await secondAttach;

    // Earlier superseded request fails late; it must NOT clobber the newer re-attachment.
    resolveFirst(new Response('stale failure', { status: 500 }));
    await firstAttach;

    const refsA = useExternalSessionsStore.getState().getExternalRefsForDraft(draftA);
    expect(refsA).toHaveLength(1);
    expect(refsA[0]?.loading).toBe(false);
    expect(refsA[0]?.failed).toBe(false);
    expect(refsA[0]?.promptContext).toBe('Fresh digest context');

    // Attaching on draft B when both digest and detail fail marks ref failed (not ready).
    await useExternalSessionsStore.getState().attachExternalRef(sess, draftB);
    const refsB = useExternalSessionsStore.getState().getExternalRefsForDraft(draftB);
    expect(refsB).toHaveLength(1);
    expect(refsB[0]?.loading).toBe(false);
    expect(refsB[0]?.failed).toBe(true);
    expect(refsB[0]?.error).toBeTruthy();
  });

  it('follows a draft-key migration when an in-flight digest resolves after materialization', async () => {
    const sess = makeExternalSummary('migrate-1', 'Migrating session');
    const draftKey = resolveExternalRefDraftKey('draft-before-materialize');
    const realKey = resolveExternalRefDraftKey('ses-after-materialize');

    let resolveDigest!: (value: Response) => void;
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      () => new Promise<Response>((resolve) => { resolveDigest = resolve; }),
    );

    const pending = useExternalSessionsStore.getState().attachExternalRef(sess, draftKey);
    await vi.waitFor(() => expect(resolveDigest).toBeTypeOf('function'));

    // Draft materializes into a real session while the digest is still in flight.
    useExternalSessionsStore.getState().migrateExternalRefDraftKey(draftKey, realKey);

    resolveDigest(
      new Response(
        JSON.stringify({
          digest: {
            source: 'codex',
            icon_id: 'Codex',
            external_id: 'migrate-1',
            title: 'Migrating session',
            space_name: null,
            project_dir: null,
            git_branch: null,
            summary: 'Migrated digest',
            recent_turns: [],
            prompt_context: 'Migrated digest context',
            message_count: 1,
            estimated_tokens: 42,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    await pending;

    const migratedRefs = useExternalSessionsStore.getState().getExternalRefsForDraft(realKey);
    expect(migratedRefs).toHaveLength(1);
    expect(migratedRefs[0]?.loading).toBe(false);
    expect(migratedRefs[0]?.failed).toBe(false);
    expect(migratedRefs[0]?.promptContext).toBe('Migrated digest context');
    expect(useExternalSessionsStore.getState().getExternalRefsForDraft(draftKey)).toHaveLength(1);
  });

  it('builds CueMesh external continuation run context with valid kind "other"', () => {
    const sess = makeExternalSummary('ext-42', 'Build fix');
    const plan = resolveContinuePlanLocal('codex', 'claude-code', true);
    const ctx = buildExternalContinuationRunContext({
      session: sess,
      plan,
      projectDir: 'F:/github/cuemesh',
      gitBranch: 'main',
    });
    expect(ctx.kind).toBe('other');
    expect(ctx.app).toBe('claude-code');
    expect(ctx.origin_source).toBe('desktop');
    expect(ctx.attrs.continuation_kind).toBe('external_continuation');
    expect(ctx.attrs.external_session_id).toBe('ext-42');
    expect(ctx.attrs.continuation_mode).toBe('fork');
  });

  it('covers continue validation, HTTP error classifications, optional payload fields, and invalid receipts', async () => {
    await expect(
      continueExternalSessionViaCueMesh({
        source: 'codex',
        externalId: '   ',
        request: { prompt: 'hello' },
      }),
    ).rejects.toMatchObject({ code: 'invalid_request', uncertain: false });

    await expect(
      continueExternalSessionViaCueMesh({
        source: 'codex',
        externalId: 'thr-1',
        request: { prompt: '   ' },
      }),
    ).rejects.toMatchObject({ code: 'invalid_request', uncertain: false });

    const generatedKey = createContinuationIdempotencyKey();
    expect(generatedKey).toMatch(/^ext-cont-/);

    const fetchMock = vi.spyOn(globalThis, 'fetch');

    // Optional fields are forwarded and Idempotency-Key is generated when omitted.
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          executed: false,
          planned_only: true,
          plan: {
            mode: 'fork',
            bidirectional: false,
            source: 'codex',
            target_backend: 'cuemesh',
            reason: 'Cross-engine fork',
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    const planOnlyResp = await continueExternalSessionViaCueMesh({
      source: 'codex',
      externalId: 'thr-opt',
      baseUrl: 'http://127.0.0.1:19999/',
      request: {
        prompt: 'Plan fork',
        target_backend: 'cuemesh',
        mode: 'fork',
        file_path: '/fake/thr-opt.jsonl',
        agent_id: 'agent-1',
        plan_only: true,
      },
    });
    expect(planOnlyResp.planned_only).toBe(true);
    const [optUrl, optInit] = fetchMock.mock.calls[0]!;
    expect(optUrl).toBe('http://127.0.0.1:19999/api/v1/external-sessions/codex/thr-opt/continue');
    expect((optInit?.headers as Record<string, string>)['Idempotency-Key']).toMatch(/^ext-cont-/);
    expect(JSON.parse(String(optInit?.body))).toEqual({
      prompt: 'Plan fork',
      target_backend: 'cuemesh',
      mode: 'fork',
      file_path: '/fake/thr-opt.jsonl',
      agent_id: 'agent-1',
      plan_only: true,
    });

    // Server-side provider_mismatch classification
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ message: 'Provider mismatch detected' }), { status: 400 }),
    );
    await expect(
      continueExternalSessionViaCueMesh({
        source: 'codex',
        externalId: 'thr-pm',
        baseUrl: 'http://127.0.0.1:19999',
        request: { prompt: 'go' },
      }),
    ).rejects.toMatchObject({ code: 'provider_mismatch', status: 400, uncertain: false });

    // Server-side unsupported_resume classification
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'native resume unsupported for source' }), { status: 422 }),
    );
    await expect(
      continueExternalSessionViaCueMesh({
        source: 'codex',
        externalId: 'thr-ur',
        baseUrl: 'http://127.0.0.1:19999',
        request: { prompt: 'go' },
      }),
    ).rejects.toMatchObject({ code: 'unsupported_resume', status: 422, uncertain: false });

    // 5xx and 408 outcomes are marked uncertain with no retry
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'upstream timeout' }), { status: 503 }),
    );
    await expect(
      continueExternalSessionViaCueMesh({
        source: 'codex',
        externalId: 'thr-503',
        baseUrl: 'http://127.0.0.1:19999',
        idempotencyKey: 'idem-503',
        request: { prompt: 'go' },
      }),
    ).rejects.toMatchObject({ code: 'uncertain', status: 503, uncertain: true, idempotencyKey: 'idem-503' });

    fetchMock.mockResolvedValueOnce(new Response('not json', { status: 400 }));
    await expect(
      continueExternalSessionViaCueMesh({
        source: 'codex',
        externalId: 'thr-400',
        baseUrl: 'http://127.0.0.1:19999',
        request: { prompt: 'go' },
      }),
    ).rejects.toMatchObject({ code: 'http_error', status: 400, uncertain: false });

    // Invalid continuation receipt without plan is treated as uncertain
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ executed: true }), { status: 200 }),
    );
    await expect(
      continueExternalSessionViaCueMesh({
        source: 'codex',
        externalId: 'thr-bad-receipt',
        baseUrl: 'http://127.0.0.1:19999',
        idempotencyKey: 'idem-bad',
        request: { prompt: 'go' },
      }),
    ).rejects.toMatchObject({ code: 'uncertain', uncertain: true, idempotencyKey: 'idem-bad' });
  });

  it('covers provider fetch, session list/detail errors, digest fallback, workspace lookup, receipt edge cases, and native guard', async () => {
    // Target aliases ('native' and 'cuemesh')
    const nativeCodex = resolveContinuePlanLocal('codex', 'native');
    expect(nativeCodex.mode).toBe('resume');
    const cuemeshFork = resolveContinuePlanChecked('codex', 'cuemesh', 'fork');
    expect(cuemeshFork.mode).toBe('fork');
    expect(cuemeshFork.target_backend).toBe('cuemesh');
    expect(resolveContinuePlanChecked('codex', 'native', 'resume').mode).toBe('resume');

    // Receipt edge cases
    expect(parsePromptOptionsAcceptedReceipt({ event_type: 'other', data: {} })).toBeNull();
    expect(parsePromptOptionsAcceptedReceipt({ event_type: 'prompt.options.accepted' })).toBeNull();
    const minimalReceipt = parsePromptOptionsAcceptedReceipt({
      event_type: 'prompt.options.accepted',
      data: { provider: '   ', effort: 'low', resumed: 'yes' },
    });
    expect(minimalReceipt).toMatchObject({
      provider: 'unknown',
      effort: 'low',
      resumed: undefined,
    });

    // Live providers, session list/detail filters & errors, and digest fallback
    const sess = makeExternalSummary('dig-1', 'Digest Session');
    const fetchMock = vi.spyOn(globalThis, 'fetch');

    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ providers: [OFFLINE_EXTERNAL_PROVIDERS[0]] }), { status: 200 }),
    );
    const liveProviders = await fetchExternalProviders();
    expect(liveProviders).toHaveLength(1);
    expect(liveProviders[0]?.id).toBe('codex');

    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ generated_at: 'now', sessions: [sess], counts: { codex: 1 } }), {
        status: 200,
      }),
    );
    const listed = await fetchLiveExternalSessions(10, { source: 'codex', q: 'build', space: 'desk' });
    expect(listed.sessions).toHaveLength(1);
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain('source=codex');
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain('q=build');
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain('space=desk');

    fetchMock.mockResolvedValueOnce(new Response('fail', { status: 502 }));
    await expect(fetchLiveExternalSessions(5, { source: 'all' })).rejects.toThrow(/HTTP 502/);

    fetchMock.mockResolvedValueOnce(new Response('missing', { status: 404 }));
    await expect(
      fetchLiveExternalSessionDetail({
        source: 'codex',
        externalId: 'missing',
        filePath: '/fake/missing.jsonl',
      }),
    ).rejects.toThrow(/HTTP 404/);

    // Digest falls back to reading detail when /__external/digest returns non-OK
    fetchMock.mockResolvedValueOnce(new Response('unavailable', { status: 500 }));
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          session: sess,
          messages: [
            { id: 'u1', role: 'user', text: 'First question', timestamp: null, model: null },
            { id: 'a1', role: 'assistant', text: 'First answer', timestamp: null, model: null },
          ],
        }),
        { status: 200 },
      ),
    );
    const fallbackDigest = await fetchExternalSessionDigest({ ...sess, space_name: 'desk' }, 500);
    expect(fallbackDigest.prompt_context).toContain('空间: desk');
    expect(fallbackDigest.prompt_context).toContain('用户: First question');
    expect(fallbackDigest.prompt_context).toContain('助手: First answer');

    // Workspace context lookup
    expect(await resolveWorkspaceContextApi('hi')).toEqual({ matched: false });
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ matched: true, space_name: 'desk', project_dir: '/repo' }), {
        status: 200,
      }),
    );
    expect(await resolveWorkspaceContextApi('open desk repo')).toMatchObject({
      matched: true,
      space_name: 'desk',
    });
    fetchMock.mockResolvedValueOnce(new Response('err', { status: 500 }));
    expect(await resolveWorkspaceContextApi('open desk repo')).toEqual({ matched: false });
    fetchMock.mockRejectedValueOnce(new Error('offline'));
    expect(await resolveWorkspaceContextApi('open desk repo')).toEqual({ matched: false });

    // Native resume returns null outside Tauri for supported providers, rejects unsupported/mismatch
    expect(
      await resumeExternalSessionNative({
        source: 'codex',
        externalId: 'thr-1',
        prompt: 'continue',
      }),
    ).toBeNull();
    await expect(
      resumeExternalSessionNative({
        source: 'codebuddy',
        externalId: 'cb-1',
        prompt: 'continue',
      }),
    ).rejects.toThrow(/unsupported/i);
  });
});
