import { describe, expect, it, vi } from 'vitest';
import { parse, type DefaultTreeAdapterTypes } from 'parse5';
import { inertHtmlDocument, prepareLocalHtml } from './localHtmlPreview';

const sample = '<!doctype html><meta charset="utf-8"><style>body{font:16px system-ui;padding:32px;color:#293741}h1{font-size:28px}article{border-top:2px solid #43938c;padding:15px 0}</style><h1>DCC Buddy · 本地预览</h1><article>灯光检查 · 12 个镜头</article><article>相机轨迹 · 288 帧</article>';

function read(html: string) {
  const nodes: DefaultTreeAdapterTypes.Element[] = [];
  function visit(parent: DefaultTreeAdapterTypes.ParentNode) {
    for (const child of parent.childNodes) {
      if (!('tagName' in child)) continue;
      nodes.push(child);
      visit(child);
    }
  }
  visit(parse(html));
  const attrs = (node: DefaultTreeAdapterTypes.Element) =>
    Object.fromEntries(node.attrs.map(attr => [attr.name, attr.value]));
  return {
    nodes,
    tags: nodes.map(node => node.tagName),
    all: (tag: string) => nodes.filter(node => node.tagName === tag).map(attrs),
  };
}

describe('local report presentation without inline CSS', () => {
  it('renders the exact report with no style element or CSS attribute to depend on', async () => {
    const output = await inertHtmlDocument(sample);
    const page = read(output!);
    expect(page.tags).not.toContain('style');
    expect(page.nodes.every(node => node.attrs.every(attr => attr.name !== 'style'))).toBe(true);
    expect(page.all('meta')[0]['http-equiv']).toBe('Content-Security-Policy');
    for (const directive of ['default-src', 'style-src', 'script-src', 'img-src', 'font-src', 'object-src',
      'frame-src', 'connect-src', 'form-action', 'base-uri']) {
      expect(page.all('meta')[0].content.split('; ')).toContain(directive + " 'none'");
    }
    const [heading, first, second] = page.all('text');
    // Default HTML body margin (8) plus declared padding (32).
    expect(heading).toMatchObject({ x: '40', 'font-size': '28', 'font-family': 'system-ui', 'font-weight': '700', fill: '#293741' });
    expect(first).toMatchObject({ x: '40', 'font-size': '16', 'font-family': 'system-ui', fill: '#293741' });
    expect(second).toMatchObject({ x: '40', 'font-size': '16', 'font-family': 'system-ui', fill: '#293741' });
    const borders = page.all('rect').filter(rect => rect.fill === '#43938c');
    expect(borders).toHaveLength(2);
    for (const border of borders) expect(border).toMatchObject({ x: '40', height: '2', width: '560' });
    expect(Number(first.y) - Number(borders[0].y)).toBe(2 + 15 + 10);
    expect(Number(second.y) - Number(first.y)).toBe(2 + 15 + 20 + 15);
    expect(output).toContain('DCC Buddy · 本地预览');
    expect(output).toContain('灯光检查 · 12 个镜头');
    expect(output).toContain('相机轨迹 · 288 帧');
    expect(page.all('g')).toEqual([{ role: 'heading', 'aria-level': '1' }, { role: 'article' }, { role: 'article' }]);
  });

  it('resolves simple selectors and safe inline overrides, and reflows without another read', async () => {
    const render = await prepareLocalHtml(
      '<style>.note {color:#126} body{margin:0;padding:10px 20px;font:14px sans-serif}' +
      'p,article{color:blue;padding-left:5px} #tag{font-weight:600}</style>' +
      '<p class="note" id="tag" style="font-size:18px; margin:0">A long line of ordinary report text</p>' +
      '<article style="color:teal">Review</article>',
    );
    if (typeof render !== 'function') throw new Error('Expected a responsive presentation');
    const wide = read(render(820));
    const narrow = read(render(155));
    expect(wide.all('text')[0]).toMatchObject({ x: '25', fill: '#126', 'font-size': '18', 'font-weight': '600' });
    expect(wide.all('text')[1]).toMatchObject({ x: '25', fill: 'teal', 'font-family': 'sans-serif' });
    expect(narrow.all('text').length).toBeGreaterThan(wide.all('text').length);
    expect(Number(narrow.all('svg')[0].height)).toBeGreaterThan(Number(wide.all('svg')[0].height));
    expect(render(820)).toEqual(render(820));
  });

  it('can emit only fixed, passive presentation primitives and escaped report text', async () => {
    const output = await inertHtmlDocument(
      '<style>body{font:16px system-ui;padding:22px;color:#123456} h1{font-size:99em;position:fixed}</style>' +
      '<h1 onload="leak()" style="font-family:PrivateFont;color:currentColor;--x:secret">' +
      '&lt;/text&gt;&lt;script&gt; &amp; markup</h1>' +
      '<article id="camera" style="color:bad&quot; onclick=&quot;leak();border-top:2px solid var(--x)">Review</article>' +
      '<svg><foreignObject>forbidden-content</foreignObject><use href="https://outside.invalid"/></svg>' +
      '<iframe src="custom:open"></iframe><form><input name="other"></form><script>parent.bad()</script>',
    );
    const page = read(output!);
    expect(page.tags.every(tag => ['html','head','meta','body','svg','g','text','rect'].includes(tag))).toBe(true);
    expect(page.all('text').length).toBeGreaterThan(0);
    expect(output).toContain('&lt;/text&gt;&lt;script&gt; &amp; markup');
    expect(output).not.toMatch(/foreignObject|forbidden-content|outside\.invalid|custom:|parent\.|PrivateFont|secret|leak\(|position:|var\(/i);
    for (const node of page.nodes) {
      for (const attr of node.attrs) {
        expect(attr.name).not.toMatch(/^(?:on|src|href|style|nonce|class|id|action|target|xmlns)/i);
        expect(attr.value).not.toMatch(/url\s*\(|data:|https?:|file:|blob:|tauri:|javascript:/i);
      }
    }
  });

  it.each([
    'color:url(https://outside.invalid/x)', 'background: image-set("outside.invalid" 1x)',
    'font-family:local(outside.invalid)', 'font:16px PrivateFont', 'color:var(--secret)',
    'background:u/**/rl(outside.invalid)', 'filter:blur(4px)', 'background:paint(outside)',
    'border-top:9px solid #123456" onload="leak()', 'padding:999999999px',
  ])('ignores non-declarative or unbounded values (%#)', async declaration => {
    const output = await inertHtmlDocument('<style>body{font:16px system-ui;padding:12px}</style>' +
      '<article style="' + declaration.replaceAll('"', '&quot;') + '">OK</article>');
    expect(output).toContain('font-family="system-ui"');
    expect(output).not.toMatch(/outside|PrivateFont|--secret|url\(|filter:|paint\(|onload|leak\(|999999999|#123456/);
    expect(read(output!).all('text')[0].x).toBe('20');
  });

  it('paints bounded content dimensions and four solid sides without any author attributes', async () => {
    const output = await inertHtmlDocument(
      '<body style="margin:0"><article style="border:2px solid teal;width:120px;min-height:48px;' +
      'padding:8px 12px;font:600 16px/24px system-ui;background-color:#eee">Ready</article></body>',
    );
    const page = read(output!);
    expect(page.all('text')[0]).toMatchObject({ x: '14', y: '22', 'font-size': '16', 'font-weight': '600' });
    const edges = page.all('rect').filter(item => item.fill === 'teal');
    expect(edges).toHaveLength(4);
    expect(edges[0]).toMatchObject({ width: '148', height: '2', x: '0', y: '0' });
    expect(edges[1]).toMatchObject({ width: '148', height: '2', x: '0', y: '66' });
    expect(edges[2]).toMatchObject({ width: '2', height: '68', x: '0', y: '0' });
    expect(edges[3]).toMatchObject({ width: '2', height: '68', x: '146', y: '0' });
    expect(page.all('rect').find(item => item.fill === '#eee')).toMatchObject({ width: '148', height: '68' });
  });

  it('measures only text advances using generic fonts and handles a narrow width', async () => {
    const context = { font: '', measureText: vi.fn(() => ({ width: 20 })) };
    vi.stubGlobal('OffscreenCanvas', class { getContext() { return context; } });
    try {
      const page = await prepareLocalHtml('<style>body{margin:0;font:16px system-ui}</style>' +
        '<article style="font-family:PrivateFont">ABCDE</article>');
      if (typeof page !== 'function') throw new Error('Expected a report');
      const rows = read(page(64)).all('text');
      expect(rows).toHaveLength(2);
      expect(context.font).toBe('400 16px system-ui');
      expect(context.measureText).toHaveBeenCalledTimes(5);
      expect(Number(rows[1].y) - Number(rows[0].y)).toBe(20);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('retains the original passive route for rich text and tables without losing their semantics', async () => {
    const rich = '<style>body{font:16px system-ui}</style><p>A <strong>bold</strong> word</p><table><tr><td>B</td></tr></table>';
    const page = read((await inertHtmlDocument(rich))!);
    expect(page.tags).toEqual(expect.arrayContaining(['strong','table','td']));
    expect(page.tags).not.toContain('svg');
    expect(await inertHtmlDocument('<style>body{color:teal}</style><script>nothing()</script>')).toBeUndefined();
  });

  it('normalizes rgb backgrounds and falls back for unsupported backgrounds, dir/lang, and white-space', async () => {
    const rgb = read((await inertHtmlDocument('<body style="background:rgb(0,0,0);color:#fff"><p>READ ME</p></body>'))!);
    expect(rgb.all('rect')[0].fill).toBe('#000000');
    expect(rgb.all('text')[0].fill).toBe('#fff');

    const unsupportedBg = read((await inertHtmlDocument('<body style="background:hsl(0,0%,0%);color:#fff"><p>READ ME</p></body>'))!);
    expect(unsupportedBg.tags).not.toContain('svg');
    expect(unsupportedBg.tags).toContain('p');

    const rtl = read((await inertHtmlDocument('<style>p{color:teal}</style><p dir="rtl">مرحبا</p>'))!);
    expect(rtl.tags).not.toContain('svg');
    expect(rtl.all('p')[0].dir).toBe('rtl');

    const pre = read((await inertHtmlDocument('<p style="white-space:pre">Frame 1\nFrame 2</p>'))!);
    expect(pre.tags).not.toContain('svg');
    expect(pre.tags).toContain('p');

    const rootRtl = read((await inertHtmlDocument('<html dir="rtl"><body style="margin:0"><p>مرحبا</p></body></html>'))!);
    expect(rootRtl.tags).not.toContain('svg');
    expect(rootRtl.all('html')[0].dir).toBe('rtl');

    const rootPre = read((await inertHtmlDocument('<html style="white-space:pre"><body style="margin:0"><p>Frame 1\nFrame 2</p></body></html>'))!);
    expect(rootPre.tags).not.toContain('svg');
    expect(rootPre.tags).toContain('p');

    const rootRulePre = read((await inertHtmlDocument('<style>html{white-space:pre}</style><p>Frame 1\nFrame 2</p>'))!);
    expect(rootRulePre.tags).not.toContain('svg');
    expect(rootRulePre.tags).toContain('style');
    expect(rootRulePre.tags).toContain('p');

    const rootRuleRtl = read((await inertHtmlDocument('<style>HTML{direction:rtl}</style><p>مرحبا</p>'))!);
    expect(rootRuleRtl.tags).not.toContain('svg');
    expect(rootRuleRtl.tags).toContain('style');
    expect(rootRuleRtl.tags).toContain('p');

    const descendantLightOnUnsupportedBg = read((await inertHtmlDocument('<body style="background:hsl(0,0%,0%)"><p style="color:#fff">READ ME</p></body>'))!);
    expect(descendantLightOnUnsupportedBg.tags).not.toContain('svg');
    expect(descendantLightOnUnsupportedBg.tags).toContain('p');
  });

  it('keeps grapheme clusters together and expands narrow SVG viewports to avoid clipping', async () => {
    const context = { font: '', measureText: vi.fn((s: string) => ({ width: s.length ? 10 : 0 })) };
    vi.stubGlobal('OffscreenCanvas', class { getContext() { return context; } });
    try {
      const render = await prepareLocalHtml('<body style="margin:0;font:16px system-ui"><p>cafe\u0301</p></body>');
      if (typeof render !== 'function') throw new Error('Expected a report');
      const rows = read(render(32)).all('text');
      expect(rows).toHaveLength(2);
      expect(render(32)).toContain('e\u0301');
    } finally {
      vi.unstubAllGlobals();
    }

    const padded = await prepareLocalHtml('<body style="margin:0;padding:128px"><article>READ ME</article></body>');
    if (typeof padded !== 'function') throw new Error('Expected a report');
    const narrow = read(padded(100));
    expect(Number(narrow.all('svg')[0].width)).toBeGreaterThan(Number(narrow.all('text')[0].x));
  });
});
