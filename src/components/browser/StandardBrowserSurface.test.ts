import { act, createElement as h } from 'react';
import { create } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { StandardBrowserSurface } from './StandardBrowserSurface';

const browser = vi.hoisted(() => ({
  native: true, action: vi.fn(), sync: vi.fn(), open: vi.fn(), quote: vi.fn(),
  download: vi.fn().mockResolvedValue(null), reveal: vi.fn(), openFile: vi.fn(),
  events: new Map<string, (event: { payload: object }) => void>(),
}));
vi.mock('../../lib/useFirstUseLessons', () => ({ useMountedLesson: vi.fn() }));
vi.mock('../../api/workbenchCommands', () => ({
  isTauriRuntime: () => browser.native, embeddedBrowserAction: browser.action,
  syncEmbeddedBrowser: browser.sync, LIVE_BRIDGE_HTTP: 'http://127.0.0.1:17475',
  downloadBrowserUrl: browser.download, revealPathInExplorer: browser.reveal,
  openPathInOs: browser.openFile,
}));
vi.mock('@tauri-apps/api/event', () => ({
  listen: async (name: string, cb: (event: {payload:object}) => void) => {
    browser.events.set(name, cb);
    return () => browser.events.delete(name);
  },
}));
vi.mock('../../stores/useWorkbenchStore', () => ({
  useWorkbenchStore: () => ({
    theme:'dark', rightPaneCollapsed:false, runtimeConfig:{},
    openBrowserTab:browser.open, setQuotedSelection:browser.quote,
  }),
}));
vi.mock('../../stores/useBrowserSettingsStore', () => ({useBrowserSettingsStore: () => false}));
vi.mock('../WorkbenchAvatar', () => ({WorkbenchAvatar: () => null}));
vi.mock('react-i18next', () => ({useTranslation: () => ({t: (_: string, fallback: string) => fallback})}));

let tree: ReturnType<typeof create>;
const page = (url: string) => h(StandardBrowserSurface, {
  tab:{id:'tab', kind:'browser', fav:'', favBg:'', url, title:url},
  anyModalOpen:false, onOpenLightbox:vi.fn(),
});
const button = (title:string) => tree.root.findByProps({title});
const address = () => tree.root.findByType('input').props;
const historyChanged = (location:string, canGoBack:boolean, canGoForward:boolean) =>
  browser.events.get('embedded-browser://nav-state')!({payload:{location,canGoBack,canGoForward}});

beforeEach(() => {
  browser.native = true;
  vi.clearAllMocks();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
  vi.stubGlobal('window', {addEventListener:vi.fn(), removeEventListener:vi.fn(), setTimeout, clearTimeout});
  vi.stubGlobal('ResizeObserver',class { observe() {} disconnect() {} });
});
afterEach(async () => {
  await act(async () => tree?.unmount());
  browser.events.clear();
  vi.unstubAllGlobals();
});

async function openTwoPages() {
  await act(async () => {tree=create(page('https://example.test/one'));});
  await act(async () => {tree.update(page('https://example.test/two'));});
  browser.sync.mockClear();
  browser.action.mockClear();
}

it('moves once in native history and uses the confirmed URL without requesting a second navigation', async () => {
  await openTwoPages();
  await act(async () => { button('后退').props.onClick(); });
  expect(browser.action.mock.calls).toEqual([['back']]);
  await act(async () => historyChanged('https://example.test/redirect',false,true));
  expect(address().value).toBe('example.test/redirect');
  expect(button('后退').props.disabled).toBe(true);
  expect(button('前进').props.disabled).toBe(false);
  await act(async () => { button('前进').props.onClick(); });
  await act(async () => historyChanged('https://example.test/two',true,false));
  expect(button('前进').props.disabled).toBe(true);
  expect(address().value).toBe('example.test/two');
  expect(browser.action.mock.calls).toEqual([['back'],['forward']]);
  expect(browser.sync).not.toHaveBeenCalled();
  expect(browser.open).not.toHaveBeenCalled();
});

it('keeps an unfinished address separate from a committed redirect', async () => {
  await openTwoPages();
  await act(async () => { address().onFocus(); });
  await act(async () => { address().onChange({target:{value:'search draft'}}); });
  await act(async () => historyChanged('https://example.test/settled',true,false));
  expect(address().value).toBe('search draft');
  await act(async () => { address().onBlur(); });
  expect(address().value).toBe('example.test/settled');
});

it('web fallback opens the previous tab and never sends a native command', async () => {
  browser.native = false;
  await openTwoPages();
  await act(async () => {button('后退').props.onClick();});
  expect(browser.open).toHaveBeenCalledWith('https://example.test/one','example.test/one');
  expect(browser.action).not.toHaveBeenCalled();
});

