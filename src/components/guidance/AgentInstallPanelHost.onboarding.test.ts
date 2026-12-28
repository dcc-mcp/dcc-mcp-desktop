import { act, createElement } from 'react';
import { create } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getAgentInstallPlan } from '../../lib/agentInstallPlan';
import { assistantReadiness, readInventory } from '../../lib/assistantReadiness';
import zh from '../../locales/zh-CN.json';
import { agentInstallCopy } from './agentInstallCopy';
import { OnboardingWizardModal } from './OnboardingWizardModal';

const fixture = vi.hoisted(() => ({
  readiness: vi.fn(), select: vi.fn(), mark: vi.fn(), refresh: vi.fn(),
  plans: vi.fn(), scan: vi.fn(), install: vi.fn(), open: vi.fn(),
}));

vi.mock('../../api/agentInstall', () => ({ listAgentInstallPlans: fixture.plans, installAgentViaVx: fixture.install }));
vi.mock('../../api/workbenchCommands', () => ({ scanLocalAgents: fixture.scan, openExternalUrl: fixture.open }));
vi.mock('../../api/tauriCommands', () => ({ invalidateAgentScan: vi.fn() }));
vi.mock('../../lib/useAssistantReadiness', () => ({
  useAssistantReadiness: fixture.readiness, invalidateAssistantReadiness: vi.fn(),
}));
vi.mock('../../lib/useOverlayOcclusion', () => ({ useOverlayOcclusion: vi.fn() }));
vi.mock('../../windows/main/HybridComposer', () => ({ CHAT_SKIN_PRESETS: [], skinLabel: () => '' }));
vi.mock('../../i18n', () => ({ getAvailableLocales: () => [] }));
vi.mock('../../stores/useGuidanceStore', () => ({
  useGuidanceStore: Object.assign(() => ({ wizardOpen: true, wizardStep: 3, preferredDccStack: [] }),
    { getState: () => ({ markChecklistFlag: fixture.mark }) }),
}));
vi.mock('../../stores/useWorkbenchStore', () => ({
  useWorkbenchStore: (select = state => state) => select({
    instances: [], locale: 'zh-CN', layoutOverrides: {}, setLeadAgent: fixture.select,
    preferredAssistantId: 'codex',
  }),
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key.split('.').reduce((value, part) => value?.[part], zh) ?? key,
    i18n: { language: 'zh-CN' },
  }),
}));

