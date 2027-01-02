import { act, createElement as h } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RightMarkdownEditorSurface } from './RightMarkdownEditorSurface';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import type { RightTab, WorkbenchThread } from '../../types/workbench';

vi.mock('../RichMarkdown', () => ({
  RichMarkdown: ({ content }: { content: string }) => h('article', null, content),
  resolvePreviewableMediaUrl: vi.fn(),
}));
vi.mock('react-dom', async load => ({
  ...await load<typeof import('react-dom')>(),
  createPortal: (child: unknown) => child,
}));
vi.mock('react-i18next', async load => ({
  ...await load<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key }),
}));

const initial = useWorkbenchStore.getState();
const file = { path: 'notes.md', name: 'notes.md', ext: '.md', language: 'markdown',
  sizeBytes: 64, updatedAt: '2027-01-02T00:00:00Z', content: 'First line\n中文片段\nLast line' };
const tab: RightTab = { id: 'notes', kind: 'editor', fav: '', favBg: '', title: file.name,
  editorPath: file.path, editorScope: 'workspace', markdown: file.content };
const thread = (id: string): WorkbenchThread => ({
  id, agentId: 'lead', cuemeshSessionId: 'session-' + id, title: id, turns: [],
  running: false, eventCursor: 0, updatedAt: '',
});
const selectionText = '中文片段\nLast';
const textNode = { nodeType: 3, parentElement: { closest: () => null } };
const outsideNode = { nodeType: 3, parentElement: { closest: () => null } };
let selection: { isCollapsed: boolean; rangeCount: number; toString: () => string; getRangeAt: () => unknown };
const doc = Object.assign(new EventTarget(), { getSelection: () => selection,
  body: {}, defaultView: { innerWidth: 1080, innerHeight: 720 } });
const root = { ownerDocument: doc, contains: (node: unknown) => node === textNode };
const send = vi.fn();
const clipboard = vi.fn(async () => {});
let view: ReactTestRenderer;
const toolbar = () => view.root.findAllByProps({ role: 'toolbar' });
const button = (label: string) => {
  expect(toolbar()).toHaveLength(1);
  return toolbar()[0].findAllByType('button').find(b => b.children.includes(label))!;
};

const select = async (start = textNode, end = textNode, text = selectionText) => {
  selection = { isCollapsed: !text, rangeCount: 1, toString: () => text,
    getRangeAt: () => ({ startContainer: start, endContainer: end,
      getBoundingClientRect: () => ({ left: 50, bottom: 60 }) }) };
  await act(async () => doc.dispatchEvent(new Event('selectionchange')));
};

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('navigator', { clipboard: { writeText: clipboard } });
  useWorkbenchStore.setState({ threads: [thread('a'), thread('b')], activeThreadId: 'a',
    rightTabs: [tab], activeRightTabId: tab.id, loadedFiles: { [file.path]: file },
    quotedSelection: null, composerText: 'Existing draft', composerFocusSeq: 10,
    sendPrompt: send, showToast: vi.fn(),
  });
  await act(async () => { view = create(h(RightMarkdownEditorSurface, { tab }), {
    createNodeMock: element => element.props['data-testid'] === 'text-selection-surface' ? root : null,
  }); });
});
afterEach(() => {
  act(() => view.unmount());
  useWorkbenchStore.setState(initial, true);
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe('workspace document selected-text actions', () => {
  it('quotes the exact multiline range into the current composer, preserving draft and previous quote', async () => {
    act(() => useWorkbenchStore.setState({ quotedSelection: 'Existing quote' }));
    await select();
    await act(async () => button('threadMenu.reference').props.onClick());
    expect(useWorkbenchStore.getState().quotedSelection).toBe(
      'Existing quote\n\n' + selectionText + '\n\n[Workspace document: notes.md; revision: ' + file.updatedAt + ']');
    expect(useWorkbenchStore.getState().composerText).toBe('Existing draft');
    expect(useWorkbenchStore.getState().composerFocusSeq).toBe(11);
    expect(send).not.toHaveBeenCalled();
  });

  it('asks from a blank composer by preparing an editable question without sending', async () => {
    act(() => useWorkbenchStore.setState({ composerText: '' }));
    await select();
    await act(async () => button('browser.askElement').props.onClick());
    expect(useWorkbenchStore.getState().composerText).toBe('Explain this selection.');
    expect(useWorkbenchStore.getState().quotedSelection).toContain(selectionText);
    expect(send).not.toHaveBeenCalled();
  });

  it('does not offer a toolbar for text outside the rendered document or an empty range', async () => {
    await select(textNode, outsideNode);
    expect(toolbar()).toHaveLength(0);
    await select(textNode, textNode, '');
    expect(toolbar()).toHaveLength(0);
  });

  it('copies the exact selection and Escape dismisses without changing the composer', async () => {
    await select();
    await act(async () => button('chat.fold.copyText').props.onClick());
    expect(clipboard).toHaveBeenCalledExactlyOnceWith(selectionText);
    expect(useWorkbenchStore.getState().quotedSelection).toBeNull();
    await select();
    await act(async () => doc.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Escape' })));
    expect(toolbar()).toHaveLength(0);
  });

  it('only replaces the pointer context menu for a selected readable range', async () => {
    class Target { constructor(private blocked: boolean) {} closest() { return this.blocked ? this : null; } }
    vi.stubGlobal('Element', Target);
    await select();
    const surface = () => view.root.findByProps({ 'data-testid': 'text-selection-surface' });
    const prevent = vi.fn();
    const context = { button: 2, defaultPrevented: false, target: new Target(false),
      clientX: 120, clientY: 80, preventDefault: prevent };
    await act(async () => surface().props.onContextMenu({ ...context, button: 0 }));
    await act(async () => surface().props.onContextMenu({ ...context, target: new Target(true) }));
    await act(async () => surface().props.onContextMenu({ ...context, defaultPrevented: true }));
    expect(prevent).not.toHaveBeenCalled();
    await act(async () => surface().props.onContextMenu(context));
    expect(prevent).toHaveBeenCalledOnce();
    expect(toolbar()).toHaveLength(1);
    await act(async () => surface().props.onContextMenuCapture({ ...context, target: new Target(true) }));
    expect(toolbar()).toHaveLength(0);
    expect(prevent).toHaveBeenCalledOnce();
  });

  it('does not expose a selection action for unsaved editable preview text', async () => {
    const mode = (label: string) => view.root.findAllByType('button').find(b => b.children.includes(label))!;
    await act(async () => mode('编辑').props.onClick());
    expect(view.root.findAllByProps({ 'data-testid': 'text-selection-surface' })).toHaveLength(0);
    await act(async () => view.root.findByType('textarea').props.onChange({ target: { value: 'Unsaved draft' } }));
    await act(async () => mode('阅读').props.onClick());
    await select();
    expect(toolbar()).toHaveLength(0);
  });

  it('discards a delayed action after changing the conversation or source revision', async () => {
    await select();
    const old = button('threadMenu.reference').props.onClick;
    act(() => useWorkbenchStore.setState({ activeThreadId: 'b', composerText: 'B draft' }));
    await act(async () => old());
    expect(useWorkbenchStore.getState().quotedSelection).toBeNull();
    expect(useWorkbenchStore.getState().composerText).toBe('B draft');
    await select();
    const beforeRevision = button('threadMenu.reference').props.onClick;
    act(() => useWorkbenchStore.setState({ loadedFiles: { [file.path]: { ...file, updatedAt: 'new' } } }));
    await act(async () => beforeRevision());
    expect(useWorkbenchStore.getState().quotedSelection).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });
});
