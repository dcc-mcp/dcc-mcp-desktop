import { act, createElement as h } from 'react';
import { create, type ReactTestInstance } from 'react-test-renderer';
import { createInstance } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import en from '../../locales/en-US.json';
import { DEFAULT_PROACTIVE_PREFERENCES } from '../../lib/proactiveNudges';
import { ProactiveAgentSettingsCard } from './ProactiveAgentSettingsCard';
import { ContextualDccQuestion, ProactiveAgentCardStrip } from './ProactiveAgentCardStrip';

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
  runningDccWindows: [] as { dccApp: string }[],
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
let view: ReturnType<typeof create>;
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
      return {};
    } });
  });
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Offline fixture')));
  await language.init({ lng: 'en-US', resources: { 'en-US': { translation: en } }, interpolation: { escapeValue: false } });
  reminders.agentPushedDcc = { dccId: 'maya', displayName: 'Maya', version: 'Maya2026', source: 'agent_push' };
  reminders.detectedDccs = [];
  reminders.forceReflectionPreview = false;
  reminders.preferences = DEFAULT_PROACTIVE_PREFERENCES;
  workbench.instances = [];
  workbench.runningDccWindows = [];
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


const thread = (refs = ['dcc-target:maya'], overrides = {}) => ({
  id: 'thread-a', cuemeshSessionId: 'session-a', agentId: 'agent', title: 'Task',
  running: false, eventCursor: 0, updatedAt: new Date().toISOString(),
  turns: [{ id: 'turn-a', userText: 'Inspect this scene', dccRefs: refs, streaming: false }],
  ...overrides,
}) as unknown as import('../../types/workbench').WorkbenchThread;

function question(owner = thread(), busy = false) {
  return h(I18nextProvider, { i18n: language }, h(ContextualDccQuestion, { thread: owner, busy }));
}

