import { act, createElement } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '../../../i18n';
import { cuemeshClient } from '../../../api/cuemeshClient';
import { SessionPolicyError, nativePolicyIssue, type SessionPolicy } from '../../../api/sessionPolicy';
import { sessionPolicyBindingKey, sessionPolicyScope, useSessionPolicyStore } from '../../../stores/sessionPolicy';
import { useWorkbenchStore } from '../../../stores/useWorkbenchStore';
import { ExecutionPolicyMenu } from './ExecutionPolicyMenu';
import { effectiveReadOnlySelection, policySelection, usePermissionStatus } from './PermissionStatus';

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

const initialLocale = i18n.language;

beforeEach(async () => {
  await i18n.changeLanguage('zh-CN');
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.spyOn(cuemeshClient, 'getSessionPolicy').mockResolvedValue(base);
  vi.spyOn(cuemeshClient, 'updateSessionPolicy').mockRejectedValue(new SessionPolicyError('conflict'));
  useWorkbenchStore.setState({ setPermissionMode: vi.fn(), setPersistentMode: vi.fn(), permissionMode: 'approval' });
});
afterEach(async () => {
  act(() => view?.unmount());
  useSessionPolicyStore.getState().clear();
  useWorkbenchStore.setState(initial, true);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  await i18n.changeLanguage(initialLocale);
});

describe('execution policy menu', () => {
  it('exposes the exact session and agent binding used for the CueMesh policy request', async () => {
    await mount();
    const panel = view.root.findByProps({ 'data-testid': 'execution-policy-panel' });
    const scope = sessionPolicyScope('shot', 'lead');
    expect(panel.props['data-policy-binding']).toBe(sessionPolicyBindingKey(scope));
    expect(panel.props['data-policy-session-id']).toBe('shot');
    expect(panel.props['data-policy-agent-id']).toBe('lead');
  });

  it('distinguishes a verified workspace default from Ask and hides it on a legacy provider', async () => {
    const limited = { permission_mode: 'workspace-write', sandbox: 'workspace-write', approval_policy: 'never' };
    const record: SessionPolicy = {
      ...base, provider: 'codex-app-server', execution_class: 'scoped_non_interactive', revision: 3,
      desired: { sandbox: 'workspace-write', approval_policy: 'never' }, configured: limited,
      sync_state: 'effective', effective: limited, last_source: 'native_readback', proven_callable: true,
      capabilities: { ...base.capabilities, provider: 'codex-app-server', can_apply_sandbox: true,
        can_apply_approval_policy: true, can_apply_scoped_non_interactive: true,
        supported_scoped_non_interactive_sandboxes: ['workspace-write'], supported_sandboxes: ['workspace-write'],
        supported_permission_modes: ['workspace-write'], supported_approval_policies: ['on-request', 'never'] },
    };
    vi.mocked(cuemeshClient.getSessionPolicy).mockResolvedValueOnce(record);
    vi.mocked(cuemeshClient.updateSessionPolicy).mockResolvedValueOnce({
      ...record, revision: 4, execution_class: 'interactive_bounded', desired: { permission_mode: 'approval' },
      configured: { ...limited, approval_policy: 'on-request' }, effective: null, sync_state: 'configured',
      proven_callable: false,
    });
    await mount();
    expect(choice('scoped').props['aria-checked']).toBe(true);
    expect(choice('approval').props['aria-checked']).toBe(false);
    expect(choice('full').props.disabled).toBe(true);
    select('approval');
    await act(async () => { apply().props.onClick(); });
    expect(choice('approval').props['aria-checked']).toBe(true);
    expect(choice('scoped').props['aria-checked']).toBe(false);
    expect(cuemeshClient.updateSessionPolicy).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ sessionId: 'shot' }), 'approval', record, expect.any(Function));
    expect(policySelection({ ...record, capabilities: { ...record.capabilities, can_apply_scoped_non_interactive: false } })).toBeNull();
  });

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

