import { describe, expect, it, vi, beforeEach } from 'vitest';
import type { Connection, DccInstance } from './client';

const readMock = vi.hoisted(() => vi.fn());

vi.mock('./client', () => ({
  mapDccInventory: (data: { instances?: DccInstance[] }) => data.instances ?? [],
  read: (connection: Connection, op: unknown) => readMock(connection, op),
}));

import {
  confirmDccSkill,
  listDccSkills,
  liveSkillTargets,
  namedDccSkill,
  normalizeCatalog,
  resolveDccChoice,
  sameTarget,
  type SkillTarget,
} from './dccTurnSkills';

const connection = { id: 'conn-1' } as unknown as Connection;
const targetA: SkillTarget = {
  id: '90127a48-9620-4c28-902d-24b3fd489035',
  app: 'blender',
  label: 'Studio A',
  host_pid: 88,
  gateway_id: 'desk',
};
const targetB: SkillTarget = {
  ...targetA,
  id: '1dbc62ad-e7ab-4508-ad95-b95bed87f484',
  host_pid: 99,
};
const makeInstance = (overrides: Partial<DccInstance>): DccInstance =>
  ({ ...targetA, ...overrides }) as DccInstance;

beforeEach(() => {
  readMock.mockReset();
});

describe('liveSkillTargets and sameTarget', () => {
  it('keeps only unique UUID targets for supported hosts with valid PIDs', () => {
    const duplicate = makeInstance({ id: targetB.id, host_pid: 100 });
    const filtered = liveSkillTargets([
      makeInstance({}),
      makeInstance(targetB),
      duplicate,
      makeInstance({ id: 'not-a-uuid' }),
      makeInstance({ id: '2dbc62ad-e7ab-4508-ad95-b95bed87f484', app: 'photoshop' }),
      makeInstance({ id: '3dbc62ad-e7ab-4508-ad95-b95bed87f484', host_pid: 0 }),
      makeInstance({ id: '4dbc62ad-e7ab-4508-ad95-b95bed87f484', host_pid: 1.5 }),
      makeInstance({ id: '5dbc62ad-e7ab-4508-ad95-b95bed87f484', host_pid: 0x1_0000_0000 }),
    ]);
    expect(filtered).toEqual([targetA]);
  });

  it('compares id, host_pid, app, and gateway_id', () => {
    expect(sameTarget(targetA, { ...targetA })).toBe(true);
    expect(sameTarget(targetA, { ...targetA, id: targetB.id })).toBe(false);
    expect(sameTarget(targetA, { ...targetA, host_pid: 89 })).toBe(false);
    expect(sameTarget(targetA, { ...targetA, app: 'maya' })).toBe(false);
    expect(sameTarget(targetA, { ...targetA, gateway_id: 'other' })).toBe(false);
  });
});

describe('normalizeCatalog', () => {
  it('normalizes loaded, discovered, and unavailable skills including uppercase IDs', () => {
    const rows = normalizeCatalog({
      instance_id: targetA.id,
      skills: [
        { name: 'Blender-Camera.v2', status: 'loaded', loaded: true, available: true },
        { name: 'blender-lighting', status: 'discovered', loaded: false, available: true },
        { name: 'blender-broken', status: 'loaded', loaded: false, available: true },
        { name: 'blender-missing', status: 'unavailable', loaded: false, available: true },
      ],
    }, targetA);

    expect(rows).toEqual([
      { name: 'Blender-Camera.v2', status: 'loaded', loaded: true, available: true },
      { name: 'blender-lighting', status: 'discovered', loaded: false, available: true },
      { name: 'blender-broken', status: 'unavailable', loaded: false, available: false },
      { name: 'blender-missing', status: 'unavailable', loaded: false, available: false },
    ]);
  });

  it('rejects mismatched instance, invalid payload size, bad identifiers, and duplicates', () => {
    expect(() => normalizeCatalog({ instance_id: targetB.id, skills: [] }, targetA)).toThrow('不属于当前实例');
    expect(() => normalizeCatalog({ instance_id: targetA.id, skills: 'bad' }, targetA)).toThrow('不属于当前实例');
    expect(() =>
      normalizeCatalog({ instance_id: targetA.id, skills: Array.from({ length: 1601 }) }, targetA),
    ).toThrow('不属于当前实例');
    expect(() =>
      normalizeCatalog({ instance_id: targetA.id, skills: [{ name: '-bad', status: 'loaded', loaded: true }] }, targetA),
    ).toThrow('重复或无效');
    expect(() =>
      normalizeCatalog({
        instance_id: targetA.id,
        skills: [
          { name: 'blender-camera', status: 'loaded', loaded: true },
          { name: 'blender-camera', status: 'loaded', loaded: true },
        ],
      }, targetA),
    ).toThrow('重复或无效');
  });
});

describe('namedDccSkill', () => {
  it('parses prefixes, dotted names, and sentence-ending periods', () => {
    expect(namedDccSkill('  $dcc:blender-camera check')).toBe('blender-camera');
    expect(namedDccSkill('$Maya-Scene.v2.')).toBe('maya-scene.v2');
    expect(namedDccSkill('请使用技能：houdini-sim，检查')).toBe('houdini-sim');
    expect(namedDccSkill('use skill blender-camera. Next')).toBe('blender-camera');
    expect(namedDccSkill('normal message')).toBeUndefined();
    expect(() => namedDccSkill('$dcc:')).toThrow('完整的技能名称');
  });
});