let view: ReturnType<typeof create>;
const setup = () => view.root.findByProps({ 'data-testid': 'assistant-setup' });
const choices = () => setup().findAllByType('button').filter(button => 'aria-pressed' in button.props);
const render = () => act(async () => { view = create(createElement(OnboardingWizardModal)); });

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', new EventTarget());
  fixture.plans.mockResolvedValue([getAgentInstallPlan('codex')]);
  fixture.scan.mockResolvedValue([{
    id: 'codex', display_name: 'Codex', installed: true, connected: false, executable: 'codex.cmd',
  }]);
  fixture.readiness.mockReturnValue({
    ...assistantReadiness({ agents: [], runtimes: [], detected: [], online: true }),
    checking: false, failed: false, refresh: fixture.refresh,
  });
});
afterEach(() => {
  act(() => view?.unmount());
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

it('leads with connections, explains an unverified chat and keeps redundant installation guidance closed', async () => {
  await render();
  const dialog = view.root.findByProps({ role: 'dialog' });
  const order = dialog.findAll(node => ['assistant-setup', 'first-use-agent-install-panel'].includes(node.props['data-testid']));
  expect(order.map(node => node.props['data-testid'])).toEqual(['assistant-setup', 'first-use-agent-install-panel']);
  expect(dialog.props.className).toContain('max-w-[740px]');
  expect(dialog.props.className).toContain('max-h-[calc(100vh-32px)]');
  const note = setup().findByProps({ role: 'status' }).children.join('');
  expect(note).not.toContain(zh.guidance.assistant.empty);
  expect(note).toMatch(/对话.*刷新/);
  expect(choices()).toHaveLength(0);
  const more = setup().findByType('details');
  expect(more.props.open).toBe(false);
  act(() => { more.props.onToggle({ currentTarget: { open: true } }); });
  const codex = setup().findByProps({ children: 'Codex' }).parent.parent;
  expect(codex.findAllByType('button')).toHaveLength(0);
  expect(setup().findAllByType('code')).toHaveLength(0);
  expect(setup().findAllByProps({ children: zh.guidance.common.officialDownload }).length).toBeGreaterThan(0);
  expect(fixture.select).not.toHaveBeenCalled();
  expect(fixture.install).not.toHaveBeenCalled();
  expect(fixture.open).not.toHaveBeenCalled();
});

it('lists Google Antigravity as supported without counting Gemini configuration as a detected installation', async () => {
  fixture.plans.mockResolvedValue([getAgentInstallPlan('gemini-cli'), getAgentInstallPlan('antigravity')]);
  fixture.scan.mockResolvedValue([
    { id: 'gemini-cli', display_name: 'Gemini CLI', installed: true, executable: 'gemini.cmd' },
    { id: 'antigravity', display_name: 'Google Antigravity', installed: true,
      version: 'config detected', detected_from: ['config'] },
  ]);
  await render();
  const local = view.root.findByProps({ 'data-testid': 'first-use-agent-install-panel' });
  expect(local.findAllByType('article').map(row => row.props['data-tool-id'])).toEqual(['gemini-cli']);
  expect(local.findAllByProps({ 'aria-label': 'Gemini CLI' })).toHaveLength(1);
  const supported = view.root.findByProps({ className: 'dcc-agent-inventory-more' });
  expect(supported.findByType('summary').findByProps({ children: 'Google Antigravity' })).toBeTruthy();
  expect(supported.findByProps({ 'data-tool-id': 'antigravity' }).props['data-status']).toBe('unavailable');
  expect(choices()).toHaveLength(0);
  expect(fixture.install).not.toHaveBeenCalled();
  expect(fixture.open).not.toHaveBeenCalled();
});

it('renders an Antigravity desktop app separately from a ready command, with no CLI or sign-in claims', async () => {
  fixture.plans.mockResolvedValue([getAgentInstallPlan('antigravity')]);
  fixture.scan.mockResolvedValue([
    { id: 'agy', display_name: 'agy', installed: false, detected_from: ['desktop app'] },
    { id: 'antigravity', display_name: 'Google Antigravity', installed: false, detected_from: [] },
  ]);
  await render();
  const local = view.root.findByProps({ 'data-testid': 'first-use-agent-install-panel' });
  expect(local.findAllByType('article')).toHaveLength(1);
  const row = local.findByProps({ 'data-tool-id': 'antigravity' });
  expect(row.props['data-status']).toBe('installed');
  expect(row.findByProps({ 'aria-label': 'Google Antigravity' })).toBeTruthy();
  act(() => { row.findByType('button').props.onClick(); });
  expect(row.findByProps({ children: agentInstallCopy('zh').evidence.application })).toBeTruthy();
  expect(row.findByProps({ children: agentInstallCopy('zh').chatUnverified })).toBeTruthy();
  expect(row.findAllByType('code')).toHaveLength(0);
  expect(choices()).toHaveLength(0);
  expect(fixture.select).not.toHaveBeenCalled();
  expect(fixture.open).not.toHaveBeenCalled();
  expect(fixture.install).not.toHaveBeenCalled();
});

it('recognizes an admitted agy connection without replacing its actual service identity', async () => {
  fixture.plans.mockResolvedValue([getAgentInstallPlan('antigravity')]);
  fixture.scan.mockResolvedValue([{ id: 'agy.exe', installed: true, executable: 'agy.exe' }]);
  fixture.readiness.mockReturnValue({
    ...assistantReadiness({
      online: true, detected: [],
      agents: [{ id: 'agy', name: 'agy', provider: null, avatar: null, instructions: '', description: '', model: null,
        available: true, can_chat: true }],
      runtimes: [{ agent_id: 'agy', entrypoints: { acp: { configured: true, available: true, transport: 'command' } } }],
      inventory: readInventory({ local_discovery: { runtimes: [{ id: 'antigravity', availability: 'available' }] } }),
    }), checking: false, failed: false, refresh: fixture.refresh,
  });
  await render();
  expect(choices()).toHaveLength(1);
  expect(choices()[0].findByProps({ children: 'Google Antigravity' })).toBeTruthy();
  const tool = view.root.findByProps({ 'data-tool-id': 'antigravity' });
  act(() => { tool.findByType('button').props.onClick(); });
  expect(tool.findByProps({ children: agentInstallCopy('zh').chatReady })).toBeTruthy();
  await act(async () => { choices()[0].props.onClick(); });
  expect(fixture.select).toHaveBeenCalledExactlyOnceWith('agy');
  expect(fixture.open).not.toHaveBeenCalled();
  expect(fixture.install).not.toHaveBeenCalled();
});

it('keeps verified choices directly selectable, in recommendation order, with the saved selection intact', async () => {
  const ids = ['codex', 'workbuddy'];
  const ready = assistantReadiness({
    online: true, detected: [],
    agents: ids.map(id => ({
      id, name: id, provider: null, avatar: null, instructions: '', description: '', model: null,
      can_chat: true, available: true,
    })),
    runtimes: ids.map(agent_id => ({
      agent_id, entrypoints: { acp: { configured: true, available: true, transport: 'command' } },
    })),
    inventory: readInventory({
      local_discovery: { runtimes: ids.map(id => ({ id, availability: 'available' })) },
    }),
  });
  fixture.readiness.mockReturnValue({ ...ready, checking: false, failed: false, refresh: fixture.refresh });
  await render();
  expect(choices().map(button => button.findAllByType('span')[0].children[0])).toEqual(['workbuddy', 'codex']);
  expect(choices().map(button => button.props['aria-pressed'])).toEqual([false, true]);
  expect(setup().findByType('details').props.open).toBe(false);
  await act(async () => { choices()[0].props.onClick(); });
  expect(fixture.select).toHaveBeenCalledExactlyOnceWith('workbuddy');
  expect(fixture.mark).toHaveBeenCalledExactlyOnceWith('choseAssistant');
  expect(fixture.refresh).not.toHaveBeenCalled();
  expect(fixture.scan).toHaveBeenCalledOnce();
  expect(fixture.install).not.toHaveBeenCalled();
  const codex = view.root.findByProps({ 'data-tool-id': 'codex' });
  act(() => { codex.findByType('button').props.onClick(); });
  expect(codex.findByProps({ children: agentInstallCopy('zh').chatReady })).toBeTruthy();
});

it('keeps a configured service selectable without treating it as verification of the same local command', async () => {
  const ready = assistantReadiness({
    online: true, detected: [],
    agents: [{ id: 'codex', name: 'Service', provider: null, avatar: null, instructions: '',
      description: '', model: null, can_chat: true, available: true }],
    runtimes: [{ agent_id: 'codex', entrypoints: { model: { configured: true, available: true, transport: 'model-api' } } }],
  });
  fixture.readiness.mockReturnValue({ ...ready, checking: false, failed: false, refresh: fixture.refresh });
  await render();
  expect(choices()).toHaveLength(1);
  expect(setup().findByProps({ role: 'status' }).children).toContain(zh.guidance.assistant.remote);
  const codex = view.root.findByProps({ 'data-tool-id': 'codex' });
  act(() => { codex.findByType('button').props.onClick(); });
  expect(codex.findByProps({ children: agentInstallCopy('zh').chatUnverified })).toBeTruthy();
  expect(codex.findAllByProps({ children: agentInstallCopy('zh').chatReady })).toHaveLength(0);
  expect(fixture.select).not.toHaveBeenCalled();
});

it.each(['incomplete', 'limited', 'config-only'])('withholds installation advice for %s evidence', async kind => {
  if (kind === 'incomplete') fixture.scan.mockResolvedValue([]);
  if (kind === 'limited') fixture.scan.mockResolvedValue([{ id: 'codex', detected_from: ['limited search'] }]);
  if (kind === 'config-only') fixture.scan.mockResolvedValue([{ id: 'codex', installed: true, detected_from: ['config'] }]);
  await render();
  act(() => { setup().findByType('details').props.onToggle({ currentTarget: { open: true } }); });
  const codex = setup().findByProps({ children: 'Codex' }).parent.parent;
  expect(codex.findAllByType('button')).toHaveLength(0);
  expect(setup().findAllByType('code')).toHaveLength(0);
  expect(choices()).toHaveLength(0);
});

it.each(['needs_login', 'needs_configuration', 'needs_verification'] as const)(
  'shows the existing %s result only when the matching tool opens, without another check', async availability => {
    fixture.readiness.mockReturnValue({
      ...assistantReadiness({
        online: true, detected: [], agents: [], runtimes: [],
        inventory: readInventory({ local_discovery: { runtimes: [{ id: 'codex', availability }] } }),
      }),
      checking: false, failed: false, refresh: fixture.refresh,
    });
    await render();
    const codex = view.root.findByProps({ 'data-tool-id': 'codex' });
    const context = { children: zh.guidance.assistant[availability] };
    expect(codex.findAllByProps(context)).toHaveLength(0);
    act(() => { codex.findByType('button').props.onClick(); });
    expect(codex.findAllByProps(context)).toHaveLength(1);
    expect(codex.findAllByProps({ 'data-testid': 'action-recheck' })).toHaveLength(1);
    expect(choices()).toHaveLength(0);
    expect(fixture.refresh).not.toHaveBeenCalled();
    expect(fixture.scan).toHaveBeenCalledOnce();
    expect(fixture.open).not.toHaveBeenCalled();
  },
);
