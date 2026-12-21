import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EcosystemComponentCheck } from './tauriCommands';

const { invoke, bridge, isTauri } = vi.hoisted(() => ({
  invoke: vi.fn(),
  bridge: vi.fn(),
  isTauri: { value: true },
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke,
  Channel: class { onmessage?: (row: EcosystemComponentCheck) => void },
}));
vi.mock('./cuemeshClient', () => ({ cuemeshClient: { getBaseUrl: () => 'http://localhost' } }));
vi.mock('./workbenchCommands', () => ({
  isTauriRuntime: () => isTauri.value,
  listMarketplaceSources: async () => [],
  listProgressiveSkills: async () => [],
  syncMarketplaceSource: async () => ({}),
}));
vi.mock('./tauriLoopbackFetch', () => ({ loopbackAwareFetch: bridge }));

afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
  vi.resetModules();
  isTauri.value = true;
});

const jsonResponse = (body: unknown, ok = true) => ({
  ok,
  json: async () => body,
});

describe('refreshEcosystemIfDue reports the operation it actually performed', () => {
  it('tags a browser-mode failure as fetch_components instead of check_updates', async () => {
    isTauri.value = false;
    bridge.mockResolvedValue(jsonResponse({ error: 'bridge down' }, false));
    const api = await import('./ecosystemClient');

    const failure = await api.refreshEcosystemIfDue(true).then(
      () => undefined,
      (error: unknown) => error,
    );

    expect((failure as Error)?.name).toBe('EcosystemRefreshError');
    expect((failure as { operation: string; message: string }).operation).toBe('fetch_components');
    expect((failure as { operation: string; message: string }).message).toContain('bridge down');
  });

  it('does not run a check-updates command on cold start when the bridge disables auto-upgrade', async () => {
    isTauri.value = true;
    // Bridge policy disables background auto-upgrade, but latestSnapshot is
    // still null, so a preemptive resolveRefreshEcosystemOperation(true) would
    // have guessed check_updates from DEFAULT_POLICY.
    bridge.mockImplementation(async (url: string) => {
      if (String(url).includes('/components')) {
        return jsonResponse({
          policy: { auto_upgrade_enabled: false, channel: 'stable', check_interval_minutes: 60,
            component_auto_upgrade: {}, last_checked_at: null, cached_latest: {} },
          components: [],
        });
      }
      return jsonResponse({}, false);
    });
    // get_component_versions (native local probe) resolves with no rows.
    invoke.mockResolvedValue([]);
    const api = await import('./ecosystemClient');

    await api.refreshEcosystemIfDue(true);

    const checkCalls = invoke.mock.calls.filter(([cmd]) => cmd === 'check_ecosystem_updates');
    const componentCalls = invoke.mock.calls.filter(([cmd]) => cmd === 'get_component_versions');
    expect(checkCalls).toHaveLength(0);
    expect(componentCalls.length).toBeGreaterThan(0);
  });

  it('tags a native check_updates failure with check_updates', async () => {
    isTauri.value = true;
    bridge.mockImplementation(async (url: string) => {
      if (String(url).includes('/components')) {
        return jsonResponse({
          policy: { auto_upgrade_enabled: true, channel: 'stable', check_interval_minutes: 60,
            component_auto_upgrade: {}, last_checked_at: null, cached_latest: {} },
          components: [],
        });
      }
      return jsonResponse({}, false);
    });
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'get_component_versions') return [];
      if (cmd === 'check_ecosystem_updates') throw new Error('native check failed');
      return undefined;
    });
    const api = await import('./ecosystemClient');

    const failure = await api.refreshEcosystemIfDue(true).then(
      () => undefined,
      (error: unknown) => error,
    );

    expect((failure as Error)?.name).toBe('EcosystemRefreshError');
    expect((failure as { operation: string; message: string }).operation).toBe('check_updates');
  });
});
