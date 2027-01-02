import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cuemeshClient as client } from '../api/cuemeshClient';
import { SessionPolicyError, type SessionPolicy } from '../api/sessionPolicy';
import { invalidateSessionPolicy, useSessionPolicyStore } from './sessionPolicy';
import { publishedCatalog } from './modelCatalog.fixture';
import { useWorkbenchStore as store } from './useWorkbenchStore';
import { stageChoice } from './nextSessionChoice';
import { submitDirectText } from './directText';

vi.mock('../api/workbenchCommands', async load => ({
  ...await load<typeof import('../api/workbenchCommands')>(),
  discoverLiveDccs: vi.fn(async () => []),
  emitBuddyEvent: vi.fn(async () => true),
}));

const initial = store.getState();
const personal = 'personal_voxy-lead';
const get = store.getState;
const plan = { permission_mode: 'read-only', sandbox: 'read-only', approval_policy: 'on-request' };
function managed(session: string): SessionPolicy {
  return {
    session_id: session, account_id: 'default', provider: 'codex-app-server', revision: 4, sync_state: 'configured',
    configured: plan, desired: { permission_mode: 'plan' }, effective: null, revoked: false, proven_callable: false,
    capabilities: {
      provider: 'codex-app-server', can_apply_approval_policy: true, can_apply_sandbox: true,
      can_apply_permission_mode: true, can_readback_native: true,
      supported_permission_modes: ['read-only', 'workspace-write'], supported_permission_aliases: ['plan', 'approval', 'workspace-write'],
      supported_sandboxes: ['read-only', 'workspace-write'], supported_approval_policies: ['on-request'],
    },
  };
}

function select(id: string, running = false) {
  store.setState({
    threads: [{ id, cuemeshSessionId: id, agentId: 'voxy-lead', updatedAt: '', title: 'QA',
      running, activeRunId: running ? 'run-qa' : undefined, turns: [], eventCursor: -1 }],
    activeThreadId: id, activeAgentId: 'voxy-lead', leadAgentId: 'voxy-lead',
    modelCatalog: publishedCatalog('qa'), composerText: 'original draft', permissionMode: 'auto',
    cuemeshRuntimes: [{ agent_id: 'voxy-lead', entrypoints: { acp: { protocol: 'codex-app-server' } } }],
    showToast: vi.fn(), refreshActiveLanes: vi.fn(), instances: [], autoFollowDccViewport: false,
  });
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('No real HTTP'); }));
  vi.spyOn(client, 'postTraceLog').mockResolvedValue(undefined);
  vi.spyOn(client, 'getSessionPolicy').mockImplementation(async scope => managed(scope.sessionId));
  vi.spyOn(client, 'updateSessionPolicy');
  vi.spyOn(client, 'startSessionRun').mockRejectedValue(new Error('Fixture boundary'));
  vi.spyOn(client, 'startPersonalRun').mockRejectedValue(new Error('Fixture boundary'));
  vi.spyOn(client, 'steerPersonalRun').mockRejectedValue(new Error('Fixture boundary'));
});

