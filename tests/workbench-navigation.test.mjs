import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { build } from 'esbuild';
import React, { act } from 'react';
import { create } from 'react-test-renderer';

const require = createRequire(import.meta.url);

// Render the actual components, substituting state only; no backend or DCC access.
async function loadControls() {
  const result = await build({
    stdin: {
      contents: `export { InstalledPluginShortcuts } from './src/windows/main/InstanceSidebar';
        export { MobileBottomNav } from './src/components/mobile/MobileBottomNav';
        export { setFixtureState } from './src/stores/useWorkbenchStore';`,
      resolveDir: process.cwd(),
    },
    bundle: true, platform: 'node', format: 'esm', write: false, jsx: 'automatic',
    plugins: [{ name: 'navigation-fixture', setup(builder) {
      builder.onResolve({ filter: /\/stores\/useWorkbenchStore$/ }, () => ({ path: 'store', namespace: 'state' }));
      builder.onLoad({ filter: /.*/, namespace: 'state' }, () => ({ contents: `
        let state; export const setFixtureState = next => { state = next; };
        export const useWorkbenchStore = () => state;
      ` }));
      builder.onResolve({ filter: /^(?:react|react-i18next)(?:\/jsx-runtime)?$/ }, ({ path }) => ({
        path: pathToFileURL(require.resolve(path)).href, external: true,
      }));
    } }],
  });
  return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);
}

const controls = loadControls();

async function checkComponent(element, callback) {
  const prev = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  let renderer;
  try {
    await act(() => { renderer = create(element); });
    await callback(renderer);
  } finally {
    if (renderer) await act(() => renderer.unmount());
    globalThis.IS_REACT_ACT_ENVIRONMENT = prev;
  }
}

test('installed shortcuts jump to the exact plugin detail without repeating section navigation', async () => {
  const { InstalledPluginShortcuts, setFixtureState } = await controls;
  const visits = [];
  setFixtureState({
    plugins: ['alpha', 'beta', 'uninstalled'].map(id => ({ id, name: id, monogram: id[0], installed: id !== 'uninstalled' })),
    activePluginDetailId: 'alpha',
    setCustomizeSection: section => visits.push(section),
    setActivePluginDetailId: id => visits.push(id),
  });
  await checkComponent(React.createElement(InstalledPluginShortcuts), async ({ root }) => {
    const buttons = root.findAllByType('button');
    assert.equal(buttons.length, 2);
    assert.equal(buttons[0].props['aria-current'], 'page');
    assert.equal(buttons[1].props['aria-current'], undefined);
    await act(() => buttons[1].props.onClick());
    assert.deepEqual(visits, ['plugins', 'beta']);
  });
  setFixtureState({ plugins: [] });
  await checkComponent(React.createElement(InstalledPluginShortcuts), renderer => assert.equal(renderer.toJSON(), null));
});

test('mobile destinations use the actual workbench route; memory is not falsely marked as chat', async () => {
  const { MobileBottomNav } = await controls;
  const visits = [];
  const render = (railView) => React.createElement(MobileBottomNav, { railView, onSelect: view => visits.push(view) });
  await checkComponent(render('memory'), async renderer => {
    assert.equal(renderer.root.findAllByProps({ 'aria-current': 'page' }).length, 0);
    for (const button of renderer.root.findAllByType('button')) await act(() => button.props.onClick());
    assert.deepEqual(visits, ['home', 'feed', 'artifacts', 'files', 'settings']);
    await act(() => renderer.update(render('files')));
    const [current] = renderer.root.findAllByProps({ 'aria-current': 'page' });
    assert.equal(current.findAllByType('span').at(-1).children.join(''), '工作站');
  });
});
