import { describe, expect, it, vi } from 'vitest';
import type { CueMeshAgentProfile, CueMeshRuntimeEntry } from '../../../types/workbench';
import { useWorkbenchStore } from '../../../stores/useWorkbenchStore';
import { engineOwner } from '../../../stores/engineSelection';
import { beforeFirstTurn, conversationTarget, openRuntimeConversation, pairedAgentId, runtimePeer } from './runtimeConversation';

const agent: CueMeshAgentProfile = {
  id: 'codex', name: 'Code', provider: 'openai', avatar: null, model: null, description: '', instructions: '',
  can_chat: true, available: true, enabled: true,
};
const runtime: CueMeshRuntimeEntry = {
  agent_id: agent.id, entrypoints: { acp: { configured: true, available: true, protocol: 'codex-app-server' } },
};
const directory = { agents: [agent], runtimes: [runtime] };
const eligible = conversationTarget('codex', 'voxy-lead', directory, true)!;

describe('dedicated runtime conversations', () => {
  it('requires an empty history read for listed sessions regardless of the event cursor', () => {
    const thread = { id: 'chat', cuemeshSessionId: 'chat', agentId: 'codex', running: false, title: '',
      turns: [], eventCursor: -1, updatedAt: '' };
    expect(beforeFirstTurn(undefined)).toBe(true);
    expect(beforeFirstTurn({ ...thread, isDraft: true })).toBe(true);
    expect(beforeFirstTurn(thread)).toBe(false);
    for (const eventCursor of [-1, 0, 4]) {
      expect(beforeFirstTurn({ ...thread, eventCursor, historyLoaded: false })).toBe(false);
    }
    expect(beforeFirstTurn({ ...thread, historyLoaded: true })).toBe(true);
  });
  it('requires the agent and configured runtime to agree', () => {
    expect(eligible).toMatchObject({ agentId: 'codex', engine: 'codex', bound: true });
    expect(conversationTarget('codex', 'codex', directory, true)).toBeUndefined();
    for (const diff of [{ can_chat: false }, { available: false }, { enabled: false }, { available_pending: true }]) {
      expect(conversationTarget('codex', 'other', { ...directory, agents: [{ ...agent, ...diff }] }, true)).toBeUndefined();
    }
    for (const diff of [{ protocol: 'acp' }, { available: false }, { configured: false }]) {
      const entry = { ...runtime, entrypoints: { acp: { ...runtime.entrypoints!.acp, ...diff } } };
      expect(conversationTarget('codex', 'other', { ...directory, runtimes: [entry] }, true)).toBeUndefined();
    }
  });

  it('never treats a name, duplicated enrollment or a binary detection as a grant', () => {
    expect(conversationTarget('codex', 'a', { ...directory, agents: [] }, false)).toBeUndefined();
    expect(conversationTarget('codex', 'a', { ...directory, runtimes: [] }, false)).toBeUndefined();
    expect(conversationTarget('codex', 'a', { ...directory, agents: [agent, agent] }, false)).toBeUndefined();
    expect(conversationTarget('codex', 'a', { ...directory, runtimes: [runtime, runtime] }, false)).toBeUndefined();
  });

  it('excludes unscoped ACP drivers from a bound editor', () => {
    const acp = { agents: [{ ...agent, id: 'codebuddy' }], runtimes: [{
      agent_id: 'codebuddy', entrypoints: { acp: { ...runtime.entrypoints!.acp, protocol: 'acp' } },
    }] };
    expect(conversationTarget('codebuddy', 'a', acp, true)).toBeUndefined();
    expect(conversationTarget('codebuddy', 'a', acp, false)?.agentId).toBe('codebuddy');
  });

  it('matches Claude by protocol even when the lead itself uses Codex', () => {
    expect(conversationTarget('claude-code', 'codex', {
      agents: [{ ...agent, id: 'voxy-lead' }, { ...agent, id: 'dcc-main' }],
      runtimes: [{ ...runtime, agent_id: 'voxy-lead' }, {
        agent_id: 'dcc-main', entrypoints: { acp: { ...runtime.entrypoints!.acp, protocol: 'claude-cli' } },
      }],
    }, true)?.agentId).toBe('dcc-main');
  });

  it('keeps registered WorkBuddy Code independent of the HTTP driver and other ACP agents', () => {
    const local = { ...agent, id: 'workbuddy', name: 'Editor' };
    const acp = { ...runtime.entrypoints!.acp, protocol: 'acp', transport: 'command' };
    const driver = { agent_id: local.id, type: 'workbuddy', entrypoints: { acp } };
    const approved = { agents: [local], runtimes: [driver] };
    expect(conversationTarget('workbuddy', agent.id, approved, false)?.agentId).toBe(local.id);
    expect(conversationTarget('workbuddy', agent.id, approved, false, 'workbuddy-acp')).toBeUndefined();
    for (const row of [{ ...driver, type: 'generic' }, { ...driver, access_mode: 'disabled' },
      { ...driver, entrypoints: { acp: { ...acp, transport: 'endpoint' } } }]) {
      expect(conversationTarget('workbuddy', agent.id, { agents: [local], runtimes: [row] }, false)).toBeUndefined();
    }
    expect(conversationTarget('codebuddy', agent.id, approved, false)).toBeUndefined();
  });

  it('pairs only the confirmed sessions, restores the previous chat, and never guesses after a stale receipt', async () => {
    const revision = 71;
    const origin = { ...agent, id: 'workbuddy' };
    const first = { id: 'first', agentId: origin.id, cuemeshSessionId: 's1',
      title: 'A', turns: [], running: false, updatedAt: '', eventCursor: 0 };
    const next = { ...first, id: 'second', cuemeshSessionId: 's2', agentId: agent.id, historyLoaded: true };
    expect(beforeFirstTurn(next)).toBe(true);
    const live = {
      agents: [origin, agent],
      runtimes: [runtime, { agent_id: origin.id, type: 'workbuddy', entrypoints: {
        acp: { protocol: 'acp', transport: 'command', configured: true, available: true },
      } }],
    };
    const target = conversationTarget('codex', origin.id, live, false)!;
    const back = conversationTarget('workbuddy', agent.id, live, false)!;
    const state = { ...useWorkbenchStore.getState(), cuemeshOnline: true, activeAgentId: origin.id,
      activeThreadId: first.id, composerText: 'draft', threads: [first] };
    const create = vi.fn(async () => {
      state.threads = [first, next];
      state.activeThreadId = next.id;
      state.activeAgentId = next.agentId;
      state.composerText = '';
      return next.id;
    });
    const select = vi.fn(async () => {
      state.activeThreadId = first.id;
      state.activeAgentId = first.agentId;
    });
    const setText = vi.fn();
    const read = () => ({ ...state, createRuntimeThread: create, selectThread: select, setComposerText: setText });
    const meta = { id: 's1', agent_id: origin.id, status: 'open', updated_at: '2026-01-01T00:00:00Z' };
    const client = {
      getConnectionRevision: () => revision, getBaseUrl: () => 'http://127.0.0.1:1234', getAuthHeaders: () => ({}),
      listAgents: async () => live.agents, getSessionMeta: vi.fn().mockResolvedValue(meta),
      getDisplayAccountScope: vi.fn(), listRuntimes: async () => live,
    };
    expect(await openRuntimeConversation(target, client, read, () => true, { copyText: true }))
      .toEqual(engineOwner(next, agent.id, revision));
    expect(setText).toHaveBeenCalledExactlyOnceWith('draft');
    const owner = engineOwner(next, agent.id, revision);
    const peer = runtimePeer(owner, back);
    expect(pairedAgentId(owner, 'workbuddy')).toBe(origin.id);
    expect(peer?.sessionId).toBe('s1');
    expect(runtimePeer({ ...owner, connection: revision + 1 }, back)).toBeUndefined();
    expect(runtimePeer({ ...owner, sessionId: 'different' }, back)).toBeUndefined();
    expect(await openRuntimeConversation(back, client, read, () => true)).toBe(false);
    // A pre-message handoff is not consent to start a second copy of a paired chat.
    expect(await openRuntimeConversation(back, client, read, () => true, {
      keepDraft: true, newChat: true, model: { value: 'paired', label: 'Paired' },
    })).toBe(false);
    expect(create).toHaveBeenCalledOnce();
    expect(state.activeThreadId).toBe(next.id);
    for (const diff of [{ id: 'different' }, { agent_id: 'other' }, { status: 'closed' }, { archived: true },
      { account_id: 'other' }]) {
      client.getSessionMeta.mockResolvedValueOnce({ ...meta, ...diff });
      expect(await openRuntimeConversation(back, client, read, () => true, { resume: peer })).toBe(false);
    }
    first.running = true;
    expect(await openRuntimeConversation(back, client, read, () => true, { resume: peer })).toBe(false);
    first.running = false;
    expect(select).not.toHaveBeenCalled();
    expect(await openRuntimeConversation(back, client, read, () => true, { resume: peer })).toEqual(peer);
    expect(select).toHaveBeenCalledExactlyOnceWith(first.id, { focusComposer: true });
    expect(create).toHaveBeenCalledOnce();
    expect(setText).toHaveBeenCalledOnce();
  });

  it.each(['success', 'lost', 'moved', 'reconnected', 'closed', 'busy', 'draft'])(
    'validates the source and new session after discovery (%s)', async change => {
      let revision = 1, current = true;
      const snapshot = { ...useWorkbenchStore.getState(), cuemeshOnline: true, activeAgentId: 'voxy-lead',
        activeThreadId: 'old', activeBoundDccId: null, pendingDccRefs: ['maya'],
        threads: [] as ReturnType<typeof useWorkbenchStore.getState>['threads'] };
      const create = vi.fn(async (id?: string) => {
        snapshot.threads.push({ id: 'new', agentId: id!, cuemeshSessionId: 'new', isDraft: change === 'draft',
          running: false, title: '', eventCursor: -1, updatedAt: '', turns: [] });
        snapshot.activeThreadId = 'new';
        snapshot.activeAgentId = id!;
        return 'new';
      });
      const client = {
        getConnectionRevision: () => revision, getBaseUrl: () => 'http://127.0.0.1:1234', getAuthHeaders: () => ({}),
        listAgents: vi.fn(async () => [agent]), getSessionMeta: vi.fn(), getDisplayAccountScope: vi.fn(),
        listRuntimes: vi.fn(async () => {
          if (change === 'reconnected') revision++;
          if (change === 'moved') snapshot.activeThreadId = 'other';
          if (change === 'closed') current = false;
          if (change === 'busy') snapshot.runtimeChangePending = true;
          return { runtimes: change === 'lost' ? [] : [runtime] };
        }),
      };
      const opened = await openRuntimeConversation(eligible, client, () => ({ ...snapshot, createRuntimeThread: create }), () => current);
      expect(Boolean(opened)).toBe(change === 'success');
      if (change === 'success' || change === 'draft') expect(create).toHaveBeenCalledWith('codex', 1, expect.any(Function));
      else expect(create).not.toHaveBeenCalled();
    },
  );
});
