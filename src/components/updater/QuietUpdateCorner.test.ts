import { act, createElement } from 'react';
import { create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkEcosystemUpdatesNow } from '../../api/ecosystemClient';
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
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('QuietUpdateCorner structured diagnostics', () => {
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
});
