import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DetectedAgent } from '../types/agent';
import * as commands from './workbenchCommands';

const host = vi.hoisted(() => ({
  invoke: vi.fn(),
  scan: vi.fn(),
  fetch: vi.fn(),
  setEndpoint: vi.fn(),
  bridgeOrigin: vi.fn<() => string | null>(() => null),
  origin: 'http://127.0.0.1:19624',
}));

vi.mock('@tauri-apps/api/core', () => ({ invoke: host.invoke }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn() }));
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: vi.fn() }));
vi.mock('./tauriCommands', () => ({ scanLocalAgents: host.scan, callDccTool: vi.fn(), loadDccSkill: vi.fn() }));
vi.mock('./cuemeshClient', () => ({
  cuemeshClient: {
    setEndpoint: host.setEndpoint,
    getConnectionRevision: () => 1,
    getBaseUrl: () => host.origin,
    getStudioBridgeUrl: () => host.origin,
  },
}));
vi.mock('../platform/platformAdapter', async importOriginal => {
  const { isLoopbackHostname, isLoopbackOriginForPort } = await importOriginal<typeof import('../platform/platformAdapter')>();
  return {
    isLoopbackHostname, isLoopbackOriginForPort,
    usesManagedCueMeshOrigin: (origin: string) => origin === host.origin,
    resolveCueMeshOrigin: () => host.origin,
    resolveLocalStudioBridgeOrigin: host.bridgeOrigin,
  };
});

function desktop() {
  vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
}

