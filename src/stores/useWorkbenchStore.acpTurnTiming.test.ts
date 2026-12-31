import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cuemeshClient, type CueMeshPromptEvent } from '../api/cuemeshClient';
import { classifyTurnFailure } from '../lib/threadLifecycle';
import { publishedCatalog as catalog } from './modelCatalog.fixture';
import { policyOnlyFetch } from './sessionPolicy.fixture';
import { useWorkbenchStore } from './useWorkbenchStore';

const initialState = useWorkbenchStore.getState();
const startedAtMs = Date.parse('2026-12-24T10:00:00.000Z');
const approvalRequestedAtMs = startedAtMs + 215_000;
const failedAtMs = startedAtMs + 300_000;

function event(
  seq: number,
  event_type: string,
  created_at: string | undefined,
  data: CueMeshPromptEvent['data'] = {},
): CueMeshPromptEvent {
  return {
    seq: seq + 1, event_type, created_at, session_id: 'ses_timing_1',
    data: { run_id: 'run_timing_1', ...data },
  };
}

function classifyAsWorkbenchDoes() {
  const state = useWorkbenchStore.getState();
  const turn = state.threads[0].turns[0];
  return classifyTurnFailure(turn.errorText || '', {
    startedAtMs: turn.startedAtMs,
    lastProgressAtMs: turn.lastProgressAtMs,
    approvalRequestedAtMs: turn.approvalRequestedAtMs,
    approvalExpiresAtMs: turn.approvalExpiresAtMs,
    nowMs: turn.failedAtMs ?? turn.lastProgressAtMs,
    cancelled: (turn.errorText || '').toLowerCase().includes('cancelled')
      || (turn.errorText || '').toLowerCase().includes('canceled'),
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(failedAtMs);
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() });
  vi.stubGlobal('fetch', vi.fn(policyOnlyFetch));
  vi.spyOn(cuemeshClient, 'postTraceLog').mockResolvedValue(undefined);
  vi.spyOn(cuemeshClient, 'startSessionRun').mockResolvedValue({
    id: 'run_timing_1',
    session_id: 'ses_timing_1',
    status: 'running',
  });
});

