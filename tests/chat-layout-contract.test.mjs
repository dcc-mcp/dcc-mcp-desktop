import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parse } from 'postcss';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const layout = parse(read('src/windows/main/chatLayout.css'));
const snow = parse(read('src/windows/main/composerSnow.css'));

function declaration(sheet, selector, property, media) {
  const matches = [];
  sheet.walkRules(rule => {
    if (rule.parent.params !== media || !rule.selectors.includes(selector)) return;
    rule.walkDecls(property, declaration => matches.push(declaration.value));
  });
  return matches.at(-1);
}

test('the drawer changes the flex track and shares motion timing with the live preview', () => {
  const drawer = declaration(layout, '.dcc-chat-navigation', 'transition');
  const preview = declaration(layout, '[data-chat-layout]:not([data-resizing]) > [data-chat-preview]', 'transition');
  assert.match(drawer, /^width /);
  assert.ok(preview.includes(drawer));
  assert.equal(declaration(layout, '.dcc-chat-navigation[data-stacked]', 'transition-property'), 'height');
  assert.equal(declaration(layout, '[data-chat-stacked]', 'flex-direction'), 'column');
  assert.equal(declaration(layout, '.dcc-chat-navigation', 'transition', '(prefers-reduced-motion: reduce)'), 'none');
  assert.equal(declaration(snow, '.dcc-composer-snow i', 'animation',
    '(prefers-reduced-motion: reduce), (forced-colors: active)'), 'none');
  assert.equal(declaration(snow, '.dcc-composer-snow', 'pointer-events'), 'none');
  assert.equal(declaration(snow, '.dcc-composer-snow[data-background]', 'z-index'), '-1');
});

test('the reading column includes the composer and a short home can scroll past it to the gallery', () => {
  assert.equal(declaration(layout, '[data-chat-layout] :is(.dcc-chat-turns, .dcc-composer > div)', 'max-width'),
    'var(--chat-lane)');
  assert.equal(declaration(layout, '.dcc-chat-pane[data-creative-home] .dcc-chat-body', 'overflow'), 'hidden auto');
  assert.equal(declaration(layout, '.dcc-chat-pane[data-creative-home] .dcc-chat-scroll::after', 'display'), 'none');
  assert.equal(declaration(layout, '.dcc-workflow-gallery button', 'max-width'), '248px',
    'one remaining workflow must not grow to the full width of the composer');
  assert.equal(declaration(layout, '.dcc-workflow-gallery', 'grid-template-columns', 'dcc-chat (max-width: 560px)'),
    'minmax(0, 1fr)');
});

test('every built-in workflow ships a small local preview matching the reserved aspect ratio', () => {
  const catalog = read('src/windows/main/homePreferences.ts');
  const ids = catalog.match(/export const workflowIds = \[(.*?)\]/)?.[1].match(/[a-z]+/g);
  assert.ok(ids?.length >= 3 && ids.length <= 5);
  assert.equal(declaration(layout, '.dcc-workflow-preview', 'aspect-ratio'), '16 / 7');
  for (const id of ids) {
    const svg = read('public/workflows/' + id + '.svg');
    assert.match(svg, /width="256" height="112" viewBox="0 0 256 112"/);
    assert.doesNotMatch(svg, /<(?:image|script|foreignObject)\b|(?:href|src)="(?!#)|url\((?!#)/i);
    assert.ok(Buffer.byteLength(svg) <= 8192);
  }
});

test('the feed stays readable with a profile open during a rapid dock transition', () => {
  const narrow = '(max-width: 959px)';
  assert.equal(declaration(layout, '.dcc-workbench-panels > .dcc-profile-drawer', 'position', narrow), 'absolute');
  assert.equal(declaration(layout, '.dcc-workbench-panels:not([data-chat-layout]) > .dcc-workbench-center',
    'min-width', narrow), 'min(100%, 284px)');
  assert.match(read('src/windows/main/MainWorkbench.tsx'), /ref=\{panelRow\.ref\}\s+className="dcc-workbench-panels /);
});
