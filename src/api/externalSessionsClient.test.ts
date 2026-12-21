import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  resolveContinuePlanLocal,
  sourceDisplayName,
} from './externalSessionsClient';
import { normalizeExternalSourceId } from '../components/ExternalSourceIcon';
import {
  resolveExternalRefDraftKey,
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

afterEach(() => {
  vi.restoreAllMocks();
  useExternalSessionsStore.getState().closeExternalSession();
  useExternalSessionsStore.setState({ pendingExternalRefsByDraft: {}, draftKeyAliases: {} });
});

describe('externalSessions federation client & store', () => {
  it('normalizes canonical provider IDs and maps clear display names', () => {
    expect(normalizeExternalSourceId('claude')).toBe('claude-code');
    expect(normalizeExternalSourceId('agy')).toBe('antigravity');
    expect(normalizeExternalSourceId('workbuddy-code')).toBe('workbuddy');
    expect(sourceDisplayName('claude-code')).toBe('Claude Code');
    expect(sourceDisplayName('codex')).toBe('Codex');
    expect(sourceDisplayName('antigravity')).toBe('反重力');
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

    const sameWorkBuddy = resolveContinuePlanLocal('workbuddy', 'workbuddy', true);
    expect(sameWorkBuddy.mode).toBe('resume');
    expect(sameWorkBuddy.bidirectional).toBe(true);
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
});
