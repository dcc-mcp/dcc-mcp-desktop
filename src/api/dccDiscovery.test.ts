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

import { discoverLiveDccs, hasNativeBlenderTarget, listRunningDccWindows } from './workbenchCommands';
import { cuemeshClient } from './cuemeshClient';
import { liveDccInstances } from '../lib/dccRunTarget';
import { setDesktopCueMeshOrigin } from '../platform/platformAdapter';

const local = 'http://127.0.0.1:19324';
const owner = { online: true, mode: 'inproc', port: 19324, loopback_url: local };
const blender = {
  id: 'blender-scoped', name: 'Blender', dcc_app: 'blender', version: '5.1', scene: 'Scene',
  protocol: 'gateway', port: 9700, endpoint_url: 'http://127.0.0.1:9700/mcp',
  transport: 'mcp' as const, online: true, host_pid: 21,
};

function managed() {
  Object.assign(window, { __TAURI_INTERNALS__: {}, location: {search: ''}, localStorage: {getItem: () => null} });
  setDesktopCueMeshOrigin(local);
  vi.spyOn(cuemeshClient, 'getBaseUrl').mockReturnValue(local);
  vi.spyOn(cuemeshClient, 'getStudioBridgeUrl').mockReturnValue(local);
  invokeMock.mockResolvedValue(owner);
}

