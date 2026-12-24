import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EcosystemComponentCheck } from './tauriCommands';

const { invoke, bridge } = vi.hoisted(() => ({ invoke: vi.fn(), bridge: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({
  invoke, Channel: class { onmessage?: (row: EcosystemComponentCheck) => void },
}));
vi.mock('./cuemeshClient', () => ({ cuemeshClient: { getBaseUrl: () => 'http://localhost' } }));
vi.mock('./workbenchCommands', () => ({ isTauriRuntime: () => true }));
vi.mock('./tauriLoopbackFetch', () => ({ loopbackAwareFetch: bridge }));

const ready = {
  id: 'dcc-cua', repo: 'dcc-mcp/dcc-cua', installed_version: '1.29.0',
  latest_version: '1.32.0', installed_path: null, release_url: null, managed_by: 'fixture',
  update_available: true, status: 'update_available', error: null,
};
const report = (row: EcosystemComponentCheck) => ({
  channel: 'stable', checked_at: new Date().toISOString(), components: [row],
  errors: row.error ? { [row.id]: row.error } : {},
});

afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
  vi.resetModules();
});

describe('desktop component checks', () => {
  it('streams the first offer without waiting for a slow peer or a redundant bridge sweep', async () => {
    vi.useFakeTimers();
    const api = await import('./ecosystemClient');
    const seen: string[] = [];
    const stop = api.subscribeEcosystemUpdates(s => {
      if (s.components.find(c => c.id === ready.id)?.update_available) seen.push('available');
    });
    invoke.mockImplementationOnce(async (_cmd, { onComponent }) => {
      await new Promise(resolve => setTimeout(resolve, 40));
      onComponent.onmessage(ready);
      await new Promise(resolve => setTimeout(resolve, 5000));
      return { ...report(ready), errors: { cuemesh: 'offline' } };
    });
    const check = api.checkEcosystemUpdatesNow('stable');
    expect(api.checkEcosystemUpdatesNow('stable')).toBe(check);
    await vi.advanceTimersByTimeAsync(41);
    expect(seen).toEqual(['available']);
    await vi.advanceTimersByTimeAsync(5000);
    expect((await check).check_errors?.cuemesh).toBe('offline');
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(bridge).not.toHaveBeenCalled();
    stop();
  });

  it('invalidates cached offers on 404, recovers on retry, and ignores late channel results', async () => {
    const api = await import('./ecosystemClient');
    invoke.mockResolvedValueOnce(report(ready));
    await api.checkEcosystemUpdatesNow();
    invoke.mockResolvedValueOnce(report({ ...ready, latest_version: null, error: 'HTTP 404' }));
    const failed = (await api.checkEcosystemUpdatesNow()).components.find(c => c.id === ready.id)!;
    expect(failed).toMatchObject({ update_available: false, latest_version: null, status: 'check_failed' });
    invoke.mockResolvedValueOnce(report(ready));
    expect((await api.checkEcosystemUpdatesNow()).components.find(c => c.id === ready.id)?.check_error).toBeNull();
    let finish!: () => void;
    invoke.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve(report(ready)); }));
    const old = api.checkEcosystemUpdatesNow();
    invoke.mockResolvedValueOnce({ ...report(ready), channel: 'nightly' });
    await api.checkEcosystemUpdatesNow('nightly');
    finish();
    await expect(old).rejects.toThrow('superseded');
    const listener = vi.fn();
    api.subscribeEcosystemUpdates(listener)();
    expect(listener.mock.calls[0]![0].policy.channel).toBe('nightly');
  });

  it('uses a fresh bundled fallback instead of the cached installed comparison', async () => {
    const api = await import('./ecosystemClient');
    invoke.mockResolvedValueOnce(report({ ...ready, installed_version: '1.32.0', update_available: false }));
    await api.checkEcosystemUpdatesNow();
    invoke.mockResolvedValueOnce([{ id: ready.id, version: '1.29.0' }]);
    bridge.mockResolvedValueOnce({ ok: true, json: async () => ({ policy: { channel: 'stable' }, components: [] }) });
    const snapshot = await api.fetchEcosystemComponents();
    expect(snapshot.components.find(c => c.id === ready.id)).toMatchObject({
      installed_version: '1.29.0', latest_version: '1.32.0', update_available: true,
    });
  });

  it('keeps same-channel policy changes and bridge skill offers through progressive checks', async () => {
    const api = await import('./ecosystemClient');
    let progress!: () => void;
    let finish!: () => void;
    invoke.mockImplementationOnce((_cmd, { onComponent }) => new Promise(resolve => {
      progress = () => onComponent.onmessage(ready);
      finish = () => resolve(report(ready));
    }));
    const check = api.checkEcosystemUpdatesNow();
    bridge.mockResolvedValue({ ok: true, json: async () => ({
      policy: { channel: 'stable', auto_upgrade_enabled: false, component_auto_upgrade: { 'dcc-cua': false },
        last_checked_at: '2026-12-01T00:00:00Z', cached_latest: { 'dcc-cua': '2.0.0' } },
      components: [{ ...ready, id: 'stagecut-skills' }, ready],
    }) });
    const before = await api.updateEcosystemPolicy({ auto_upgrade_enabled: false });
    expect(before.components.find(c => c.id === ready.id)?.update_available).toBe(false);
    progress();
    const partial = await api.updateEcosystemPolicy({ component_id: ready.id, component_auto_upgrade: false });
    expect(partial.components.find(c => c.id === ready.id)?.update_available).toBe(true);
    expect(api.checkEcosystemUpdatesNow()).toBe(check);
    finish();
    const snapshot = await check;
    expect(snapshot.policy.auto_upgrade_enabled).toBe(false);
    expect(snapshot.components.find(c => c.id === ready.id)).toMatchObject({
      auto_upgrade: false, latest_version: '1.32.0', update_available: true,
    });
    expect(snapshot.components.find(c => c.id === 'stagecut-skills')?.update_available).toBe(true);
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it('keeps restart reminders separate from offers after a file swap and a fresh disk check', async () => {
    const api = await import('./ecosystemClient');
    const receipt = { ok: true, executed: true, component_id: ready.id, installed_version: '1.32.0',
      latest_version: '1.32.0', upgraded: true, restart_required: true, restarted: false };
    invoke.mockResolvedValueOnce(receipt);
    await api.upgradeEcosystemComponent(ready.id, 'stable', '1.32.0');
    invoke.mockResolvedValueOnce(report({ ...ready, installed_version: '1.32.0', update_available: false }));
    const refreshed = await api.checkEcosystemUpdatesNow();
    expect(refreshed.components.find(c => c.id === ready.id)).toMatchObject({
      restart_required: true, update_available: false,
    });
    invoke.mockResolvedValueOnce({ ...receipt, restart_required: false, restarted: true });
    const activated = await api.upgradeEcosystemComponent(ready.id, 'stable', '1.32.0');
    expect(activated.components.find(c => c.id === ready.id)?.restart_required).toBe(false);
  });

  it('keeps completed rows when another source never responds', async () => {
    vi.useFakeTimers();
    const api = await import('./ecosystemClient');
    invoke.mockImplementationOnce((_cmd, { onComponent }) => {
      onComponent.onmessage(ready);
      return new Promise(() => {});
    });
    const failed = expect(api.checkEcosystemUpdatesNow()).rejects.toThrow('timed out');
    await vi.advanceTimersByTimeAsync(9001);
    await failed;
    const listener = vi.fn();
    api.subscribeEcosystemUpdates(listener)();
    const snapshot = listener.mock.calls[0]![0];
    expect(snapshot.components.find((c: EcosystemComponentCheck) => c.id === ready.id).update_available).toBe(true);
    expect(snapshot.check_errors.cuemesh).toContain('timed out');
  });

  it('does not infer installation from a success flag or from another binary', async () => {
    const api = await import('./ecosystemClient');
    const receipt = { ok: true, component_id: ready.id, executed: true, upgraded: true,
      installed_version: '1.32.0', latest_version: '1.32.0' };
    for (const bad of [{ ok: false }, { executed: false }, { installed_version: '1.29.0' },
      { installed_version: null }, { component_id: 'cuemesh' }]) {
      invoke.mockResolvedValueOnce({ ...receipt, ...bad });
      await expect(api.upgradeEcosystemComponent(ready.id, 'stable', '1.32.0')).rejects.toThrow();
    }
    invoke.mockResolvedValueOnce(receipt);
    const result = await api.upgradeEcosystemComponent(ready.id, 'stable', '1.32.0');
    expect(result.components.find(c => c.id === ready.id))
      .toMatchObject({ installed_version: '1.32.0', update_available: false });
    expect(invoke.mock.calls.every(([name]) => name === 'upgrade_ecosystem_component')).toBe(true);
  });
});
