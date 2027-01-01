import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cuemeshClient as client, type CueMeshPromptEvent } from '../api/cuemeshClient';
import type { WorkbenchThread } from '../types/workbench';
import { useWorkbenchStore as store, parsePersistedMessagesToTurns } from './useWorkbenchStore';
import { RunReviewRequired } from '../api/runReview';
import { policyOnlyFetch } from './sessionPolicy.fixture';

vi.mock('../api/workbenchCommands', async load => ({
  ...await load<typeof import('../api/workbenchCommands')>(),
  discoverLiveDccs: vi.fn(async () => []), emitBuddyEvent: vi.fn(async () => true),
}));

const original = store.getState();
const get = store.getState;
const session = 'synthetic';
const run = { id: 'run', session_id: session, status: 'running' };
const png = 'iVBORw0KGgo=';
const image = (value: number) => new File([Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, value])],
  'screen.png', { type: 'image/png' });
const thread = (id = session): WorkbenchThread => ({
  id, cuemeshSessionId: id, agentId: 'voxy-lead', title: id, updatedAt: '', running: false,
  eventCursor: 28, turns: [], historyLoaded: true,
});
const event = (seq: number, event_type: string, data: CueMeshPromptEvent['data']): CueMeshPromptEvent => ({
  id: 'evt-' + seq, seq, session_id: session, event_type, data: { run_id: run.id, attempt: 1, ...data },
});

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(policyOnlyFetch));
  vi.spyOn(client, 'postTraceLog').mockResolvedValue(undefined);
  vi.spyOn(client, 'startSessionRun').mockResolvedValue(run);
  vi.spyOn(client, 'getRun').mockResolvedValue({ ...run, status: 'completed', output: 'done' });
  vi.spyOn(client, 'getSessionEvents').mockImplementation(async (_, cursor) => ({ next_after: cursor, events: [] }));
  store.setState({
    threads: [thread(), thread('other')], activeThreadId: session,
    activeAgentId: 'voxy-lead', leadAgentId: 'voxy-lead', composerText: 'Inspect',
    cuemeshRuntimes: [{ agent_id: 'voxy-lead', runtime_contract: {
      registered: true, capabilities: { prompt: true, reference_images: true },
    } } as never],
    modelCatalog: { ...original.modelCatalog, currentModel: 'sonnet', source: 'run_options',
      models: [{ value: 'sonnet', label: 'Sonnet' }] },
    instances: [], showToast: vi.fn(), refreshActiveLanes: vi.fn(), autoFollowDccViewport: false,
  });
});
afterEach(() => {
  store.setState(original, true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('production chat transport with synthetic CueMesh reads', () => {
  it('restores a refused prompt and reuses its uploaded image only after a new explicit send', async () => {
    const id = 'd'.repeat(32);
    const upload = vi.spyOn(client, 'uploadSessionImage').mockResolvedValue({ id });
    const confirm = vi.spyOn(client, 'confirmRunReview');
    vi.mocked(client.startSessionRun).mockRejectedValueOnce(new RunReviewRequired());
    await get().attachNativeFileList([image(4), new File(['foo'], 'camera.txt', { type: 'text/plain' })]);
    const fileId = get().pendingFiles[0].id;
    await get().sendPrompt();
    expect(get().threads[0]).toMatchObject({
      turns: [], running: false, runReview: { sessionId: session, agentId: 'voxy-lead' },
    });
    expect(get().composerText).toBe('Inspect');
    expect(get().pendingFiles[0].id).toBe(fileId);
    expect(get().pendingImages[0].uploadedImageId).toBe(id);
    await get().sendPrompt();
    expect(client.startSessionRun).toHaveBeenCalledOnce();
    expect(confirm).not.toHaveBeenCalled();
    store.setState({ threads: [{ ...get().threads[0], runReview: undefined }] });
    await get().sendPrompt();
    expect(upload).toHaveBeenCalledOnce();
    expect(client.startSessionRun).toHaveBeenCalledTimes(2);
    expect(get().threads[0].turns).toHaveLength(1);
  });

  it('keeps a more recent draft when a late refusal needs human review', async () => {
    vi.mocked(client.startSessionRun).mockImplementationOnce(async () => {
      get().setComposerText('New text');
      throw new RunReviewRequired();
    });
    await get().sendPrompt();
    expect(get().composerText).toBe('New text');
    const failed = get().threads[0].turns[0];
    expect(failed).toMatchObject({ userText: 'Inspect', errorText: 'needs_reconciliation', streaming: false });
    await get().retryFailedTurn(failed.id);
    expect(client.startSessionRun).toHaveBeenCalledOnce();
  });

  it('does not implicitly clear other interrupted work on retry', async () => {
    vi.mocked(client.startSessionRun).mockRejectedValueOnce(new Error('Failed'));
    await get().sendPrompt();
    const failed = get().threads[0].turns[0];
    const confirm = vi.spyOn(client, 'confirmRunReview');
    vi.spyOn(client, 'getUnresolvedRuns').mockResolvedValue(['another-task']);
    await get().retryFailedTurn(failed.id);
    expect(confirm).not.toHaveBeenCalled();
    expect(client.startSessionRun).toHaveBeenCalledOnce();
    expect(get().threads[0].runReview?.sessionId).toBe(session);
    expect(get().threads[0].turns[0].errorText).toBe('Failed');
  });

  it('applies 31, 32, replay 32, authoritative message 33, late replay 32 without settling another call', async () => {
    const first = event(31, 'prompt.delta', { delta: 'A\n' });
    const second = event(32, 'prompt.delta', { delta: 'A\n' });
    const snapshot = event(33, 'message.created', { role: 'assistant', message_id: 'plan-1' });
    const pages = [
      [event(29, 'prompt.started', {}), event(30, 'prompt.tool.started',
        { tool_id: 'still-active', title: 'Check mesh', status: 'running' }), first, second],
      [second], [snapshot], [second], [event(34, 'prompt.tool.completed', { tool_id: 'still-active' })], [], [], [],
    ];
    const current = () => get().threads[0].turns[0];
    const snapshots = [{ id: 'plan-1', role: 'assistant', run_id: run.id, session_id: session,
      content: 'A\nB\n', seq: 4, images: [{ id: 'art', name: 'sample.png', mimeType: 'image/png' as const, data: png }] }];
    const history = vi.spyOn(client, 'getSessionMessages').mockResolvedValue({ event_cursor: 33, messages: snapshots });
    // The aggregate summary deliberately still contains the two streamed lines.
    vi.mocked(client.getRun).mockImplementation(async () => pages.length <= 2
      ? { ...run, status: 'completed', output: 'A\nA\n' } : run);
    let interrupted = false;
    let id: string;
    let resumed = false;
    vi.mocked(client.getSessionEvents).mockImplementation(async (owner, cursor) => {
      expect(owner).toBe(session);
      id ??= current().id;
      expect(current().id).toBe(id);
      if (cursor === 32) {
        expect(current().replyMarkdown).toBe('A\nA\n');
        if (!interrupted) {
          interrupted = true;
          throw new Error('CueMesh HTTP 503');
        }
        if (!resumed) {
          expect(current().reconnecting).toBe(true);
          resumed = true;
        }
      }
      if (cursor === 33) {
        expect(current().reconnecting).toBe(false);
        expect(current()).toMatchObject({
          streaming: true, replyMarkdown: 'A\nB\n', replyPictures: [{ id: 'art' }],
          replySource: { assistantMessageId: 'plan-1', event: { id: 'evt-33', seq: 33 } },
        });
        expect(current().steps.find(step => step.id === 'tool_still-active').status).toBe('running');
      }
      const events = pages.shift();
      if (!events) throw Error('Too many reads');
      return { events, next_after: events.at(-1)?.seq ?? cursor };
    });
    await get().sendPrompt();
    expect(get().threads[0].turns).toHaveLength(1);
    expect(current()).toMatchObject({ id, streaming: false, replyMarkdown: 'A\nB\n',
      replySource: { assistantMessageId: 'plan-1' }, replyPictures: [{ id: 'art' }] });
    expect(current().errorText).toBeUndefined();
    expect(current().steps.find(step => step.id === 'tool_still-active').status).toBe('done');
    expect(history).toHaveBeenCalledOnce();
    expect(client.startSessionRun).toHaveBeenCalledOnce();
    expect(vi.mocked(client.getSessionEvents).mock.calls.map(([, cursor]) => cursor)).toEqual([28, 32, 32, 32, 33, 33, 34, 34, 34]);
  });

  it('does not reanimate a failed command or put private provider events on the transcript', async () => {
    const data = { run_id: run.id, attempt: 1, tool_id: 'cmd' };
    vi.mocked(client.getSessionEvents).mockResolvedValueOnce({
      next_after: 34, events: [
        event(29, 'prompt.started', {}),
        event(30, 'prompt.thought.delta', { delta: 'private-provider-content' }),
        event(31, 'prompt.tool.started', { ...data, status: 'running', title: 'Check output' }),
        event(32, 'prompt.tool.updated', { ...data, status: 'failed', command_receipt: {
          schema: 'cuemesh.command_receipt.v1', command_id: 'cmd', run_id: run.id, attempt: 1,
          execution_node: { kind: 'local' }, runtime: 'fixture', scope: 'command', state: 'exited',
          exit_code: 2, output_summary: 'No output',
        } }),
        event(33, 'prompt.tool.updated', { ...data, status: 'running', title: 'stale' }),
        event(34, 'prompt.tool.completed', { tool_id: 'read', title: 'Read metadata' }),
      ],
    });
    await get().sendPrompt();
    const turn = get().threads[0].turns[0];
    expect(turn.steps.find(step => step.id === 'tool_cmd')).toMatchObject({
      text: 'Check output', status: 'failed', command: { exitCode: 2, output: 'No output' },
    });
    expect(turn.steps.find(step => step.id === 'tool_read').status).toBe('done');
    expect(JSON.stringify(turn)).not.toContain('private-provider-content');
  });

  it('withdraws an unsubmitted upload on cancel without dispatching or losing the draft', async () => {
    await get().attachNativeFileList([image(1)]);
    const images = get().pendingImages;
    let finish!: (value: { id: string }) => void;
    let started!: () => void;
    const uploading = new Promise<void>(done => { started = done; });
    vi.spyOn(client, 'uploadSessionImage').mockImplementation(() => new Promise(done => {
      finish = done;
      started();
    }));
    const sending = get().sendPrompt();
    await uploading;
    expect(get().threads[0].turns[0].imageRefs[0].uploadState).toBe('uploading');
    await get().cancelActiveRun();
    finish({ id: 'd'.repeat(32) });
    await sending;
    expect(get().threads[0].turns).toHaveLength(0);
    expect(get().pendingImages).toEqual(images);
    expect(get().composerText).toBe('Inspect');
    expect(client.startSessionRun).not.toHaveBeenCalled();
  });

  it('keeps the draft through a failed conversion and dispatches only the prepared reference on retry', async () => {
    const id = 'c'.repeat(32);
    const upload = vi.spyOn(client, 'uploadSessionImage').mockResolvedValue({ id });
    const file = new File([image(1), new Uint8Array(1024 * 1024)], 'source.png', { type: 'image/png' });
    const bitmap = { width: 512, height: 512, close: vi.fn() };
    vi.stubGlobal('createImageBitmap', vi.fn().mockRejectedValueOnce(new Error('decode')).mockResolvedValue(bitmap));
    await get().attachNativeFileList([file]);
    await get().sendPrompt();
    expect(upload).not.toHaveBeenCalled();
    expect(client.startSessionRun).not.toHaveBeenCalled();
    expect(get().composerText).toBe('Inspect');
    const pending = get().pendingFiles[0];
    expect(pending.readState).toBe('failed');

    const bytes = 'RIFF1234WEBP';
    vi.stubGlobal('document', { createElement: () => ({
      getContext: () => ({ drawImage: vi.fn() }),
      toBlob: (done: BlobCallback, type: string) => done(new Blob([
        type === 'image/png' ? new Uint8Array(file.size) : bytes,
      ], { type })),
    }) });
    await get().retryPendingFile(pending.id);
    expect(get().pendingImages[0].id).toBe(pending.id);
    expect(upload).not.toHaveBeenCalled();
    await get().sendPrompt();
    expect(upload).toHaveBeenCalledOnce();
    expect(upload).toHaveBeenCalledWith({
      sessionId: session, name: 'source-compressed.webp', mimeType: 'image/webp', base64Data: btoa(bytes),
    });
    expect(client.startSessionRun).toHaveBeenCalledOnce();
    expect(vi.mocked(client.startSessionRun).mock.calls[0][0].context.attrs).toMatchObject({
      reference_image_id: id, desktop_image_ids: [id],
    });
  });

  it('never dispatches a partial upload, retains selection IDs and reuses only successful receipts on retry', async () => {
    const upload = vi.spyOn(client, 'uploadSessionImage')
      .mockResolvedValueOnce({ id: 'a'.repeat(32) })
      .mockRejectedValueOnce(new Error('403 /private/never-display'))
      .mockResolvedValueOnce({ id: 'b'.repeat(32) });
    await get().attachNativeFileList([image(1), image(2), new File(['sample'], 'code.ts', { type: 'text/plain' })]);
    const images = get().pendingImages.map(row => row.id);
    const file = get().pendingFiles[0].id;
    expect(new Set(images).size).toBe(2);
    await get().sendPrompt();
    expect(client.startSessionRun).not.toHaveBeenCalled();
    expect(get().threads[0].turns).toEqual([]);
    expect(get().composerText).toBe('Inspect');
    expect(get().pendingImages.map(item => item.uploadState)).toEqual(['ready', 'failed']);
    expect(get().pendingImages.map(item => item.id)).toEqual(images);
    expect(JSON.stringify(get().pendingImages)).not.toContain('never-display');
    await get().retryPendingImage(images[1]);
    expect(client.startSessionRun).not.toHaveBeenCalled();
    expect(get().pendingImages.map(item => item.uploadState)).toEqual(['ready', 'ready']);
    await get().sendPrompt();
    expect(upload).toHaveBeenCalledTimes(3);
    expect(client.startSessionRun).toHaveBeenCalledOnce();
    const request = vi.mocked(client.startSessionRun).mock.calls[0][0];
    const attrs = request.context.attrs as Record<string, unknown>;
    expect(attrs).toMatchObject({ reference_image_id: 'a'.repeat(32),
      desktop_image_ids: ['a'.repeat(32), 'b'.repeat(32)], desktop_file_refs: [{ id: file, name: 'code.ts' }] });
    expect(JSON.stringify(attrs)).not.toMatch(/base64|localFile|never-display/);
    const [resumed] = parsePersistedMessagesToTurns([{
      id: 'message', session_id: session, run_id: 'run', role: 'user', content: request.content,
      context: { attrs },
    }], 'voxy-lead');
    expect(resumed.fileRefs[0]).toMatchObject({ id: file, path: '', metadataOnly: true });
    expect(resumed.referenceImageIds).toEqual(['a'.repeat(32), 'b'.repeat(32)]);
    expect(get().threads[0].turns[0].imageRefs.map(item => item.id)).toEqual(images);
  });

  it('rehydrates authorized source IDs on explicit retry, never inventing a grant after a refusal', async () => {
    const id = 'd'.repeat(32);
    const [turn] = parsePersistedMessagesToTurns([{
      id: 'user', role: 'user', content: 'Resume', run_id: 'old', session_id: session,
      context: { attrs: { reference_image_id: id } },
    }], 'voxy-lead');
    store.setState({ threads: [{ ...thread(), turns: [{ ...turn, errorText: 'Failed' }] }] });
    vi.spyOn(client, 'getUnresolvedRuns').mockResolvedValue([]);
    vi.spyOn(client, 'getRun').mockResolvedValue({ id: 'old', session_id: session, status: 'failed' });
    const read = vi.spyOn(client, 'getSessionImage')
      .mockRejectedValueOnce(new Error('403 denied'))
      .mockResolvedValueOnce({ id, name: 'image.png', data: png, mime_type: 'image/png' });
    const upload = vi.spyOn(client, 'uploadSessionImage');
    await get().retryFailedTurn('user');
    expect(client.startSessionRun).not.toHaveBeenCalled();
    expect(get().threads[0].turns[0].errorText).toBe('Failed');
    await get().retryFailedTurn('user');
    expect(read).toHaveBeenCalledWith(session, id, expect.any(AbortSignal));
    expect(upload).not.toHaveBeenCalled();
    expect(client.startSessionRun).toHaveBeenCalledWith(expect.objectContaining({
      context: expect.objectContaining({ attrs: expect.objectContaining({ reference_image_id: id }) }),
    }));
    expect(get().threads[0].turns[1].imageRefs[0]).toMatchObject({ id, uploadedImageId: id });
  });

  it('keeps an upload refusal in its own draft after switching to another session', async () => {
    vi.spyOn(client, 'getSessionMessages').mockResolvedValue({ messages: [], event_cursor: 28 });
    vi.spyOn(client, 'discoverModelCatalog').mockResolvedValue(get().modelCatalog);
    store.setState({ refreshSessionApprovals: vi.fn(), quotedSelection: 'A reference' });
    await get().attachNativeFileList([image(1)]);
    const selected = get().pendingImages[0];
    let reject!: (cause: Error) => void;
    let started!: () => void;
    const uploading = new Promise<void>(resolve => { started = resolve; });
    vi.spyOn(client, 'uploadSessionImage').mockImplementation(() => new Promise((_, abort) => {
      reject = abort;
      started();
    }));
    const sending = get().sendPrompt();
    await uploading;
    await get().selectThread('other');
    get().setComposerText('Unrelated');
    reject(new Error('Denied'));
    await sending;
    expect(get().pendingImages).toEqual([]);
    expect(get().composerText).toBe('Unrelated');
    expect(get().quotedSelection).toBeNull();
    await get().selectThread(session);
    expect(get().composerText).toBe('Inspect');
    expect(get().pendingImages).toEqual([{ ...selected, uploadState: 'failed' }]);
    expect(get().quotedSelection).toBe('A reference');
    expect(client.startSessionRun).not.toHaveBeenCalled();
  });

  it('never borrows a newer attachment when submitting an explicit queued steer', async () => {
    await get().attachNativeFileList([new File(['private draft'], 'draft.txt', { type: 'text/plain' })]);
    get().setQuotedSelection('Not part of the queued message');
    const originalFile = get().pendingFiles[0];
    await get().steerActiveTurn('Queued follow-up', 'preempt', { targetThreadId: session });
    expect(client.startSessionRun).toHaveBeenCalledOnce();
    const request = vi.mocked(client.startSessionRun).mock.calls[0][0];
    expect(request.content).toBe('Queued follow-up');
    expect(JSON.stringify(request.context)).not.toMatch(/private draft|Not part of|draft\.txt/);
    expect(get().pendingFiles).toEqual([originalFile]);
    expect(get().quotedSelection).toBe('Not part of the queued message');
  });

  it('ignores a released image while retry is in flight and never submits the draft', async () => {
    await get().attachNativeFileList([image(1)]);
    const [pending] = get().pendingImages;
    store.setState({ pendingImages: [{ ...pending, uploadState: 'failed' }] });
    let resolve!: (value: { id: string }) => void;
    vi.spyOn(client, 'uploadSessionImage').mockImplementation(() => new Promise(done => { resolve = done; }));
    const retry = get().retryPendingImage(pending.id);
    expect(get().pendingImages[0].uploadState).toBe('uploading');
    await get().sendPrompt();
    get().removePendingImage(pending.id);
    resolve({ id: 'c'.repeat(32) });
    await retry;
    expect(get().pendingImages).toEqual([]);
    expect(client.startSessionRun).not.toHaveBeenCalled();
  });

  it('uses a declared legacy image input even without a known command name', async () => {
    const acp = { image_input: 'supported', configured: true };
    store.setState({ cuemeshRuntimes: [{ agent_id: 'voxy-lead', entrypoints: { acp } }] });
    vi.spyOn(client, 'uploadSessionImage').mockResolvedValue({ id: 'f'.repeat(32) });
    await get().attachNativeFileList([image(2)]);
    await get().sendPrompt();
    const attrs = vi.mocked(client.startSessionRun).mock.calls[0][0].context.attrs;
    expect(attrs).toMatchObject({ reference_image_id: 'f'.repeat(32) });
  });

  it.each(['claude-cli', 'codex-app-server'])('sends one reference through the pinned %s adapter', async protocol => {
    const model = protocol === 'codex-app-server' ? 'gpt-5' : 'sonnet';
    store.setState({ modelCatalog: { ...get().modelCatalog, currentModel: model, models: [{ value: model, label: model }] },
      cuemeshRuntimes: [{ agent_id: 'voxy-lead',
      entrypoints: { acp: { transport: 'command', protocol, configured: true, available: true } } }] });
    const ids = ['d'.repeat(32), 'e'.repeat(32)];
    vi.spyOn(client, 'uploadSessionImage').mockResolvedValueOnce({ id: ids[0] }).mockResolvedValueOnce({ id: ids[1] });
    await get().attachNativeFileList([image(1), image(2)]);
    await get().sendPrompt();
    const attrs = vi.mocked(client.startSessionRun).mock.calls[0][0].context.attrs;
    expect(attrs).toMatchObject({ reference_image_id: ids[0], desktop_image_ids: ids });
    expect(JSON.stringify(attrs)).not.toContain(png);
  });

  it.each([
    { entrypoints: { acp: { image_input: 'unsupported', transport: 'command', protocol: 'claude-cli',
      configured: true, available: true } } },
    { runtime_contract: { capabilities: { reference_images: false } },
      entrypoints: { acp: { image_input: 'supported' } } },
    { runtime_provider: { registered: false, capabilities: { reference_images: true } } },
    { runtime_contract: { registered: true, availability: { can_submit: false },
      capabilities: { prompt: true, reference_images: true } } },
    { runtime_contract: { registered: true, capabilities: { prompt: true, reference_images: false } } },
    { runtime_contract: { registered: true, capabilities: { prompt: false, reference_images: true } } },
    { entrypoints: { acp: { protocol: 'codex-app-server', configured: true, available: false, transport: 'command' } } },
    { entrypoints: { acp: { protocol: 'claude-cli', configured: true, available: true, transport: 'endpoint' } } },
  ])('honors explicit denials and unavailable adapters (%#)', async runtime => {
    store.setState({ cuemeshRuntimes: [{ agent_id: 'voxy-lead', ...runtime }] });
    vi.spyOn(client, 'uploadSessionImage').mockResolvedValue({ id: 'e'.repeat(32) });
    await get().attachNativeFileList([image(3)]);
    await get().sendPrompt();
    const attrs = vi.mocked(client.startSessionRun).mock.calls[0][0].context.attrs;
    expect(attrs).not.toHaveProperty('reference_image_id');
    expect(attrs).toMatchObject({ desktop_image_ids: ['e'.repeat(32)] });
  });

  it('uses scoped metadata when the runtime has no confirmed image capability', async () => {
    store.setState({ cuemeshRuntimes: [] });
    vi.spyOn(client, 'uploadSessionImage').mockResolvedValue({ id: 'e'.repeat(32) });
    await get().attachNativeFileList([image(3)]);
    await get().sendPrompt();
    const attrs = vi.mocked(client.startSessionRun).mock.calls[0][0].context.attrs;
    expect(attrs).not.toHaveProperty('reference_image_id');
    expect(attrs).toMatchObject({ desktop_image_ids: ['e'.repeat(32)] });
  });

  it('preserves identity across queue edits and sends only the attachments of the queued draft', async () => {
    await get().attachNativeFileList([new File(['hello'], 'hello.txt', { type: 'text/plain' }), image(3)]);
    const files = get().pendingFiles;
    const images = get().pendingImages;
    get().enqueueComposerPrompt();
    expect(get().pendingImages).toHaveLength(0);
    expect(get().pendingFiles).toHaveLength(0);
    const item = get().queuedPrompts[0];
    store.setState({ activeThreadId: 'other' });
    get().editQueuedPrompt(item.id);
    expect(get().pendingFiles).toHaveLength(0);
    store.setState({ activeThreadId: session });
    get().editQueuedPrompt(item.id);
    expect(get().pendingFiles).toEqual(files);
    expect(get().pendingImages).toEqual(images);
    get().removePendingFile(files[0].id);
    get().removePendingImage(images[0].id);
    expect(get().pendingFiles).toHaveLength(0);
    expect(get().pendingImages).toHaveLength(0);
  });

  it('blocks an unreadable image and never treats a failed read as a ready attachment', async () => {
    const bad = new File(['<svg/>'], 'fake.png', { type: 'image/png' });
    await get().attachNativeFileList([bad]);
    expect(get().pendingFiles[0].readState).toBe('failed');
    await get().sendPrompt();
    expect(client.startSessionRun).not.toHaveBeenCalled();
    get().removePendingFile(get().pendingFiles[0].id);
    expect(get().pendingFiles).toEqual([]);
  });

  it('avoids cross-session file grants, embedded local paths and stale async results', async () => {
    let finish!: (bytes: ArrayBuffer) => void;
    const file = image(1);
    vi.spyOn(file, 'arrayBuffer').mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const read = get().attachNativeFileList([file]);
    get().removePendingFile(get().pendingFiles[0].id);
    finish(new ArrayBuffer(0));
    await read;
    expect(get().pendingFiles).toEqual([]);
    await get().attachNativeFilePaths([{ name: 'asset.glb', path: 'C:/private/asset.glb', sizeBytes: 120 }]);
    await get().sendPrompt();
    const request = vi.mocked(client.startSessionRun).mock.calls[0][0];
    expect(JSON.stringify(request)).not.toContain('C:/private');
    expect(JSON.stringify(request)).toContain('asset.glb');
    expect(get().threads[0].turns[0].fileRefs[0].path).toBe('C:/private/asset.glb');
  });
});
