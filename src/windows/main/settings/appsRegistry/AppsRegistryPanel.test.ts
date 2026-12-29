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
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Unexpected network'); }));
});
afterEach(() => {
  act(() => view?.unmount());
  expect(fetch).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});
const mount = (state: AppsRegistryViewState) => act(() => {
  view = create(createElement(AppsRegistryPanel, { state, onRefresh }));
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
    expect(markup()).toContain('Connection: Not required');
    expect(button('Register app').props.disabled).toBe(true);
  });

  it('filters the supplied view only and supports alias search', () => {
    mount(ready);
    act(() => button('Installed').props.onClick());
    expect(markup()).toContain('Private Editor');
    expect(markup()).not.toContain('Preview Job');
    act(() => button('Available').props.onClick());
    expect(markup()).toContain('Preview Job');
    act(() => view.root.findByType('input').props.onChange({ target: { value: 'PAINT' } }));
    expect(markup()).toContain('Private Editor');
    expect(markup()).not.toContain('Preview Job');
    act(() => button('Custom').props.onClick());
    expect(markup()).toContain('Private Editor');
    expect(onRefresh).not.toHaveBeenCalled();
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