it('handles native embedded browser downloads and toolbar download requests cleanly', async () => {
  await act(async () => { tree = create(page('http://127.0.0.1:3425/a/GuideKit.zip')); });
  const dlBtn = tree.root.findByProps({ 'data-testid': 'embedded-browser-download-btn' });
  await act(async () => { dlBtn.props.onClick(); });
  expect(browser.download).toHaveBeenCalledWith(
    'http://127.0.0.1:3425/a/GuideKit.zip',
    'GuideKit.zip',
  );

  const onDownload = browser.events.get('embedded-browser://download');
  expect(onDownload).toBeTruthy();
  await act(async () => {
    onDownload!({
      payload: {
        phase: 'completed',
        fileName: 'GuideKit.zip',
        path: 'C:/Users/demo/Downloads/GuideKit.zip',
        url: 'http://127.0.0.1:3425/a/GuideKit.zip',
        bytes: 4096,
        error: null,
      },
    });
  });

  const revealBtn = tree.root.findByProps({ 'data-testid': 'embedded-browser-download-reveal' });
  await act(async () => { revealBtn.props.onClick(); });
  expect(browser.reveal).toHaveBeenCalledWith('C:/Users/demo/Downloads/GuideKit.zip');
});

it('shows a timeout alert after 10 seconds, supports reload, and clears on nav-state load completion', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('window', {
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
  });
  try {
    const createNodeMock = (el: React.ReactElement) =>
      el.type === 'div'
        ? { getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }) }
        : null;
    await act(async () => { tree = create(page('https://example.test/slow'), { createNodeMock }); });
    expect(tree.root.findAllByProps({ role: 'alert' })).toHaveLength(0);
    expect(browser.sync).toHaveBeenLastCalledWith(expect.objectContaining({ visible: true }));

    await act(async () => { vi.advanceTimersByTime(10_000); });
    const alert = tree.root.findByProps({ role: 'alert' });
    expect(browser.sync).toHaveBeenLastCalledWith(expect.objectContaining({ visible: false }));
    const reloadBtn = alert.findByType('button');
    expect(reloadBtn.children).toEqual(['重新加载']);

    browser.action.mockClear();
    await act(async () => { reloadBtn.props.onClick(); });
    expect(browser.action).toHaveBeenCalledWith('reload');
    expect(tree.root.findAllByProps({ role: 'alert' })).toHaveLength(0);
    expect(browser.sync).toHaveBeenLastCalledWith(expect.objectContaining({ visible: true }));

    await act(async () => { vi.advanceTimersByTime(10_000); });
    expect(tree.root.findAllByProps({ role: 'alert' })).toHaveLength(1);
    expect(browser.sync).toHaveBeenLastCalledWith(expect.objectContaining({ visible: false }));

    await act(async () => {
      browser.events.get('embedded-browser://nav-state')!({
        payload: {
          location: 'https://example.test/slow',
          canGoBack: false,
          canGoForward: false,
          loading: false,
        },
      });
    });
    expect(tree.root.findAllByProps({ role: 'alert' })).toHaveLength(0);
    expect(browser.sync).toHaveBeenLastCalledWith(expect.objectContaining({ visible: true }));

    // Reload and finish early: timer must be cancelled so alert never appears.
    await act(async () => { button('重新加载').props.onClick(); });
    await act(async () => {
      browser.events.get('embedded-browser://nav-state')!({
        payload: {
          location: 'https://example.test/slow',
          canGoBack: false,
          canGoForward: false,
          loading: false,
        },
      });
    });
    await act(async () => { vi.advanceTimersByTime(10_000); });
    expect(tree.root.findAllByProps({ role: 'alert' })).toHaveLength(0);
  } finally {
    vi.useRealTimers();
  }
});

it('does not time out when returning to an already-loaded retained native page', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('window', {
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
  });
  browser.sync.mockResolvedValue(false);
  try {
    const createNodeMock = (el: React.ReactElement) =>
      el.type === 'div'
        ? { getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }) }
        : null;
    await act(async () => { tree = create(page('https://example.test/cached'), { createNodeMock }); });
    await act(async () => { vi.advanceTimersByTime(10_000); });
    expect(tree.root.findAllByProps({ role: 'alert' })).toHaveLength(0);
    expect(browser.sync).toHaveBeenLastCalledWith(expect.objectContaining({ visible: true }));
  } finally {
    browser.sync.mockReset();
    vi.useRealTimers();
  }
});
