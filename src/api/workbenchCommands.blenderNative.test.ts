import { afterEach, describe, expect, it, vi } from 'vitest';
const invokeMock = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...args: unknown[]) => invokeMock(...args) }));
import { activateNativeBlenderObject } from './workbenchCommands';
import { callDccTool, loadDccSkill } from './tauriCommands';
import { cuemeshClient } from './cuemeshClient';
import { setDesktopCueMeshOrigin } from '../platform/platformAdapter';
const local = 'http://127.0.0.1:19324';
const owner = { online: true, mode: 'inproc', port: 19324, loopback_url: local };
const legacyRow = {
  id: 'legacy-blender', name: 'Blender', dcc_app: 'blender', version: '5.1', scene: 'Scene',
  protocol: 'gateway', port: 9700, endpoint_url: 'http://127.0.0.1:9700/mcp',
  transport: 'mcp', online: true, host_pid: 21,
};

vi.mock('./tauriCommands', () => ({
  callDccTool: vi.fn(),
  loadDccSkill: vi.fn(),
}));

const link = {
  instanceId: 'blender-instance',
  target: 'Cube',
  ref: 'a'.repeat(64),
  frame: true,
};

afterEach(() => vi.restoreAllMocks());

describe('native Blender chat route', () => {
  it('uses the typed instance-scoped tools and preserves a selection-only receipt', async () => {
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
    vi.mocked(loadDccSkill).mockResolvedValue({});
    vi.mocked(callDccTool)
      .mockResolvedValueOnce({
        success: true,
        context: { selected: ['Cube'], active_object: 'Cube' },
      })
      .mockResolvedValueOnce({
        success: true,
        context: { framed: true },
      });

    const result = await activateNativeBlenderObject(link);

    expect(loadDccSkill).toHaveBeenCalledWith({
      dcc_type: 'blender', instance_id: link.instanceId, skill_name: 'blender-objects',
    });
    expect(vi.mocked(callDccTool).mock.calls).toEqual([
      [expect.objectContaining({
        toolSlug: 'blender_objects__set_selection',
        dccType: 'blender', instanceId: link.instanceId,
        arguments: { object_names: ['Cube'], mode: 'replace', expected_selection_ref: link.ref },
      })],
      [expect.objectContaining({
        toolSlug: 'blender_objects__frame_selected',
        dccType: 'blender', instanceId: link.instanceId,
        arguments: { object_name: 'Cube', expected_selection_ref: link.ref },
      })],
    ]);
    expect(result).toMatchObject({ ok: true, instanceId: link.instanceId, selected: ['Cube'], framed: true });
  });

  it('never frames after a guarded selection rejection', async () => {
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
    vi.mocked(loadDccSkill).mockResolvedValue({});
    vi.mocked(callDccTool).mockResolvedValue({
      success: false, message: 'Guarded selection rejected',
    });

    const result = await activateNativeBlenderObject(link);

    expect(result).toMatchObject({ ok: false, staleScene: true, selected: [] });
    expect(callDccTool).toHaveBeenCalledTimes(1);
  });

  it('keeps selection unavailable when the published focus tool is absent', async () => {
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
    vi.mocked(loadDccSkill).mockRejectedValue(new Error('skill unavailable'));

    const result = await activateNativeBlenderObject(link);

    expect(result).toMatchObject({ ok: false, selected: [] });
    expect(result.detail).toContain('typed Blender object tools');
    expect(callDccTool).not.toHaveBeenCalled();
  });

  it('activates a legacy scope-only link on the exact registered Blender endpoint', async () => {
    Object.assign((globalThis as Record<string, unknown>).window, {
      __TAURI_INTERNALS__: {}, location: { search: '' }, localStorage: { getItem: () => null },
    });
    setDesktopCueMeshOrigin(local);
    vi.spyOn(cuemeshClient, 'getBaseUrl').mockReturnValue(local);
    vi.spyOn(cuemeshClient, 'getStudioBridgeUrl').mockReturnValue(local);
    invokeMock.mockReset();
    invokeMock.mockImplementation(async (cmd: string) =>
      cmd === 'discover_live_dccs' ? [legacyRow] : owner);
    const calls: string[] = [];
    const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body || '{}'));
      expect(String(input)).toBe('http://127.0.0.1:9700/mcp');
      if (body.method === 'tools/list') {
        calls.push('tools/list');
        return Response.json({ result: { tools: [{ name: 'execute_python', inputSchema: { properties: { code: {} } } }] } });
      }
      calls.push('tools/call');
      const code = String(body.params?.arguments?.code || '');
      if (calls.length === 2) {
        expect(code).toContain('object_scope(obj) != expected');
        return Response.json({ result: { structuredContent: {
          ok: true, dcc: 'blender', selected: ['Cube'], nodeType: 'MESH', detail: 'Cube',
        } } });
      }
      expect(code).toContain('object_scope(obj) != expected');
      expect(code).not.toContain('select_set');
      return Response.json({ result: { structuredContent: { stdout: JSON.stringify({
        framed: true, staleScene: false, instanceId: 'legacy-blender', target: 'Cube',
      }) } } });
    });
    vi.stubGlobal('fetch', fetchSpy);
    const result = await activateNativeBlenderObject({
      instanceId: 'legacy-blender', target: 'Cube', scope: 'a'.repeat(64), frame: true,
    });
    expect(result).toMatchObject({ ok: true, instanceId: 'legacy-blender', selected: ['Cube'], framed: true });
    expect(calls).toEqual(['tools/list', 'tools/call', 'tools/call']);
    expect(loadDccSkill).not.toHaveBeenCalled();
    expect(callDccTool).not.toHaveBeenCalled();
  });
});
