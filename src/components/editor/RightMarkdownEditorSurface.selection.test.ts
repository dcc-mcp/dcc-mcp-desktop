import { act, createElement as h, useEffect } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cuemeshClient } from '../../api/cuemeshClient';
import enUS from '../../locales/en-US.json';
import jaJP from '../../locales/ja-JP.json';
import zhCN from '../../locales/zh-CN.json';
import { RightMarkdownEditorSurface } from './RightMarkdownEditorSurface';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import type { LoadedWorkspaceFile, RightTab, WorkbenchThread } from '../../types/workbench';

let markdownMounts = 0;
let markdownUnmounts = 0;

vi.mock('../RichMarkdown', () => ({
  RichMarkdown: ({ content }: { content: string }) => {
    useEffect(() => {
      markdownMounts += 1;
      return () => {
        markdownUnmounts += 1;
      };
    }, []);
    return h('article', null, content);
  },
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
const file: LoadedWorkspaceFile = {
  path: 'notes.md', name: 'notes.md', ext: '.md', language: 'markdown',
  sizeBytes: 64, updatedAt: '2027-01-02T00:00:00Z', content: 'First line\n中文片段\nLast line',
};
const tab: RightTab = { id: 'notes', kind: 'editor', fav: '', favBg: '', title: file.name,
  editorPath: file.path, editorScope: 'workspace', markdown: file.content };
const thread = (id: string): WorkbenchThread => ({
  id, agentId: 'lead', cuemeshSessionId: 'session-' + id, title: id, turns: [],
  running: false, eventCursor: 0, updatedAt: '',
});
const selectionText = '中文片段\nLast';
const textNode = { nodeType: 3, parentElement: { closest: () => null } };
const outsideNode = { nodeType: 3, parentElement: { closest: () => null } };
const toolbarButtonNode = { nodeType: 1, parentElement: null };
let selection: { isCollapsed: boolean; rangeCount: number; toString: () => string; getRangeAt: () => unknown };
const doc = Object.assign(new EventTarget(), { getSelection: () => selection,
  body: {}, defaultView: { innerWidth: 1080, innerHeight: 720 } });
const root = { ownerDocument: doc, contains: (node: unknown) => node === textNode };
const toolbarNode = { contains: (node: unknown) => node === toolbarButtonNode };
const send = vi.fn();
const showToast = vi.fn();
const refreshTraceLogs = vi.fn(async () => {});
const clipboard = vi.fn(async () => {});
let view: ReactTestRenderer;
const toolbar = () => view.root.findAllByProps({ role: 'toolbar' });
const button = (label: string) => {
  expect(toolbar()).toHaveLength(1);
  return toolbar()[0].findAllByType('button').find(b => b.children.includes(label))!;
};
const modeButton = (label: string) =>
  view.root.findAllByType('button').find(b => b.children.includes(label))!;
const saveButton = () =>
  view.root.findAllByType('button').find(b =>
    b.findAllByType('span').some(span => span.children.includes('保存')))!;

const select = async (start = textNode, end = textNode, text = selectionText) => {
  selection = { isCollapsed: !text, rangeCount: 1, toString: () => text,
    getRangeAt: () => ({ startContainer: start, endContainer: end,
      getBoundingClientRect: () => ({ left: 50, bottom: 60 }) }) };
  await act(async () => doc.dispatchEvent(new Event('selectionchange')));
};

const pointerDown = async (target: unknown, buttonCode = 0) => {
  const event = Object.assign(new Event('pointerdown'), { button: buttonCode });
  Object.defineProperty(event, 'target', { value: target });
  await act(async () => doc.dispatchEvent(event));
};

beforeEach(async () => {
  markdownMounts = 0;
  markdownUnmounts = 0;
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('navigator', { clipboard: { writeText: clipboard } });
  vi.spyOn(cuemeshClient, 'postTraceLog').mockResolvedValue(undefined);
  useWorkbenchStore.setState({ threads: [thread('a'), thread('b')], activeThreadId: 'a',
    rightTabs: [tab], activeRightTabId: tab.id, loadedFiles: { [file.path]: file },
    quotedSelection: null, composerText: 'Existing draft', composerFocusSeq: 10,
    sendPrompt: send, showToast, refreshTraceLogs,
  });
  await act(async () => { view = create(h(RightMarkdownEditorSurface, { tab }), {
    createNodeMock: element => {
      if (element.props['data-testid'] === 'text-selection-surface') return root;
      if (element.props.role === 'toolbar') return toolbarNode;
      return null;
    },
  }); });
});
afterEach(() => {
  act(() => view.unmount());
  useWorkbenchStore.setState(initial, true);
  vi.restoreAllMocks();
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

  it('dismisses the toolbar on outside pointerdown without breaking toolbar clicks or preview right-clicks', async () => {
    await select();
    expect(toolbar()).toHaveLength(1);
    await pointerDown(toolbarButtonNode, 0);
    expect(toolbar()).toHaveLength(1);
    await pointerDown(textNode, 2);
    expect(toolbar()).toHaveLength(1);
    await pointerDown(outsideNode, 0);
    expect(toolbar()).toHaveLength(0);
    await select();
    expect(toolbar()).toHaveLength(1);
    await pointerDown(outsideNode, 2);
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
    await act(async () => modeButton('编辑').props.onClick());
    expect(view.root.findAllByProps({ 'data-testid': 'text-selection-surface' })).toHaveLength(0);
    await act(async () => view.root.findByType('textarea').props.onChange({ target: { value: 'Unsaved draft' } }));
    await act(async () => modeButton('阅读').props.onClick());
    await select();
    expect(toolbar()).toHaveLength(0);
  });

  it('syncs loadedFiles after saving workspace markdown so quoting uses the new server revision', async () => {
    const savedContent = 'Updated heading\n新保存内容\nTail';
    const nextRevision = '2027-01-02T01:23:45Z';
    const saveSpy = vi.spyOn(cuemeshClient, 'saveWorkspaceFile').mockResolvedValue({
      ...file,
      content: savedContent,
      updatedAt: nextRevision,
    });

    await act(async () => modeButton('编辑').props.onClick());
    await act(async () => view.root.findByType('textarea').props.onChange({ target: { value: savedContent } }));
    await act(async () => saveButton().props.onClick());
    expect(saveSpy).toHaveBeenCalledWith(file.path, savedContent);
    expect(useWorkbenchStore.getState().loadedFiles[file.path]).toMatchObject({
      path: file.path,
      content: savedContent,
      updatedAt: nextRevision,
    });

    await act(async () => modeButton('阅读').props.onClick());
    await select(textNode, textNode, '新保存内容');
    expect(toolbar()).toHaveLength(1);
    await act(async () => button('threadMenu.reference').props.onClick());
    expect(useWorkbenchStore.getState().quotedSelection).toBe(
      '新保存内容\n\n[Workspace document: notes.md; revision: ' + nextRevision + ']');
  });

  it('keeps quoting disabled when save fails or omits a server revision', async () => {
    const saveSpy = vi.spyOn(cuemeshClient, 'saveWorkspaceFile')
      .mockRejectedValueOnce(new Error('Disk full'))
      .mockResolvedValueOnce({ ...file, content: 'Saved without rev', updatedAt: '' });

    await act(async () => modeButton('编辑').props.onClick());
    await act(async () => view.root.findByType('textarea').props.onChange({ target: { value: 'Failed save text' } }));
    await act(async () => saveButton().props.onClick());
    expect(showToast).toHaveBeenCalledWith('Disk full');
    await act(async () => modeButton('阅读').props.onClick());
    await select(textNode, textNode, 'Failed save text');
    expect(toolbar()).toHaveLength(0);

    await act(async () => modeButton('编辑').props.onClick());
    await act(async () => view.root.findByType('textarea').props.onChange({ target: { value: 'Saved without rev' } }));
    await act(async () => saveButton().props.onClick());
    expect(saveSpy).toHaveBeenCalledTimes(2);
    expect(useWorkbenchStore.getState().loadedFiles[file.path].updatedAt).toBe(file.updatedAt);
    await act(async () => modeButton('阅读').props.onClick());
    await select(textNode, textNode, 'Saved without rev');
    expect(toolbar()).toHaveLength(0);
  });

  it('unwraps live-bridge envelopes and surfaces HTTP errors in cuemeshClient.saveWorkspaceFile', async () => {
    const savedPayload: LoadedWorkspaceFile = { ...file, content: 'Wrapped save', updatedAt: '2027-01-02T02:00:00Z' };
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, file: savedPayload }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(savedPayload), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: false, error: 'File outside editable workspace roots' }), { status: 400 }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(cuemeshClient.saveWorkspaceFile(file.path, 'Wrapped save')).resolves.toMatchObject({
      path: file.path,
      content: 'Wrapped save',
      updatedAt: '2027-01-02T02:00:00Z',
    });
    await expect(cuemeshClient.saveWorkspaceFile(file.path, 'Wrapped save')).resolves.toMatchObject({
      path: file.path,
      updatedAt: '2027-01-02T02:00:00Z',
    });
    await expect(cuemeshClient.saveWorkspaceFile('../escape.md', 'bad')).rejects.toThrow(
      'File outside editable workspace roots',
    );
  });

  it('dismisses the toolbar without unmounting RichMarkdown when conversation or revision scope changes', async () => {
    expect(markdownMounts).toBe(1);
    expect(markdownUnmounts).toBe(0);

    await select();
    expect(toolbar()).toHaveLength(1);
    await act(async () => useWorkbenchStore.setState({ activeThreadId: 'b', composerText: 'B draft' }));
    expect(toolbar()).toHaveLength(0);
    expect(markdownMounts).toBe(1);
    expect(markdownUnmounts).toBe(0);

    await select();
    expect(toolbar()).toHaveLength(1);
    await act(async () => useWorkbenchStore.setState(s => ({ draftGeneration: s.draftGeneration + 1 })));
    expect(toolbar()).toHaveLength(0);
    expect(markdownMounts).toBe(1);
    expect(markdownUnmounts).toBe(0);

    await select();
    expect(toolbar()).toHaveLength(1);
    await act(async () => useWorkbenchStore.setState({
      loadedFiles: { [file.path]: { ...file, updatedAt: '2027-01-02T03:00:00Z' } },
    }));
    expect(toolbar()).toHaveLength(0);
    expect(markdownMounts).toBe(1);
    expect(markdownUnmounts).toBe(0);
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

  it('provides localized chat.selectionAskQuestion strings across en-US, zh-CN, and ja-JP', () => {
    expect(enUS.chat.selectionAskQuestion).toBe('Explain this selection.');
    expect(zhCN.chat.selectionAskQuestion).toBeTruthy();
    expect(zhCN.chat.selectionAskQuestion).not.toBe(enUS.chat.selectionAskQuestion);
    expect(jaJP.chat.selectionAskQuestion).toBeTruthy();
    expect(jaJP.chat.selectionAskQuestion).not.toBe(enUS.chat.selectionAskQuestion);
  });
});
