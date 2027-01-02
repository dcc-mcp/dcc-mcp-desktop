import { act, createElement as h } from 'react';
import { create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useExternalSessionsStore } from '../../stores/useExternalSessionsStore';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import { HybridComposer } from './HybridComposer';

vi.mock('react-i18next', async load => ({
  ...await load<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string) => key }),
}));

const initial = useWorkbenchStore.getState();
const external = useExternalSessionsStore.getState();
const sample = {
  path: '/workspace/scene.py', relativePath: 'scene.py', name: 'scene.py',
  ext: '.py', language: 'python', sizeBytes: 32, updatedAt: '', source: 'workspace' as const,
};
const attach = vi.fn();
let view: ReturnType<typeof create>;
const editor = () => view.root.findByType('textarea').props;
const menu = () => view.root.findAllByProps({ 'data-testid': 'composer-inline-menu' });
function press(key: string, nativeEvent = {}) {
  const event = { key, nativeEvent, preventDefault: vi.fn(), stopPropagation: vi.fn() };
  act(() => { editor().onKeyDown(event); });
  return event;
}
function typeDraft(value: string) {
  act(() => { editor().onChange({ target: { value } }); });
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', Object.assign(new EventTarget(), {
    setTimeout, clearTimeout, setInterval, clearInterval, innerWidth: 1080, innerHeight: 720,
    requestAnimationFrame: vi.fn(), cancelAnimationFrame: vi.fn(),
  }));
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() });
  useExternalSessionsStore.setState({ sessions: [], refreshSessions: vi.fn() });
  useWorkbenchStore.setState({
    activeThreadId: 'current', composerText: 'Review\n@scene', pendingFiles: [],
    workspaceFiles: [sample], attachWorkspaceFile: attach,
  });
  act(() => { view = create(h(HybridComposer)); });
});

afterEach(() => {
  act(() => { view?.unmount(); });
  useWorkbenchStore.setState(initial, true);
  useExternalSessionsStore.setState(external, true);
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('inline composer suggestions', () => {
  it('uses the SDK slash palette and lets the IME finish before choosing a local command', () => {
    typeDraft('/st');
    const row = () => view.root.findByProps({ 'data-slash-id': 'status' });
    expect(view.root.findByProps({ 'data-slot': 'slash-palette' }).props.role).toBe('listbox');
    expect(row().props['aria-selected']).toBe(true);
    press('ArrowDown');
    expect(row().props['aria-selected']).toBe(false);
    act(() => row().props.onMouseEnter());
    expect(row().props['aria-selected']).toBe(true);
    press('Enter', { keyCode: 229 });
    expect(editor().value).toBe('/st');
    expect(view.root.findAllByProps({ 'data-slot': 'composer-status-tray' })).toHaveLength(0);
    expect(press('Tab').preventDefault).toHaveBeenCalledOnce();
    expect(editor().value).toBe('');
    expect(view.root.findByProps({ 'data-slot': 'composer-status-tray' })).toBeTruthy();
  });

  it('resets the highlighted SDK command when the query changes', () => {
    typeDraft('/');
    press('ArrowDown');
    typeDraft('/st');
    expect(view.root.findByProps({ 'data-slash-id': 'status' }).props['aria-selected']).toBe(true);
    press('Enter');
    expect(view.root.findByProps({ 'data-slot': 'composer-status-tray' })).toBeTruthy();
  });

  it('dismisses only the topmost inline palette when status is already open', () => {
    typeDraft('/status');
    press('Tab');
    typeDraft('/st');
    const event = press('Escape');
    if (!event.stopPropagation.mock.calls.length) {
      act(() => { window.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Escape' })); });
    }
    expect(view.root.findAllByProps({ 'data-slot': 'slash-palette' })).toHaveLength(0);
    expect(view.root.findByProps({ 'data-slot': 'composer-status-tray' })).toBeTruthy();
  });

  it('still offers host-specific DCC setup entries and dismisses them locally', () => {
    typeDraft('/setup-maya');
    expect(menu()).toHaveLength(1);
    expect(view.root.findAllByProps({ 'data-slot': 'slash-palette' })).toHaveLength(0);
    press('Escape');
    expect(menu()).toHaveLength(0);
    expect(editor().value).toBe('/setup-maya');
  });

  it('dismisses only the menu, then reopens it after another edit', () => {
    expect(menu()).toHaveLength(1);
    const revision = useWorkbenchStore.getState().composerRevision;
    expect(press('Escape').preventDefault).toHaveBeenCalledOnce();
    expect(menu()).toHaveLength(0);
    expect(editor().value).toBe('Review\n@scene');
    expect(useWorkbenchStore.getState().composerRevision).toBe(revision);
    expect(attach).not.toHaveBeenCalled();
    typeDraft('Review\n@scene.');
    typeDraft('Review\n@scene');
    expect(menu()).toHaveLength(1);
  });

  it('keeps dismissal local to the current conversation', () => {
    press('Escape');
    act(() => { useWorkbenchStore.setState({ activeThreadId: 'other', composerText: 'Review\n@scene' }); });
    expect(menu()).toHaveLength(1);
  });

  it.each(['Enter', 'Tab'])('preserves the preceding line break on %s', key => {
    press(key, { keyCode: 229 });
    expect(attach).not.toHaveBeenCalled();
    press(key);
    expect(attach).toHaveBeenCalledExactlyOnceWith(sample);
    expect(editor().value).toBe('Review\n');
  });
});
