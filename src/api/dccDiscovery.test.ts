import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const invokeMock = vi.fn();

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async () => () => undefined),
}));

vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({ label: 'main' }),
}));

import { discoverLiveDccs, listRunningDccWindows } from './workbenchCommands';

describe('discoverLiveDccs & listRunningDccWindows', () => {
  const originalFetch = globalThis.fetch;
  const hadWindow = 'window' in globalThis;
  const originalWindow = (globalThis as Record<string, unknown>).window;

  beforeEach(() => {
    invokeMock.mockReset();
    (globalThis as Record<string, unknown>).window = {};
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (hadWindow) {
      (globalThis as Record<string, unknown>).window = originalWindow;
    } else {
      delete (globalThis as Record<string, unknown>).window;
    }
  });

  it('prefers Tauri native discover_live_dccs and forwards only enabled customEndpoints', async () => {
    ((globalThis as Record<string, unknown>).window as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    invokeMock.mockResolvedValueOnce([
      {
        id: 'direct-houdini-8765',
        name: 'Houdini 0.16.2',
        dcc_app: 'houdini',
        version: '0.16.2',
        scene: 'direct',
        protocol: 'direct · 127.0.0.1:8765',
        port: 8765,
        endpoint_url: 'http://127.0.0.1:8765/mcp',
        transport: 'mcp',
        online: true,
        pid: 105136,
      },
    ]);

    const fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    const results = await discoverLiveDccs({
      gatewayUrl: 'http://127.0.0.1:19765',
      customEndpoints: [
        { dcc_app: 'houdini', endpoint_url: 'http://127.0.0.1:8765/mcp', enabled: true },
        { dcc_app: 'maya', endpoint_url: 'http://127.0.0.1:18811/mcp', enabled: false },
      ],
    });

    expect(invokeMock).toHaveBeenCalledWith('discover_live_dccs', {
      customEndpoints: [
        { dcc_app: 'houdini', endpoint_url: 'http://127.0.0.1:8765/mcp', enabled: true },
      ],
    });
    expect(results).toHaveLength(1);
    expect(results[0]?.dcc_app).toBe('houdini');
    expect(results[0]?.pid).toBe(105136);
  });

  it('merges bridge-only Blender registrations into a nonempty native inventory', async () => {
    ((globalThis as Record<string, unknown>).window as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    invokeMock.mockResolvedValueOnce([
      {
        id: 'maya-live', name: 'Maya', dcc_app: 'maya', version: '', scene: '',
        protocol: 'gateway', port: 18811, endpoint_url: 'http://127.0.0.1:18811/mcp',
        transport: 'mcp', online: true,
      },
    ]);
    const blenderBridge = {
      id: 'blender-scoped', name: 'Blender 5.1', dcc_app: 'blender', version: '5.1', scene: 'Scene',
      protocol: 'gateway', port: 9700, endpoint_url: 'http://127.0.0.1:9700/mcp',
      transport: 'mcp', online: true, host_pid: 21,
    };
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) =>
      String(input).endsWith('/api/live/dccs')
        ? Response.json([blenderBridge])
        : Response.json({ instances: [] }),
    ) as unknown as typeof fetch;

    const results = await discoverLiveDccs();
    expect(results.map((ep) => ep.id)).toEqual(['maya-live', 'blender-scoped']);
    expect(results[1]).toMatchObject({ dcc_app: 'blender', host_pid: 21 });
  });

  it('uses configured gatewayUrl instead of hardcoding :9765 in browser mode and preserves pid', async () => {
    const requestedUrls: string[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.endsWith('/api/live/dccs')) {
        throw new Error('bridge offline');
      }
      if (url === 'http://127.0.0.1:19765/instances') {
        return new Response(
          JSON.stringify({
            instances: [
              {
                instance_id: 'houdini-live',
                dcc_type: 'houdini',
                version: '21.0.440',
                host: '127.0.0.1',
                port: 8765,
                host_pid: 105136,
                scene: 'WillowReview.hip',
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response('', { status: 404 });
    }) as unknown as typeof fetch;

    const results = await discoverLiveDccs({
      gatewayUrl: 'http://127.0.0.1:19765/mcp',
    });

    expect(requestedUrls).toContain('http://127.0.0.1:19765/instances');
    expect(requestedUrls).not.toContain('http://127.0.0.1:9765/instances');
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      dcc_app: 'houdini',
      port: 8765,
      pid: 105136,
      scene: 'WillowReview.hip',
    });
  });

  it('returns running local DCC windows via Tauri command and empty array in browser mode', async () => {
    expect(await listRunningDccWindows()).toEqual([]);

    ((globalThis as Record<string, unknown>).window as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    invokeMock.mockResolvedValueOnce([
      {
        dccApp: 'houdini',
        pid: 105136,
        title: 'WillowReview.hip - Houdini FX 21.0.440',
        iconic: false,
      },
    ]);
    const wins = await listRunningDccWindows();
    expect(invokeMock).toHaveBeenCalledWith('list_running_dcc_windows');
    expect(wins).toHaveLength(1);
    expect(wins[0]?.dccApp).toBe('houdini');
  });

  it('shares only pending bridge reads, preserves gateway scope and releases failed reads', async () => {
    const { cuemeshClient } = await import('./cuemeshClient');
    const bridge = vi.spyOn(cuemeshClient, 'getStudioBridgeUrl').mockReturnValue('http://127.0.0.1:17475');
    const hits: string[] = [];
    try {
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const address = new URL(String(input));
        if (address.pathname === '/api/live/dccs') {
          hits.push(address.origin);
          if (hits.length === 1) throw new Error('offline');
          return Response.json([]);
        }
        return Response.json({ instances: [{ dcc_type: 'demo', port: Number(address.port) }] });
      });
      const run = (port: number) => discoverLiveDccs({ gatewayUrl: 'http://127.0.0.1:' + port });
      const [a, b] = await Promise.all([run(19765), run(19766)]);
      expect(hits).toEqual(['http://127.0.0.1:17475']);
      expect([a[0]?.port, b[0]?.port]).toEqual([19765, 19766]);
      await run(19765);
      expect(hits).toHaveLength(2);
      bridge.mockReturnValueOnce('http://127.0.0.1:17476').mockReturnValueOnce('http://127.0.0.1:17477');
      await Promise.all([run(19765), run(19766)]);
      expect(hits.slice(2, 4)).toEqual(['http://127.0.0.1:17476', 'http://127.0.0.1:17477']);
    } finally {
      bridge.mockRestore();
    }
  });
});
