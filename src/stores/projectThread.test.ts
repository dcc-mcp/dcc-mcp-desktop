import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cuemeshClient as client, type CueMeshRawSession } from '../api/cuemeshClient';
import type { CueMeshAgentProfile, WorkbenchThread } from '../types/workbench';
import { publishedCatalog } from './modelCatalog.fixture';
import { useExternalSessionsStore as external } from './useExternalSessionsStore';
import { useWorkbenchStore as store } from './useWorkbenchStore';

const initial = store.getState();
const initialExternal = external.getState();
const read = store.getState;
const revision = 14;
const stamp = '2026-12-21T14:01:00.123Z';
const folder = 'R:/Scenes/Light';
const serverPath = '\\\\?\\r:\\Scenes\\Light';
const scope = { revision, account: 'qa-session', userId: 'account-qa' };
const registry = { id: 'proj-light', title: 'Soft Light', path: folder, created_at: null };
const agent = (id: string): CueMeshAgentProfile => ({
  id, name: id, provider: null, avatar: null, description: '', instructions: '', model: null,
  role: id === 'base' ? 'lead' : 'helper', available: true, can_chat: true,
});
const draft = (id: string): WorkbenchThread => ({
  id, cuemeshSessionId: id, isDraft: true, agentId: 'artist', title: 'Draft',
  turns: [], running: false, eventCursor: -1, updatedAt: stamp,
});
const created = {
  id: 'ses_new', agent_id: 'artist', account_id: 'qa', status: 'open', project_dir: serverPath,
  git_branch: 'lighting', worktree_path: 'R:/trees/lighting', pinned: true, archived: false, updated_at: stamp,
};
const start = () => read().createProjectThread('artist', folder, revision);

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('Network disabled'); }));
  vi.spyOn(client, 'getConnectionRevision').mockReturnValue(revision);
  vi.spyOn(client, 'getDisplayAccountScope').mockResolvedValue(scope);
  vi.spyOn(client.projectRegistry, 'list').mockResolvedValue({ projects: [registry], canCreate: false });
  vi.spyOn(client, 'createSession').mockResolvedValue(created);
  vi.spyOn(client, 'discoverModelCatalog').mockResolvedValue(publishedCatalog('scoped'));
  vi.spyOn(client, 'updateSessionMeta').mockRejectedValue(new Error('No metadata writes'));
  vi.spyOn(client, 'startSessionRun').mockRejectedValue(new Error('No sends'));
  vi.spyOn(client, 'startPersonalRun').mockRejectedValue(new Error('No sends'));
  vi.spyOn(client.projectRegistry, 'create').mockRejectedValue(new Error('No project writes'));
  external.setState({ activeSession: { id: 'external' } as never, closeExternalSession: vi.fn() });
  store.setState({
    cuemeshOnline: true, bootstrapPhase: 'ready', liveRosterRevision: revision, workspaceMode: 'studio',
    cuemeshAgents: ['base', 'lead', 'artist'].map(agent), activeAgentId: 'artist', leadAgentId: 'lead',
    threads: [draft('draft:one'), draft('draft:two')], activeThreadId: 'draft:one', railView: 'home',
    modelCatalog: publishedCatalog('old'), pendingModelWrite: null, runtimeChangePending: false,
    draftProjectDir: 'R:/original', draftGitBranch: 'old', draftWorktreePath: 'R:/previous',
    composerText: 'in progress', draftsByThreadId: { 'draft:two': 'background' }, showToast: vi.fn(),
    composerVoiceMeta: { inputModality: 'voice_dictation', possibleHomophones: true },
    pendingFiles: [{ id: 'f', name: 'note', path: 'note', relativePath: 'note', ext: '', sizeBytes: 1, language: 'text' }],
    pendingImages: [{ id: 'i', name: 'image', kind: 'upload', mimeType: 'image/png', dataUrl: '', base64Data: '' }],
    pendingThreadRefs: [{ sessionId: 'qa', title: 'Note', messageCount: 1, digest: 'qa' }],
    pendingFeedRefs: [{ id: 'feed', title: 'Feed', linkText: '', linkUrl: '', topicTag: '', sourceKind: 'qa', summary: '' }],
    pendingDccRefs: ['sample'], pendingSkillIds: ['review'], quotedSelection: 'excerpt',
  });
});

