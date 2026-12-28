import { act, createElement as h, type ReactNode } from 'react';
import { create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AnchoredMicroTourPopover } from './AnchoredMicroTourPopover';

const tour = vi.hoisted(() => ({
  microTourOpen: true,
  microTourStep: 1,
  closeMicroTour: vi.fn(),
  setMicroTourStep: vi.fn(),
  setWorkbenchPanels: vi.fn(),
  pushOverlayOcclusion: vi.fn(),
  popOverlayOcclusion: vi.fn(),
  portal: vi.fn((node: ReactNode, _body: unknown) => node),
}));
vi.mock('react-dom', () => ({ createPortal: tour.portal }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('../../stores/useGuidanceStore', () => ({ useGuidanceStore: () => tour }));
vi.mock('../../stores/useWorkbenchStore', () => ({ useWorkbenchStore: { getState: () => tour } }));
vi.mock('../../windows/main/workbenchPanels', () => ({ setWorkbenchPanels: tour.setWorkbenchPanels }));

const rect = (left: number, top: number, width = 32, height = 30) =>
  ({ left, top, width, height, right: left + width, bottom: top + height });

let view: ReturnType<typeof create> | undefined;
beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); });
afterEach(() => {
  act(() => { view?.unmount(); });
  view = undefined;
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function dock() {
  const visual = Object.assign(new EventTarget(), { width: 380, height: 860, offsetLeft: 0, offsetTop: 0 });
  const win = Object.assign(new EventTarget(), {
    innerWidth: 380, innerHeight: 860, devicePixelRatio: 2, visualViewport: visual,
    requestAnimationFrame: vi.fn((_cb: FrameRequestCallback) => 7),
    cancelAnimationFrame: vi.fn(),
  });
  const lane = { parentElement: null };
  const toolbar = { parentElement: lane };
  function control(attributes: Record<string, string>, box = rect(174, 350)) {
    return {
      box, attributes, home: false, visible: true, ancestor: '', parentElement: toolbar,
      closest(selector: string) {
        if (selector === '[data-creative-home]') return this.home ? lane : null;
        return this.ancestor && selector.includes(this.ancestor) ? toolbar : null;
      },
      checkVisibility() { return this.visible; },
      getBoundingClientRect() { return this.box; },
      getAttribute: (key: string) => attributes[key] ?? null,
      hasAttribute: (key: string) => Object.hasOwn(attributes, key),
      setAttribute(key: string, value: string) { attributes[key] = value; },
      removeAttribute(key: string) { delete attributes[key]; },
    };
  }
  const controls: ReturnType<typeof control>[] = [];
  function add(attributes: Record<string, string>, box?: ReturnType<typeof rect>) {
    const button = control(attributes, box);
    controls.push(button);
    return button;
  }
  const doc = {
    body: {}, documentElement: {},
    querySelectorAll: vi.fn((selector: string) => controls.filter(({ attributes }) =>
      Object.entries(attributes).some(([key, value]) =>
        selector === `[${key}]` || selector === `[${key}="${value}"]`))),
  };
  const variables = new Map<string, string>();
  const content = { scrollHeight: 132 };
  const panel = {
    dataset: {} as Record<string, string>,
    style: {
      left: '', top: '', maxWidth: '',
      setProperty: (key: string, value: string) => variables.set(key, value),
    },
    firstElementChild: content,
    contains: (target: unknown) => target === panel || target === content,
    getBoundingClientRect: vi.fn(() => rect(0, 0, 312, 50)),
  };
  const observe = vi.fn();
  const disconnectSizes = vi.fn();
  const disconnectChanges = vi.fn();
  let resize!: () => void;
  let changes!: (records: { target: unknown }[]) => void;
  vi.stubGlobal('document', doc);
  vi.stubGlobal('window', win);
  vi.stubGlobal('ResizeObserver', class {
    constructor(cb: () => void) { resize = cb; }
    observe = observe;
    disconnect = disconnectSizes;
  });
  vi.stubGlobal('MutationObserver', class {
    constructor(cb: typeof changes) { changes = cb; }
    observe = vi.fn();
    disconnect = disconnectChanges;
  });
  function render(step: number, open = true) {
    tour.microTourStep = step;
    tour.microTourOpen = open;
    act(() => {
      if (view) view.update(h(AnchoredMicroTourPopover));
      else view = create(h(AnchoredMicroTourPopover), {
        createNodeMock: node => node.type === 'aside' ? panel : null,
      });
    });
  }
  function key(key: string, extra = {}, prevented = false) {
    const event = Object.assign(new Event('keydown', { cancelable: true }), { key, ...extra });
    if (prevented) event.preventDefault();
    act(() => { win.dispatchEvent(event); });
  }
  return {
    add, render, key, doc, win, visual, panel, variables, content, toolbar, lane,
    observe, disconnectSizes, disconnectChanges,
    resize: () => resize(),
    mutate: (target: unknown) => changes([{ target }]),
    flush: () => act(() => { win.requestAnimationFrame.mock.calls.at(-1)![0](16); }),
    dialog: () => view!.root.findByType('aside').props,
    description: () => view!.root.findByProps({ id: 'dcc-tour-description' }).children[0],
    primary: () => view!.root.findByProps({ 'data-testid': 'micro-tour-next-btn' }),
  };
}

describe('micro-tour portals in an adaptive dock', () => {
  it('places the model guide below the home button, above the chat composer, and tracks the real caret', () => {
    const d = dock();
    const model = d.add({ 'data-tour-anchor': 'model' });
    model.home = true;
    d.render(3);
    expect(tour.portal).toHaveBeenLastCalledWith(expect.anything(), d.doc.body);
    expect(d.dialog().style.visibility).toBe('visible');
    expect(d.panel.dataset.side).toBe('bottom');
    expect(d.panel.style.top).toBe('clamp(16px, 392px, 100dvh - min(134px, 100dvh - 32px) - 16px)');
    expect(d.panel.style.left).toBe('clamp(12px, 34px, 100dvw - min(312px, 100dvw - 24px) - 12px)');
    expect(d.panel.style.maxWidth).toBe('min(312px, 100dvw - 24px)');
    expect(d.variables.get('--tour-caret')).toBe('156px');
    expect(d.variables.get('--tour-height')).toBe('134px');
    for (const node of [d.panel, model, d.toolbar, d.lane]) expect(d.observe).toHaveBeenCalledWith(node);

    model.home = false;
    d.win.dispatchEvent(new Event('transitionend'));
    d.flush();
    expect(d.panel.dataset.side).toBe('top');
    expect(d.panel.style.top).toContain('204px');

    model.box = rect(290, 792, 38);
    d.resize();
    d.flush();
    expect(d.panel.style.left).toContain('56px');
    expect(d.panel.style.top).toContain('646px');
    expect(d.variables.get('--tour-caret')).toBe('253px');
    expect(model.hasAttribute('data-tour-highlight')).toBe(true);
  });

  it('coalesces visual viewport changes, ignores its own mutations and cancels queued placement on close', () => {
    const d = dock();
    const model = d.add({ 'data-tour-anchor': 'model' });
    d.render(3);
    d.mutate(d.content);
    expect(d.win.requestAnimationFrame).not.toHaveBeenCalled();
    Object.assign(d.visual, { offsetLeft: 30, offsetTop: 24, width: 280, height: 330 });
    model.box = rect(203, 273);
    d.content.scrollHeight = 400;
    d.visual.dispatchEvent(new Event('scroll'));
    d.visual.dispatchEvent(new Event('resize'));
    d.mutate(d.lane);
    d.resize();
    expect(d.win.requestAnimationFrame).toHaveBeenCalledOnce();
    d.flush();
    expect(d.panel.style.maxWidth).toBe('min(256px, 100dvw - 24px)');
    expect(d.panel.style.left).toContain('42px');
    expect(d.panel.style.top).toContain('40px');
    expect(d.variables.get('--tour-height')).toBe('221px');
    expect(d.variables.get('--tour-caret')).toBe('177px');

    d.visual.dispatchEvent(new Event('resize'));
    const pending = d.win.requestAnimationFrame.mock.calls.at(-1)![0];
    d.render(3, false);
    expect(view!.toJSON()).toBeNull();
    expect(d.win.cancelAnimationFrame).toHaveBeenCalledWith(7);
    expect(d.disconnectChanges).toHaveBeenCalledOnce();
    expect(d.disconnectSizes).toHaveBeenCalled();
    expect(model.hasAttribute('data-tour-highlight')).toBe(false);
    d.doc.querySelectorAll.mockClear();
    d.win.requestAnimationFrame.mockClear();
    pending(32);
    d.resize();
    d.visual.dispatchEvent(new Event('scroll'));
    expect(d.doc.querySelectorAll).not.toHaveBeenCalled();
    expect(d.win.requestAnimationFrame).not.toHaveBeenCalled();
    expect(tour.popOverlayOcclusion).toHaveBeenCalledOnce();
  });

  it('skips inactive and offscreen model buttons, yields to an open popup and retargets when the model returns', () => {
    const d = dock();
    const addModel = (box?: ReturnType<typeof rect>) => d.add({ 'data-tour-anchor': 'model' }, box);
    const inactive = ['[inert]', '[aria-hidden="true"]', '[hidden]'].map(ancestor => {
      const button = addModel();
      button.ancestor = ancestor;
      return button;
    });
    const hidden = addModel();
    hidden.visible = false;
    const clipped = [rect(0, 0, 0), rect(50, 18, 18, 0), rect(-40, 10), rect(385, 10), rect(12, -42), rect(12, 870)].map(addModel);
    const more = d.add({ 'data-tour-anchor': 'tools' }, rect(310, 792, 38));
    d.render(3);
    expect(d.description()).toBe('guidance.tour.step3More');
    expect(more.hasAttribute('data-tour-highlight')).toBe(true);
    for (const node of [...inactive, hidden, ...clipped]) expect(node.hasAttribute('data-tour-highlight')).toBe(false);

    more.setAttribute('aria-expanded', 'true');
    d.mutate(more);
    d.flush();
    expect(d.dialog().style.visibility).toBe('hidden');
    expect(more.hasAttribute('data-tour-highlight')).toBe(false);
    expect(tour.popOverlayOcclusion).toHaveBeenCalledOnce();
    d.key('Escape');
    expect(tour.closeMicroTour).not.toHaveBeenCalled();

    hidden.visible = true;
    d.mutate(hidden);
    d.flush();
    expect(d.dialog().style.visibility).toBe('visible');
    expect(d.description()).toBe('guidance.tour.step3Desc');
    expect(hidden.hasAttribute('data-tour-highlight')).toBe(true);
    expect(tour.pushOverlayOcclusion).toHaveBeenCalledTimes(2);
  });

  it('uses compact navigation and More, requests the split only on step two, and separates finish from dismissal', () => {
    const d = dock();
    const rail = d.add({ 'data-testid': 'compact-rail-new-chat' }, rect(12, 16));
    const more = d.add({ 'data-layout-more': '' }, rect(336, 16));
    d.add({ 'data-tour-anchor': 'model' }, rect(100, 700));
    d.render(1);
    expect(rail.hasAttribute('data-tour-highlight')).toBe(true);
    expect(d.dialog()['aria-label']).toBe('guidance.tour.step1Title');
    expect(d.description()).toBe('guidance.tour.step1Desc');
    act(() => { d.primary().props.onClick(); });
    expect(tour.setMicroTourStep).toHaveBeenCalledWith(2);
    expect(tour.setWorkbenchPanels).not.toHaveBeenCalled();
    d.render(2);
    expect(rail.hasAttribute('data-tour-highlight')).toBe(false);
    expect(more.hasAttribute('data-tour-highlight')).toBe(true);
    expect(d.description()).toBe('guidance.tour.step2More');
    expect(d.primary().children).toEqual(['guidance.tour.step2Action']);
    act(() => { d.primary().props.onClick(); });
    expect(tour.setWorkbenchPanels).toHaveBeenCalledWith({ rightPaneCollapsed: false });
    expect(tour.setMicroTourStep).toHaveBeenLastCalledWith(3);
    d.render(3);
    const back = view!.root.findAllByType('button').find(button => button.children[0] === 'guidance.tour.back');
    act(() => { back!.props.onClick(); });
    expect(tour.setMicroTourStep).toHaveBeenLastCalledWith(2);
    d.render(2);
    expect(tour.setWorkbenchPanels).toHaveBeenCalledOnce();
    act(() => { d.primary().props.onClick(); });
    expect(tour.setWorkbenchPanels).toHaveBeenCalledTimes(2);
    expect(tour.setWorkbenchPanels).toHaveBeenLastCalledWith({ rightPaneCollapsed: false });
    d.render(3);
    expect(d.primary().children).toEqual(['guidance.tour.finish']);
    act(() => { d.primary().props.onClick(); });
    expect(tour.closeMicroTour).toHaveBeenCalledWith(true);
  });

  it('does not request a portal or native occlusion until the document has a body', () => {
    const d = dock();
    vi.stubGlobal('document', undefined);
    d.render(1);
    expect(view!.toJSON()).toBeNull();
    vi.stubGlobal('document', { body: null });
    d.render(2);
    expect(view!.toJSON()).toBeNull();
    expect(tour.portal).not.toHaveBeenCalled();
    expect(tour.pushOverlayOcclusion).not.toHaveBeenCalled();
    d.key('Escape');
    expect(tour.closeMicroTour).not.toHaveBeenCalled();
  });

  it('stays passive without a target and ignores consumed Escape and IME events', () => {
    const d = dock();
    vi.stubGlobal('ResizeObserver', undefined);
    vi.stubGlobal('MutationObserver', undefined);
    Object.assign(d.win, { requestAnimationFrame: undefined, visualViewport: undefined });
    d.render(1);
    expect(d.dialog().style.visibility).toBe('hidden');
    expect(tour.pushOverlayOcclusion).not.toHaveBeenCalled();
    d.key('Escape');
    expect(tour.closeMicroTour).not.toHaveBeenCalled();
    d.add({ 'data-tour-anchor': 'new' }, rect(42, 16));
    act(() => { d.win.dispatchEvent(new Event('resize')); });
    expect(d.dialog().style.visibility).toBe('visible');
    d.key('Enter');
    d.key('Escape', {}, true);
    d.key('Escape', { isComposing: true });
    d.key('Escape', { keyCode: 229 });
    expect(tour.closeMicroTour).not.toHaveBeenCalled();
    d.key('Escape');
    expect(tour.closeMicroTour).toHaveBeenCalledWith(false);
    act(() => { view!.root.findByProps({ 'aria-label': 'guidance.common.close' }).props.onClick(); });
    expect(tour.closeMicroTour.mock.calls).toEqual([[false], [false]]);
    d.render(1, false);
    d.key('Escape');
    expect(tour.closeMicroTour).toHaveBeenCalledTimes(2);
  });
});
