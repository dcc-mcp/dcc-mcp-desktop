import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CueMeshClient } from '../api/cuemeshClient';
import { updateThreadTurns } from '../lib/threadLifecycle';
import { readCompanionSkin, WORKBENCH_PREFS } from '../lib/companionPreferences';
import { useWorkbenchStore } from '../stores/useWorkbenchStore';
import type { WorkbenchThread } from '../types/workbench';
import type { PersonaState } from '../vendor/conversation/Persona';
import CueMeshAvatar from '../windows/main/cuemesh/Avatar';
import { AssistantAvatar } from './AssistantAvatar';
import { selectWorkbenchAppearance } from './WorkbenchAvatar';
import { VoxyDeskScene } from './VoxyMascot';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('DCC Buddy assistant surfaces', () => {
  it.each(['classic', 'fold', 'chick'] as const)('renders every %s expression and reserves work art for mcp/cua', (skin) => {
    const states: PersonaState[] = ['idle', 'thinking', 'speaking', 'waiting', 'success', 'failed', 'searching', 'executing', 'mcp', 'cua'];
    for (const state of states) {
      const pet = state === 'mcp' || state === 'cua';
      const suffix = state === 'idle' ? '' : '-' + state;
      const source = pet ? '/branding/voxy/' + skin + '/work.svg' : '/branding/portraits/' + skin + suffix + '.webp';
      const appearance = { skin, state };
      for (const node of [
        createElement(AssistantAvatar, { ...appearance, size: 28 }),
        createElement(VoxyDeskScene, { appearance }),
        createElement(CueMeshAvatar, { avatar: skin, state, working: true }),
      ]) {
        const markup = renderToStaticMarkup(node);
        expect(markup).toContain('src="' + source + '"');
        expect(markup.includes('<canvas')).toBe(node.type === VoxyDeskScene);
        expect(markup.includes('/branding/voxy/')).toBe(pet);
      }
    }
  });

  it('keeps custom agent art, explicit specialists, and defaults independent of the working indicator', () => {
    const avatar = 'https://example.invalid/portrait.webp';
    for (const node of [createElement(AssistantAvatar, { avatar, state: 'mcp' }),
      createElement(CueMeshAvatar, { avatar, state: 'cua', working: true })]) {
      const markup = renderToStaticMarkup(node);
      expect(markup).toContain('src="' + avatar + '"');
      expect(markup).not.toContain('/branding/');
    }
    expect(renderToStaticMarkup(createElement(CueMeshAvatar, { working: true }))).toContain('classic.webp');
    expect(renderToStaticMarkup(createElement(AssistantAvatar, { avatar: 'rig', state: 'failed' }))).toContain('rig/warn.svg');
    expect(renderToStaticMarkup(createElement(AssistantAvatar, { avatar: 'code', state: 'idle' }))).toContain('code/idle.svg');
  });

  it('migrates just the v1 skin, prefers v2 and handles corrupt preferences', () => {
    const prefs = new Map([
      ['dcc_buddy_workbench_prefs_v1', JSON.stringify({ skin: 'fold', unrelated: 'private' })],
      [WORKBENCH_PREFS, JSON.stringify({ theme: 'light' })],
    ]);
    vi.stubGlobal('localStorage', { getItem: (key: string) => prefs.get(key), setItem: (key: string, value: string) => prefs.set(key, value) });
    expect(readCompanionSkin(true)).toBe('fold');
    expect(JSON.parse(prefs.get(WORKBENCH_PREFS)!)).toEqual({ skin: 'fold', theme: 'light' });
    prefs.set(WORKBENCH_PREFS, JSON.stringify({ skin: 'chick' }));
    expect(readCompanionSkin(true)).toBe('chick');
    expect(renderToStaticMarkup(createElement(CueMeshAvatar, { working: true }))).toContain('chick.webp');
    prefs.set(WORKBENCH_PREFS, '{broken');
    expect(readCompanionSkin(true)).toBe('classic');
    expect(prefs.get(WORKBENCH_PREFS)).toBe('{broken');
  });

  it('selects only matching live turns across parallel runs, history, approval, session and agent turnover', () => {
    const thread = {
      id: 's', cuemeshSessionId: 's', agentId: 'lead', running: true,
      turns: [{ runId: 'A', streaming: true }, { runId: 'B', streaming: true }],
    } as WorkbenchThread;
    const state = {
      ...useWorkbenchStore.getState(), activeThreadId: 's', activeAgentId: 'lead', leadAgentId: 'lead',
      threads: [thread], skin: 'fold' as const,
      runActivity: new Map([
        ['A', { sessionId: 's', state: 'mcp' as PersonaState }],
        ['B', { sessionId: 's', state: 'speaking' as PersonaState }],
        ['unrelated', { sessionId: 'other', state: 'cua' as PersonaState }],
      ]),
    };
    expect(selectWorkbenchAppearance(state).state).toBe('mcp');
    expect(selectWorkbenchAppearance(state, 'specialist').state).toBe('idle');
    expect(selectWorkbenchAppearance(state, 'lead', false).state).toBe('idle');
    expect(selectWorkbenchAppearance({ ...state, activeThreadId: 'other' }).state).toBe('idle');
    expect(selectWorkbenchAppearance({ ...state, pendingApprovalsBySession: { s: [{
      approval_id: 'a', session_id: 's', run_id: 'A', options: [], title: 'MCP', detail: 'CUA',
    }] } }).state).toBe('waiting');
    const next = updateThreadTurns(thread, [{ ...thread.turns[0], streaming: false, errorText: 'failed' }, thread.turns[1]]);
    expect(next.running).toBe(true);
    expect(next.activeRunId).toBe('B');
    expect(selectWorkbenchAppearance({ ...state, threads: [next] }).state).toBe('speaking');
    const done = updateThreadTurns(next, next.turns.map((turn) => ({ ...turn, streaming: false })));
    expect(done.running).toBe(false);
    expect(done.activeRunId).toBeUndefined();
    thread.turns[0].source = 'PROACTIVE';
    expect(selectWorkbenchAppearance(state).state).toBe('speaking');
    thread.running = false;
    expect(selectWorkbenchAppearance(state).state).toBe('idle');
    expect(selectWorkbenchAppearance({ ...state, lastResult: { sessionId: 's', runId: 'A', state: 'failed' } }).state).toBe('idle');
    expect(selectWorkbenchAppearance({ ...state, lastResult: { sessionId: 's', runId: 'B', state: 'success' } }).state).toBe('success');
  });

  it('hydrates a real cold workbench from v1 while preserving custom and specialist profiles', async () => {
    const prefs = new Map([['dcc_buddy_workbench_prefs_v1', '{"skin":"chick"}']]);
    vi.stubGlobal('localStorage', { getItem: (key: string) => prefs.get(key), setItem: (key: string, value: string) => prefs.set(key, value) });
    vi.resetModules();
    const { useWorkbenchStore: restored } = await import('../stores/useWorkbenchStore');
    const state = restored.getState();
    expect(state.skin).toBe('chick');
    expect(JSON.parse(prefs.get(WORKBENCH_PREFS)!)).toEqual({ skin: 'chick' });
    const avatar = 'https://example.invalid/lead.webp';
    const cuemeshAgents = [{ id: state.leadAgentId, avatar }, { id: 'rigger', avatar: 'rig' }] as typeof state.cuemeshAgents;
    expect(selectWorkbenchAppearance({ ...state, cuemeshAgents }).avatar).toBe(avatar);
    expect(selectWorkbenchAppearance({ ...state, cuemeshAgents }, 'rigger').avatar).toBe('rig');
    cuemeshAgents[0].avatar = 'rig';
    expect(selectWorkbenchAppearance({ ...state, cuemeshAgents }).avatar).toBe('rig');
  });

  it('rechecks a cached live status before showing a late tool and drops unowned deltas', async () => {
    vi.stubGlobal('window', { setTimeout, clearTimeout });
    const client = new CueMeshClient('http://localhost', 'http://localhost');
    vi.spyOn(client, 'getRun')
      .mockResolvedValueOnce({ id: 'next', status: 'running' })
      .mockResolvedValue({ id: 'next', status: 'completed' });
    vi.spyOn(client, 'getSessionEvents')
      .mockResolvedValueOnce({ next_after: 3, events: [
        { seq: 1, event_type: 'prompt.delta', data: { run_id: 'before', delta: 'old' } },
        { seq: 2, event_type: 'prompt.delta', data: { run_id: 'next', session_id: 'other', delta: 'foreign' } },
        { seq: 3, event_type: 'prompt.delta', data: { delta: 'unknown' } },
      ] })
      .mockResolvedValueOnce({ next_after: 4, events: [
        { seq: 4, event_type: 'prompt.tool.started', data: { run_id: 'next', tool_id: 't', kind: 'cua' } },
      ] })
      .mockResolvedValue({ next_after: 4, events: [] });
    const onEvents = vi.fn();
    const onActivity = vi.fn();
    await client.watchSessionRun({
      sessionId: 's', runId: 'next', initialCursor: 0, signal: new AbortController().signal,
      onEvents, onActivity,
    });
    expect(onEvents).toHaveBeenCalledTimes(1);
    expect(onActivity.mock.calls.flat()).toEqual(['thinking', 'idle']);
  });

  it('rejects a stuck primary event page instead of replaying its tool starts', async () => {
    const client = new CueMeshClient('http://localhost', 'http://localhost');
    vi.spyOn(client, 'getRun').mockResolvedValue({ id: 'r', status: 'running' });
    vi.spyOn(client, 'getSessionEvents').mockResolvedValue({ next_after: 1, events: [
      { seq: 1, event_type: 'prompt.tool.started', data: { run_id: 'r', tool_id: 't', kind: 'mcp' } },
    ] });
    const onActivity = vi.fn();
    await expect(client.watchSessionRun({
      sessionId: 's', runId: 'r', initialCursor: 1, signal: new AbortController().signal,
      onEvents: () => {}, onActivity,
    })).rejects.toThrow('cursor did not advance');
    expect(onActivity).not.toHaveBeenCalled();
  });

  it('projects the primary CueMesh run stream without trusting prior session history or final pages', async () => {
    vi.stubGlobal('window', { setTimeout, clearTimeout });
    const client = new CueMeshClient('http://localhost', 'http://localhost');
    const states: PersonaState[] = [];
    vi.spyOn(client, 'getRun')
      .mockResolvedValueOnce({ id: 'r', status: 'running' })
      .mockResolvedValueOnce({ id: 'r', status: 'running' })
      .mockResolvedValue({ id: 'r', status: 'completed' });
    const started = (seq: number, run_id: string) => ({
      seq, event_type: 'prompt.tool.started',
      data: { tool_id: 'same', run_id, tool_name: 'inspect', status: 'running',
        tool_transport: 'mcp' as const, kind: 'mcp' },
    });
    vi.spyOn(client, 'getSessionEvents')
      .mockResolvedValueOnce({ next_after: 1, events: [started(1, 'other')] })
      .mockResolvedValueOnce({ next_after: 2, events: [started(2, 'r')] })
      .mockResolvedValueOnce({ next_after: 3, events: [{ seq: 3, event_type: 'prompt.tool.completed',
        data: { run_id: 'r', tool_id: 'same', status: 'done' } }] })
      .mockResolvedValueOnce({ next_after: 4, events: [started(4, 'r')] })
      .mockResolvedValue({ next_after: 4, events: [] });
    await client.watchSessionRun({
      sessionId: 's', runId: 'r', initialCursor: 0, signal: new AbortController().signal,
      onEvents: () => {}, onActivity: (activity) => states.push(activity),
    });
    expect(states).toEqual(['thinking', 'mcp', 'thinking', 'idle']);
  });
});