describe('discoverLiveDccs & listRunningDccWindows', () => {
  const originalFetch = globalThis.fetch;
  const hadWindow = 'window' in globalThis;
  const originalWindow = (globalThis as Record<string, unknown>).window;

  beforeEach(() => {
    invokeMock.mockReset();
    (globalThis as Record<string, unknown>).window = {};
  });

  afterEach(() => {
    vi.restoreAllMocks();
    setDesktopCueMeshOrigin('http://127.0.0.1:7474');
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

  it('merges Blender registrations from the current managed origin into native inventory', async () => {
    managed();
    invokeMock.mockResolvedValueOnce([
      {
        id: 'maya-live', name: 'Maya', dcc_app: 'maya', version: '', scene: '',
        protocol: 'gateway', port: 18811, endpoint_url: 'http://127.0.0.1:18811/mcp',
        transport: 'mcp', online: true,
      },
    ]).mockResolvedValueOnce(owner);
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) =>
      String(input).endsWith('/api/live/dccs')
        ? Response.json([blender])
        : Response.json({ instances: [] }),
    ) as unknown as typeof fetch;

    const results = await discoverLiveDccs();
    expect(results.map((ep) => ep.id)).toEqual(['maya-live', 'blender-scoped']);
    expect(results[1]).toMatchObject({ dcc_app: 'blender', host_pid: 21 });
  });

  it('never probes a historical port after the managed origin rejects inventory', async () => {
    managed();
    invokeMock.mockResolvedValueOnce([blender]).mockResolvedValueOnce(owner);
    globalThis.fetch = vi.fn(async () => new Response(null, {status: 404}));
    expect(await discoverLiveDccs()).toEqual([blender]);
    expect(fetch).toHaveBeenCalledExactlyOnceWith(local + '/api/live/dccs', expect.objectContaining({redirect:'error'}));
  });

  function invokeByCommand(status: unknown) {
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'discover_live_dccs') return [blender];
      if (command === 'get_cuemesh_host_status') return status;
      throw new Error(`Unexpected invoke: ${command}`);
    });
  }

  it.each([null, {...owner, mode:'external'}, {...owner, online:false}, {...owner, port:19325}])(
    'rejects unowned or mismatched native listeners %j', async status => {
      managed();
      invokeByCommand(status);
      globalThis.fetch = vi.fn();
      expect(await hasNativeBlenderTarget(liveDccInstances([blender])[0])).toBe(false);
      expect(invokeMock).toHaveBeenCalledWith('get_cuemesh_host_status');
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it.each(['https://remote.invalid','http://127.0.0.1:17001'])('does not follow an independent bridge %s', async origin => {
    managed();
    invokeByCommand(owner);
    vi.mocked(cuemeshClient.getStudioBridgeUrl).mockReturnValue(origin);
    globalThis.fetch = vi.fn();
    expect(await hasNativeBlenderTarget(liveDccInstances([blender])[0])).toBe(false);
    expect(invokeMock).toHaveBeenCalledWith('discover_live_dccs', { customEndpoints: null });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('does not substitute another service after a native failure', async () => {
    managed();
    globalThis.fetch = vi.fn();
    invokeMock.mockRejectedValueOnce(new Error('offline'));
    expect(await discoverLiveDccs()).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('collapses duplicates on the same endpoint even when registration IDs differ', async () => {
    managed();
    const generated = {...blender, id:'blender-9700'};
    invokeMock.mockResolvedValueOnce([generated]).mockResolvedValueOnce(owner);
    globalThis.fetch = vi.fn(async () => Response.json([
      {...blender, id:'blender-127.0.0.1-9700'}, blender,
      {...blender, id:'other', port: 9701, endpoint_url: 'http://127.0.0.1:9701/mcp'},
    ]));
    expect((await discoverLiveDccs()).map(row=>row.id)).toEqual(['blender-9700', 'other']);
  });

  it('deduplicates native and bridge endpoints by URL when registration IDs differ', async () => {
    managed();
    const uuid = { ...blender, id: 'stable-uuid-from-native' };
    invokeMock.mockResolvedValueOnce([uuid]).mockResolvedValueOnce(owner);
    globalThis.fetch = vi.fn(async () => Response.json([
      { ...blender, id: 'blender-127.0.0.1-9700', endpoint_url: 'http://localhost:9700/mcp' },
      { ...blender, id: 'blender-9701', port: 9701, endpoint_url: 'http://127.0.0.1:9701/mcp' },
    ]));
    expect((await discoverLiveDccs()).map(row => row.id)).toEqual([
      'stable-uuid-from-native', 'blender-9701',
    ]);
  });

  it('requires one unchanged process and endpoint, never a matching label alone', async () => {
    managed();
    const [host] = liveDccInstances([blender]);
    for (const records of [[blender], [blender, blender], [{...blender, host_pid:22}],
      [{...blender, endpoint_url:'http://outside.invalid:9700/mcp'}], [{...blender,port:9701}]]) {
      invokeMock.mockResolvedValueOnce(records).mockResolvedValueOnce(owner);
      globalThis.fetch = vi.fn(async () => Response.json(records));
      expect(await hasNativeBlenderTarget(host)).toBe(records.length===1 && records[0]===blender);
    }
  });

  it('discards a reply after connection revision changes on the same port', async () => {
    managed();
    invokeMock.mockResolvedValueOnce([blender]).mockResolvedValueOnce(owner);
    const epoch = vi.spyOn(cuemeshClient, 'getConnectionRevision').mockReturnValue(1);
    const fetchSpy = vi.fn(async () => {
      epoch.mockReturnValue(2);
      return Response.json([blender]);
    });
    globalThis.fetch = fetchSpy as unknown as typeof fetch;
    expect(await hasNativeBlenderTarget(liveDccInstances([blender])[0])).toBe(false);
    expect(fetchSpy).toHaveBeenCalledExactlyOnceWith(local + '/api/live/dccs', expect.objectContaining({ redirect: 'error' }));
  });

  it('discards inventory if the local owner goes offline before dispatch', async () => {
    managed();
    let ownerOnline = true;
    invokeMock.mockReset();
    invokeMock.mockImplementation(async (cmd: string) =>
      cmd === 'discover_live_dccs' ? [blender] : (ownerOnline ? owner : { ...owner, online: false }));
    const fetchSpy = vi.fn(async () => { ownerOnline = false; return Response.json([blender]); });
    globalThis.fetch = fetchSpy as unknown as typeof fetch;
    expect(await hasNativeBlenderTarget(liveDccInstances([blender])[0])).toBe(false);
    expect(fetchSpy).toHaveBeenCalledExactlyOnceWith(local + '/api/live/dccs', expect.objectContaining({ redirect: 'error' }));
  });

  it('rejects offline discovered rows and connection revisions changed during discovery', async () => {
    for (const row of [{ ...blender, online: false }, { ...blender, online: undefined }]) {
      managed();
      invokeMock.mockImplementation(async (cmd: string) =>
        cmd === 'discover_live_dccs' ? [row] : owner);
      expect(await hasNativeBlenderTarget(liveDccInstances([blender])[0])).toBe(false);
    }
    managed();
    const revision = vi.spyOn(cuemeshClient, 'getConnectionRevision').mockReturnValue(1);
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'discover_live_dccs') {
        revision.mockReturnValue(2);
        return [blender];
      }
      return owner;
    });
    expect(await hasNativeBlenderTarget(liveDccInstances([blender])[0])).toBe(false);
    managed();
    const origin = vi.spyOn(cuemeshClient, 'getStudioBridgeUrl').mockReturnValue(local);
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'discover_live_dccs') {
        origin.mockReturnValue('http://127.0.0.1:19325');
        return [blender];
      }
      return owner;
    });
    expect(await hasNativeBlenderTarget(liveDccInstances([blender])[0])).toBe(false);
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

  it('deduplicates exact gateway instance rows while keeping same-name and conflicting identities', async () => {
    const instanceA = {
      instance_id: 'blender-instance-A',
      dcc_type: 'blender',
      display_name: 'Blender',
      version: '4.3.2',
      host: '127.0.0.1',
      port: 18101,
      host_pid: 41801,
      pid: 41803,
      parent_pid: 41800,
      launch_id: 'launch-A',
      scene: 'A.blend',
    };
    const instanceB = {
      ...instanceA,
      instance_id: 'blender-instance-B',
      port: 18102,
      host_pid: 41802,
      pid: 41804,
      launch_id: 'launch-B',
      scene: 'B.blend',
    };
    const snapshots = [
      [],
      [instanceA, instanceB],
      [instanceA, instanceB, { ...instanceA }],
      [instanceB],
    ];

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/api/live/dccs')) return Response.json([]);
      if (url === 'http://127.0.0.1:19765/instances') {
        const instances = snapshots.shift();
        if (!instances) throw new Error('The mocked gateway returned too many snapshots');
        return Response.json({ instances });
      }
      return new Response('', { status: 404 });
    }) as unknown as typeof fetch;

    const expected = [
      [],
      ['blender-instance-A', 'blender-instance-B'],
      ['blender-instance-A', 'blender-instance-B'],
      ['blender-instance-B'],
    ];
    for (const ids of expected) {
      const results = await discoverLiveDccs({ gatewayUrl: 'http://127.0.0.1:19765' });
      expect(results.map((row) => row.id)).toEqual(ids);
    }
  });

  it('keeps same-ID gateway rows when their endpoint or process identity conflicts', async () => {
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/api/live/dccs')) return Response.json([]);
      if (url === 'http://127.0.0.1:19765/instances') {
        return Response.json({
          instances: [
            {
              instance_id: 'blender-collision', dcc_type: 'blender', display_name: 'Blender',
              version: '4.3.2', host: '127.0.0.1', port: 18101, host_pid: 41801, pid: 41803,
            },
            {
              instance_id: 'blender-collision', dcc_type: 'blender', display_name: 'Blender',
              version: '4.3.2', host: '127.0.0.1', port: 18102, host_pid: 41802, pid: 41804,
            },
          ],
        });
      }
      return new Response('', { status: 404 });
    }) as unknown as typeof fetch;

    const results = await discoverLiveDccs({ gatewayUrl: 'http://127.0.0.1:19765' });
    expect(results).toHaveLength(2);
    expect(results.map((row) => [row.id, row.port])).toEqual([
      ['blender-collision', 18101],
      ['blender-collision', 18102],
    ]);
  });

  it('deduplicates identical process identities even when mcp_url is shared', async () => {
    const sharedUrl = 'http://127.0.0.1:19765/mcp';
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/api/live/dccs')) return Response.json([]);
      if (url === 'http://127.0.0.1:19765/instances') {
        return Response.json({
          instances: [
            {
              instance_id: 'blender-proxy', dcc_type: 'blender', host: '127.0.0.1',
              port: 18101, host_pid: 41801, pid: 41803, mcp_url: sharedUrl,
            },
            {
              instance_id: 'blender-proxy', dcc_type: 'blender', host: '127.0.0.1',
              port: 18101, host_pid: 41801, pid: 41803, mcp_url: sharedUrl,
            },
            {
              instance_id: 'blender-proxy', dcc_type: 'blender', host: '127.0.0.1',
              port: 18102, host_pid: 41801, pid: 41804, mcp_url: sharedUrl,
            },
            {
              instance_id: 'blender-proxy', dcc_type: 'blender', host: '127.0.0.1',
              port: 18103, host_pid: 41802, pid: 41805, mcp_url: sharedUrl,
            },
          ],
        });
      }
      return new Response('', { status: 404 });
    }) as unknown as typeof fetch;

    const results = await discoverLiveDccs({ gatewayUrl: 'http://127.0.0.1:19765' });
    expect(results.map((row) => [row.port, row.host_pid, row.pid])).toEqual([
      [18101, 41801, 41803],
      [18102, 41801, 41804],
      [18103, 41802, 41805],
    ]);
  });
});
