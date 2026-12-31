import { act, createElement as h, StrictMode } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useWorkbenchStore as store } from '../../../stores/useWorkbenchStore';
import { temporaryLifetime, type TemporaryTarget } from '../../../api/temporaryConversation';
import TemporaryConversation from './TemporaryConversation';
import { TemporaryEntry } from './TemporaryEntry';

const { open, send, close, enrolled } = vi.hoisted(() => ({
  open: vi.fn(), send: vi.fn(), close: vi.fn(), enrolled: vi.fn(),
}));
vi.mock('../../../api/temporaryConversation', async load => ({
  ...await load<typeof import('../../../api/temporaryConversation')>(),
  temporaryAgentEnrolled: enrolled,
  TemporaryChat: class { open = open; send = send; close = close; },
}));
vi.mock('react-i18next', async original => ({
  ...await original<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string) => key }),
}));

const target: TemporaryTarget = {
  connection: 4, origin: 'http://127.0.0.1:8081', agent: 'codex', model: 'flash', label: 'Example',
};
const initial = store.getState();
const dismiss = vi.fn();
const showModal = vi.fn();
const focus = vi.fn();
const disk = vi.fn();
const sendPrompt = vi.fn();
const editor = () => view!.root.findByType('textarea').props;
const button = (name: string) => view!.root.findByProps({ 'aria-label': 'temporary.' + name }).props;
let view: ReactTestRenderer | null;
async function mount(strict = false) {
  const node = h(TemporaryConversation, { target, dismiss });
  await act(async () => {
    view = create(strict ? h(StrictMode, null, node) : node, {
      createNodeMock: element => element.type === 'dialog' ? { showModal, close: vi.fn() } : { focus },
    });
  });
}
function unmount() {
  act(() => { view?.unmount(); });
  view = null;
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', Object.assign(new EventTarget(), { setTimeout, clearTimeout }));
  vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
  vi.stubGlobal('localStorage', { setItem: disk });
  store.setState({ composerText: 'other draft', sendPrompt, pendingFiles: [] });
  open.mockResolvedValue(undefined);
  send.mockResolvedValue('<img src="https://example.org">');
});
afterEach(() => {
  unmount();
  store.setState(initial, true);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe('temporary conversation controls', () => {
  it('keeps enrollment local to the active selection, without opening a thread or accepting a late result', async () => {
    let resolve!: (eligible: boolean) => void;
    const selected = vi.fn();
    const menu = (scope: string, agent = target.agent) => h(TemporaryEntry, {
      scope, agent, connection: target.connection, origin: target.origin, onOpen: selected,
    });
    enrolled.mockImplementationOnce(() => new Promise<boolean>(done => { resolve = done; }))
      .mockResolvedValueOnce(false).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    await act(async () => { view = create(menu('original')); });
    expect(view!.toJSON()).toBeNull();
    await act(async () => { view!.update(menu('other', 'other')); });
    await act(async () => { resolve(true); });
    expect(view!.toJSON()).toBeNull();
    await act(async () => { view!.update(menu('original')); });
    expect(open).not.toHaveBeenCalled();
    expect(selected).not.toHaveBeenCalled();
    act(() => { view!.root.findByProps({ 'data-testid': 'temporary-chat' }).props.onClick(); });
    expect(selected).toHaveBeenCalledOnce();
    await act(async () => { view!.update(menu('different-model')); });
    expect(view!.toJSON()).toBeNull();
    expect(enrolled).toHaveBeenCalledTimes(4);
    expect(send).not.toHaveBeenCalled();
  });

  it('renders plain text and never passes the temporary draft to normal chat, Markdown or storage', async () => {
    await mount(true);
    expect(open).toHaveBeenCalledOnce();
    expect(focus).toHaveBeenCalled();
    expect(store.getState().overlayOcclusionCount).toBe(initial.overlayOcclusionCount + 1);
    expect(button('send').disabled).toBe(true);
    act(() => editor().onChange({ currentTarget: { value: 'rehearsal text' } }));
    const key = { key: 'Enter', nativeEvent: { isComposing: true }, preventDefault: vi.fn() };
    act(() => editor().onKeyDown(key));
    expect(send).not.toHaveBeenCalled();
    await act(async () => {
      const click = button('send').onClick;
      click();
      click();
    });
    expect(send).toHaveBeenCalledExactlyOnceWith('rehearsal text');
    expect(view!.root.findByProps({ 'data-speaker': 'assistant' }).children).toEqual(['<img src="https://example.org">']);
    expect(view!.root.findAllByType('img')).toHaveLength(0);
    expect(store.getState().composerText).toBe('other draft');
    expect(sendPrompt).not.toHaveBeenCalled();
    expect(disk).not.toHaveBeenCalled();
    expect(editor().value).toBe('');
    const previous = close.mock.calls.length;
    unmount();
    expect(close).toHaveBeenCalledTimes(previous + 1);
    expect(store.getState().overlayOcclusionCount).toBe(initial.overlayOcclusionCount);
  });

  it('keeps clipboard, attachment drops and keyboard shortcuts out of the ordinary composer', async () => {
    await mount();
    const modal = view!.root.findByType('dialog').props;
    const event = () => ({ stopPropagation: vi.fn(), preventDefault: vi.fn() });
    const paste = event(), drop = event(), shortcut = event(), escape = event();
    act(() => {
      modal.onPaste(paste);
      modal.onDrop(drop);
      modal.onKeyDown(shortcut);
      modal.onCancel(escape);
    });
    expect(paste.stopPropagation).toHaveBeenCalledOnce();
    expect(paste.preventDefault).not.toHaveBeenCalled();
    expect(drop.stopPropagation).toHaveBeenCalledOnce();
    expect(drop.preventDefault).toHaveBeenCalledOnce();
    expect(shortcut.stopPropagation).toHaveBeenCalledOnce();
    expect(escape.preventDefault).toHaveBeenCalledOnce();
    expect(dismiss).toHaveBeenCalledOnce();
    expect(sendPrompt).not.toHaveBeenCalled();
    expect(store.getState().pendingFiles).toEqual([]);
    expect(store.getState().composerText).toBe('other draft');
  });

  it('does not submit text again once the private thread reaches its limit', async () => {
    await mount();
    for (let turn = 0; turn < 32; turn++) {
      act(() => editor().onChange({ currentTarget: { value: 'local ' + turn } }));
      await act(async () => { button('send').onClick(); });
    }
    expect(send).toHaveBeenCalledTimes(32);
    expect(view!.root.findAllByType('textarea')).toHaveLength(0);
    expect(view!.root.findByProps({ role: 'status' }).children).toEqual(['temporary.limit']);
    expect(close).toHaveBeenCalledOnce();
    expect(sendPrompt).not.toHaveBeenCalled();
  });

  it('does not present an editor without a verified native handshake', async () => {
    open.mockRejectedValueOnce('isolation');
    await mount();
    expect(view!.root.findAllByType('textarea')).toHaveLength(0);
    expect(view!.root.findByProps({ role: 'alert' }).children).toEqual(['temporary.isolation']);
    act(() => button('close').onClick());
    expect(dismiss).toHaveBeenCalledOnce();
  });

  it('prevents IME, repeats and oversized input from submitting before an explicit Enter', async () => {
    await mount();
    act(() => editor().onChange({ currentTarget: { value: '長'.repeat(12000) } }));
    expect(button('send').disabled).toBe(true);
    act(() => editor().onChange({ currentTarget: { value: 'ready' } }));
    const enter = { key: 'Enter', nativeEvent: {}, preventDefault: vi.fn() };
    act(() => {
      editor().onKeyDown({ ...enter, shiftKey: true });
      editor().onKeyDown({ ...enter, nativeEvent: { keyCode: 229 } });
      editor().onKeyDown({ ...enter, repeat: true });
    });
    expect(send).not.toHaveBeenCalled();
    send.mockRejectedValueOnce('delivery');
    await act(async () => { editor().onKeyDown(enter); });
    expect(send).toHaveBeenCalledExactlyOnceWith('ready');
    expect(view!.root.findByProps({ role: 'alert' }).children).toEqual(['temporary.delivery']);
    expect(view!.root.findAllByType('textarea')).toHaveLength(0);
  });

  it('clears on a hidden window without losing the ordinary draft', async () => {
    await mount();
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(dismiss).not.toHaveBeenCalled();
    Object.assign(document, { visibilityState: 'hidden' });
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(dismiss).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
    expect(store.getState().composerText).toBe('other draft');
  });

  it('cleans up on expiry and navigation and ignores a late response', async () => {
    await mount();
    let finish!: (value: string) => void;
    send.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    act(() => editor().onChange({ currentTarget: { value: 'local' } }));
    act(() => button('send').onClick());
    expect(editor().disabled).toBe(true);
    act(() => { window.dispatchEvent(new Event('pagehide')); });
    expect(close).toHaveBeenCalled();
    expect(dismiss).toHaveBeenCalled();
    unmount();
    await act(async () => { finish('late'); });
    expect(store.getState().composerText).toBe('other draft');
    dismiss.mockClear();
    await mount();
    act(() => { vi.advanceTimersByTime(temporaryLifetime - 1); });
    expect(dismiss).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(1); });
    expect(dismiss).toHaveBeenCalledOnce();
  });
});
