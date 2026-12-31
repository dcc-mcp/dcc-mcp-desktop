import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import DccMcpBrand from './DccMcpBrand';

describe('DCC Buddy branding', () => {
  it('names the product once and keeps the default square icon decorative', () => {
    const markup = renderToStaticMarkup(createElement(DccMcpBrand));
    expect(markup.match(/DCC Buddy/g)).toHaveLength(1);
    expect(markup).toContain('viewBox="0 0 96 96"');
    expect(markup).not.toContain('<img');
    expect(markup).toContain('aria-hidden="true"');
    expect(markup).toContain('width="20"');
    expect(markup).toContain('height="20"');
  });

  it('keeps the icon and caller styling when a compact rail hides the label', () => {
    const markup = renderToStaticMarkup(createElement(DccMcpBrand, {
      showLabel: false, size: 24, className: 'rail-brand',
    }));
    expect(markup).not.toContain('DCC Buddy');
    expect(markup).toContain('rail-brand');
    expect(markup).toContain('viewBox="0 0 96 96"');
    expect(markup).toContain('width="24"');
    expect(markup).toContain('height="24"');
  });
});
