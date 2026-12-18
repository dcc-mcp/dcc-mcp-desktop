import { act, createElement, Fragment } from 'react';
import { create } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as api from '../../api/ecosystemClient';
import { executeGuidanceAction } from '../../lib/guidanceActions';
import { useGuidanceStore } from '../../stores/useGuidanceStore';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import { consumePendingSettingsTab, requestOpenSettingsTab } from '../../windows/main/CodeReviewPrView';
import { CodexSettingsWorkspace } from '../../windows/main/settings/CodexSettingsWorkspace';
import { AgentBotBindingDrawer } from '../../windows/main/SpecialistAgentModals';
import { WeComBindingPanel } from '../../windows/main/integrations/WeComBindingPanel';
import i18n from '../../i18n';

vi.mock('../../api/ecosystemClient', () => ({
  beginWecomScanInstall: vi.fn(), listWecomInstallations: vi.fn(),
  pollWecomScanStatus: vi.fn(), probeWecomCredentials: vi.fn(),
  reconnectWecomInstallation: vi.fn(), registerWecomByo: vi.fn(), removeWecomInstallation: vi.fn(),
}));
vi.mock('../../windows/main/settings/HeadlessServiceHubCard', () => ({ HeadlessServiceHubCard: () => null }));
vi.mock('../../components/guidance/OnboardingChecklistCard', () => ({
  ChecklistProgressRing: () => null,
  useDerivedChecklistMilestones: () => ({ completedCount: 0, totalCount: 1 }),
}));

const workbench = useWorkbenchStore.getState();
const guidance = useGuidanceStore.getState();
const refresh = vi.fn();
let tree: ReturnType<typeof create>;
const active = (id: string) => tree.root.findByProps({ 'data-testid': 'settings-tab-' + id }).props['aria-current'];
const selected = (id: string) => tree.root.findByProps({ 'data-testid': 'bot-channel-tab-' + id }).props['aria-pressed'];
const mount = async () => {
  await act(async () => {
    tree = create(createElement(Fragment, null, createElement(CodexSettingsWorkspace), createElement(AgentBotBindingDrawer)));
  });
};

beforeEach(() => {
  const memory = new Map<string, string>();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', {
    location: { search: '' },
    sessionStorage: {
      getItem: (key: string) => memory.get(key) ?? null,
      setItem: (key: string, value: string) => memory.set(key, value),
      removeItem: (key: string) => memory.delete(key),
    },
  });
  vi.stubGlobal('fetch', vi.fn(() => { throw Error('No network in route tests'); }));
  useWorkbenchStore.setState({ refreshBotBindings: refresh, saveBotBinding: vi.fn(), botBindings: [] });
});

afterEach(() => {
  act(() => tree?.unmount());
  useWorkbenchStore.setState(workbench, true);
  useGuidanceStore.setState(guidance, true);
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it.each(['query', 'pending'])('keeps channels as the intended settings tab from %s', async (source) => {
  if (source === 'pending') requestOpenSettingsTab('channels');
  window.location.search = source === 'query' ? '?view=settings&tab=channels' : '?view=settings&tab=usage';
  await mount();
  expect(active('channels')).toBe('page');
  expect(consumePendingSettingsTab()).toBeNull();
  expect(useWorkbenchStore.getState().botDrawerAgentId).toBeNull();
  expect(refresh).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

it('routes an explicit WeCom request to existing setup without scanning or inheriting a previous platform', async () => {
  await mount();
  await act(async () => {
    executeGuidanceAction({ type: 'open_settings', tab: 'channels', platform: 'wecom' });
  });
  expect(useWorkbenchStore.getState().railView).toBe('settings');
  expect(active('channels')).toBe('page');
  expect(selected('wecom')).toBe(true);
  expect(selected('feishu')).toBe(false);
  const panel = tree.root.findByType(WeComBindingPanel);
  expect(panel.props.initialTab).toBe('existing');
  expect(panel.props.setupAction).toBe(i18n.t('desktopGuide.live.bindAction'));
  expect(refresh).not.toHaveBeenCalled();
  for (const fn of Object.values(api)) expect(fn).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
  expect(useWorkbenchStore.getState().saveBotBinding).not.toHaveBeenCalled();

  await act(async () => { useWorkbenchStore.getState().setBotDrawerAgentId(null); });
  const generic = tree.root.findAllByType('button').find(node =>
    node.findAllByType('span').some(span => span.children.includes('配置 IM 机器人通道 →')));
  await act(async () => { generic!.props.onClick(); });
  expect(selected('feishu')).toBe(true);
  expect(selected('wecom')).toBe(false);
  expect(tree.root.findAllByType(WeComBindingPanel)).toHaveLength(0);
});
