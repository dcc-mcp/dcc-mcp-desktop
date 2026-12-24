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
  const selection = { success: true, context: { selected: ['Cube'], active_object: 'Cube' } };
  const frame = {
    success: true, context: { framed: true, object_name: 'Cube' },
    postcondition: { method: 'viewport_readback', verified: true, expected: { object_name: 'Cube' },
      actual: { object_name: 'Cube', view_location: [0, 2, 0], view_distance: 6 } },
  };

  it('uses the typed instance-scoped tools and checks the viewport readback', async () => {
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
    vi.mocked(loadDccSkill).mockResolvedValue({});
    vi.mocked(callDccTool)
      .mockResolvedValueOnce({
        success: true,
        context: { selected: ['Cube'], active_object: 'Cube' },
      })
      .mockResolvedValueOnce(frame);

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

  it.each([
    { success: true, context: { framed: true } },
    { ...frame, postcondition: { ...frame.postcondition, verified: false } },
    { ...frame, postcondition: { ...frame.postcondition, actual: { ...frame.postcondition.actual, object_name: 'Other' } } },
    { ...frame, postcondition: { ...frame.postcondition, actual: { ...frame.postcondition.actual, view_distance: 0 } } },
    { ...frame, postcondition: { ...frame.postcondition, actual: { ...frame.postcondition.actual, view_location: [NaN, 0, 1] } } },
    { isError: true, structuredContent: frame },
  ])('keeps selection but does not report unverified framing (%#)', async result => {
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
    vi.mocked(loadDccSkill).mockResolvedValue({});
    vi.mocked(callDccTool).mockResolvedValueOnce(selection).mockResolvedValueOnce(result);
    expect(await activateNativeBlenderObject(link)).toMatchObject({ ok: true, selected: ['Cube'], framed: false });
  });

  it.each([{}, { instance_id: 'other' }, { instance_id: link.instanceId, dcc_type: 'maya' }])(
    'rejects a mismatched or missing local instance receipt (%#)', async identity => {
      vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
      vi.mocked(loadDccSkill).mockResolvedValue({});
      vi.mocked(callDccTool).mockResolvedValueOnce({
        source: 'local_mcp', dcc_type: 'blender', backend_tool: 'blender_objects__set_selection',
        success: true, result: { structuredContent: selection }, ...identity,
      });
      expect((await activateNativeBlenderObject(link)).ok).toBe(false);
      expect(callDccTool).toHaveBeenCalledTimes(1);
    },
  );

  it('discards framing from another instance without losing the confirmed selection', async () => {
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
    vi.mocked(loadDccSkill).mockResolvedValue({});
    const localReply = { source: 'local_mcp', dcc_type: 'blender', success: true };
    vi.mocked(callDccTool).mockResolvedValueOnce({
      ...localReply, instance_id: link.instanceId, backend_tool: 'blender_objects__set_selection',
      result: { structuredContent: selection },
    }).mockResolvedValueOnce({
      ...localReply, instance_id: 'other', backend_tool: 'blender_objects__frame_selected',
      result: { structuredContent: frame },
    });
    expect(await activateNativeBlenderObject(link)).toMatchObject({ ok: true, selected: ['Cube'], framed: false });
  });

  it('stops between asynchronous steps after the owner changes', async () => {
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
    let current = true;
    vi.mocked(loadDccSkill).mockImplementationOnce(async () => {
      current = false;
      return {};
    });
    expect((await activateNativeBlenderObject(link, () => current)).ok).toBe(false);
    expect(callDccTool).not.toHaveBeenCalled();
    current = true;
    vi.mocked(loadDccSkill).mockResolvedValue({});
    vi.mocked(callDccTool).mockImplementationOnce(async () => {
      current = false;
      return selection;
    });
    expect((await activateNativeBlenderObject(link, () => current)).framed).not.toBe(true);
    expect(callDccTool).toHaveBeenCalledTimes(1);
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
    Object.assign(((globalThis as Record<string, unknown>).window ||= {}), {
      __TAURI_INTERNALS__: {}, location: { search: '' }, localStorage: { getItem: () => null },
    });
    setDesktopCueMeshOrigin(local);
    vi.spyOn(cuemeshClient, 'getBaseUrl').mockReturnValue(local);
    vi.spyOn(cuemeshClient, 'getStudioBridgeUrl').mockReturnValue(local);
    invokeMock.mockReset();
    invokeMock.mockImplementation(async (cmd: string) =>
      cmd === 'discover_live_dccs' ? [legacyRow] : owner);
    const calls: string[] = [];
    vi.spyOn(cuemeshClient, 'getConnectionRevision').mockReturnValue(7);
    vi.spyOn(cuemeshClient, 'getStudioBridgeUrl').mockReturnValue(local);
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

  it('keeps a successful legacy selection when framing fails and refuses non-HTTP endpoints', async () => {
    Object.assign((globalThis as Record<string, unknown>).window, {
      __TAURI_INTERNALS__: {}, location: { search: '' }, localStorage: { getItem: () => null },
    });
    setDesktopCueMeshOrigin(local);
    vi.spyOn(cuemeshClient, 'getBaseUrl').mockReturnValue(local);
    vi.spyOn(cuemeshClient, 'getStudioBridgeUrl').mockReturnValue(local);
    invokeMock.mockReset();
    invokeMock.mockImplementation(async (cmd: string) =>
      cmd === 'discover_live_dccs' ? [legacyRow] : owner);
    vi.spyOn(cuemeshClient, 'getConnectionRevision').mockReturnValue(7);
    vi.spyOn(cuemeshClient, 'getStudioBridgeUrl').mockReturnValue(local);
    const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body || '{}'));
      expect(String(input)).toBe('http://127.0.0.1:9700/mcp');
      expect(init?.redirect).toBe('error');
      if (body.method === 'tools/list') {
        return Response.json({ result: { tools: [{ name: 'execute_python', inputSchema: { properties: { code: {} } } }] } });
      }
      if (body.method === 'initialize') {
        return new Response('{}', { headers: { 'mcp-session-id': 'sid-1' } });
      }
      if (String(body.params?.arguments?.code || '').includes('outliner_rows')) {
        throw new Error('Framing RPC timed out');
      }
      return Response.json({ result: { structuredContent: {
        ok: true, dcc: 'blender', selected: ['Cube'], nodeType: 'MESH', detail: 'Cube',
      } } });
    });
    vi.stubGlobal('fetch', fetchSpy);
    const result = await activateNativeBlenderObject({
      instanceId: 'legacy-blender', target: 'Cube', scope: 'a'.repeat(64), frame: true,
    });
    expect(result).toMatchObject({ ok: true, instanceId: 'legacy-blender', selected: ['Cube'], framed: false });

    const badEndpoint = { ...legacyRow, endpoint_url: 'javascript:alert(1)' };
    invokeMock.mockImplementation(async (cmd: string) =>
      cmd === 'discover_live_dccs' ? [badEndpoint] : owner);
    fetchSpy.mockClear();
    const rejected = await activateNativeBlenderObject({
      instanceId: 'legacy-blender', target: 'Cube', scope: 'a'.repeat(64), frame: true,
    });
    expect(rejected).toMatchObject({ ok: false, instanceId: 'legacy-blender', selected: [] });
    expect(rejected.detail).toContain('valid registered MCP endpoint');
    expect(fetchSpy.mock.calls.filter(([input]) => String(input).endsWith('/mcp'))).toEqual([]);
  });

  it('parses SSE frames split across chunks, matches the request id and negotiates a session', async () => {
    Object.assign((globalThis as Record<string, unknown>).window, {
      __TAURI_INTERNALS__: {}, location: { search: '' }, localStorage: { getItem: () => null },
    });
    setDesktopCueMeshOrigin(local);
    vi.spyOn(cuemeshClient, 'getBaseUrl').mockReturnValue(local);
    vi.spyOn(cuemeshClient, 'getStudioBridgeUrl').mockReturnValue(local);
    invokeMock.mockReset();
    invokeMock.mockImplementation(async (cmd: string) =>
      cmd === 'discover_live_dccs' ? [{ ...legacyRow, endpoint_url: 'http://127.0.0.1:9702/mcp' }] : owner);
    const calls: Array<{ body: Record<string, unknown>; sid?: string | null; redirect?: RequestRedirect }> = [];
    let cancelled = false;
    const selection = { ok: true, dcc: 'blender', selected: ['Cube'], nodeType: 'MESH', detail: 'Cube' };
    const sseBody = (id: unknown, payload: Record<string, unknown>) => {
      const unrelated = JSON.stringify({ jsonrpc: '2.0', id: Number(id) + 1, result: {} });
      const line = `data: ${unrelated}\n\ndata: ${JSON.stringify({
        jsonrpc: '2.0', id, result: 'result' in payload ? payload.result : { structuredContent: payload },
      })}\n\n`;
      const splitAt = Math.floor(line.length / 2);
      const head = line.slice(0, splitAt);
      const tail = line.slice(splitAt);
      const encoder = new TextEncoder();
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(encoder.encode(head));
            controller.enqueue(encoder.encode(tail));
          },
          cancel() { cancelled = true; },
        }),
        { headers: { 'Content-Type': 'text/event-stream', 'mcp-session-id': 'sid-42' } },
      );
    };
    const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body || '{}'));
      const sid = new Headers(init?.headers).get('mcp-session-id');
      if (String(input).endsWith('/api/live/dccs')) {
        return Response.json([{ ...legacyRow, endpoint_url: 'http://127.0.0.1:9702/mcp' }]);
      }
      calls.push({ body, sid, redirect: init?.redirect });
      expect(String(input)).toBe('http://127.0.0.1:9702/mcp');
      if (body.method === 'tools/list') {
        return sseBody(body.id, { result: { tools: [{ name: 'execute_python', inputSchema: { properties: { code: {} } } }] } });
      }
      if (calls.length === 2) {
        return new Response(null, { status: 400 });
      }
      if (body.method === 'initialize') {
        return new Response('{}', { headers: { 'mcp-session-id': 'sid-42' } });
      }
      return sseBody(body.id, selection);
    });
    vi.stubGlobal('fetch', fetchSpy);
    const result = await activateNativeBlenderObject({
      instanceId: 'legacy-blender', target: 'Cube', scope: 'a'.repeat(64), frame: false,
    });
    expect(result).toMatchObject({ ok: true, instanceId: 'legacy-blender', selected: ['Cube'] });
    expect(calls.map(c => c.body.method)).toEqual(['tools/list', 'tools/call', 'initialize', 'tools/call']);
    expect(calls[3].sid).toBe('sid-42');
    expect(calls.every(c => c.redirect === 'error')).toBe(true);
    expect(cancelled).toBe(true);
  });
});
