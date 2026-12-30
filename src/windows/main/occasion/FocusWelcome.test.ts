import { readFileSync } from 'node:fs';
import { parse } from 'postcss';
import { createElement as h } from 'react';
import { renderToStaticMarkup as render } from 'react-dom/server';
import { expect, it } from 'vitest';
import { createComposition } from '../../../lib/homeArt.js';
import { FocusArtPortrait } from '../../../vendor/conversation/FocusArtPortrait.js';
import { FocusIllustration, FocusWelcome } from '../../../vendor/conversation/FocusWelcome.js';

const welcomeStyles = readFileSync(new URL('../../../vendor/conversation/focus-welcome.css', import.meta.url), 'utf8');

it('uses the same illustration tokens in a standalone panel and the Desktop theme', () => {
  const defaults = readFileSync(new URL('../../../vendor/conversation/illustration-tokens.css', import.meta.url), 'utf8');
  const desktop = readFileSync(new URL('../../../styles/tokens.css', import.meta.url), 'utf8');
  const pigments = new Map<string, string>();
  parse(desktop).walkDecls(/^--dcc-illustration-/, rule => { pigments.set(rule.prop, rule.value); });
  const references = new Set(Array.from(welcomeStyles.matchAll(/var\((--dcc-illustration-[a-z-]+)\)/g), match => match[1]));
  expect(references.size).toBeGreaterThan(0);
  parse(defaults).walkDecls(rule => {
    expect(pigments.get(rule.prop)).toBe(rule.value);
    references.delete(rule.prop);
  });
  expect(references.size).toBe(0);
});

it('defaults to the Desktop terminal and geometry composition without a clock or an event', () => {
  const markup = render(h(FocusWelcome, { heading: 'Start <here>' }));
  const design = createComposition('2026-12-29', 'computing');
  expect(markup).toContain(render(h(FocusIllustration, { design, winter: true })));
  expect(markup).toContain('m98 48 12 10-12 10m17 0h18');
  expect(markup).toContain('M297 94 330 34 364 94Z');
  expect(markup).toContain('<h1 class="dcc-welcome-heading">Start &lt;here&gt;</h1>');
  expect(markup).not.toMatch(/data-occasion|<button|<canvas|<image|<img|<script|(?:src|href)=/iu);
});

it('uses the Desktop idle fold drawing both in the welcome and as an independent icon', () => {
  const source = readFileSync(new URL('../../../../public/branding/voxy/fold/idle.svg', import.meta.url), 'utf8');
  const icon = render(h(FocusArtPortrait, { className: 'brand' }));
  expect(icon).toContain('viewBox="0 0 128 128"');
  expect(icon).toContain('width="24" height="24"');
  expect(icon).toContain('class="brand"');
  expect(render(h(FocusArtPortrait, { size: 32 }))).toContain('width="32" height="32"');
  // React serializes empty SVG shapes as separate opening and closing tags.
  const drawing = (svg: string) => svg.slice(svg.indexOf('<g '), svg.lastIndexOf('</svg>'))
    .replace(/><\/(?:ellipse|path)>/g, '/>').replace(/>\s+</g, '><').trim();
  expect(drawing(icon)).toEqual(drawing(source));
  expect(render(h(FocusWelcome, { heading: 'Start' }))).toContain(render(h(FocusArtPortrait)));
});

it('replaces the portrait and keeps a single host heading and action outside the hidden artwork', () => {
  const portrait = h('span', { 'data-portrait': 'chosen' });
  const heading = h('div', { className: 'dcc-welcome-heading' }, h('h1', null, 'Welcome'));
  const detail = h('button', { type: 'button' }, 'More');
  const design = createComposition('2026-12-28', 'cinema');
  const props = { portrait, heading, detail, design };
  const scene = render(h(FocusIllustration, { portrait, design, winter: false }));
  const markup = render(h(FocusWelcome, { ...props, winter: false }));
  expect(markup).toContain(scene + render(heading) + render(detail));
  expect(markup.match(/<h1\b/g)).toHaveLength(1);
  expect(markup).toContain('data-portrait="chosen"');
  expect(markup).not.toContain('data-part="tab.L"');
  expect(render(h(FocusWelcome, { ...props, winter: true }))).not.toContain(scene);
});

it('collapses only the decoration at low heights and disables motion on request', () => {
  const styles = parse(welcomeStyles);
  const hidden: string[] = [];
  const reduced: string[] = [];
  styles.walkAtRules('media', media => {
    media.walkRules(rule => {
      rule.walkDecls(decl => {
        if (media.params.includes('max-height') && decl.prop === 'display' && decl.value === 'none') {
          hidden.push(...rule.selectors);
        }
        if (media.params.includes('prefers-reduced-motion: reduce') &&
            decl.prop === 'animation' && decl.value === 'none') {
          reduced.push(...rule.selectors);
        }
      });
    });
  });
  expect(hidden).toEqual(['.dcc-illustrated-greeting .dcc-home-art']);
  expect(reduced).toContain('.dcc-home-art');
});