afterEach(() => {
  useWorkbenchStore.setState(initialState, true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function prepareStore() {
  useWorkbenchStore.setState({
    activeThreadId: 'ses_timing_1',
    activeAgentId: 'lead',
    leadAgentId: 'lead',
    threads: [{
      id: 'ses_timing_1',
      cuemeshSessionId: 'ses_timing_1',
      title: 'timing',
      agentId: 'lead',
      updatedAt: '',
      running: false,
      eventCursor: 0,
      turns: [],
    }],
    modelCatalog: catalog('default-model'),
    composerText: 'check approval timing',
    runtimeConfig: {
      backend: 'claude-code',
      agentName: 'Lead',
      cuemeshUrl: '',
      dccMcpGatewayUrl: '',
      customDccEndpoints: [],
      independentMcpServers: [],
      autoScanLocalPorts: false,
    },
    refreshActiveLanes: vi.fn(),
    showToast: vi.fn(),
  });
}

describe('useWorkbenchStore ACP turn timing', () => {
  it('projects a definitive rejection without retaining the provider payload or retrying', async () => {
    prepareStore();
    const error = 'unexpected status 400 invalid_request_error · synthetic.asset --private-input';
    vi.spyOn(cuemeshClient, 'watchSessionRun').mockImplementation(async ({ onEvents }) => {
      const time = new Date(failedAtMs).toISOString();
      onEvents([
        event(0, 'prompt.started', new Date(startedAtMs).toISOString()),
        event(1, 'prompt.provider_failed', time, { error }),
        event(2, 'prompt.failed', time, { error }),
      ], 3);
      return { id: 'run_timing_1', session_id: 'ses_timing_1', status: 'failed', error };
    });
    await useWorkbenchStore.getState().sendPrompt();
    expect(classifyAsWorkbenchDoes()).toMatchObject({
      kind: 'generic', rawDetail: 'HTTP 400 (invalid_request_error)',
      canRetry: true, suggestFreshStart: true,
    });
    expect(JSON.stringify(useWorkbenchStore.getState().threads)).not.toMatch(/synthetic\.asset|private-input/);
    expect(cuemeshClient.startSessionRun).toHaveBeenCalledOnce();
    expect(cuemeshClient.watchSessionRun).toHaveBeenCalledOnce();
  });

  it('keeps an expired sign-in distinct from an idle timeout and does not replay the admitted run', async () => {
    prepareStore();
    const error = 'Failed to authenticate: OAuth session expired and could not be refreshed';
    const failed = new Date(failedAtMs).toISOString();
    vi.spyOn(cuemeshClient, 'watchSessionRun').mockImplementation(async ({ onEvents }) => {
      onEvents([
        event(0, 'prompt.started', new Date(startedAtMs).toISOString()),
        event(1, 'prompt.provider_failed', failed, { error }),
        event(2, 'prompt.failed', failed, { error }),
      ], 3);
      return { id: 'run_timing_1', session_id: 'ses_timing_1', status: 'failed', error };
    });

    await useWorkbenchStore.getState().sendPrompt();
    expect(classifyAsWorkbenchDoes()).toMatchObject({
      kind: 'auth', titleKey: 'chat.failure.authTitle', hintKey: 'chat.failure.authHint', rawDetail: '',
    });
    expect(cuemeshClient.startSessionRun).toHaveBeenCalledOnce();
    expect(cuemeshClient.watchSessionRun).toHaveBeenCalledOnce();
    expect(useWorkbenchStore.getState().queuedPrompts).toHaveLength(0);
  });

  it('ignores unowned or cross-session timing even with a newer event position', async () => {
    prepareStore();
    const started = new Date(startedAtMs).toISOString();
    const late = new Date(approvalRequestedAtMs).toISOString();
    vi.spyOn(cuemeshClient, 'watchSessionRun').mockImplementation(async ({ onEvents }) => {
      onEvents([
        event(0, 'prompt.started', started),
        event(1, 'prompt.started', late, { run_id: 'another-run' }),
        { ...event(2, 'prompt.started', late), session_id: 'another-session' },
        { ...event(3, 'prompt.approval.requested', late), data: {} },
      ], 4);
      return { id: 'run_timing_1', session_id: 'ses_timing_1', status: 'failed', error: 'Stopped' };
    });
    await useWorkbenchStore.getState().sendPrompt('check event ownership');
    const turn = useWorkbenchStore.getState().threads[0].turns[0];
    expect(turn.startedAtMs).toBe(startedAtMs);
    expect(turn.lastProgressAtMs).toBe(startedAtMs);
    expect(turn.approvalRequestedAtMs).toBeUndefined();
  });

  it('records epoch timestamps and classifies an approval wait interrupted at the ACP boundary', async () => {
    prepareStore();
    const approvalIso = new Date(approvalRequestedAtMs).toISOString();
    const events = [
      event(0, 'prompt.started', new Date(startedAtMs).toISOString()),
      event(1, 'prompt.approval.requested', approvalIso, { expires_at: new Date(approvalRequestedAtMs + 300_000).toISOString() }),
    ];
    vi.spyOn(cuemeshClient, 'watchSessionRun').mockImplementation(async ({ onEvents }) => {
      onEvents(events, 2);
      return {
        id: 'run_timing_1',
        session_id: 'ses_timing_1',
        status: 'failed',
        error: 'needs_reconciliation: external prompt outcome unconfirmed; inspect before continuing',
      };
    });

    await useWorkbenchStore.getState().sendPrompt('check approval timing');

    const turn = useWorkbenchStore.getState().threads[0].turns[0];
    expect(turn.startedAtMs).toBe(startedAtMs);
    expect(turn.lastProgressAtMs).toBe(approvalRequestedAtMs);
    expect(turn.approvalRequestedAtMs).toBe(approvalRequestedAtMs);
    expect(turn.approvalExpiresAtMs).toBe(approvalRequestedAtMs + 300_000);
    expect(turn.failedAtMs).toBe(failedAtMs);
    expect(classifyAsWorkbenchDoes().titleKey).toBe('chat.failure.approvalTimeoutTitle');
  });

  it('classifies idle silence with real epoch timestamps from server events', async () => {
    prepareStore();
    const lastProgressAtMs = startedAtMs + 10_000;
    const idleFailedAtMs = lastProgressAtMs + 300_000;
    vi.setSystemTime(idleFailedAtMs);
    const events = [
      event(0, 'prompt.started', new Date(startedAtMs).toISOString()),
      event(1, 'prompt.delta', new Date(lastProgressAtMs).toISOString(), { delta: 'starting' }),
    ];
    vi.spyOn(cuemeshClient, 'watchSessionRun').mockImplementation(async ({ onEvents }) => {
      onEvents(events, 2);
      return {
        id: 'run_timing_1',
        session_id: 'ses_timing_1',
        status: 'failed',
        error: 'CueMesh prompt timed out',
      };
    });

    await useWorkbenchStore.getState().sendPrompt('check idle timing');

    const turn = useWorkbenchStore.getState().threads[0].turns[0];
    expect(turn.startedAtMs).toBe(startedAtMs);
    expect(turn.lastProgressAtMs).toBe(lastProgressAtMs);
    expect(turn.failedAtMs).toBe(idleFailedAtMs);
    expect(classifyAsWorkbenchDoes().titleKey).toBe('chat.failure.idleTimeoutTitle');
  });

  it('resets stale approval state on a new prompt.started and falls back to client receipt time', async () => {
    prepareStore();
    const events = [
      event(0, 'prompt.approval.requested', undefined, {}),
      event(1, 'prompt.started', undefined),
      event(2, 'prompt.delta', undefined, { delta: 'hello' }),
    ];
    vi.spyOn(cuemeshClient, 'watchSessionRun').mockImplementation(async ({ onEvents }) => {
      onEvents(events, 3);
      return {
        id: 'run_timing_1',
        session_id: 'ses_timing_1',
        status: 'failed',
        error: 'needs_reconciliation: external prompt outcome unconfirmed; inspect before continuing',
      };
    });

    await useWorkbenchStore.getState().sendPrompt('check fallback timing');

    const turn = useWorkbenchStore.getState().threads[0].turns[0];
    expect(turn.startedAtMs).toBe(failedAtMs);
    expect(turn.lastProgressAtMs).toBe(failedAtMs);
    expect(turn.approvalRequestedAtMs).toBeUndefined();
    expect(turn.approvalExpiresAtMs).toBeUndefined();
    expect(classifyAsWorkbenchDoes().kind).toBe('reconciliation');
  });
});
