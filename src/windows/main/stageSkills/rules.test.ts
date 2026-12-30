import { describe, expect, it } from 'vitest';
import { agentGuidance } from '../../../api/homeSkillPreferences.js';
import type { CueMeshAgentProfile } from '../../../types/workbench.js';
import { hostKey, pinLimit, readPins, recommendSkills, registeredSkills, skillStatus,
  type Registration, type SkillPin, type SkillScope } from './rules.js';

const pin: SkillPin = { skillId: 'mesh-review', phase: 'modeling', host: 'maya', agentId: 'art', group: 'gallery' };
const skill: Registration = {
  id: pin.skillId, name: 'A different title', source: '~/.agents/skills', path: 'mesh-review/SKILL.md',
  category: 'general', description: 'Any software', estimated_tokens: 35, has_tools_yaml: false,
};
const scope: SkillScope = {
  host: 'maya', agentId: 'art', agents: [{ id: 'art' }, { id: 'other' }] as CueMeshAgentProfile[],
};

describe('stage skill rules', () => {
  it('gives personal placement priority within the same agent, host and phase even when its group is hidden', () => {
    const guidance = agentGuidance({
      agent_id: 'art', prompt_guidance: [skill.id],
      skills: { status: 'supported', items: [
        { id: skill.id, name: 'Check mesh', source: 'declared', enabled: true, drift: false, invocable: false },
      ] },
      home_shortcuts: [
        { skillId: skill.id, host: 'maya', phase: 'modeling', group: 'shortcuts' },
        { skillId: skill.id, host: 'maya', phase: 'rigging', group: 'shortcuts' },
        { skillId: skill.id, host: 'blender', phase: 'review', group: 'gallery' },
        { skillId: skill.id, host: 'maya', phase: 'all', group: 'gallery' },
      ],
    }, 'art');
    const catalog = registeredSkills([], undefined, guidance);
    const active = { ...scope, guidance };
    const matches = recommendSkills([pin], catalog, active, 'modeling');
    expect(matches.stages).toEqual(new Set(['modeling', 'rigging']));
    expect(matches.pins).toMatchObject([{ ...pin, source: 'guidance' }]);
    expect(recommendSkills([pin], catalog, active, 'modeling', group => group !== 'gallery').pins).toEqual([]);
    expect(recommendSkills([pin], catalog, active, 'rigging').pins).toMatchObject([
      { group: 'shortcuts', phase: 'rigging', source: 'guidance', automatic: true },
    ]);
    expect(recommendSkills([], catalog, { ...active, agentId: 'other' }, 'modeling').pins).toEqual([]);
    expect(recommendSkills([], catalog, { ...active, agents: [] }, 'modeling').pins).toEqual([]);
    expect(recommendSkills([], catalog, { ...active, host: 'blender' }, 'modeling').pins).toEqual([]);
    expect(recommendSkills([], catalog, active, 'modeling', () => false).stages.size).toBe(0);
    expect(recommendSkills([pin], registeredSkills([skill], undefined, guidance), active, 'modeling').pins).toEqual([pin]);
  });

  it('requires the exact configured skill, agent, host and phase without using names or descriptions', () => {
    const catalog = registeredSkills([skill, { ...skill, id: 'maya-modeling', name: pin.skillId }]);
    const result = recommendSkills([pin], catalog, scope, 'modeling');
    expect(result.pins).toEqual([pin]);
    expect(recommendSkills([], catalog, scope, 'modeling').pins).toEqual([]);
    expect(recommendSkills([pin], catalog, scope, 'review')).toEqual({ pins: [], stages: new Set(['modeling']) });
    for (const change of [{ agentId: 'other' }, { host: 'blender' }, { host: '' }, { agents: [] }]) {
      expect(recommendSkills([pin], catalog, { ...scope, ...change }, 'modeling').pins).toEqual([]);
    }
    expect(recommendSkills([pin], registeredSkills([]), scope, 'modeling').pins).toEqual([]);
    expect(hostKey('Autodesk Maya')).toBe('maya');
    expect(hostKey('Review my Maya mesh')).toBeUndefined();
  });

  it('keeps a real registration distinct from placeholders, unconfirmed tools and explicit denials', () => {
    for (const source of ['~/.agents/skills', 'agents', 'codex', 'claude']) {
      expect(skillStatus({ ...skill, source }, scope)).toBe('available');
    }
    for (const patch of [{ source: 'built-in' }, { path: 'builtin://item/SKILL.md' }, { id: '../file' }]) {
      expect(registeredSkills([{ ...skill, ...patch }]).size).toBe(0);
    }
    expect(skillStatus(registeredSkills([skill, skill]).get(skill.id), scope)).toBe('disabled');
    for (const change of [{ source: 'marketplace' }, { path: '' }, { status: 'discovered' }, { status: 'unknown' }]) {
      expect(skillStatus({ ...skill, ...change }, scope)).toBe('discovered');
    }
    for (const change of [{ available: false }, { enabled: false }, { disabled: true }, { status: 'unavailable' }]) {
      expect(skillStatus({ ...skill, ...change }, scope)).toBe('disabled');
    }
    for (const change of [{ available: false }, { can_chat: false }, { enabled: false }, { available_pending: true }]) {
      expect(skillStatus(skill, { ...scope, agents: [{ ...scope.agents[0], ...change }] })).toBe('disabled');
    }
  });

  it('never treats discovery, a global flag or the default router entry as a host load', () => {
    const tool = { ...skill, has_tools_yaml: true, metadata: { 'dcc-mcp': { dcc: 'maya' } }, available: true };
    expect(skillStatus(tool, scope)).toBe('discovered');
    expect(skillStatus({ ...skill, metadata: { 'dcc-mcp': { tools: 'tools.yaml' } } }, scope)).toBe('discovered');
    const target = { id: '3b2b0845-e6b8-4c50-b9ea-9ee85bf9df69', pid: 17, app: 'maya' };
    const loaded = { ...scope, instanceId: target.id, pid: target.pid,
      verified: { target, states: new Map([[skill.id, 'available' as const]]) } };
    expect(skillStatus(tool, loaded)).toBe('available');
    expect(skillStatus(tool, { ...loaded, pid: 18 })).toBe('discovered');
    expect(skillStatus(tool, { ...loaded, instanceId: 'other' })).toBe('discovered');
    expect(skillStatus({ ...tool, id: 'dcc-mcp' }, loaded)).toBe('discovered');
    expect(skillStatus(tool, { ...loaded, host: 'blender' })).toBe('disabled');
    expect(skillStatus({ ...tool, enabled: false }, loaded)).toBe('disabled');
    expect(skillStatus({ ...tool, metadata: undefined }, { ...loaded, host: 'desktop' })).toBe('discovered');
  });

  it('stores bounded scoped IDs and never restores arbitrary draft data', () => {
    expect(readPins([pin, null, { ...pin, path: 'secret', prompt: 'inject', available: true },
      { ...pin, group: 'shortcuts' }, { ...pin, group: 'unknown' }, { ...pin, host: '*' },
      { ...pin, phase: 'typo' }, { ...pin, agentId: '' }, { ...pin, agentId: '*' },
      { ...pin, skillId: 'x'.repeat(65) }, { ...pin, skillId: '$run' }, { ...pin, skillId: '../skill' }]))
      .toEqual([pin, { ...pin, group: 'shortcuts' }]);
    expect(readPins({})).toEqual([]);
    expect(readPins(Array.from({ length: 50 }, (_, i) => ({ ...pin, skillId: 'item-' + i })))).toHaveLength(pinLimit);
  });
});
