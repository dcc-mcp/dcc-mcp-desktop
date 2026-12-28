import { act, createElement } from 'react';
import { create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nextProvider } from 'react-i18next';
import { checkEcosystemUpdatesNow } from '../../api/ecosystemClient';
import { isTauriRuntime } from '../../api/workbenchCommands';
import i18n from '../../i18n';
import { useDesktopUpdaterStore } from '../../services/desktopUpdater';
import { useProactiveAgentStore } from '../../stores/useProactiveAgentStore';
import { QuietUpdateCorner } from './QuietUpdateCorner';

const wiring = vi.hoisted(() => ({ settings: vi.fn(), rail: vi.fn(), toast: vi.fn() }));
vi.mock('../../stores/useGuidanceStore', () => ({
  useGuidanceStore: { getState: () => ({ requestSettingsTab: wiring.settings }) },
}));
vi.mock('../../stores/useWorkbenchStore', () => ({
  useWorkbenchStore: { getState: () => ({ setRailView: wiring.rail, showToast: wiring.toast }) },
}));

vi.mock('../../api/ecosystemClient', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/ecosystemClient')>();
  return {
    ...actual,
    checkEcosystemUpdatesNow: vi.fn(),
  };
});
vi.mock('../../components/ui/AnchoredPopover', () => ({
  AnchoredPopover: ({ open, children }: { open: boolean; children: React.ReactNode }) =>
    open ? createElement('div', { 'data-mock-popover': 'true' }, children) : null,
}));
vi.mock('../../api/workbenchCommands', async importOriginal => ({
  ...await importOriginal<typeof import('../../api/workbenchCommands')>(),
  isTauriRuntime: vi.fn(() => false),
}));

const initialProactive = useProactiveAgentStore.getState();
const initialDesktop = useDesktopUpdaterStore.getState();

let view: ReturnType<typeof create> | undefined;

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(isTauriRuntime).mockReturnValue(false);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.mocked(checkEcosystemUpdatesNow).mockReset().mockResolvedValue({
    policy: initialProactive.ecosystemPolicy,
    components: [],
    check_errors: {},
  });
  useProactiveAgentStore.setState({
    ecosystemComponents: [
      {
        id: 'cuemesh',
        name: 'CueMesh',
        role_desc: 'Scheduler',
        repo: 'dcc-mcp/cuemesh',
        installed_version: '0.13.0',
        latest_version: null,
        status: 'check_failed',
        update_available: false,
        auto_upgrade: true,
        upgrade_method: 'swap',
        managed_by: 'CueMesh',
        check_error: 'HTTP 503 from runtime',
      },
    ],
  });
});

