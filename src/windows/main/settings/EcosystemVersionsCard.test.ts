import { act, createElement } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  checkEcosystemUpdatesNow, EcosystemRefreshError, refreshEcosystemIfDue,
  subscribeEcosystemUpdates, updateEcosystemPolicy, upgradeEcosystemComponent,
} from '../../../api/ecosystemClient';
import i18n from '../../../i18n';
import type { EcosystemComponentCard, EcosystemComponentsSnapshot } from '../../../types/ecosystem';
import { EcosystemVersionsCard } from './EcosystemVersionsCard';

const fixture = vi.hoisted(() => ({ toast: vi.fn(), desktopCheck: vi.fn() }));
vi.mock('../../../stores/useWorkbenchStore', () => ({ useWorkbenchStore: () => ({ showToast: fixture.toast }) }));
vi.mock('../../../services/desktopUpdater', () => ({
  useDesktopUpdaterStore: Object.assign(() => false, { getState: () => ({ checkForUpdate: fixture.desktopCheck }) }),
}));
vi.mock('../../../api/ecosystemClient', async importOriginal => ({
  ...await importOriginal<typeof import('../../../api/ecosystemClient')>(),
  subscribeEcosystemUpdates: vi.fn(), refreshEcosystemIfDue: vi.fn(), checkEcosystemUpdatesNow: vi.fn(),
  updateEcosystemPolicy: vi.fn(), upgradeEcosystemComponent: vi.fn(),
}));

const component: EcosystemComponentCard = {
  id: 'dcc-cua', name: 'DCC-CUA', repo: 'org/qa', role_desc: 'Fixture', managed_by: 'DCC Buddy',
  installed_version: '1.0.0', latest_version: '1.0.0', installed_path: 'C:\\private\\marker\\dcc-cua.exe',
  auto_upgrade: false, upgrade_method: 'swap', update_available: false, status: 'up_to_date',
};
const policy = { channel: 'stable', auto_upgrade_enabled: false, check_interval_minutes: 60, component_auto_upgrade: {} };
const clean = { components: [component], policy };
const unsafe = 'Local version probe timed out. tauri://internal C:\\private\\marker.txt?access_token=fixture-secret';
const incomplete = i18n.t('desktopUpdate.componentCheck.incomplete');
let view: ReactTestRenderer;
let publish: (snapshot: EcosystemComponentsSnapshot) => void;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Unexpected network request'); }));
  vi.mocked(subscribeEcosystemUpdates).mockImplementation(listener => {
    publish = listener;
    listener(clean);
    return () => {};
  });
  vi.mocked(refreshEcosystemIfDue).mockResolvedValue(clean);
});

