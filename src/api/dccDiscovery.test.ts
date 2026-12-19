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
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(results).toHaveLength(1);
    expect(results[0]?.dcc_app).toBe('houdini');
    expect(results[0]?.pid).toBe(105136);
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
});
