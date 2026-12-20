import { act, createElement as h, type ComponentType } from 'react';
import { create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cuemeshClient } from '../../api/cuemeshClient';
import { useGatewayStore } from '../../stores/useGatewayStore';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import type { WorkspaceFileItem } from '../../types/workbench';
import { WorkspaceFilePickerModal } from './WorkspaceFilePickerModal';
import { WorkspaceLauncher } from './WorkspaceLauncher';
import { HybridComposer } from './HybridComposer';
import { RightMultiTabPane } from './RightMultiTabPane';

vi.mock('react-i18next', async load => ({
  ...await load<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string, args?: { name?: string }) => args?.name ? key + ':' + args.name : key }),
}));

const initial = useWorkbenchStore.getState();
const gateway = useGatewayStore.getState();
const scene = { name: 'Courtyard', path: '/scene/Courtyard', type: 'mesh', uri: 'dcc://scene/Courtyard' };
function file(name: string, source: WorkspaceFileItem['source'] = 'workspace'): WorkspaceFileItem {
  return { path: '/workspace/' + name, relativePath: name, name, ext: name.slice(name.lastIndexOf('.')),
    sizeBytes: 512, updatedAt: '', source, language: 'text' };
}
const files = [file('scene.py'), file('scene_export.py'), file('courtyard.usda', 'dcc_output')];
const dialog = { showModal: vi.fn(), close: vi.fn() };
const scroll = vi.fn();
const focus = vi.fn();
let view: ReturnType<typeof create>;
const find = (props: Record<string, unknown>) => view.root.findByProps(props).props;
const input = () => find({ role: 'combobox' });
const results = (role: string) => view.root.findAllByProps({ role });
const inlineOptions = () => view.root.findByProps({ 'data-testid': 'composer-inline-menu' }).findAllByType('button');
const active = (role: string) => results(role).find(row => row.props['aria-selected'])?.props;
const editor = () => view.root.findByType('textarea').props;
const change = (value: string, field = input()) => act(() => { field.onChange({ currentTarget: { value }, target: { value } }); });
function press(key: string, options = {}, field = input()) {
  const event = { key, nativeEvent: {}, preventDefault: vi.fn(), stopPropagation: vi.fn(), ...options };
  act(() => { field.onKeyDown(event); });
  return event;
}
function mount(component: ComponentType) {
  act(() => {
    view = create(h(component), {
      createNodeMock: node => node.type === 'dialog' ? dialog : {
        scrollIntoView: scroll, focus, style: {}, scrollHeight: 20, getBoundingClientRect: () => ({ width: 500 }),
      },
    });
  });
}
const advance = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', Object.assign(new EventTarget(), {
    setTimeout, clearTimeout, setInterval, clearInterval, innerWidth: 1080, innerHeight: 720,
    requestAnimationFrame: vi.fn(), cancelAnimationFrame: vi.fn(),
  }));
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() });
  useWorkbenchStore.setState({
    filePickerOpen: true, workspaceFiles: files, sceneOutlinerObjects: [scene], sceneOutlinerDcc: 'blender',
    activeThreadId: 'current', composerText: '', pendingFiles: [], loadedFiles: {},
    openFileInRightPane: vi.fn(), openBrowserTab: vi.fn(), triggerDccDeepLink: vi.fn(),
    setRailView: vi.fn(), openCodeReviewDiffTab: vi.fn(),
  });
});
afterEach(() => {
  act(() => { view?.unmount(); });
  useWorkbenchStore.setState(initial, true);
  useGatewayStore.setState(gateway, true);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe('workspace file picker', () => {
  it('opens once, hides stale rows during debounce and discards an out-of-order reply', async () => {
    let resolveOld: (items: WorkspaceFileItem[]) => void;
    const search = vi.spyOn(cuemeshClient, 'searchWorkspaceFiles')
      .mockResolvedValueOnce(files)
      .mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve; }))
      .mockResolvedValueOnce([files[2]]);
    initial.setFilePickerOpen(true);
    mount(WorkspaceFilePickerModal);
    await advance();
    expect(search).toHaveBeenCalledTimes(1);
    expect(dialog.showModal).toHaveBeenCalledOnce();
    expect(input()['aria-activedescendant']).toBe(active('row').id);
    press('ArrowUp');
    expect(input()['aria-activedescendant']).toBe(results('row')[2].props.id);
    change('sc');
    expect(results('row')).toHaveLength(0);
    expect(press('Enter').preventDefault).not.toHaveBeenCalled();
    await advance(120);
    change('courtyard');
    expect(search.mock.calls[1][1].aborted).toBe(true);
    await advance(120);
    await act(async () => { resolveOld([files[0]]); });
    expect(results('row')).toHaveLength(1);
    expect(find({ 'aria-label': 'filePicker.attachFile:courtyard.usda' }).tabIndex).toBe(0);
    expect(useWorkbenchStore.getState().workspaceFiles).toBe(files);
    act(() => { view.unmount(); });
    expect(dialog.close).toHaveBeenCalledOnce();
    expect(search.mock.calls[2][1].aborted).toBe(true);
  });

  it('distinguishes empty and offline responses and can retry the same query', async () => {
    const request = vi.fn().mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ items: [] }))
      .mockResolvedValueOnce(Response.json({ items: files }));
    vi.stubGlobal('fetch', request);
    mount(WorkspaceFilePickerModal);
    await advance();
    expect(view.root.findAllByProps({ children: 'filePicker.searchFailed' })).toHaveLength(1);
    act(() => { find({ children: 'filePicker.retry' }).onClick(); });
    await advance();
    expect(request.mock.calls[1][0]).toEqual(request.mock.calls[0][0]);
    expect(find({ children: 'filePicker.emptyFiles' }).role).toBe('status');
    change('scene & sky');
    await advance(120);
    expect(request.mock.calls[2][0]).toMatch(/q=scene%20%26%20sky$/);
    expect(results('row')).toHaveLength(3);
  });

  it('offers a retry instead of rendering incomplete rows from a partial response', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ items: [null, { name: 'broken' }] })));
    mount(WorkspaceFilePickerModal);
    await advance();
    expect(results('row')).toHaveLength(0);
    expect(find({ children: 'filePicker.retry' }).type).toBe('button');
    expect(useWorkbenchStore.getState().workspaceFiles).toBe(files);
  });

  it('omits preview when the host has no right pane and keeps attachment available', async () => {
    useWorkbenchStore.setState({ searchFiles: vi.fn().mockResolvedValue(files) });
    mount(() => h(WorkspaceFilePickerModal, { canPreview: false }));
    await advance();
    expect(view.root.findAllByProps({ 'aria-label': 'filePicker.previewFile:scene.py' })).toHaveLength(0);
    expect(find({ 'aria-label': 'filePicker.attachFile:scene.py' }).disabled).toBe(false);
  });

  it('does not hijack Enter on preview, filters, close or composing text', async () => {
    const attach = vi.fn(), preview = vi.fn(), attached = vi.fn();
    useWorkbenchStore.setState({ searchFiles: vi.fn().mockResolvedValue(files), attachWorkspaceFile: attach });
    mount(() => h(WorkspaceFilePickerModal, { onPreview: preview, onAttached: attached }));
    await advance();
    const modal = view.root.findByType('dialog').props;
    expect(press('Enter', {}, modal).preventDefault).not.toHaveBeenCalled();
    press('Enter', { nativeEvent: { isComposing: true } });
    press('Enter', { nativeEvent: { keyCode: 229 } });
    press('Enter', { repeat: true });
    press('Escape', { nativeEvent: { isComposing: true } }, modal);
    expect(useWorkbenchStore.getState().filePickerOpen).toBe(true);
    press('ArrowDown');
    act(() => { find({ children: 'filePicker.filterDcc' }).onClick(); });
    expect(find({ children: 'filePicker.filterDcc' })['aria-pressed']).toBe(true);
    expect(results('row')).toHaveLength(1);
    expect(input()['aria-activedescendant']).toBe(active('row').id);
    const button = find({ 'aria-label': 'filePicker.previewFile:courtyard.usda' });
    act(() => { button.onFocus(); });
    expect(view.root.findByType('footer').children).toEqual(['filePicker.previewFile:courtyard.usda']);
    act(() => { button.onBlur(); });
    expect(view.root.findByType('footer').children).toEqual(['filePicker.escHint']);
    act(() => { button.onClick(); });
    expect(attach).not.toHaveBeenCalled();
    expect(preview).toHaveBeenCalledOnce();
    expect(attached).not.toHaveBeenCalled();
    expect(useWorkbenchStore.getState().openFileInRightPane).toHaveBeenCalledWith(files[2].path, files[2].name);
    expect(useWorkbenchStore.getState().filePickerOpen).toBe(false);
  });

  it('returns to chat once after attaching the selected row, with no change to inventory', async () => {
    const attached = vi.fn();
    useWorkbenchStore.setState({ searchFiles: vi.fn().mockResolvedValue(files) });
    vi.spyOn(cuemeshClient, 'readWorkspaceFile').mockResolvedValue({ ...files[1], content: 'preview text' });
    mount(() => h(WorkspaceFilePickerModal, { onAttached: attached }));
    await advance();
    press('ArrowDown');
    press('Enter');
    await advance();
    expect(useWorkbenchStore.getState().pendingFiles).toMatchObject([{ path: files[1].path, previewContent: 'preview text' }]);
    expect(useWorkbenchStore.getState().workspaceFiles).toBe(files);
    expect(attached).toHaveBeenCalledOnce();
  });

  it.each(['.py', '.md', '.glb'])('keeps distinct directories for same-name %s previews', async ext => {
    const name = 'asset' + ext;
    const paths = ['甲', '乙'].map(dir => '/workspace/' + dir + '/' + 'folder/'.repeat(8) + name);
    vi.spyOn(cuemeshClient, 'postTraceLog').mockImplementation(async () => undefined);
    vi.spyOn(cuemeshClient, 'readWorkspaceFile').mockImplementation(async path => ({
      ...file(name), path, content: path, mediaKind: ext === '.glb' ? 'model3d' : null,
    }));
    for (const path of [...paths, paths[0]]) await initial.openFileInRightPane(path, name);
    const { rightTabs, activeRightTabId } = useWorkbenchStore.getState();
    const tabs = rightTabs.filter(tab => tab.title === name);
    expect(tabs.map(tab => tab.filePath)).toEqual(paths);
    expect(activeRightTabId).toBe(tabs[0].id);
  });

  it('brings the active tab into view and returns from mobile preview even outside the initial inventory', () => {
    const back = vi.fn(), attach = vi.fn();
    const loaded = { ...file('extra.py'), content: 'def start(): pass' };
    const tab = { id: 'preview', title: loaded.name, kind: 'code' as const, filePath: loaded.path, fav: '', favBg: '' };
    useWorkbenchStore.setState({ rightTabs: [tab], activeRightTabId: tab.id, rightPaneCollapsed: true,
      loadedFiles: { [loaded.path]: loaded }, attachWorkspaceFile: attach });
    mount(() => h(RightMultiTabPane, { fillOverlay: true, onMobileClose: back }));
    expect(scroll).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' });
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(view.root.findAllByProps({ title: loaded.name }).length).toBeGreaterThan(0);
    act(() => { find({ children: 'rightPane.attachToChat' }).onClick(); });
    expect(attach).toHaveBeenCalledWith(expect.objectContaining({ path: loaded.path, relativePath: loaded.name }));
    expect(back).toHaveBeenCalledOnce();
  });

  it('cancels an in-flight attachment on Escape and never writes into a reopened picker', async () => {
    useWorkbenchStore.setState({ searchFiles: vi.fn().mockResolvedValue(files) });
    let finish: () => void;
    const read = vi.spyOn(cuemeshClient, 'readWorkspaceFile').mockImplementation(() =>
      new Promise(resolve => { finish = () => resolve({ ...files[0], content: 'late' }); }));
    mount(WorkspaceFilePickerModal);
    await advance();
    press('Enter');
    press('Enter');
    expect(read).toHaveBeenCalledOnce();
    expect(input().readOnly).toBe(true);
    const escape = press('Escape', {}, view.root.findByType('dialog').props);
    expect(escape.stopPropagation).toHaveBeenCalledOnce();
    expect(read.mock.calls[0][1].aborted).toBe(true);
    initial.setFilePickerOpen(true);
    await act(async () => { finish(); });
    expect(useWorkbenchStore.getState()).toMatchObject({ pendingFiles: [], loadedFiles: {}, filePickerOpen: true });
  });

  it('does not duplicate simultaneous references or leak a late result across threads', async () => {
    vi.spyOn(cuemeshClient, 'readWorkspaceFile').mockImplementation(async path =>
      ({ ...files.find(item => item.path === path), content: 'preview' }));
    await Promise.all([initial.attachWorkspaceFile(files[0]), initial.attachWorkspaceFile(files[0])]);
    expect(useWorkbenchStore.getState().pendingFiles).toHaveLength(1);
    const late = initial.attachWorkspaceFile(files[1]);
    useWorkbenchStore.setState({ activeThreadId: 'other' });
    await late;
    expect(useWorkbenchStore.getState().pendingFiles.map(item => item.path)).toEqual([files[0].path]);
    expect(useWorkbenchStore.getState().filePickerOpen).toBe(true);
  });
});

