import { describe, expect, it, vi } from 'vitest';
import { parse, type DefaultTreeAdapterTypes } from 'parse5';
import { hasInlineHtml, inertHtmlDocument, MAX_LOCAL_HTML_BYTES, readInlineHtml, readLocalHtml } from './localHtmlPreview';

function elements(html: string) {
  const result: DefaultTreeAdapterTypes.Element[] = [];
  function visit(node: DefaultTreeAdapterTypes.ParentNode) {
    for (const child of node.childNodes) {
      if (!('tagName' in child)) continue;
      result.push(child);
      visit(child);
    }
  }
  visit(parse(html));
  return result;
}

describe('restricted offline documents', () => {
  it('installs the policy ahead of user markup and preserves inline styles, text, tables and raster images', async () => {
    const raster = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=';
    const source = '<!doctype html><html lang="zh"><head><style>/* Report styling */ .note { color: teal; }</style></head>' +
      '<body><h2 class="note">镜头 42</h2><table><tr><td colspan="2" style="padding: 8px">OK</td></tr></table>' +
      '<img alt="Frame" src="' + raster + '"></body></html>';
    const html = await inertHtmlDocument(source);
    const nodes = elements(html);
    const head = nodes.find(node => node.tagName === 'head')!;
    const first = head.childNodes[0] as DefaultTreeAdapterTypes.Element;
    expect(first.tagName).toBe('meta');
    const attrs = Object.fromEntries(first.attrs.map(({ name, value }) => [name, value]));
    expect(attrs['http-equiv']).toBe('Content-Security-Policy');
    const policy = attrs.content.split(';').map(rule => rule.trim());
    for (const rule of ['default-src', 'script-src', 'connect-src', 'object-src', 'frame-src', 'base-uri', 'form-action']) {
      expect(policy).toContain(rule + " 'none'");
    }
    expect(policy).toContain('img-src data:');
    expect(policy).toContain("style-src 'unsafe-inline'");
    expect(html).toContain('.note { color: teal; }');
    expect(html).toContain('镜头 42');
    expect(html).toContain('style="padding: 8px"');
    expect(html).toContain('colspan="2"');
    expect(html).toContain(raster);
  });

  it('drops active HTML, foreign namespaces, navigation and fetch targets even in malformed fragments', async () => {
    const html = await inertHtmlDocument([
      '<meta http-equiv="refresh" content="0; url=//outside.invalid">',
      '<base href="https://outside.invalid"><link rel="preconnect" href="//outside.invalid">',
      '<script src="//outside.invalid"></script><script>parent.evil()</script>',
      '<body onload="evil()" background="//outside.invalid">',
      '<iframe srcdoc="<script>evil()</script>"></iframe><object data="file:///no"></object>',
      '<embed src="file:///no"><video poster="//outside.invalid"><source src="blob:fake"></video>',
      '<form action="//outside.invalid"><button formaction="//outside.invalid">Submit</button></form>',
      '<input autofocus onfocus="evil()"><a href="javas&#99;ript:evil()" ping="//outside.invalid" target="_top">Label</a>',
      '<img srcset="//outside.invalid/a 2x" src="//outside.invalid/a" onerror="evil()">',
      '<svg><a xlink:href="//outside.invalid"><script>evil()</script></a></svg>',
      '<math><mtext><img src="//outside.invalid"></mtext></math>',
      '<template><script>evil()</script></template><p>Allowed text</p>',
      '<noscript><link href="//outside.invalid"></noscript>',
    ].join(''));
    expect(html).toContain('Allowed text');
    expect(html).toContain('Label');
    expect(html).not.toMatch(/outside\.invalid|evil\(|file:|blob:fake/i);
    for (const node of elements(html)) {
      expect(node.tagName).not.toMatch(/^(?:script|iframe|form|input|object|link|base|svg|math|embed|template|video|source)$/);
      for (const attribute of node.attrs) {
        expect(attribute.name).not.toMatch(/^on|^(?:src|srcdoc|href|srcset|target|download|action|ping|background)$/);
      }
    }
  });

  it.each(['javascript:bad()', 'file:///private.png', 'blob:null/image', '/api/files/1',
    'data:image/svg+xml;base64,PHN2Zz4=', 'data:text/html;base64,PHN2Zz4=', 'data:image/png;base64,abc,extra',
  ])('removes non-raster and non-embedded image sources (%#)', async src => {
    const html = await inertHtmlDocument('<img alt="Frame" src="' + src + '">');
    expect(html).toContain('alt="Frame"');
    expect(elements(html).find(node => node.tagName === 'img')?.attrs.some(a => a.name === 'src')).toBe(false);
  });

  it.each([
    '@import "https://outside.invalid/x.css";', '@font-face{src:local(test)}',
    '.box{background:url(//outside.invalid/x)}', 'background:image-set("//outside.invalid/x" 1x)',
    'background:u\\72l(//outside.invalid/x)', 'background:u/**/rl(//outside.invalid/x)',
  ])('rejects resource-bearing CSS in style blocks and attributes (%#)', async css => {
    const source = '<style>' + css + '</style><p style="' + css.replaceAll('"', '&quot;') + '">Still here</p>';
    const html = await inertHtmlDocument(source);
    expect(html).not.toContain('outside.invalid');
    expect(elements(html).find(node => node.tagName === 'p')?.attrs).toHaveLength(0);
    expect(html).toContain('Still here');
  });

  it('rejects excessive nesting and bounds source length', async () => {
    await expect(inertHtmlDocument('<section>'.repeat(120))).rejects.toThrow('complexity');
    await expect(inertHtmlDocument('<div>'.repeat(21_000))).rejects.toThrow('complexity');
    await expect(
      inertHtmlDocument('<p>' + Array.from({ length: 80 }, (_, i) => `<b id=x${i}>`).join('') + 'x</p>' + '<p>x</p>'.repeat(4000)),
    ).rejects.toThrow('complexity');
    await expect(inertHtmlDocument('x'.repeat(MAX_LOCAL_HTML_BYTES + 1))).rejects.toThrow('size');
  });
});

describe('bounded explicit HTML input', () => {
  it('checks name and byte size before reading and rejects invalid UTF-8, binary or blank inputs', async () => {
    const big = new File(['界'.repeat(Math.ceil(MAX_LOCAL_HTML_BYTES / 3))], 'large.html');
    const slice = vi.spyOn(big, 'slice');
    await expect(readLocalHtml(big)).rejects.toThrow('size');
    expect(slice).not.toHaveBeenCalled();
    await expect(readLocalHtml(new File(['<p>Hi</p>'], 'notes.html.exe'))).rejects.toThrow('extension');
    await expect(readLocalHtml(new File([new Uint8Array([0xc0, 0x80])], 'bad.html'))).rejects.toThrow();
    await expect(readLocalHtml(new File(['\0x'], 'binary.htm'))).rejects.toThrow('content');
    await expect(readLocalHtml(new File(['  \n'], 'empty.html'))).rejects.toThrow('content');
    await expect(readLocalHtml(new File(['\ufeff<p>你好</p>'], 'page.HTML'))).resolves.toBe('<p>你好</p>');
  });

  it.each(['javascript:alert(1)', 'file:///sample.html', 'data:text/htmlx,<p>no</p>',
    'data:text/plain,<p>no</p>', 'data:application/xhtml+xml,<p>no</p>', 'data:text/html;bad,<p>no</p>',
    'data:text/html; charset=utf-16,<p>no</p>', '//outside.invalid/data:text/html,<h1>no</h1>',
  ])('requires an exact embedded HTML media type (%#)', source => {
    expect(hasInlineHtml(source)).toBe(false);
    expect(() => readInlineHtml(source)).toThrow('content');
  });

  it('bounds encoded and decoded input and rejects malformed payloads without a fetch', () => {
    expect(readInlineHtml('DATA:text/HTML;charset=utf-8,' + encodeURIComponent('<p>你好</p>'))).toBe('<p>你好</p>');
    expect(readInlineHtml('data:text/html,<p>100% complete</p>')).toBe('<p>100% complete</p>');
    expect(readInlineHtml('data:text/html;base64,' + btoa('<p>A+B</p>'))).toBe('<p>A+B</p>');
    for (const data of ['', 'rawtext', '%ff', '%', '%00%3Cp%3E', 'javascript:bad()']) {
      expect(() => readInlineHtml('data:text/html,' + data)).toThrow();
    }
    expect(() => readInlineHtml('data:text/html;base64,!!')).toThrow();
    expect(() => readInlineHtml('data:text/html,' + 'x'.repeat(MAX_LOCAL_HTML_BYTES * 3 + 1))).toThrow('size');
    expect(() => readInlineHtml('data:text/html,<p>' + 'x'.repeat(MAX_LOCAL_HTML_BYTES))).toThrow('size');
    expect(() => readInlineHtml('data:text/html,<p>' + '界'.repeat(2_000_000) + '</p>')).toThrow('size');
  });
});
