import { act, createElement as h } from 'react';
import { create } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SkydiveMark } from './SkydiveMark';

let tree: ReturnType<typeof create> | undefined;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
});

afterEach(() => {
  act(() => {
    tree?.unmount();
  });
  tree = undefined;
  vi.unstubAllGlobals();
});

it('renders as a decorative mark when no title is provided', () => {
  act(() => {
    tree = create(h(SkydiveMark));
  });
  const svg = tree!.root.findByType('svg');
  expect(svg.props.width).toBe(15);
  expect(svg.props.height).toBe(15);
  expect(svg.props['aria-hidden']).toBe(true);
  expect(svg.props.role).toBeUndefined();
  expect(tree!.root.findAllByType('title')).toHaveLength(0);
});

it('renders an accessible img with title, custom size, and className', () => {
  act(() => {
    tree = create(h(SkydiveMark, { size: 20, className: 'text-sky-400', title: 'DCC Skydive' }));
  });
  const svg = tree!.root.findByType('svg');
  expect(svg.props.width).toBe(20);
  expect(svg.props.height).toBe(20);
  expect(svg.props.className).toBe('text-sky-400');
  expect(svg.props['aria-hidden']).toBeUndefined();
  expect(svg.props.role).toBe('img');
  expect(tree!.root.findByType('title').children).toEqual(['DCC Skydive']);
});