it.each([
  ['hostRequired', base],
  ['readOnly', { ...base, can_write: false }],
  ['provider', { ...base, provider: 'model-api' as const }],
] as const)('explains why full access is unavailable (%s) without offering a grant', async (reason, policy) => {
  vi.mocked(cuemeshClient.getSessionPolicy).mockResolvedValueOnce(policy);
  await mount();
  const row = choice('full');
  expect(row.props['data-unavailable-access']).toBe(reason);
  expect(row.props.role).toBe('radio');
  expect(row.props.disabled).toBe(true);
  act(() => row.props.onClick());
  expect(view.root.findAllByType('dialog')).toHaveLength(0);
  expect(cuemeshClient.updateSessionPolicy).not.toHaveBeenCalled();
});

it('presents a retryable policy read separately from an unsupported engine', async () => {
  vi.mocked(cuemeshClient.getSessionPolicy).mockRejectedValueOnce(new SessionPolicyError('unavailable'));
  await mount();
  expect(choice('full').props['data-unavailable-access']).toBe('readFailed');
  await act(async () => view.root.findByProps({ className: 'dcc-policy-reload' }).props.onClick());
  expect(choice('full').props['data-unavailable-access']).toBe('hostRequired');
  expect(cuemeshClient.updateSessionPolicy).not.toHaveBeenCalled();
});

it('allows refresh after a native busy review block when the conversation is idle', async () => {
  const { rememberReviewBlock } = await import('../../../api/accessReview');
  const row = { ...base };
  rememberReviewBlock(row, 'busy');
  vi.mocked(cuemeshClient.getSessionPolicy).mockResolvedValueOnce(row);
  await mount();
  expect(choice('full').props['data-unavailable-access']).toBe('busy');
  await act(async () => view.root.findByProps({ className: 'dcc-policy-reload' }).props.onClick());
  expect(cuemeshClient.getSessionPolicy).toHaveBeenCalledTimes(2);
  expect(choice('full').props['data-unavailable-access']).toBe('hostRequired');
});

it('rechecks once when the operator returns after a background inspection', async () => {
  const { rememberReviewBlock } = await import('../../../api/accessReview');
  const row = { ...base };
  rememberReviewBlock(row, 'background');
  vi.mocked(cuemeshClient.getSessionPolicy).mockResolvedValueOnce(row);
  vi.stubGlobal('window', new EventTarget());
  await mount();
  expect(choice('full').props['data-unavailable-access']).toBe('background');
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  expect(choice('full').props['data-unavailable-access']).toBe('hostRequired');
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  expect(cuemeshClient.getSessionPolicy).toHaveBeenCalledTimes(2);
  expect(cuemeshClient.updateSessionPolicy).not.toHaveBeenCalled();
});

it('uses the current call receipt without a second permission editor', async () => {
  await mount({ live: true, liveMode: 'workspace-write' });
  expect(view.root.findAllByProps({ role: 'radiogroup' })).toHaveLength(0);
  expect(view.root.findAllByProps({ 'data-unavailable-access': 'inCall' })).toHaveLength(0);
  expect(view.root.findAllByType('button')).toHaveLength(0);
  expect(cuemeshClient.getSessionPolicy).not.toHaveBeenCalled();
});

it('toggles continuation without opening independent voice permissions', async () => {
  const setPersistentMode = vi.fn();
  const setRailView = vi.fn();
  useWorkbenchStore.setState({ runCapabilities: { persistent: true }, persistentMode: false, setPersistentMode, setRailView });
  await mount();
  act(() => { view.root.findByProps({ role: 'switch' }).props.onClick(); });
  expect(setPersistentMode).toHaveBeenCalledWith(true);
  expect(view.root.findByType('footer').findAllByType('button')).toEqual([apply()]);
  expect(setRailView).not.toHaveBeenCalled();
});