beforeEach(() => {
  vi.stubGlobal('window', undefined);
  vi.stubGlobal('fetch', host.fetch);
  host.fetch.mockRejectedValue(new Error('Offline fixture'));
  host.invoke.mockRejectedValue(new Error('Unsupported fixture command'));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

describe('local tool inventory and installation boundaries', () => {
  const installed: DetectedAgent = {
    id: 'codex', display_name: 'Codex', version: 'detected',
    installed: true, connected: false, config_path: null, supported_ingress: ['cli'],
  };

  it('keeps managed and native discovery evidence separate from connection readiness', async () => {
    desktop();
    const inventory = [
      { ...installed, managed_executable: 'fixture/managed/codex.cmd', detected_from: ['VX managed'] },
      { ...installed, id: 'claude-code', display_name: 'Claude Code', executable: 'fixture/claude.cmd' },
    ];
    host.scan.mockResolvedValue(inventory);
    expect(await commands.scanLocalAgents()).toEqual(inventory);
    expect(host.scan).toHaveBeenCalledOnce();
    expect(host.invoke).not.toHaveBeenCalled();
    expect(host.fetch).not.toHaveBeenCalled();
  });

  it('propagates a native scan failure without consulting an unrelated bridge or claiming an empty inventory', async () => {
    desktop();
    const failure = new Error('Inventory denied');
    host.scan.mockRejectedValue(failure);
    await expect(commands.scanLocalAgents()).rejects.toBe(failure);
    expect(host.fetch).not.toHaveBeenCalled();
  });

  it('accepts a bounded bridge inventory with no command paths or inferred login', async () => {
    const controller = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal);
    host.fetch.mockResolvedValue(Response.json({ agents: [installed] }));
    expect(await commands.scanLocalAgents()).toEqual([installed]);
    expect(timeout).toHaveBeenCalledExactlyOnceWith(3500);
    expect(host.fetch).toHaveBeenCalledExactlyOnceWith(commands.LIVE_BRIDGE_HTTP + '/api/local/cli-agents', {
      headers: { Accept: 'application/json' }, signal: controller.signal,
    });
    expect(host.scan).not.toHaveBeenCalled();
    expect(host.invoke).not.toHaveBeenCalled();
  });

  it.each([
    ['wrong envelope', () => Response.json({ agents: installed })],
    ['error response with a plausible inventory', () => Response.json({ agents: [installed] }, { status: 503 })],
    ['invalid JSON', () => new Response('unavailable')],
    ['deadline', () => { throw new Error('Timed out'); }],
  ] as const)('discards a bridge scan on %s without attempting a native install', async (_, reply) => {
    host.fetch.mockImplementationOnce(reply);
    expect(await commands.scanLocalAgents()).toEqual([]);
    expect(host.fetch).toHaveBeenCalledOnce();
    expect(host.scan).not.toHaveBeenCalled();
    expect(host.invoke).not.toHaveBeenCalled();
  });

  it.each([
    ['antigravity', 'agents'], ['claude-code', 'claude'], ['codex', 'codex'],
  ])('describes only the owned %s skill and backup in a non-native provisioning preview', async (id, directory) => {
    const path = '~/.' + directory + '/skills/dcc-buddy-bridge/SKILL.md';
    const enable = await commands.provisionAgent(id, 'dual', true);
    const disable = await commands.provisionAgent(id, 'dual', false);
    expect(enable).toMatchObject({ agent_id: id, enabled: true, changed_files: [path], backup_files: [path + '.bak'] });
    expect(disable).toMatchObject({ agent_id: id, enabled: false, changed_files: [path], backup_files: [] });
    expect(host.invoke).not.toHaveBeenCalled();
    expect(host.fetch).not.toHaveBeenCalled();
  });

  it('preserves an installed application without treating its optional bridge as installed or provisioning it', async () => {
    desktop();
    const inventory = [{
      id: 'fixture-dcc', app_name: 'Fixture', version: '1', protocol: 'mcp',
      installed: true, executable_path: null, detected_from: ['fixture'],
      bridge_installed: false, bridge_supported: true, software_install_supported: false,
      software_uninstall_supported: false, installer: null,
    }];
    host.invoke.mockResolvedValueOnce(inventory);
    expect(await commands.scanDccInstallations()).toEqual(inventory);
    expect(host.invoke).toHaveBeenCalledExactlyOnceWith('scan_dcc_installations');
    expect(host.fetch).not.toHaveBeenCalled();
  });

  it('keeps desktop write refusals observable even when a read-only installation scan is unavailable', async () => {
    desktop();
    const denied = new Error('Write refused');
    host.invoke.mockRejectedValue(denied);
    expect(await commands.scanDccInstallations()).toEqual([]);
    await expect(commands.installDccBridge('fixture-dcc')).rejects.toBe(denied);
    await expect(commands.provisionAgent('codex', 'cli', false)).rejects.toBe(denied);
    expect(host.invoke.mock.calls).toEqual([
      ['scan_dcc_installations'],
      ['install_dcc_bridge', { dccId: 'fixture-dcc' }],
      ['provision_agent', { agentId: 'codex', mode: 'cli', enabled: false }],
    ]);
    expect(host.fetch).not.toHaveBeenCalled();
  });

  it('never tries native installation, management pages or LAN changes from an unhosted surface', async () => {
    expect(await commands.scanDccInstallations()).toEqual([]);
    await commands.installDccBridge('fixture-dcc');
    expect(await commands.ensureMagpieWeb()).toMatchObject({ state: 'unavailable', source: 'unavailable' });
    await expect(commands.setCueMeshLanAccess(true)).rejects.toThrow('desktop host');
    expect(host.invoke).not.toHaveBeenCalled();
    expect(host.fetch).not.toHaveBeenCalled();
  });
});

describe('progressive skill assets', () => {
  const skill = { id: 'paint', name: 'Paint', path: 'fixture/ink & paint#1.md' };

  it.each([['', 64], ['p'.repeat(257), 65]] as const)(
    'reads only the matching catalog path and estimates a minimum of 64 tokens (case %#)', async (content, estimate) => {
      host.fetch.mockResolvedValueOnce(Response.json({ items: [{ ...skill, id: 'other', path: 'unused' }, skill] }))
        .mockResolvedValueOnce(Response.json({ content }));
      expect(await commands.hydrateSkill('/paint')).toEqual({
        id: 'paint', name: 'Paint', content, tools_yaml: null, token_estimate: estimate,
      });
      expect(host.fetch.mock.calls.map(([url]) => url)).toEqual([
        commands.LIVE_BRIDGE_HTTP + '/api/workspace/skills',
        commands.LIVE_BRIDGE_HTTP + '/api/workspace/file?path=fixture%2Fink%20%26%20paint%231.md',
      ]);
      expect(host.invoke).not.toHaveBeenCalled();
    },
  );

  it.each([
    { reason: 'empty catalog', items: [] },
    { reason: 'missing path', items: [{ ...skill, path: '' }] },
    { reason: 'prefix match only', items: [{ ...skill, id: 'paint-extra' }] },
  ])('refuses to read a file without an exact skill and path ($reason)', async ({ items }) => {
    host.fetch.mockResolvedValueOnce(Response.json({ items }));
    await expect(commands.hydrateSkill('/paint')).rejects.toThrow('Skill paint not found');
    expect(host.fetch).toHaveBeenCalledOnce();
  });

  it.each([() => new Response('denied', { status: 403 }), () => new Response('invalid JSON')])(
    'does not return a fabricated skill when its asset cannot be read (case %#)', async reply => {
      host.fetch.mockResolvedValueOnce(Response.json({ items: [skill] })).mockResolvedValueOnce(reply());
      await expect(commands.hydrateSkill('paint')).rejects.toThrow('Skill paint not found');
      expect(host.fetch).toHaveBeenCalledTimes(2);
    },
  );

  it('distinguishes an authoritative empty catalog from a malformed response before using native fallback', async () => {
    desktop();
    host.fetch.mockResolvedValueOnce(Response.json({ items: [] })).mockResolvedValueOnce(Response.json({ items: {} }));
    host.invoke.mockResolvedValueOnce([skill]);
    expect(await commands.listProgressiveSkills()).toEqual([]);
    expect(host.invoke).not.toHaveBeenCalled();
    expect(await commands.listProgressiveSkills()).toEqual([skill]);
    expect(host.invoke).toHaveBeenCalledExactlyOnceWith('list_progressive_skills');
  });

  it('does not retry a refused native skill read over the file bridge', async () => {
    desktop();
    const denied = new Error('Skill is unavailable');
    host.invoke.mockRejectedValueOnce(denied);
    await expect(commands.hydrateSkill('paint')).rejects.toBe(denied);
    expect(host.invoke).toHaveBeenCalledExactlyOnceWith('hydrate_skill', { skillId: 'paint' });
    expect(host.fetch).not.toHaveBeenCalled();
  });

  it('stops at the catalog when the bridge is offline and there is no native fallback', async () => {
    await expect(commands.hydrateSkill('/paint')).rejects.toThrow('Skill paint not found');
    expect(host.fetch).toHaveBeenCalledExactlyOnceWith(commands.LIVE_BRIDGE_HTTP + '/api/workspace/skills',
      expect.objectContaining({ headers: { Accept: 'application/json' } }));
    expect(host.invoke).not.toHaveBeenCalled();
  });
});

describe('gateway capability and catalog compatibility', () => {
  it('normalizes sidecar health without substituting online defaults for missing health evidence', async () => {
    desktop();
    host.invoke
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({ sidecar: { host: 'localhost', port: 9800, mode: 'local' }, health: { reachable: true } })
      .mockResolvedValueOnce({
        status: 'ok', version: 'legacy', address: 'localhost:9801', listen_mode: 'custom',
        health: { status: 'degraded', version: 'v2' }, uptime_seconds: 37,
      });
    expect(await commands.getGatewayStatus()).toEqual({
      status: 'offline', version: 'offline', address: '127.0.0.1:9765', listen_mode: 'loopback', uptime_seconds: 0,
    });
    expect(await commands.getGatewayStatus()).toEqual({
      status: 'ok', version: 'core-v1', address: 'localhost:9800', listen_mode: 'local', uptime_seconds: 0,
    });
    expect(await commands.getGatewayStatus()).toEqual({
      status: 'degraded', version: 'v2', address: 'localhost:9801', listen_mode: 'custom', uptime_seconds: 37,
    });
    expect(host.fetch).not.toHaveBeenCalled();
  });

  it('distinguishes an unhealthy gateway from an unreachable one and ignores nonnumeric uptime', async () => {
    host.fetch
      .mockResolvedValueOnce(Response.json({
        status: 'degraded', version: 'v3', listen_mode: 'local', address: 'localhost:9765', uptime_seconds: 'unknown',
      }))
      .mockResolvedValueOnce(Response.json({ uptime_seconds: 12 }))
      .mockResolvedValueOnce(Response.json({ status: 'ok' }, { status: 503 }));
    expect(await commands.getGatewayStatus()).toMatchObject({ status: 'degraded', version: 'v3', uptime_seconds: 0 });
    expect(await commands.getGatewayStatus()).toEqual({
      status: 'ok', version: 'core-v1', address: '127.0.0.1:9765', listen_mode: 'loopback', uptime_seconds: 12,
    });
    expect(await commands.getGatewayStatus()).toMatchObject({ status: 'offline', uptime_seconds: 0 });
    expect(await commands.getGatewayStatus()).toMatchObject({ status: 'offline', version: 'offline' });
  });

  it('only updates the CueMesh endpoint from an online native service with an explicit endpoint', async () => {
    desktop();
    const online = { cuemesh: { online: true, endpoint: host.origin } };
    host.invoke.mockResolvedValueOnce({ cuemesh: { online: false, endpoint: host.origin } })
      .mockResolvedValueOnce({ cuemesh: { online: true } }).mockResolvedValueOnce(online);
    await commands.getEcosystemStatus();
    await commands.getEcosystemStatus();
    expect(host.setEndpoint).not.toHaveBeenCalled();
    expect(await commands.getEcosystemStatus()).toEqual(online);
    expect(host.setEndpoint).toHaveBeenCalledExactlyOnceWith(host.origin);
    expect(host.fetch).not.toHaveBeenCalled();
  });

  it('keeps service health independent without a local bridge and does not probe the default companion port', async () => {
    host.fetch.mockResolvedValueOnce(Response.json({ api_version: 'v2', mode: 'fixture', database: 'memory' }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }));
    const status = await commands.getEcosystemStatus();
    expect(status.cuemesh).toMatchObject({ online: true, version: 'v2', endpoint: host.origin });
    expect(status.gateway.online).toBe(false);
    expect(status.buddy.online).toBe(false);
    expect(status.cua.online).toBe(false);
    expect(host.fetch.mock.calls.map(([url]) => url)).toEqual([
      host.origin + '/api/v1/runtime', host.origin + '/api/v1/gateway',
    ]);
  });

  it('reports a healthy local bridge independently of failed runtime and gateway checks', async () => {
    host.bridgeOrigin.mockReturnValue(commands.LIVE_BRIDGE_HTTP);
    host.fetch.mockRejectedValueOnce(new Error('No runtime'))
      .mockRejectedValueOnce(new Error('Gateway offline')).mockResolvedValueOnce(Response.json({}));
    const status = await commands.getEcosystemStatus();
    expect(status.cuemesh).toMatchObject({ online: false, version: 'offline' });
    expect(status.gateway.online).toBe(false);
    expect(status.buddy.online).toBe(true);
    expect(status.cua.online).toBe(true);
    expect(host.fetch.mock.calls.map(([url]) => url)).toEqual([
      host.origin + '/api/v1/runtime', 'http://127.0.0.1:9765/health', commands.LIVE_BRIDGE_HTTP + '/health',
    ]);
  });

  it('retains live runtime and gateway results if the bridge alone is offline', async () => {
    host.bridgeOrigin.mockReturnValue(commands.LIVE_BRIDGE_HTTP);
    host.fetch.mockResolvedValueOnce(Response.json({})).mockResolvedValueOnce(Response.json({}));
    const status = await commands.getEcosystemStatus();
    expect(status.cuemesh).toMatchObject({ online: true, version: 'v1' });
    expect(status.gateway).toMatchObject({ online: true, version: 'core-v1' });
    expect(status.buddy.online).toBe(false);
    expect(status.cua.online).toBe(false);
  });

  it('preserves the active gateway identity and legacy URL while filling missing display fields', async () => {
    desktop();
    host.invoke.mockResolvedValueOnce({
      active_profile_id: 'studio',
      profiles: [
        { id: 'studio', name: 'Studio', base_url: host.origin, url: 'ignored', builtin: true },
        { id: 'draft', url: 'http://localhost:9802' },
        {},
      ],
    }).mockResolvedValueOnce({});
    expect(await commands.listNativeGatewayProfiles()).toEqual([
      { id: 'studio', name: 'Studio', base_url: host.origin, active: true, builtin: true },
      { id: 'draft', name: 'draft', base_url: 'http://localhost:9802', active: false, builtin: false },
      { id: 'profile-2', name: 'profile-2', base_url: 'http://127.0.0.1:9765', active: false, builtin: false },
    ]);
    expect(await commands.listNativeGatewayProfiles()).toEqual([]);
    expect(await commands.listNativeGatewayProfiles()).toEqual([]);
    expect(host.fetch).not.toHaveBeenCalled();
  });

  it('supports legacy hits and items but trusts a current empty tools list over stale matches', async () => {
    desktop();
    host.invoke.mockResolvedValueOnce({ hits: [
      { tool_slug: 'paint_stroke', name: 'Stroke', dcc: 'paint', summary: 'Draw a stroke' },
      { slug: 'paint_clear', dcc_type: 'paint', description: 'Clear' },
    ] }).mockResolvedValueOnce({ items: [{ name: 'Erase' }, {}] })
      .mockResolvedValueOnce({ tools: [], hits: [{ name: 'Stale' }] }).mockResolvedValueOnce({});
    expect(await commands.searchNativeGatewayTools(' stroke ', ' paint ')).toEqual([
      { slug: 'paint_stroke', name: 'Stroke', dcc_type: 'paint', description: 'Draw a stroke' },
      { slug: 'paint_clear', name: 'paint_clear', dcc_type: 'paint', description: 'Clear' },
    ]);
    expect(host.invoke).toHaveBeenCalledWith('search_dcc_tools', {
      request: { query: 'stroke', dcc_type: 'paint', include_unloaded: true, limit: 24 },
    });
    expect(await commands.searchNativeGatewayTools(' ', ' ')).toEqual([
      { slug: 'Erase', name: 'Erase', dcc_type: 'dcc', description: '' },
      { slug: 'tool_1', name: 'tool_1', dcc_type: 'dcc', description: '' },
    ]);
    expect(host.invoke).toHaveBeenLastCalledWith('search_dcc_tools', {
      request: { query: undefined, dcc_type: undefined, include_unloaded: true, limit: 24 },
    });
    expect(await commands.searchNativeGatewayTools('stale')).toEqual([]);
    expect(await commands.searchNativeGatewayTools('missing')).toEqual([]);
    expect(host.fetch).not.toHaveBeenCalled();
  });

  it('escapes filters and caps the fallback catalog at 24 results after a native lookup failure', async () => {
    desktop();
    const tools = [
      { name: 'Paint', dcc_type: 'fx', description: 'Ink' }, { slug: 'brush' }, {},
      ...Array.from({ length: 25 }, (_, index) => ({ slug: 'fixture-' + index })),
    ];
    host.fetch.mockResolvedValueOnce(Response.json({ tools }));
    const hits = await commands.searchNativeGatewayTools(' ink & paint ', ' fx+ ');
    expect(host.fetch).toHaveBeenCalledExactlyOnceWith('http://127.0.0.1:9765/tools?query=ink+%26+paint&dcc_type=fx%2B', {
      headers: { Accept: 'application/json' },
    });
    expect(hits).toHaveLength(24);
    expect(hits.slice(0, 3)).toEqual([
      { slug: 'Paint', name: 'Paint', dcc_type: 'fx', description: 'Ink' },
      { slug: 'brush', name: 'brush', dcc_type: 'dcc', description: '' },
      { slug: 'tool_2', name: 'tool_2', dcc_type: 'dcc', description: '' },
    ]);
    expect(hits.at(-1)?.slug).toBe('fixture-20');
  });

  it('does not surface tools from a refused, incomplete or unreachable fallback', async () => {
    host.fetch.mockResolvedValueOnce(Response.json({ tools: [{ slug: 'hidden' }] }, { status: 403 }))
      .mockResolvedValueOnce(Response.json({}));
    expect(await commands.searchNativeGatewayTools(' ')).toEqual([]);
    expect(await commands.searchNativeGatewayTools(' ')).toEqual([]);
    expect(await commands.searchNativeGatewayTools(' ')).toEqual([]);
    expect(host.invoke).not.toHaveBeenCalled();
  });
});

