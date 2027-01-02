import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cuemeshClient as client } from '../api/cuemeshClient';
import { SessionPolicyError } from '../api/sessionPolicy'; // legacy fixture
import { attachmentLimit } from '../lib/chatAttachments';
import type { AttachedImageRef, WorkbenchThread, WorkspaceFileItem } from '../types/workbench';
import { publishedCatalog } from './modelCatalog.fixture';
import { parsePersistedMessagesToTurns, useWorkbenchStore as store } from './useWorkbenchStore';

const get = store.getState;
const initial = get();
const thread = (id: string): WorkbenchThread => ({
  id, cuemeshSessionId: 'session-' + id, agentId: 'lead', title: id,
  eventCursor: -1, updatedAt: '', running: false, turns: [],
});
const script: WorkspaceFileItem = {
  path: 'P:/project/src/scene.py', relativePath: 'src/scene.py', name: 'scene.py',
  ext: '.py', language: 'python', sizeBytes: 3200, updatedAt: '', source: 'workspace',
};
const screenshot: AttachedImageRef = {
  id: 'selection', name: 'shot.png', kind: 'upload', mimeType: 'image/png',
  dataUrl: 'data:image/png;base64,iVBORw0KGgo=', base64Data: 'iVBORw0KGgo=', uploadState: 'failed',
};

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Offline fixture')));
  vi.spyOn(client, 'postTraceLog').mockResolvedValue(undefined);
  vi.spyOn(client, 'getSessionMessages').mockResolvedValue({ messages: [], event_cursor: -1 });
  vi.spyOn(client, 'discoverModelCatalog').mockResolvedValue(publishedCatalog());
  store.setState({
    activeThreadId: 'a', threads: [thread('a'), thread('b')], modelCatalog: publishedCatalog(),
    refreshSessionApprovals: vi.fn(), showToast: vi.fn(),
  });
});

