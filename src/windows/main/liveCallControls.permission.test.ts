import { afterEach, describe, expect, it, vi } from 'vitest';
import { cuemeshClient } from '../../api/cuemeshClient';
import type { subscribeCueMeshLiveEvents } from '../../api/liveCallClient';
import { liveSessionPermission } from '../../api/liveCallPolicy';
import { SessionPolicyError, type SessionPolicy } from '../../api/sessionPolicy';
import { sessionPolicyScope, useSessionPolicyStore } from '../../stores/sessionPolicy';
import { configureLiveCallTransportForTest, useLiveCallStore } from '../../stores/useLiveCallStore';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import { bindLiveChatModels, liveChatOptions } from './liveCallControls';

const initial = useWorkbenchStore.getState();
const call = useLiveCallStore.getState;
const sessionId = 'session';
const agentId = 'agent';
const callId = 'call_test';
const plan = { sandbox: 'read-only', permission_mode: 'read-only', approval_policy: 'on-request' };
const workspace = { ...plan, sandbox: 'workspace-write', permission_mode: 'workspace-write' };

function policy(overrides: Partial<SessionPolicy> = {}): SessionPolicy {
  return {
    session_id: sessionId, account_id: 'fixture', provider: 'codex-app-server', revision: 5,
    sync_state: 'configured', revoked: false, proven_callable: false, can_write: true,
    desired: { permission_mode: 'plan' }, configured: plan, effective: null,
    capabilities: {
      provider: 'codex-app-server', can_readback_native: true, can_apply_permission_mode: true,
      can_apply_sandbox: true, can_apply_approval_policy: true,
      supported_permission_modes: ['read-only', 'workspace-write', 'danger-full-access'],
      supported_permission_aliases: ['plan', 'approval', 'workspace-write', 'auto'],
      supported_sandboxes: ['read-only', 'workspace-write', 'danger-full-access'],
      supported_approval_policies: ['untrusted', 'on-failure', 'on-request', 'never'],
    },
    ...overrides,
  };
}

function claude(mode: string): SessionPolicy {
  return policy({
    provider: 'claude-cli', desired: { permission_mode: mode }, configured: { permission_mode: mode },
    capabilities: {
      ...policy().capabilities, provider: 'claude-cli', can_apply_sandbox: false, can_apply_approval_policy: false,
      supported_permission_modes: ['default', 'acceptEdits', 'plan', 'bypassPermissions'],
      supported_sandboxes: [], supported_approval_policies: [],
    },
  });
}

function acp(provider: 'antigravity-acp' | 'workbuddy-code', mode: string) {
  const base = claude(mode);
  return policy({ ...base, provider, capabilities: {
    ...base.capabilities, provider,
    supported_permission_modes: ['default', 'plan', provider === 'antigravity-acp' ? 'accept-edits' : 'acceptEdits', 'auto', 'fullAccess'],
  } });
}

