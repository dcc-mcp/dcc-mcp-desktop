import { afterEach, describe, expect, it, vi } from 'vitest';
import { cuemeshClient } from '../../api/cuemeshClient';
import { filterBotRosterAgents, isUserBotRosterAgent } from './WorkspaceModeSidebar';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('bot roster agent mapping and filtering', () => {
  it('maps role, template_id, and lead flag in listAgents and retains specialists in Bot roster', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        Response.json({
          agents: [
            { id: 'voxy-lead', name: 'DCC Buddy', role: 'lead', can_chat: true },
            { id: 'maya-td-bot', name: 'Maya Lighting TD', role: 'specialist', can_chat: true },
            { id: 'custom-rig-bot', name: 'Rig Bot', template_id: 'tpl_rig', can_chat: true },
            { id: 'workbuddy', name: 'WorkBuddy', type: 'workbuddy', can_chat: true },
            { id: 'codex-runtime', name: 'Codex Runtime', can_chat: true },
          ],
        }),
      ),
    );

    const agents = await cuemeshClient.listAgents();
    expect(agents.find((a) => a.id === 'voxy-lead')?.isLead).toBe(true);
    expect(agents.find((a) => a.id === 'maya-td-bot')?.role).toBe('specialist');
    expect(agents.find((a) => a.id === 'custom-rig-bot')?.templateId).toBe('tpl_rig');

    const visibleIds = agents
      .filter((agent) => isUserBotRosterAgent(agent, 'voxy-lead'))
      .map((agent) => agent.id);
    expect(visibleIds).toEqual(['voxy-lead', 'maya-td-bot', 'custom-rig-bot']);
  });

  it('excludes every lead-marked agent from the grok-bots roster, not just the selected lead id', () => {
    const agents = [
      { id: 'claude-lead', isLead: true, role: 'lead' },
      { id: 'voxy-lead', role: 'lead' },
      { id: 'maya-td-bot', role: 'specialist' },
      { id: 'custom-rig-bot', templateId: 'tpl_rig' },
    ];

    // Personal lead is a different runtime: both lead-marked entries must stay
    // out of Bot mode so the roster stays empty until a specialist exists.
    expect(filterBotRosterAgents(agents, 'claude-lead', 'grok-bots').map((a) => a.id)).toEqual([
      'maya-td-bot',
      'custom-rig-bot',
    ]);
    // Outside Bot mode the full user roster (including leads) is preserved.
    expect(filterBotRosterAgents(agents, 'claude-lead', 'personal').map((a) => a.id)).toEqual([
      'claude-lead',
      'voxy-lead',
      'maya-td-bot',
      'custom-rig-bot',
    ]);
  });
});