describe('usePermissionStatus', () => {
  function Probe({ session, agent, locked }: { session: string | null; agent: string; locked: boolean }) {
    const status = usePermissionStatus(session, agent, locked);
    return createElement('span', { 'data-label': status.label, 'data-elevated': String(status.elevated) });
  }

  it('maps local, locked, revoked, full-access, and provider policy modes', () => {
    const mountProbe = (session: string | null, locked = false) => {
      act(() => {
        view?.unmount();
        view = create(createElement(Probe, { session, agent: 'lead', locked }));
      });
      return view.root.findByType('span').props;
    };

    act(() => { useWorkbenchStore.setState({ permissionMode: 'approval' }); });
    expect(mountProbe(null)['data-label']).toBeTruthy();
    act(() => { useWorkbenchStore.setState({ permissionMode: 'auto' }); });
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
    expect(mountProbe('shot')['data-label']).toBe('仅规划');
    setReady({ ...base, configured: { permission_mode: 'acceptEdits' } });
    expect(mountProbe('shot')['data-label']).toBe('工作区内编辑');
    setReady({ ...base, configured: { permission_mode: 'default' } });
    expect(mountProbe('shot')['data-label']).toBe('按需确认');
    setReady({ ...base, provider: 'codex-app-server', configured: { sandbox: 'read-only', approval_policy: 'on-request' } });
    expect(mountProbe('shot')['data-label']).toBe('仅规划');
    setReady({ ...base, provider: 'codex-app-server', configured: { sandbox: 'workspace-write', approval_policy: 'on-request' } });
    expect(mountProbe('shot')['data-label']).toBe('按需确认');
    setReady({ ...base, provider: 'codex-app-server', configured: { sandbox: 'danger-full-access', approval_policy: 'never' } });
    expect(mountProbe('shot')['data-elevated']).toBe('true');
  });
});

describe('transient policy outage isolation', () => {
  it('recovers on the same scope and never leaks an unavailable read to another session', async () => {
    const scope = sessionPolicyScope('shot', 'lead')!;
    const other = sessionPolicyScope('other', 'lead')!;
    vi.mocked(cuemeshClient.getSessionPolicy)
      .mockRejectedValueOnce(new SessionPolicyError('unavailable'))
      .mockResolvedValueOnce(base)
      .mockResolvedValueOnce({ ...base, session_id: 'other' });

    const failed = await useSessionPolicyStore.getState().load(scope);
    expect(failed).toMatchObject({ scope, status: 'unavailable', error: 'unavailable' });
    const recovered = await useSessionPolicyStore.getState().load(scope);
    expect(recovered).toMatchObject({ scope, status: 'ready', error: null, policy: base });
    const isolated = await useSessionPolicyStore.getState().load(other);
    expect(isolated).toMatchObject({ scope: other, status: 'ready', error: null });
    expect(isolated.policy?.session_id).toBe('other');

    const Probe = () => {
      const state = usePermissionStatus('shot', 'lead', false);
      return createElement('span', { 'data-label': state.label });
    };
    await act(async () => { view = create(createElement(Probe)); });
    expect(view.root.findByType('span').props['data-label']).toBe('按需确认');
    expect(cuemeshClient.getSessionPolicy).toHaveBeenCalledTimes(4);
  });
});

