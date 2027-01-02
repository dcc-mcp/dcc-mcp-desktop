import { act, createElement as h } from 'react';
import { create } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import en from '../../locales/en-US.json';
import { cuemeshClient } from '../../api/cuemeshClient';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import { HomeActions } from './HomeActions';
import { homeDraftKey } from './homeSuggestions';
import HomePreferencesDialog from './HomePreferencesDialog';
import { ComposerSnow } from './ComposerSnow';
import {
  changeHomeItem, readHomePreferences, resetHomePreferences, saveHomePreferences, useHomePreferences,
  visibleItems, workflowIds,
} from './homePreferences';

it('asks for a scene only when the editor and Desktop are both unbound', () => {
  expect(homeDraftKey('inspect',null)).toBe('homeIdeas.inspectDraft');
  expect(homeDraftKey('inspect','3afabc19-ac34-418b-8b24-d57b211d3caf')).toBe('homeIdeas.inspectBoundDraft');
  const origin = 'http://127.0.0.1:49411';
  const search = '?workbench=personal&surface=auroraview&dcc=maya&instanceId=3afabc19-ac34-418b-8b24-d57b211d3caf&dccPid=18436';
  vi.stubGlobal('window', { location: {origin, search} });
  try {
    expect(homeDraftKey('inspect', null)).toBe('homeIdeas.inspectBoundDraft');
    expect(homeDraftKey('plan', null)).toBe('homeIdeas.planDraft');
  } finally {
    vi.unstubAllGlobals();
  }
});

vi.mock('react-i18next', async original => ({
  ...await original<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string) => {
    const [group, name] = key.split('.');
    return en[group]?.[name] ?? key;
  } }),
}));

const initial = useWorkbenchStore.getState();
const initialHome = useHomePreferences.getState();
let view: ReturnType<typeof create>;
const data = new Map<string, string>();
const match = (props: Record<string, unknown>) => view.root.findAllByProps(props);
const click = (props: Record<string, unknown>) => act(() => view.root.findByProps(props).props.onClick());
const change = (props: Record<string, unknown>) => act(() => view.root.findByProps(props).props.onChange());
const storageKey = 'dcc-buddy.home.v1';

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  data.clear();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
  });
  vi.stubGlobal('window', new EventTarget());
  useHomePreferences.setState(readHomePreferences(), true);
  useWorkbenchStore.setState({
    railView: 'home', newChatThreadId: 'draft', activeThreadId: 'draft', composerText: 'Keep this note',
    sendPrompt: vi.fn(), selectThread: vi.fn(), createNewThread: vi.fn(),
    threads: [{
      id: 'draft', cuemeshSessionId: 'draft', agentId: 'lead', title: 'Test', running: false,
      eventCursor: -1, updatedAt: '', turns: [],
    }],
  });
});