afterEach(() => {
  store.setState(initial, true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('workspace and local file selection', () => {
  it('retries a failed preview in place and prevents queuing it until the read succeeds', async () => {
    const read = vi.spyOn(client, 'readWorkspaceFile')
      .mockRejectedValueOnce(new Error('Access denied at P:/private'))
      .mockResolvedValueOnce({ ...script, content: 'x'.repeat(3200) });
    await get().attachWorkspaceFile(script);
    const [failed] = get().pendingFiles;
    expect(failed).toMatchObject({ readState: 'failed', previewContent: '' });
    expect(JSON.stringify(failed)).not.toContain('private');
    get().enqueueComposerPrompt();
    expect(get().queuedPrompts).toEqual([]);

    const retry = get().retryPendingFile(failed.id);
    expect(get().pendingFiles[0]).toMatchObject({ id: failed.id, readState: 'reading' });
    await retry;
    expect(read).toHaveBeenLastCalledWith(script.path, undefined, 'document-preview');
    expect(get().pendingFiles).toMatchObject([{
      id: failed.id, readState: undefined, relativePath: script.relativePath, previewContent: 'x'.repeat(3000),
    }]);
    get().enqueueComposerPrompt();
    expect(get().queuedPrompts).toMatchObject([{ threadId: 'a', fileRefs: [{ id: failed.id }] }]);
  });

  it('discards aborted reads and keeps the first accepted preview when two pickers race', async () => {
    const abort = new AbortController();
    const read = vi.spyOn(client, 'readWorkspaceFile')
      .mockResolvedValueOnce({ ...script, content: 'cancelled' })
      .mockResolvedValueOnce({ ...script, content: 'accepted' })
      .mockResolvedValueOnce({ ...script, content: 'duplicate' });
    const stale = get().attachWorkspaceFile(script, abort.signal);
    abort.abort();
    await stale;
    expect(read).toHaveBeenCalledWith(script.path, abort.signal, 'document-preview');
    expect(get().loadedFiles[script.path]).toBeUndefined();
    expect(get().pendingFiles).toEqual([]);

    await Promise.all([get().attachWorkspaceFile(script), get().attachWorkspaceFile(script)]);
    await get().attachWorkspaceFile(script);
    expect(read).toHaveBeenCalledTimes(3);
    expect(get().pendingFiles).toMatchObject([{ previewContent: 'accepted' }]);
    expect(get().loadedFiles[script.path].content).toBe('accepted');
  });

  it('shares the attachment budget across binary files, clipboard paths and screenshots', async () => {
    const read = vi.spyOn(client, 'readWorkspaceFile');
    await get().attachWorkspaceFile({ ...script, path: 'P:/project/model.glb', relativePath: 'model.glb',
      name: 'model.glb', ext: '.glb', language: 'binary' });
    const paths = Array.from({ length: attachmentLimit - 2 }, (_, i) => ({
      path: 'P:/project/asset' + i, name: '', sizeBytes: 0,
    }));
    await get().attachNativeFilePaths([paths[0], ...paths]);
    expect(get().pendingFiles[1]).toMatchObject({ name: 'asset0', ext: '', language: 'plaintext' });
    const shot = new File([Uint8Array.from(atob(screenshot.base64Data), c => c.charCodeAt(0))], 'shot.png');
    const overflow = new File(['extra'], 'extra.txt');
    await get().attachNativeFileList([shot, overflow]);
    await get().attachWorkspaceFile(script);
    await get().attachNativeFilePaths([{ path: 'P:/project/extra.txt', name: 'extra.txt', sizeBytes: 5 }]);
    expect(get().pendingImages).toMatchObject([{ name: 'shot.png', mimeType: 'image/png' }]);
    expect(get().pendingFiles.map(file => file.path)).toEqual(['P:/project/model.glb', ...paths.map(p => p.path)]);
    expect(get().showToast).toHaveBeenCalledTimes(2);
    expect(read).not.toHaveBeenCalled();
  });

  it('applies the runtime attachment quota to Windows clipboard paths', async () => {
    store.setState({
      activeAgentId: 'lead',
      cuemeshRuntimes: [{ agent_id: 'lead', capabilities: { max_attachments: 2 } }] as any,
    });
    const paths = [1, 2, 3].map(index => ({
      path: 'P:/project/asset' + index + '.txt', name: 'asset' + index + '.txt', sizeBytes: index,
    }));
    await get().attachNativeFilePaths(paths);
    expect(get().pendingFiles).toHaveLength(2);
    expect(get().showToast).toHaveBeenCalledWith(expect.stringContaining('2'));
  });

  it('cannot recover file access from display metadata in a restored message', async () => {
    const [turn] = parsePersistedMessagesToTurns([{
      id: 'message', session_id: 'session-a', role: 'user', content: 'Check the script',
      context: { attrs: { desktop_file_refs: [{ id: 'file', name: script.path, size: 3200 }] } },
    }], 'lead');
    const read = vi.spyOn(client, 'readWorkspaceFile');
    store.setState({ pendingFiles: turn.fileRefs });
    await get().retryPendingFile('file');
    expect(get().pendingFiles).toMatchObject([{ name: 'scene.py', path: '', metadataOnly: true }]);
    expect(read).not.toHaveBeenCalled();
  });
});

describe('empty conversation cleanup with local drafts', () => {
  function cleanupFixture(bulkAvailable: boolean, protectedDrafts: boolean) {
    const names = ['active', 'text', 'attachment', 'voice', 'empty', 'unloaded', 'unavailable'];
    const references = {
      quotedSelection: null, pendingThreadRefs: [], pendingFeedRefs: [], pendingSkillIds: ['local-skill'],
      pendingScopedSkills: [], pendingDccRefs: [], pendingDccBindings: {},
    };
    const voice = { inputModality: 'voice_dictation' as const, possibleHomophones: false };
    store.setState({
      threads: names.map(id => ({ ...thread(id), title: 'New chat' })),
      activeThreadId: 'active',
      composerText: '',
      draftsByThreadId: protectedDrafts ? { text: '  Unsent text\n' } : {},
      attachmentDrafts: protectedDrafts ? { attachment: { files: [], images: [screenshot], references } } : {},
      voiceDraftsByThreadId: protectedDrafts ? { voice } : {},
      refreshSessionsList: vi.fn().mockResolvedValue(undefined),
    });
    const deleted: string[] = [];
    const transport = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input)).pathname;
      const method = init?.method ?? 'GET';
      if (path === '/api/v1/sessions/cleanup' && method === 'POST') {
        if (!bulkAvailable) return new Response(null, { status: 404 });
        // The account-wide endpoint never sees the client's local draft exclusions.
        const ids = names.filter(id => id !== 'unloaded' && id !== 'unavailable').map(id => 'session-' + id);
        deleted.push(...ids);
        return Response.json({ deleted_count: ids.length, deleted_ids: ids });
      }
      const session = /^\/api\/v1\/sessions\/(session-[a-z]+)(\/messages)?$/.exec(path);
      if (!session) throw new Error('Unexpected request: ' + path);
      if (method === 'GET' && session[2]) {
        if (session[1] === 'session-unavailable') return new Response(null, { status: 503 });
        return Response.json({ messages: session[1] === 'session-unloaded' ? [{ role: 'user', content: 'Saved history' }] : [] });
      }
      if (method === 'DELETE' && !session[2]) {
        deleted.push(session[1]);
        return new Response(null, { status: 204 });
      }
      throw new Error('Unexpected request: ' + method + ' ' + path);
    });
    vi.stubGlobal('fetch', transport);
    return { deleted, transport, references, voice };
  }

  it.each([true, false])('protects text, attachment and voice drafts when bulk exists=%s', async bulk => {
    const { deleted, transport, references, voice } = cleanupFixture(bulk, true);
    expect(await get().cleanupEmptyThreads()).toBe(1);
    expect(deleted).toEqual(['session-empty']);
    expect(transport.mock.calls.map(([url, init]) => [new URL(String(url)).pathname, init?.method])).toEqual([
      ['/api/v1/sessions/session-empty/messages', 'GET'],
      ['/api/v1/sessions/session-empty', 'DELETE'],
      ['/api/v1/sessions/session-unloaded/messages', 'GET'],
      ['/api/v1/sessions/session-unavailable/messages', 'GET'],
    ]);
    expect(get().threads.map(t => t.id)).toEqual(['active', 'text', 'attachment', 'voice', 'unloaded', 'unavailable']);
    expect(get().draftsByThreadId.text).toBe('  Unsent text\n');
    expect(get().composerText).toBe('');
    expect(get().attachmentDrafts.attachment).toMatchObject({ images: [screenshot], references });
    expect(get().voiceDraftsByThreadId.voice).toEqual(voice);
  });

  it.each([true, false])('preserves the ordinary cleanup route without local drafts (bulk exists=%s)', async bulk => {
    const { deleted, transport } = cleanupFixture(bulk, false);
    const expected = ['session-text', 'session-attachment', 'session-voice', 'session-empty'];
    if (bulk) expected.unshift('session-active');
    expect(await get().cleanupEmptyThreads()).toBe(expected.length);
    expect(deleted).toEqual(expected);
    expect(transport.mock.calls[0][0]).toMatch(/\/sessions\/cleanup$/);
    expect(transport.mock.calls[0][1]).toMatchObject({ method: 'POST', body: '{}' });
    expect(get().threads.map(t => t.id)).toEqual(['active', 'unloaded', 'unavailable']);
  });

  it('does not invoke account-wide cleanup when only active unsent attachments exist', async () => {
    const { deleted, transport } = cleanupFixture(true, false);
    store.setState({ threads: [get().threads[0]], pendingImages: [screenshot] });
    expect(await get().cleanupEmptyThreads()).toBe(0);
    expect(transport).not.toHaveBeenCalled();
    expect(deleted).toEqual([]);
    expect(get().pendingImages).toEqual([screenshot]);
  });
});

