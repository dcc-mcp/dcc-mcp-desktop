import { describe, expect, it } from 'vitest';
import { parseInstancePid, resolveScreenSource, selectScreenInstance } from './screenSource';

describe('resolveScreenSource', () => {
  it('labels a gateway or LAN instance as remote', () => {
    expect(resolveScreenSource({ source: 'cuemesh_gateway', transport: 'cuemesh_gateway' })).toBe('remote');
    expect(resolveScreenSource({ source: 'LAN host', transport: 'mcp' })).toBe('remote');
  });

  it('keeps an unmarked host as local', () => {
    expect(resolveScreenSource({ source: 'local', transport: 'mcp' })).toBe('local');
    expect(resolveScreenSource()).toBe('local');
  });
});

describe('parseInstancePid', () => {
  it('extracts positive integer pid values from instance names', () => {
    expect(parseInstancePid('Maya · pid 4321')).toBe(4321);
    expect(parseInstancePid('Blender (PID 98)')).toBe(98);
    expect(parseInstancePid('Blender')).toBeUndefined();
    expect(parseInstancePid('Blender pid 0')).toBeUndefined();
  });
});

describe('selectScreenInstance', () => {
  const instances = [
    { dccApp: 'maya', name: 'Maya · pid 100', online: true, source: 'cuemesh_gateway', transport: 'cuemesh_gateway' as const },
    { dccApp: 'blender', name: 'Blender · pid 200', online: true, source: 'local', transport: 'mcp' as const },
    { dccApp: 'blender', name: 'Blender · pid 300', online: true, source: 'local', transport: 'mcp' as const },
  ];

  it('prefers matching tab dccApp and dccPid over the first online instance', () => {
    expect(selectScreenInstance(instances, { dccApp: 'Blender', dccPid: 300 })).toBe(instances[2]);
    expect(selectScreenInstance(instances, { dccApp: 'blender' })).toBe(instances[1]);
    expect(selectScreenInstance(instances, { dccApp: 'maya', dccPid: 100 })).toBe(instances[0]);
  });

  it('falls back to first online instance when tab has no match', () => {
    expect(selectScreenInstance(instances, {})).toBe(instances[0]);
    expect(selectScreenInstance(instances, { dccApp: 'houdini' })).toBe(instances[0]);
  });
});
