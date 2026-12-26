import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { buildProjectSessionTree } from '@auroraview/agent-ui/session-tree';
import { RichMarkdown } from '../../components/RichMarkdown';
import {
  buildContinuationAttemptBase,
  buildExternalContinuationRunContext,
  buildExternalSessionInspectorData,
  computeFinalContinuationTurnText,
  downgradeDetachedRecoveringAttempt,
  extractGithubPrLinks,
  findAssistantTurnForRun,
  formatExternalTurnDuration,
  formatResumeReceiptBadges,
  getPendingRetryPrompt,
  isContinuationSubmitBlocked,
  isSameContinuationAttempt,
  isValidImageDataUrl,
  normalizeExternalImagePictures,
  recoverContinuationIfOwned,
  resolveCompatibleAgentId,
  resolveFailedContinuationAttempt,
} from './ExternalSessionLiveView';
import type {
  LiveExternalMessage,
  LiveExternalSessionSummary,
  UncertainContinuationAttempt,
} from '../../types/externalSessions';

function makeSession(
  overrides: Partial<LiveExternalSessionSummary>,
): LiveExternalSessionSummary {
  const id = overrides.external_id ?? 'sess-1';
  return {
    id: `ext:codex:${id}`,
    source: 'codex',
    external_id: id,
    title: 'Confirm project context',
    preview: 'preview',
    project_dir: 'F:/github/dcc-cua',
    space_name: 'dcc-cua',
    git_branch: 'task/guarded-dcc-workflows',
    updated_at: '2026-12-17T06:00:00.000Z',
    updated_epoch: 1797487200,
    message_count: 6,
    file_path: `/fake/${id}.jsonl`,
    resume_command: `codex resume ${id}`,
    ...overrides,
  };
}

