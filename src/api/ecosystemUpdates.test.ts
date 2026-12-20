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
    expect((await old).policy.channel).toBe('nightly');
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
