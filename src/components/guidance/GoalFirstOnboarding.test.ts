import { act, createElement as h } from 'react';
import { create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useGuidanceStore } from '../../stores/useGuidanceStore';
import { useProactiveAgentStore } from '../../stores/useProactiveAgentStore';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import * as commands from '../../api/workbenchCommands';
import { executeGuidanceAction } from '../../lib/guidanceActions';
import { DetectedAppsPanel, FirstTaskPanel, GoalPicker } from './GoalFirstOnboarding';

vi.mock('react-i18next', async original => ({
  ...await original<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en-US' } }),
}));
vi.mock('../../lib/useOverlayOcclusion', () => ({ useOverlayOcclusion: vi.fn() }));
vi.mock('../../lib/guidanceActions', () => ({ executeGuidanceAction: vi.fn() }));
vi.mock('../../lib/useAssistantReadiness', () => ({
  useAssistantReadiness: () => ({
    choices: [{ agent: { id: 'lead' }, platform: 'codex', local: true }],
    recommendation: undefined, hasLocal: true, checking: false, failed: false, refresh: vi.fn(),
    status: () => 'available',
  }),
}));
vi.mock('./AssistantSetup', () => ({ AssistantSetup: () => null }));

const wbInitial = useWorkbenchStore.getState();
const gdInitial = useGuidanceStore.getState();
const proactiveInitial = useProactiveAgentStore.getState();
let view: ReturnType<typeof create> | undefined;

const render = (node: ReturnType<typeof h>) => {
  act(() => { view = create(node); });
  return view!;
};

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', { setTimeout: vi.fn(), clearTimeout: vi.fn() });
  useProactiveAgentStore.setState({ detectedDccs: [] });
  useGuidanceStore.setState({ ...gdInitial, checklistFlags: { ...gdInitial.checklistFlags } });
});
afterEach(() => {
  act(() => { view?.unmount(); });
  view = undefined;
  useWorkbenchStore.setState(wbInitial, true);
  useGuidanceStore.setState(gdInitial, true);
  useProactiveAgentStore.setState(proactiveInitial, true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('goal-first onboarding surfaces', () => {
  it('lets a new user pick a creative goal', () => {
    const onSelect = vi.fn();
    const rendered = render(h(GoalPicker, { selected: 'inspect', onSelect }));
    const inspect = rendered.root.findByProps({ 'data-testid': 'onboarding-goal-inspect' });
    expect(inspect.props['aria-pressed']).toBe(true);
    act(() => inspect.props.onClick());
    expect(onSelect).toHaveBeenCalledWith('inspect');
    expect(rendered.root.findAllByType('button').filter(button =>
      typeof button.props['data-testid'] === 'string' && button.props['data-testid'].startsWith('onboarding-goal-'),
    ).length).toBeGreaterThanOrEqual(3);
  });

  it('shows minimal actionable plugin states and redetects without auto-installing', () => {
    const scan = vi.spyOn(commands, 'scanDccInstallations').mockResolvedValue([]);
    useProactiveAgentStore.setState({
      detectedDccs: [{
        id: 'blender', app_name: 'Blender', version: '4.0', protocol: 'local', installed: true,
        executable_path: 'blender.exe', detected_from: [], bridge_installed: false,
        bridge_supported: true, software_install_supported: false, software_uninstall_supported: false,
        installer: null,
      }],
    });
    const rendered = render(h(DetectedAppsPanel, { onOpenSetup: vi.fn() }));
    const row = rendered.root.findByProps({ 'data-testid': 'onboarding-app-blender' });
    expect(row.props['data-app-state']).toBe('detected');
    expect(rendered.root.findByProps({ 'data-testid': 'onboarding-app-setup-blender' })).toBeTruthy();
    act(() => rendered.root.findByProps({ 'data-testid': 'onboarding-redetect-apps' }).props.onClick());
    expect(scan).toHaveBeenCalled();
    expect(useWorkbenchStore.getState().dccSetupTargetId).toBeNull();
  });

  it('requires the selected ready assistant and connected target, without treating a reply as verified', () => {
    useWorkbenchStore.setState({
      preferredAssistantId: 'lead', activeAgentId: 'lead', activeThreadId: null, threads: [],
      cuemeshOnline: true,
      cuemeshAgents: [{ id: 'lead', name: 'Lead', available: true, can_chat: true }],
      cuemeshRuntimes: [{ agent_id: 'lead', entrypoints: { model: { available: true, configured: true, transport: 'model-api' } } }],
      instances: [],
    } as unknown as Partial<typeof wbInitial>);
    const rendered = render(h(FirstTaskPanel, { goal: 'model' }));
    const button = rendered.root.findByProps({ 'data-testid': 'onboarding-first-task-btn' });
    expect(button.props.disabled).toBe(true);
    act(() => rendered.root.findByProps({ 'data-testid': 'onboarding-first-task-recovery' }).props.onClick());
    expect(executeGuidanceAction).toHaveBeenCalledWith({ type: 'open_wizard', step: 2 });
    act(() => useWorkbenchStore.setState({
      instances: [{ id: 'fixture', dccApp: 'maya', name: 'Fixture', pid: 42, online: true }],
    } as unknown as Partial<typeof wbInitial>));
    expect(button.props.disabled).toBe(false);
    act(() => button.props.onClick());
    expect(executeGuidanceAction).toHaveBeenCalledWith(expect.objectContaining({ type: 'prefill_prompt', send: true }));
    const prompt = vi.mocked(executeGuidanceAction).mock.calls.at(-1)![0];
    expect(prompt.type === 'prefill_prompt' && prompt.prompt['en-US']).toContain('[dcc-buddy-first-task]');
    expect(rendered.root.findAllByProps({ 'data-testid': 'onboarding-first-task-verified' })).toHaveLength(0);
    act(() => {
      useGuidanceStore.setState({ checklistFlags: { ...gdInitial.checklistFlags, verifiedFirstTask: true } });
    });
    expect(rendered.root.findAllByProps({ 'data-testid': 'onboarding-first-task-verified' })).toHaveLength(0);
    expect(rendered.root.findAllByProps({ 'data-testid': 'onboarding-first-task-unverified' })).toHaveLength(1);
  });
});