describe('ExternalSession rich rendering & project/sub-agent tree', () => {
  it('renders Mermaid flowcharts inside RichMarkdown using Studio SVG diagrams', () => {
    const md = [
      'Architecture overview:',
      '',
      '```mermaid',
      'flowchart LR',
      '  GK[GuideKit Engine] --> THIRD[Third-Party Apps]',
      '  GK --> BUDDY[DCC Buddy]',
      '  CUA[dcc-cua Engine] --> BUDDY',
      '```',
    ].join('\n');

    const html = renderToStaticMarkup(createElement(RichMarkdown, { content: md }));
    expect(html).toContain('av-diagram');
    expect(html).toContain('av-diagram-svg');
    expect(html).toContain('GuideKit Engine');
    expect(html).toContain('DCC Buddy');
  });

  it('renders spreadsheet/document file links as elevated AgentFileArtifactCard blocks', () => {
    const md = '[Willow-Benchmark.xlsx](file:///F:/bench/Willow-Benchmark.xlsx)';
    const html = renderToStaticMarkup(createElement(RichMarkdown, { content: md }));
    expect(html).toContain('av-artifact-card');
    expect(html).toContain('Willow-Benchmark.xlsx');
    expect(html).toContain('Excel');
  });

  it('normalizes local paths, file URIs, and data URLs into deduplicated gallery pictures', () => {
    const pics = normalizeExternalImagePictures([
      { src: 'file:///C:/Users/demo/render.png', alt: 'Viewport render' },
      { src: 'C:/Users/demo/render.png', alt: 'Duplicate path' },
      { src: 'data:image/png;base64,iVBORw0KGgo=', alt: 'Inline snapshot' },
      { src: 'https://example.com/shot.webp', alt: 'Remote shot' },
    ]);
    expect(pics).toHaveLength(3);
    expect(pics[0]?.src).toContain('/api/media?path=C%3A%2FUsers%2Fdemo%2Frender.png');
    expect(pics[0]?.alt).toBe('Viewport render');
    expect(pics[1]?.src).toBe('data:image/png;base64,iVBORw0KGgo=');
    expect(pics[2]?.src).toBe('https://example.com/shot.webp');
  });

  it('rejects malformed or spoofed data URL image bytes and formats accepted receipts', () => {
    expect(isValidImageDataUrl('data:image/png;base64,iVBORw0KGgo=')).toBe(true);
    expect(isValidImageDataUrl('data:image/jpeg;base64,/9j/4AAQ')).toBe(true);
    // Valid 12-byte RIFF....WEBP header
    expect(isValidImageDataUrl('data:image/webp;base64,UklGRgQAAABXRUJQ')).toBe(true);
    expect(isValidImageDataUrl('data:image/webp;base64,UklGRAAA')).toBe(false);
    // Valid RIFF header but WAVE payload, not WEBP
    expect(isValidImageDataUrl('data:image/webp;base64,UklGRgQAAABXQVZF')).toBe(false);
    expect(isValidImageDataUrl('data:image/gif;base64,R0lGODlh')).toBe(true);
    expect(isValidImageDataUrl('data:image/png;base64,AAAA')).toBe(false);
    expect(isValidImageDataUrl('data:image/svg+xml;base64,PHN2Zz4=')).toBe(false);
    expect(isValidImageDataUrl('not-a-data-url')).toBe(false);

    const filtered = normalizeExternalImagePictures([
      { src: 'data:image/png;base64,AAAA', alt: 'Corrupt PNG' },
      { src: 'data:image/png;base64,iVBORw0KGgo=', alt: 'Valid PNG' },
    ]);
    expect(filtered).toHaveLength(1);
    expect(filtered[0]?.alt).toBe('Valid PNG');

    expect(
      formatResumeReceiptBadges({
        provider: 'claude-cli',
        model: 'claude-sonnet-4-5',
        cwd: 'P:/repo',
        permission_mode: 'default',
        session_id: 'claude-42',
        resumed: true,
      }),
    ).toEqual([
      'provider=claude-cli',
      'model=claude-sonnet-4-5',
      'cwd=P:/repo',
      'permission=default',
      'session=claude-42',
      'resumed=true',
    ]);
  });

  it('formats elapsed turn durations cleanly across seconds, minutes, and hours', () => {
    expect(
      formatExternalTurnDuration('2026-12-17T06:00:00.000Z', '2026-12-17T06:00:47.000Z'),
    ).toBe('47s');
    expect(
      formatExternalTurnDuration('2026-12-17T06:00:00.000Z', '2026-12-17T06:01:42.000Z'),
    ).toBe('1m 42s');
    expect(
      formatExternalTurnDuration('2026-12-17T00:00:00.000Z', '2026-12-17T07:11:34.000Z'),
    ).toBe('7h 11m 34s');
    expect(
      formatExternalTurnDuration('2026-12-17T06:05:00.000Z', '2026-12-17T06:00:00.000Z'),
    ).toBeUndefined();
  });

  it('extracts deduplicated PRs and links parent + child sub-agents for the session inspector', () => {
    const parent = makeSession({ external_id: 'root-1', title: 'Confirm project context' });
    const bacon = makeSession({
      external_id: 'sub-bacon',
      parent_session_id: 'root-1',
      agent_nickname: 'Bacon',
      agent_role: 'worker',
      is_subagent: true,
      updated_epoch: 1797487250,
    });
    const laplace = makeSession({
      external_id: 'sub-laplace',
      parent_session_id: 'root-1',
      agent_nickname: 'Laplace',
      agent_role: 'worker',
      is_subagent: true,
      git_branch: 'task/skydive-dcc-window',
      updated_epoch: 1797487290,
    });

    const messages: LiveExternalMessage[] = [
      {
        id: 'm1',
        role: 'assistant',
        text: [
          '- https://github.com/dcc-mcp/dcc-cua/pull/556 merged',
          '- https://github.com/dcc-mcp/dcc-mcp-core/pull/1106 open',
          '- https://github.com/dcc-mcp/dcc-cua/pull/556 duplicate',
        ].join('\n'),
        timestamp: '2026-12-17T06:05:00.000Z',
        model: 'gpt-5',
      },
    ];

    expect(extractGithubPrLinks(messages)).toEqual([
      {
        id: 'https://github.com/dcc-mcp/dcc-cua/pull/556',
        title: 'dcc-mcp/dcc-cua #556',
        status: 'merged',
        url: 'https://github.com/dcc-mcp/dcc-cua/pull/556',
      },
      {
        id: 'https://github.com/dcc-mcp/dcc-mcp-core/pull/1106',
        title: 'dcc-mcp/dcc-mcp-core #1106',
        status: 'open',
        url: 'https://github.com/dcc-mcp/dcc-mcp-core/pull/1106',
      },
    ]);

    const inspector = buildExternalSessionInspectorData({
      activeSession: laplace,
      activeMessages: messages,
      sessions: [parent, bacon, laplace],
      effectiveSpace: {
        spaceName: 'dcc-cua',
        projectDir: 'F:/github/dcc-cua',
        gitBranch: 'task/skydive-dcc-window',
      },
    });
    expect(inspector.parentSession?.external_id).toBe('root-1');
    expect(inspector.relatedSubagents.map((s) => s.agent_nickname)).toEqual(['Laplace', 'Bacon']);
    expect(inspector.changes).toHaveLength(2);
    expect(inspector.prs).toHaveLength(2);
  });

  it('folds project sessions and spawned sub-agents into an Orca-style project tree', () => {
    const groups = buildProjectSessionTree([
      {
        id: 'ext:codex:root-1',
        externalId: 'root-1',
        title: 'Confirm project context',
        provider: 'codex',
        projectDir: 'F:/github/dcc-cua',
        projectName: 'dcc-cua',
        branch: 'task/guarded-dcc-workflows',
        updatedEpoch: 200,
      },
      {
        id: 'ext:codex:sub-1',
        externalId: 'sub-1',
        parentId: 'root-1',
        title: 'Confirm project context',
        agentNickname: 'Bacon',
        isSubagent: true,
        provider: 'codex',
        projectDir: 'F:/github/dcc-cua',
        projectName: 'dcc-cua',
        branch: 'task/guarded-dcc-workflows',
        updatedEpoch: 199,
      },
      {
        id: 'ext:codex:sub-2',
        externalId: 'sub-2',
        parentId: 'root-1',
        title: 'Confirm project context',
        agentNickname: 'Nietzsche',
        isSubagent: true,
        provider: 'codex',
        projectDir: 'F:/github/dcc-cua',
        projectName: 'dcc-cua',
        branch: 'task/guarded-dcc-workflows',
        updatedEpoch: 198,
      },
      {
        id: 'ext:claude-code:c1',
        externalId: 'c1',
        title: 'sandlance',
        provider: 'claude-code',
        projectDir: 'F:/github/claude-test',
        projectName: 'claude-test',
        branch: 'sandlance',
        updatedEpoch: 180,
      },
      {
        id: 'ext:codex:c2',
        externalId: 'c2',
        title: 'cornetfish',
        provider: 'codex',
        projectDir: 'F:/github/claude-test',
        projectName: 'claude-test',
        branch: 'cornetfish',
        updatedEpoch: 170,
      },
    ]);

    expect(groups).toHaveLength(2);
    expect(groups[0]?.name).toBe('dcc-cua');
    expect(groups[0]?.sessions).toHaveLength(1);
    expect(groups[0]?.sessions[0]?.children.map((c) => c.item.agentNickname)).toEqual([
      'Bacon',
      'Nietzsche',
    ]);
    expect(groups[1]?.name).toBe('claude-test');
    expect(groups[1]?.providers).toEqual(['claude-code', 'codex']);
  });

  it('guards continuation agent selection, submit blocking, run context, and terminal error formatting', () => {
    expect(
      resolveCompatibleAgentId({
        targetBackend: 'codex',
        activeAgentId: 'claude-specialist',
        leadAgentId: 'codex-worker',
      }),
    ).toBe('codex-worker');

    expect(
      resolveCompatibleAgentId({
        targetBackend: 'codex',
        activeAgentId: 'claude-specialist',
        leadAgentId: 'voxy-lead',
        runtimeConfigBackend: 'claude-code',
      }),
    ).toBeUndefined();

    expect(
      resolveCompatibleAgentId({
        targetBackend: 'cuemesh',
        activeAgentId: 'voxy-lead',
        leadAgentId: 'codex-worker',
      }),
    ).toBe('voxy-lead');

    expect(
      resolveCompatibleAgentId({
        targetBackend: 'codex',
        activeAgentId: '',
        leadAgentId: null,
      }),
    ).toBeUndefined();

    expect(
      isContinuationSubmitBlocked(
        {
          idempotencyKey: 'idem-1',
          mode: 'resume',
          targetBackend: 'codex',
          runId: 'run-1',
          status: 'recovering',
          error: '',
          createdAtIso: '2026-12-26T00:00:00.000Z',
        },
        'idem-1',
      ),
    ).toBe('recovering');

    expect(
      isContinuationSubmitBlocked({
        idempotencyKey: 'idem-2',
        mode: 'resume',
        targetBackend: 'codex',
        status: 'unresolved',
        error: 'timeout',
        createdAtIso: '2026-12-26T00:00:00.000Z',
      }),
    ).toBe('unresolved');

    expect(
      isContinuationSubmitBlocked(
        {
          idempotencyKey: 'idem-2',
          mode: 'resume',
          targetBackend: 'codex',
          status: 'unresolved',
          error: 'timeout',
          createdAtIso: '2026-12-26T00:00:00.000Z',
        },
        'idem-2',
      ),
    ).toBeNull();

    // Failed run with partial streamed text must preserve both partial output and error.
    expect(
      computeFinalContinuationTurnText({
        previousText: 'waiting',
        streamedBody: 'partial answer',
        status: 'failed',
        error: 'transport closed',
      }),
    ).toBe('partial answer\n\ntransport closed');

    expect(
      computeFinalContinuationTurnText({
        previousText: 'waiting',
        streamedBody: '',
        status: 'failed',
        error: 'boom',
      }),
    ).toBe('waiting\n\nboom');

    expect(
      computeFinalContinuationTurnText({
        previousText: 'waiting',
        streamedBody: 'done text',
        status: 'completed',
      }),
    ).toBe('done text');

    expect(
      computeFinalContinuationTurnText({
        previousText: 'waiting',
        streamedBody: '',
        status: 'cancelled',
      }),
    ).toBe('已取消本次续聊运行。');

    const ctx = buildExternalContinuationRunContext({
      session: makeSession({ external_id: 'thr-ctx' }),
      plan: {
        mode: 'resume',
        bidirectional: true,
        source: 'codex',
        target_backend: 'codex',
        reason: 'Native resume',
      },
      projectDir: 'F:/github/dcc-cua',
      gitBranch: 'main',
    });
    expect(ctx.origin_source).toBe('desktop');
    expect(ctx.attrs).toMatchObject({
      continuation_kind: 'external_continuation',
      continuation_mode: 'resume',
      external_session_id: 'thr-ctx',
    });

    // Cover optional receipt badges
    expect(
      formatResumeReceiptBadges({
        provider: 'codex-app-server',
        effort: 'high',
        sandbox: 'workspace-write',
        approval_policy: 'on-request',
        thread_id: 'thr-1',
        turn_id: 'turn-1',
      }),
    ).toEqual([
      'provider=codex-app-server',
      'effort=high',
      'sandbox=workspace-write',
      'approval=on-request',
      'thread=thr-1',
      'turn=turn-1',
    ]);
  });

  it('downgrades detached recovering attempts on unmount and reuses assistant turns by runId', () => {
    const recovering = {
      idempotencyKey: 'idem-unmount',
      mode: 'resume' as const,
      targetBackend: 'codex',
      cuemeshSessionId: 'cm-1',
      runId: 'run-42',
      status: 'recovering' as const,
      error: 'Continuation accepted; streaming run status.',
      createdAtIso: '2026-12-26T00:00:00.000Z',
    };

    const downgraded = downgradeDetachedRecoveringAttempt(recovering, 'run-42');
    expect(downgraded).toMatchObject({
      idempotencyKey: 'idem-unmount',
      runId: 'run-42',
      status: 'unresolved',
    });
    expect(downgraded?.error).toContain('视图切换中断');
    expect(isContinuationSubmitBlocked(downgraded ?? undefined, 'idem-unmount')).toBeNull();
    expect(downgraded && isContinuationSubmitBlocked(downgraded)).toBe('unresolved');

    // Mismatched runId or already-unresolved attempts must not be rewritten.
    expect(downgradeDetachedRecoveringAttempt(recovering, 'run-other')).toBeNull();
    expect(
      downgradeDetachedRecoveringAttempt({ ...recovering, status: 'unresolved' }, 'run-42'),
    ).toBeNull();
    expect(downgradeDetachedRecoveringAttempt(undefined, 'run-42')).toBeNull();

    // Preserve meaningful non-placeholder error text.
    const preservedErr = downgradeDetachedRecoveringAttempt(
      { ...recovering, error: 'Custom diagnostic' },
      'run-42',
    );
    expect(preservedErr?.error).toBe('Custom diagnostic');

    // Match existing assistant turns across canonical ID, legacy recovery ID, and runId field.
    const turns = [
      {
        id: 'u-run-42',
        role: 'user' as const,
        text: 'hello',
        timestamp: '2026-12-26T00:00:00.000Z',
        mode: 'resume' as const,
        targetBackend: 'codex',
        runId: 'run-42',
      },
      {
        id: 'a-run-42',
        role: 'assistant' as const,
        text: 'streaming...',
        timestamp: '2026-12-26T00:00:01.000Z',
        mode: 'resume' as const,
        targetBackend: 'codex',
        runId: 'run-42',
        status: 'streaming' as const,
      },
      {
        id: 'a-recover-run-99',
        role: 'assistant' as const,
        text: 'reattached',
        timestamp: '2026-12-26T00:00:02.000Z',
        mode: 'resume' as const,
        targetBackend: 'codex',
        status: 'streaming' as const,
      },
    ];
    expect(findAssistantTurnForRun(turns, 'run-42')?.id).toBe('a-run-42');
    expect(findAssistantTurnForRun(turns, 'run-99')?.id).toBe('a-recover-run-99');
    expect(findAssistantTurnForRun(turns, 'missing')).toBeUndefined();
    expect(findAssistantTurnForRun(turns, '')).toBeUndefined();
  });

  it('guards stale recovery writes, preserves retry run metadata on 401, and binds retry prompt to idempotency key', async () => {
    const attemptA: UncertainContinuationAttempt = {
      idempotencyKey: 'idem-A',
      mode: 'resume',
      targetBackend: 'codex',
      agentId: 'codex-1',
      cuemeshSessionId: 'cm-session-A',
      runId: 'run-A',
      status: 'unresolved',
      error: 'stream dropped',
      createdAtIso: '2026-12-26T00:00:00.000Z',
    };
    const attemptB: UncertainContinuationAttempt = {
      idempotencyKey: 'idem-B',
      mode: 'resume',
      targetBackend: 'codex',
      cuemeshSessionId: 'cm-session-B',
      runId: 'run-B',
      status: 'recovering',
      error: 'in flight',
      createdAtIso: '2026-12-26T00:05:00.000Z',
    };

    // Ownership guard rejects dismissed or replaced attempts (including in-flight B without runId).
    expect(isSameContinuationAttempt(attemptA, attemptA)).toBe(true);
    expect(isSameContinuationAttempt(undefined, attemptA)).toBe(false);
    expect(isSameContinuationAttempt(attemptB, attemptA)).toBe(false);
    expect(
      isSameContinuationAttempt(
        { ...attemptB, runId: undefined, cuemeshSessionId: undefined },
        attemptA,
      ),
    ).toBe(false);

    // Late getRun settlement (resolve and reject) must not overwrite or clear successor attempt B.
    let current: UncertainContinuationAttempt | undefined = attemptA;
    let resolveRunA!: (run: { id: string; status: string }) => void;
    let ownedRunCalls = 0;
    let ownedErrCalls = 0;
    const recoveryResolve = recoverContinuationIfOwned({
      attempt: attemptA,
      getCurrentAttempt: () => current,
      setRecovering: (next) => {
        current = next;
      },
      getRun: () =>
        new Promise<{ id: string; status: string }>((resolve) => {
          resolveRunA = resolve;
        }),
      onOwnedRun: () => {
        ownedRunCalls += 1;
      },
      onOwnedError: () => {
        ownedErrCalls += 1;
      },
    });
    expect(current?.status).toBe('recovering');
    current = attemptB;
    resolveRunA({ id: 'run-A', status: 'completed' });
    expect(await recoveryResolve).toBe(false);
    expect(current).toEqual(attemptB);
    expect(ownedRunCalls).toBe(0);
    expect(ownedErrCalls).toBe(0);

    current = attemptA;
    let rejectRunA!: (err: unknown) => void;
    const recoveryReject = recoverContinuationIfOwned({
      attempt: attemptA,
      getCurrentAttempt: () => current,
      setRecovering: (next) => {
        current = next;
      },
      getRun: () =>
        new Promise<{ id: string; status: string }>((_resolve, reject) => {
          rejectRunA = reject;
        }),
      onOwnedRun: () => {
        ownedRunCalls += 1;
      },
      onOwnedError: () => {
        ownedErrCalls += 1;
      },
    });
    current = attemptB;
    rejectRunA(new Error('network error'));
    expect(await recoveryReject).toBe(false);
    expect(current).toEqual(attemptB);
    expect(ownedErrCalls).toBe(0);

    // Same-key retry preserves runId, cuemeshSessionId, and createdAtIso.
    const retryBase = buildContinuationAttemptBase({
      idempotencyKey: 'idem-A',
      mode: 'resume',
      targetBackend: 'codex',
      agentId: 'codex-1',
      existingAttempt: attemptA,
      isIdempotencyRetry: true,
      nowIso: '2026-12-26T00:10:00.000Z',
    });
    expect(retryBase).toMatchObject({
      idempotencyKey: 'idem-A',
      cuemeshSessionId: 'cm-session-A',
      runId: 'run-A',
      createdAtIso: '2026-12-26T00:00:00.000Z',
    });

    // Fresh submit must not inherit previous run metadata.
    const freshBase = buildContinuationAttemptBase({
      idempotencyKey: 'idem-new',
      mode: 'resume',
      targetBackend: 'codex',
      existingAttempt: attemptA,
      isIdempotencyRetry: false,
      nowIso: '2026-12-26T00:10:00.000Z',
    });
    expect(freshBase.runId).toBeUndefined();
    expect(freshBase.cuemeshSessionId).toBeUndefined();
    expect(freshBase.createdAtIso).toBe('2026-12-26T00:10:00.000Z');

    // Deterministic HTTP 401 rejection on same-key retry preserves unresolved attempt and metadata.
    const retryRejected = resolveFailedContinuationAttempt({
      attemptBase: retryBase,
      isIdempotencyRetry: true,
      errorMessage: 'CueMesh HTTP 401: unauthorized',
      isUncertain: false,
    });
    expect(retryRejected.clearPendingPrompt).toBe(false);
    expect(retryRejected.nextAttempt).toMatchObject({
      idempotencyKey: 'idem-A',
      cuemeshSessionId: 'cm-session-A',
      runId: 'run-A',
      status: 'unresolved',
      error: 'CueMesh HTTP 401: unauthorized',
      createdAtIso: '2026-12-26T00:00:00.000Z',
    });

    // Deterministic rejection on a first submit clears temporary state.
    const firstRejected = resolveFailedContinuationAttempt({
      attemptBase: freshBase,
      isIdempotencyRetry: false,
      errorMessage: 'CueMesh HTTP 401: unauthorized',
      isUncertain: false,
    });
    expect(firstRejected).toEqual({
      nextAttempt: undefined,
      clearPendingPrompt: true,
    });

    // Original prompt lookup refuses missing or mismatched idempotency keys (no draft fallback).
    expect(
      getPendingRetryPrompt({ idempotencyKey: 'idem-A', prompt: 'original prompt' }, 'idem-A'),
    ).toBe('original prompt');
    expect(
      getPendingRetryPrompt({ idempotencyKey: 'idem-A', prompt: 'original prompt' }, 'idem-B'),
    ).toBeUndefined();
    expect(getPendingRetryPrompt(undefined, 'idem-A')).toBeUndefined();
  });
});
