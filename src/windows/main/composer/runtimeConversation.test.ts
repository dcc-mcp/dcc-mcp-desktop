import { describe, expect, it, vi } from 'vitest';
import type { CueMeshAgentProfile, CueMeshRuntimeEntry } from '../../../types/workbench';
import { useWorkbenchStore } from '../../../stores/useWorkbenchStore';
import { conversationTarget, openRuntimeConversation } from './runtimeConversation';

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
        return 'new';
      });
      const client = {
        getConnectionRevision: () => revision, getBaseUrl: () => 'http://127.0.0.1:1234', getAuthHeaders: () => ({}),
        listAgents: vi.fn(async () => [agent]),
        listRuntimes: vi.fn(async () => {
          if (change === 'reconnected') revision++;
          if (change === 'moved') snapshot.activeThreadId = 'other';
          if (change === 'closed') current = false;
          if (change === 'busy') snapshot.runtimeChangePending = true;
          return { runtimes: change === 'lost' ? [] : [runtime] };
        }),
      };
      const opened = await openRuntimeConversation(eligible, client, () => ({ ...snapshot, createRuntimeThread: create }), () => current);
      expect(opened).toBe(change === 'success');
      if (change === 'success' || change === 'draft') expect(create).toHaveBeenCalledWith('codex', 1, expect.any(Function));
      else expect(create).not.toHaveBeenCalled();
    },
  );
});
