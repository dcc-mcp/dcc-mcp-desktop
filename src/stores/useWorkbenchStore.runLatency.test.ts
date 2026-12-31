import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cuemeshClient as client, type CueMeshPromptEvent, type CueMeshRunRecord } from '../api/cuemeshClient';
import { clearTelemetryLogs, getTelemetryLogs, getTelemetrySpans } from '../lib/telemetryLogger';
import { publishedCatalog } from './modelCatalog.fixture';
import { policyOnlyFetch } from './sessionPolicy.fixture';
import { useWorkbenchStore as store } from './useWorkbenchStore';

vi.mock('../api/workbenchCommands', async load => ({
  ...await load<typeof import('../api/workbenchCommands')>(),
  discoverLiveDccs: vi.fn(async () => []),
  emitBuddyEvent: vi.fn(async () => true),
}));

const get = store.getState;
const initial = get();
const run = { id: 'run_lat_1', session_id: 'ses_lat_1', status: 'running' };
const turn = () => get().threads[0].turns[0];

function event(
  seq: number,
  event_type: string,
  createdAtMs: number,
  data: CueMeshPromptEvent['data'] = {},
): CueMeshPromptEvent {
  return {
    id: `ev_${seq}`,
    seq,
    session_id: run.session_id,
    created_at: new Date(createdAtMs).toISOString(),
    event_type,
    data: { attempt: 1, run_id: run.id, ...data },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.parse('2026-12-28T10:00:00.000Z'));
  clearTelemetryLogs();
  vi.stubGlobal('fetch', vi.fn(policyOnlyFetch));
  vi.spyOn(client, 'postTraceLog').mockResolvedValue(undefined);
  vi.spyOn(client, 'isCurrentModelCatalog').mockReturnValue(true);
  vi.spyOn(client, 'startSessionRun').mockResolvedValue(run);
  store.setState({
    activeThreadId: run.session_id,
    activeAgentId: 'lead',
    leadAgentId: 'lead',
    threads: [{
      id: run.session_id,
      cuemeshSessionId: run.session_id,
      title: 'latency',
      agentId: 'lead',
      turns: [],
      running: false,
      eventCursor: 0,
      updatedAt: '',
    }],
    modelCatalog: publishedCatalog(),
    instances: [],
    autoFollowDccViewport: false,
    refreshActiveLanes: vi.fn(),
    refreshLiveDccsAndFiles: vi.fn(),
    refreshSceneOutliner: vi.fn(),
    refreshRuntimeConfig: vi.fn(),
    refreshTraceLogs: vi.fn(),
    showToast: vi.fn(),
  });
});

afterEach(() => {
  store.setState(initial, true);
  clearTelemetryLogs();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('useWorkbenchStore run latency and pre-delta state', () => {
  it('reports a rejected model with its public code without copying provider text to the trace', async () => {
    vi.mocked(client.startSessionRun).mockRejectedValueOnce(
      new Error('HTTP 400 model_not_found: PRIVATE_COMMAND --input private-file.txt'),
    );
    await get().sendPrompt('PRIVATE_USER_REQUEST');
    const spans = getTelemetrySpans();
    const trace = JSON.stringify([spans, getTelemetryLogs()]);
    expect(trace).not.toMatch(/PRIVATE_COMMAND|private-file\.txt|PRIVATE_USER_REQUEST/);
    expect(spans.find(s => s.name === 'conversation.turn')).toMatchObject({
      status: 'error', meta: { error: 'model_rejected', detail: 'HTTP 400 (model_not_found)' },
    });
  });

  it('tracks pre-delta stages, retains promoted public summaries, and emits redacted prompt.latency telemetry', async () => {
    const t0 = Date.now();
    let finish!: (receipt: CueMeshRunRecord) => void;
    const result = new Promise<CueMeshRunRecord>(resolve => { finish = resolve; });
    const watch = vi.spyOn(client, 'watchSessionRun').mockReturnValue(result);

    const sending = get().sendPrompt('PRIVATE_USER_REQUEST_DO_NOT_LOG');
    await vi.advanceTimersByTimeAsync(0);
    expect(watch).toHaveBeenCalledOnce();
    const { onEvents } = watch.mock.calls[0][0];

    // After admission, before first delta or tool start.
    expect(turn().runStage).toBe('awaiting_output');

    onEvents([
      event(1, 'prompt.started', t0 + 914),
      event(2, 'prompt.options.accepted', t0 + 959),
    ], 2);
    expect(turn().runStage).toBe('awaiting_output');

    // First non-empty delta arrives 8.790 s after options acceptance.
    await vi.advanceTimersByTimeAsync(9749);
    onEvents([
      event(3, 'prompt.delta', t0 + 9749, { delta: 'Checking scene hierarchy...' }),
    ], 3);
    expect(turn().runStage).toBe('active');
    expect(turn().replyMarkdown).toBe('Checking scene hierarchy...');

    // Promote clears replyMarkdown but preserves lastProgressSummary for quiet intervals.
    onEvents([
      event(4, 'prompt.reply.promote_to_thought', t0 + 12000),
    ], 4);
    expect(turn().replyMarkdown).toBe('');
    expect(turn().lastProgressSummary).toBe('Checking scene hierarchy...');

    // Complete run clears transient pre-delta stage and summary.
    finish({ ...run, status: 'completed', output: 'Done inspecting.' });
    await sending;
    expect(turn().runStage).toBeUndefined();
    expect(turn().lastProgressSummary).toBeUndefined();

    const spans = getTelemetrySpans();
    const turnSpan = spans.find(s => s.name === 'conversation.turn');
    expect(turnSpan).toBeDefined();
    expect(turnSpan?.ttftMs).toBeGreaterThanOrEqual(9000);

    const entry = getTelemetryLogs({ search: 'prompt.latency' }).find(e => e.action === 'prompt.latency');
    expect(entry).toBeDefined();
    expect(entry?.meta?.optionsAcceptedToFirstDeltaMs).toBe(8790);
    expect(entry?.meta?.isFollowUp).toBe(false);
    expect(JSON.stringify(entry)).not.toContain('PRIVATE_USER_REQUEST_DO_NOT_LOG');
    expect(JSON.stringify(entry)).not.toContain('Checking scene hierarchy');
  });
});
