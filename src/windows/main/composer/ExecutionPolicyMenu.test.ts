import { act, createElement } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cuemeshClient } from '../../../api/cuemeshClient';
import { SessionPolicyError, type SessionPolicy } from '../../../api/sessionPolicy';
import { sessionPolicyScope, useSessionPolicyStore } from '../../../stores/sessionPolicy';
import { useWorkbenchStore } from '../../../stores/useWorkbenchStore';
import { ExecutionPolicyMenu, policySelection } from './ExecutionPolicyMenu';
import { usePermissionStatus } from './PermissionStatus';
import { useGuidanceStore } from '../../../stores/useGuidanceStore';

const base: SessionPolicy = {
  provider: 'claude-cli', account_id: 'profile', session_id: 'shot', sync_state: 'configured',
  revision: 0, revoked: false, proven_callable: false, can_write: true,
  desired: { permission_mode: 'approval' }, configured: { permission_mode: 'default' }, effective: null,
  capabilities: {
    provider: 'claude-cli', can_readback_native: true, can_apply_permission_mode: true,
    can_apply_approval_policy: false, can_apply_sandbox: false,
    supported_permission_modes: ['plan', 'default', 'acceptEdits'],
    supported_permission_aliases: ['plan', 'approval', 'workspace-write'],
    supported_approval_policies: [], supported_sandboxes: [],
  },
};

const initial = useWorkbenchStore.getState();
const props = { agentId: 'lead', sessionId: 'shot', busy: false, live: false, onClose: vi.fn() };
let view: ReactTestRenderer;
const choice = (id: string) => view.root.findByProps({ 'data-policy-choice': id });
const apply = () => view.root.findByProps({ 'data-policy-apply': true });
const select = (id: string) => act(() => choice(id).props.onClick());
const mount = async (options: Partial<Parameters<typeof ExecutionPolicyMenu>[0]> = {}) => {
  await act(async () => { view = create(createElement(ExecutionPolicyMenu, { ...props, ...options })); });
};

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.spyOn(cuemeshClient, 'getSessionPolicy').mockResolvedValue(base);
  vi.spyOn(cuemeshClient, 'updateSessionPolicy').mockRejectedValue(new SessionPolicyError('conflict'));
  useWorkbenchStore.setState({ setPermissionMode: vi.fn(), setPersistentMode: vi.fn(), permissionMode: 'approval' });
});
afterEach(() => {
  act(() => view?.unmount());
  useSessionPolicyStore.getState().clear();
  useWorkbenchStore.setState(initial, true);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe('execution policy menu', () => {
  it('writes only on explicit apply, including a zero revision and a separate engine acknowledgment', async () => {
    vi.mocked(cuemeshClient.updateSessionPolicy).mockResolvedValue({
      ...base, revision: 1, configured: { permission_mode: 'plan' }, desired: { permission_mode: 'plan' },
    });
    await mount();
    expect(choice('approval').props['aria-checked']).toBe(true);
    expect(apply().props.disabled).toBe(true);
    select('plan');
    expect(apply().props.disabled).toBe(false);
    expect(cuemeshClient.updateSessionPolicy).not.toHaveBeenCalled();
    await act(async () => { apply().props.onClick(); });
    expect(cuemeshClient.updateSessionPolicy).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ sessionId: 'shot', agentId: 'lead' }), 'plan', base, expect.any(Function));
    expect(apply().props.disabled).toBe(true);
    expect(choice('plan').props['aria-checked']).toBe(true);
    expect(useSessionPolicyStore.getState().state.policy?.proven_callable).toBe(false);
    expect(useWorkbenchStore.getState().setPermissionMode).not.toHaveBeenCalled();
  });

  it('never replays a conflicting update; reload reads a new receipt', async () => {
    await mount();
    select('workspace-write');
    await act(async () => { apply().props.onClick(); });
    expect(useSessionPolicyStore.getState().state.status).toBe('conflict');
    expect(view.root.findAllByProps({ 'data-policy-apply': true })).toHaveLength(0);
    await act(async () => view.root.findByProps({ className: 'dcc-policy-reload' }).props.onClick());
    expect(cuemeshClient.getSessionPolicy).toHaveBeenCalledTimes(2);
    expect(cuemeshClient.updateSessionPolicy).toHaveBeenCalledTimes(1);
    expect(choice('approval').props['aria-checked']).toBe(true);
  });

  it('leaves an unsaved draft local and never changes continuation when changing approval', async () => {
    await mount({ sessionId: null });
    expect(view.root.findAllByProps({ 'data-policy-choice': 'plan' })).toHaveLength(0);
    select('workspace-write');
    await act(async () => { apply().props.onClick(); });
    expect(useWorkbenchStore.getState().setPermissionMode).toHaveBeenCalledExactlyOnceWith('auto');
    expect(useWorkbenchStore.getState().setPersistentMode).not.toHaveBeenCalled();
    expect(cuemeshClient.getSessionPolicy).not.toHaveBeenCalled();
    expect(cuemeshClient.updateSessionPolicy).not.toHaveBeenCalled();
    expect(props.onClose).toHaveBeenCalledOnce();
  });

  it.each([{ live: true }, { busy: true }])('never exposes a write during %j', async options => {
    await mount(options);
    expect(view.root.findAllByProps({ role: 'radio' })).toHaveLength(0);
    expect(view.root.findAllByProps({ 'data-policy-apply': true })).toHaveLength(0);
    if ('live' in options) expect(cuemeshClient.getSessionPolicy).not.toHaveBeenCalled();
  });

  it('disables apply on a read-only principal and removes all choices on revocation', async () => {
    vi.mocked(cuemeshClient.getSessionPolicy).mockResolvedValueOnce({ ...base, can_write: false })
      .mockResolvedValueOnce({ ...base, revoked: true });
    await mount();
    select('plan');
    expect(apply().props.disabled).toBe(true);
    await act(async () => view.root.findByProps({ className: 'dcc-policy-reload' }).props.onClick());
    expect(view.root.findAllByProps({ role: 'radio' })).toHaveLength(0);
    expect(cuemeshClient.updateSessionPolicy).not.toHaveBeenCalled();
  });
});

