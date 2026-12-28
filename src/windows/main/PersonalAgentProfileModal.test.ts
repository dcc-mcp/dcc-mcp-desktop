import { readFileSync } from 'node:fs';
import { parse } from 'postcss';
import { act, createElement } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '../../i18n';
import { BUILT_IN_RUNTIME_OPTIONS } from '../../lib/runtimeCatalog';
import { PersonalAgentProfileModal } from './PersonalAgentProfileModal';

const fixture = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
  close: vi.fn(), bind: vi.fn(), switchBackend: vi.fn(), selectThread: vi.fn(), setTab: vi.fn(),
  write: vi.fn(), request: vi.fn(), hostStatus: vi.fn(), selectEffort: vi.fn(), setLanguage: vi.fn(), updateChecks: vi.fn(),
}));
vi.mock('../../stores/useWorkbenchStore', () => ({ useWorkbenchStore: () => fixture.state }));
vi.mock('../../api/cuemeshClient', () => ({ cuemeshClient: { getFederationSyncStatus: fixture.request } }));
vi.mock('../../api/workbenchCommands', () => ({
  getCueMeshHostStatus: fixture.hostStatus, isTauriRuntime: () => false, setCueMeshLanAccess: fixture.write,
}));
vi.mock('../../components/WorkbenchAvatar', () => ({
  WorkbenchAvatar: () => null, useWorkbenchAppearance: () => ({ state: 'idle' }),
}));
vi.mock('../../components/VoxyMascot', () => ({ resolveMuseMicroStatus: () => null }));
vi.mock('../../components/AssistantAvatar', () => ({ AssistantAvatar: () => null }));
vi.mock('../../components/BotGeometricAvatar', () => ({ BotGeometricAvatar: () => null }));
vi.mock('../../components/CardMarkdown', () => ({ CardMarkdown: () => null }));
vi.mock('../../components/updater/ReleaseNotesMarkdown', () => ({ ReleaseNotesSummary: () => null }));
vi.mock('../../components/ExternalSourceIcon', () => ({ ExternalSourceIcon: () => null }));