describe('supplemental desktop registrations', () => {
  const owner = { online: true, mode: 'inproc', port: 19624, loopback_url: host.origin };
  const native = {
    id: 'native', name: 'Native', dcc_app: 'fixture', version: '1', scene: '', protocol: 'gateway',
    endpoint_url: 'http://127.0.0.1:9810/mcp', port: 9810, transport: 'mcp', online: true,
  };
  const extra = { ...native, id: 'extra', port: 9811, endpoint_url: 'http://[::1]:9811/mcp' };

  it('admits a matching loopback registration but never follows invalid local inventory rows', async () => {
    desktop();
    host.invoke.mockResolvedValueOnce([native]).mockResolvedValue(owner);
    host.fetch.mockResolvedValueOnce(Response.json([
      null,
      { ...extra, id: '  ' },
      { ...extra, id: 'offline', online: false },
      { ...extra, id: 'no-app', dcc_app: '' },
      { ...extra, id: 'fraction', port: 9811.5 },
      { ...extra, id: 'zero', port: 0 },
      { ...extra, id: 'bad-url', endpoint_url: 'not a URL' },
      { ...extra, id: 'wrong-port', endpoint_url: 'http://localhost:9812/mcp' },
      { ...extra, id: 'non-local', endpoint_url: 'http://fixture.invalid:9811/mcp' },
      { ...extra, id: 'query', endpoint_url: extra.endpoint_url + '?channel=other' },
      { ...extra, id: 'fragment', endpoint_url: extra.endpoint_url + '#other' },
      { ...native, id: 'same-transport', endpoint_url: 'http://localhost:9810/mcp/' },
      extra,
    ]));
    expect(await commands.discoverLiveDccs()).toEqual([native, extra]);
    expect(host.fetch).toHaveBeenCalledExactlyOnceWith(host.origin + '/api/live/dccs', expect.objectContaining({
      redirect: 'error', signal: expect.any(AbortSignal),
    }));
  });

  it('retains native inventory but discards a bridge result if ownership changes during its read', async () => {
    desktop();
    host.invoke.mockResolvedValueOnce([native]).mockResolvedValueOnce(owner)
      .mockResolvedValueOnce({ ...owner, mode: 'external' });
    host.fetch.mockResolvedValueOnce(Response.json([extra]));
    expect(await commands.discoverLiveDccs()).toEqual([native]);
    expect(host.fetch).toHaveBeenCalledOnce();
    expect(host.invoke).toHaveBeenLastCalledWith('get_cuemesh_host_status');
  });
});