it('only maps equivalent approval levels to visible choices', () => {
  const codex = { ...base, provider: 'codex-app-server' as const };
  expect(policySelection({ ...codex, configured: { sandbox: 'read-only', approval_policy: 'on-request' } })).toBe('plan');
  expect(policySelection({ ...codex, configured: { permission_mode: 'workspace-write', approval_policy: 'on-request' } })).toBe('approval');
  expect(policySelection({ ...base, configured: { permission_mode: 'acceptEdits' } })).toBe('workspace-write');
  for (const configured of [null, { sandbox: 'danger-full-access' }, { approval_policy: 'never' },
    { sandbox: 'read-only' }, { sandbox: 'custom', approval_policy: 'on-request' }]) {
    expect(policySelection({ ...codex, configured })).toBeNull();
  }
  expect(policySelection({ ...base, revoked: true })).toBeNull();
  expect(policySelection({ ...base, provider: 'model-api' })).toBeNull();
});

it('toggles continuation when supported and opens voice settings from the footer', async () => {
  const setPersistentMode = vi.fn();
  const setRailView = vi.fn();
  const onClose = vi.fn();
  const requestSettingsTab = vi.spyOn(useGuidanceStore.getState(), 'requestSettingsTab');
  useWorkbenchStore.setState({
    runCapabilities: { persistent: true },
    persistentMode: false,
    setPersistentMode,
    setRailView,
  });
  await mount({ onClose });
  act(() => { view.root.findByProps({ role: 'switch' }).props.onClick(); });
  expect(setPersistentMode).toHaveBeenCalledWith(true);
  const footer = view.root.findByType('footer');
  const voiceButton = footer.findAllByType('button')[0];
  act(() => { voiceButton.props.onClick(); });
  expect(onClose).toHaveBeenCalledOnce();
  expect(requestSettingsTab).toHaveBeenCalledWith('voice');
  expect(setRailView).toHaveBeenCalledWith('settings');
});

describe('usePermissionStatus', () => {
  function Probe({ session, agent, locked }: { session: string | null; agent: string; locked: boolean }) {
    const status = usePermissionStatus(session, agent, locked);
    return createElement('span', { 'data-label': status.label, 'data-elevated': String(status.elevated) });
  }

  it('maps local, locked, revoked, full-access, and provider policy modes', () => {
    const mountProbe = (session: string | null, locked = false) => {
      act(() => { view = create(createElement(Probe, { session, agent: 'lead', locked })); });
      return view.root.findByType('span').props;
    };

    useWorkbenchStore.setState({ permissionMode: 'approval' });
    expect(mountProbe(null)['data-label']).toBeTruthy();
    useWorkbenchStore.setState({ permissionMode: 'auto' });
    expect(mountProbe(null)['data-label']).toBeTruthy();
    expect(mountProbe('shot', true)['data-label']).toBe('');

    const scope = sessionPolicyScope('shot', 'lead')!;
    const setReady = (policy: SessionPolicy) => act(() => {
      useSessionPolicyStore.setState({
        state: { scope, status: 'ready', policy, choices: ['plan', 'approval', 'workspace-write'], canSave: true, error: null },
      });
    });

    setReady({ ...base, revoked: true });
    expect(mountProbe('shot')['data-label']).toBe('');
    setReady({ ...base, configured: null });
    expect(mountProbe('shot')['data-label']).toBe('');
    setReady({ ...base, configured: { permission_mode: 'plan' } });
    expect(mountProbe('shot')['data-label']).toBeTruthy();
    setReady({ ...base, configured: { permission_mode: 'acceptEdits' } });
    expect(mountProbe('shot')['data-label']).toBeTruthy();
    setReady({ ...base, configured: { permission_mode: 'default' } });
    expect(mountProbe('shot')['data-label']).toBeTruthy();
    setReady({ ...base, provider: 'codex-app-server', configured: { sandbox: 'read-only', approval_policy: 'on-request' } });
    expect(mountProbe('shot')['data-label']).toBeTruthy();
    setReady({ ...base, provider: 'codex-app-server', configured: { sandbox: 'workspace-write', approval_policy: 'on-request' } });
    expect(mountProbe('shot')['data-label']).toBeTruthy();
    setReady({ ...base, provider: 'codex-app-server', configured: { sandbox: 'danger-full-access', approval_policy: 'never' } });
    expect(mountProbe('shot')['data-elevated']).toBe('true');
  });
});
