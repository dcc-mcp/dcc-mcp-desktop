import { act, createElement } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppsRegistryPanel, type AppsRegistryViewState } from './AppsRegistryPanel';

const ready: AppsRegistryViewState = {
  kind: 'ready',
  nodeLabel: 'Fixture node',
  applications: [
    {
      id: 'editor-fixture', name: 'Private Editor', aliases: ['paint'], custom: true,
      sourceLabel: 'Owner registration', evidence: {
        discovery: 'confirmed', installation: 'confirmed', authorization: 'denied',
        connection: 'unconfirmed', capability: 'unconfirmed',
      },
    },
    {
      id: 'job-fixture', name: 'Preview Job', aliases: ['encode'], custom: false,
      sourceLabel: 'Provider inventory', evidence: {
        discovery: 'confirmed', installation: 'unconfirmed', authorization: 'unconfirmed',
        connection: 'not-required', capability: 'unconfirmed',
      },
    },
  ],
};
let view: ReactTestRenderer;
const onRefresh = vi.fn();
let resizeCallback: ResizeObserverCallback;
const disconnect = vi.fn();
const resize = (width: number) => act(() => resizeCallback(
  [{ contentRect: { width } } as ResizeObserverEntry], {} as ResizeObserver,
));
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: ResizeObserverCallback) { resizeCallback = callback; }
    observe() {}
    disconnect = disconnect;
  });
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Unexpected network'); }));
});
afterEach(() => {
  act(() => view?.unmount());
  expect(fetch).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});
const mount = (state: AppsRegistryViewState, width = 900) => act(() => {
  view = create(createElement(AppsRegistryPanel, { state, onRefresh }), {
    createNodeMock: element => element.props.className === 'apps-registry-toolbar'
      ? { getBoundingClientRect: () => ({ width }) } : null,
  });
});
const markup = () => JSON.stringify(view.toJSON());
const button = (label: string) => view.root.findAllByType('button').find(
  b => b.props['aria-label'] === label,
)!;

