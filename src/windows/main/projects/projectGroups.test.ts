import { describe, expect, it, vi } from 'vitest';
import type { RegisteredProject } from '../../../api/projectRegistry';
import type { WorkbenchThread } from '../../../types/workbench';
import { isProjectThread, projectAgents, projectGroups } from './projectGroups';

vi.mock('../../../api/workbenchCommands', () => ({ getCueMeshHostStatus: vi.fn() }));

const old = '2026-01-01T00:00:00Z';
const recent = '2026-01-02T00:00:00Z';
const empty = { id: 'proj-empty', path: '/fixture/empty', title: 'Shot 2', created_at: recent };
const scene = { id: 'proj-scene', path: '\\\\?\\R:\\Book\\scene', title: 'Shot 10', created_at: null };
const personalSessionId = 'personal_lead';
const activeThreadId = 'active';

function chat(id: string, projectDir?: string, patch: Partial<WorkbenchThread> = {}): WorkbenchThread {
  return {
    id, cuemeshSessionId: 'session-' + id, title: id, agentId: 'agent', running: false, turns: [],
    eventCursor: 0, updatedAt: old, projectDir, ...patch,
  };
}

function group(threads: WorkbenchThread[], projects: RegisteredProject[] = [empty, scene],
  options: Partial<Parameters<typeof projectGroups>[0]> = {}) {
  return projectGroups({ personalSessionId, activeThreadId, threads, projects, locale: 'en', ...options });
}

describe('project ownership and chat identity', () => {
  const owner = { id: 'canonical', name: 'Lead', role: 'lead', can_chat: true };
  const lead = { id: 'preferred', name: 'Preferred', role: 'runtime', can_chat: true };
  const bot = { id: 'custom-key', name: 'Key', role: 'specialist', can_chat: true };
  it.each(['muse', 'grok-bots', 'studio'] as const)('uses the base lead and the right chat agent in %s', mode => {
    expect(projectAgents([bot, lead, owner], mode, lead.id, bot.id)).toEqual({
      owner, chat: mode === 'muse' ? lead : bot,
    });
  });

  it('never uses a guessed id, copied template, disabled manifest or ambiguous lead', () => {
    const agents = [
      { ...bot, role: 'lead' }, { ...lead, role: 'lead', templateId: 'base' },
      { ...owner, enabled: false }, { ...lead, id: 'voxy-lead', isLead: true },
    ];
    expect(projectAgents(agents, 'muse', 'voxy-lead', bot.id).owner).toBeUndefined();
    expect(projectAgents([owner, { ...owner, id: 'other' }], 'muse', 'none', bot.id).owner).toBeUndefined();
  });

  it.each([{ can_chat: false }, { available: false }, { available_pending: true }, { enabled: false }])(
    'does not switch to the lead when the selected Bot cannot chat', patch => {
      expect(projectAgents([owner, { ...bot, ...patch }], 'grok-bots', owner.id, bot.id)).toEqual({
        owner, chat: undefined,
      });
    },
  );
});