afterEach(() => {
  act(() => view?.unmount());
  expect(fetch).not.toHaveBeenCalled();
  expect(upgradeEcosystemComponent).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

async function mount() {
  await act(async () => { view = create(createElement(EcosystemVersionsCard)); });
}
const markup = () => JSON.stringify(view.toJSON());
async function retry() {
  const button = view.root.findAllByType('button').find(item =>
    item.findAllByType('span').some(label => label.children[0] === i18n.t('desktopUpdate.ecosystemRetry')))!;
  await act(async () => { button.props.onClick(); });
}

describe('component update check in settings', () => {
  it.each([
    { components: [{ ...component, check_error: unsafe }] },
    { components: [{ ...component, status: 'timed_out' }] },
    { components: [component], check_errors: { cua: unsafe } },
    { components: [component], check_errors: { cuemesh: 'HTTP 503 /private/marker' } },
  ])('does not label a partial check current, then clears it on a successful check (%#)', async partial => {
    await mount();
    vi.mocked(checkEcosystemUpdatesNow).mockResolvedValueOnce({ policy, ...partial });
    await retry();
    expect(fixture.desktopCheck).toHaveBeenCalledWith({ silentAutoInstall: false });
    expect(updateEcosystemPolicy).not.toHaveBeenCalled();
    expect(checkEcosystemUpdatesNow).toHaveBeenCalledWith('stable');
    expect(fixture.toast.mock.calls.at(-1)?.[0]).toContain(incomplete);
    expect(markup()).not.toContain(i18n.t('desktopUpdate.ecosystemUpToDate'));
    expect(markup()).toContain(incomplete);
    expect(markup()).not.toMatch(/private|marker|fixture-secret|Local version probe|tauri:\/\/internal/);
    expect(JSON.stringify(fixture.toast.mock.calls)).not.toMatch(/private|marker|fixture-secret|tauri:|api\/v1|HTTP/);
    vi.mocked(checkEcosystemUpdatesNow).mockResolvedValueOnce(clean);
    await retry();
    expect(markup()).not.toContain(incomplete);
    expect(markup()).toContain(i18n.t('desktopUpdate.ecosystemUpToDate'));
  });

  it('keeps valid offers and their existing consent controls during partial checks', async () => {
    await mount();
    const update = { ...component, id: 'cuemesh', name: 'CueMesh Kernel', update_available: true,
      status: 'update_available', latest_version: '2.0.0' };
    vi.mocked(checkEcosystemUpdatesNow).mockResolvedValueOnce({
      policy, components: [update, { ...component, check_error: unsafe, status: 'check_failed' }],
    });
    await retry();
    expect(markup()).toContain('2.0.0');
    expect(markup()).toContain(i18n.t('desktopUpdate.ecosystemUpdateAll', { count: 1 }));
    expect(fixture.toast.mock.calls.at(-1)?.[0]).toContain(incomplete);
    expect(fixture.toast.mock.calls.at(-1)?.[0]).toContain(i18n.t('proactive.updateCorner.available', { count: 1 }));
  });

  it('keeps the failed read visible after an intermediate clean publish and drops stale current labels', async () => {
    await mount();
    vi.mocked(checkEcosystemUpdatesNow).mockImplementationOnce(async () => {
      publish(clean);
      throw new Error(unsafe);
    });
    await retry();
    expect(markup()).toContain(incomplete);
    expect(markup()).not.toContain(i18n.t('desktopUpdate.ecosystemUpToDate'));
    expect(fixture.toast.mock.calls.at(-1)?.[0]).toContain(incomplete);
    expect(JSON.stringify(fixture.toast.mock.calls)).not.toMatch(/private|marker|fixture-secret|tauri:|api\/v1/);
    act(() => publish({ ...clean, components: [{ ...component }] }));
    expect(markup()).not.toContain(incomplete);
    expect(markup()).toContain(i18n.t('desktopUpdate.ecosystemUpToDate'));
  });

  it('keeps a rejected policy change inspectable only through a safe receipt', async () => {
    await mount();
    vi.mocked(updateEcosystemPolicy).mockRejectedValueOnce(new Error('HTTP 403 ' + unsafe));
    const toggle = view.root.findByProps({ role: 'switch' });
    await act(async () => { toggle.props.onClick(); });
    expect(updateEcosystemPolicy).toHaveBeenCalledOnce();
    expect(toggle.props['aria-checked']).toBe(false);
    expect(markup()).toContain('/api/v1/ecosystem/update-policy');
    expect(markup()).toContain('HTTP 403');
    expect(markup()).not.toMatch(/private|marker|fixture-secret|tauri:/);
    expect(JSON.stringify(fixture.toast.mock.calls)).not.toMatch(/HTTP|api\/v1|private|fixture-secret/);
    expect(checkEcosystemUpdatesNow).not.toHaveBeenCalled();
  });

  it('retains the operation for a failed initial fetch and never announces an empty check as current', async () => {
    vi.mocked(refreshEcosystemIfDue).mockRejectedValueOnce(new EcosystemRefreshError(new Error(unsafe), 'fetch_components'));
    await mount();
    expect(markup()).toContain('/api/v1/ecosystem/components');
    expect(markup()).not.toContain(i18n.t('desktopUpdate.ecosystemUpToDate'));
    vi.mocked(checkEcosystemUpdatesNow).mockResolvedValueOnce({ policy, components: [] });
    await retry();
    expect(fixture.toast.mock.calls.at(-1)?.[0]).toContain(incomplete);
    expect(JSON.stringify(fixture.toast.mock.calls)).not.toMatch(/tauri:|api\/v1|fixture-secret/);
  });
});
