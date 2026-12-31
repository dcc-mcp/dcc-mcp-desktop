import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';
import { LayersIcon } from '@auroraview/icons/ui';

const require = createRequire(import.meta.url);
const React = require('react');
const { act, create } = require('react-test-renderer');
const labels = JSON.parse(readFileSync('src/locales/en-US.json', 'utf8')).cueMeshArtifacts;

function load(file, context, imports) {
  const module = { exports: {} };
  const { code } = require('esbuild').transformSync(readFileSync(file, 'utf8'), {
    loader: 'tsx', jsx: 'automatic', format: 'cjs', target: 'es2022',
  });
  vm.runInNewContext(code, { ...context, URL, URLSearchParams, module, require(id) {
    assert.ok(Object.hasOwn(imports, id), 'Unexpected dependency ' + id);
    return imports[id];
  } });
  return module.exports;
}

async function mount(t, location, { desktop = false, saved = null, denied = false } = {}) {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const copies = [];
  const navigator = { clipboard: { async writeText(value) {
    if (denied) throw Error('synthetic internal diagnostic');
    copies.push(value);
  } } };
  const window = {
    location: new URL(location), navigator,
    localStorage: { getItem: key => key === 'cuemesh_base_url' ? saved : null },
    ...(desktop && { __TAURI_INTERNALS__: { invoke() { throw Error('No IPC allowed'); } } }),
  };
  const platform = load('src/platform/platformAdapter.ts', { window }, {
    './linkedDcc.ts': load('src/platform/linkedDcc.ts', { window }, {}),
  });
  const { MagpieMcpCard } = load('src/windows/main/settings/MagpieMcpCard.tsx', { window, navigator }, {
    react: React, 'react/jsx-runtime': require('react/jsx-runtime'),
    'lucide-react': require('lucide-react'),
    '@auroraview/icons/ui': { LayersIcon },
    '../../../platform/platformAdapter': platform,
    'react-i18next': { useTranslation: () => ({ t: key => labels[key.split('.')[1]] }) },
  });
  let view;
  await act(async () => { view = create(React.createElement(MagpieMcpCard)); });
  t.after(async () => {
    await act(async () => view.unmount());
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
  });
  assert.equal(copies.length, 0);
  async function changeEndpoint(value) {
    saved = value;
    await act(async () => view.update(React.createElement(MagpieMcpCard)));
  }
  return { view, copies, changeEndpoint, text: () => JSON.stringify(view.toJSON()) };
}

for (const [name, page, options, expected] of [
  ['local web', 'http://127.0.0.1:7474/', {}, 'http://127.0.0.1:7474/mcp'],
  ['mobile relay', 'https://relay.example.invalid/r/node-1/?mobile=1', {}, 'https://relay.example.invalid/r/node-1/mcp'],
  ['desktop', 'http://tauri.localhost/', { desktop: true }, 'http://127.0.0.1:7474/mcp'],
  ['custom service', 'tauri://localhost/', { desktop: true, saved: 'http://127.0.0.1:19765' }, 'http://127.0.0.1:19765/mcp'],
]) {
  test(name + ' exposes only configuration copy, without scanning or changing agent files', async t => {
    const { view, copies, text } = await mount(t, page, options);
    const buttons = view.root.findAllByType('button');
    assert.equal(buttons.length, 1);
    assert.ok(text().includes(labels.copy));
    await act(async () => buttons[0].props.onClick());
    assert.deepEqual(JSON.parse(copies[0]), { mcpServers: {
      'cuemesh-artifacts': { type: 'http', url: expected },
    } });
    assert.ok(text().includes(labels.copied));
  });
}

for (const saved of ['https://fixture:sentinel@example.invalid', 'https://example.invalid?key=sentinel',
  'https://example.invalid/#sentinel', 'https://example.invalid/private/sentinel']) {
  test('invalid or credential-bearing endpoints cannot reach the card or clipboard', async t => {
    const { view, text } = await mount(t, 'http://tauri.localhost/', { desktop: true, saved });
    assert.equal(view.root.findAllByType('button').length, 0);
    assert.ok(text().includes(labels.invalid));
    assert.ok(!text().includes('sentinel'));
  });
}

test('switching connections never restores an earlier copy confirmation', async t => {
  const first = 'http://127.0.0.1:18021';
  const { view, text, changeEndpoint } = await mount(t, 'http://tauri.localhost/', {
    desktop: true, saved: first,
  });
  await act(async () => view.root.findByType('button').props.onClick());
  assert.ok(text().includes(labels.copied));
  await changeEndpoint('http://127.0.0.1:18022');
  assert.ok(text().includes(labels.copy));
  await changeEndpoint(first);
  assert.ok(text().includes(labels.copy));
  assert.ok(!text().includes(labels.copied));
});

test('clipboard failure keeps the snippet available without leaking error details', async t => {
  const { view, text } = await mount(t, 'http://127.0.0.1:7474/', { denied: true });
  await act(async () => view.root.findByType('button').props.onClick());
  assert.ok(text().includes(labels.copyFailed));
  assert.ok(!text().includes('synthetic internal'));
  assert.equal(view.root.findAllByType('pre').length, 1);
});
