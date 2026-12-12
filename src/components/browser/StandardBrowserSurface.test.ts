import { act, createElement as h } from 'react';
import { create } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { StandardBrowserSurface } from './StandardBrowserSurface';

const browser = vi.hoisted(() => ({
  native: true, action: vi.fn(), sync: vi.fn(), open: vi.fn(), quote: vi.fn(),
  events: new Map<string, (event: { payload: object }) => void>(),
}));
vi.mock('../../api/workbenchCommands', () => ({
  isTauriRuntime: () => browser.native, embeddedBrowserAction: browser.action,
  syncEmbeddedBrowser: browser.sync, LIVE_BRIDGE_HTTP: 'http://127.0.0.1:17475',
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