afterEach(() => {
  expect(globalThis.fetch).not.toHaveBeenCalled();
  expect(client.updateSessionMeta).not.toHaveBeenCalled();
  expect(client.projectRegistry.create).not.toHaveBeenCalled();
  expect(client.startSessionRun).not.toHaveBeenCalled();
  expect(client.startPersonalRun).not.toHaveBeenCalled();
  store.setState(initial, true);
  external.setState(initialExternal, true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('verified runtime conversation', () => {
  const fresh = { id: 'ses_runtime', agent_id: 'codex', account_id: 'qa', status: 'open', updated_at: stamp };

  it('keeps unsaved input and attachments in a navigable local draft when selecting an existing chat', async () => {
    const thread = { ...draft('ses_target'), agentId: 'codex', isDraft: false };
    store.setState({ activeThreadId: null, newChatThreadId: null, threads: [thread], pendingDccRefs: [] });
    vi.spyOn(client, 'getSessionMessages').mockResolvedValue({ messages: [], event_cursor: 0 });
    const approvals = vi.spyOn(client, 'listSessionApprovals').mockResolvedValue([]);
    vi.spyOn(client, 'listRuns').mockResolvedValue([]);
    const before = read();
    await read().selectThread(thread.id, { focusComposer: true });
    expect(approvals.mock.calls.map(([sessionId]) => sessionId)).toEqual([thread.cuemeshSessionId]);
    const saved = read().threads.find(item => item.isDraft);
    expect(saved).toMatchObject({ agentId: 'artist', projectDir: before.draftProjectDir });
    expect(read().draftsByThreadId[saved!.id]).toBe(before.composerText);
    expect(read().attachmentDrafts[saved!.id].images).toEqual(before.pendingImages);
    expect(read().navHistory.some(entry => entry.threadId === saved!.id)).toBe(true);
    expect(read().pendingImages).toEqual([]);
    expect(read().composerText).toBe('');
    await read().selectThread(saved!.id);
    expect(read().composerText).toBe(before.composerText);
    expect(read().pendingImages).toEqual(before.pendingImages);
    expect(client.createSession).not.toHaveBeenCalled();
  });

  it('keeps unsent local attachments on a blank switch without reusing an upload or grant', async () => {
    const [image] = read().pendingImages;
    store.setState({ pendingImages: [
      { ...image, base64Data: 'raw', uploadedSessionId: 'prior', uploadedImageId: 'remote', uploadState: 'ready' },
      { ...image, id: 'v', kind: 'viewport' },
    ] });
    const before = read();
    vi.mocked(client.createSession).mockResolvedValueOnce(fresh);
    const model = { value: 'choice', label: 'Choice' };
    expect(await read().createRuntimeThread('codex', revision, () => true, { keepDraft: true, model })).toBe(fresh.id);
    expect(read().pendingDestinationModel).toEqual({ model, owner: JSON.stringify([revision, 'codex', fresh.id, fresh.id]) });
    expect(read().composerText).toBe(before.composerText);
    expect(read().pendingFiles).toEqual(before.pendingFiles);
    expect(read().pendingImages).toEqual([{ ...image, base64Data: 'raw' }]);
    expect(read().pendingDccRefs).toEqual([]);
    expect(read().pendingSkillIds).toEqual([]);
    expect(read().pendingThreadRefs).toEqual([]);
    expect(read().attachmentDrafts[before.activeThreadId!].images[0].uploadedImageId).toBe('remote');
  });

  it('switches only after confirmation and preserves the old draft without carrying the project or attachments', async () => {
    const before = read();
    vi.mocked(client.createSession).mockResolvedValueOnce(fresh);
    expect(await read().createRuntimeThread('codex', revision, () => true)).toBe(fresh.id);
    expect(client.createSession).toHaveBeenCalledExactlyOnceWith('codex');
    expect(client.projectRegistry.list).not.toHaveBeenCalled();
    expect(read()).toMatchObject({ activeThreadId: fresh.id, activeAgentId: 'codex',
      draftProjectDir: '', draftGitBranch: '', draftWorktreePath: '',
      composerText: '', pendingFiles: [], pendingImages: [], pendingDccRefs: [], pendingSkillIds: [],
    });
    expect(read().threads.some(t => t.id === before.activeThreadId)).toBe(true);
    expect(read().draftsByThreadId[before.activeThreadId!]).toBe(before.composerText);
    expect(read().attachmentDrafts[before.activeThreadId!].files).toEqual(before.pendingFiles);
    expect(client.discoverModelCatalog).toHaveBeenCalledWith('codex', fresh.id, 'codex', true);
  });

  it.each(['rejected','different-owner','unrequested-project','stale','reconnected','late-draft'])(
    'keeps the old composer when a runtime session is %s', async failure => {
      let active = true;
      const before = read();
      vi.mocked(client.createSession).mockImplementationOnce(async () => {
        if (failure === 'rejected') throw new Error('denied');
        if (failure === 'stale') active = false;
        if (failure === 'late-draft') read().setComposerText('new words');
        if (failure === 'reconnected') vi.mocked(client.getConnectionRevision).mockReturnValue(revision + 1);
        if (failure === 'different-owner') return { ...fresh, agent_id: 'other' };
        if (failure === 'unrequested-project') return { ...fresh, project_dir: serverPath };
        return fresh;
      });
      expect(await read().createRuntimeThread('codex', revision, () => active)).toBeNull();
      expect(read().activeThreadId).toBe(before.activeThreadId);
      expect(read().activeAgentId).toBe(before.activeAgentId);
      expect(read().modelCatalog).toBe(before.modelCatalog);
      expect(read().pendingImages).toEqual(before.pendingImages);
      expect(read().composerText).toBe(failure === 'late-draft' ? 'new words' : before.composerText);
      expect(client.createSession).toHaveBeenCalledTimes(1);
      expect(client.discoverModelCatalog).not.toHaveBeenCalled();
    },
  );
});

describe('registered project chat', () => {
  it('uses the registered spelling for the request and retains the returned directory and original server title', async () => {
    const registered = { ...registry, path: serverPath };
    vi.mocked(client.projectRegistry.list).mockResolvedValueOnce({ projects: [registered], canCreate: false });
    vi.mocked(client.createSession).mockResolvedValueOnce({ id: 'fresh', status: 'open', agent_id: 'artist',
      title: 'Shot review', project_dir: 'r:/scenes/Light/', updated_at: stamp });
    vi.mocked(client.getDisplayAccountScope).mockResolvedValue({ revision, account: 'local-qa', userId: 'local' });
    expect(await start()).toBe('fresh');
    expect(client.createSession).toHaveBeenCalledExactlyOnceWith('artist', { projectDir: serverPath });
    expect(read().threads[0]).toMatchObject({ title: 'Shot review', projectDir: 'r:/scenes/Light/',
      worktreePath: undefined, gitBranch: undefined, updatedAt: stamp, pinned: false, archived: false });
  });

  it('matches POSIX directories case-sensitively and refuses a conflicting spelling', async () => {
    const path = '/shots/Lighting';
    vi.mocked(client.projectRegistry.list).mockResolvedValue({ projects: [{ ...registry, path }], canCreate: true });
    expect(await read().createProjectThread('artist', '/shots/lighting', revision)).toBeNull();
    expect(client.createSession).not.toHaveBeenCalled();
    vi.mocked(client.createSession).mockResolvedValueOnce({ ...created, project_dir: '/shots/lighting' });
    expect(await read().createProjectThread('artist', path, revision)).toBeNull();
    expect(client.createSession).toHaveBeenCalledOnce();
    expect(client.discoverModelCatalog).not.toHaveBeenCalled();
  });

  it('saves input typed while waiting and suppresses a duplicate click', async () => {
    vi.mocked(client.createSession).mockImplementationOnce(async () => {
      read().setComposerText('just typed');
      return created;
    });
    const pending = start();
    expect(await start()).toBeNull();
    expect(await pending).toBe(created.id);
    expect(read().draftsByThreadId['draft:one']).toBe('just typed');
    expect(client.createSession).toHaveBeenCalledOnce();
    expect(client.projectRegistry.list).toHaveBeenCalledOnce();
  });

  it.each(['agent', 'mode', 'new-thread', 'draft', 'navigation', 'roster', 'registry-owner', 'external'])(
    'cancels a pending lookup before creation on changed %s', async condition => {
      vi.mocked(client.projectRegistry.list).mockImplementationOnce(async () => {
        if (condition === 'agent') store.setState({ activeAgentId: 'lead' });
        if (condition === 'mode') store.setState({ workspaceMode: 'grok-bots' });
        if (condition === 'new-thread') store.setState(s => ({ threads: [draft('draft:next'), ...s.threads] }));
        if (condition === 'draft') store.setState(s => ({ draftGeneration: s.draftGeneration + 1 }));
        if (condition === 'navigation') store.setState({ activeThreadId: 'draft:two' });
        if (condition === 'roster') store.setState({ liveRosterRevision: undefined });
        if (condition === 'registry-owner') store.setState({ cuemeshAgents: [agent('artist')] });
        if (condition === 'external') external.setState({ activeSession: null });
        return { projects: [registry], canCreate: true };
      });
      expect(await start()).toBeNull();
      expect(client.createSession).not.toHaveBeenCalled();
      expect(external.getState().closeExternalSession).not.toHaveBeenCalled();
    },
  );

  it.each(['account', 'reconnect', 'late-collision', 'agent', 'external', 'new-thread', 'conflict'])(
    'does not navigate, clear drafts or retry on %s after submission', async condition => {
      if (condition === 'account') vi.mocked(client.getDisplayAccountScope).mockResolvedValueOnce(scope)
        .mockResolvedValueOnce({ ...scope, account: 'different' });
      if (condition === 'late-collision') vi.mocked(client.getDisplayAccountScope).mockResolvedValueOnce(scope)
        .mockImplementationOnce(async () => {
          store.setState(s => ({ threads: [...s.threads, { ...draft('other'), cuemeshSessionId: created.id }] }));
          return scope;
        });
      vi.mocked(client.createSession).mockImplementationOnce(async () => {
        if (condition === 'reconnect') vi.mocked(client.getConnectionRevision).mockReturnValue(revision + 1);
        if (condition === 'agent') store.setState({ activeAgentId: 'base' });
        if (condition === 'external') external.setState({ activeSession: { id: 'different' } as never });
        if (condition === 'new-thread') store.setState(s => ({ threads: [draft('draft:elsewhere'), ...s.threads] }));
        if (condition === 'conflict') throw new Error('CueMesh HTTP 409 (/api/v1/sessions): private detail');
        return created;
      });
      expect(await start()).toBeNull();
      expect(client.createSession).toHaveBeenCalledOnce();
      expect(read()).toMatchObject({ activeThreadId: 'draft:one', composerText: 'in progress' });
      expect(read().showToast).not.toHaveBeenCalled();
      expect(client.discoverModelCatalog).not.toHaveBeenCalled();
      expect(external.getState().closeExternalSession).not.toHaveBeenCalled();
    },
  );

  it.each(['reconnect', 'newer-request', 'switch-thread', 'wrong-scope', 'offline'])(
    'keeps a successful navigation independent from %s during model discovery', async condition => {
      const newer = publishedCatalog('newer');
      vi.mocked(client.discoverModelCatalog).mockImplementationOnce(async () => {
        if (condition === 'reconnect') vi.mocked(client.getConnectionRevision).mockReturnValue(revision + 1);
        if (condition === 'newer-request') store.setState(s => ({ modelCatalogRequestId: s.modelCatalogRequestId + 1 }));
        if (condition === 'switch-thread') store.setState({ activeThreadId: 'draft:two' });
        if (condition === 'wrong-scope') vi.spyOn(client, 'isCurrentModelCatalog').mockReturnValue(false);
        store.setState({ modelCatalog: newer });
        if (condition === 'offline') throw new Error('unavailable');
        return publishedCatalog('late');
      });
      expect(await start()).toBe(created.id);
      expect(read().modelCatalog).toBe(newer);
      expect(client.createSession).toHaveBeenCalledOnce();
      expect(external.getState().closeExternalSession).toHaveBeenCalledOnce();
    },
  );
  it.each(['studio', 'grok-bots', 'muse'] as const)('creates a fresh session for the selected %s agent', async workspaceMode => {
    const recipient = workspaceMode === 'muse' ? 'lead' : 'artist';
    store.setState({ workspaceMode });
    vi.mocked(client.createSession).mockResolvedValueOnce({ ...created, agent_id: recipient });
    const before = read();
    expect(await read().createProjectThread(recipient, folder, revision)).toBe(created.id);
    expect(client.projectRegistry.list).toHaveBeenCalledWith({ leadId: 'base', connectionRevision: revision });
    expect(client.createSession).toHaveBeenCalledExactlyOnceWith(recipient, { projectDir: folder });
    expect(read().threads[0]).toMatchObject({
      id: created.id, cuemeshSessionId: created.id, agentId: recipient, title: 'Light',
      projectDir: serverPath, gitBranch: 'lighting', worktreePath: created.worktree_path,
      updatedAt: stamp, pinned: true, archived: false, historyLoaded: true, turns: [], running: false, eventCursor: -1,
    });
    expect(read().threads.slice(1)).toEqual(before.threads);
    expect(read()).toMatchObject({
      activeThreadId: created.id, newChatThreadId: created.id, activeAgentId: recipient, railView: 'home',
      composerFocusSeq: before.composerFocusSeq + 1, draftGeneration: before.draftGeneration + 1,
      draftProjectDir: 'R:/original', draftGitBranch: 'old', draftWorktreePath: 'R:/previous',
      composerText: '', composerVoiceMeta: null, pendingFiles: [], pendingImages: [], pendingThreadRefs: [],
      pendingFeedRefs: [], pendingDccRefs: [], pendingSkillIds: [], quotedSelection: null,
      modelCatalog: { currentModel: 'scoped' },
    });
    expect(read().draftsByThreadId).toEqual({ 'draft:one': 'in progress', 'draft:two': 'background' });
    expect(read().voiceDraftsByThreadId['draft:one']).toEqual(before.composerVoiceMeta);
    expect(read().attachmentDrafts['draft:one']).toMatchObject({
      owner: { agentId: 'artist', sessionId: 'draft:one', connection: revision },
      files: before.pendingFiles, images: before.pendingImages,
      references: { pendingThreadRefs: before.pendingThreadRefs, pendingFeedRefs: before.pendingFeedRefs,
        pendingDccRefs: ['sample'], pendingSkillIds: ['review'], quotedSelection: 'excerpt' },
    });
    expect(client.discoverModelCatalog).toHaveBeenCalledWith(recipient, created.id, undefined, recipient !== 'artist');
    expect(external.getState().closeExternalSession).toHaveBeenCalledOnce();
  });

  it('keeps unthreaded input under a separate restorable draft on the original agent', async () => {
    store.setState({ activeThreadId: null, workspaceMode: 'muse' });
    vi.mocked(client.createSession).mockResolvedValueOnce({ ...created, agent_id: 'lead' });
    expect(await read().createProjectThread('lead', folder, revision)).toBe(created.id);
    const saved = read().threads.find(t => t.isDraft && !['draft:one', 'draft:two'].includes(t.id))!;
    expect(saved).toMatchObject({ agentId: 'artist', isDraft: true });
    expect(read().draftsByThreadId[saved.id]).toBe('in progress');
    await read().navigateBack();
    expect(read()).toMatchObject({ activeThreadId: saved.id, activeAgentId: 'artist',
      composerText: 'in progress', pendingImages: [{ id: 'i' }], pendingFiles: [{ id: 'f' }],
      composerVoiceMeta: { inputModality: 'voice_dictation' }, quotedSelection: 'excerpt' });
  });

  it('reaches the original draft through Back after a project launch without preexisting navigation history', async () => {
    expect(await start()).toBe(created.id);
    await read().navigateBack();
    expect(read()).toMatchObject({
      activeThreadId: 'draft:one', composerText: 'in progress', quotedSelection: 'excerpt',
      pendingThreadRefs: [{ sessionId: 'qa' }], pendingFeedRefs: [{ id: 'feed' }], pendingSkillIds: ['review'],
    });
    expect(client.createSession).toHaveBeenCalledOnce();
  });

  it('refuses a denied registry without creating another project or exposing the server error', async () => {
    vi.mocked(client.projectRegistry.list).mockRejectedValueOnce(new Error('access denied: private path'));
    expect(await start()).toBeNull();
    expect(client.createSession).not.toHaveBeenCalled();
    expect(read().showToast).not.toHaveBeenCalled();
    expect(external.getState().closeExternalSession).not.toHaveBeenCalled();
  });

  it.each(['', 'relative', 'R:relative', 'R:/', '/foo/../bar', '/foo/./bar', 'file:///work', 'https://invalid',
    ' R:/project', 'R:/project ', 'R:/bad\nname', 'R:/path:stream', 'R:/project/../scene', 'R:\\bad.\\scene',
    'R:/CON/scene', '\\\\host\\share\\scene', '\\\\?\\UNC\\host\\share', '\\\\.\\pipe\\name', '//host/share'])(
    'refuses malformed or non-local directory %# before any call', async value => {
      expect(await read().createProjectThread('artist', value, revision)).toBeNull();
      expect(client.projectRegistry.list).not.toHaveBeenCalled();
      expect(client.createSession).not.toHaveBeenCalled();
    },
  );

  it.each(['offline', 'starting', 'wrong-mode-agent', 'stale-roster', 'changed-connection', 'unknown', 'disabled',
    'offline-agent', 'pending', 'no-chat', 'no-owner', 'duplicate-agent', 'unregistered', 'missing-account'])(
    'does not create on %s', async condition => {
      const agents = read().cuemeshAgents;
      if (condition === 'offline') store.setState({ cuemeshOnline: false });
      if (condition === 'starting') store.setState({ bootstrapPhase: 'syncing' });
      if (condition === 'wrong-mode-agent') store.setState({ workspaceMode: 'muse' });
      if (condition === 'stale-roster') store.setState({ liveRosterRevision: revision - 1 });
      if (condition === 'changed-connection') vi.mocked(client.getConnectionRevision).mockReturnValue(revision + 1);
      if (condition === 'unknown') store.setState({ cuemeshAgents: agents.slice(0, 2) });
      if (condition === 'disabled') store.setState({ cuemeshAgents: agents.map(a => ({ ...a, enabled: false })) });
      if (condition === 'offline-agent') store.setState({ cuemeshAgents: agents.map(a => ({ ...a, available: false })) });
      if (condition === 'pending') store.setState({ cuemeshAgents: agents.map(a => ({ ...a, available_pending: true })) });
      if (condition === 'no-chat') store.setState({ cuemeshAgents: agents.map(a => ({ ...a, can_chat: false })) });
      if (condition === 'no-owner') store.setState({ cuemeshAgents: agents.slice(1) });
      if (condition === 'duplicate-agent') store.setState({ cuemeshAgents: [...agents, agent('artist')] });
      if (condition === 'unregistered') vi.mocked(client.projectRegistry.list).mockResolvedValueOnce({ projects: [], canCreate: true });
      if (condition === 'missing-account') vi.mocked(client.getDisplayAccountScope).mockResolvedValueOnce(null);
      expect(await start()).toBeNull();
      expect(client.createSession).not.toHaveBeenCalled();
      expect(read().activeThreadId).toBe('draft:one');
    },
  );

  it.each([
    { id: '' }, { id: 'draft:new' }, { id: 'personal_artist' }, { id: 'bad/route' }, { id: '..' }, { id: '__proto__' },
    { id: 'draft:two' }, { id: 'alias' }, { id: 'saved' }, { id: 'hidden' }, { session_id: 'other' },
    { account_id: 'other' }, { agent_id: 'base' }, { archived: true }, { pinned: 'yes' }, { status: 'closed' },
    { external_id: 'external' }, { project_dir: '' }, { project_dir: null }, { project_dir: 'R:/Scenes/Other' },
    { worktree_path: '../other' }, { git_branch: 1 }, { updated_at: 'invalid' }, { thread_kind: 'voice' },
    { has_voice: true }, { source: 'import' }, { account_id: '' }, { id: 'invalid#key' },
  ])('rejects invalid or conflicting creation receipt %# without moving drafts', async patch => {
    store.setState(s => ({ threads: [...s.threads, { ...draft('alias'), cuemeshSessionId: 'saved', isDraft: false }],
      draftsByThreadId: { ...s.draftsByThreadId, hidden: 'private' } }));
    const before = read();
    vi.mocked(client.createSession).mockResolvedValueOnce({ ...created, ...patch } as CueMeshRawSession);
    expect(await start()).toBeNull();
    expect(read()).toBe(before);
    expect(external.getState().closeExternalSession).not.toHaveBeenCalled();
    expect(client.discoverModelCatalog).not.toHaveBeenCalled();
  });
});