function fixture(saved = policy()) {
  const read = vi.fn(async () => saved);
  vi.spyOn(cuemeshClient, 'getSessionPolicy').mockImplementation(read);
  const release = vi.fn();
  const media = vi.fn(async () => ({ getAudioTracks: () => [{ enabled: true, stop: release }] }));
  const answer = vi.fn(async () => {});
  const subscribe = vi.fn<typeof subscribeCueMeshLiveEvents>().mockReturnValue(vi.fn());
  const peer = {
    connectionState: 'connected', iceGatheringState: 'complete', localDescription: null,
    addTrack: vi.fn(), close: vi.fn(), createOffer: async () => ({ sdp: 'synthetic' }),
    setLocalDescription: async () => {}, setRemoteDescription: answer,
    createDataChannel: () => ({ readyState: 'open', send() {}, close() {}, onopen: null, onmessage: null }),
  };
  const writes: { method: string; mode?: string; touchesApproval: boolean }[] = [];
  const identity = { sessionId, callId, agentId, model: 'one', modelRevision: 0 };
  const snapshot = vi.fn(async () => ({ ...identity, permissionMode: writes[0].mode }));
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    if (init.method === 'GET' && path === '/api/v1/live/config') {
      return Response.json({ approval: { mode: 'auto', voice_max_risk: 'write', always_ui: ['delete'] } });
    }
    if (init.method === 'GET' && path === '/api/v1/live/sessions/' + callId) return Response.json(await snapshot());
    const body = init.body ? JSON.parse(String(init.body)) : {};
    writes.push({ method: init.method!, mode: body.permissionMode,
      touchesApproval: 'approval' in body || 'voice_max_risk' in body || 'always_ui' in body });
    if (init.method === 'POST' && path === '/api/v1/live/sessions') {
      return Response.json({ ...identity, provider: 'codex', sdp: 'answer', voice: 'juniper' });
    }
    if (init.method === 'PATCH' && path.endsWith('/' + callId)) {
      return Response.json({ ...identity, model: body.model, modelRevision: 1, permissionMode: writes[0].mode });
    }
    if (init.method === 'DELETE' && path.endsWith('/' + callId)) return Response.json({ closed: true });
    throw new Error('Unexpected request');
  });
  configureLiveCallTransportForTest({
    voiceDeps: { getUserMedia: media, createPeerConnection: () => peer },
    subscribeLiveEvents: subscribe,
  });
  useWorkbenchStore.setState({
    activeThreadId: sessionId, activeAgentId: agentId, permissionMode: 'auto',
    threads: [{ id: sessionId, cuemeshSessionId: sessionId, agentId, title: 'QA', updatedAt: '', turns: [], running: false, eventCursor: 0 }],
    cuemeshRuntimes: [{ agent_id: agentId, entrypoints: { acp: { protocol: saved.provider } } }],
  });
  const dial = () => call().toggleCall({ agentId, ...liveChatOptions(sessionId) });
  return { dial, read, media, release, snapshot, answer, subscribe, writes, identity };
}

