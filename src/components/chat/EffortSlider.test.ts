import { act, createElement as h } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EffortSlider } from './EffortSlider';
import { effortLabel } from '../../lib/effortScale';

const levels = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
const options = levels.map(value => ({ value, label: value }));
const write = vi.fn();
let view: ReactTestRenderer;
const input = () => view.root.findByProps({ type: 'range' }).props;
const render = (value = 'medium', disabled = false) => h(EffortSlider, {
  options, value, label: 'Effort', disabled, onCommit: write,
});
const element = {
  focus: vi.fn(), setPointerCapture: vi.fn(), hasPointerCapture: () => true, releasePointerCapture: vi.fn(),
  getBoundingClientRect: () => ({ left: 0, width: 306 }),
};
const pointer = (x: number, pointerId = 1) => ({
  pointerId, clientX: x, currentTarget: element, button: 0, preventDefault: vi.fn(),
});

describe('reasoning effort', () => {
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    act(() => { view = create(render()); });
  });
  afterEach(() => {
    act(() => view.unmount());
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('steps at the real track coordinates, previews without writing and commits on release', () => {
    expect(input().value).toBe(3);
    act(() => input().onPointerDown(pointer(-100)));
    expect(input()['aria-valuetext']).toBe('None');
    for (let index = 0; index < options.length; ++index) {
      act(() => input().onPointerMove(pointer(13 + index * 40)));
      expect(input().value).toBe(index);
      expect(view.root.findByType('output').children.join('')).toBe(effortLabel(options[index]));
      expect(view.root.findByType('fieldset').props.style['--effort-position']).toBe(index / 7);
    }
    act(() => input().onPointerMove(pointer(0, 2)));
    expect(input().value).toBe(7);
    expect(write).not.toHaveBeenCalled();
    act(() => input().onPointerUp(pointer(450)));
    expect(write).toHaveBeenCalledExactlyOnceWith('ultra');
    expect(input().value).toBe(3);
    act(() => view.update(render('ultra')));
    expect(input().value).toBe(7);
  });

  it('deduplicates WebView input and change', () => {
    act(() => {
      input().onInput({ currentTarget: { value: '5' } });
      input().onChange({ currentTarget: { value: '5' } });
      input().onInput({ currentTarget: { value: '99' } });
    });
    expect(write).toHaveBeenCalledExactlyOnceWith('xhigh');
  });

  it('keeps a provider default toggle outside the ordered levels', () => {
    const levels = ['low', 'high', 'max', 'enabled'].map(value => ({ value, label: value }));
    act(() => view.update(h(EffortSlider, { options: levels, value: 'enabled', label: 'Effort', onCommit: write })));
    expect(input().max).toBe(2);
    expect(view.root.findByType('fieldset').props['data-peak']).toBeUndefined();
    act(() => view.root.findByProps({ 'data-testid': 'effort-peak' }).props.onClick());
    expect(write).toHaveBeenCalledExactlyOnceWith('max');
  });

  it.each(['onPointerCancel', 'onLostPointerCapture', 'escape', 'disabled'])('discards a drag on %s', action => {
    act(() => input().onPointerDown(pointer(300)));
    act(() => {
      if (action === 'disabled') view.update(render('medium', true));
      else if (action === 'escape') input().onKeyDown({ key: 'Escape', preventDefault: vi.fn(), stopPropagation: vi.fn() });
      else input()[action](pointer(300));
    });
    act(() => input().onPointerUp(pointer(300)));
    expect(write).not.toHaveBeenCalled();
    expect(input()['aria-valuetext']).toBe('Medium');
  });

  it('jumps to the actual highest provider level', () => {
    act(() => view.root.findByProps({ 'data-testid': 'effort-peak' }).props.onClick());
    expect(write).toHaveBeenCalledExactlyOnceWith('ultra');
  });

  it.each([2, 3, 5, 8])('maps all %i provider stops to the full track without renaming the peak', count => {
    const states = Array.from({ length: count }, (_, i) => ({ value: 'step-' + i, label: 'Power ' + i }));
    for (const [i, level] of states.entries()) {
      act(() => view.update(h(EffortSlider, { options: states, value: level.value, label: 'Effort', onCommit: write })));
      const field = view.root.findByType('fieldset').props;
      expect(input().max).toBe(count - 1);
      expect(input()['aria-valuetext']).toBe(level.label);
      expect(field['data-peak']).toBe(i === count - 1 ? true : undefined);
      expect(field.style['--effort-position']).toBe(i / (count - 1));
    }
  });

  it('shows a two-mode provider without an inert track or duplicate value', () => {
    const modes = [{ value: 'disabled', label: 'Off' }, { value: 'enabled', label: 'On (default)' }];
    act(() => view.update(h(EffortSlider, { options: modes, value: 'disabled', label: 'Effort', onCommit: write })));
    expect(view.root.findAllByType('output')).toHaveLength(0);
    expect(view.root.findAllByType('input')).toHaveLength(0);
    expect(view.root.findAllByType('button')).toHaveLength(2);
    act(() => view.root.findByProps({ title: 'On (default)' }).props.onClick());
    expect(write).toHaveBeenCalledExactlyOnceWith('enabled');
  });

  it('honors empty or single-option catalogs without guessing unsupported values', () => {
    act(() => view.update(h(EffortSlider, { options: [options[1]], value: 'minimal', label: 'Effort', onCommit: write })));
    expect(input().disabled).toBe(true);
    expect(view.root.findAllByType('button')).toHaveLength(0);
    act(() => view.update(h(EffortSlider, { options: [], value: '', label: 'Effort', onCommit: write })));
    expect(view.toJSON()).toBeNull();
  });
});
