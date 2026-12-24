import { describe, expect, it } from 'vitest';
import type { BuddyInstance } from '../types/workbench';
import { captureCallBinding } from './liveCallBinding';
import { captureDccBinding } from './dccRunTarget';

const A = '6c8fc058-ac66-4dca-8efa-ca4ed9a14633';
const B = '95c0e8f5-e3d0-4e42-abcf-941106f7ff48';
function instance(id: string, hostPid: number): BuddyInstance {
  return { id, dccApp: 'Blender', online: true, name: 'Blender', version: '5.1',
    scene: 'must never reach the wire', port: '9100', pid: 99, hostPid,
    launchId: 'fresh', protocol: 'mcp', nodes: [], loadedSkills: [] };
}

function fixture() {
  const instances = [instance(B, 203), instance(A, 101)];
  return {
    activeThreadId: 'work', threads: [{id: 'work', cuemeshSessionId: 'ses_one'}],
    instances, activeBoundDccId: A as string | null,
    activeDccBinding: captureDccBinding(instances, A),
    pendingDccRefs: [] as string[], pendingDccBindings: {},
  };
}

describe('voice call destinations', () => {
  it('uses the selected registration and host PID without scene or process metadata', () => {
    const state = fixture();
    const binding = captureCallBinding(() => state)!;
    expect(binding.dccTarget).toEqual({app: 'blender', instanceId: A, pid: 101});
    expect(binding.stillCurrent('ses_one')).toBe(true);
    expect(binding.stillCurrent(null)).toBe(false);
    state.instances.reverse();
    expect(binding.stillCurrent('ses_one')).toBe(true);
    state.threads[0].cuemeshSessionId = 'ses_other';
    expect(binding.stillCurrent('ses_one')).toBe(false);
  });

  it('does not adopt the first online app for an ordinary conversation', () => {
    const state = fixture();
    state.activeBoundDccId = null;
    state.activeDccBinding = undefined;
    const binding = captureCallBinding(() => state)!;
    expect(binding.dccTarget).toBeUndefined();
    expect(binding.stillCurrent('ses_one')).toBe(true);
    state.pendingDccRefs = ['dcc-target:blender'];
    expect(captureCallBinding(() => state)).toBeNull();
    expect(binding.stillCurrent('ses_one')).toBe(false);
  });

  it.each(['stale', 'duplicate', 'replaced', 'restarted', 'sidecar', 'missing'])(
    'denies a %s target before a dial and during preparation', (failure) => {
      const state = fixture();
      const binding = captureCallBinding(() => state)!;
      if (failure === 'stale') state.instances[1].online = false;
      if (failure === 'duplicate') state.instances.push(instance(A, 101));
      if (failure === 'replaced') state.instances[1].hostPid = 102;
      if (failure === 'restarted') state.instances[1].launchId = 'changed';
      if (failure === 'sidecar') state.instances[1].hostPid = undefined;
      if (failure === 'missing') state.instances.splice(1);
      expect(binding.stillCurrent('ses_one')).toBe(false);
      expect(captureCallBinding(() => state)).toBeNull();
    },
  );

  it('does not carry an old confirmation across a new explicit selection', () => {
    const state = fixture();
    const old = captureCallBinding(() => state)!;
    state.pendingDccRefs = [B];
    expect(old.stillCurrent('ses_one')).toBe(false);
    expect(captureCallBinding(() => state)?.dccTarget?.instanceId).toBe(B);
  });
});