describe('resolveDccChoice', () => {
  const choice = { target: targetA, name: 'blender-camera' };

  it('validates explicit choice against text and live targets', () => {
    expect(resolveDccChoice('check lighting', choice, [targetA, targetB], targetA.id)).toEqual(choice);
    expect(() => resolveDccChoice('$blender-other', choice, [targetA], targetA.id)).toThrow('不一致');
    expect(() => resolveDccChoice('ok', choice, [targetA], targetB.id)).toThrow('已更改');
    expect(() => resolveDccChoice('ok', choice, [{ ...targetA, host_pid: 101 }], targetA.id)).toThrow('已更改');
  });

  it('resolves named skill when unambiguous and rejects ambiguous or missing targets', () => {
    expect(resolveDccChoice('hello', undefined, [targetA], targetA.id)).toBeUndefined();
    expect(resolveDccChoice('$blender-camera', undefined, [targetA, targetB], targetA.id)).toEqual(choice);
    expect(() => resolveDccChoice('$blender-camera', undefined, [targetA, targetB])).toThrow('多个在线实例');
    expect(() => resolveDccChoice('$maya-scene', undefined, [targetA])).toThrow('没有可确认的目标实例');
  });
});

describe('listDccSkills and confirmDccSkill', () => {
  it('lists and normalizes catalog entries', async () => {
    readMock.mockResolvedValueOnce({
      instance_id: targetA.id,
      skills: [{ name: 'blender-camera', status: 'loaded', loaded: true, available: true }],
    });
    const rows = await listDccSkills(connection, targetA);
    expect(rows[0].loaded).toBe(true);
    expect(readMock).toHaveBeenCalledWith(connection, { kind: 'dcc_skills', instance_id: targetA.id });
  });

  it('accepts an already-loaded skill without issuing load_dcc_skill', async () => {
    readMock
      .mockResolvedValueOnce({ instances: [targetA] })
      .mockResolvedValueOnce({
        instance_id: targetA.id,
        skills: [{ name: 'blender-camera', status: 'loaded', loaded: true, available: true }],
      })
      .mockResolvedValueOnce({ instances: [targetA] });

    await confirmDccSkill(connection, { target: targetA, name: 'blender-camera' }, () => {});
    expect(readMock.mock.calls.map(call => call[1].kind)).toEqual(['dcc_instances', 'dcc_skills', 'dcc_instances']);
  });

  it('loads a discovered skill and verifies receipt and readback', async () => {
    readMock
      .mockResolvedValueOnce({ instances: [targetA] })
      .mockResolvedValueOnce({
        instance_id: targetA.id,
        skills: [{ name: 'blender-camera', status: 'discovered', loaded: false, available: true }],
      })
      .mockResolvedValueOnce({ instances: [targetA] })
      .mockResolvedValueOnce({ instance_id: targetA.id, name: 'blender-camera', loaded: true })
      .mockResolvedValueOnce({
        instance_id: targetA.id,
        skills: [{ name: 'blender-camera', status: 'loaded', loaded: true, available: true }],
      })
      .mockResolvedValueOnce({ instances: [targetA] });

    await confirmDccSkill(connection, { target: targetA, name: 'blender-camera' }, () => {});
    expect(readMock.mock.calls.map(call => call[1].kind)).toEqual([
      'dcc_instances',
      'dcc_skills',
      'dcc_instances',
      'load_dcc_skill',
      'dcc_skills',
      'dcc_instances',
    ]);
  });

  it('rejects offline target, unavailable skill, mismatched receipt, and failed readback', async () => {
    const choice = { target: targetA, name: 'blender-camera' };

    readMock.mockResolvedValueOnce({ instances: [{ ...targetA, host_pid: 999 }] });
    await expect(confirmDccSkill(connection, choice, () => {})).rejects.toThrow('已离线或重新启动');

    readMock
      .mockResolvedValueOnce({ instances: [targetA] })
      .mockResolvedValueOnce({
        instance_id: targetA.id,
        skills: [{ name: 'blender-camera', status: 'unavailable', loaded: false, available: false }],
      });
    await expect(confirmDccSkill(connection, choice, () => {})).rejects.toThrow('暂不可用');

    readMock
      .mockResolvedValueOnce({ instances: [targetA] })
      .mockResolvedValueOnce({
        instance_id: targetA.id,
        skills: [{ name: 'blender-camera', status: 'discovered', loaded: false, available: true }],
      })
      .mockResolvedValueOnce({ instances: [targetA] })
      .mockResolvedValueOnce({ instance_id: targetA.id, name: 'wrong', loaded: true });
    await expect(confirmDccSkill(connection, choice, () => {})).rejects.toThrow('加载回执');

    readMock
      .mockResolvedValueOnce({ instances: [targetA] })
      .mockResolvedValueOnce({
        instance_id: targetA.id,
        skills: [{ name: 'blender-camera', status: 'discovered', loaded: false, available: true }],
      })
      .mockResolvedValueOnce({ instances: [targetA] })
      .mockResolvedValueOnce({ instance_id: targetA.id, name: 'blender-camera', loaded: true })
      .mockResolvedValueOnce({
        instance_id: targetA.id,
        skills: [{ name: 'blender-camera', status: 'discovered', loaded: false, available: true }],
      });
    await expect(confirmDccSkill(connection, choice, () => {})).rejects.toThrow('未确认技能已加载');
  });
});