describe('quiet contextual DCC discovery', () => {
  it('never inserts an automatic connection card next to the composer', () => {
    mount();
    expect(view.toJSON()).toBeNull();
    reminders.forceReflectionPreview = true;
    act(() => view.update(tree()));
    expect(find('proactive-agent-card-strip').props['data-nudge-kind']).toBe('daily_reflection_automation');
    expect(all('proactive-dcc-authorize-btn')).toHaveLength(0);
  });

  it('asks about one relevant app only, with no invented connection or run', () => {
    reminders.detectedDccs = [{ id: 'blender', app_name: 'Blender', installed: true }];
    workbench.runningDccWindows = [{ dccApp: 'maya' }];
    act(() => { view = create(question()); });
    expect(text(find('contextual-dcc-question'))).toContain('I noticed Maya is open.');
    expect(text(find('contextual-dcc-question'))).not.toContain('Blender');
    expect(all('proactive-agent-card-strip')).toHaveLength(0);
    expect(workbench.openDccSetupDrawer).not.toHaveBeenCalled();
    expect(workbench.sendPrompt).not.toHaveBeenCalled();
    expect(focus).not.toHaveBeenCalled();
    click('proactive-dcc-authorize-btn');
    expect(workbench.openDccSetupDrawer).toHaveBeenCalledExactlyOnceWith('maya');
    expect(reminders.snoozeKey).toHaveBeenCalledExactlyOnceWith('dcc:maya');
    expect(workbench.sendPrompt).not.toHaveBeenCalled();
    expect(workbench.showToast).not.toHaveBeenCalled();
  });

  it('uses the scoped secondary candidate rather than a globally detected primary app', () => {
    reminders.detectedDccs = [{ id: 'blender', app_name: 'Blender', installed: true }];
    act(() => { view = create(question(thread(['dcc-target:blender']))); });
    expect(text(find('contextual-dcc-question'))).toContain('Would you like to connect Blender');
    expect(text(find('contextual-dcc-question'))).not.toContain('Maya');
  });

  it('does not claim an installation scan means the app is open; polls update one question', () => {
    act(() => { view = create(question()); });
    expect(text(find('contextual-dcc-question'))).toContain('Would you like to connect Maya for this task?');
    reminders.detectedDccs = [{ id: 'maya', app_name: 'Maya', installed: true }];
    act(() => view.update(question()));
    expect(all('contextual-dcc-question')).toHaveLength(1);
  });

  it.each([
    ['unrelated', thread(['dcc-target:houdini']), false],
    ['ambiguous', thread(['dcc-target:maya', 'dcc-target:blender']), false],
    ['no explicit scope', thread([]), false],
    ['draft', thread(undefined, { isDraft: true }), false],
    ['running', thread(undefined, { running: true }), false],
    ['busy composer or call', thread(), true],
    ['first run', thread(undefined, { turns: [] }), false],
    ['pending run review', thread(undefined, { runReview: { sessionId: 'session-a' } }), false],
    ['streaming turn', thread(undefined, { turns: [{ ...thread().turns[0], streaming: true }] }), false],
    ['unsent turn', thread(undefined, { turns: [{ ...thread().turns[0], localUnsent: true }] }), false],
  ])('stays silent for %s', (_name, owner, busy) => {
    act(() => { view = create(question(owner, busy)); });
    expect(view.toJSON()).toBeNull();
  });

  it.each([
    ['ambiguous', { refs: ['dcc-target:maya', 'dcc-target:blender'], target: { kind: 'unavailable' } }],
    ['no target', { refs: [] }],
    ['exact instance', { refs: ['instance-one'], target: { kind: 'instance', binding: { id: 'instance-one', app: 'maya' } } }],
    ['unrelated app', { refs: ['dcc-target:houdini'], target: { kind: 'app', app: 'houdini' } }],
  ] as const)('respects authoritative %s even if a legacy label or binding names Maya', (_name, dccRun) => {
    const base = thread();
    const owner = thread(undefined, {
      boundDccId: 'maya',
      turns: [{ ...base.turns[0], dccRefs: ['dcc-target:maya'], dccRun }],
    });
    act(() => { view = create(question(owner)); });
    expect(view.toJSON()).toBeNull();
    expect(workbench.openDccSetupDrawer).not.toHaveBeenCalled();
    expect(workbench.sendPrompt).not.toHaveBeenCalled();
  });

  it('follows preferences and connected state, then recovers after disconnection', () => {
    workbench.instances = [{ dccApp: 'maya', online: true }];
    act(() => { view = create(question()); });
    expect(view.toJSON()).toBeNull();
    workbench.instances = [];
    act(() => view.update(question()));
    expect(all('contextual-dcc-question')).toHaveLength(1);
    for (const preferences of [
      { ...DEFAULT_PROACTIVE_PREFERENCES, enableNewDccPrompt: false },
      { ...DEFAULT_PROACTIVE_PREFERENCES, dismissedDccIds: ['maya'] },
      { ...DEFAULT_PROACTIVE_PREFERENCES, snoozedUntilByKey: { 'dcc:maya': Date.now() + 60_000 } },
    ]) {
      reminders.preferences = preferences;
      act(() => view.update(question()));
      expect(view.toJSON()).toBeNull();
    }
  });

  it('does not carry the question into a different task or run a prompt', () => {
    act(() => { view = create(question()); });
    click('proactive-dcc-snooze-btn');
    expect(reminders.snoozeKey).toHaveBeenCalledWith('dcc:maya');
    click('proactive-dcc-never-btn');
    expect(reminders.dismissDccForever).toHaveBeenCalledExactlyOnceWith('maya');
    act(() => view.update(question(thread(['dcc-target:blender'], { id: 'thread-b' }))));
    expect(view.toJSON()).toBeNull();
    expect(workbench.openDccSetupDrawer).not.toHaveBeenCalled();
    expect(workbench.sendPrompt).not.toHaveBeenCalled();
  });
});