afterEach(() => {
  act(() => { view?.unmount(); });
  useWorkbenchStore.setState(initial, true);
  useHomePreferences.setState(initialHome, true);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('replaces the text with the chosen preset and never sends, navigates or creates sessions', () => {
  const focus = vi.fn();
  useWorkbenchStore.setState({ pendingSkillIds: ['attached-skill'], quotedSelection: 'Keep the selection' });
  vi.stubGlobal('document', { querySelector: () => ({ focus }) });
  act(() => { view = create(h(HomeActions)); });
  const inspiration = { 'data-testid': 'home-inspiration' };
  const gallery = () => view.root.findByProps({ className: 'dcc-workflow-gallery' });
  expect(gallery().props.hidden).toBe(true);
  expect(view.root.findByProps(inspiration).props['aria-controls']).toBe(gallery().props.id);
  click(inspiration);
  expect(gallery().props.hidden).toBe(false);
  expect(view.root.findByProps(inspiration).props['aria-expanded']).toBe(true);
  expect(view.root.findAllByType('img').map(node => node.props)).toMatchObject(workflowIds.map(id => ({
    src: '/workflows/' + id + '.svg', width: 256, height: 112, loading: 'lazy', alt: '',
  })));
  const inspect = { 'data-home-shortcut': 'inspect' };
  click(inspect);
  click(inspect);
  expect(useWorkbenchStore.getState().composerText).toBe(en.homeIdeas.inspectDraft);
  for (const id of workflowIds) {
    click(inspiration);
    click({ 'data-home-workflow': id });
    expect(gallery().props.hidden).toBe(true);
    expect(useWorkbenchStore.getState().composerText).toBe(en.chatLayout[id + 'Draft']);
  }
  expect(focus).toHaveBeenCalledTimes(5);
  const state = useWorkbenchStore.getState();
  expect(state.pendingSkillIds).toEqual(['attached-skill']);
  expect(state.quotedSelection).toBe('Keep the selection');
  expect(state.sendPrompt).not.toHaveBeenCalled();
  expect(state.selectThread).not.toHaveBeenCalled();
  expect(state.createNewThread).not.toHaveBeenCalled();
  expect(data.has(storageKey)).toBe(false);
  const stale = view.root.findByProps(inspect).props.onClick;
  act(() => { useWorkbenchStore.setState({ activeThreadId: 'other', composerText: 'Other draft' }); });
  act(() => { stale(); });
  expect(useWorkbenchStore.getState().composerText).toBe('Other draft');
});

it.each(['generation', 'agent', 'project', 'target', 'capability', 'connection'] as const)('rejects a home prompt card after its %s changes', kind => {
  const connection = vi.spyOn(cuemeshClient, 'getConnectionRevision').mockReturnValue(1);
  try {
    if (kind === 'capability') useWorkbenchStore.setState({ activeBoundDccId: 'selected', instances: [{
      id: 'selected', name: 'Host', dccApp: 'maya', online: true, launchId: 'first', hostPid: 17,
      version: '', scene: '', protocol: 'mcp', port: '0', nodes: [], loadedSkills: [],
    }] });
    act(() => { view = create(h(HomeActions)); });
    const stale = view.root.findByProps({ 'data-home-shortcut': 'inspect' }).props.onClick;
    act(() => {
      if (kind === 'generation') useWorkbenchStore.setState(state => ({ draftGeneration: state.draftGeneration + 1 }));
      if (kind === 'agent') useWorkbenchStore.setState({ activeAgentId: 'another-agent' });
      if (kind === 'project') useWorkbenchStore.setState({ draftProjectDir: '/another-project' });
      if (kind === 'target') useWorkbenchStore.setState({ activeBoundDccId: 'another-instance' });
      if (kind === 'capability') useWorkbenchStore.setState(state => ({ instances: state.instances.map(row => ({ ...row, online: false })) }));
      if (kind === 'connection') connection.mockReturnValue(2);
    });
    act(() => stale());
    expect(useWorkbenchStore.getState().composerText).toBe('Keep this note');
    expect(useWorkbenchStore.getState().sendPrompt).not.toHaveBeenCalled();
  } finally { connection.mockRestore(); }
});

it('reserves the thumbnail frame on a failed asset and retains functional text actions', () => {
  act(() => { view = create(h(HomeActions)); });
  act(() => view.root.findAllByType('img')[0].props.onError());
  expect(match({ className: 'dcc-workflow-preview' })).toHaveLength(3);
  expect(view.root.findAllByType('img')).toHaveLength(2);
  click({ 'data-home-workflow': 'turnaround' });
  expect(useWorkbenchStore.getState().composerText).toContain(en.chatLayout.turnaroundDraft);
  act(() => { saveHomePreferences({ gallery: { visible: false, hidden: [], order: [] } }); });
  expect(view.root.findAllByType('img')).toHaveLength(0);
  click({ 'data-home-shortcut': 'reference' });
  expect(useWorkbenchStore.getState().composerText).toContain(en.chatLayout.referenceDraft);
});

it('closes preferences on Escape from a child and preserves an active composition', () => {
  const close = vi.fn();
  act(() => { view = create(h(HomePreferencesDialog, { close })); });
  const escape = { key: 'Escape', nativeEvent: { isComposing: true }, preventDefault: vi.fn(), stopPropagation: vi.fn() };
  const dialog = view.root.findByType('dialog');
  act(() => dialog.props.onKeyDown(escape));
  expect(close).not.toHaveBeenCalled();
  escape.nativeEvent.isComposing = false;
  act(() => dialog.props.onKeyDown(escape));
  expect(close).toHaveBeenCalledOnce();
  expect(escape.stopPropagation).toHaveBeenCalledOnce();
  expect(escape.preventDefault).toHaveBeenCalledOnce();
});

it('previews both festivals without changing the clock or persisting a forced date', () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2027, 5, 11));
  act(() => { view = create(h(HomePreferencesDialog, { close: vi.fn() })); });
  const saved = data.get(storageKey);
  for (const scene of ['winter', 'lunar']) {
    click({ 'data-season-preview': scene });
    expect(match({ 'data-scene': scene })).toHaveLength(1);
    expect(match({ 'data-season': scene })).toHaveLength(1);
    expect(data.get(storageKey)).toBe(saved);
  }
  click({ 'data-season-preview': 'today' });
  expect(match({ 'data-background': true })).toHaveLength(0);
  click({ 'data-snow-mode': 'off' });
  expect(match({ 'data-season-preview': 'today' })).toHaveLength(0);
  expect(new Date().getMonth()).toBe(5);
});