describe('effective read-only visibility without a configured preference', () => {
  const readOnlyValues = { sandbox: 'read-only', permission_mode: 'read-only', approval_policy: 'on-request' };
  const readOnlyRecord: SessionPolicy = {
    ...base, provider: 'codex-app-server', sync_state: 'effective', revision: 4,
    execution_class: 'interactive_bounded', desired: null, configured: null, effective: readOnlyValues,
    last_source: 'native_readback', proven_callable: true,
    capabilities: { ...base.capabilities, provider: 'codex-app-server', can_apply_sandbox: true,
      can_apply_approval_policy: true, can_apply_scoped_non_interactive: true,
      supported_scoped_non_interactive_sandboxes: ['read-only', 'workspace-write'],
      supported_sandboxes: ['read-only', 'workspace-write'], supported_permission_modes: ['read-only', 'workspace-write'],
      supported_approval_policies: ['on-request', 'never'] },
  };

  it('shows the verified read-only status with an interactive-bounded readback, never auto-selects or writes', async () => {
    vi.mocked(cuemeshClient.getSessionPolicy).mockResolvedValue(readOnlyRecord);
    useSessionPolicyStore.setState({
      state: { scope: sessionPolicyScope('shot', 'lead'), status: 'ready', policy: readOnlyRecord,
        choices: ['scoped-read', 'scoped', 'approval'], canSave: true, error: null },
    });
    await mount();
    const status = view.root.findByProps({ role: 'status' }).children.join('');
    expect(status).toContain('未配置偏好');
    expect(status).toContain('已核实为只读');
    expect(status).toContain('可能询问确认');
    expect(status).not.toBe('未单独设置，按会话和引擎的默认策略执行。');
    expect(status).not.toContain('无需确认');
    expect(view.root.findAllByProps({ role: 'radio' }).filter(node => node.props['aria-checked'] === true)).toHaveLength(0);
    expect(choice('approval').props['aria-checked']).toBe(false);
    expect(choice('scoped').props['aria-checked']).toBe(false);
    expect(apply().props.disabled).toBe(true);

    expect(cuemeshClient.updateSessionPolicy).not.toHaveBeenCalled();
    expect(effectiveReadOnlySelection(readOnlyRecord)).toBe('effectiveReadOnly');
    act(() => { view.unmount(); });
    const probe = createElement(() => {
      const state = usePermissionStatus('shot', 'lead', false);
      return createElement('span', { 'data-label': state.label, 'data-elevated': String(state.elevated) });
    });
    act(() => { view = create(probe); });
    expect(view.root.findByType('span').props['data-label']).toBe('只读，可能询问');
    expect(view.root.findByType('span').props['data-elevated']).toBe('false');
  });

  it.each([
    ['en-US', 'Read only, may ask'],
    ['zh-CN', '只读，可能询问'],
    ['ja-JP', '読み取り専用・確認あり'],
  ])('loads the saved read-only policy on cold start before opening the menu in %s', async (locale, expected) => {
    const { default: i18n } = await import('../../../i18n');
    await i18n.changeLanguage(locale);
    const read = vi.mocked(cuemeshClient.getSessionPolicy).mockResolvedValue(readOnlyRecord);
    const Probe = () => {
      const state = usePermissionStatus('shot', 'lead', false);
      return createElement('span', { 'data-label': state.label, 'data-elevated': String(state.elevated) });
    };
    await act(async () => { view = create(createElement(Probe)); });
    await vi.waitFor(() => {
      expect(view.root.findByType('span').props['data-label']).toBe(expected);
    });
    expect(read).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ sessionId: 'shot', agentId: 'lead' }));
    expect(view.root.findByType('span').props['data-elevated']).toBe('false');
    expect(cuemeshClient.updateSessionPolicy).not.toHaveBeenCalled();
    await i18n.changeLanguage('zh-CN');
  });

  it('exposes exact localized badge and menu wording in all three locales', async () => {
    const { default: i18n } = await import('../../../i18n');
    const badges: Record<string, string> = {
      'en-US': 'Read only, may ask',
      'zh-CN': '只读，可能询问',
      'ja-JP': '読み取り専用・確認あり',
    };
    const hints: string[] = [];
    for (const locale of ['en-US', 'zh-CN', 'ja-JP']) {
      await i18n.changeLanguage(locale);
      const badge = i18n.t('executionPolicy.effectiveReadOnly');
      expect(badge).toBe(badges[locale]);
      expect(badge).not.toBe('executionPolicy.effectiveReadOnly');
      expect(badge.length).toBeLessThan(33);
      const status = i18n.t('executionPolicy.status.effectiveReadOnly');
      expect(status).not.toBe(i18n.t('executionPolicy.status.inherited'));
      expect(status).not.toContain('无需确认');
      expect(status).not.toContain('no prompts');
      expect(status).not.toContain('確認なし');
      hints.push(status);
    }
    expect(new Set(hints).size).toBe(3);
    await i18n.changeLanguage('zh-CN');
  });

  it('preserves explicit scoped selection and never treats stale or elevated readback as read-only', async () => {
    const scoped = { sandbox: 'workspace-write', permission_mode: 'workspace-write', approval_policy: 'never' };
    const scopedRecord: SessionPolicy = {
      ...readOnlyRecord, desired: { sandbox: 'workspace-write', approval_policy: 'never' },
      configured: scoped, effective: scoped, execution_class: 'scoped_non_interactive',
    };
    expect(policySelection(scopedRecord)).toBe('scoped');
    expect(effectiveReadOnlySelection(scopedRecord)).toBeNull();
    const invalid: SessionPolicy[] = [
      { ...readOnlyRecord, last_source: 'http' },
      { ...readOnlyRecord, sync_state: 'configured' },
      { ...readOnlyRecord, proven_callable: false },
      { ...readOnlyRecord, revoked: true },
      { ...readOnlyRecord, execution_class: 'elevated_bypass' },
      { ...readOnlyRecord, execution_class: 'unsupported' },
      { ...readOnlyRecord, effective: { ...readOnlyValues, approval_policy: 'never' } },
      { ...readOnlyRecord, effective: { ...readOnlyValues, sandbox: 'danger-full-access' } },
      { ...readOnlyRecord, desired: { sandbox: 'workspace-write', approval_policy: 'never' } },
      { ...readOnlyRecord, configured: { sandbox: 'danger-full-access', approval_policy: 'never' } },
    ];
    for (const policy of invalid) expect(effectiveReadOnlySelection(policy)).toBeNull();

    vi.mocked(cuemeshClient.getSessionPolicy).mockResolvedValue(scopedRecord);
    await mount();
    expect(choice('scoped').props['aria-checked']).toBe(true);
    expect(view.root.findAllByProps({ 'data-policy-choice': 'scoped-read' })).toHaveLength(0);
    expect(apply().props.disabled).toBe(true);
    expect(cuemeshClient.updateSessionPolicy).not.toHaveBeenCalled();
  });
});

