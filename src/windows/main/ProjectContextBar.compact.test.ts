import { readFileSync } from 'node:fs';
import { act, createElement as h, type ReactNode } from 'react';
import { create, type ReactTestInstance } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AnchoredPopover } from '../../components/ui/AnchoredPopover';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import type { WorkbenchThread } from '../../types/workbench';
import { FocusProjectPicker, type FocusProjectPickerProps } from '../../vendor/conversation/FocusProjectPicker.js';
import { ProjectContextBar, type ProjectContextBarProps } from './ProjectContextBar';

const io = vi.hoisted(() => ({
  inspect: vi.fn(), browse: vi.fn(), native: vi.fn(), relay: vi.fn(), origin: vi.fn(),
  input: vi.fn(), linked: vi.fn(),
  update: vi.fn(), importer: vi.fn(), toast: vi.fn(), push: vi.fn(), pop: vi.fn(),
  revision: vi.fn(), guard: vi.fn(),
  portal: vi.fn((node: ReactNode, _body: unknown) => node),
}));
vi.mock('react-dom', () => ({ createPortal: io.portal }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (_key: string, fallback: string) => fallback }) }));
vi.mock('../../api/workbenchCommands', () => ({
  inspectGitProjectNative: io.inspect, pickProjectFolderNative: io.browse, isTauriRuntime: io.native,
}));
vi.mock('../../platform/platformAdapter', () => ({ resolveCueMeshOrigin: io.origin }));
vi.mock('../../platform/linkedInput.js', () => ({ requiresLinkedInput: io.linked, useLinkedInput: io.input }));
vi.mock('../../api/tauriLoopbackFetch', () => ({ loopbackAwareFetch: io.relay }));
vi.mock('../../api/cuemeshClient', () => ({ cuemeshClient: { getConnectionRevision: io.revision } }));
vi.mock('../../stores/useWorkbenchStore', async () => {
  const { create } = await import('zustand');
  return { useWorkbenchStore: create(() => ({})), captureDraftGuard: io.guard };
});

const thread = (id: string, data: Partial<WorkbenchThread> = {}): WorkbenchThread => ({
  id, agentId: 'fixture', cuemeshSessionId: id, title: id, updatedAt: '', turns: [], running: false, eventCursor: -1, ...data,
});
const repo = {
  path: 'P:/work/atlas', name: 'atlas', isGit: true, branch: 'production',
  branches: ['production', 'fix/ui'], worktrees: [{ path: 'P:/trees/review', branch: 'review' }, { path: 'P:/trees/detached' }],
};
const bound = thread('session', { projectDir: repo.path, gitBranch: 'review', worktreePath: 'P:/trees/review' });
const noProject = thread('session');
const text = (node: ReactTestInstance): string =>
  node.children.map(child => typeof child === 'string' ? child : text(child)).join('');