describe('new tab and composer suggestions', () => {
  it('keeps keyboard selection and mouse selection aligned over 120 seeded transitions', () => {
    mount(WorkspaceLauncher);
    let seed = 20261219;
    let index = 0;
    change('scene');
    for (let step = 0; step < 120; step++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const options = results('option');
      const action = (seed >>> 16) % 6;
      if (action === 0) {
        const query = input().value === 'scene' ? 'courtyard' : 'scene';
        change(query);
        index = 0;
      } else if (action === 1) {
        index = seed % options.length;
        act(() => { options[index].props.onMouseMove(); });
      } else if (action === 2) {
        press('ArrowDown', { nativeEvent: { isComposing: true } });
      } else {
        const direction = action === 3 ? -1 : 1;
        press(direction < 0 ? 'ArrowUp' : 'ArrowDown');
        index = (index + direction + options.length) % options.length;
      }
      const rows = results('option');
      expect(rows.filter(row => row.props['aria-selected'])).toHaveLength(1);
      expect(input()['aria-activedescendant']).toBe(rows[index].props.id);
      expect(rows[index].props['aria-selected']).toBe(true);
    }
  });
  it('opens the same selected file by click and Enter, ahead of bare domains', () => {
    mount(WorkspaceLauncher);
    const store = useWorkbenchStore.getState();
    change('scene.py');
    press('Enter');
    expect(store.openBrowserTab).not.toHaveBeenCalled();
    expect(store.openFileInRightPane).toHaveBeenCalledWith(files[0].path, files[0].name);
    change('scene');
    press('ArrowDown');
    expect(input()['aria-activedescendant']).toBe(active('option').id);
    const selected = active('option').id;
    press('Enter');
    change('scene');
    act(() => { find({ id: selected }).onClick(); });
    expect(vi.mocked(store.openFileInRightPane).mock.calls[1]).toEqual(vi.mocked(store.openFileInRightPane).mock.calls[2]);
    expect(scroll).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' });
  });

  it('respects IME, Escape, scene objects, explicit addresses and the configured gateway', () => {
    useGatewayStore.setState({ gatewayUrl: 'https://gateway.example.org/studio' });
    mount(WorkspaceLauncher);
    const store = useWorkbenchStore.getState();
    change('courtyard');
    press('Enter', { nativeEvent: { isComposing: true } });
    expect(store.triggerDccDeepLink).not.toHaveBeenCalled();
    press('Enter');
    expect(store.triggerDccDeepLink).toHaveBeenCalledWith(scene.uri);
    change('dcc://scene/Light');
    press('Enter');
    expect(store.triggerDccDeepLink).toHaveBeenCalledWith('dcc://scene/Light');
    for (const address of ['https://scene.py', 'localhost:3000', 'example.org']) {
      change(address);
      press('Enter');
    }
    expect(vi.mocked(store.openBrowserTab).mock.calls.map(call => call[0]))
      .toEqual(['https://scene.py', 'http://localhost:3000', 'https://example.org']);
    change('no matching path');
    expect(press('Escape').stopPropagation).toHaveBeenCalledOnce();
    expect(input().value).toBe('');
    const buttons = view.root.findAllByType('button');
    const action = (key: string) => buttons.find(button => button.findAllByProps({ children: 'launcher.' + key }).length)?.props;
    expect(action('viewport').disabled).toBe(true);
    act(() => { action('gateway').onClick(); action('library').onClick(); action('changes').onClick(); });
    expect(store.openBrowserTab).toHaveBeenLastCalledWith('https://gateway.example.org/studio/instances', 'launcher.gateway');
    expect(store.setRailView).toHaveBeenCalledWith('files');
    expect(store.openCodeReviewDiffTab).toHaveBeenCalledOnce();
  });

  it('dismisses suggestions without erasing the draft and keeps the preceding line break on selection', () => {
    const attach = vi.fn();
    useWorkbenchStore.setState({ composerText: 'Review\n@scene', attachWorkspaceFile: attach });
    mount(HybridComposer);
    act(() => { useWorkbenchStore.setState({ workspaceFiles: files, composerText: 'Review\n@scene' }); });
    expect(inlineOptions()).toHaveLength(2);
    press('Escape', {}, editor());
    expect(view.root.findAllByProps({ 'data-testid': 'composer-inline-menu' })).toHaveLength(0);
    expect(useWorkbenchStore.getState().composerText).toBe('Review\n@scene');
    change('Review\n@scene_', editor());
    press('Enter', { nativeEvent: { keyCode: 229 } }, editor());
    expect(attach).not.toHaveBeenCalled();
    press('Enter', {}, editor());
    expect(attach).toHaveBeenCalledWith(files[1]);
    expect(useWorkbenchStore.getState().composerText).toBe('Review\n');
  });
});