describe('Apps settings projection fixture', () => {
  it.each(['unsupported', 'disconnected', 'loading', 'error'] as const)('is fail-closed for %s', kind => {
    mount({ kind });
    expect(markup()).not.toContain('Private Editor');
    expect(markup()).not.toContain('Preview Job');
    expect(button('Register app').props.disabled).toBe(true);
    expect(markup()).not.toContain('All apps are ready');
  });

  it('shows independent evidence, not success inferred from detection or launch', () => {
    mount(ready);
    expect(markup()).toContain('Fixture node');
    expect(markup()).toContain('Private Editor');
    expect(markup()).toContain('Authorization: Denied');
    expect(markup()).toContain('Capability: Not confirmed');
    act(() => button('Inspect Preview Job').props.onClick());
    expect(markup()).toContain('Connection: Not required');
    expect(button('Register app').props.disabled).toBe(true);
  });

  it('filters the supplied view only and supports alias search', () => {
    mount(ready);
    act(() => button('Installed').props.onClick());
    expect(markup()).toContain('Private Editor');
    expect(markup()).not.toContain('Preview Job');
    act(() => button('Discovered').props.onClick());
    expect(markup()).toContain('Preview Job');
    act(() => view.root.findByType('input').props.onChange({ target: { value: 'PAINT' } }));
    expect(markup()).toContain('Private Editor');
    expect(markup()).not.toContain('Preview Job');
    act(() => button('Custom').props.onClick());
    expect(markup()).toContain('Private Editor');
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it('opens the selected application evidence without changing authority or invoking actions', () => {
    mount(ready);
    expect(button('Inspect Private Editor').props['aria-pressed']).toBe(true);
    expect(button('Inspect Preview Job').props['aria-pressed']).toBe(false);
    act(() => button('Inspect Preview Job').props.onClick());
    expect(button('Inspect Private Editor').props['aria-pressed']).toBe(false);
    expect(button('Inspect Preview Job').props['aria-pressed']).toBe(true);
    expect(markup()).toContain('Connection: Not required');
    expect(markup()).toContain('Capability: Not confirmed');
    expect(markup()).not.toContain('Authorization: Denied');
    expect(onRefresh).not.toHaveBeenCalled();
    expect(button('Register app').props.disabled).toBe(true);
  });

  it('keeps the selected evidence in the visible filtered list, with a safe empty state and clear search', () => {
    mount(ready);
    act(() => button('Inspect Preview Job').props.onClick());
    act(() => button('Installed').props.onClick());
    expect(markup()).not.toContain('Preview Job');
    expect(button('Inspect Private Editor').props['aria-pressed']).toBe(true);
    act(() => view.root.findByType('input').props.onChange({ target: { value: 'not-a-match' } }));
    expect(markup()).toContain('No matching applications.');
    expect(markup()).not.toContain('Authorization: Denied');
    act(() => button('Clear search').props.onClick());
    expect(view.root.findByType('input').props.value).toBe('');
    expect(button('Inspect Private Editor').props['aria-pressed']).toBe(true);
  });

  it('never keeps evidence for a removed selection or for a prior disconnected snapshot', () => {
    mount(ready);
    act(() => button('Inspect Preview Job').props.onClick());
    if (ready.kind !== 'ready') throw Error('Invalid fixture');
    act(() => view.update(createElement(AppsRegistryPanel, {
      state: { ...ready, applications: ready.applications.slice(0, 1) }, onRefresh,
    })));
    expect(markup()).not.toContain('Preview Job');
    expect(button('Inspect Private Editor').props['aria-pressed']).toBe(true);
    act(() => view.update(createElement(AppsRegistryPanel, { state: { kind: 'unsupported' }, onRefresh })));
    expect(markup()).not.toContain('Private Editor');
    expect(markup()).not.toContain('Authorization: Denied');
  });

  it('restores focus and closes all compact evidence without selecting another row', () => {
    mount(ready, 380);
    expect(button('Inspect Private Editor').props['aria-expanded']).toBe(false);
    expect(button('Inspect Preview Job').props['aria-expanded']).toBe(false);
    expect(markup()).not.toContain('Authorization: Denied');
    act(() => button('Inspect Preview Job').props.onClick());
    const focus = vi.fn();
    act(() => button('Close details').props.onClick({
      currentTarget: { closest: () => ({ querySelector: () => ({ focus }) }) },
    }));
    expect(focus).toHaveBeenCalledOnce();
    expect(button('Inspect Private Editor').props['aria-expanded']).toBe(false);
    expect(button('Inspect Preview Job').props['aria-expanded']).toBe(false);
    expect(button('Inspect Private Editor').props['aria-pressed']).toBeUndefined();
    expect(markup()).not.toContain('Capability: Not confirmed');
    expect(view.root.findAllByType('button').some(b => b.props['aria-label'] === 'Close details')).toBe(false);
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it('keeps responsive selection truthful across the container breakpoint', () => {
    mount(ready, 779);
    const job = 'Inspect Preview Job';
    expect(button(job).props['aria-expanded']).toBe(false);
    resize(780);
    expect(button('Inspect Private Editor').props['aria-pressed']).toBe(true);
    expect(button(job).props['aria-expanded']).toBeUndefined();
    resize(779);
    expect(button('Inspect Private Editor').props['aria-expanded']).toBe(false);
    act(() => button(job).props.onClick());
    expect(button(job).props['aria-expanded']).toBe(true);
    expect(markup()).toContain('Connection: Not required');
    resize(780);
    expect(button(job).props['aria-pressed']).toBe(true);
    expect(markup()).not.toContain('Close details');
    resize(779);
    expect(button(job).props['aria-expanded']).toBe(true);
    expect(markup()).toContain('Close details');
    act(() => button(job).props.onClick());
    expect(button(job).props['aria-expanded']).toBe(false);
    expect(markup()).not.toContain('Connection: Not required');
    act(() => view.update(createElement(AppsRegistryPanel, { state: { kind: 'disconnected' }, onRefresh })));
    expect(disconnect).toHaveBeenCalledOnce();
  });

  it('uses the existing exact catalog mark only with explicit presentation identity', () => {
    if (ready.kind !== 'ready') throw Error('Invalid fixture');
    const app = ready.applications[0];
    mount({
      ...ready,
      applications: [
        { ...app, id: 'catalog-fixture', name: 'Blender', brandCatalogId: 'blender' },
        { ...app, id: 'unmapped-fixture', name: 'Maya', brandCatalogId: 'autodesk maya' },
        { ...app, id: 'name-only-fixture', name: 'Houdini' },
      ],
    });
    const images = view.root.findAllByType('img');
    expect(images.length).toBeGreaterThan(0);
    expect(images.every(image => image.props.src === '/dcc-logos/blender.svg')).toBe(true);
    expect(images.every(image => image.props.alt === '')).toBe(true);
    expect(markup()).not.toContain('/dcc-logos/maya.svg');
    expect(markup()).not.toContain('/dcc-logos/houdini.svg');
    expect(button('Register app').props.disabled).toBe(true);
  });

  it('discards supplied app rows on peer disconnect and delegates refresh alone', () => {
    mount(ready);
    act(() => view.update(createElement(AppsRegistryPanel, { state: { kind: 'disconnected' }, onRefresh })));
    expect(markup()).not.toContain('Private Editor');
    act(() => button('Refresh status').props.onClick());
    expect(onRefresh).toHaveBeenCalledOnce();
    expect(button('Register app').props.disabled).toBe(true);
  });
});
