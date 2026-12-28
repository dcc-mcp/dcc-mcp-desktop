import { act, createElement } from 'react';
import { create } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { WorkspaceLayoutOverrides } from '../../config/workspaceModes';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import { panelHeight, usePanelHeight } from './panelHeight';

vi.mock('../../stores/useWorkbenchStore', async () => ({
  useWorkbenchStore: (await import('zustand')).create(() => ({})),
}));

const save = vi.fn((patch: WorkspaceLayoutOverrides) => {
  useWorkbenchStore.setState(state => ({ layoutOverrides: { ...state.layoutOverrides, ...patch } }));
});
let view: ReturnType<typeof create>;
let sidebar: ReturnType<typeof usePanelHeight>;
let composer: ReturnType<typeof usePanelHeight>;

function Panels({ available, natural }: { available: number; natural?: number }) {
  sidebar = usePanelHeight('stackedSidebarHeightPx', available);
  composer = usePanelHeight('composerHeightPx', available, natural);
  return null;
}

function resize(available: number, natural?: number) {
  act(() => {
    const element = createElement(Panels, { available, natural });
    if (view) view.update(element);
    else view = create(element);
  });
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  useWorkbenchStore.setState({
    layoutOverrides: { stackedSidebarHeightPx: 370, composerHeightPx: 138 },
    updateLayoutOverride: save,
  });
});

afterEach(() => {
  act(() => view?.unmount());
  view = undefined;
  save.mockClear();
  vi.unstubAllGlobals();
});

it('keeps a drag local while the window shrinks and cancels to the latest stored preference', () => {
  resize(900);
  act(() => {
    sidebar.handle.onDraggingChange(true);
    sidebar.handle.onChange(510);
  });
  expect(sidebar).toMatchObject({ dragging: true, value: 510 });
  expect(composer).toMatchObject({ dragging: false, value: 138 });
  resize(300);
  expect(sidebar).toMatchObject({ dragging: true, value: 132, max: 132 });
  act(() => {
    useWorkbenchStore.setState({ layoutOverrides: { stackedSidebarHeightPx: 346, composerHeightPx: 112 } });
  });
  resize(900);
  expect(sidebar.value).toBe(510);
  expect(composer.value).toBe(112);
  act(() => sidebar.handle.onDraggingChange(false));
  expect(sidebar).toMatchObject({ dragging: false, value: 346 });
  expect(save).not.toHaveBeenCalled();
});

it('commits the released height once, then resets just the composer to follow its text again', () => {
  resize(900, 76);
  act(() => {
    composer.handle.onDraggingChange(true);
    composer.handle.onChange(254);
  });
  expect(composer.value).toBe(254);
  expect(save).not.toHaveBeenCalled();
  act(() => {
    composer.handle.onCommit(284);
    composer.handle.onDraggingChange(false);
  });
  expect(save).toHaveBeenCalledExactlyOnceWith({ composerHeightPx: 284 });
  resize(230, 380);
  expect(composer.value).toBe(74);
  resize(900, 380);
  expect(composer.value).toBe(284);
  act(() => composer.handle.onReset());
  expect(save.mock.calls).toStrictEqual([[{ composerHeightPx: 284 }], [{ composerHeightPx: undefined }]]);
  expect(composer.value).toBe(180);
  resize(900, 47);
  expect(composer.value).toBe(47);
  resize(900);
  expect(composer.value).toBe(26);
  expect(sidebar.value).toBe(370);
});

it('rounds to usable pixels and bounds invalid preferences without modifying saved state', () => {
  expect(panelHeight(801.99, 'stackedPreviewHeightPx')).toEqual({ min: 96, max: 521, value: 320 });
  expect(panelHeight(-1, 'stackedSidebarHeightPx', undefined, 420)).toEqual({ min: 0, max: 0, value: 0 });
  expect(panelHeight(301.8, 'composerHeightPx', 251)).toEqual({ min: 26, max: 145, value: 145 });
  useWorkbenchStore.setState({
    layoutOverrides: { stackedSidebarHeightPx: Number.POSITIVE_INFINITY, composerHeightPx: Number.NaN },
  });
  resize(800, 88);
  expect(sidebar.value).toBe(96);
  expect(composer.value).toBe(26);
  expect(save).not.toHaveBeenCalled();
});
