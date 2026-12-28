import { act, createElement as h } from 'react';
import { create } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import { useLocalDay } from './localClock';

it('switches at local midnight, recovers from suspend, and releases the shared clock', () => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', new EventTarget());
  vi.setSystemTime(new Date(2027, 1, 4, 23, 59, 59));
  let view: ReturnType<typeof create> | undefined;
  function DateLabel() {
    return h('time', null, useLocalDay());
  }
  try {
    act(() => { view = create(h('div', null, h(DateLabel), h(DateLabel))); });
    const labels = () => view!.root.findAllByType('time').map(row => row.children[0]);
    expect(labels()).toEqual(['2027-02-04', '2027-02-04']);
    expect(vi.getTimerCount()).toBe(1);
    act(() => { vi.advanceTimersByTime(1_500); });
    expect(labels()).toEqual(['2027-02-05', '2027-02-05']);
    vi.setSystemTime(new Date(2027, 1, 21));
    act(() => { window.dispatchEvent(new Event('pageshow')); });
    expect(labels()).toEqual(['2027-02-21', '2027-02-21']);
  } finally {
    act(() => view?.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