it('persists ordering, per-item visibility, pinning, both group switches and snow, with a full reset', () => {
  const close = vi.fn();
  const dialog = { showModal: vi.fn(), close: vi.fn() };
  act(() => {
    view = create(h(HomePreferencesDialog, { close }), {
      createNodeMock: (node: {type: string}) => node.type === 'dialog' ? dialog : null,
    });
  });
  expect(dialog.showModal).toHaveBeenCalledOnce();
  expect(useWorkbenchStore.getState().overlayOcclusionCount).toBe(1);
  change({ 'data-home-item': 'review' });
  change({ 'data-home-item': 'plan' });
  click({ 'data-move': 'earlier', 'data-item': 'inspect' });
  click({ 'data-move': 'later', 'data-item': 'reference' });
  click({ 'data-move': 'pin', 'data-item': 'topology' });
  change({ 'data-home-item': 'materials' });
  click({ 'data-snow-mode': 'festive' });
  const saved = readHomePreferences();
  expect(saved.snow).toBe('festive');
  expect(saved.shortcuts.order).toEqual(['inspect', 'plan', 'reference', 'review']);
  expect(visibleItems(saved.shortcuts)).toEqual(['inspect', 'reference', 'review']);
  expect(visibleItems(saved.gallery)).toEqual(['topology', 'turnaround']);
  for (const group of ['shortcuts', 'gallery'] as const) {
    change({ 'data-home-group': group });
    expect(visibleItems(readHomePreferences()[group])).toEqual([]);
  }
  act(() => { useHomePreferences.setState(readHomePreferences(), true); });
  act(() => { view.update(h(HomeActions)); });
  expect(view.toJSON()).toBeNull();
  expect(dialog.close).toHaveBeenCalledOnce();
  expect(useWorkbenchStore.getState().overlayOcclusionCount).toBe(0);
  act(() => { view.update(h(HomePreferencesDialog, { close })); });
  click({ 'data-home-reset': true });
  expect(readHomePreferences()).toEqual(initialHome);
  click({ 'data-home-done': true });
  expect(close).toHaveBeenCalledOnce();
  expect(useWorkbenchStore.getState().composerText).toBe('Keep this note');
});

it('accepts only known unique IDs, tolerates damaged local storage and migrates disabled snow', () => {
  data.set('dcc-buddy.composer.snow', 'off');
  for (const raw of ['{', 'null', ' '.repeat(4100)]) {
    data.set(storageKey, raw);
    expect(readHomePreferences().snow).toBe('off');
  }
  data.set(storageKey, JSON.stringify({
    shortcuts: { visible: 42, order: ['bad', 'review', 'review'], hidden: ['plan', 'bad'] },
    gallery: { order: 'bad', hidden: [] }, snow: 'invalid',
  }));
  const saved = readHomePreferences();
  expect(saved.shortcuts).toEqual({ visible: true, order: ['review', 'reference', 'inspect', 'plan'], hidden: ['plan'] });
  expect(saved.gallery).toEqual(initialHome.gallery);
  expect(saved.snow).toBe('off');
  vi.stubGlobal('localStorage', { setItem() { throw new Error('private'); } });
  resetHomePreferences();
  changeHomeItem('gallery', 'inspect', 'toggle');
  changeHomeItem('shortcuts', 'reference', 'earlier');
  changeHomeItem('gallery', 'topology', 'later');
  expect(useHomePreferences.getState()).toEqual(initialHome);
});

it('respects live reduced motion, the season, Off, typing and the active task gate', () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 25));
  const query = Object.assign(new EventTarget(), { matches: false });
  Object.assign(window, { matchMedia: () => query });
  const snow = () => match({ 'data-background': true });
  act(() => { view = create(h(ComposerSnow, { empty: true, background: true })); });
  expect(view.root.findAllByType('i')).toHaveLength(12);
  act(() => { saveHomePreferences({ snow: 'festive' }); });
  expect(view.root.findAllByType('i')).toHaveLength(24);
  act(() => { query.matches = true; query.dispatchEvent(new Event('change')); });
  expect(snow()).toHaveLength(0);
  act(() => { query.matches = false; query.dispatchEvent(new Event('change')); });
  expect(snow()).toHaveLength(1);
  act(() => { view.update(h(ComposerSnow, { empty: false, background: true })); });
  expect(snow()).toHaveLength(0);
  act(() => { saveHomePreferences({ snow: 'off' }); view.update(h(ComposerSnow, { empty: true })); });
  expect(view.toJSON()).toBeNull();
  act(() => { saveHomePreferences({ snow: 'subtle' }); });
  expect(match({ 'data-snow': 'subtle' })).toHaveLength(1);
  vi.setSystemTime(new Date(2027, 0, 3));
  act(() => { window.dispatchEvent(new Event('focus')); });
  expect(view.toJSON()).toBeNull();
});
