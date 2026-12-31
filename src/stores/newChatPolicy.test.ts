import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cuemeshClient as client } from '../api/cuemeshClient';
import type { SessionPolicy } from '../api/sessionPolicy';
import * as platform from '../platform/platformAdapter';
import { publishedCatalog } from './modelCatalog.fixture';
import { submitDirectText } from './directText';
import { useSessionPolicyStore as policies } from './sessionPolicy';
import { useWorkbenchStore as store } from './useWorkbenchStore';

const initial = store.getState();
const agentId = 'registered-local';
const sessionId = 'new-session';
const entry = { available: true, protocol: 'codex-app-server', transport: 'command' };
const runtime = { agent_id: agentId, entrypoints: { acp: entry } };
const fresh: SessionPolicy = {
  session_id: sessionId, account_id: 'default', provider: 'codex-app-server', revision: 0, sync_state: 'declared',
  desired: null, configured: null, effective: null, proven_callable: false, revoked: false,
  capabilities: {
    provider: 'codex-app-server', can_apply_sandbox: true, can_apply_approval_policy: true, can_readback_native: true,
    can_apply_permission_mode: true, can_apply_scoped_non_interactive: true,
    supported_scoped_non_interactive_sandboxes: ['workspace-write'], supported_approval_policies: ['on-request', 'never'],
    supported_permission_aliases: ['plan', 'approval'], supported_sandboxes: ['workspace-write', 'read-only'],
    supported_permission_modes: ['workspace-write', 'read-only'],
  },
};
let current: SessionPolicy;
let writes: unknown[];
let defaults: unknown;
let ownerSession: string;

