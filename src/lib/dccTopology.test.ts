import { describe, expect, it } from 'vitest';
import type { BuddyInstance } from '../types/workbench';
import {
  formatDccAppDisplayName,
  formatInstanceTypeBadge,
  groupDccInstancesByParent,
  groupSpacesDccEntries,
  isHeadlessDccInstance,
  resolveDistinctDccInstanceLabel,
  resolveGuiWindowPid,
} from './dccTopology';

function makeInst(overrides: Partial<BuddyInstance>): BuddyInstance {
  return {
    id: overrides.id ?? 'inst-1',
    name: overrides.name ?? 'Houdini 21.0.440',
    dccApp: overrides.dccApp ?? 'houdini',
    version: overrides.version ?? '21.0.440',
    scene: overrides.scene ?? 'shot.hip',
    protocol: overrides.protocol ?? 'gateway · 127.0.0.1:8765',
    port: overrides.port ?? '8765',
    online: overrides.online ?? true,
    nodes: [],
    loadedSkills: ['dcc-mcp'],
    ...overrides,
  };
}

describe('dccTopology', () => {
  it('groups standalone and worker children spawned from a main GUI host under their parent', () => {
    const guiHost = makeInst({
      id: 'houdini-gui',
      name: 'Houdini FX 21.0.440',
      pid: 105200,
      hostPid: 105136,
      instanceType: 'gui',
      port: '8765',
    });
    const standalone1 = makeInst({
      id: 'houdini-sa-1',
      name: 'Houdini Standalone #1',
      pid: 109001,
      parentPid: 105136,
      instanceType: 'standalone',
      port: '18812',
      scene: 'bake_01.hip',
    });
    const worker2 = makeInst({
      id: 'houdini-wk-2',
      name: 'Houdini PDG Worker #2',
      pid: 109002,
      parentPid: 105136,
      instanceType: 'worker',
      port: '18813',
      scene: 'sim_wedge_02.hip',
    });
    const orphanStandalone = makeInst({
      id: 'blender-headless',
      dccApp: 'blender',
      name: 'Blender 5.1 Headless',
      pid: 22001,
      instanceType: 'headless',
      port: '19001',
    });

    const groups = groupDccInstancesByParent([
      guiHost,
      standalone1,
      worker2,
      orphanStandalone,
    ]);

    expect(groups).toHaveLength(2);
    expect(groups[0]?.root.id).toBe('houdini-gui');
    expect(groups[0]?.children.map((c) => c.id)).toEqual(['houdini-sa-1', 'houdini-wk-2']);
    expect(groups[1]?.root.id).toBe('blender-headless');
    expect(groups[1]?.children).toEqual([]);
  });

  it('groups children matching launchId when parentPid is omitted', () => {
    const gui = makeInst({
      id: 'maya-gui',
      dccApp: 'maya',
      pid: 50892,
      launchId: 'launch-maya-99',
      instanceType: 'gui',
    });
    const child = makeInst({
      id: 'mayapy-1',
      dccApp: 'maya',
      pid: 51001,
      launchId: 'launch-maya-99',
      instanceType: 'standalone',
    });

    const groups = groupDccInstancesByParent([gui, child]);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.children.map((c) => c.id)).toEqual(['mayapy-1']);
  });

  it('prefers hostPid over sidecar pid when resolving GUI window PID', () => {
    const sidecarGui = makeInst({
      name: 'Houdini FX 21.0.440',
      pid: 68356,
      hostPid: 54400,
    });
    expect(resolveGuiWindowPid(sidecarGui)).toBe(54400);

    const directGui = makeInst({ name: 'Houdini FX', pid: 105136 });
    expect(resolveGuiWindowPid(directGui)).toBe(105136);

    const legacyNamed = makeInst({ name: 'Maya 2026 pid 78032' });
    expect(resolveGuiWindowPid(legacyNamed)).toBe(78032);
  });

  it('identifies headless/standalone/worker instances and formats concise badges', () => {
    expect(isHeadlessDccInstance({ instanceType: 'gui' })).toBe(false);
    expect(isHeadlessDccInstance({ instanceType: 'standalone' })).toBe(true);
    expect(isHeadlessDccInstance({ instanceType: 'headless' })).toBe(true);
    expect(isHeadlessDccInstance({ instanceType: 'worker' })).toBe(true);
    expect(formatInstanceTypeBadge({ instanceType: 'standalone' })).toBe('Standalone');
    expect(formatInstanceTypeBadge({ instanceType: 'headless' })).toBe('Headless');
    expect(formatInstanceTypeBadge({ instanceType: 'worker' })).toBe('Worker');
    expect(formatInstanceTypeBadge({ instanceType: 'gui' })).toBeNull();
  });

  it('aggregates multiple local SpeedTree windows into one collapsible Spaces group with distinct labels', () => {
    const groups = groupSpacesDccEntries(
      [],
      [
        { dccApp: 'speedtree', pid: 4101, title: 'SpeedTree - oak_hero.spm' },
        { dccApp: 'speedtree', pid: 4102, title: 'SpeedTree - pine_lod.spm' },
        { dccApp: 'speedtree', pid: 4103, title: 'SpeedTree' },
        { dccApp: 'speedtree', pid: 4104, title: 'SpeedTree' },
      ],
    );

    expect(groups).toHaveLength(1);
    expect(groups[0]?.dccApp).toBe('speedtree');
    expect(groups[0]?.displayName).toBe('SpeedTree');
    expect(groups[0]?.hasConnected).toBe(false);
    expect(groups[0]?.items).toHaveLength(4);
    expect(groups[0]?.items.map((item) => item.label)).toEqual([
      'oak_hero.spm',
      'pine_lod.spm',
      'Instance #3 · PID 4103',
      'Instance #4 · PID 4104',
    ]);
  });

  it('merges connected gateway instances and local windows per DCC app without duplicating same PID', () => {
    const mayaGui = makeInst({
      id: 'maya-1',
      dccApp: 'maya',
      name: 'Maya 2026',
      scene: 'C:\\proj\\rig_shot01.ma',
      pid: 9001,
      port: '18821',
    });
    const mayaSecond = makeInst({
      id: 'maya-2',
      dccApp: 'maya',
      name: 'Maya',
      scene: 'connected',
      pid: 9002,
      port: '18822',
    });
    const groups = groupSpacesDccEntries(
      [mayaGui, mayaSecond],
      [
        { dccApp: 'maya', pid: 9001, title: 'Maya 2026 - rig_shot01.ma' },
        { dccApp: 'blender', pid: 7777, title: 'Blender - prop_chair.blend' },
      ],
    );

    expect(groups).toHaveLength(2);
    expect(groups[0]?.dccApp).toBe('maya');
    expect(groups[0]?.hasConnected).toBe(true);
    expect(groups[0]?.items.map((i) => i.label)).toEqual([
      'rig_shot01.ma',
      'Instance #2 · :18822',
    ]);
    expect(groups[1]?.dccApp).toBe('blender');
    expect(groups[1]?.items[0]?.label).toBe('prop_chair.blend');
    expect(formatDccAppDisplayName('3dsmax')).toBe('3ds Max');
    expect(
      resolveDistinctDccInstanceLabel({ dccApp: 'houdini', scene: 'fx/smoke_v04.hip' }, 0),
    ).toBe('smoke_v04.hip');
  });

  it('guards against Object.prototype keys and regex metacharacters in untrusted dcc_type values', () => {
    expect(formatDccAppDisplayName('constructor')).toBe('Constructor');
    expect(formatDccAppDisplayName('toString')).toBe('Tostring');
    expect(formatDccAppDisplayName('__proto__')).toBe('__proto__');
    expect(
      resolveDistinctDccInstanceLabel(
        { dccApp: 'constructor', name: 'Custom host', scene: null },
        0,
      ),
    ).toBe('Custom host');
    expect(
      resolveDistinctDccInstanceLabel({ dccApp: '(', name: 'Custom host', scene: null }, 0),
    ).toBe('Custom host');
    expect(
      resolveDistinctDccInstanceLabel({ dccApp: 'c++', name: 'c++ - main.cpp', scene: null }, 0),
    ).toBe('main.cpp');
  });
});