describe('attachment ownership during navigation', () => {
  it('isolates quotes and all reference chips even when a draft contains no files', async () => {
    const draft = {
      quotedSelection: 'Only in A', pendingThreadRefs: [{ sessionId: 'past', title: 'Past', digest: 'Private', messageCount: 1 }],
      pendingFeedRefs: [{ id: 'story', title: 'News', linkText: 'More', linkUrl: '', topicTag: 'News', sourceKind: 'hn', summary: 'Item' }],
      pendingDccRefs: ['instance-a'], pendingSkillIds: ['skill-a'],
    };
    store.setState(draft);
    await get().selectThread('b');
    expect(get()).toMatchObject({
      quotedSelection: null, pendingThreadRefs: [], pendingFeedRefs: [], pendingDccRefs: [], pendingSkillIds: [],
    });
    get().setQuotedSelection('Only in B');
    await get().selectThread('a');
    expect(get()).toMatchObject(draft);
    await get().selectThread('b');
    expect(get().quotedSelection).toBe('Only in B');
  });

  it('keeps private provider and tool messages out of a fallback conversation digest', async () => {
    const records = ['user', 'assistant', 'system', 'tool', 'reasoning'].map(role => ({
      session_id: 'past', id: role, role, content: role + '-content',
    }));
    vi.mocked(client.getSessionMessages).mockResolvedValueOnce({ messages: records, event_cursor: 5 });
    await get().attachThreadRef('past');
    expect(get().pendingThreadRefs[0]).toMatchObject({
      messageCount: 2, digest: '- User: user-content\n- Assistant: assistant-content',
    });
  });

  it('discards prefetched history from another connection even if the session ID matches', async () => {
    vi.useFakeTimers();
    try {
      const revision = vi.spyOn(client, 'getConnectionRevision').mockReturnValue(1);
      vi.mocked(client.getSessionMessages).mockResolvedValueOnce({ event_cursor: 7, messages: [{
        session_id: 'session-b', id: 'old', role: 'user', content: 'Private',
        context: { attrs: { desktop_image_ids: ['b'.repeat(32)] } },
      }] });
      get().prefetchThread('b');
      await vi.advanceTimersByTimeAsync(150);
      expect(client.getSessionMessages).toHaveBeenCalledOnce();
      revision.mockReturnValue(2);
      await get().selectThread('b');
      expect(client.getSessionMessages).toHaveBeenCalledTimes(2);
      expect(get().threads.find(item => item.id === 'b').turns).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects non-image clipboard content without attaching or quoting a private label', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response('not an image', { headers: { 'Content-Type': 'text/html' } }));
    await get().captureBrowserImageToChat('blob:fixture', 'C:/private/notes.html');
    expect(get().pendingImages).toEqual([]);
    expect(get().quotedSelection).toBeNull();
    expect(JSON.stringify(vi.mocked(get().showToast).mock.calls)).not.toContain('private');
  });

  it('discards a late conversation digest after switching or replacing the destination', async () => {
    vi.spyOn(client, 'getSessionContextDigest').mockResolvedValue({
      session_id: 'past', title: 'Past', message_count: 1, formatted_digest: 'Private',
    });
    const pending = get().attachThreadRef('past');
    await Promise.all([get().selectThread('b'), pending]);
    expect(get().pendingThreadRefs).toEqual([]);
    const replaced = get().attachThreadRef('past');
    store.setState({ threads: [thread('a'), { ...thread('b'), cuemeshSessionId: 'replacement' }] });
    await replaced;
    expect(get().pendingThreadRefs).toEqual([]);
  });

  it('does not restore file handles or queue entries to a rebound session', async () => {
    const file = new File(['private'], 'notes.txt', { type: 'text/plain' });
    await get().attachNativeFileList([file]);
    get().enqueueComposerPrompt();
    const queued = get().queuedPrompts[0];
    await get().attachNativeFileList([file]);
    await get().selectThread('b');
    store.setState({ threads: [{ ...thread('a'), cuemeshSessionId: 'replacement' }, thread('b')] });
    await get().selectThread('a');
    expect(get().pendingFiles).toEqual([]);
    get().editQueuedPrompt(queued.id);
    expect(get().pendingFiles).toEqual([]);
  });

  it('preserves only the destination draft when deleting the selected conversation', async () => {
    vi.spyOn(client, 'deleteSession').mockResolvedValue(undefined);
    const ref = (sessionId: string) => ({ sessionId, title: sessionId, digest: sessionId, messageCount: 1 });
    store.setState({ pendingThreadRefs: [ref('kept')] });
    await get().selectThread('b');
    store.setState({ pendingThreadRefs: [ref('discarded')], composerText: 'queued in B' });
    get().enqueueComposerPrompt();
    store.setState({ pendingThreadRefs: [ref('private')] });
    await get().deleteThread('b');
    expect(get().activeThreadId).toBe('a');
    expect(get().pendingThreadRefs).toEqual([ref('kept')]);
    expect(get().queuedPrompts).toEqual([]);
  });

  it('does not append delayed selections to the next prompt after queuing', async () => {
    vi.spyOn(client, 'readWorkspaceFile').mockResolvedValue({ ...script, content: 'Only for this draft' });
    vi.spyOn(client, 'getSessionContextDigest').mockResolvedValue({
      session_id: 'past', title: 'Past', message_count: 1, formatted_digest: 'Private',
    });
    get().setComposerText('First');
    const pending = [get().attachWorkspaceFile(script), get().attachThreadRef('past')];
    get().enqueueComposerPrompt();
    get().setComposerText('Second');
    await Promise.all(pending);
    expect(get().pendingThreadRefs).toEqual([]);
    expect(get().pendingFiles).toEqual([]);
    expect(get().composerText).toBe('Second');
  });

  it('moves references into the queue with the message and restores them only for editing it', () => {
    const draft = {
      composerText: 'Review', quotedSelection: 'Original only',
      pendingThreadRefs: [{ sessionId: 'past', title: 'Past', digest: 'Private', messageCount: 1 }],
      pendingSkillIds: ['mesh'],
    };
    store.setState(draft);
    get().enqueueComposerPrompt();
    expect(get()).toMatchObject({ pendingThreadRefs: [], pendingSkillIds: [], quotedSelection: null });
    get().editQueuedPrompt(get().queuedPrompts[0].id);
    expect(get()).toMatchObject(draft);
  });

  it('keeps interrupted reads and uploads retryable only in the originating draft', async () => {
    const file = new File(['notes'], 'notes.txt', { type: 'text/plain' });
    const upload = vi.spyOn(client, 'uploadSessionImage').mockResolvedValue({ id: 'a'.repeat(32) });
    store.setState({ pendingImages: [screenshot] });
    const reading = get().attachNativeFileList([file]);
    const uploading = get().retryPendingImage(screenshot.id);
    const [selection] = get().pendingFiles;
    expect(selection.readState).toBe('reading');
    expect(get().pendingImages[0].uploadState).toBe('uploading');
    await Promise.all([get().selectThread('b'), reading, uploading]);
    expect(get().pendingImages).toEqual([]);
    expect(get().pendingFiles).toEqual([]);

    await get().selectThread('a');
    expect(get().pendingFiles).toMatchObject([{ id: selection.id, readState: 'failed' }]);
    expect(get().pendingImages).toEqual([screenshot]);
    await get().retryPendingFile(selection.id);
    await get().retryPendingImage(screenshot.id);
    expect(get().pendingFiles[0]).toMatchObject({ id: selection.id, previewContent: 'notes', readState: undefined });
    expect(upload.mock.calls.map(([request]) => request.sessionId)).toEqual(['session-a', 'session-a']);
    expect(get().pendingImages).toMatchObject([{
      id: screenshot.id, uploadedSessionId: 'session-a', uploadState: 'ready',
    }]);
    expect(get().attachmentDrafts).toEqual({});
  });

  it('rejects a late receipt after reconnect and coalesces repeated clicks on the next upload', async () => {
    store.setState({ pendingImages: [screenshot] });
    const revision = vi.spyOn(client, 'getConnectionRevision').mockReturnValue(3);
    const upload = vi.spyOn(client, 'uploadSessionImage')
      .mockResolvedValueOnce({ id: 'a'.repeat(32) })
      .mockResolvedValueOnce({ id: 'b'.repeat(32) });
    const first = get().retryPendingImage(screenshot.id);
    revision.mockReturnValue(4);
    await first;
    expect(get().pendingImages).toEqual([screenshot]);
    await Promise.all([get().retryPendingImage(screenshot.id), get().retryPendingImage(screenshot.id)]);
    expect(upload).toHaveBeenCalledTimes(2);
    expect(get().pendingImages).toMatchObject([{
      id: screenshot.id, uploadedImageId: 'b'.repeat(32), uploadedConnection: 4, uploadState: 'ready',
    }]);
  });
});

describe('retrying a persisted turn', () => {
  const ids = ['a'.repeat(32), 'b'.repeat(32)];
  const picture = (id: string) => ({
    id, name: id === ids[0] ? 'renders/front.png' : 'renders/side.png',
    data: screenshot.base64Data, mime_type: 'image/png' as const,
  });

  function loadFailedTurn(content: string, images: string[]) {
    const owner = thread('a');
    const [turn] = parsePersistedMessagesToTurns([{
      id: 'failed', session_id: owner.cuemeshSessionId, role: 'user', content,
      context: { attrs: { desktop_image_ids: images } },
    }], owner.agentId);
    owner.turns = [{ ...turn, errorText: 'Interrupted' }];
    store.setState({ threads: [owner, thread('b')], sendPrompt: vi.fn(), composerText: 'Unsent draft' });
    vi.spyOn(client, 'getSessionPolicy').mockRejectedValue(new SessionPolicyError('legacy'));
    vi.spyOn(client, 'getSessionImage').mockImplementation(async () => ({
      id: ids[0], name: 'renders/front.png', data: screenshot.base64Data, mime_type: 'image/png',
    }));
    vi.spyOn(client, 'getUnresolvedRuns').mockResolvedValue([]);
    vi.spyOn(client, 'getRun').mockResolvedValue({ id: 'run', session_id: owner.cuemeshSessionId, status: 'failed' });
  }

  it('requires every image to be readable before retrying an image-only prompt in source order', async () => {
    loadFailedTurn('', ids);
    const read = vi.spyOn(client, 'getSessionImage')
      .mockResolvedValueOnce(picture(ids[0]))
      .mockResolvedValueOnce({ ...picture(ids[1]), data: 'invalid' })
      .mockImplementation(async (_, id) => picture(id));

    await get().retryFailedTurn('failed');
    expect(get().sendPrompt).not.toHaveBeenCalled();
    expect(client.getUnresolvedRuns).not.toHaveBeenCalled();
    expect(get().threads[0].turns[0].errorText).toBe('Interrupted');
    await get().retryFailedTurn('failed');
    expect(read.mock.calls.map(([session, id]) => [session, id])).toEqual(
      [...ids, ...ids].map(id => ['session-a', id]),
    );
    expect(get().sendPrompt).toHaveBeenCalledExactlyOnceWith('front.png, side.png', expect.objectContaining({
      imageRefs: ids.map(id => expect.objectContaining({
        id, uploadedImageId: id, uploadedSessionId: 'session-a', uploadState: 'ready',
      })),
    }));
    expect(get().composerText).toBe('Unsent draft');
    expect(get().threads[0].turns[0].errorText).toBeUndefined();
  });

  it('does not retry a replaced failure with the same turn ID or a different image receipt', async () => {
    loadFailedTurn('Original', [ids[0]]);
    vi.spyOn(client, 'getSessionImage').mockResolvedValueOnce(picture(ids[1])).mockResolvedValueOnce(picture(ids[0]));
    await get().retryFailedTurn('failed');
    expect(get().sendPrompt).not.toHaveBeenCalled();
    expect(client.getUnresolvedRuns).not.toHaveBeenCalled();
    const pending = get().retryFailedTurn('failed');
    loadFailedTurn('Replacement', [ids[1]]);
    await pending;
    expect(get().sendPrompt).not.toHaveBeenCalled();
    expect(client.getUnresolvedRuns).not.toHaveBeenCalled();
  });

  it('does not use a receipt from another session instead of the persisted reference', async () => {
    loadFailedTurn('Retry', [ids[0]]);
    const original = get().threads[0];
    const foreign: AttachedImageRef = {
      ...screenshot, uploadedImageId: ids[1], uploadedSessionId: 'session-b',
      uploadedConnection: client.getConnectionRevision(), uploadState: 'ready',
    };
    store.setState({ threads: [{ ...original, turns: [{ ...original.turns[0], imageRefs: [foreign] }] }] });
    const read = vi.spyOn(client, 'getSessionImage').mockResolvedValue(picture(ids[0]));
    await get().retryFailedTurn('failed');
    expect(read).toHaveBeenCalledWith('session-a', ids[0], expect.any(AbortSignal));
    expect(get().sendPrompt).toHaveBeenCalledWith('Retry', expect.objectContaining({
      imageRefs: [expect.objectContaining({ uploadedImageId: ids[0], uploadedSessionId: 'session-a' })],
    }));
  });

  it('drops image reads from a previous connection before reconciling the run', async () => {
    loadFailedTurn('Retry', ids);
    const connection = vi.spyOn(client, 'getConnectionRevision').mockReturnValue(1);
    vi.spyOn(client, 'getSessionImage').mockImplementation(async (_, id) => picture(id));
    const retry = get().retryFailedTurn('failed');
    connection.mockReturnValue(2);
    await retry;
    expect(client.getUnresolvedRuns).not.toHaveBeenCalled();
    expect(get().sendPrompt).not.toHaveBeenCalled();
    expect(get().threads[0].turns[0].errorText).toBe('Interrupted');
  });

  it('rejects a reconciliation result after the same thread is rebound to another session', async () => {
    loadFailedTurn('Retry', []);
    let releaseReconciliation!: () => void;
    const reconciled = new Promise<void>(resolve => { releaseReconciliation = resolve; });
    vi.mocked(client.getUnresolvedRuns).mockImplementationOnce(async () => {
      await reconciled;
      return [];
    });
    const retry = get().retryFailedTurn('failed');
    await vi.waitFor(() => expect(client.getUnresolvedRuns).toHaveBeenCalledOnce());
    const replacement = { ...get().threads[0], cuemeshSessionId: 'replacement' };
    store.setState({ threads: [replacement] });
    releaseReconciliation();
    await retry;
    expect(get().sendPrompt).not.toHaveBeenCalled();
    expect(get().threads[0].turns[0].errorText).toBe('Interrupted');
  });

  it('dispatches the original request only once when two retries reconcile the same failure', async () => {
    loadFailedTurn('Inspect the mesh', []);
    await Promise.all([get().retryFailedTurn('failed'), get().retryFailedTurn('failed')]);
    expect(client.getUnresolvedRuns).toHaveBeenCalledOnce();
    expect(get().sendPrompt).toHaveBeenCalledExactlyOnceWith('Inspect the mesh', expect.objectContaining({ imageRefs: [] }));
    expect(get().threads[0].turns[0].errorText).toBeUndefined();
    expect(get().composerText).toBe('Unsent draft');
  });

  it('keeps the failure retryable if reconciliation rejects', async () => {
    loadFailedTurn('Inspect the mesh', []);
    vi.mocked(client.getUnresolvedRuns).mockRejectedValueOnce(new Error('Offline'));
    await get().retryFailedTurn('failed');
    expect(get().sendPrompt).not.toHaveBeenCalled();
    expect(get().threads[0].turns[0].errorText).toBe('Interrupted');
    await get().retryFailedTurn('failed');
    expect(get().sendPrompt).toHaveBeenCalledOnce();
  });

  it.each([
    { userText: 'Edited' }, { runId: 'replacement' }, { replySource: { attempt: 2 } },
    { errorText: 'New failure' }, { failedAtMs: 123 }, { errorText: undefined },
    { referenceImageIds: [ids[0]] }, { skillChips: ['different'] }, { quotedText: 'different' },
    { inputOwner: { sessionId: 'other', agentId: 'lead', connection: 1 } },
  ])('does not dispatch stale inputs when the failure changes during reconciliation %#', async change => {
    loadFailedTurn('Original', []);
    const retry = get().retryFailedTurn('failed');
    const owner = get().threads[0];
    const replacement = { ...owner.turns[0], ...change };
    store.setState({ threads: [{ ...owner, turns: [replacement] }] });
    await retry;
    expect(get().sendPrompt).not.toHaveBeenCalled();
    expect(get().threads[0].turns[0]).toBe(replacement);
  });
});
