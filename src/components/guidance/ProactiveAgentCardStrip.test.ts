import { readFileSync } from 'node:fs';
import { act, createElement as h } from 'react';
import { create, type ReactTestInstance } from 'react-test-renderer';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import en from '../../locales/en-US.json';
import { DEFAULT_PROACTIVE_PREFERENCES } from '../../lib/proactiveNudges';
import { ProactiveAgentSettingsCard } from './ProactiveAgentSettingsCard';
import { ProactiveAgentCardStrip } from './ProactiveAgentCardStrip';

const reminders = {
  updatePreferences: vi.fn(),
  preferences: DEFAULT_PROACTIVE_PREFERENCES,
  detectedDccs: [] as { id: string; app_name: string; installed: boolean }[],
  agentPushedDcc: { dccId: 'maya', displayName: 'Maya', version: 'Maya2026', source: 'agent_push' },
  forceReflectionPreview: false,
  snoozeKey: vi.fn(),
  dismissDccForever: vi.fn(),
  dismissReflectionToday: vi.fn(),
};
const workbench = {
  openDccSetupDrawer: vi.fn(), sendPrompt: vi.fn(), saveAutomationJob: vi.fn(),
  showToast: vi.fn(), pushOverlayOcclusion: vi.fn(), popOverlayOcclusion: vi.fn(),
  instances: [] as { dccApp: string; online: boolean }[],
};

vi.mock('../../stores/useProactiveAgentStore', () => ({
  useProactiveAgentStore: (select: (state: typeof reminders) => unknown) => select(reminders),
}));
vi.mock('../../stores/useWorkbenchStore', () => ({
  useWorkbenchStore: Object.assign((select: (state: typeof workbench) => unknown) => select(workbench),
    { getState: () => workbench }),
}));

const language = createInstance();
const focus = vi.fn();
const first = { focus: vi.fn() };
const last = { focus: vi.fn() };
let view: ReturnType<typeof create>;
let resize: (width: number) => void;
const tree = () => h(I18nextProvider, { i18n: language }, h(ProactiveAgentCardStrip));
const find = (id: string) => view.root.findByProps({ 'data-testid': id });
const all = (id: string) => view.root.findAllByProps({ 'data-testid': id });
const click = (id: string) => act(() => { find(id).props.onClick(); });
const text = (node: ReactTestInstance): string => node.children.map(child =>
  typeof child === 'string' ? child : text(child)).join('');

function mount() {
  act(() => {
    view = create(tree(), { createNodeMock: node => {
      if (node.type === 'button') return { focus };
      if (node.props.role === 'menu') return { querySelectorAll: () => [first, last] };
      return {};
    } });
  });
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Offline fixture')));
  vi.stubGlobal('ResizeObserver', class {
    constructor(deliver: (entries: { contentRect: { width: number } }[]) => void) {
      resize = width => deliver([{ contentRect: { width } }]);
    }
    observe() {}
    disconnect() {}
  });
  await language.init({ lng: 'en-US', resources: { 'en-US': { translation: en } }, interpolation: { escapeValue: false } });
  reminders.agentPushedDcc = { dccId: 'maya', displayName: 'Maya', version: 'Maya2026', source: 'agent_push' };
  reminders.detectedDccs = [];
  reminders.forceReflectionPreview = false;
  reminders.preferences = DEFAULT_PROACTIVE_PREFERENCES;
  workbench.instances = [];
  workbench.openDccSetupDrawer.mockResolvedValue(undefined);
});