describe('sidebar project projection', () => {
  it('keeps empty projects, combines equivalent Windows paths and counts each pinned session once', () => {
    const first = chat('layout', 'r:/book/Scene/', { gitBranch: 'one', worktreePath: 'R:/trees/one' });
    const pin = chat('review', 'R:\\Book\\scene', { pinned: true });
    const threads = [first, pin, { ...pin, id: 'duplicate' }, chat('other'), chat('legacy', '/fixture/Legacy')];
    const before = structuredClone(threads);
    const groups = group(threads);
    expect(groups.map(row => [row.label, row.threads.map(thread => thread.id)])).toEqual([
      ['Shot 2', []], ['Legacy', ['legacy']], ['Shot 10', ['review', 'layout']],
    ]);
    expect(groups[2].rawProjectDir).toBe(scene.path);
    expect(groups[2].threads[1]).toBe(first);
    expect(threads).toEqual(before);
  });

  it('does not group on branch, worktree, title, prefix or folded POSIX paths', () => {
    const project = { ...empty, title: 'Shared', path: '/fixture/Shared' };
    const second = { ...project, id: 'second', path: '/fixture/shared' };
    const threads = [
      chat('first', project.path, { worktreePath: second.path }),
      chat('second', second.path + '/'), chat('third', '/fixture/shared/sub'),
    ];
    const rows = group(threads, [project, second]);
    expect(rows).toHaveLength(3);
    expect(rows.find(row => row.project?.id === project.id)).toMatchObject({ detail: 'Shared', threads: [threads[0]] });
    expect(rows.find(row => row.project?.id === second.id)).toMatchObject({ detail: 'shared', threads: [threads[1]] });
  });

  it('shows the shortest distinct suffix for duplicate folder names', () => {
    const rows = group([chat('one', '/one/Shot'), chat('two', '/two/Shot')], []);
    expect(rows.map(row => row.detail)).toEqual(['one/Shot', 'two/Shot']);
  });

  it('sorts projects by activity or natural title and keeps pinned rows first', () => {
    const threads = [
      chat('c', scene.path, { updatedAt: '2026-01-03T00:00:00Z' }),
      chat('b', scene.path), chat('z', scene.path, { pinned: true }),
    ];
    expect(group(threads).map(row => row.label)).toEqual(['Shot 10', 'Shot 2']);
    const sorted = group(threads, undefined, { sortBy: 'title' });
    expect(sorted.map(row => row.label)).toEqual(['Shot 2', 'Shot 10']);
    expect(sorted[1].threads.map(thread => thread.id)).toEqual(['z', 'b', 'c']);
  });

  it('filters by title, alias, path and session without losing a just-created project', () => {
    const threads = [chat('Sun', scene.path), chat('Moon', scene.path)];
    const aliases = { 'r:/book/scene': 'Lookdev' };
    for (const query of ['shot 10', 'LOOKDEV', 'book']) {
      expect(group(threads, undefined, { query, aliases })[0]).toMatchObject({ label: 'Lookdev', threads });
    }
    expect(group(threads, undefined, { query: ' moon ' })[0].threads).toEqual([threads[1]]);
    expect(group(threads, undefined, { query: 'absent', revealId: empty.id })).toMatchObject([{ project: empty }]);
    expect(group(threads, undefined, { query: 'shot 2' })).toMatchObject([{ project: empty }]);
  });

  it('excludes unrelated, draft, archived, personal, background and orphan rows consistently', () => {
    const archived = { ...chat('old', scene.path), archived: true };
    const ignored = [
      chat('unbound'), chat('relative', '../fixture'), chat('remote', '//host/share'),
      chat(personalSessionId, scene.path), chat('other', scene.path, { cuemeshSessionId: 'personal_other' }),
      chat('draft', scene.path, { isDraft: true }), chat('local', scene.path, { cuemeshSessionId: 'draft:agent:1' }),
      chat('orphan', scene.path, { rawTitleWasSessionId: true }), chat('[Proactive Check-in]', scene.path), archived,
    ];
    for (const thread of ignored) expect(isProjectThread(thread, personalSessionId, activeThreadId)).toBe(false);
    const active = chat(activeThreadId, scene.path, { rawTitleWasSessionId: true });
    expect(group([...ignored, active], [scene])[0].threads).toEqual([active]);
  });

  it('keeps the old Studio alias keys for unregistered groups without folding two registered projects', () => {
    const threads = [chat('A', '/fixture/Scene'), chat('B', '/FIXTURE/scene/')];
    expect(group(threads, [], { legacyGrouping: true })).toMatchObject([{ key: 'proj:/fixture/scene', threads }]);
    const registered = threads.map(thread => ({ ...empty, id: thread.id, path: thread.projectDir }));
    expect(group(threads, registered, { legacyGrouping: true })).toHaveLength(2);
  });
});
