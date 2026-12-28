import { act, createElement } from 'react';
import { create } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { usePanelContainer, usePanelWidths } from './usePanelWidths';
import { centerMinimum, drawerSize, HANDLE_SIZE, previewSize, sidebarMaximum } from './panelSizing';

const save = vi.fn();
let controls: ReturnType<typeof usePanelWidths>;
let container: ReturnType<typeof usePanelContainer>;
let view: ReturnType<typeof create>;
function Probe({ wide = false, width = 1600 }: { wide?: boolean; width?: number }) {
  controls = usePanelWidths({ layoutOverrides: { sidebarWidthPx: 248 }, updateLayoutOverride: save }, wide);
  container = usePanelContainer(width);
  return null;
}
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  act(() => { view = create(createElement(Probe)); });
});
afterEach(() => {
  act(() => view.unmount());
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it('previews locally, writes once on commit and restores the automatic layout on reset', () => {
  expect(controls.sidebar.width).toBe(248);
  act(() => controls.sidebar.handle.onDraggingChange(true));
  for (const width of [250, 255, 299, 320]) act(() => controls.sidebar.handle.onChange(width));
  expect(controls.sidebar.width).toBe(320);
  expect(controls.dragging).toBe(true);
  expect(save).not.toHaveBeenCalled();
  act(() => {
    controls.sidebar.handle.onCommit(320);
    controls.sidebar.handle.onDraggingChange(false);
  });
  expect(save).toHaveBeenCalledExactlyOnceWith({ sidebarWidthPx: 320 });
  expect(controls.dragging).toBe(false);
  act(() => controls.sidebar.handle.onReset());
  expect(save).toHaveBeenLastCalledWith({ sidebarWidthPx: undefined });
});

it('cancels without writing and gives wide preview a separate preference', () => {
  act(() => {
    controls.preview.handle.onDraggingChange(true);
    controls.preview.handle.onChange(540);
  });
  expect(controls.preview.width).toBe(540);
  act(() => controls.preview.handle.onDraggingChange(false));
  expect(controls.preview.width).toBeUndefined();
  expect(save).not.toHaveBeenCalled();
  act(() => controls.preview.handle.onCommit(510));
  expect(save).toHaveBeenLastCalledWith({ previewWidthPx: 510 });
  act(() => view.update(createElement(Probe, { wide: true })));
  act(() => controls.preview.handle.onCommit(713));
  expect(save).toHaveBeenLastCalledWith({ widePreviewWidthPx: 713 });
});

it('observes the row, ignores hidden zero widths and disconnects on removal', () => {
  let measure: () => void;
  const disconnect = vi.fn();
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { measure = callback; }
    observe() {}
    disconnect = disconnect;
  });
  const element = { clientWidth: 1040 };
  act(() => container.ref(element as HTMLDivElement));
  expect(container.width).toBe(1040);
  element.clientWidth = 0;
  act(() => measure());
  expect(container.width).toBe(1040);
  element.clientWidth = 1320;
  act(() => measure());
  expect(container.width).toBe(1320);
  act(() => view.update(createElement(Probe, { width: 380 })));
  expect(container.width).toBe(380);
  act(() => view.update(createElement(Probe, { width: 1440 })));
  expect(container.width).toBe(1320);
  act(() => container.ref(null));
  expect(disconnect).toHaveBeenCalledOnce();
  expect(save).not.toHaveBeenCalled();
});

it('uses automatic ratios only until a manual DCC or wide preview width is given', () => {
  expect(previewSize(1600, 48, false, false).value).toBe(800);
  expect(previewSize(1600, 48, false, true).value).toBe(864);
  expect(previewSize(1600, 48, true, true).value).toBe(1088);
  for (const wide of [false, true]) {
    expect(previewSize(1600, 48, wide, true, 540).value).toBe(540);
    const compact = previewSize(1080, 264 + HANDLE_SIZE, wide, true, 540);
    expect(compact.value).toBe(442);
    expect(previewSize(1600, 48, wide, true, 540).value).toBe(540);
  }
});

it('keeps the reading column usable across compact, docked, profiled and high-DPI widths', () => {
  for (let width = 720; width <= 2560; width += 4) {
    for (const fixed of [0, 48, 56, 48 + 344 + 8]) {
      const room = width - fixed - centerMinimum(width) - HANDLE_SIZE;
      const drawer = room >= 198 + 320 + HANDLE_SIZE;
      if (room < 280) continue;
      const reserved = fixed + (drawer ? sidebarMaximum(width, fixed, true) + HANDLE_SIZE : 0);
      const preview = previewSize(width, reserved, true, false, 4000);
      if (preview.value < 280 || width - reserved - HANDLE_SIZE - preview.value < centerMinimum(width)) {
        throw new Error('Invalid pane budget at ' + width + ' fixed=' + fixed);
      }
    }
  }
  expect(drawerSize(1440, 0, true, 236)).toBe(208);
  expect(drawerSize(1440, 0, true, 236, 264)).toBe(264);
  expect(drawerSize(1440, 0, true, 236, Number.NaN)).toBe(208);
});

it('reserves the wider native preview minimum when a non-chat sidebar stays docked', () => {
  const width = 1200;
  const left = drawerSize(width, 48, true, 236, 480, true);
  expect(left).toBe(sidebarMaximum(width, 48, true, true));
  const reserved = left + 48 + HANDLE_SIZE;
  expect(width - reserved - HANDLE_SIZE - 360).toBeGreaterThanOrEqual(centerMinimum(width));
});