describe('effective read-only visibility without a configured preference', () => {
  const readOnlyValues = { sandbox: 'read-only', permission_mode: 'read-only', approval_policy: 'on-request' };
  const readOnlyRecord: SessionPolicy = {
    ...base, provider: 'codex-app-server', sync_state: 'effective', revision: 4,
    execution_class: 'interactive_bounded', desired: null, configured: null, effective: readOnlyValues,
    last_source: 'native_readback', proven_callable: true,
    capabilities: { ...base.capabilities, provider: 'codex-app-server', can_apply_sandbox: true,
      can_apply_approval_policy: true, can_apply_scoped_non_interactive: true,
      supported_scoped_non_interactive_sandboxes: ['read-only', 'workspace-write'],
      supported_sandboxes: ['read-only', 'workspace-write'], supported_permission_modes: ['read-only', 'workspace-write'],
      supported_approval_policies: ['on-request', 'never'] },
  };

  const exactCopy: Record<string, { badge: string; status: string; inherited: string;
    unconfigured: string; verifiedReadOnly: string; mayAsk: string; noPrompts: string }> = {
    'en-US': {
      badge: 'Read only, may ask',
      status: 'No saved preference. This chat is currently verified read-only, and the engine may still ask before actions. Choose a mode only if you want to change it.',
      inherited: 'This chat uses its default engine policy.',
      unconfigured: 'No saved preference',
      verifiedReadOnly: 'verified read-only',
      mayAsk: 'may still ask',
      noPrompts: 'no prompts',
    },
    'zh-CN': {
      badge: '只读，可能询问',
      status: '未配置偏好；本会话当前已核实为只读，执行前引擎仍可能询问确认。仅当要更改权限时才需要选择模式。',
      inherited: '未单独设置，按会话和引擎的默认策略执行。',
      unconfigured: '未配置偏好',
      verifiedReadOnly: '已核实为只读',
      mayAsk: '可能询问确认',
      noPrompts: '无需确认',
    },
    'ja-JP': {
      badge: '読み取り専用・確認あり',
      status: '保存された設定はありません。この会話は現在読み取り専用として確認されていますが、操作前にエンジンが確認を求める場合があります。変更する場合のみモードを選択してください。',
      inherited: '会話とエンジンの既定の権限を使用します。',
      unconfigured: '保存された設定はありません',
      verifiedReadOnly: '読み取り専用として確認',
      mayAsk: '確認を求める場合があります',
      noPrompts: '確認なし',
    },
  };

  it('shows the verified read-only status with an interactive-bounded readback, never auto-selects or writes', async () => {
    const { default: i18n } = await import('../../../i18n');
    const initialLocale = i18n.language;
    await i18n.changeLanguage('zh-CN');
    try {
      vi.mocked(cuemeshClient.getSessionPolicy).mockResolvedValue(readOnlyRecord);
      useSessionPolicyStore.setState({
        state: { scope: sessionPolicyScope('shot', 'lead'), status: 'ready', policy: readOnlyRecord,
          choices: ['scoped-read', 'scoped', 'approval'], canSave: true, error: null },
      });
      await mount();
      const status = view.root.findByProps({ role: 'status' }).children.join('');
      expect(status).toContain(exactCopy['zh-CN'].unconfigured);
      expect(status).toContain(exactCopy['zh-CN'].verifiedReadOnly);
      expect(status).toContain(exactCopy['zh-CN'].mayAsk);
      expect(status).not.toBe(exactCopy['zh-CN'].inherited);
      expect(status).not.toContain(exactCopy['zh-CN'].noPrompts);
      expect(view.root.findAllByProps({ role: 'radio' }).filter(node => node.props['aria-checked'] === true)).toHaveLength(0);
      expect(choice('approval').props['aria-checked']).toBe(false);
      expect(choice('scoped').props['aria-checked']).toBe(false);
      expect(apply().props.disabled).toBe(true);

      expect(cuemeshClient.updateSessionPolicy).not.toHaveBeenCalled();
      expect(effectiveReadOnlySelection(readOnlyRecord)).toBe('effectiveReadOnly');
      act(() => { view.unmount(); });
      const probe = createElement(() => {
        const state = usePermissionStatus('shot', 'lead', false);
        return createElement('span', { 'data-label': state.label, 'data-elevated': String(state.elevated) });
      });
      act(() => { view = create(probe); });
      expect(view.root.findByType('span').props['data-label']).toBe(exactCopy['zh-CN'].badge);
      expect(view.root.findByType('span').props['data-elevated']).toBe('false');
    } finally {
      await i18n.changeLanguage(initialLocale);
    }
  });

  it('exposes exact localized badge and menu wording in all three locales', async () => {
    const { default: i18n } = await import('../../../i18n');
    const initialLocale = i18n.language;
    try {
      const hints: string[] = [];
      for (const locale of ['en-US', 'zh-CN', 'ja-JP']) {
        await i18n.changeLanguage(locale);
        const expected = exactCopy[locale];
        const badge = i18n.t('executionPolicy.effectiveReadOnly');
        expect(badge).toBe(expected.badge);
        expect(badge).not.toBe('executionPolicy.effectiveReadOnly');
        expect(badge.length).toBeLessThan(33);
        const status = i18n.t('executionPolicy.status.effectiveReadOnly');
        expect(status).toBe(expected.status);
        expect(status).not.toBe(i18n.t('executionPolicy.status.inherited'));
        expect(status).toContain(expected.unconfigured);
        expect(status).toContain(expected.verifiedReadOnly);
        expect(status).toContain(expected.mayAsk);
        expect(status).not.toContain(expected.noPrompts);
        hints.push(status);
      }
      expect(new Set(hints).size).toBe(3);
    } finally {
      await i18n.changeLanguage(initialLocale);
    }
  });

  it('preserves explicit scoped selection and never treats stale or elevated readback as read-only', async () => {
    const scoped = { sandbox: 'workspace-write', permission_mode: 'workspace-write', approval_policy: 'never' };
    const scopedRecord: SessionPolicy = {
      ...readOnlyRecord, desired: { sandbox: 'workspace-write', approval_policy: 'never' },
      configured: scoped, effective: scoped, execution_class: 'scoped_non_interactive',
    };
    expect(policySelection(scopedRecord)).toBe('scoped');
    expect(effectiveReadOnlySelection(scopedRecord)).toBeNull();
    const invalid: SessionPolicy[] = [
      { ...readOnlyRecord, last_source: 'http' },
      { ...readOnlyRecord, sync_state: 'configured' },
      { ...readOnlyRecord, proven_callable: false },
      { ...readOnlyRecord, revoked: true },
      { ...readOnlyRecord, execution_class: 'elevated_bypass' },
      { ...readOnlyRecord, execution_class: 'unsupported' },
      { ...readOnlyRecord, effective: { ...readOnlyValues, approval_policy: 'never' } },
      { ...readOnlyRecord, effective: { ...readOnlyValues, sandbox: 'danger-full-access' } },
      { ...readOnlyRecord, desired: { sandbox: 'workspace-write', approval_policy: 'never' } },
      { ...readOnlyRecord, configured: { sandbox: 'danger-full-access', approval_policy: 'never' } },
    ];
    for (const policy of invalid) expect(effectiveReadOnlySelection(policy)).toBeNull();

    // Synthetic native states that fail the shared policy validator must not
    // claim a verified read-only sandbox; they stay neutral and never write.
    const unverified: Array<[string, SessionPolicy]> = [
      ['no supported approval modes', { ...readOnlyRecord, capabilities: {
        ...readOnlyRecord.capabilities, supported_approval_policies: [] } }],
      ['noninteractive class with on-request', { ...readOnlyRecord, execution_class: 'scoped_non_interactive' }],
      ['desired without configured', { ...readOnlyRecord, desired: { sandbox: 'read-only' } }],
      ['unsupported sandbox list', { ...readOnlyRecord, capabilities: {
        ...readOnlyRecord.capabilities, supported_sandboxes: ['workspace-write'] } }],
    ];
    const neutralCopy: Record<string, string> = {
      'en-US': 'No saved preference. The current native status could not be verified.',
      'zh-CN': '未配置偏好；当前原生状态未核实',
      'ja-JP': '保存された設定はありません。現在のネイティブ状態を確認できませんでした。',
    };
    const { default: i18n } = await import('../../../i18n');
    const initialLocale = i18n.language;
    try {
      for (const locale of ['en-US', 'zh-CN', 'ja-JP']) {
        await i18n.changeLanguage(locale);
        expect(i18n.t('executionPolicy.status.effectiveReadOnlyUnverified')).toContain(neutralCopy[locale]);
        expect(i18n.t('executionPolicy.status.effectiveReadOnlyUnverified')).not.toContain(exactCopy[locale].verifiedReadOnly);
        for (const [name, policy] of unverified) {
          expect(nativePolicyIssue(policy), name).toBe('unverified');
          expect(effectiveReadOnlySelection(policy), name).toBeNull();
        }
      }
      await i18n.changeLanguage('zh-CN');
      for (const [name, policy] of unverified) {
        vi.mocked(cuemeshClient.getSessionPolicy).mockResolvedValue(policy);
        useSessionPolicyStore.setState({
          state: { scope: sessionPolicyScope('shot', 'lead'), status: 'ready', policy,
            choices: ['scoped-read', 'scoped', 'approval'], canSave: true, error: null },
        });
        await mount();
        const status = view.root.findByProps({ role: 'status' }).children.join('');
        expect(status, name).toContain(neutralCopy['zh-CN']);
        expect(status, name).not.toContain(exactCopy['zh-CN'].verifiedReadOnly);
        expect(view.root.findAllByProps({ role: 'radio' }).filter(node => node.props['aria-checked'] === true), name).toHaveLength(0);
        const action = view.root.findAllByProps({ 'data-policy-apply': true });
        expect(action.length === 0 || action[0].props.disabled, name).toBe(true);
        act(() => { view.unmount(); });
        const probe = createElement(() => {
          const state = usePermissionStatus('shot', 'lead', false);
          return createElement('span', { 'data-label': state.label, 'data-elevated': String(state.elevated) });
        });
        act(() => { view = create(probe); });
        expect(view.root.findByType('span').props['data-label'], name).toBe('');
        act(() => { view.unmount(); });
      }
    } finally {
      await i18n.changeLanguage(initialLocale);
    }

    expect(cuemeshClient.updateSessionPolicy).not.toHaveBeenCalled();
    vi.mocked(cuemeshClient.getSessionPolicy).mockResolvedValue(scopedRecord);
    await mount();
    expect(choice('scoped').props['aria-checked']).toBe(true);
    expect(view.root.findAllByProps({ 'data-policy-choice': 'scoped-read' })).toHaveLength(0);
    expect(apply().props.disabled).toBe(true);
    expect(cuemeshClient.updateSessionPolicy).not.toHaveBeenCalled();
  });
});
