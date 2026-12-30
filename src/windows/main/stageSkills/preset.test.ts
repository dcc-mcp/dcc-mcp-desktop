import { describe, expect, it } from 'vitest';
import { exportPreset, parsePreset, planPreset, presetFormat, presetBytes } from './preset.js';
import { pinLimit, recommendSkills, registeredSkills, type SkillPin, type SkillScope } from './rules.js';

const destination = { agentId: 'modeler', host: 'maya', phase: 'modeling' } as const;
const full: SkillPin[] = [
  { ...destination, skillId: 'mesh-check', group: 'shortcuts' },
  { ...destination, skillId: 'mesh-review', group: 'gallery' },
];
const pack = exportPreset(full, destination)!;

describe('portable stage shortcuts', () => {
  it('serializes one stage without agent, project, account, path, session or instructions', () => {
    const raw = [
      { ...full[0], grant: 'never', prompt: 'never', path: 'never' },
      full[1], { ...full[1], host: 'blender' }, { ...full[0], phase: 'review' as const },
      { ...full[0], agentId: 'producer' },
    ];
    const json = JSON.stringify(exportPreset(raw, destination));
    expect(json).toBe(JSON.stringify({
      format: presetFormat, host: 'maya', phase: 'modeling',
      items: [{ skillId: 'mesh-check', group: 'shortcuts' }, { skillId: 'mesh-review', group: 'gallery' }],
    }));
    expect(parsePreset('\uFEFF' + json)).toEqual(pack);
    expect(exportPreset(full, { ...destination, agentId: 'other' })).toBeUndefined();
  });

  it('rejects additional instructions, ambiguous entries and invalid IDs before showing a preview', () => {
    const item = pack.items[0];
    for (const invalid of [
      null, [], {}, { ...pack, version: 2 }, { ...pack, format: 'v2' }, { ...pack, host: 'all' },
      { ...pack, phase: 'anything' }, { ...pack, agentId: 'owner' }, { ...pack, items: [] },
      { ...pack, items: [item, item] }, { ...pack, items: [{ ...item, prompt: 'do something' }] },
      { ...pack, items: [item, { ...item, skillId: '../bad' }] },
      { ...pack, items: [{ ...item, group: 'auto' }] }, { ...pack, items: [null] },
      { ...pack, items: Array.from({ length: pinLimit + 1 }, (_, i) => ({ ...item, skillId: 'id-' + i })) },
    ]) expect(parsePreset(JSON.stringify(invalid))).toBeUndefined();
    for (const bad of ['', '{', ' '.repeat(presetBytes) + JSON.stringify(pack)]) expect(parsePreset(bad)).toBeUndefined();
  });

  it('only appends to the selected local agent, never silently replaces other entries', () => {
    const local = { ...destination, agentId: 'artist' };
    const existing = [{ ...full[0], ...local }];
    const plan = planPreset(pack, local, existing, () => 'available');
    expect(plan).toMatchObject({ kind: 'preview', exceedsLimit: false,
      additions: [{ ...full[1], agentId: 'artist' }] });
    expect(existing).toHaveLength(1);
    expect(planPreset(pack, { ...local, phase: 'fx' }, [], () => 'available').kind).toBe('context');
    expect(planPreset(pack, { ...local, host: 'unreal' }, [], () => 'available').kind).toBe('context');
    expect(planPreset(pack, { ...local, agentId: '../escape' }, [], () => 'available').kind).toBe('invalid');
  });

  it('omits disabled IDs and keeps unverified references out of recommendations', () => {
    const plan = planPreset(pack, destination, [], id => id === 'mesh-review' ? 'disabled' : 'missing');
    if (plan.kind !== 'preview') throw Error('Preview expected');
    expect(plan.additions).toEqual([full[0]]);
    const scope: SkillScope = { ...destination, agents: [{
      id: destination.agentId, name: 'Artist', provider: null, avatar: null, description: '',
      instructions: '', model: null,
    }] };
    expect(recommendSkills(plan.additions, registeredSkills([]), scope, 'modeling').pins).toEqual([]);
  });

  it('does not truncate an overflowing team preset', () => {
    const many = Array.from({ length: pinLimit - 1 }, (_, i) => ({ ...full[0], skillId: 'old-' + i }));
    expect(planPreset(pack, destination, many, () => 'available')).toMatchObject({ exceedsLimit: true });
  });
});
