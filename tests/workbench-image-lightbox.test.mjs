import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const require = createRequire(import.meta.url);
const entry = await build({
  entryPoints: ['src/windows/main/WorkbenchImageLightbox.tsx'], bundle: true,
  platform: 'node', format: 'esm', write: false, jsx: 'automatic',
  plugins: [{ name: 'lightbox-component', setup(builder) {
    builder.onResolve({ filter: /^react(?:\/jsx-runtime)?$/ }, ({ path }) => ({ path: pathToFileURL(require.resolve(path)).href, external: true }));
    builder.onResolve({ filter: /^react-i18next$/ }, () => ({ path: 'labels', namespace: 'fixture' }));
    builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: 'export const useTranslation=()=>({t: key => key})' }));
  } }],
});
const { WorkbenchImageLightbox } = await import(`data:text/javascript;base64,${Buffer.from(entry.outputFiles[0].text).toString('base64')}`);
const render = (url, compare = true) => renderToStaticMarkup(React.createElement(WorkbenchImageLightbox, {
  url, onAttach() {}, onDismiss() {}, onCompare: compare ? () => {} : undefined,
}));

test('preview keeps the exact source and decodes the filename without leaking query parameters into labels', () => {
  const html = render('https://example.invalid/renders/Opening%20Frame.svg?version=3#v1');
  assert.match(html, /<h2[^>]*>Opening Frame\.svg<\/h2>/);
  assert.match(html, /src="https:\/\/example\.invalid\/renders\/Opening%20Frame\.svg\?version=3#v1"/);
  assert.match(html, /<dialog[^>]*aria-labelledby=/);
  assert.match(html, /data-lightbox-close/);
  assert.match(html, /conversation\.openContainer/);
});

test('dock has a close and an attach action but no unavailable side panel command', () => {
  const html = render('data:image/png;base64,abc123', false);
  assert.match(html, /<h2[^>]*>preview\.png<\/h2>/);
  assert.match(html, /alt="preview\.png"/);
  assert.match(html, /rightPane\.attachToChat/);
  assert.match(html, /titlebar\.close/);
  assert.doesNotMatch(html, /conversation\.openContainer/);
  assert.match(render('https://example.invalid/render%ZZ.svg'), /<h2[^>]*>render%ZZ\.svg<\/h2>/);
});
