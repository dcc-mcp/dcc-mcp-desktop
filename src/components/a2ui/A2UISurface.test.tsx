import { act, createElement as h } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { A2UISurface } from './A2UISurface';

const surface = (revision: number) => ({
  protocol: 'a2ui.v1' as const, surfaceId: 'review', revision, rootId: 'root', title: 'Review',
  components: [
    { id: 'root', type: 'Column' as const, props: {}, children: ['note', 'review'] },
    { id: 'note', type: 'TextField' as const, props: { text: 'Note', value: 'Initial' }, children: [] },
    { id: 'review', type: 'Button' as const, props: {}, children: [], action: { name: 'review' } },
  ],
});

let view: ReactTestRenderer | undefined;
afterEach(() => { act(() => view?.unmount()); view = undefined; });

it('keeps editable values per host scope and resets them when the scope changes', () => {
  const onAction = vi.fn();
  act(() => { view = create(h(A2UISurface, { surface: surface(1), scopeKey: 'session-one', onAction })); });
  const input = () => view!.root.findByType('input');
  act(() => input().props.onChange({ currentTarget: { value: 'Private edit' } }));
  act(() => view!.update(h(A2UISurface, { surface: surface(2), scopeKey: 'session-one', onAction })));
  expect(input().props.value).toBe('Private edit');
  act(() => view!.update(h(A2UISurface, { surface: surface(2), scopeKey: 'session-two', onAction })));
  expect(input().props.value).toBe('Initial');
  act(() => view!.root.findByType('button').props.onClick());
  expect(onAction).toHaveBeenCalledOnce();
});
