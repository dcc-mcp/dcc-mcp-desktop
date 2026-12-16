import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  resolveContinuePlanLocal,
  sourceDisplayName,
} from './externalSessionsClient';
import { normalizeExternalSourceId } from '../components/ExternalSourceIcon';
import { useExternalSessionsStore } from '../stores/useExternalSessionsStore';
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
});
