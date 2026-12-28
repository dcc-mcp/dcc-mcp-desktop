import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cuemeshClient as client, type CueMeshPromptEvent, type CueMeshRunRecord } from '../api/cuemeshClient';
import { publishedCatalog } from './modelCatalog.fixture';
import { policyOnlyFetch } from './sessionPolicy.fixture';
import { parsePersistedMessagesToTurns, useWorkbenchStore as store } from './useWorkbenchStore';

vi.mock('../api/workbenchCommands', async load => ({
  ...await load<typeof import('../api/workbenchCommands')>(),
  discoverLiveDccs: vi.fn(async () => []),
  emitBuddyEvent: vi.fn(async () => true),
}));

const get = store.getState;
const initial = get();
const run = { id: 'run_review', session_id: 'review', status: 'running' };
const turn = () => get().threads[0].turns[0];
const step = (id: string) => turn().steps.find(item => item.id === 'tool_' + id);

function event(seq: number, event_type: string, data: CueMeshPromptEvent['data'] & Record<string, unknown>): CueMeshPromptEvent {
  return {
    id: 'event-' + seq, seq, session_id: run.session_id, event_type,
    data: { attempt: 1, run_id: run.id, ...data },
  };
}

// Keep the watcher open so assertions observe intermediate states outside the store's error handler.
async function startStream() {
  let finish!: (receipt: CueMeshRunRecord) => void;
  const result = new Promise<CueMeshRunRecord>(resolve => { finish = resolve; });
  const watch = vi.spyOn(client, 'watchSessionRun').mockReturnValue(result);
  const sending = get().sendPrompt('Review the changes');
  await vi.advanceTimersByTimeAsync(0);
  expect(watch).toHaveBeenCalledOnce();
  return {
    ...watch.mock.calls[0][0],
    async complete(status = 'completed') {
      finish({ ...run, status });
      await sending;
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', vi.fn(policyOnlyFetch));
  vi.spyOn(client, 'postTraceLog').mockResolvedValue(undefined);
  vi.spyOn(client, 'startSessionRun').mockResolvedValue(run);
  store.setState({
    activeThreadId: run.session_id, activeAgentId: 'lead', leadAgentId: 'lead',
    threads: [run.session_id, 'other'].map(id => ({
      id, cuemeshSessionId: id, title: id, agentId: 'lead', turns: [], running: false, eventCursor: 0, updatedAt: '',
    })),
    modelCatalog: publishedCatalog(), instances: [], autoFollowDccViewport: false,
    refreshActiveLanes: vi.fn(), refreshLiveDccsAndFiles: vi.fn(), refreshSceneOutliner: vi.fn(),
    refreshRuntimeConfig: vi.fn(), refreshTraceLogs: vi.fn(), showToast: vi.fn(),
  });
});

afterEach(() => {
  store.setState(initial, true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('streamed image and file results', () => {
  it('updates one image card through progress and completion, preserving the requested aspect ratio', async () => {
    const stream = await startStream();
    const tool = { tool_id: 'concept', tool_name: 'generate_image' };
    stream.onEvents([event(1, 'prompt.tool.started', {
      ...tool, title: 'Sketch', prompt: 'A wheel', model: 'draft', progress_pct: 5, dcc_app: 'blender',
    })], 1);
    expect(step('concept')).toMatchObject({
      toolKind: 'image_gen', status: 'running',
      generatedImage: { prompt: 'A wheel', status: 'generating', model: 'draft', progressPct: 5, targetDcc: 'blender' },
    });

    stream.onEvents([event(2, 'prompt.tool.updated', {
      ...tool, generated_image: {
        prompt: ' A wheel ', model: 'detail', aspect_ratio: '3:2', target_dcc: 'blender',
        stage_label: 'Refining', progress_pct: 60,
      },
    })], 2);
    expect(step('concept').generatedImage).toMatchObject({
      prompt: 'A wheel', model: 'detail', progressPct: 60, stageLabel: 'Refining', aspectRatio: '3:2',
    });

    const url = '/artifacts/review/wheel.png';
    stream.onEvents([event(3, 'prompt.tool.completed', {
      tool_id: 'concept', generated_image: {
        prompt: 'Alloy wheel', model: 'final', stageLabel: 'Published', imageUrl: url,
        width: 900, height: 600, targetDcc: 'blender',
      },
    })], 3);
    expect(turn().streaming).toBe(true);
    expect(turn().steps.filter(item => item.generatedImage)).toHaveLength(1);
    expect(step('concept')).toMatchObject({
      status: 'done', generatedImage: {
        prompt: 'Alloy wheel', status: 'done', progressPct: 100, model: 'final', stageLabel: 'Published',
        aspectRatio: '3:2', imageUrl: url, width: 900, height: 600, targetDcc: 'blender',
      },
    });
    await stream.complete();
    expect(turn().streaming).toBe(false);
    expect(step('concept').generatedImage.imageUrl).toBe(url);
  });

  it('retains the last reported progress on cancellation and accepts a separate completion without a start', async () => {
    const stream = await startStream();
    stream.onEvents([
      event(1, 'prompt.tool.started', { tool_id: 'draft', title: 'Draft', generated_image: {
        progressPct: 38, stageLabel: 'Sampling', aspectRatio: '1:1', targetDcc: 'houdini',
      } }),
      event(2, 'prompt.tool.cancelled', { tool_id: 'draft' }),
      event(3, 'prompt.tool.completed', {
        tool_id: 'final', tool_name: 'image_gen',
        generated_image: { image_url: '/artifacts/result.png', stage_label: 'Ready', target_dcc: 'houdini' },
      }),
    ], 3);
    await stream.complete();
    expect(step('draft')).toMatchObject({
      status: 'failed', cancelled: true, generatedImage: {
        prompt: 'Draft', status: 'failed', progressPct: 38, aspectRatio: '1:1', stageLabel: 'Sampling', targetDcc: 'houdini',
      },
    });
    expect(step('final')).toMatchObject({
      status: 'done', generatedImage: { imageUrl: '/artifacts/result.png', stageLabel: 'Ready', targetDcc: 'houdini' },
    });
  });

  it('uses edit locations only for writes and replaces provisional counts with the final file receipt', async () => {
    const stream = await startStream();
    const path = 'src\\scene.py';
    stream.onEvents([
      event(1, 'prompt.tool.started', { tool_id: 'read', tool_name: 'read_file', path }),
      event(2, 'prompt.tool.started', { tool_id: 'edit', tool_name: 'apply_patch', locations: [{ path }], added: 4, removed: -1 }),
      event(3, 'prompt.tool.updated', { tool_id: 'edit', title: 'Checking syntax' }),
    ], 3);
    expect(step('read').file).toBeUndefined();
    expect(step('edit')).toMatchObject({
      status: 'running', text: 'Checking syntax', toolName: 'apply_patch',
      file: { id: path, name: 'scene.py', path, added: 4, removed: 0 },
    });
    stream.onEvents([
      event(4, 'prompt.tool.completed', { tool_id: 'edit', file: {
        id: 'patch-4', path, name: 'Scene', tag: 'M+', added: 7, removed: 2,
      } }),
      event(5, 'prompt.tool.started', { tool_id: 'save', tool_name: 'save', file: {
        id: 'report', path: 'notes.md', name: 'Review', tag: 'M+', added: 2,
      } }),
      event(6, 'prompt.tool.updated', { tool_id: 'save', status: 'completed' }),
    ], 6);
    await stream.complete();
    expect(step('edit')).toMatchObject({
      status: 'done', file: { id: 'patch-4', name: 'Scene', tag: 'M+', path, added: 7, removed: 2 },
    });
    expect(step('save')).toMatchObject({ status: 'done', file: { id: 'report', name: 'Review', path: 'notes.md', added: 2 } });
    expect(get().refreshLiveDccsAndFiles).toHaveBeenCalledOnce();
  });
});

describe('stream ownership and recovery', () => {
  it.each(['replacement', 'promoted'])('clears old pictures on a %s reply even across pages', async mode => {
    const stream = await startStream();
    const message = { id: 'first', session_id: run.session_id, run_id: run.id, role: 'assistant', content: 'Draft' };
    stream.onEvents([event(1, 'message.created', { role: 'assistant', message_id: message.id })], 1, [{
      ...message, images: [{ id: 'old', name: 'old.png', mimeType: 'image/png', data: 'iVBORw0KGgo=' }],
    }]);
    expect(turn().replyPictures).toHaveLength(1);
    stream.onEvents([event(2, 'prompt.thought.delta', { delta: 'Private' })], 2);
    expect(turn().replyPictures).toHaveLength(1);
    if (mode === 'promoted') stream.onEvents([event(3, 'prompt.reply.promote_to_thought', {})], 3);
    else stream.onEvents([event(3, 'message.created', { role: 'assistant', message_id: 'second' })], 3,
      [{ ...message, id: 'second', content: 'Final' }]);
    await stream.complete();
    expect(turn().replyMarkdown).toBe(mode === 'promoted' ? '' : 'Final');
    expect(turn().replyPictures).toBeUndefined();
  });

  it('does not publish private provider fields or revive a tool and approval from a prior attempt', async () => {
    const stream = await startStream();
    const tool = { tool_id: 'inspect', tool_transport: 'mcp', status: 'running', title: 'Inspect' } as const;
    stream.onEvents([event(1, 'prompt.tool.started', { ...tool, thought: 'private reasoning' })], 1);
    const active = JSON.stringify(get().activeBuddyDispatches);
    stream.onEvents([event(2, 'prompt.started', { attempt: 2 }),
      event(3, 'prompt.tool.updated', tool),
      event(4, 'prompt.approval.requested', { approval_id: 'old', title: 'Old' })], 4);
    const dispatches = get().activeBuddyDispatches;
    const approvals = get().pendingApprovalsBySession.review ?? [];
    await stream.complete();
    expect(active).not.toContain('private reasoning');
    expect(dispatches).toEqual({});
    expect(approvals).toEqual([]);
  });

  it('clears the previous attempt and ignores late file updates without changing the current reply', async () => {
    const stream = await startStream();
    const first = event(3, 'prompt.tool.started', { tool_id: 'old', tool_name: 'write_file', file_path: 'old.py' });
    stream.onEvents([
      event(1, 'prompt.started', {}),
      event(2, 'prompt.options.accepted', { agent_request_id: 'old_request' }),
      first,
      event(4, 'message.created', { role: 'assistant', message_id: 'draft' }),
    ], 4, [{
      id: 'draft', session_id: run.session_id, run_id: run.id, role: 'assistant', content: 'Draft',
      images: [{ id: 'old_art', name: 'old.png', mimeType: 'image/png', data: 'iVBORw0KGgo=' }],
    }]);
    const originalId = turn().id;
    expect(turn()).toMatchObject({ agentRequestId: 'old_request', replyPictures: [{ id: 'old_art' }] });
    expect(step('old').file.path).toBe('old.py');

    stream.onEvents([event(5, 'prompt.delta', { attempt: 2, delta: 'Revised' })], 5);
    stream.onEvents([first, event(6, 'prompt.tool.failed', { tool_id: 'old', title: 'Stale result' })], 6);
    expect(turn().agentRequestId).toBeUndefined();
    expect(turn().replyPictures).toBeUndefined();
    expect(step('old')).toBeUndefined();
    expect(turn().replySource).toMatchObject({ attempt: 2, event: { seq: 5 } });
    await stream.complete();
    expect(get().threads[0].turns).toMatchObject([{ id: originalId, replyMarkdown: 'Revised', streaming: false }]);
  });

  it('keeps approval and tool activity on the originating run when another conversation is selected', async () => {
    const stream = await startStream();
    const tool = { tool_id: 'inspect', tool_name: 'inspect_mesh', tool_transport: 'mcp', dcc_app: 'blender' } as const;
    stream.onEvents([
      event(1, 'prompt.tool.started', {
        ...tool, status: 'running', title: 'Inspect mesh', progress: 0.2, focus_x: -0.2, focus_y: 1.1,
        look_at_x: 0.3, look_at_y: 0.6, modifier: ' Bevel ', subd_level: 2, wireframe: true, click_ray: false,
      }),
      event(2, 'prompt.approval.requested', {
        approval_id: 'confirm', call_id: 'inspect', title: 'Inspect mesh',
        options: [{ id: 'once', label: 'Allow once' }], expires_at: '2026-01-01T12:01:00Z',
      }),
    ], 2);
    expect(get().pendingApprovalsBySession.review).toMatchObject([{
      approval_id: 'confirm', run_id: run.id, session_id: 'review', call_id: 'inspect', options: [{ id: 'once' }],
    }]);
    expect(turn().approvalExpiresAtMs).toBe(Date.parse('2026-01-01T12:01:00Z'));

    store.setState({ activeThreadId: 'other', composerText: 'Other draft' });
    stream.onReconnecting(true);
    expect(turn().reconnecting).toBe(true);
    stream.onReconnecting(false);
    stream.onEvents([
      event(3, 'prompt.approval.resolved', { approval_id: 'confirm' }),
      event(4, 'prompt.tool.updated', { ...tool, status: 'running', progress: 0.6 }),
    ], 4);
    expect(turn().approvalRequestedAtMs).toBeUndefined();
    expect(turn().approvalExpiresAtMs).toBeUndefined();
    expect(get().pendingApprovalsBySession.review).toEqual([]);
    expect(get().activeBuddyDispatches.inspect).toMatchObject({
      sessionId: 'review', status: 'running', toolKind: 'mcp', dccApp: 'blender', progress: 0.6,
      focusX: 0.08, focusY: 0.88, lookAtX: 0.3, lookAtY: 0.6, modifier: 'Bevel', subdLevel: 2,
      wireframe: true, clickRay: false,
    });
    stream.onEvents([event(5, 'prompt.tool.completed', { tool_id: 'inspect', title: 'Mesh checked' })], 5);
    expect(get().activeBuddyDispatches.inspect).toMatchObject({ label: 'Mesh checked', status: 'done', progress: 1 });
    await stream.complete();
    expect(get().threads[1].turns).toEqual([]);
    expect(get().composerText).toBe('Other draft');
    expect(get().lastResult).toBeUndefined();
    await vi.advanceTimersByTimeAsync(2400);
    expect(get().activeBuddyDispatches).toEqual({});
  });

  it('retires cancelled and unfinished tools and ignores callbacks after the watcher closes', async () => {
    const stream = await startStream();
    stream.onEvents([
      event(1, 'prompt.tool.started', { tool_id: 'inspect', kind: 'mcp', title: 'Inspect' }),
      event(2, 'prompt.tool.started', { tool_id: 'capture', kind: 'cua', title: 'Capture' }),
      event(3, 'prompt.tool.cancelled', { tool_id: 'capture' }),
    ], 3);
    expect(Object.keys(get().activeBuddyDispatches)).toEqual(['inspect']);
    expect(step('capture')).toMatchObject({ toolKind: 'cua', cancelled: true });
    await stream.complete('cancelled');
    stream.onReconnecting(true);
    stream.onActivity('mcp');
    stream.onEvents([event(4, 'prompt.delta', { delta: 'Late result' })], 4);
    expect(turn()).toMatchObject({ interrupted: true, streaming: false, replyMarkdown: '' });
    expect(turn().reconnecting).not.toBe(true);
    expect(get().threads[0].eventCursor).toBe(3);
    expect(get().runActivity.has(run.id)).toBe(false);
    expect(get().activeBuddyDispatches).toEqual({});
  });

  it('does not persist private tool paths, generated bytes or provider arguments in the trace cache', async () => {
    const storage = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    });
    const stream = await startStream();
    stream.onEvents([
      event(1, 'prompt.tool.completed', { tool_id: 'write', title: 'Write C:/private/mesh.py',
        file: { path: 'C:/private/mesh.py' } }),
      event(2, 'prompt.tool.completed', { tool_id: 'image', title: 'Image', generated_image: {
        imageUrl: 'data:image/png;base64,iVBORw0KGgo=', prompt: 'password=private',
      } }),
    ], 2);
    await stream.complete();
    expect([...storage.values()].join('')).not.toMatch(/private|base64/);
  });

  it('restores accepted model and file receipts only for history from the same session', async () => {
    const storage = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    });
    const stream = await startStream();
    stream.onEvents([
      event(1, 'prompt.options.accepted', { agent_request_id: 'req_1', model: 'review-model', effort: 'high' }),
      event(2, 'prompt.tool.completed', { tool_id: 'note', title: 'Save notes', file: { path: 'docs/result.md' } }),
    ], 2);
    await stream.complete();
    const reply = { id: 'reply', run_id: run.id, session_id: run.session_id, role: 'assistant', content: 'Saved' };
    const [restored] = parsePersistedMessagesToTurns([
      { id: 'input', session_id: run.session_id, role: 'user', content: 'Review' }, reply,
    ], 'lead');
    expect(restored).toMatchObject({
      id: 'input', runId: run.id, agentRequestId: 'req_1', modelUsed: 'review-model', effortUsed: 'high',
      replyMarkdown: 'Saved',
    });
    expect(restored.steps.find(item => item.id === 'tool_note')).toMatchObject({
      text: 'Save notes', status: 'done', file: { name: 'result.md', path: 'docs/result.md' },
    });
    const [unrelated] = parsePersistedMessagesToTurns([{ ...reply, session_id: 'other' }], 'lead');
    expect(unrelated.steps).toEqual([]);
    expect(unrelated.agentRequestId).toBeUndefined();
    expect(unrelated.modelUsed).toBeUndefined();
  });

  it('preserves promoted user-facing summaries across tool boundaries and reload without exposing thought deltas', async () => {
    const storage = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    });
    const stream = await startStream();
    const firstPromote = event(3, 'prompt.reply.promote_to_thought', {});
    stream.onEvents([
      event(1, 'prompt.delta', { delta: 'Checking scene hierarchy.' }),
      event(2, 'prompt.thought.delta', { delta: 'private chain of thought' }),
      firstPromote,
      event(4, 'prompt.tool.started', { tool_id: 'scan', title: 'Scan nodes' }),
      event(5, 'prompt.tool.completed', { tool_id: 'scan', title: 'Scan nodes' }),
      event(6, 'prompt.delta', { delta: 'Checking scene hierarchy.' }),
      event(7, 'prompt.reply.promote_to_thought', {}),
    ], 7);
    // Replaying the same promoted event must not duplicate the summary step.
    stream.onEvents([firstPromote], 7);
    expect(turn().replyMarkdown).toBe('');
    const trace = turn().steps.filter(item => item.kind === 'summary' || item.id === 'tool_scan');
    expect(trace.map(item => item.kind ?? item.id)).toEqual(['summary', 'tool_scan', 'summary']);
    expect(trace.map(item => item.text)).toEqual([
      'Checking scene hierarchy.',
      'Scan nodes',
      'Checking scene hierarchy.',
    ]);
    expect(JSON.stringify(turn().steps)).not.toContain('private chain of thought');

    stream.onEvents([event(8, 'prompt.delta', { delta: 'All clear.' })], 8);
    await stream.complete();
    expect(turn().replyMarkdown).toBe('All clear.');

    const [restored] = parsePersistedMessagesToTurns([
      { id: 'input', session_id: run.session_id, role: 'user', content: 'Check scene' },
      { id: 'reply', run_id: run.id, session_id: run.session_id, role: 'assistant', content: 'All clear.' },
    ], 'lead');
    expect(restored.steps.filter(item => item.kind === 'summary').map(item => item.text)).toEqual([
      'Checking scene hierarchy.',
      'Checking scene hierarchy.',
    ]);
  });
});