afterEach(() => {
  act(() => { view?.unmount(); });
  expect(fetch).not.toHaveBeenCalled();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

it('routes each named settings switch to exactly one reminder preference', () => {
  act(() => { view = create(h(I18nextProvider, { i18n: language }, h(ProactiveAgentSettingsCard))); });
  for (const [id, key] of [
    ['new-dcc', 'enableNewDccPrompt'],
    ['ecosystem-updates', 'enableEcosystemUpdatePrompt'],
    ['daily-reflection', 'enableDailyReflectionPrompt'],
  ] as const) {
    const field = find('proactive-pref-' + id).findByProps({ role: 'switch' });
    expect(field.props['aria-label']).toBeTruthy();
    expect(field.props['aria-checked']).toBe(reminders.preferences[key]);
    act(() => field.props.onClick());
    expect(reminders.updatePreferences).toHaveBeenLastCalledWith({ [key]: !reminders.preferences[key] });
  }
  expect(reminders.updatePreferences).toHaveBeenCalledTimes(3);
});

describe('DCC setup invitation', () => {
  it.each([
    ['Maya', 'Maya2026', 'Maya 2026'],
    ['Autodesk Maya', 'maya 2026', 'Autodesk Maya 2026'],
    ['Maya 2026', 'Maya2026', 'Maya 2026'],
    ['Blender', '4.3.1', 'Blender 4.3.1'],
    ['Cinema 4D', '', 'Cinema 4D'],
  ])('shows %s and %s once without claiming an installation', (displayName, version, label) => {
    reminders.agentPushedDcc = { ...reminders.agentPushedDcc, displayName, version };
    mount();
    const strip = text(find('proactive-agent-card-strip'));
    expect(strip).toContain(`Connect ${label}?`);
    expect(strip).not.toMatch(/detected|install|authoriz/i);
  });

  it('recognizes a catalog short name in a multi-word product release', () => {
    reminders.agentPushedDcc = {
      dccId: '3dsmax', displayName: 'Autodesk 3ds Max', version: '3ds Max 2026', source: 'agent_push',
    };
    mount();
    expect(text(find('proactive-agent-card-strip'))).toContain('Connect Autodesk 3ds Max 2026?');
  });

  it.each([
    ['zh-CN', '连接 {{dcc}}？', '查看连接设置', '另有 {{extra}} 款应用'],
    ['ja-JP', '{{dcc}} に接続しますか？', '接続設定を開く', 'ほか {{extra}} 件のアプリ'],
  ])('keeps the localized invitation, count and pager available at 260px in %s', async (locale, invitation, viewSetup, otherApps) => {
    language.addResourceBundle(locale, 'translation', { proactive: { newDcc: { invitation, viewSetup, otherApps } } });
    await language.changeLanguage(locale);
    reminders.forceReflectionPreview = true;
    reminders.detectedDccs = Array.from({ length: 12 }, (_, i) => ({
      id: 'fixture-' + i, app_name: 'Sample ' + i, installed: true,
    }));
    mount();
    act(() => resize(260));
    const question = text(view.root.findByType('p'));
    expect(question).toContain(invitation.replace('{{dcc}}', 'Maya 2026'));
    expect(question).toContain('+12');
    expect(question).toContain(otherApps.replace('{{extra}}', '12'));
    expect(text(find('proactive-dcc-authorize-btn'))).toBe(viewSetup);
    expect(all('proactive-nudge-next')).toHaveLength(1);
    expect(all('proactive-dcc-more')).toHaveLength(1);
  });

  it('reserves a full mobile action row and lets a single long word wrap', () => {
    const styles = readFileSync(new URL('./proactiveAgentCardStrip.css', import.meta.url), 'utf8');
    expect(styles).toMatch(/grid-template-areas:\s*"copy pager" "actions actions"/);
    expect(styles).toMatch(/\.dcc-setup-copy p\s*\{[^}]*overflow-wrap:\s*anywhere/);
    expect(styles).toMatch(/@container dcc-invitation \(min-width: 460px\)/);
    expect(styles).toContain('var(--dcc-target, 44px)');
    expect(styles).not.toMatch(/text-overflow:\s*ellipsis|line-clamp|overflow:\s*hidden/);
  });

  it('opens only the selected setup drawer on an explicit click without a success claim', () => {
    reminders.detectedDccs = [{ id: 'blender', app_name: 'Blender', installed: true }];
    mount();
    expect(workbench.openDccSetupDrawer).not.toHaveBeenCalled();
    expect(text(find('proactive-dcc-authorize-btn'))).toBe('View setup');
    click('proactive-dcc-authorize-btn');
    expect(workbench.openDccSetupDrawer).toHaveBeenCalledExactlyOnceWith('maya');
    expect(workbench.showToast).not.toHaveBeenCalled();
    expect(workbench.sendPrompt).not.toHaveBeenCalled();
    expect(reminders.dismissDccForever).not.toHaveBeenCalled();
  });

  it('uses the strip width, preserves a long name and counts distinct additional apps', () => {
    const name = 'LongName'.repeat(12);
    reminders.agentPushedDcc = { ...reminders.agentPushedDcc, displayName: name, version: '2026' };
    reminders.detectedDccs = ['maya', 'blender', 'blender', 'houdini'].map(id => ({ id, app_name: id, installed: true }));
    mount();
    act(() => resize(260));
    const strip = find('proactive-agent-card-strip');
    expect(text(strip)).toContain(name + ' 2026');
    expect(text(strip)).toContain('+2');
    expect(all('proactive-dcc-snooze-btn')).toHaveLength(0);
    expect(all('proactive-dcc-never-btn')).toHaveLength(0);
    click('proactive-dcc-more');
    expect(find('proactive-dcc-snooze-btn').props.role).toBe('menuitem');
    act(() => resize(800));
    expect(all('proactive-dcc-more')).toHaveLength(0);
    expect(view.root.findAllByProps({ role: 'menu' })).toHaveLength(0);
    expect(workbench.popOverlayOcclusion).toHaveBeenCalledOnce();
    expect(find('proactive-dcc-snooze-btn').props.role).toBeUndefined();
    act(() => resize(260));
    expect(find('proactive-dcc-more').props['aria-expanded']).toBe(false);
  });

  it('supports keyboard entry, Escape and focus return through the shared menu', () => {
    mount();
    const more = find('proactive-dcc-more');
    expect(more.props['aria-haspopup']).toBe('menu');
    expect(more.props['aria-label']).toBe('More reminder options');
    act(() => more.props.onKeyDown({ key: 'ArrowUp', preventDefault: vi.fn(), stopPropagation: vi.fn() }));
    const menu = view.root.find(node => node.type === 'div' && node.props.role === 'menu');
    expect(menu.props.id).toBe(more.props['aria-controls']);
    expect(last.focus).toHaveBeenCalledOnce();
    expect(workbench.pushOverlayOcclusion).toHaveBeenCalledOnce();
    act(() => menu.props.onKeyDown({ key: 'Escape', nativeEvent: {}, preventDefault: vi.fn(), stopPropagation: vi.fn() }));
    expect(focus).toHaveBeenCalledOnce();
    expect(more.props['aria-expanded']).toBe(false);
    expect(workbench.popOverlayOcclusion).toHaveBeenCalledOnce();
    act(() => more.props.onKeyDown({ key: 'ArrowDown', preventDefault: vi.fn(), stopPropagation: vi.fn() }));
    expect(first.focus).toHaveBeenCalledOnce();
  });

  it.each([260, 800])('keeps snooze and permanent dismissal distinct at %i CSS pixels', width => {
    mount();
    act(() => resize(width));
    if (width === 260) click('proactive-dcc-more');
    click('proactive-dcc-snooze-btn');
    expect(reminders.snoozeKey).toHaveBeenCalledExactlyOnceWith('dcc:maya');
    expect(reminders.dismissDccForever).not.toHaveBeenCalled();
    if (width === 260) click('proactive-dcc-more');
    click('proactive-dcc-never-btn');
    expect(reminders.dismissDccForever).toHaveBeenCalledExactlyOnceWith('maya');
    expect(workbench.openDccSetupDrawer).not.toHaveBeenCalled();
  });

  it('closes the menu if a different candidate replaces its owner', () => {
    mount();
    click('proactive-dcc-more');
    reminders.agentPushedDcc = { dccId: 'blender', displayName: 'Blender', version: '4', source: 'agent_push' };
    act(() => { view.update(tree()); });
    expect(find('proactive-dcc-more').props['aria-expanded']).toBe(false);
    click('proactive-dcc-authorize-btn');
    expect(workbench.openDccSetupDrawer).toHaveBeenCalledExactlyOnceWith('blender');
  });

  it('respects availability, user preferences and the separate daily reflection', () => {
    workbench.instances = [{ dccApp: 'maya', online: true }];
    mount();
    expect(view.toJSON()).toBeNull();
    workbench.instances = [];
    reminders.preferences = { ...DEFAULT_PROACTIVE_PREFERENCES, enableNewDccPrompt: false };
    act(() => { view.update(tree()); });
    expect(view.toJSON()).toBeNull();
    reminders.preferences = DEFAULT_PROACTIVE_PREFERENCES;
    reminders.forceReflectionPreview = true;
    act(() => { view.update(tree()); });
    click('proactive-nudge-next');
    expect(find('proactive-agent-card-strip').props['data-nudge-kind']).toBe('daily_reflection_automation');
    expect(all('proactive-reflection-automate-btn')).toHaveLength(1);
    click('proactive-nudge-prev');
    expect(all('proactive-dcc-authorize-btn')).toHaveLength(1);
    expect(workbench.saveAutomationJob).not.toHaveBeenCalled();
    expect(workbench.sendPrompt).not.toHaveBeenCalled();
  });
});
