import { createElement, useLayoutEffect, type ReactElement } from 'react';
import { expect, it, vi } from 'vitest';
import { StartupCommit } from './StartupCommit';

type TestRoot = { unmount: () => void };

it('reports startup after the workspace commits without requesting a paint', async () => {
  const { act, create } = await vi.importActual<{
    act: (run: () => void) => void;
    create: (element: ReactElement) => TestRoot;
  }>('react-test-renderer');
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const requestPaint = vi.fn();
  vi.stubGlobal('requestAnimationFrame', requestPaint);
  const steps: string[] = [];
  let root: TestRoot | undefined;

  function Workspace() {
    useLayoutEffect(() => { steps.push('workspace committed'); }, []);
    return createElement('main');
  }

  try {
    act(() => {
      root = create(createElement(
        StartupCommit,
        { onCommit: () => steps.push('reveal requested') },
        createElement(Workspace),
      ));
    });
    expect(steps).toEqual(['workspace committed', 'reveal requested']);
    expect(requestPaint).not.toHaveBeenCalled();
  } finally {
    if (root) act(() => root?.unmount());
    vi.unstubAllGlobals();
  }
});
