import { act, createElement } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { quitApp, windowHide } from '../../api/workbenchCommands';
import {
  closeDesktopExitModal,
  DesktopExitPromptModal,
  getDesktopCloseBehavior,
  openDesktopQuitConfirm,
  requestDesktopWindowClose,
} from './DesktopExitPrompt';

vi.mock('../../api/workbenchCommands', () => ({
  isTauriRuntime: () => true,
  quitApp: vi.fn(),
  windowHide: vi.fn(),
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

let view: ReactTestRenderer;
let preference: string | null;
let rejectQuit: (err: Error) => void;

beforeEach(() => {
  vi.clearAllMocks();
  preference = null;
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', { close: vi.fn() });
  vi.stubGlobal('localStorage', {
    getItem: () => preference,
    setItem: (_key: string, next: string) => { preference = next; },
  });
  vi.mocked(quitApp).mockImplementation(() => new Promise<void>((_, reject) => { rejectQuit = reject; }));
  act(() => { view = create(createElement(DesktopExitPromptModal)); });
});

afterEach(async () => {
  if (vi.mocked(quitApp).mock.calls.length) await act(async () => rejectQuit(new Error('unavailable')));
  act(() => { closeDesktopExitModal(); view.unmount(); });
  vi.unstubAllGlobals();
});

function choose(key: string) {
  const row = view.root.findAllByType('span').find(({ children }) => children[0] === 'desktopClose.' + key);
  expect(row).toBeDefined();
  act(() => row!.parent!.props.onClick());
}

it('sends one native request synchronously and dismisses before the native reply', async () => {
  act(requestDesktopWindowClose);
  act(() => view.root.findByType('input').props.onChange({ target: { checked: true } }));
  choose('quit');
  expect(getDesktopCloseBehavior()).toBe('quit_app');
  expect(quitApp).toHaveBeenCalledTimes(1);
  expect(view.toJSON()).toBeNull();
  act(openDesktopQuitConfirm);
  act(requestDesktopWindowClose);
  expect(view.toJSON()).toBeNull();
  expect(quitApp).toHaveBeenCalledTimes(1);
  await act(async () => rejectQuit(new Error('offline')));
  expect(view.root.findByProps({ role: 'alert' }).children).toEqual(['desktopClose.failed']);
  choose('retry');
  expect(quitApp).toHaveBeenCalledTimes(2);
  expect(windowHide).not.toHaveBeenCalled();
});

it('only remembers a selected action and leaves a tray instance running', () => {
  act(requestDesktopWindowClose);
  act(() => view.root.findByType('input').props.onChange({ target: { checked: true } }));
  act(closeDesktopExitModal);
  expect(preference).toBeNull();
  act(requestDesktopWindowClose);
  expect(view.root.findByType('input').props.checked).toBe(false);
  act(() => view.root.findByType('input').props.onChange({ target: { checked: true } }));
  choose('tray');
  expect(preference).toBe('minimize_to_tray');
  expect(view.toJSON()).toBeNull();
  act(requestDesktopWindowClose);
  expect(windowHide).toHaveBeenCalledTimes(2);
  expect(quitApp).not.toHaveBeenCalled();
});

it('respects explicit quit, cancel and an already confirmed close preference', () => {
  preference = 'quit_app';
  act(openDesktopQuitConfirm);
  expect(view.root.findAllByType('input')).toHaveLength(0);
  act(() => view.root.findByProps({ 'aria-label': 'desktopClose.cancel' }).props.onClick());
  expect(quitApp).not.toHaveBeenCalled();
  act(requestDesktopWindowClose);
  expect(quitApp).toHaveBeenCalledTimes(1);
  expect(view.toJSON()).toBeNull();
});