afterEach(async () => {
  await call().hangUp();
  configureLiveCallTransportForTest(null);
  useLiveCallStore.setState(useLiveCallStore.getInitialState(), true);
  useWorkbenchStore.setState(initial, true);
  useSessionPolicyStore.getState().clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('live call permissions', () => {
  it.each([
    [policy(), 'read-only'],
    [policy({ configured: workspace, desired: { permission_mode: 'approval' } }), 'workspace-write'],
    [claude('plan'), 'read-only'],
    [claude('acceptEdits'), 'workspace-write'],
    [acp('antigravity-acp', 'plan'), 'read-only'],
    [acp('workbuddy-code', 'plan'), 'read-only'],
    [acp('antigravity-acp', 'accept-edits'), 'workspace-write'],
    [acp('workbuddy-code', 'acceptEdits'), 'workspace-write'],
    [policy({ desired: null, configured: null, effective: workspace, sync_state: 'effective' }), 'read-only'],
  ] as const)('verifies case %# independently of the automatic approval channel', async (saved, mode) => {
    const f = fixture(saved);
    await f.dial();
    expect(f.read).toHaveBeenCalledWith(sessionPolicyScope(sessionId, agentId));
    expect(f.writes).toEqual([{ method: 'POST', mode, touchesApproval: false }]);
    expect(f.snapshot).toHaveBeenCalledOnce();
    expect(f.snapshot.mock.invocationCallOrder[0]).toBeLessThan(f.answer.mock.invocationCallOrder[0]);
    expect(call()).toMatchObject({ phase: 'live', activePermissionMode: mode });
  });

  it('can follow a verified equivalent fallback only inside the original read-only policy', () => {
    const saved = policy({
      execution_class: 'interactive_bounded', sync_state: 'effective', last_source: 'native_readback',
      readbackProvider: 'workbuddy-code', proven_callable: true, effective: { permission_mode: 'plan' },
    });
    expect(liveSessionPermission(saved)).toBe('read-only');
    for (const patch of [
      { proven_callable: false }, { configured: workspace }, { effective: { permission_mode: 'auto' } },
      { effective: { permission_mode: 'acceptEdits' } }, { desired: { permission_mode: 'fullAccess' } },
      { revision: 0 }, { last_source: 'http' },
    ] as Partial<SessionPolicy>[]) {
      expect(() => liveSessionPermission({ ...saved, ...patch })).toThrow();
    }
  });

  it.each(['workspace-write', 'read-only'] as const)('inherits only the verified %s sandbox from scoped execution', async sandbox => {
    const saved = policy({
      execution_class: 'scoped_non_interactive',
      desired: { sandbox, approval_policy: 'never' },
      configured: { sandbox, permission_mode: sandbox, approval_policy: 'never' },
      capabilities: { ...policy().capabilities, can_apply_scoped_non_interactive: true,
        supported_scoped_non_interactive_sandboxes: [sandbox] },
    });
    const f = fixture(saved);
    await f.dial();
    expect(f.writes).toEqual([{ method: 'POST', mode: sandbox, touchesApproval: false }]);
    expect(call().activePermissionMode).toBe(sandbox);
    expect(() => liveSessionPermission({ ...saved, configured: workspace })).toThrow();
    if (sandbox === 'workspace-write') expect(() => liveSessionPermission({ ...saved, can_write: false })).toThrow();
  });

  it.each([
    claude('default'), claude('bypassPermissions'), policy({ revoked: true }),
    acp('antigravity-acp', 'default'), acp('antigravity-acp', 'auto'), acp('antigravity-acp', 'acceptEdits'),
    acp('workbuddy-code', 'dontAsk'), acp('workbuddy-code', 'fullAccess'), acp('workbuddy-code', 'accept-edits'),
    { ...acp('workbuddy-code', 'acceptEdits'), can_write: false },
    policy({ sync_state: 'pending' }), policy({ sync_state: 'drift' }),
    policy({ configured: { ...plan, approval_policy: 'untrusted' } }),
    policy({ configured: { ...workspace, approval_policy: 'on-failure' } }),
    policy({ configured: { ...plan, approval_policy: 'never' } }),
    policy({ configured: workspace }), policy({ effective: workspace, sync_state: 'effective' }),
    policy({ configured: workspace, desired: null, effective: plan, sync_state: 'effective' }),
    policy({ configured: workspace, desired: { permission_mode: 'workspace-write' }, can_write: false }),
    policy({ configured: workspace, desired: { permission_mode: 'workspace-write' }, can_write: undefined }),
  ])('blocks unsafe or unrepresentable policy before media and POST', async saved => {
    const f = fixture(saved);
    await f.dial();
    expect(call()).toMatchObject({ phase: 'error', activePermissionMode: null, audioStream: null });
    expect(f.media).not.toHaveBeenCalled();
    expect(f.writes).toEqual([]);
  });

  it.each(['workspace-write', 'danger-full-access', 'auto', undefined])(
    'retires an unconfirmed permission readback (%s) before the SDP answer', async mode => {
      const f = fixture();
      f.snapshot.mockResolvedValueOnce({ ...f.identity, permissionMode: mode });
      await f.dial();
      expect(f.writes.map(w => w.method)).toEqual(['POST', 'DELETE']);
      expect(f.release).toHaveBeenCalledOnce();
      expect(f.answer).not.toHaveBeenCalled();
      expect(f.subscribe).not.toHaveBeenCalled();
      expect(call().phase).toBe('error');
    },
  );

  it('rechecks the session on retry and never reuses the retired grant', async () => {
    const f = fixture();
    await f.dial();
    f.subscribe.mock.lastCall![1]({ event: 'live.closed', seq: 1, data: { callId, sessionId, reason: 'session_expired' } });
    f.read.mockClear();
    f.read.mockResolvedValueOnce(policy({ revoked: true, revision: 6 }));
    await call().retryCall();
    expect(f.read).toHaveBeenCalledOnce();
    expect(f.media).toHaveBeenCalledOnce();
    expect(f.writes.map(w => w.method)).toEqual(['POST']);
    expect(call().phase).toBe('error');
  });

  it('does not PATCH local preferences or transfer scope across chats', async () => {
    const f = fixture();
    const stop = bindLiveChatModels();
    try {
      await f.dial();
      useWorkbenchStore.setState({ permissionMode: 'approval' });
      await call().syncEnvironmentContext({ sessionId: 'other', context: 'another chat' });
      await call().syncRunOptions({ sessionId, model: 'two' });
      expect(f.writes.map(w => [w.method, w.mode])).toEqual([['POST', 'read-only'], ['PATCH', undefined]]);
      expect(call()).toMatchObject({ activeSessionId: sessionId, activeModel: 'two', activePermissionMode: 'read-only' });
    } finally {
      stop();
    }
  });

  it('fails closed on permission-only broadening at a matching model revision and ignores foreign updates', async () => {
    const f = fixture();
    await f.dial();
    const receive = f.subscribe.mock.lastCall![1];
    const data = { ...f.identity, permissionMode: 'workspace-write' };
    receive({ seq: 1, event: 'live.options.updated', data: { ...data, callId: 'other' } });
    expect(call().phase).toBe('live');
    receive({ seq: 2, event: 'live.options.updated', data });
    expect(call()).toMatchObject({ phase: 'error', activePermissionMode: null });
    expect(f.release).toHaveBeenCalledOnce();
  });

  it('retains no native readback as a new permission grant', () => {
    expect(liveSessionPermission(null)).toBe('read-only');
    expect(liveSessionPermission(policy({ configured: null, desired: null, sync_state: 'declared' }))).toBe('read-only');
  });

  it('rejects a denied session lookup without falling back to a local preference', async () => {
    const f = fixture();
    f.read.mockRejectedValueOnce(new SessionPolicyError('forbidden'));
    await f.dial();
    expect(f.media).not.toHaveBeenCalled();
    expect(f.writes).toEqual([]);
    expect(call().phase).toBe('error');
  });

  it('checks the saved policy again when an offer outlives the grant', async () => {
    const f = fixture();
    f.read.mockResolvedValueOnce(policy()).mockResolvedValueOnce(policy({ revision: 6, revoked: true }));
    await f.dial();
    expect(f.answer).not.toHaveBeenCalled();
    expect(f.writes.map(w => w.method)).toEqual(['POST', 'DELETE']);
    expect(call().phase).toBe('error');
  });

  it('rechecks policy on stream resume even if the call GET still shows its old mode', async () => {
    const f = fixture();
    await f.dial();
    f.read.mockResolvedValueOnce(policy({ revision: 6, revoked: true }));
    f.subscribe.mock.lastCall![2]?.onResume?.();
    await vi.waitFor(() => expect(call().phase).toBe('error'));
    expect(f.release).toHaveBeenCalledOnce();
    expect(f.writes.map(w => w.method)).toEqual(['POST', 'DELETE']);
  });

  it('reacts to a current-session revocation and ignores a different chat', async () => {
    const f = fixture();
    await f.dial();
    const revoke = (id: string) => useSessionPolicyStore.setState({ state: {
      scope: sessionPolicyScope(id, agentId), status: 'revoked', choices: [], canSave: false,
      policy: policy({ session_id: id, revoked: true, revision: 6 }), error: 'revoked',
    } });
    revoke('different');
    expect(call().phase).toBe('live');
    revoke(sessionId);
    expect(call().phase).toBe('error');
    expect(f.release).toHaveBeenCalledOnce();
    expect(f.writes.map(w => w.method)).toEqual(['POST', 'DELETE']);
  });

  it('refuses to start when the policy and voice clients disagree about the connection', async () => {
    const f = fixture();
    vi.spyOn(cuemeshClient, 'getBaseUrl').mockReturnValue('http://127.0.0.1:12345');
    await f.dial();
    expect(f.read).not.toHaveBeenCalled();
    expect(f.media).not.toHaveBeenCalled();
    expect(f.writes).toEqual([]);
  });

  it('does not treat a raw workspace preference as a verified session grant', async () => {
    const f = fixture();
    await call().toggleCall({ agentId, sessionId, permissionMode: 'auto' });
    expect(f.media).not.toHaveBeenCalled();
    expect(f.writes).toEqual([]);
    expect(call().phase).toBe('error');
  });

  it('does not accept the right mode read back from a different agent', async () => {
    const f = fixture();
    f.snapshot.mockResolvedValueOnce({ ...f.identity, agentId: 'other', permissionMode: 'read-only' });
    await f.dial();
    expect(f.answer).not.toHaveBeenCalled();
    expect(f.writes.map(w => w.method)).toEqual(['POST', 'DELETE']);
    expect(call().phase).toBe('error');
  });

  it('does not admit a changed principal on the same account during negotiation', async () => {
    const f = fixture();
    vi.mocked(cuemeshClient.getSessionPolicy).mockRestore();
    const liveOnly = globalThis.fetch;
    let reads = 0;
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      if (url.endsWith('/sessions/session/policy')) return Response.json(policy());
      if (url.endsWith('/accounts/me')) {
        return Response.json({ account_id: 'fixture', subject_id: 'actor-' + (++reads), roles: ['owner'] });
      }
      if (url.endsWith('/api/v1/sessions')) {
        return Response.json({ sessions: [{ id: sessionId, agent_id: agentId, status: 'open' }] });
      }
      return liveOnly(url, init);
    });
    await f.dial();
    expect(reads).toBe(2);
    expect(f.answer).not.toHaveBeenCalled();
    expect(f.writes.map(w => w.method)).toEqual(['POST', 'DELETE']);
    expect(call().phase).toBe('error');
  });

  it('rejects a resumed stream that cannot confirm its call permissions', async () => {
    const f = fixture();
    await f.dial();
    f.snapshot.mockRejectedValueOnce(new Error('no live readback'));
    f.subscribe.mock.lastCall![2]?.onResume?.();
    await vi.waitFor(() => expect(call().phase).toBe('error'));
    expect(f.release).toHaveBeenCalledOnce();
  });

  it('retires a forbidden service-owned turn without submitting another turn', async () => {
    const f = fixture();
    await f.dial();
    f.subscribe.mock.lastCall![1]({ seq: 1, event: 'live.transcript.rejected', data: { code: 'forbidden' } });
    expect(call().phase).toBe('error');
    expect(f.writes.map(w => w.method)).toEqual(['POST', 'DELETE']);
  });

  it('does not confuse a denied spoken model switch with a revoked call', async () => {
    const f = fixture();
    await f.dial();
    const emit = f.subscribe.mock.lastCall![1];
    emit({ seq: 2, event: 'live.options.rejected', data: {
      ...f.identity, code: 'forbidden', utteranceId: 'switch',
    } });
    emit({ seq: 3, event: 'live.transcript.rejected', data: { code: 'forbidden', utteranceId: 'switch' } });
    expect(call()).toMatchObject({ phase: 'live', activeModel: 'one', modelFeedback: 'denied' });
    expect(f.release).not.toHaveBeenCalled();
    emit({ seq: 4, event: 'live.transcript.rejected', data: { code: 'forbidden', utteranceId: 'another' } });
    expect(call().phase).toBe('error');
  });

  it('never lets a foreign model receipt suppress an actual denial', async () => {
    const f = fixture();
    await f.dial();
    const emit = f.subscribe.mock.lastCall![1];
    emit({ seq: 2, event: 'live.options.rejected', data: {
      ...f.identity, agentId: 'another-agent', code: 'forbidden', utteranceId: 'turn',
    } });
    emit({ seq: 3, event: 'live.transcript.rejected', data: { code: 'forbidden', utteranceId: 'turn' } });
    expect(call().phase).toBe('error');
    expect(f.release).toHaveBeenCalledOnce();
  });
});
