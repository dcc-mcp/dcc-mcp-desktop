import { act, createElement as h } from 'react';
import { create } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cuemeshClient } from '../../../api/cuemeshClient.js';
import * as commands from '../../../api/workbenchCommands.js';
import { engineOwner, useEngineSelections } from '../../../stores/engineSelection.js';
import { useWorkbenchStore } from '../../../stores/useWorkbenchStore.js';
import type { BuddyInstance, CueMeshAgentProfile, SkillStub } from '../../../types/workbench.js';
import { HomeActions } from '../HomeActions.js';
import HomePreferencesDialog from '../HomePreferencesDialog.js';
import { readHomePreferences, saveHomePreferences, useHomePreferences } from '../homePreferences.js';
import { pinKey, type SkillPin } from './rules.js';
import { StagePreset } from './StagePreset.js';

vi.mock('react-i18next', async original => ({
  ...await original<typeof import('react-i18next')>(),
  useTranslation: () => ({
    i18n: { language: 'zh-CN' },
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
  }),
}));

const original = useWorkbenchStore.getState();
const originalEngines = useEngineSelections.getState();
const originalHome = useHomePreferences.getState();
const skill: SkillStub = {
  id: 'mesh-review', source: 'agents', path: 'mesh-review/SKILL.md', category: 'general',
  name: 'Mesh review', description: 'Do not paste this into the draft', estimated_tokens: 128, has_tools_yaml: false,
};
const pin: SkillPin = { skillId: skill.id, group: 'shortcuts', agentId: 'art', phase: 'modeling', host: 'desktop' };
const instance: BuddyInstance = {
  id: 'selected', name: 'Host', dccApp: 'maya', hostPid: 17, launchId: 'first', instanceType: 'gui',
  online: true, loadedSkills: [skill.id], nodes: [], port: '0', scene: '', version: '', protocol: 'mcp',
};
const data = new Map<string, string>();
const storageKey = 'dcc-buddy.home.v1';
let view: ReturnType<typeof create>;
const pick = (props: Record<string, unknown>) => view.root.findByProps(props);
const click = (props: Record<string, unknown>) => act(() => pick(props).props.onClick());
const select = (field: string, value: string) => act(() =>
  pick({ ['data-skill-' + field]: true }).props.onChange({ currentTarget: { value } }));
const pill = { className: 'av-agent-suggestion' };
const gallery = { 'data-home-workflow': 'skill:' + skill.id };
const showHome = (pins: SkillPin[]) => act(() => {
  saveHomePreferences({ skillPhase: 'modeling', skillPins: pins });
  view = create(h(HomeActions));
});