const input = { focus: vi.fn(), tagName: 'INPUT' };
const option = { focus: vi.fn(), tagName: 'BUTTON' };
const anchor = {
  focus: vi.fn(), contains: vi.fn(() => false), parentElement: null,
  getBoundingClientRect: () => ({ left: 191, top: 355, right: 247, bottom: 387, width: 56, height: 32 }),
};
const panel = {
  get ownerDocument() { return document; },
  focus: vi.fn(), contains: vi.fn(() => false), querySelector: () => input, querySelectorAll: () => [input, option],
  getBoundingClientRect: () => ({ width: 236, height: 650 }),
};
let view: ReturnType<typeof create> | undefined;
const root = () => view!.root;
const trigger = (kind: string) => root().findByProps({ 'data-context-trigger': kind });
const action = (label: string) => root().findAllByType('button').find(item => text(item) === label)!;
const popup = () => root().findByProps({ 'data-testid': 'project-context-popover' });
const options = () => root().findByProps({ className: 'dcc-context-options' });
const click = async (node: ReactTestInstance) => {
  await act(async () => { node.props.onClick({ currentTarget: anchor }); });
};
function key(node: ReactTestInstance, name: string, composing = false) {
  const event = { key: name, currentTarget: panel, target: input, nativeEvent: { isComposing: composing },
    preventDefault: vi.fn(), stopPropagation: vi.fn() };
  act(() => node.props.onKeyDown(event));
  return event;
}
function mount(props: ProjectContextBarProps = { compactRow: true }) {
  act(() => {
    view = create(h(ProjectContextBar, props), { createNodeMock: el => el.type === 'button' ? anchor : panel });
  });
}
function setThread(next: WorkbenchThread) {
  act(() => useWorkbenchStore.setState({ activeThreadId: next.id, threads: [next] }));
}
function pending<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('document', Object.assign(new EventTarget(), { body: {} }));
  vi.stubGlobal('window', Object.assign(new EventTarget(), {
    innerWidth: 260, innerHeight: 420, requestAnimationFrame: vi.fn(() => 1), cancelAnimationFrame: vi.fn(),
  }));
  io.revision.mockReturnValue(1);
  io.guard.mockImplementation(state => (next: typeof state) => next.draftGeneration === state.draftGeneration);
  io.inspect.mockResolvedValue(repo);
  io.update.mockResolvedValue(undefined);
  io.native.mockReturnValue(true);
  io.linked.mockReturnValue(false);
  io.origin.mockReturnValue('fixture');
  io.relay.mockResolvedValue({ ok: true, json: async () => ({ peers: [
    { node_id: 'render', label: 'Render box', online: true },
    { node_id: 'offline', label: 'Offline machine', online: false },
  ] }) });
  useWorkbenchStore.setState({
    activeAgentId: 'fixture', activeThreadId: 'session', threads: [bound],
    draftProjectDir: 'P:/unrelated/private', draftGitBranch: 'other', draftWorktreePath: 'P:/trees/other',
    draftGeneration: 0, composerText: 'Unsent text', pendingFiles: [], pendingImages: [],
    updateActiveThreadProject: io.update, setImportModalOpen: io.importer, showToast: io.toast,
    pushOverlayOcclusion: io.push, popOverlayOcclusion: io.pop,
  });
});
afterEach(() => {
  act(() => view?.unmount());
  view = undefined;
  vi.unstubAllGlobals();
});