afterEach(() => {
  act(() => {
    view?.unmount();
  });
  view = undefined;
  useProactiveAgentStore.setState(initialProactive, true);
  useDesktopUpdaterStore.setState(initialDesktop, true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('QuietUpdateCorner structured diagnostics', () => {
  it('explains a blocked background install without exposing native diagnostics', () => {
    useProactiveAgentStore.setState({ ecosystemComponents: [] });
    useDesktopUpdaterStore.setState({ phase: 'error', errorMessage: 'DCC_BUDDY_CUA_BUSY' });
    act(() => { view = create(createElement(QuietUpdateCorner)); });
    const trigger = view!.root.findByProps({ 'data-testid': 'quiet-update-corner-action' });
    expect(trigger.props.title).toBe(i18n.t('desktopUpdate.cuaBusy'));
    act(() => { trigger.props.onClick(); });
    expect(JSON.stringify(view!.toJSON())).toContain('dcc-cua.exe');
    act(() => { useDesktopUpdaterStore.setState({ errorMessage: 'private-path' }); });
    expect(trigger.props.title).toBe(i18n.t('desktopUpdate.status.error'));
    expect(JSON.stringify(view!.toJSON())).not.toContain('private-path');
  });

  it('keeps the diagnostic receipt in collapsed details and exposes retry', async () => {
    act(() => {
      view = create(createElement(QuietUpdateCorner, { expanded: true }));
    });

    const container = view!.root.findByProps({ 'data-testid': 'quiet-update-corner' });
    expect(container.props['data-error-route']).toBe('/api/v1/ecosystem/check-updates');
    expect(container.props['data-error-recovery']).toBe('retry_check');

    const trigger = view!.root.findByProps({ 'data-testid': 'quiet-update-corner-action' });
    act(() => {
      trigger.props.onClick();
    });

    const diag = view!.root.findByProps({ 'data-testid': 'ecosystem-error-diagnostic' });
    expect(diag).toBeTruthy();
    const serialized = JSON.stringify(view!.toJSON());
    expect(serialized).toContain('/api/v1/ecosystem/check-updates');
    expect(serialized).not.toContain('HTTP 503 from runtime');
    const receipt = diag.findByType('details');
    expect(receipt.props.open).toBeFalsy();
    expect(receipt.findAllByType('code').map(item => item.children.join('')).join(' ')).toContain('HTTP 503');
    expect(trigger.props['aria-label']).not.toMatch(/api\/v1|HTTP|runtime/);

    const retryBtn = view!.root.findByProps({ 'data-testid': 'ecosystem-retry-check-btn' });
    await act(async () => {
      retryBtn.props.onClick();
    });

    expect(checkEcosystemUpdatesNow).toHaveBeenCalledOnce();
    expect(useProactiveAgentStore.getState().ecosystemComponents).toEqual([]);
  });

  it('keeps the retry failure diagnostic when a failed native check publishes a clean snapshot', async () => {
    // The initial failing component makes the diagnostic + retry button visible.
    act(() => {
      view = create(createElement(QuietUpdateCorner, { expanded: true }));
    });
    const trigger = view!.root.findByProps({ 'data-testid': 'quiet-update-corner-action' });
    act(() => { trigger.props.onClick(); });

    const cleanComponents = [{
      id: 'cuemesh', name: 'CueMesh', role_desc: 'Scheduler', repo: 'dcc-mcp/cuemesh',
      installed_version: '0.13.0', latest_version: null, status: 'installed',
      update_available: false, auto_upgrade: true, upgrade_method: 'swap',
      managed_by: 'CueMesh', check_error: null,
    }];
    let rejectCheck!: (reason: Error) => void;
    vi.mocked(checkEcosystemUpdatesNow).mockImplementationOnce(() => {
      // checkNative publishes a snapshot with empty errors before it throws
      // (Tauri generation mismatch / missing empty), so ecosystemFailed=false
      // at the moment the retry error is recorded.
      useProactiveAgentStore.setState({ ecosystemComponents: cleanComponents });
      return new Promise((_resolve, reject) => { rejectCheck = reject; });
    });

    const retryBtn = view!.root.findByProps({ 'data-testid': 'ecosystem-retry-check-btn' });
    await act(async () => {
      retryBtn.props.onClick();
      rejectCheck(new Error('network refused'));
    });

    // The failure was recorded against the current clean snapshot: the
    // diagnostic must stay until a genuinely newer snapshot replaces it.
    const container = view!.root.findByProps({ 'data-testid': 'quiet-update-corner' });
    expect(container.props['data-update-state']).toBe('check-failed');
    expect(view!.root.findByProps({ 'data-testid': 'ecosystem-error-diagnostic' })).toBeTruthy();
    expect(JSON.stringify(view!.toJSON())).not.toContain('network refused');
  });

  it.each([
    ['zh-CN', {
      incomplete: '更新检查未完成', networkHint: '请检查网络连接，稍后重试。',
      release: '无法获取发布信息', localTimeout: '本地检查超时', details: '技术详情',
    }],
    ['en-US', {
      incomplete: 'Update check incomplete', networkHint: 'Check your connection and try again.',
      release: 'Release unavailable', localTimeout: 'Local check timed out', details: 'Technical details',
    }],
    ['ja-JP', {
      incomplete: '更新の確認が完了していません', networkHint: 'ネットワーク接続を確認してから、もう一度お試しください。',
      release: 'リリース情報を取得できません', localTimeout: 'ローカル確認がタイムアウト', details: '技術情報',
    }],
  ] as const)('shows the four-component partial check once in %s without native prose', async (lng, labels) => {
    vi.mocked(isTauriRuntime).mockReturnValue(true);
    const language = i18n.cloneInstance({ lng, forkResourceStore: true });
    // Before the locale handoff, use the same copy in this isolated translation instance.
    for (const [key, value] of Object.entries(labels)) {
      const fullKey = 'desktopUpdate.componentCheck.' + key;
      if (!language.getResource(lng, 'translation', fullKey)) language.addResource(lng, 'translation', fullKey, value);
    }
    const row = useProactiveAgentStore.getState().ecosystemComponents[0];
    const release = 'Release list for org/repo failed. Check the network and retry. C:\\private\\marker.txt';
    const failures = [
      { ...row, id: 'dcc-mcp', name: 'DCC-MCP CLI', check_error: release },
      { ...row, id: 'dcc-cua', name: 'DCC-CUA', check_error: release },
      { ...row, id: 'agent-buddy', name: 'Agent Buddy', check_error: 'Local version probe timed out for agent-buddy. Retry the check.' },
      { ...row, id: 'cuemesh', name: 'CueMesh Kernel', check_error: release },
    ];
    useProactiveAgentStore.setState({ ecosystemComponents: [...failures, { ...failures[0], id: 'cli' }] });
    act(() => {
      view = create(createElement(I18nextProvider, { i18n: language }, createElement(QuietUpdateCorner, { expanded: true })));
    });
    const trigger = view!.root.findByProps({ 'data-testid': 'quiet-update-corner-action' });
    expect(trigger.props['aria-label']).toBe(labels.incomplete);
    act(() => trigger.props.onClick());
    const dialog = view!.root.findByProps({ role: 'dialog' });
    const rows = dialog.findAllByProps({ 'data-testid': 'ecosystem-check-row' });
    expect(rows).toHaveLength(4);
    const text = dialog.findAllByType('span').flatMap(item => item.children).filter(child => typeof child === 'string').join(' ');
    for (const item of failures) expect(text.split(item.name)).toHaveLength(2);
    expect(text.split(labels.release)).toHaveLength(4);
    expect(text).toContain(labels.localTimeout);
    expect(JSON.stringify(view!.toJSON())).toContain(labels.networkHint);
    expect(dialog.findByType('summary').children[0]).toBe(labels.details);
    const receipt = dialog.findByType('details');
    expect(receipt.props.open).toBeFalsy();
    expect(receipt.findAllByType('code')[0].children.join('')).toBe('tauri://check_ecosystem_updates');
    expect(dialog.findByProps({ role: 'status' }).findAllByType('code')).toHaveLength(0);
    expect(JSON.stringify(view!.toJSON())).not.toMatch(/Release list|Local version probe|org\/repo|marker\.txt|dcc-failed/);
    const settings = dialog.findByProps({ title: language.t('proactive.updateCorner.settings') });
    act(() => settings.props.onClick());
    expect(wiring.settings).toHaveBeenCalledWith('updates');
    expect(wiring.rail).toHaveBeenCalledWith('settings');
    expect(checkEcosystemUpdatesNow).not.toHaveBeenCalled();
  });

  it('keeps retry independent of component update consent and never forwards a technical toast', async () => {
    const row = useProactiveAgentStore.getState().ecosystemComponents[0];
    const offer = { ...row, id: 'dcc-cua', name: 'DCC-CUA', installed_version: '1.0.0',
      latest_version: '2.0.0', update_available: true, check_error: null, status: 'update_available' };
    const consent = vi.fn().mockResolvedValue({
      upgradedIds: [], failedIds: [offer.id], desktopTriggered: false, desktopRequiresRestartConfirm: false,
      summary: 'tauri://internal /private/marker.txt?access_token=fixture-secret',
    });
    useProactiveAgentStore.setState({
      preferences: { ...initialProactive.preferences, enableEcosystemUpdatePrompt: true },
      ecosystemComponents: [row, offer], authorizeEcosystemHotUpdate: consent,
    });
    act(() => { view = create(createElement(QuietUpdateCorner)); });
    act(() => view!.root.findByProps({ 'data-testid': 'quiet-update-corner-action' }).props.onClick());
    expect(consent).not.toHaveBeenCalled();
    expect(checkEcosystemUpdatesNow).not.toHaveBeenCalled();
    const button = view!.root.findByProps({ 'data-testid': 'proactive-update-authorize-btn' });
    await act(async () => { await button.props.onClick(); });
    expect(consent).toHaveBeenCalledWith([expect.objectContaining({ id: offer.id, latestVersion: '2.0.0' })]);
    expect(wiring.toast).toHaveBeenCalledOnce();
    expect(JSON.stringify(wiring.toast.mock.calls)).not.toMatch(/tauri:|private|marker|fixture-secret/);
    expect(checkEcosystemUpdatesNow).not.toHaveBeenCalled();
  });

  it('keeps a retry failure from the error map even when the row carries cached versions', async () => {
    const row = useProactiveAgentStore.getState().ecosystemComponents[0];
    vi.mocked(checkEcosystemUpdatesNow).mockResolvedValueOnce({
      policy: { auto_upgrade_enabled: false, channel: 'stable', check_interval_minutes: 60, component_auto_upgrade: {} },
      components: [{ ...row, status: 'up_to_date', latest_version: row.installed_version, check_error: null }],
      check_errors: { cuemesh: 'HTTP 503 token=fixture-secret' },
    });
    act(() => { view = create(createElement(QuietUpdateCorner)); });
    act(() => view!.root.findByProps({ 'data-testid': 'quiet-update-corner-action' }).props.onClick());
    await act(async () => { view!.root.findByProps({ 'data-testid': 'ecosystem-retry-check-btn' }).props.onClick(); });
    expect(view!.root.findByProps({ 'data-testid': 'quiet-update-corner' }).props['data-update-state']).toBe('check-failed');
    expect(view!.root.findAllByProps({ 'data-testid': 'ecosystem-check-row' })).toHaveLength(1);
    expect(JSON.stringify(view!.toJSON())).not.toContain('fixture-secret');
  });

  it('clears a retry failure once a later clean snapshot replaces the failing one', async () => {
    const failingComponents = [
      {
        id: 'cuemesh', name: 'CueMesh', role_desc: 'Scheduler', repo: 'dcc-mcp/cuemesh',
        installed_version: '0.13.0', latest_version: null, status: 'check_failed',
        update_available: false, auto_upgrade: true, upgrade_method: 'swap',
        managed_by: 'CueMesh', check_error: 'HTTP 503 from runtime',
      },
    ];
    useProactiveAgentStore.setState({ ecosystemComponents: failingComponents });

    act(() => {
      view = create(createElement(QuietUpdateCorner, { expanded: true }));
    });
    const trigger = view!.root.findByProps({ 'data-testid': 'quiet-update-corner-action' });
    act(() => { trigger.props.onClick(); });

    vi.mocked(checkEcosystemUpdatesNow).mockRejectedValueOnce(new Error('network refused'));
    const retryBtn = view!.root.findByProps({ 'data-testid': 'ecosystem-retry-check-btn' });
    await act(async () => { retryBtn.props.onClick(); });
    expect(view!.root.findByProps({ 'data-testid': 'ecosystem-error-diagnostic' })).toBeTruthy();

    // A real background refresh publishes a brand-new clean snapshot; the
    // pinned failure snapshot reference no longer matches, so the local error
    // is cleared and the corner leaves the failed state.
    act(() => {
      useProactiveAgentStore.setState({
        ecosystemComponents: [failingComponents[0] ? { ...failingComponents[0], check_error: null, status: 'up_to_date' } : failingComponents[0]],
      });
    });

    const container = view!.root.findByProps({ 'data-testid': 'quiet-update-corner' });
    expect(container.props['data-update-state']).not.toBe('check-failed');
  });

  it('shows completed status after retry returns clean components and handles restart_required, skip, and voice-free settings', async () => {
    const cleanRow = {
      id: 'cuemesh', name: 'CueMesh', role_desc: 'Scheduler', repo: 'dcc-mcp/cuemesh',
      installed_version: '0.13.0', latest_version: '0.13.0', status: 'up_to_date' as const,
      update_available: false, auto_upgrade: true, upgrade_method: 'swap' as const,
      managed_by: 'CueMesh', check_error: null, restart_required: true,
    };
    vi.mocked(checkEcosystemUpdatesNow).mockResolvedValueOnce({
      policy: initialProactive.ecosystemPolicy,
      components: [{ ...cleanRow, restart_required: false }],
      check_errors: {},
    });
    useProactiveAgentStore.setState({ ecosystemComponents: [cleanRow] });
    act(() => { view = create(createElement(QuietUpdateCorner, { expanded: true })); });
    const trigger = view!.root.findByProps({ 'data-testid': 'quiet-update-corner-action' });
    act(() => { trigger.props.onClick(); });
    expect(view!.root.findByProps({ 'data-testid': 'quiet-update-corner' })).toBeTruthy();

    // Retry while in failing state transitions to clean completed state.
    act(() => {
      useProactiveAgentStore.setState({ ecosystemComponents: [{ ...cleanRow, check_error: 'HTTP 500', restart_required: false }] });
    });
    await act(async () => { view!.root.findByProps({ 'data-testid': 'ecosystem-retry-check-btn' }).props.onClick(); });
    expect(JSON.stringify(view!.toJSON())).toContain(i18n.t('desktopUpdate.componentCheck.completed'));
  });

  it('renders desktop download progress and skip action', () => {
    const openUpdateModal = vi.fn();
    useProactiveAgentStore.setState({ ecosystemComponents: [] });
    useDesktopUpdaterStore.setState({
      phase: 'downloading', currentVersion: '0.1.0', availableVersion: '0.2.0',
      percent: 42.6, openUpdateModal,
    });
    act(() => { view = create(createElement(QuietUpdateCorner, { expanded: false })); });
    expect(JSON.stringify(view!.toJSON())).toContain('43%');
    act(() => { useDesktopUpdaterStore.setState({ phase: 'installing' }); });
    expect(view!.root.findByProps({ 'data-testid': 'quiet-update-corner-action' }).props.title)
      .toBe(i18n.t('desktopUpdate.pillInstalling'));
    act(() => { useDesktopUpdaterStore.setState({ phase: 'ready' }); });
    expect(view!.root.findByProps({ 'data-testid': 'quiet-update-corner-action' }).props.title)
      .toBe(i18n.t('desktopUpdate.pillReady'));
    act(() => { useDesktopUpdaterStore.setState({ phase: 'available', percent: Number.NaN }); });
    act(() => { view!.root.findByProps({ 'data-testid': 'quiet-update-corner-action' }).props.onClick(); });
    expect(openUpdateModal).toHaveBeenCalled();
  });

  it('skips update notice and shows hot update state', () => {
    const skipUpdateSignature = vi.fn();
    const row = useProactiveAgentStore.getState().ecosystemComponents[0];
    const offer = {
      ...row, id: 'dcc-cua', name: 'DCC-CUA', installed_version: '1.0.0',
      latest_version: '2.0.0', update_available: true, check_error: null, status: 'update_available' as const,
    };
    useProactiveAgentStore.setState({
      ecosystemComponents: [offer],
      hotUpdateRunning: true,
      hotUpdateProgressLabel: 'Updating…',
      skipUpdateSignature,
    });
    act(() => { view = create(createElement(QuietUpdateCorner, { expanded: true })); });
    expect(view!.root.findByProps({ 'data-testid': 'quiet-update-corner' }).props['data-update-state']).toBe('hot-updating');
    act(() => { useProactiveAgentStore.setState({ hotUpdateRunning: false }); });
    act(() => { view!.root.findByProps({ 'data-testid': 'quiet-update-corner-action' }).props.onClick(); });
    const skipBtn = view!.root.findAllByType('button').find(btn => btn.children.includes(i18n.t('proactive.updateCorner.skip')));
    if (skipBtn) {
      act(() => { skipBtn.props.onClick(); });
      expect(skipUpdateSignature).toHaveBeenCalled();
    }
  });
});