beforeEach(() => {
  data.clear();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', Object.assign(new EventTarget(), { location: { search: '' } }));
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
  });
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('No transport')));
  vi.spyOn(commands, 'hydrateSkill').mockResolvedValue({ ...skill, token_estimate: 0, content: '', tools_yaml: null });
  useHomePreferences.setState(readHomePreferences(), true);
  useWorkbenchStore.setState({
    railView: 'home', bootstrapPhase: 'ready', cuemeshOnline: true, liveRosterRevision: cuemeshClient.getConnectionRevision(),
    activeThreadId: 'draft', activeAgentId: 'art', composerText: 'Existing note', newChatThreadId: 'draft',
    cuemeshAgents: [{ id: 'art', name: 'Artist' }, { id: 'other', name: 'Reviewer' }] as CueMeshAgentProfile[],
    threads: [{ id: 'draft', cuemeshSessionId: 'draft', isDraft: true, agentId: 'art',
      running: false, title: '', turns: [], updatedAt: '', eventCursor: -1 }],
    skills: [skill, { ...skill, id: 'builtin', source: 'built-in' }, { ...skill, id: 'tool', has_tools_yaml: true }],
    togglePendingSkill: vi.fn(original.togglePendingSkill), sendPrompt: vi.fn(), createNewThread: vi.fn(), selectThread: vi.fn(),
  });
});
afterEach(() => {
  act(() => { view?.unmount(); });
  useWorkbenchStore.setState(original, true);
  useEngineSelections.setState(originalEngines, true);
  useHomePreferences.setState(originalHome, true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('uses the existing dialog to pin and remove scoped IDs without fetching or selecting skills', () => {
  const dialog = h(HomePreferencesDialog, { close: vi.fn() });
  act(() => { view = create(dialog); });
  expect(view.root.findAllByProps({ value: 'builtin' })).toHaveLength(0);
  expect(pick({ value: 'tool' }).props.disabled).toBe(true);
  select('phase', 'modeling');
  select('choice', skill.id);
  click({ 'data-skill-add': 'shortcuts' });
  expect(pick({ 'data-skill-add': 'shortcuts' }).props.disabled).toBe(true);
  select('agent', 'other');
  select('host', 'maya');
  click({ 'data-skill-add': 'gallery' });
  const extra: SkillPin = { ...pin, host: 'maya', agentId: 'other', group: 'gallery' };
  expect(readHomePreferences()).toMatchObject({ skillPhase: 'modeling', skillPins: [pin, extra] });
  expect(data.get(storageKey)).not.toMatch(/SKILL\.md|Existing note|Do not paste|draft|Artist/);
  act(() => { useHomePreferences.setState(readHomePreferences(), true); view.update(h(HomeActions)); });
  expect(view.root.findAllByProps(gallery)).toHaveLength(0);
  expect(pick(pill).props.disabled).toBe(false);
  act(() => { view.update(dialog); useWorkbenchStore.setState({ skills: [] }); });
  const preset = view.root.findByType(StagePreset);
  expect(preset.props.disabled).toBe(false);
  expect(preset.props.status(skill.id)).toBe('missing');
  expect(preset.props.status('not-installed')).toBe('missing');
  click({ 'data-skill-remove': pinKey(extra) });
  expect(readHomePreferences().skillPins).toEqual([pin]);
  click({ 'data-home-reset': true });
  expect(readHomePreferences()).toMatchObject({ skillPhase: 'general', skillPins: [] });
  expect(commands.hydrateSkill).not.toHaveBeenCalled();
  expect(useWorkbenchStore.getState().togglePendingSkill).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

it('filters a long local catalog without changing the registered set or persisting search text', () => {
  const skills = [skill, ...Array.from({ length: 12 }, (_, i) => ({
    ...skill, id: 'tool-' + i, name: 'Tool ' + i, description: 'Review lighting',
  }))];
  useWorkbenchStore.setState({ skills });
  act(() => { view = create(h(HomePreferencesDialog, { close: vi.fn() })); });
  select('search', '$MESH');
  expect(pick({ 'data-skill-choice': true }).findAllByType('option')).toHaveLength(2);
  select('choice', skill.id);
  select('search', 'lighting');
  expect(pick({ 'data-skill-add': 'gallery' }).props.disabled).toBe(true);
  expect(pick({ 'data-skill-choice': true }).findAllByType('option')).toHaveLength(13);
  expect(useWorkbenchStore.getState().skills).toBe(skills);
  expect(data.has(storageKey)).toBe(false);
  expect(commands.hydrateSkill).not.toHaveBeenCalled();
});

it('keeps built-in cards and the $ picker, and stages one chip and one editable suggestion', async () => {
  showHome([pin, { ...pin, group: 'gallery' }]);
  const before = data.get(storageKey);
  click({ 'data-skill-all': true });
  click({ 'data-skill-all': true });
  expect(useWorkbenchStore.getState().composerText).toBe('Existing note $');
  expect(commands.hydrateSkill).not.toHaveBeenCalled();
  act(() => { useWorkbenchStore.getState().setComposerText('Existing note'); });
  click({ 'data-testid': 'home-inspiration' });
  expect(view.root.findAllByType('img')).toHaveLength(3);
  expect(view.root.findAllByProps({ 'data-home-workflow': 'topology' })).toHaveLength(1);
  await act(async () => { pick(gallery).props.onClick(); });
  expect(pick({ className: 'dcc-workflow-gallery' }).props.hidden).toBe(true);
  click(pill);
  const state = useWorkbenchStore.getState();
  expect(state.composerText).toMatch(/^Existing note\n请用所选技能[^\n]+$/);
  expect(state.composerText).not.toContain(skill.description);
  expect(state.draftsByThreadId.draft).toBe(state.composerText);
  expect(state.togglePendingSkill).toHaveBeenCalledExactlyOnceWith(skill.id);
  expect(state.pendingSkillIds).toEqual([skill.id]);
  expect(commands.hydrateSkill).toHaveBeenCalledExactlyOnceWith(skill.id);
  expect(state.sendPrompt).not.toHaveBeenCalled();
  expect(state.createNewThread).not.toHaveBeenCalled();
  expect(state.selectThread).not.toHaveBeenCalled();
  expect(data.get(storageKey)).toBe(before);
  expect(fetch).not.toHaveBeenCalled();
});

it('rechecks phase, visibility and removed preferences even for an old click handler', () => {
  showHome([pin, { ...pin, phase: 'rigging', group: 'gallery' }]);
  const old = pick(pill).props.onClick;
  select('phase', 'rigging');
  expect(view.root.findAllByProps(pill)).toHaveLength(0);
  expect(view.root.findAllByProps(gallery)).toHaveLength(1);
  act(() => { old(); });
  select('phase', 'modeling');
  act(() => { saveHomePreferences({ shortcuts: { ...originalHome.shortcuts, visible: false } }); old(); });
  act(() => { saveHomePreferences({ shortcuts: originalHome.shortcuts, skillPins: [] }); old(); });
  expect(useWorkbenchStore.getState().composerText).toBe('Existing note');
  expect(commands.hydrateSkill).not.toHaveBeenCalled();
});

it('preserves $ search when no rule matches and respects a text-only engine selection', () => {
  showHome([{ ...pin, host: 'maya' }]);
  expect(view.root.findAllByProps(pill)).toHaveLength(0);
  const all = pick({ 'data-skill-all': true }).props.onClick;
  act(() => { all(); });
  const state = useWorkbenchStore.getState();
  expect(state.composerText).toBe('Existing note $');
  const owner = engineOwner(state.threads[0], 'art', cuemeshClient.getConnectionRevision());
  act(() => {
    state.setComposerText('Text only');
    useEngineSelections.getState().select({
      owner, engine: 'codex', model: 'model', label: 'Model', revision: '1', fingerprint: '1',
      context: 'none', status: 'selected',
    });
    all();
  });
  expect(view.root.findAllByProps({ 'data-skill-all': true })).toHaveLength(0);
  expect(useWorkbenchStore.getState().composerText).toBe('Text only');
  expect(commands.hydrateSkill).not.toHaveBeenCalled();
});

it('uses the composer instance binding and rejects conflicting targets or catalog-only references', () => {
  const other = { ...instance, id: 'other', hostPid: 32, dccApp: 'blender' };
  useWorkbenchStore.setState({ instances: [instance, other] });
  showHome([{ ...pin, host: 'maya' }]);
  const toggle = useWorkbenchStore.getState().togglePendingDccRef;
  act(() => { toggle('dcc-target:maya'); });
  expect(view.root.findAllByProps(pill)).toHaveLength(0);
  act(() => { toggle('dcc-target:maya'); toggle(instance.id); });
  const stale = pick(pill).props.onClick;
  act(() => { toggle(other.id); stale(); });
  expect(view.root.findAllByProps(pill)).toHaveLength(0);
  act(() => { toggle(other.id); useWorkbenchStore.setState({ instances: [{ ...instance, launchId: 'next' }] }); stale(); });
  expect(view.root.findAllByProps(pill)).toHaveLength(0);
  expect(commands.hydrateSkill).not.toHaveBeenCalled();
});

it('ignores stale callbacks after a draft, connection, agent or registration changed', () => {
  showHome([pin]);
  const initial = useWorkbenchStore.getState();
  const stale = pick(pill).props.onClick;
  for (const patch of [
    { activeThreadId: 'another' }, { draftGeneration: initial.draftGeneration + 1 },
    { threads: [{ ...initial.threads[0], cuemeshSessionId: 'reused' }] },
    { threads: [{ ...initial.threads[0], running: true }] }, { activeAgentId: 'other' },
    { cuemeshOnline: false }, { liveRosterRevision: -1 }, { skills: [] },
    { cuemeshAgents: [{ ...initial.cuemeshAgents[0], enabled: false }] },
  ]) {
    act(() => { useWorkbenchStore.setState({ ...initial, ...patch }, true); stale(); });
    expect(useWorkbenchStore.getState().composerText).toBe('Existing note');
  }
  expect(initial.togglePendingSkill).not.toHaveBeenCalled();
  expect(commands.hydrateSkill).not.toHaveBeenCalled();
});

it('uses the explicit live instance for prompt pins and rejects a restart or a mismatched dock', () => {
  useWorkbenchStore.setState({ instances: [instance] });
  showHome([{ ...pin, host: 'maya' }]);
  expect(view.root.findAllByProps(pill)).toHaveLength(0);
  act(() => { useWorkbenchStore.getState().setActiveBoundDccId(instance.id); });
  const old = pick(pill).props.onClick;
  act(() => { useWorkbenchStore.setState({ instances: [{ ...instance, hostPid: 22 }] }); old(); });
  expect(view.root.findAllByProps(pill)).toHaveLength(0);
  window.location.search = '?surface=dcc-dock&dcc=blender&instanceId=selected';
  act(() => { useWorkbenchStore.setState({ instances: [instance] }); old(); });
  expect(view.root.findAllByProps(pill)).toHaveLength(0);
  window.location.search = '?surface=dcc-dock&dcc=maya&instanceId=selected';
  act(() => { useWorkbenchStore.getState().setActiveBoundDccId(null); });
  expect(view.root.findAllByProps(pill)).toHaveLength(1);
  act(() => { useWorkbenchStore.setState({ skills: [{ ...skill, has_tools_yaml: true }] }); old(); });
  expect(view.root.findAllByProps(pill)).toHaveLength(0);
  expect(commands.hydrateSkill).not.toHaveBeenCalled();
});

const selectedId = '8c781718-b088-41d5-8e7c-8ca63bc91660';
const remote = { skillPhase: 'modeling', skillPins: [pin] };
const localPin: SkillPin = { ...pin, skillId: 'legacy-secret', group: 'gallery' };

function connectFixture() {
  const base = 'http://127.0.0.1:4888';
  const state = {
    account: 'artist', rev: 0, home: remote as object | null, supported: true,
    guidance: undefined as object | undefined, guidanceDelay: undefined as Promise<void> | undefined,
    loaded: true, allow: true, conflict: false, delay: undefined as Promise<void> | undefined,
    beforeWrite: undefined as Promise<void> | undefined,
    writes: [] as { tag: string; body: unknown }[],
  };
  vi.spyOn(cuemeshClient, 'getBaseUrl').mockReturnValue(base);
  Object.assign(window.location, { origin: base });
  const http = vi.fn(async (url: string, init: RequestInit) => {
    if (!url.startsWith(base + '/api/v1/')) throw new Error('Wrong server');
    const path = url.slice(base.length + '/api/v1/'.length);
    if (path === 'accounts/me') return Response.json({ account_id: state.account });
    if (path === 'agents/other/skills' && init.method === 'GET') {
      return Response.json({
        agent_id: 'other', prompt_guidance: ['lighting-review'],
        skills: { status: 'supported', items: [{
          id: 'lighting-review', name: '灯光核对', description: '灯光检查',
          source: 'declared', drift: false, enabled: true, invocable: false,
        }] },
      });
    }
    if (path === 'agents/art/skills' && init.method === 'GET') {
      const result = state.guidance ?? { agent_id: 'art', skills: { status: 'supported', items: [] }, prompt_guidance: [] };
      await state.guidanceDelay;
      return Response.json(result);
    }
    if (path === 'settings/preferences') {
      if (init.method === 'PATCH') {
        const body = JSON.parse(String(init.body));
        const tag = new Headers(init.headers).get('If-Match');
        state.writes.push({ tag, body });
        await state.beforeWrite;
        if (state.conflict || tag !== '"' + state.rev + '"') return new Response(null, { status: 412 });
        state.home = body.assistant_home;
        state.rev++;
      }
      const response = Response.json({ theme: 'dark', ...(state.supported && { assistant_home: state.home }) },
        { headers: { ETag: '"' + state.rev + '"' } });
      await state.delay;
      return response;
    }
    if (path === 'dcc/instances') return Response.json({ instances: [{
      id: selectedId, app: 'maya', host_pid: instance.hostPid, instance_type: 'gui', access_mode: state.allow ? 'allow' : 'disabled',
    }] });
    if (path === 'dcc/instances/' + selectedId + '/skills' && init.method === 'GET') {
      return Response.json({ instance_id: selectedId, skills: [
        { name: 'turntable', loaded: state.loaded, status: state.loaded ? 'loaded' : 'discovered', available: true, tool_count: 2 },
        { name: 'blocked', loaded: true, status: 'loaded', available: false, tool_count: 1 },
        { name: 'seen', loaded: false, status: 'discovered', available: true, tool_count: 0 },
      ] });
    }
    throw new Error('Unexpected route');
  });
  vi.stubGlobal('fetch', http);
  return { state, http };
}

const mountSettings = () => act(async () => { view = create(h(HomePreferencesDialog, { close: vi.fn() })); });

it('configures a different enabled agent without changing the current conversation', async () => {
  const { state, http } = connectFixture();
  state.home = null;
  useWorkbenchStore.setState({ skills: [] });
  await mountSettings();
  expect(view.root.findAllByProps({ 'data-skill-choice': true })).toHaveLength(0);
  await act(async () => {
    pick({ 'data-skill-agent': true }).props.onChange({ currentTarget: { value: 'other' } });
  });
  expect(http.mock.calls.some(([url]) => url.endsWith('/agents/other/skills'))).toBe(true);
  expect(pick({ value: 'lighting-review' }).props.disabled).toBe(false);
  select('choice', 'lighting-review');
  await act(async () => { pick({ 'data-skill-add': 'gallery' }).props.onClick(); });
  expect(state.home).toMatchObject({ skillPins: [{ skillId: 'lighting-review', agentId: 'other', group: 'gallery' }] });
  expect(useWorkbenchStore.getState()).toMatchObject({ activeAgentId: 'art', activeThreadId: 'draft', composerText: 'Existing note' });
});

it('lets a new team member preview and apply a preset to an empty catalog without invoking a skill', async () => {
  const { state } = connectFixture();
  state.home = null;
  useWorkbenchStore.setState({ skills: [] });
  await mountSettings();
  const text = JSON.stringify({
    format: 'dcc-buddy/skill-shortcuts/v1', host: 'maya', phase: 'modeling',
    items: [{ skillId: 'mesh-review', group: 'gallery' }],
  });
  const editor = view.root.findByType(StagePreset);
  act(() => { editor.findByType('textarea').props.onChange({ currentTarget: { value: text } }); });
  expect(view.root.findAllByProps({ 'data-apply-preset': true })).toHaveLength(0);
  select('host', 'maya');
  await act(async () => { pick({ 'data-skill-phase': true }).props.onChange({ currentTarget: { value: 'modeling' } }); });
  expect(JSON.stringify(view.toJSON())).toContain('待当前环境确认');
  expect(useHomePreferences.getState().skillPins).toHaveLength(0);
  await act(async () => { pick({ 'data-apply-preset': true }).props.onClick(); });
  expect(state.home).toEqual({ skillPhase: 'modeling', skillPins: [{ ...pin, host: 'maya', group: 'gallery' }] });
  expect(commands.hydrateSkill).not.toHaveBeenCalled();
  expect(useWorkbenchStore.getState().togglePendingSkill).not.toHaveBeenCalled();
  expect(useWorkbenchStore.getState().sendPrompt).not.toHaveBeenCalled();
});
const focusWindow = () => act(async () => { window.dispatchEvent(new Event('focus')); });

it('hydrates only assistant_home and serializes explicit edits with the preceding strong ETag', async () => {
  saveHomePreferences({ skillPhase: 'fx', skillPins: [localPin] });
  const { state, http } = connectFixture();
  await mountSettings();
  expect(useHomePreferences.getState()).toMatchObject(remote);
  expect(state.writes).toEqual([]);
  act(() => { saveHomePreferences({ snow: 'off' }); });
  expect(readHomePreferences()).toMatchObject({ skillPhase: 'fx', skillPins: [localPin], snow: 'off' });
  expect(state.writes).toEqual([]);
  let release: () => void;
  state.beforeWrite = new Promise<void>(resolve => { release = resolve; });
  await act(async () => { saveHomePreferences({ skillPhase: 'review' }); });
  await act(async () => { pick({ 'data-skill-remove': pinKey(pin) }).props.onClick(); });
  expect(state.writes).toHaveLength(1);
  await act(async () => { release(); });
  expect(state.writes).toEqual([
    { tag: '"0"', body: { assistant_home: { skillPhase: 'review', skillPins: [pin] } } },
    { tag: '"1"', body: { assistant_home: { skillPhase: 'review', skillPins: [] } } },
  ]);
  expect(http.mock.calls.every(([url]) => /\/(accounts\/me|settings\/preferences|agents\/art\/skills)$/.test(url))).toBe(true);
  expect(readHomePreferences().skillPins).toEqual([localPin]);
});

it('keeps an unsupported server local and never migrates old local data to a different account', async () => {
  const { state } = connectFixture();
  state.supported = false;
  await mountSettings();
  act(() => { saveHomePreferences({ skillPhase: 'fx', skillPins: [localPin] }); });
  expect(readHomePreferences().skillPins).toEqual([localPin]);
  const old = pick({ 'data-skill-phase': true }).props.onChange;
  state.account = 'other';
  state.supported = true;
  state.home = null;
  await focusWindow();
  expect(useHomePreferences.getState()).toMatchObject({ skillPhase: 'general', skillPins: [] });
  await act(async () => { old({ currentTarget: { value: 'rigging' } }); });
  expect(state.writes).toEqual([]);
  await act(async () => { saveHomePreferences({ skillPhase: 'animation' }); });
  expect(state.writes).toEqual([{ tag: '"0"', body: { assistant_home: { skillPhase: 'animation', skillPins: [] } } }]);
});

it('refetches on 412 without replaying the stale edit, then saves using the new version', async () => {
  const { state } = connectFixture();
  await mountSettings();
  state.rev = 6;
  state.home = { skillPhase: 'publish', skillPins: [] };
  await act(async () => { saveHomePreferences({ skillPhase: 'review' }); });
  expect(state.writes).toHaveLength(1);
  expect(useHomePreferences.getState()).toMatchObject(state.home);
  expect(view.root.findAllByProps({ 'data-skill-sync': 'conflict' })).toHaveLength(1);
  await act(async () => { saveHomePreferences({ skillPhase: 'fx' }); });
  expect(state.writes[1].tag).toBe('"6"');
  expect(state.home).toEqual({ skillPhase: 'fx', skillPins: [] });
});

it('checks the current principal before writing even when a cookie changes at the same URL', async () => {
  const { state } = connectFixture();
  await mountSettings();
  state.account = 'next';
  state.home = null;
  await act(async () => { saveHomePreferences({ skillPhase: 'review' }); });
  expect(state.writes).toEqual([]);
  expect(useHomePreferences.getState().skillPins).toEqual([]);
});

it('drops late account reads on reconnect without publishing a pre-hydration edit', async () => {
  const { state } = connectFixture();
  let revision = cuemeshClient.getConnectionRevision();
  vi.spyOn(cuemeshClient, 'getConnectionRevision').mockImplementation(() => revision);
  let release: () => void;
  state.delay = new Promise<void>(resolve => { release = resolve; });
  await mountSettings();
  act(() => { saveHomePreferences({ skillPhase: 'review' }); });
  state.home = { skillPhase: 'concept', skillPins: [] };
  state.delay = undefined;
  state.account = 'second';
  await act(async () => { useWorkbenchStore.setState({ liveRosterRevision: ++revision }); });
  await act(async () => { release(); });
  expect(useHomePreferences.getState()).toMatchObject(state.home);
  expect(state.writes).toEqual([]);
});

it('pins an authenticated gateway-only skill for a linked panel and rechecks load state at click time', async () => {
  const { state, http } = connectFixture();
  window.location.search = '?surface=auroraview&workbench=personal&dcc=maya&instanceId=' + selectedId + '&dccPid=17';
  useWorkbenchStore.setState({ instances: [{ ...instance, id: selectedId }], skills: [] });
  state.home = { skillPhase: 'modeling', skillPins: [] };
  await mountSettings();
  expect(pick({ value: 'turntable' }).props.disabled).toBe(false);
  expect(pick({ value: 'blocked' }).props.disabled).toBe(true);
  expect(pick({ value: 'seen' }).props.disabled).toBe(true);
  expect(commands.hydrateSkill).not.toHaveBeenCalled();
  select('choice', 'turntable');
  await act(async () => { pick({ 'data-skill-add': 'gallery' }).props.onClick(); });
  expect(state.home).toEqual({ skillPhase: 'modeling', skillPins: [
    { skillId: 'turntable', host: 'maya', phase: 'modeling', agentId: 'art', group: 'gallery' },
  ] });
  expect(useWorkbenchStore.getState().skills).toEqual([]);
  await act(async () => { view.update(h(HomeActions)); });
  const card = { 'data-home-workflow': 'skill:turntable' };
  state.loaded = false;
  await act(async () => { pick(card).props.onClick(); });
  expect(view.root.findAllByProps(card)).toHaveLength(0);
  expect(useWorkbenchStore.getState().pendingSkillIds).toEqual([]);
  expect(commands.hydrateSkill).not.toHaveBeenCalled();
  state.loaded = true;
  await focusWindow();
  await act(async () => { pick(card).props.onClick(); });
  expect(useWorkbenchStore.getState().pendingSkillIds).toEqual(['turntable']);
  expect(useWorkbenchStore.getState().togglePendingSkill).toHaveBeenCalledExactlyOnceWith('turntable', 'instance');
  expect(commands.hydrateSkill).not.toHaveBeenCalled();
  expect(useWorkbenchStore.getState().composerText).toContain('Existing note');
  expect(useWorkbenchStore.getState().sendPrompt).not.toHaveBeenCalled();
  expect(http.mock.calls.every(([url, init]) => init.method === 'GET' ||
    (init.method === 'PATCH' && url.endsWith('/settings/preferences')))).toBe(true);
});

it('does not use seeded loadedSkills, a mismatched PID or an unbound running instance for tool pins', async () => {
  const { state, http } = connectFixture();
  const live = { ...instance, id: selectedId, loadedSkills: ['turntable'] };
  useWorkbenchStore.setState({ instances: [live], skills: [{ ...skill, id: 'turntable', has_tools_yaml: true }] });
  state.home = { skillPhase: 'modeling', skillPins: [{ ...pin, host: 'maya', skillId: 'turntable' }] };
  await act(async () => { view = create(h(HomeActions)); });
  expect(http.mock.calls.some(([url]) => url.includes('/dcc/'))).toBe(false);
  expect(view.root.findAllByProps(pill)).toHaveLength(0);
  await act(async () => { useWorkbenchStore.getState().setActiveBoundDccId(live.id); });
  const stale = pick(pill).props.onClick;
  await act(async () => {
    stale();
    useWorkbenchStore.setState({ instances: [{ ...live, hostPid: 22 }] });
  });
  expect(view.root.findAllByProps(pill)).toHaveLength(0);
  await act(async () => { useWorkbenchStore.getState().setActiveBoundDccId(live.id); });
  expect(view.root.findAllByProps(pill)).toHaveLength(0);
  expect(commands.hydrateSkill).not.toHaveBeenCalled();
  expect(state.writes).toEqual([]);
});

it('finishes the last explicit edit after closing preferences without persisting it to legacy storage', async () => {
  const { state } = connectFixture();
  await mountSettings();
  let release: () => void;
  state.beforeWrite = new Promise<void>(resolve => { release = resolve; });
  await act(async () => {
    saveHomePreferences({ skillPhase: 'fx' });
    view.unmount();
  });
  expect(state.writes).toHaveLength(1);
  await act(async () => { release(); });
  expect(state.home).toEqual({ skillPhase: 'fx', skillPins: [pin] });
  expect(readHomePreferences().skillPins).toEqual([]);
  expect(useHomePreferences.getState().skillPins).toEqual([]);
});

it('does not transfer a queued write or a stale response across a connection revision', async () => {
  const { state } = connectFixture();
  let revision = cuemeshClient.getConnectionRevision();
  vi.spyOn(cuemeshClient, 'getConnectionRevision').mockImplementation(() => revision);
  await mountSettings();
  let release: () => void;
  state.beforeWrite = new Promise<void>(resolve => { release = resolve; });
  await act(async () => { saveHomePreferences({ skillPhase: 'review' }); });
  act(() => { saveHomePreferences({ skillPhase: 'publish' }); });
  state.account = 'next';
  state.home = null;
  await act(async () => { useWorkbenchStore.setState({ liveRosterRevision: ++revision }); });
  await act(async () => { release(); });
  expect(state.writes).toHaveLength(1);
  expect(useHomePreferences.getState()).toMatchObject({ skillPhase: 'general', skillPins: [] });
});

it('filters the exact disabled agent independently from other enabled agents', async () => {
  const { state } = connectFixture();
  await mountSettings();
  const agents = useWorkbenchStore.getState().cuemeshAgents;
  act(() => { useWorkbenchStore.setState({ cuemeshAgents: [{ ...agents[0], can_chat: false }, agents[1]] }); });
  expect(pick({ 'data-skill-choice': true }).findByProps({ value: skill.id }).props.disabled).toBe(true);
  select('agent', 'other');
  expect(pick({ 'data-skill-choice': true }).findByProps({ value: skill.id }).props.disabled).toBe(false);
  expect(state.writes).toEqual([]);
});

function agentDirectory(placement: 'gallery' | 'shortcuts' = 'gallery') {
  return {
    agent_id: 'art', prompt_guidance: [skill.id],
    skills: { status: 'supported', items: [{
      id: skill.id, name: '网格体检', description: '标记非流形边与开放边界', source: 'declared',
      drift: false, enabled: true, invocable: false, content: 'No instructions in the editor',
    }] },
    home_shortcuts: [
      { skillId: skill.id, host: 'desktop', phase: 'modeling', group: placement },
      { skillId: skill.id, host: 'maya', phase: 'review', group: 'shortcuts' },
    ],
  };
}

it('shows an automatic gallery card, checks its agent directory once again and adds only a scoped guidance chip', async () => {
  const { state, http } = connectFixture();
  state.home = { skillPhase: 'modeling', skillPins: [] };
  state.guidance = agentDirectory();
  await act(async () => { view = create(h(HomeActions)); });
  const reads = () => http.mock.calls.filter(([url]) => url.endsWith('/agents/art/skills'));
  expect(reads()).toHaveLength(1);
  expect(useHomePreferences.getState().skillPins).toEqual([]);
  expect(view.root.findAllByProps(gallery)).toHaveLength(1);
  click({ 'data-testid': 'home-inspiration' });
  expect(pick(gallery).props.title).toBe('网格体检');
  expect(JSON.stringify(view.toJSON())).not.toContain('No instructions');
  expect(pick(gallery).findAllByType('span').some(node => node.children.includes('标记非流形边与开放边界'))).toBe(true);
  expect(useWorkbenchStore.getState().togglePendingSkill).not.toHaveBeenCalled();
  await act(async () => { pick(gallery).props.onClick(); });
  expect(reads()).toHaveLength(2);
  const current = useWorkbenchStore.getState();
  expect(current.togglePendingSkill).toHaveBeenCalledExactlyOnceWith(skill.id, 'guidance');
  expect(current.pendingScopedSkills).toMatchObject([{ id: skill.id, agentId: 'art', kind: 'guidance' }]);
  expect(current.composerText).toBe('Existing note\n请用所选技能帮我规划下一步。');
  expect(current.sendPrompt).not.toHaveBeenCalled();
  expect(commands.hydrateSkill).not.toHaveBeenCalled();
  expect(http.mock.calls.every(([url, init]) => init.method === 'GET' &&
    /\/(accounts\/me|settings\/preferences|agents\/art\/skills)$/.test(url))).toBe(true);
  expect(state.writes).toHaveLength(0);
});

it('switches phases on the actual host, uses the real pill label and respects hidden groups', async () => {
  const { state } = connectFixture();
  state.home = null;
  state.guidance = agentDirectory();
  useWorkbenchStore.setState({ instances: [{ ...instance, id: selectedId }], skills: [] });
  useWorkbenchStore.getState().setActiveBoundDccId(selectedId);
  await act(async () => { view = create(h(HomeActions)); });
  expect(view.root.findAllByProps(pill)).toHaveLength(0);
  const phase = pick({ 'data-skill-phase': true });
  expect(phase.findAllByType('option').map(item => item.props.value)).toEqual(['general', 'review']);
  await act(async () => { phase.props.onChange({ currentTarget: { value: 'review' } }); });
  expect(pick(pill).findByProps({ className: 'av-agent-suggestion-label' }).children).toEqual(['网格体检']);
  expect(pick(pill).props.title).toBe('标记非流形边与开放边界');
  const stale = pick(pill).props.onClick;
  act(() => { saveHomePreferences({ shortcuts: { ...originalHome.shortcuts, visible: false } }); });
  expect(view.root.findAllByProps(pill)).toHaveLength(0);
  await act(async () => { stale(); });
  expect(useWorkbenchStore.getState().togglePendingSkill).not.toHaveBeenCalled();
  expect(state.writes).toHaveLength(1);
  expect(state.home).toEqual({ skillPhase: 'review', skillPins: [] });
});

it('does not fall back to a local namesake when a guidance shortcut is revoked after display', async () => {
  const { state } = connectFixture();
  state.home = { skillPhase: 'modeling', skillPins: [] };
  const response = agentDirectory('shortcuts');
  state.guidance = response;
  await act(async () => { view = create(h(HomeActions)); });
  response.skills.items[0].enabled = false;
  await act(async () => { pick(pill).props.onClick(); });
  expect(view.root.findAllByProps(pill)).toHaveLength(0);
  expect(useWorkbenchStore.getState().togglePendingSkill).not.toHaveBeenCalled();
  expect(useWorkbenchStore.getState().composerText).toBe('Existing note');
  expect(commands.hydrateSkill).not.toHaveBeenCalled();
});

it('discards a guidance click if the current agent changes while the second GET is outstanding', async () => {
  const { state } = connectFixture();
  state.home = { skillPhase: 'modeling', skillPins: [] };
  state.guidance = agentDirectory('shortcuts');
  await act(async () => { view = create(h(HomeActions)); });
  let release: () => void;
  state.guidanceDelay = new Promise<void>(resolve => { release = resolve; });
  await act(async () => { pick(pill).props.onClick(); });
  expect(useWorkbenchStore.getState().togglePendingSkill).not.toHaveBeenCalled();
  await act(async () => { useWorkbenchStore.setState({ activeAgentId: 'other' }); release(); });
  expect(useWorkbenchStore.getState().togglePendingSkill).not.toHaveBeenCalled();
  expect(useWorkbenchStore.getState().composerText).toBe('Existing note');
  expect(commands.hydrateSkill).not.toHaveBeenCalled();
});