let view: ReactTestRenderer | undefined;
const byId = (id: string) => view!.root.findByProps({ 'data-testid': id });
const markup = () => JSON.stringify(view!.toJSON());
const mount = () => { act(() => { view = create(createElement(PersonalAgentProfileModal)); }); };
const program = (id: string) => byId('profile-runtime-' + id);
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', fixture.request);
  fixture.hostStatus.mockResolvedValue(null);
  fixture.state = {
    agentProfileOpen: true, agentProfileTab: 'backend', skin: 'fold', cuemeshOnline: true,
    cuemeshAgents: [], cuemeshRuntimes: [], detectedAgents: [], cuemeshRuntimeDiscoveryPending: false,
    cuemeshRuntimeDiscovery: [
      { id: 'claude-code', availability: 'available' }, { id: 'codex', availability: 'needs_login' },
      { id: 'workbuddy', availability: 'needs_verification' }, { id: 'antigravity', availability: 'missing' },
      { id: 'codebuddy', availability: 'needs_configuration' }, { id: 'cursor', availability: 'available' },
    ],
    leadAgentId: 'primary-qa', activeAgentId: 'primary-qa', runtimeConfig: { selectedRuntimeId: 'claude-code' },
    modelCatalog: { models: [], currentModel: '', efforts: [{ label: 'High', value: 'high' }], currentEffort: 'high' },
    automations: [], instances: [], threads: [], activeLanes: [], traceLogs: [], personalEpisodes: [],
    setAgentProfileOpen: fixture.close, setBotDrawerAgentId: fixture.bind, selectThread: fixture.selectThread,
    switchAgentBackend: fixture.switchBackend, setAgentProfileTab: fixture.setTab, updateAgentProfileDetails: fixture.write,
    selectEffortOption: fixture.selectEffort, setReplyLanguage: fixture.setLanguage, updateProactiveSettings: fixture.updateChecks,
  };
});
afterEach(() => {
  act(() => view?.unmount());
  view = undefined;
  expect(fixture.request).not.toHaveBeenCalled();
  expect(fixture.write).not.toHaveBeenCalled();
  expect(fixture.selectThread).not.toHaveBeenCalled();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

describe('profile channel binding', () => {
  it.each(['activity', 'backend', 'identity', 'logs'])('always targets the current primary from %s and closes the profile first', tab => {
    fixture.state.agentProfileTab = tab;
    fixture.state.activeAgentId = 'unresolved-qa';
    mount();
    const bind = byId('profile-bind-channels');
    expect(bind.type).toBe('button');
    expect(bind.props.type).toBe('button');
    expect(bind.props.title).toBeTruthy();
    expect(view!.root.findAllByProps({ 'data-testid': 'profile-bind-channels' })).toHaveLength(1);
    expect(view!.root.findByType('aside').findAllByType('button')[0].props['data-testid']).toBe('profile-bind-channels');
    expect(bind.props['aria-label']).toContain(i18n.t('agentProfile.bindChannels'));
    expect(view!.root.findByType('aside').props.className).toContain('dcc-profile-drawer');
    act(() => bind.props.onClick());
    expect(fixture.close).toHaveBeenCalledWith(false);
    expect(fixture.bind).toHaveBeenCalledWith('primary-qa');
    expect(fixture.close.mock.invocationCallOrder[0]).toBeLessThan(fixture.bind.mock.invocationCallOrder[0]);
    expect(fixture.switchBackend).not.toHaveBeenCalled();
    expect(fixture.setTab).not.toHaveBeenCalled();
  });

  it('uses a newly selected primary without reusing the previous binding target', () => {
    mount();
    fixture.state.leadAgentId = 'another-primary-qa';
    fixture.state.activeAgentId = 'another-primary-qa';
    act(() => view!.update(createElement(PersonalAgentProfileModal)));
    act(() => byId('profile-bind-channels').props.onClick());
    expect(fixture.bind).toHaveBeenCalledOnce();
    expect(fixture.bind).toHaveBeenCalledWith('another-primary-qa');
    expect(fixture.switchBackend).not.toHaveBeenCalled();
  });

  it('keeps the specialist binding scoped to its own id without submitting edits', () => {
    fixture.state.cuemeshAgents = [{ id: 'specialist-qa', name: 'Lighting', provider: 'fixture' }];
    fixture.state.activeAgentId = 'specialist-qa';
    mount();
    const button = byId('profile-bind-channels');
    expect(button.props.type).toBe('button');
    act(() => button.props.onClick());
    expect(fixture.bind).toHaveBeenCalledWith('specialist-qa');
    expect(fixture.close).toHaveBeenCalledWith(false);
    expect(fixture.close.mock.invocationCallOrder[0]).toBeLessThan(fixture.bind.mock.invocationCallOrder[0]);
    expect(fixture.switchBackend).not.toHaveBeenCalled();
  });
});

describe('profile app cards', () => {
  it('uses truthful localized availability, visible full program names and native button semantics', () => {
    mount();
    expect(markup()).not.toMatch(/CueMesh|\bACP\b|app-server|Tokio|HEARTBEAT|SOUL\.md|安装 Claude Code|完成登录/);
    for (const option of BUILT_IN_RUNTIME_OPTIONS) {
      const button = program(option.id);
      expect(button.type).toBe('button');
      expect(button.props['aria-label']).toContain(option.label);
      expect(button.props.title).toContain(option.label);
      expect(button.props['aria-pressed']).toBe(option.id === 'claude-code');
      expect(button.props.disabled).toBe(!['claude-code', 'cursor'].includes(option.id));
      const text = button.findAllByType('span').flatMap(item => item.children).filter(child => typeof child === 'string');
      expect(text).toContain(option.label);
      expect(button.findAll(item => /truncate|line-clamp|whitespace-nowrap/.test(item.props.className ?? '')).length).toBe(0);
    }
    expect(program('codex').props.title).toContain(i18n.t('runtimePicker.needs_login'));
    expect(program('antigravity').props.title).toContain(i18n.t('runtimePicker.missing'));
    expect(program('workbuddy').props.title).toContain(i18n.t('runtimePicker.needs_verification'));
    expect(program('codebuddy').props.title).toContain(i18n.t('runtimePicker.needs_configuration'));
    expect(program('claude-code').props.title).toContain(i18n.t('runtimePicker.available'));
    expect(fixture.switchBackend).not.toHaveBeenCalled();
  });

  it('does not mistake unknown, checking or blocked programs for missing installations', () => {
    fixture.state.cuemeshRuntimeDiscoveryPending = true;
    fixture.state.cuemeshRuntimeDiscovery = [
      { id: 'codex', availability: 'checking' }, { id: 'cursor', availability: 'available' },
    ];
    fixture.state.cuemeshAgents = [{ id: 'cursor', can_chat: false }];
    mount();
    expect(program('cursor').props.disabled).toBe(true);
    expect(program('cursor').props.title).toContain(i18n.t('runtimePicker.unavailable'));
    expect(program('codex').props.title).toContain(i18n.t('agentProfile.checking'));
    expect(program('antigravity').props.title).toContain(i18n.t('runtimePicker.unknown'));
    expect(markup()).not.toMatch(/CueMesh Runtime|安装 agy|ACP/);
    expect(fixture.switchBackend).not.toHaveBeenCalled();
  });

  it('preserves selection and pending rules with a synthetic switch callback', async () => {
    let finish!: () => void;
    fixture.switchBackend.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
    mount();
    act(() => { program('claude-code').props.onClick(); });
    expect(fixture.switchBackend).not.toHaveBeenCalled();
    act(() => { program('cursor').props.onClick(); });
    expect(fixture.switchBackend).toHaveBeenCalledWith('cursor');
    expect(program('cursor').props['aria-busy']).toBe(true);
    expect(program('claude-code').props.disabled).toBe(true);
    await act(async () => { finish(); });
    expect(program('cursor').props.disabled).toBe(false);
    expect(program('codex').props.disabled).toBe(true);
    expect(fixture.switchBackend).toHaveBeenCalledOnce();
  });

  it('keeps effort, language and proactive controls wired to their original callbacks', () => {
    mount();
    act(() => byId('profile-effort-high').props.onClick());
    act(() => byId('profile-reply-ja-JP').props.onClick());
    act(() => byId('profile-proactive').props.onClick());
    expect(fixture.selectEffort).toHaveBeenCalledWith('high');
    expect(fixture.setLanguage).toHaveBeenCalledWith('ja-JP');
    expect(fixture.updateChecks).toHaveBeenCalledWith({ enabled: false });
    const toggles = view!.root.findAllByProps({ role: 'switch' });
    for (const toggle of toggles.slice(1)) act(() => toggle.props.onClick());
    expect(fixture.updateChecks).toHaveBeenCalledWith({ auto_on_delta: false });
    expect(fixture.updateChecks).toHaveBeenCalledWith({ silent_when_ok: false });
    const interval = view!.root.findAllByType('button').find(item => item.children.join('') === '60m')!;
    act(() => interval.props.onClick());
    expect(fixture.updateChecks).toHaveBeenCalledWith({ interval_minutes: 60 });
    expect(fixture.switchBackend).not.toHaveBeenCalled();
  });

  it('uses the panel width for one or two columns and allows long labels to wrap', () => {
    mount();
    const css = parse(readFileSync('src/windows/main/PersonalAgentProfileModal.css', 'utf8'));
    const grid: string[] = [];
    css.walkRules('.dcc-profile-programs', rule => {
      rule.walkDecls('grid-template-columns', decl => { grid.push(decl.value); });
    });
    expect(grid).toEqual(['minmax(0, 1fr)', 'repeat(2, minmax(0, 1fr))']);
    expect(css.toString()).toContain('@container profile-settings (min-width: 19rem)');
    expect(css.toString()).toContain('overflow-wrap: anywhere');
    expect(byId('profile-runtime-options').props.className).toContain('dcc-profile-programs');
    expect(css.toString()).not.toMatch(/#[0-9a-f]{3,8}\b/i);
  });
});