describe('compact composer context', () => {
  it('projects the bound thread only, without scans or writes on mount or context changes', () => {
    mount();
    expect(root().findByProps({ 'data-testid': 'project-context-row' })).toBeTruthy();
    expect(root().findAllByType('button').map(text)).toEqual(['This Computer', 'atlas', 'review· Worktree']);
    expect(trigger('project').props.title).toBe(repo.path);
    expect(trigger('branch').props.title).toContain('P:/trees/review');
    expect(root().findAllByProps({ 'data-testid': 'project-context-bar' })).toHaveLength(0);
    setThread(thread('fresh', { projectDir: 'P:/work/another' }));
    expect(root().findAllByType('button').map(text)).toEqual(['This Computer', 'another']);
    setThread(thread('empty', { gitBranch: 'orphan', worktreePath: 'P:/old' }));
    expect(root().findAllByType('button').map(text)).toEqual(['This Computer', 'Choose project']);
    act(() => useWorkbenchStore.setState({ activeThreadId: null }));
    expect(text(trigger('project'))).toBe('private');
    expect(trigger('branch').props.title).toContain('other');
    expect(io.inspect).not.toHaveBeenCalled();
    expect(io.native).not.toHaveBeenCalled();
    expect(io.browse).not.toHaveBeenCalled();
    expect(io.origin).not.toHaveBeenCalled();
    expect(io.relay).not.toHaveBeenCalled();
    expect(io.update).not.toHaveBeenCalled();
  });

  it('keeps unsupported and missing workspace fields empty, including in drafts', () => {
    setThread(thread('draft', { isDraft: true }));
    mount({ compactRow: true, mode: 'bound-pill' });
    expect(text(trigger('project'))).toBe('Choose project');
    act(() => useWorkbenchStore.setState({ activeThreadId: 'not-loaded' }));
    expect(trigger('project').props.disabled).toBe(true);
    expect(root().findAllByProps({ 'data-context-trigger': 'branch' })).toHaveLength(0);
    expect(io.update).not.toHaveBeenCalled();
  });

  it('uses the real bounded portal, shields native surfaces once, and restores focus on Escape', async () => {
    mount();
    await click(trigger('project'));
    const picker = root().findByType(AnchoredPopover);
    expect(picker.props).toMatchObject({ fitAvailable: true, side: 'top', margin: 12, role: 'dialog' });
    expect(popup().props.id).toBe(trigger('project').props['aria-controls']);
    expect(popup().props.style).toMatchObject({
      maxWidth: 'calc(100vw - 24px)', position: 'fixed', translate: '0 -100%',
    });
    expect(popup().props.style.maxHeight).toContain('337px');
    expect(io.portal).toHaveBeenCalledWith(expect.anything(), document.body);
    expect(io.push).toHaveBeenCalledTimes(1);
    expect(key(options(), 'ArrowDown').preventDefault).toHaveBeenCalledOnce();
    expect(option.focus).toHaveBeenCalledOnce();
    expect(key(options(), 'Home').preventDefault).not.toHaveBeenCalled();
    key(options(), 'Escape', true);
    expect(trigger('project').props['aria-expanded']).toBe(true);
    key(options(), 'Escape');
    expect(anchor.focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(trigger('project').props['aria-expanded']).toBe(false);
    expect(io.pop).toHaveBeenCalledOnce();
    expect(io.inspect).not.toHaveBeenCalled();
  });

  it('keeps local selected during explicit discovery and never elects an offline peer', async () => {
    mount();
    await click(trigger('location'));
    expect(io.relay).toHaveBeenCalledOnce();
    expect(text(trigger('location'))).toBe('This Computer');
    const offline = root().findByProps({ title: 'offline' });
    expect(offline.props.disabled).toBe(true);
    await click(root().findByProps({ title: 'render' }));
    expect(text(trigger('location'))).toBe('Render box');
    setThread(thread('elsewhere'));
    expect(text(trigger('location'))).toBe('This Computer');
    expect(io.update).not.toHaveBeenCalled();
  });

  it('reads branches only on request and commits only a chosen real branch or worktree', async () => {
    mount();
    await click(trigger('branch'));
    expect(io.inspect).toHaveBeenCalledExactlyOnceWith(repo.path);
    expect(io.update).not.toHaveBeenCalled();
    expect(options().findAllByProps({ title: 'P:/trees/review' }).at(-1)?.props['aria-pressed']).toBe(true);
    await click(action('fix/ui'));
    expect(io.update).toHaveBeenLastCalledWith({ projectDir: repo.path, gitBranch: 'fix/ui', worktreePath: '' });
    await click(trigger('branch'));
    await click(root().findByProps({ title: 'P:/trees/detached' }));
    expect(io.update).toHaveBeenLastCalledWith({ projectDir: repo.path, gitBranch: '', worktreePath: 'P:/trees/detached' });
    expect(io.update).toHaveBeenCalledTimes(2);
  });

  it('never displays another project’s late Git response, including after an A/B/A switch', async () => {
    const request = pending<typeof repo>();
    io.inspect.mockReturnValueOnce(request.promise).mockResolvedValueOnce(null);
    mount();
    await click(trigger('branch'));
    expect(text(options())).toContain('Loading branches');
    setThread(thread('next'));
    setThread(bound);
    await click(trigger('branch'));
    await act(async () => request.resolve(repo));
    expect(text(options())).toContain('No branches or worktrees available');
    expect(text(options())).not.toContain('fix/ui');
    expect(io.update).not.toHaveBeenCalled();
  });

  it('closes a pending picker without scanning a replacement binding in the same conversation', async () => {
    const request = pending<typeof repo>();
    io.inspect.mockReturnValueOnce(request.promise);
    mount();
    await click(trigger('branch'));
    setThread({ ...bound, projectDir: 'P:/changed', gitBranch: 'different', worktreePath: undefined });
    await act(async () => request.resolve(repo));
    expect(io.inspect).toHaveBeenCalledOnce();
    expect(trigger('branch').props['aria-expanded']).toBe(false);
    expect(text(trigger('branch'))).toBe('different');
    expect(io.update).not.toHaveBeenCalled();
  });

  it('does not leak another unsent draft into recent projects', async () => {
    useWorkbenchStore.setState({ threads: [bound, thread('draft', { isDraft: true, projectDir: 'P:/not-sent' })] });
    mount();
    await click(trigger('project'));
    expect(text(options())).not.toContain('not-sent');
    expect(io.inspect).not.toHaveBeenCalled();
  });

  it('supports recent, pasted and cleared project choices without touching the composer', async () => {
    const before = useWorkbenchStore.getState();
    useWorkbenchStore.setState({ threads: [
      bound, thread('two', { projectDir: 'P:/work/other' }), thread('duplicate', { projectDir: 'p:\\work\\other\\' }),
    ] });
    io.inspect.mockResolvedValue(null);
    mount();
    await click(trigger('project'));
    expect(options().findAllByProps({ title: 'P:/work/other' })).toHaveLength(1);
    await click(root().findByProps({ title: 'P:/work/other' }));
    expect(io.update).toHaveBeenLastCalledWith({ projectDir: 'P:/work/other', gitBranch: '', worktreePath: '' });
    await click(trigger('project'));
    act(() => options().findByType('input').props.onChange({ target: { value: '  \\\\?\\P:\\work\\next  ' } }));
    await act(async () => {
      options().findByType('form').props.onSubmit({ preventDefault: vi.fn(), stopPropagation: vi.fn() });
    });
    expect(io.inspect).toHaveBeenLastCalledWith('P:\\work\\next');
    expect(io.update).toHaveBeenLastCalledWith({ projectDir: 'P:\\work\\next', gitBranch: '', worktreePath: '' });
    await click(trigger('project'));
    await click(action('Disconnect project'));
    expect(io.update).toHaveBeenLastCalledWith({ projectDir: '', gitBranch: '', worktreePath: '' });
    expect(io.inspect).toHaveBeenCalledTimes(2);
    expect(useWorkbenchStore.getState().composerText).toBe(before.composerText);
    expect(useWorkbenchStore.getState().pendingFiles).toBe(before.pendingFiles);
    expect(useWorkbenchStore.getState().pendingImages).toBe(before.pendingImages);
  });

  it('keeps the Desktop path form but does not submit while an IME is active', async () => {
    mount();
    await click(trigger('project'));
    const form = options().findByType('form');
    act(() => options().findByType('input').props.onChange({ target: { value: 'P:/模型' } }));
    act(() => {
      form.props.onCompositionStart();
      form.props.onSubmit({ preventDefault: vi.fn(), stopPropagation: vi.fn() });
    });
    expect(io.inspect).not.toHaveBeenCalled();
    expect(io.update).not.toHaveBeenCalled();
    expect(trigger('project').props['aria-expanded']).toBe(true);
    io.inspect.mockResolvedValue(null);
    await act(async () => {
      form.props.onCompositionEnd();
      form.props.onSubmit({ preventDefault: vi.fn(), stopPropagation: vi.fn() });
    });
    expect(io.inspect).toHaveBeenCalledExactlyOnceWith('P:/模型');
    expect(anchor.focus).toHaveBeenCalledWith({ preventScroll: true });
  });

  it.each(['thread', 'agent', 'generation', 'connection', 'project'])(
    'discards a pending directory result when the %s changes', async change => {
      const gate = pending<typeof repo>();
      io.browse.mockResolvedValue('P:/picked');
      io.inspect.mockReturnValue(gate.promise);
      mount();
      await click(trigger('project'));
      await click(action('Choose local folder…'));
      expect(io.inspect).toHaveBeenCalledWith('P:/picked');
      expect(trigger('project').props.disabled).toBe(true);
      if (change === 'thread') setThread(thread('second'));
      if (change === 'agent') act(() => useWorkbenchStore.setState({ activeAgentId: 'other' }));
      if (change === 'generation') act(() => useWorkbenchStore.setState({ draftGeneration: 1 }));
      if (change === 'connection') io.revision.mockReturnValue(2);
      if (change === 'project') setThread({ ...bound, projectDir: 'P:/changed' });
      await act(async () => gate.resolve(repo));
      expect(io.update).not.toHaveBeenCalled();
    },
  );

  it('keeps a native folder choice scoped while the portal is gone', async () => {
    const gate = pending<string | null>();
    io.browse.mockReturnValue(gate.promise);
    mount();
    await click(trigger('project'));
    await click(action('Choose local folder…'));
    expect(io.push.mock.calls.length - io.pop.mock.calls.length).toBe(1);
    setThread(noProject);
    await act(async () => gate.resolve('P:/never-inspect'));
    expect(io.inspect).not.toHaveBeenCalled();
    expect(io.update).not.toHaveBeenCalled();
    expect(io.push.mock.calls.length).toBe(io.pop.mock.calls.length);
  });

  it('keeps workspace details, the importer and legacy bound pill reachable through existing props', async () => {
    const expand = vi.fn(), dismiss = vi.fn();
    mount({ compactRow: true, onRequestExpand: expand });
    await click(trigger('project'));
    await click(action('Workspace details'));
    expect(expand).toHaveBeenCalledOnce();
    expect(io.inspect).not.toHaveBeenCalled();
    await act(async () => {
      view!.update(h(ProjectContextBar, { explicitlyExpanded: true, onDismiss: dismiss }));
    });
    expect(root().findByProps({ 'data-testid': 'project-context-bar' }).props['data-explicit-open']).toBe(true);
    await click(action('Import'));
    expect(io.importer).toHaveBeenCalledWith(true);
    await click(root().findByProps({ 'aria-label': 'Hide workspace details' }));
    expect(dismiss).toHaveBeenCalledOnce();
    act(() => view!.update(h(ProjectContextBar, { mode: 'bound-pill', onRequestExpand: expand })));
    await click(root().findByProps({ 'data-testid': 'personal-bound-workspace-pill' }).findAllByType('button')[0]);
    expect(expand).toHaveBeenCalledTimes(2);
  });

  it('uses the row container for overflow with bounded labels, stable icons and semantic colors', () => {
    const css = readFileSync(new URL('./projectContextBar.css', import.meta.url), 'utf8');
    expect(css).toMatch(/container:\s*project-context\s*\/\s*inline-size/);
    expect(css).toMatch(/@container project-context \(max-width: 419px\)/);
    expect(css).toMatch(/\.dcc-context-overflow\s*\{\s*display:\s*block/);
    expect(css).toContain('text-overflow: ellipsis');
    expect(css).toContain('flex-shrink: 0');
    expect(css).toContain('prefers-reduced-motion: reduce');
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
  });
});

describe('linked Desktop folder selection', () => {
  const pickFolder = vi.fn();
  beforeEach(() => {
    io.linked.mockReturnValue(true);
    io.input.mockReturnValue({ capabilities: { folder: true, languages: [] }, pickFolder });
    io.native.mockReturnValue(false);
  });

  it('offers a search-only menu and sends no path, even with pasted search text', async () => {
    pickFolder.mockResolvedValue('D:/shots/new');
    mount();
    await click(trigger('project'));
    expect(options().findAllByType('form')).toHaveLength(0);
    const search = options().findByType('input');
    act(() => search.props.onChange({ target: { value: 'P:/pasted' } }));
    key(search, 'Enter');
    expect(pickFolder).not.toHaveBeenCalled();
    expect(io.update).not.toHaveBeenCalled();
    await click(action('Choose folder…'));
    expect(pickFolder).toHaveBeenCalledExactlyOnceWith();
    expect(io.update).toHaveBeenCalledExactlyOnceWith({ projectDir: 'D:/shots/new', gitBranch: '', worktreePath: '' });
    expect(io.inspect).not.toHaveBeenCalled();
    expect(io.browse).not.toHaveBeenCalled();
    expect(io.push.mock.calls.length).toBe(io.pop.mock.calls.length);
  });

  it('keeps recent and clear available without a folder grant or fallback to Tauri', async () => {
    io.native.mockReturnValue(true);
    io.input.mockReturnValue(null);
    useWorkbenchStore.setState({ threads: [bound, thread('recent', { projectDir: 'D:/existing' })] });
    mount();
    await click(trigger('project'));
    expect(action('Choose folder…')).toBeUndefined();
    expect(action('Choose local folder…')).toBeUndefined();
    await click(root().findByProps({ title: 'D:/existing' }));
    expect(io.update).toHaveBeenLastCalledWith({ projectDir: 'D:/existing', gitBranch: '', worktreePath: '' });
    await click(trigger('project'));
    await click(action('Disconnect project'));
    expect(io.update).toHaveBeenLastCalledWith({ projectDir: '', gitBranch: '', worktreePath: '' });
    expect(io.browse).not.toHaveBeenCalled();
    expect(io.inspect).not.toHaveBeenCalled();
  });

  it('discards a cancelled picker and a delayed choice after the draft changes', async () => {
    pickFolder.mockResolvedValueOnce(null);
    mount();
    await click(trigger('project'));
    await click(action('Choose folder…'));
    expect(io.update).not.toHaveBeenCalled();
    const gate = pending<string>();
    pickFolder.mockReturnValueOnce(gate.promise);
    await click(trigger('project'));
    await click(action('Choose folder…'));
    act(() => useWorkbenchStore.setState({ draftGeneration: 1 }));
    await act(async () => gate.resolve('D:/old'));
    expect(io.update).not.toHaveBeenCalled();
    expect(io.toast).not.toHaveBeenCalled();
    expect(trigger('project').props.disabled).toBe(false);
  });
});

describe('embedded project picker', () => {
  const atlas = { id: 'opaque-1', label: 'Atlas' };
  const model = { id: 'opaque-2', label: '角色模型' };
  function renderPicker(props: FocusProjectPickerProps) {
    const floating = { ...panel, style: {} };
    act(() => {
      view = create(h(FocusProjectPicker, props), { createNodeMock: el => el.type === 'button' ? anchor : floating });
    });
    return floating;
  }

  function open() {
    const button = { ...anchor, ownerDocument: document, isConnected: true, closest: () => null };
    act(() => trigger('project').props.onClick({ currentTarget: button }));
    expect(io.portal).toHaveBeenCalledWith(expect.anything(), document.body);
    return options().findByType('input');
  }

  it('fits the host, follows a change of available height and dismisses on an outside pointer', () => {
    const onBrowse = vi.fn();
    let top = 355;
    const mount = new EventTarget();
    Object.assign(window, {
      innerWidth: 520, innerHeight: 840,
      getComputedStyle: () => ({ getPropertyValue: (name: string) => name === '--dc-qt-scale' ? '2' : '' }),
    });
    Object.assign(document, { defaultView: window });
    Object.assign(document.body, { getBoundingClientRect: () => ({ left: 0, top: 0, right: 520, bottom: 840 }) });
    const popup = renderPicker({ onBrowse });
    const button = {
      ...anchor, ownerDocument: document, isConnected: true,
      closest: (selector: string) => selector === '#root' ? mount : null,
      getBoundingClientRect: () => ({ left: 382, right: 494, top: top * 2, bottom: (top + 32) * 2 }),
    };
    act(() => trigger('project').props.onClick({ currentTarget: button }));
    expect(popup.style).toMatchObject({ left: '12px', width: '236px', top: '349px', maxHeight: '337px', translate: '0 -100%' });
    top = 12;
    act(() => { mount.dispatchEvent(new Event('dcc-buddy:reading-fit')); });
    expect(popup.style).toMatchObject({ top: '50px', translate: 'none' });
    act(() => { document.dispatchEvent(new Event('pointerdown')); });
    expect(trigger('project').props['aria-expanded']).toBe(false);
    top = 355;
    mount.dispatchEvent(new Event('dcc-buddy:reading-fit'));
    expect(popup.style).toMatchObject({ top: '50px' });
    expect(onBrowse).not.toHaveBeenCalled();
  });

  it('sends only a known ID, never the entered path or the IME confirmation', async () => {
    const onSelect = vi.fn(), onBrowse = vi.fn();
    renderPicker({ recent: [atlas, model], onSelect, onBrowse });
    const field = open();
    expect(options().findAllByType('form')).toHaveLength(0);
    expect(text(options())).not.toContain('opaque-');
    for (const value of ['P:\\work\\atlas', '/tmp/atlas', '\\\\server\\Atlas', 'opaque-1']) {
      act(() => field.props.onChange({ target: { value } }));
      expect(key(field, 'Enter').preventDefault).toHaveBeenCalledOnce();
      expect(text(options())).toContain('没有匹配的项目');
    }
    act(() => field.props.onChange({ target: { value: '角色' } }));
    act(() => field.props.onCompositionStart());
    expect(key(field, 'Enter').preventDefault).not.toHaveBeenCalled();
    act(() => field.props.onCompositionEnd());
    expect(key(field, 'Enter', true).preventDefault).not.toHaveBeenCalled();
    expect(onSelect).not.toHaveBeenCalled();
    expect(onBrowse).not.toHaveBeenCalled();
    expect(key(field, 'Enter').preventDefault).toHaveBeenCalledOnce();
    expect(onSelect).toHaveBeenCalledExactlyOnceWith(model.id);
    expect(text(trigger('project'))).toBe('选择项目');
    expect(trigger('project').props['aria-expanded']).toBe(false);
    expect(anchor.focus).toHaveBeenCalledWith({ preventScroll: true });
    open();
    await click(action('Atlas'));
    expect(onSelect).toHaveBeenLastCalledWith(atlas.id);
    expect(io.inspect).not.toHaveBeenCalled();
    expect(io.native).not.toHaveBeenCalled();
  });

  it('keeps the host selection controlled and calls browse and clear without passing search text', async () => {
    const onBrowse = vi.fn(), onClear = vi.fn(), onSelect = vi.fn();
    const props = { selected: atlas, recent: [atlas, model], onSelect, onBrowse, onClear };
    renderPicker(props);
    const field = open();
    expect(options().findByProps({ 'aria-pressed': true }).props.title).toBe('Atlas');
    act(() => field.props.onChange({ target: { value: '/not/a/selection' } }));
    await click(action('添加本地文件夹…'));
    expect(onBrowse).toHaveBeenCalledExactlyOnceWith();
    expect(text(trigger('project'))).toBe('Atlas');
    open();
    await click(action('取消选择'));
    expect(onClear).toHaveBeenCalledExactlyOnceWith();
    expect(onSelect).not.toHaveBeenCalled();
    expect(text(trigger('project'))).toBe('Atlas');
    open();
    act(() => view!.update(h(FocusProjectPicker, { ...props, disabled: true })));
    expect(trigger('project').props.disabled).toBe(true);
    expect(root().findAllByType('input')).toHaveLength(0);
  });

  it('keeps ambiguous matches explicit and restores focus on Escape outside composition', () => {
    const onSelect = vi.fn();
    renderPicker({ recent: [atlas, { ...atlas, id: 'opaque-3' }], onSelect });
    const field = open();
    act(() => field.props.onChange({ target: { value: 'Atlas' } }));
    key(field, 'Enter');
    expect(onSelect).not.toHaveBeenCalled();
    expect(key(options(), 'ArrowDown').preventDefault).toHaveBeenCalledOnce();
    expect(option.focus).toHaveBeenCalledOnce();
    expect(key(options(), 'Escape', true).preventDefault).not.toHaveBeenCalled();
    expect(trigger('project').props['aria-expanded']).toBe(true);
    key(options(), 'Escape');
    expect(trigger('project').props['aria-expanded']).toBe(false);
    expect(anchor.focus).toHaveBeenCalledWith({ preventScroll: true });
  });
});