afterEach(() => {
  store.setState(initial, true);
  useSessionPolicyStore.getState().clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('scoped workbench dispatch', () => {
  it('keeps references local when policy proof is denied before upload', async () => {
    select('work');
    const image = { id: 'image', kind: 'upload' as const, name: 'sample.png', mimeType: 'image/png',
      dataUrl: 'data:image/png;base64,AA==', base64Data: 'AA==' };
    store.setState({ pendingImages: [image] });
    const upload = vi.spyOn(client, 'uploadSessionImage').mockResolvedValue({ id: 'uploaded' });
    vi.mocked(client.getSessionPolicy).mockRejectedValueOnce(new SessionPolicyError('forbidden'));
    await get().sendPrompt();
    expect(upload).not.toHaveBeenCalled();
    expect(client.startSessionRun).not.toHaveBeenCalled();
    expect(get().pendingImages).toEqual([image]);
  });

  it('refuses a missing policy route after a managed attachment upload', async () => {
    select('work');
    store.setState({ pendingImages: [{ id: 'image', kind: 'upload', name: 'sample.png', mimeType: 'image/png',
      dataUrl: 'data:image/png;base64,AA==', base64Data: 'AA==' }] });
    const upload = vi.spyOn(client, 'uploadSessionImage').mockImplementation(async () => {
      vi.mocked(client.getSessionPolicy).mockRejectedValue(new SessionPolicyError('legacy'));
      return { id: 'a'.repeat(32) };
    });
    await get().sendPrompt();
    expect(upload).toHaveBeenCalledOnce();
    expect(client.getSessionPolicy).toHaveBeenCalledTimes(2);
    expect(client.startSessionRun).not.toHaveBeenCalled();
    expect(get().composerText).toBe('original draft');
  });

  it('does not bypass a revoked existing session when its catalog lacks a preference scope', async () => {
    select('work');
    store.setState({ cuemeshRuntimes: [], liveRosterRevision: undefined });
    vi.mocked(client.getSessionPolicy).mockResolvedValueOnce({ ...managed('work'), revoked: true, sync_state: 'revoked' });
    await get().sendPrompt();
    expect(client.getSessionPolicy).toHaveBeenCalledOnce();
    expect(client.startSessionRun).not.toHaveBeenCalled();
    expect(get().composerText).toBe('original draft');
  });

  it('refreshes a displayed session after the native turn advances its revision', async () => {
    select('work');
    const scope = { sessionId: 'work', agentId: 'voxy-lead', connectionRevision: client.getConnectionRevision() };
    await useSessionPolicyStore.getState().load(scope);
    vi.mocked(client.startSessionRun).mockResolvedValueOnce({
      id: 'run-qa', session_id: 'work', agent_id: scope.agentId, status: 'running',
    } as never);
    vi.spyOn(client, 'watchSessionRun').mockImplementationOnce(async () => {
      vi.mocked(client.getSessionPolicy).mockResolvedValue({
        ...managed('work'), revision: 6, last_source: 'native_readback', effective: plan, sync_state: 'effective', proven_callable: true,
      });
      return { id: 'run-qa', status: 'completed', output: 'ok' } as never;
    });
    vi.spyOn(client, 'getSessionMessages').mockResolvedValue({ messages: [], event_cursor: -1 });
    await get().sendPrompt();
    expect(useSessionPolicyStore.getState().state.policy).toMatchObject({
      revision: 6, sync_state: 'effective', proven_callable: true,
    });
    expect(client.updateSessionPolicy).not.toHaveBeenCalled();
  });

  it('keeps a second draft out of dispatch until a staged choice survives policy refresh', async () => {
    select('work');
    const scope = { sessionId: 'work', agentId: 'voxy-lead', connectionRevision: client.getConnectionRevision() };
    const catalog = { ...publishedCatalog('qa'), currentModel: 'first', sessionManaged: true,
      modelConfigId: 'model', source: 'acp_options' as const, models: [
        { value: 'first', label: 'First' }, { value: 'second', label: 'Second' },
      ] };
    store.setState({ modelCatalog: catalog, cuemeshOnline: true });
    // Changing the connection invalidates policy snapshots. Read it only once online.
    await useSessionPolicyStore.getState().load(scope);
    expect(useSessionPolicyStore.getState().state.status).toBe('ready');
    vi.spyOn(client, 'isCurrentModelCatalog').mockReturnValue(true);
    vi.spyOn(client, 'discoverModelCatalog').mockResolvedValue(catalog);
    vi.spyOn(client, 'rememberModelSelection').mockImplementation(() => {});
    const change = vi.spyOn(client, 'changeSessionChoice').mockResolvedValue({
      catalog: { ...catalog, currentModel: 'second' }, resolvedDefault: false,
    });
    const run = { id: 'run-qa', session_id: 'work', agent_id: scope.agentId, status: 'running' };
    vi.mocked(client.startSessionRun).mockResolvedValueOnce(run);
    let release!: (policy: SessionPolicy) => void;
    const waiting = new Promise<SessionPolicy>(resolve => { release = resolve; });
    let startRefresh!: () => void;
    const refreshing = new Promise<void>(resolve => { startRefresh = resolve; });
    const refresh = vi.fn(() => { startRefresh(); return waiting; });
    vi.spyOn(client, 'getSessionMessages').mockResolvedValue({ messages: [], event_cursor: -1 });
    const watching = vi.spyOn(client, 'watchSessionRun').mockImplementationOnce(async () => {
      expect(stageChoice(get(), run.id, 'model', 'second')).toBeDefined();
      vi.mocked(client.getSessionPolicy).mockImplementationOnce(refresh);
      return { ...run, status: 'completed', output: 'ok' } as never;
    });
    const sending = get().sendPrompt();
    try {
      await Promise.race([refreshing, sending]);
      expect(watching).toHaveBeenCalledOnce();
      expect(get().threads[0]?.turns.at(-1)?.errorText).toBeFalsy();
      expect(refresh).toHaveBeenCalledOnce();
      expect(get().pendingModelWrite).toBe(scope.agentId);
      get().setComposerText('second draft');
      await submitDirectText(get().sendPrompt);
      expect(client.startSessionRun).toHaveBeenCalledOnce();
      expect(get().composerText).toBe('second draft');
      expect(change).not.toHaveBeenCalled();
    } finally {
      release({ ...managed('work'), revision: 6, last_source: 'native_readback',
        effective: plan, sync_state: 'effective', proven_callable: true });
      await sending;
    }
    expect(change).toHaveBeenCalledExactlyOnceWith(scope.agentId, scope.sessionId, 'model', 'second');
    expect(get().modelCatalog.currentModel).toBe('second');
    expect(get().pendingModelWrite).toBeNull();
    expect(get().composerText).toBe('second draft');
  });

  it('does not cancel a running non-personal task before verifying the replacement policy', async () => {
    select('work', true);
    const stop = vi.spyOn(get(), 'cancelLaneRun').mockResolvedValue(undefined);
    vi.mocked(client.getSessionPolicy).mockResolvedValueOnce({ ...managed('work'), revoked: true, sync_state: 'revoked' });
    await get().steerActiveTurn(undefined, 'preempt');
    expect(stop).not.toHaveBeenCalled();
    expect(get().composerText).toBe('original draft');
    expect(client.startSessionRun).not.toHaveBeenCalled();
  });

  it('does not submit a permission changed while a policy read is pending', async () => {
    select('work');
    vi.mocked(client.getSessionPolicy).mockImplementationOnce(async () => {
      store.setState({ permissionMode: 'approval' });
      return managed('work');
    });
    await get().sendPrompt();
    expect(client.startSessionRun).not.toHaveBeenCalled();
    expect(get().composerText).toBe('original draft');
  });

  it('never treats an account or session outage as legacy after managed policy was observed', async () => {
    select('work');
    await useSessionPolicyStore.getState().load({ sessionId: 'work', agentId: 'voxy-lead', connectionRevision: client.getConnectionRevision() });
    vi.mocked(client.getSessionPolicy).mockRejectedValueOnce(new SessionPolicyError('legacy'));
    await get().sendPrompt();
    expect(client.startSessionRun).not.toHaveBeenCalled();
    expect(useSessionPolicyStore.getState().state.status).toBe('unavailable');
  });

  it('retains the unsent original and its files when the user edits during an unsafe policy read', async () => {
    select('work');
    const file = { id: 'f', name: 'note', path: 'note', relativePath: 'note', ext: '', sizeBytes: 1, language: 'text' };
    store.setState({ pendingFiles: [file] });
    vi.mocked(client.getSessionPolicy).mockImplementationOnce(async () => {
      get().setComposerText('a newer draft');
      throw new SessionPolicyError('unsafe');
    });
    await get().sendPrompt();
    expect(get().composerText).toBe('a newer draft');
    expect(get().threads[0].turns).toHaveLength(1);
    expect(get().threads[0].turns[0]).toMatchObject({
      userText: 'original draft', localUnsent: true, streaming: false, fileRefs: [file],
    });
    expect(get().threads[0].running).toBe(false);
    expect(client.startSessionRun).not.toHaveBeenCalled();
  });

  it('preserves the draft on a revoked, unavailable, unsafe or unconfirmed policy', async () => {
    for (const change of [
      { revoked: true }, { sync_state: 'drift' }, { sync_state: 'pending' }, { sync_state: 'rejected' },
      { provider: 'claude-cli' }, { configured: { ...plan, approval_policy: 'never' } },
      { capabilities: { ...managed('work').capabilities, can_readback_native: false } },
    ]) {
      select('work');
      vi.mocked(client.getSessionPolicy).mockResolvedValueOnce({ ...managed('work'), ...change } as SessionPolicy);
      await get().sendPrompt();
      expect(get().composerText).toBe('original draft');
      expect(get().threads[0].running).toBe(false);
    }
    select('work');
    vi.mocked(client.getSessionPolicy).mockRejectedValueOnce(new Error('private upstream detail'));
    await get().sendPrompt();
    expect(get().composerText).toBe('original draft');
    expect(get().threads[0].turns.at(-1)?.errorText).not.toContain('private upstream');
    expect(client.startSessionRun).not.toHaveBeenCalled();
    expect(client.updateSessionPolicy).not.toHaveBeenCalled();
  });

  it('does not borrow a new permission or agent while steering', async () => {
    select(personal, true);
    vi.mocked(client.getSessionPolicy).mockImplementationOnce(async () => {
      store.setState({ permissionMode: 'approval' });
      return managed(personal);
    });
    await get().steerActiveTurn(undefined, 'preempt');
    expect(client.steerPersonalRun).not.toHaveBeenCalled();
    expect(get().composerText).toBe('original draft');
    expect(get().threads[0].turns).toEqual([]);
  });

  it('keeps legacy service overrides bounded on both send and steer', async () => {
    vi.mocked(client.getSessionPolicy).mockRejectedValue(new SessionPolicyError('legacy'));
    select('work');
    await get().sendPrompt();
    expect(vi.mocked(client.startSessionRun).mock.calls[0][0].options.permission_mode).toBe('workspace-write');
    select(personal, true);
    store.setState({ permissionMode: 'approval' });
    await get().steerActiveTurn();
    expect(vi.mocked(client.steerPersonalRun).mock.calls[0][0].options.permission_mode).toBe('approval');
    expect(client.updateSessionPolicy).not.toHaveBeenCalled();
  });

  it.each(['missing', 'changed runtime', 'wrong provider'])('blocks unverified WorkBuddy modes on %s', async issue => {
    select('work');
    store.setState({
      cuemeshAgents: [{ id: 'voxy-lead', type: 'workbuddy' } as never],
      cuemeshRuntimes: [{ agent_id: 'voxy-lead', entrypoints: { acp: { protocol: 'acp', available: true } } }],
    });
    if (issue !== 'wrong provider') vi.mocked(client.getSessionPolicy).mockRejectedValueOnce(new SessionPolicyError('legacy'));
    const options = vi.spyOn(client, 'requestAcpOptions').mockImplementation(async () => {
      if (issue === 'changed runtime') store.setState({
        cuemeshRuntimes: [{ agent_id: 'voxy-lead', entrypoints: {
          acp: { protocol: 'acp', available: true, transport: 'workbuddy-enterprise-acp' },
        } }],
      });
      return { configOptions: issue === 'missing' ? [] : [{
        id: 'mode', type: 'select', category: 'mode', currentValue: 'workspace-write', options: [{ value: 'workspace-write' }],
      }] };
    });
    await get().sendPrompt();
    expect(options).toHaveBeenCalledTimes(issue === 'wrong provider' ? 0 : 1);
    expect(client.startSessionRun).not.toHaveBeenCalled();
    expect(get().composerText).toBe('original draft');
  });

  it('never writes the legacy auto alias to a native ACP option', async () => {
    select('work');
    store.setState({
      cuemeshAgents: [{ id: 'voxy-lead', type: 'workbuddy' } as never],
      cuemeshRuntimes: [{ agent_id: 'voxy-lead', entrypoints: { acp: { protocol: 'acp', available: true } } }],
    });
    vi.mocked(client.getSessionPolicy).mockRejectedValueOnce(new SessionPolicyError('legacy'));
    const available = (currentValue: string) => ({ configOptions: [{
      id: 'mode', type: 'select', category: 'mode', currentValue, options: ['default', 'auto', 'workspace-write'].map(value => ({ value })),
    }] });
    const options = vi.spyOn(client, 'requestAcpOptions')
      .mockResolvedValueOnce(available('default')).mockResolvedValueOnce(available('workspace-write'));
    await get().sendPrompt();
    expect(options.mock.calls[1][0]).toMatchObject({ kind: 'set_session_acp_option', value: 'workspace-write' });
    expect(client.startSessionRun).toHaveBeenCalledOnce();
  });

  it.each(['work', personal, 'steer'])('keeps the native session grant for %s without sending a conflicting override', async mode => {
    const sessionId = mode === 'steer' ? personal : mode;
    select(sessionId, mode === 'steer');
    if (mode === 'steer') await get().steerActiveTurn();
    else await get().sendPrompt();
    const submit = mode === 'steer' ? client.steerPersonalRun : mode === personal ? client.startPersonalRun : client.startSessionRun;
    expect(client.getSessionPolicy).toHaveBeenCalledWith(expect.objectContaining({ sessionId, agentId: 'voxy-lead' }));
    expect(submit).toHaveBeenCalledTimes(1);
    const sent = vi.mocked(submit).mock.calls[0][0];
    expect(sent.options).toMatchObject({ model: 'qa' });
    expect(sent.options).not.toHaveProperty('permission_mode');
    expect(client.updateSessionPolicy).not.toHaveBeenCalled();
  });

  it('keeps an in-flight send alive when another session loads its read-only shield during upload', async () => {
    select('work');
    const other = { id: 'other', cuemeshSessionId: 'other', agentId: 'voxy-lead', updatedAt: '', title: 'Other',
      running: false, turns: [], eventCursor: -1 };
    const image = { id: 'image', kind: 'upload' as const, name: 'sample.png', mimeType: 'image/png',
      dataUrl: 'data:image/png;base64,AA==', base64Data: 'AA==' };
    store.setState({ threads: [get().threads[0], other], pendingImages: [image] });
    const scopeA = { sessionId: 'work', agentId: 'voxy-lead', connectionRevision: client.getConnectionRevision() };
    const scopeB = { sessionId: 'other', agentId: 'voxy-lead', connectionRevision: client.getConnectionRevision() };
    await useSessionPolicyStore.getState().load(scopeA);

    vi.spyOn(client, 'uploadSessionImage').mockImplementationOnce(async () => {
      // Simulate browsing to session B whose PermissionStatus calls load(scopeB).
      store.setState({ activeThreadId: 'other' });
      await useSessionPolicyStore.getState().load(scopeB);
      return { id: 'a'.repeat(32) };
    });

    await get().sendPrompt();

    expect(client.startSessionRun).toHaveBeenCalledOnce();
    expect(useSessionPolicyStore.getState().state.scope).toEqual(scopeB);
  });

  it('still blocks an in-flight send when the originating session policy changes or resets while browsing elsewhere', async () => {
    const image = { id: 'image', kind: 'upload' as const, name: 'sample.png', mimeType: 'image/png',
      dataUrl: 'data:image/png;base64,AA==', base64Data: 'AA==' };
    for (const reason of ['server-revoked', 'session-reset', 'same-session-changed'] as const) {
      select('work');
      const other = { id: 'other', cuemeshSessionId: 'other', agentId: 'voxy-lead', updatedAt: '', title: 'Other',
        running: false, turns: [], eventCursor: -1 };
      store.setState({ threads: [get().threads[0], other], pendingImages: [image] });
      const scopeA = { sessionId: 'work', agentId: 'voxy-lead', connectionRevision: client.getConnectionRevision() };
      const scopeB = { sessionId: 'other', agentId: 'voxy-lead', connectionRevision: client.getConnectionRevision() };
      vi.mocked(client.getSessionPolicy).mockImplementation(async scope => managed(scope.sessionId));
      await useSessionPolicyStore.getState().load(scopeA);

      vi.spyOn(client, 'uploadSessionImage').mockImplementationOnce(async () => {
        store.setState({ activeThreadId: 'other' });
        if (reason === 'server-revoked') {
          await useSessionPolicyStore.getState().load(scopeB);
          vi.mocked(client.getSessionPolicy).mockImplementation(async scope =>
            scope.sessionId === 'work' ? { ...managed('work'), revoked: true, sync_state: 'revoked' } : managed(scope.sessionId));
        } else if (reason === 'session-reset') {
          invalidateSessionPolicy('work');
          await useSessionPolicyStore.getState().load(scopeB);
        } else {
          await useSessionPolicyStore.getState().load(scopeB);
          store.setState({ activeThreadId: 'work' });
          vi.mocked(client.getSessionPolicy).mockResolvedValueOnce({ ...managed('work'), revision: 5 });
          await useSessionPolicyStore.getState().load(scopeA);
        }
        return { id: 'b'.repeat(32) };
      });

      vi.mocked(client.startSessionRun).mockClear();
      await get().sendPrompt();
      expect(client.startSessionRun, reason).not.toHaveBeenCalled();
      if (reason === 'server-revoked') {
        expect(useSessionPolicyStore.getState().state.scope).toEqual(scopeB);
      }
    }
  });

  it('allows an A -> B -> A read-only shield reload with identical policy during upload', async () => {
    select('work');
    const image = { id: 'image', kind: 'upload' as const, name: 'sample.png', mimeType: 'image/png',
      dataUrl: 'data:image/png;base64,AA==', base64Data: 'AA==' };
    store.setState({ pendingImages: [image] });
    const scopeA = { sessionId: 'work', agentId: 'voxy-lead', connectionRevision: client.getConnectionRevision() };
    const scopeB = { sessionId: 'other', agentId: 'voxy-lead', connectionRevision: client.getConnectionRevision() };
    await useSessionPolicyStore.getState().load(scopeA);

    vi.spyOn(client, 'uploadSessionImage').mockImplementationOnce(async () => {
      await useSessionPolicyStore.getState().load(scopeB);
      await useSessionPolicyStore.getState().load(scopeA);
      return { id: 'c'.repeat(32) };
    });

    await get().sendPrompt();
    expect(client.startSessionRun).toHaveBeenCalledOnce();
  });
});
