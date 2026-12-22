import { describe, expect, it } from 'vitest';
import type { SessionSnapshot } from '../types/buddy';
import { classifyBuddyToolDispatch, type ActiveBuddyDispatch } from './buddyDispatchBridge';
import { resolveBuddyDispatchForDcc, sharedActivityHosts } from './buddyViewport';

function local(dccApp: string | null): ActiveBuddyDispatch {
  return {
    sessionId: 'local', toolId: 'tool', toolName: 'inspect', toolKind: 'mcp',
    role: 'lookdev', dccApp, skin: 'fold', gesture: 'run', label: 'Inspect',
    status: 'running', startedAt: 1, updatedAt: 2,
  };
}

function peer(app: string, pid?: number): SessionSnapshot {
  return {
    session: 'peer', label: 'Scene tool', role: 'lookdev', dcc_type: app, target: { app, pid },
    status: 'busy', spawned_at_ms: 1, updated_at_ms: 2,
  };
}

describe('DCC Buddy viewport activity', () => {
  it.each([
    ['mcp__substance3d_designer__read_graph', 'Read graph', 'substance-designer'],
    ['substance3d_painter__export_textures', 'Export textures', 'substance-painter'],
    ['marmoset_toolbag__render', 'Render', 'marmoset'],
    ['ui_control_click', 'QuadSpinner Gaea', 'gaea'],
    ['ui_control_click', 'Lumion 2025', 'lumion'],
    ['maya__import_material', 'From Substance Designer', 'maya'],
    ['mcp__notes', 'Designer meeting', null],
  ])('identifies %s with title %s', (tool_name, title, app) => {
    const activity = classifyBuddyToolDispatch({ tool_name, title, tool_transport: 'mcp' });
    expect(activity?.dccApp).toBe(app);
  });

  it('keeps explicit targets ahead of tool hints, without partial name matching', () => {
    const event = { kind: 'cua', tool_name: 'ui_control_click', title: 'Painter' };
    expect(classifyBuddyToolDispatch({ ...event, dcc_app: 'substance3d_designer' })?.dccApp)
      .toBe('substance-designer');
    expect(classifyBuddyToolDispatch({ ...event, dcc_app: 'my-painter-helper' })?.dccApp)
      .toBe('my-painter-helper');
    expect(classifyBuddyToolDispatch({ tool_name: 'native', title: 'Open Lumion' })).toBeNull();
  });

  it('retains Cinema 4D default role and skin after normalizing alias to c4d', () => {
    const activity = classifyBuddyToolDispatch({
      tool_transport: 'mcp',
      tool_name: 'inspect_scene',
      title: 'Inspect scene',
      dcc_app: 'cinema4d',
    });
    expect(activity).toMatchObject({ dccApp: 'c4d', role: 'model', skin: 'classic' });
  });

  it('uses the same host alias for the session, tool and viewport', () => {
    const work = local('substance-designer');
    expect(resolveBuddyDispatchForDcc('substance3ddesigner', { work }, [], false)).toBe(work);
    expect(resolveBuddyDispatchForDcc('substance3dpainter', { work }, [], true)).toBeNull();
    expect(resolveBuddyDispatchForDcc('gaea', {}, [peer('gaeaea')], false)?.sessionId).toBe('peer');
  });

  it('prefers a matching session over generic activity, including when listed later', () => {
    const other = local(null);
    const sessions = [peer(''), peer('toolbag', 18)];
    expect(resolveBuddyDispatchForDcc('marmoset', { other }, sessions, true, 18)?.sessionId).toBe('peer');
    expect(resolveBuddyDispatchForDcc('marmoset', { other }, [peer('toolbag')], true)?.sessionId).toBe('peer');
    expect(resolveBuddyDispatchForDcc('gaea', { other }, [], false)).toBeNull();
    expect(resolveBuddyDispatchForDcc('gaea', { other }, [], true)).toBe(other);
  });

  it('rejects a different process, missing process, different app or conflicting declaration', () => {
    const dispatch = peer('gaea', 12);
    expect(resolveBuddyDispatchForDcc('gaea', {}, [dispatch], false, 14)).toBeNull();
    expect(resolveBuddyDispatchForDcc('gaea', {}, [dispatch], true)).toBeNull();
    expect(resolveBuddyDispatchForDcc('blender', {}, [dispatch], true, 12)).toBeNull();
    const mixed = { ...dispatch, target: { app: 'blender', pid: 12 } };
    expect(resolveBuddyDispatchForDcc('gaea', {}, [mixed], true, 12)).toBeNull();
    expect(resolveBuddyDispatchForDcc('blender', {}, [mixed], true, 12)).toBeNull();
  });

  it('requires process evidence for multiple windows belonging to distinct hosts of one app', () => {
    const shared = sharedActivityHosts([
      { dccApp: 'marmoset', pid: 8, online: true },
      { dccApp: 'toolbag', pid: 17, online: true },
      { dccApp: 'gaea', online: true },
      { dccApp: 'gaeaea', online: true },
      { dccApp: 'maya', pid: 33, online: true },
      { dccApp: 'maya', pid: 33, online: true },
      { dccApp: 'maya', pid: 44, online: false },
    ]);
    expect([...shared]).toEqual(['marmoset', 'gaea']);
    const all = { generic: local(null), work: local('toolbag') };
    const sessions = [peer('marmoset', 17), peer('toolbag')];
    expect(resolveBuddyDispatchForDcc('marmoset', all, sessions, true, 8, shared)).toBeNull();
    expect(resolveBuddyDispatchForDcc('toolbag', all, sessions, true, 17, shared)?.sessionId).toBe('peer');
  });
});