beforeEach(() => {
  current = fresh;
  ownerSession = sessionId;
  defaults = undefined;
  writes = [];
  vi.spyOn(platform, 'usesManagedCueMeshOrigin').mockReturnValue(true);
  vi.spyOn(client, 'createSession').mockResolvedValue({
    id: sessionId, agent_id: agentId, status: 'open', updated_at: '2026-12-30T00:00:00Z',
  });
  vi.spyOn(client, 'discoverModelCatalog').mockResolvedValue(publishedCatalog('sample'));
  vi.spyOn(client, 'postTraceLog').mockResolvedValue(undefined);
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith('/accounts/me')) return Response.json({
      subject_id: 'local-owner', account_id: 'default', auth_method: 'loopback', roles: ['owner'], scopes: ['*'],
    });
    if (url.endsWith('/sessions')) return Response.json({ sessions: [{ id: ownerSession, agent_id: agentId, status: 'open' }] });
    if (!url.endsWith('/sessions/' + ownerSession + '/policy')) throw new Error('Unexpected request');
    if (init.method === 'PUT') {
      const submitted = JSON.parse(String(init.body));
      writes.push(submitted);
      const ask = submitted.permission_mode === 'approval';
      current = { ...fresh, revision: 1, sync_state: 'configured',
        execution_class: ask ? 'interactive_bounded' : 'scoped_non_interactive',
        desired: ask ? { permission_mode: 'approval' } : { sandbox: 'workspace-write', approval_policy: 'never' },
        configured: { permission_mode: 'workspace-write', sandbox: 'workspace-write', approval_policy: ask ? 'on-request' : 'never' },
      };
    }
    return Response.json({ ...current, session_id: ownerSession, native_default: defaults });
  }));
  store.setState({
    activeAgentId: agentId, leadAgentId: agentId, threads: [], activeThreadId: null, cuemeshOnline: true,
    bootstrapPhase: 'ready', liveRosterRevision: client.getConnectionRevision(), cuemeshRuntimes: [runtime],
    implicitPermissionMode: true, permissionMode: 'approval', showToast: vi.fn(), refreshActiveLanes: vi.fn(),
    modelCatalog: publishedCatalog('sample'), instances: [], autoFollowDccViewport: false,
  });
});
afterEach(() => {
  store.setState(initial, true);
  policies.getState().clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('new desktop chats', () => {
  it.each(['unset', 'ask', 'full', 'conflict', 'history', 'changed'] as const)(
    'checks the canonical main timeline before applying the first direct send preference (%s)', async kind => {
      ownerSession = 'personal_' + agentId;
      const session = { id: ownerSession, agent_id: agentId, updated_at: '', status: 'open' };
      const timeline = vi.spyOn(client, 'getPersonalTimeline').mockImplementation(async () => {
        if (kind === 'changed') store.getState().setComposerText('New text');
        return { session, total_messages: kind === 'history' ? 1 : 0, messages: [], has_more: false } as never;
      });
      defaults = kind === 'full' ? { state: 'configured', values: { sandbox: 'danger-full-access', approval_policy: 'never' } }
        : kind === 'ask' ? { state: 'configured', values: { sandbox: 'workspace-write', approval_policy: 'on-request' } }
        : { state: kind === 'conflict' ? 'unsupported' : 'unset' };
      const start = vi.spyOn(client, 'startSessionRun').mockResolvedValue({
        id: 'run', session_id: ownerSession, agent_id: agentId, status: 'running',
      } as never);
      vi.spyOn(client, 'watchSessionRun').mockResolvedValue({ id: 'run', status: 'completed', output: 'ok' } as never);
      vi.spyOn(client, 'getSessionMessages').mockResolvedValue({ messages: [], event_cursor: -1 });
      store.setState({ activeThreadId: ownerSession, composerText: 'First text', threads: [{
        id: ownerSession, cuemeshSessionId: ownerSession, agentId, title: 'Home',
        turns: [], running: false, eventCursor: -1, updatedAt: '',
      }] });
      await submitDirectText(store.getState().sendPrompt);
      expect(timeline).toHaveBeenCalledExactlyOnceWith(agentId, { limit: 1 });
      expect(client.createSession).not.toHaveBeenCalled();
      if (kind === 'unset' || kind === 'ask') {
        expect(writes).toEqual([{ session_id: ownerSession, account_id: 'default', expected_revision: 0,
          ...(kind === 'ask' ? { permission_mode: 'approval' } : { sandbox: 'workspace-write', approval_policy: 'never' }) }]);
        expect(start).toHaveBeenCalledOnce();
      } else {
        expect(writes).toHaveLength(0);
        if (kind === 'history') return;
        expect(start).not.toHaveBeenCalled();
        expect(store.getState().threads[0].turns).toHaveLength(0);
        expect(store.getState().composerText).toBe(kind === 'changed' ? 'New text' : 'First text');
        if (kind !== 'changed') expect(policies.getState().reviewRequest?.sessionId).toBe(ownerSession);
      }
    });

  it('inherits the native Ask preference before using the workspace fallback', async () => {
    defaults = { state: 'configured', values: { sandbox: 'workspace-write', approval_policy: 'on-request' } };
    await store.getState().createNewThread();
    expect(writes).toEqual([{ session_id: sessionId, account_id: 'default', expected_revision: 0, permission_mode: 'approval' }]);
    expect(policies.getState().state.policy).toMatchObject({ native_default: 'approval', revision: 1 });
  });

  it('never turns inherited unrestricted access into a background grant', async () => {
    defaults = { state: 'configured', values: { sandbox: 'danger-full-access', approval_policy: 'never' } };
    await store.getState().createNewThread();
    const start = vi.spyOn(client, 'startSessionRun');
    expect(policies.getState().state.policy?.native_default).toBe('full');
    store.setState({ composerText: 'Wait for an operator' });
    await store.getState().sendPrompt();
    expect(start).not.toHaveBeenCalled();
    expect(writes).toHaveLength(0);
    expect(store.getState().composerText).toBe('Wait for an operator');
    const conversation = store.getState().threads.find(item => item.cuemeshSessionId === sessionId);
    expect(conversation?.turns).toHaveLength(0);
    expect(conversation?.running).toBe(false);
    expect(policies.getState().reviewRequest).toMatchObject({ sessionId, agentId });
  });
  it.each([true, false])('negotiates once at creation with continuation %s and reads back the same session', async persistentMode => {
    store.setState({ persistentMode });
    expect(await store.getState().createNewThread()).toBe(sessionId);
    expect(writes).toEqual([{ session_id: sessionId, account_id: 'default', expected_revision: 0,
      sandbox: 'workspace-write', approval_policy: 'never' }]);
    expect(policies.getState().state.policy).toMatchObject({ revision: 1, sync_state: 'configured' });
    expect(await store.getState().materializeDraftThread(sessionId)).toBe(sessionId);
    const start = vi.spyOn(client, 'startSessionRun').mockResolvedValue({
      id: 'sample-run', session_id: sessionId, agent_id: agentId, status: 'running',
    } as never);
    vi.spyOn(client, 'watchSessionRun').mockImplementation(async () => {
      current = { ...current, revision: 3, sync_state: 'effective', last_source: 'native_readback',
        effective: current.configured, proven_callable: true };
      return { id: 'sample-run', status: 'completed', output: 'ok' } as never;
    });
    vi.spyOn(client, 'getSessionMessages').mockResolvedValue({ messages: [], event_cursor: -1 });
    store.setState({ composerText: 'Read the selected files' });
    await store.getState().sendPrompt();
    expect(start).toHaveBeenCalledOnce();
    expect(start.mock.calls[0][0].sessionId).toBe(sessionId);
    expect(start.mock.calls[0][0].options).not.toHaveProperty('permission_mode');
    expect(writes).toHaveLength(1);
    expect(policies.getState().state.policy).toMatchObject({ revision: 3, proven_callable: true,
      effective: { sandbox: 'workspace-write', approval_policy: 'never' } });
  });

  it.each([undefined, 'closed'] as const)('retains the draft without policy writes for status %s', async status => {
    vi.mocked(client.createSession).mockResolvedValueOnce({
      id: sessionId, agent_id: agentId, status, updated_at: '2026-12-30T00:00:00Z',
    });
    const id = await store.getState().createNewThread();
    expect(store.getState().threads.find(thread => thread.id === id)).toMatchObject({ isDraft: true, agentId });
    expect(store.getState().threads.some(thread => thread.cuemeshSessionId === sessionId)).toBe(false);
    expect(writes).toEqual([]);
  });

  it('keeps an explicit Ask decision even when it was the legacy fallback value', async () => {
    store.getState().setPermissionMode('approval');
    await store.getState().createNewThread();
    expect(writes).toEqual([{ session_id: sessionId, account_id: 'default', expected_revision: 0, permission_mode: 'approval' }]);
  });

  it.each(['remote', 'manual', 'unavailable', 'ambiguous', 'unregistered', 'existing', 'legacy', 'mismatch'])(
    'does not initialize a %s policy', async condition => {
      if (condition === 'manual') vi.mocked(platform.usesManagedCueMeshOrigin).mockReturnValue(false);
      if (condition === 'remote') store.setState({ cuemeshRuntimes: [{ ...runtime, runtime_contract: { execution: 'remote' } } as never] });
      if (condition === 'unavailable') store.setState({ cuemeshRuntimes: [{ ...runtime, available: false }] });
      if (condition === 'ambiguous') store.setState({ cuemeshRuntimes: [runtime, runtime] });
      if (condition === 'unregistered') store.setState({ cuemeshRuntimes: [] });
      if (condition === 'existing') current = { ...fresh, revision: 3, last_source: 'session_reset' };
      if (condition === 'legacy') current = { ...fresh, capabilities: { ...fresh.capabilities, can_apply_scoped_non_interactive: false } };
      if (condition === 'mismatch') store.setState({ cuemeshRuntimes: [
        { ...runtime, entrypoints: { acp: { ...entry, protocol: 'claude-cli' } } },
      ] });
      await store.getState().createNewThread();
      expect(writes).toHaveLength(0);
      if (condition === 'mismatch') expect(policies.getState().state.error).toBe('stale');
    });
});
