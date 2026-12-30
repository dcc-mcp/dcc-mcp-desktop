import { describe, expect, it } from 'vitest';
import { cueMeshRunOptions } from '../api/runAdmission';
import type { BuddyInstance } from '../types/workbench';
import { captureDccRun, resolveDccRun } from './dccRunTarget';
import { captureSkill, resolveSkills } from './skillSelection';

const a: BuddyInstance = {
  id: '193d41d7-b55b-49a7-8011-acd40d423a33', name: 'Maya 2022', dccApp: 'maya',
  hostPid: 3812, port: '0', version: '2022', scene: 'A', nodes: [], online: true, protocol: 'mcp', loadedSkills: [],
};
const b = { ...a, id: '877e23f8-3a4d-46cd-8129-61198eb578a4', hostPid: 9142, scene: 'B' };
const scope = { instances: [a, b], pendingDccRefs: [], pendingDccBindings: {}, activeBoundDccId: a.id };
const bound = resolveDccRun(captureDccRun(scope, 'desktop'), [b, a]);
const blank = { ...scope, activeBoundDccId: null };
const request = captureSkill('mesh-check', 'guidance', 'modeler', 7, scope, 'desktop')!;
const tool = captureSkill('maya-scene', 'instance', 'modeler', 7, scope, 'desktop')!;

describe('stage skill dispatch', () => {
  it('keeps guidance, ordinary chips and exact-instance tools separate in CueMesh options', () => {
    const result = resolveSkills(['local-review', 'mesh-check', 'maya-scene'], [request, tool], 'modeler', 7, bound);
    expect(result).toEqual({ guidance: ['mesh-check'], local: ['local-review'], instance: ['maya-scene'] });
    expect(cueMeshRunOptions({ skill_ids: result?.guidance })).toEqual({ skill_ids: ['mesh-check'] });
  });

  it('never transfers a queued skill to a new agent, service, process or registration', () => {
    for (const replacement of [b, { ...a, hostPid: b.hostPid }, { ...a, dccApp: 'unreal' }]) {
      const changed = { ...scope, activeBoundDccId: replacement.id, instances: [replacement] };
      const route = resolveDccRun(captureDccRun(changed, 'desktop'), changed.instances);
      expect(resolveSkills([tool.id], [tool], 'modeler', 7, route)).toBeUndefined();
    }
    expect(resolveSkills([request.id], [request], 'modeler', 8, bound)).toBeUndefined();
    expect(resolveSkills([request.id], [request], 'reviewer', 7, bound)).toBeUndefined();
    expect(resolveSkills([request.id], [request], 'modeler', 7, { kind: 'unbound' })).toBeUndefined();
    expect(resolveSkills([request.id], [request, tool], 'modeler', 7, bound)).toBeUndefined();
  });

  it('only permits declared guidance without an instance on an unbound desktop', () => {
    const item = captureSkill('plan', 'guidance', 'lead', 3, blank, 'desktop')!;
    expect(captureSkill('maya-scene', 'instance', 'lead', 3, blank, 'desktop')).toBeUndefined();
    expect(captureSkill('../scope', 'guidance', 'lead', 3, blank, 'desktop')).toBeUndefined();
    expect(resolveSkills(['plan'], [item], 'lead', 3, { kind: 'unbound' })?.guidance).toEqual(['plan']);
    expect(resolveSkills(['plan'], [item], 'lead', 3, bound)).toBeUndefined();
  });

  it('does not truncate duplicates or a selection over the CueMesh guidance limit', () => {
    const many = Array.from({ length: 17 }, (_, i) => ({ ...request, id: 'item-' + i }));
    expect(resolveSkills(many.map(item => item.id), many, 'modeler', 7, bound)).toBeUndefined();
    expect(resolveSkills([request.id], [request, request], 'modeler', 7, bound)).toBeUndefined();
  });
});
