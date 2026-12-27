import { act, createElement } from 'react';
import { create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkEcosystemUpdatesNow } from '../../api/ecosystemClient';
import i18n from '../../i18n';
import { useDesktopUpdaterStore } from '../../services/desktopUpdater';
import { useProactiveAgentStore } from '../../stores/useProactiveAgentStore';
import { QuietUpdateCorner } from './QuietUpdateCorner';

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
vi.mock('../../platform/platformAdapter', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../platform/platformAdapter')>();
  return {
    ...actual,
    isTauriRuntime: () => false,
  };
});

const initialProactive = useProactiveAgentStore.getState();
const initialDesktop = useDesktopUpdaterStore.getState();

let view: ReturnType<typeof create> | undefined;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.mocked(checkEcosystemUpdatesNow).mockResolvedValue({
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

  it('renders route, component error, and retry action for failed component refreshes', async () => {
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
    expect(serialized).toContain('HTTP 503 from runtime');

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
    expect(JSON.stringify(view!.toJSON())).toContain('network refused');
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
});
