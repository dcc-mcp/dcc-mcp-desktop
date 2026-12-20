import { zipSync } from 'fflate';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { computeSlideFontSizePx } from '../components/presentation/PresentationPreviewSurface';
import { EMU_PER_INCH, parsePptx, resolveZipPath, updateSlideXmlShapeText } from './pptx';

/**
 * Minimal XML DOM implementation for Node-based Vitest tests of OOXML parsing
 * and namespace-agnostic text updates. Real browsers supply native DOMParser
 * and XMLSerializer.
 */
class MiniElement {
  nodeName: string;
  localName: string;
  prefix: string | null;
  namespaceURI: string | null;
  attributes = new Map<string, string>();
  children: MiniElement[] = [];
  parentNode: MiniElement | null = null;
  private textValue: string | null = null;

  constructor(tagName: string, namespaceURI: string | null = null) {
    this.nodeName = tagName;
    const colon = tagName.indexOf(':');
    this.prefix = colon >= 0 ? tagName.slice(0, colon) : null;
    this.localName = colon >= 0 ? tagName.slice(colon + 1) : tagName;
    this.namespaceURI = namespaceURI;
  }

  get textContent(): string {
    if (this.children.length === 0) return this.textValue ?? '';
    return this.children.map((c) => c.textContent).join('');
  }

  set textContent(value: string) {
    this.children = [];
    this.textValue = value;
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  getAttributeNS(_ns: string, name: string): string | null {
    for (const [k, v] of this.attributes.entries()) {
      if (!k.includes(':')) continue;
      const local = k.split(':').pop();
      if (local === name) return v;
    }
    return null;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  appendChild(child: MiniElement): MiniElement {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  insertBefore(child: MiniElement, ref: MiniElement): MiniElement {
    const idx = this.children.indexOf(ref);
    child.parentNode = this;
    if (idx < 0) this.children.push(child);
    else this.children.splice(idx, 0, child);
    return child;
  }

  removeChild(child: MiniElement): MiniElement {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  cloneNode(deep = false): MiniElement {
    const copy = new MiniElement(this.nodeName, this.namespaceURI);
    for (const [k, v] of this.attributes.entries()) copy.attributes.set(k, v);
    if (deep) {
      for (const child of this.children) copy.appendChild(child.cloneNode(true));
      if (this.children.length === 0) copy.textValue = this.textValue;
    }
    return copy;
  }

  getElementsByTagName(name: string): MiniElement[] {
    return this.getElementsByTagNameNS('*', name);
  }

  getElementsByTagNameNS(_ns: string, name: string): MiniElement[] {
    const out: MiniElement[] = [];
    const visit = (el: MiniElement) => {
      for (const child of el.children) {
        if (name === '*' || child.localName === name) out.push(child);
        visit(child);
      }
    };
    visit(this);
    return out;
  }

  toXml(): string {
    const attrs = Array.from(this.attributes.entries())
      .map(([k, v]) => ` ${k}="${v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')}"`)
      .join('');
    if (this.children.length === 0 && (this.textValue === null || this.textValue === '')) {
      return `<${this.nodeName}${attrs}/>`;
    }
    if (this.children.length === 0) {
      const escaped = (this.textValue ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
      return `<${this.nodeName}${attrs}>${escaped}</${this.nodeName}>`;
    }
    return `<${this.nodeName}${attrs}>${this.children.map((c) => c.toXml()).join('')}</${this.nodeName}>`;
  }
}

function unescapeXml(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function parseMiniXml(xml: string): {
  documentElement: MiniElement;
  getElementsByTagName: (name: string) => MiniElement[];
  getElementsByTagNameNS: (ns: string, name: string) => MiniElement[];
  createElementNS: (ns: string, tag: string) => MiniElement;
} {
  const tokens = xml.replace(/<\?[\s\S]*?\?>/g, '').match(/<\/?[^>]+>|[^<]+/g) ?? [];
  const stack: MiniElement[] = [];
  let root: MiniElement | null = null;
  for (const token of tokens) {
    if (token.startsWith('</')) {
      stack.pop();
    } else if (token.startsWith('<')) {
      const selfClosing = token.endsWith('/>');
      const inner = token.slice(1, selfClosing ? -2 : -1).trim();
      const firstSpace = inner.search(/\s/);
      const tag = firstSpace >= 0 ? inner.slice(0, firstSpace) : inner;
      const attrText = firstSpace >= 0 ? inner.slice(firstSpace) : '';
      const el = new MiniElement(tag);
      for (const match of attrText.matchAll(/([:\w-]+)\s*=\s*"([^"]*)"/g)) {
        el.setAttribute(match[1]!, unescapeXml(match[2]!));
      }
      if (stack.length === 0) root = el;
      else stack[stack.length - 1]!.appendChild(el);
      if (!selfClosing) stack.push(el);
    } else if (stack.length > 0 && token.trim().length > 0) {
      stack[stack.length - 1]!.textContent = unescapeXml(token);
    }
  }
  const documentElement = root ?? new MiniElement('root');
  return {
    documentElement,
    getElementsByTagName: (name: string) => documentElement.getElementsByTagName(name),
    getElementsByTagNameNS: (ns: string, name: string) => documentElement.getElementsByTagNameNS(ns, name),
    createElementNS: (ns: string, tag: string) => new MiniElement(tag, ns),
  };
}

function installXmlGlobals() {
  vi.stubGlobal('DOMParser', class {
    parseFromString(xml: string) {
      return parseMiniXml(xml);
    }
  });
  vi.stubGlobal('XMLSerializer', class {
    serializeToString(doc: { documentElement: MiniElement }) {
      return doc.documentElement.toXml();
    }
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('pptx path resolution, parsing, font scaling, and XML text editing', () => {
  it('resolves both relative and root-relative zip targets', () => {
    expect(resolveZipPath('ppt/presentation.xml.rels', 'slides/slide1.xml')).toBe('ppt/slides/slide1.xml');
    expect(resolveZipPath('ppt/presentation.xml.rels', '/ppt/slides/slide1.xml')).toBe('ppt/slides/slide1.xml');
    expect(resolveZipPath('ppt/slides/slide1.xml.rels', '../media/image1.png')).toBe('ppt/media/image1.png');
    expect(resolveZipPath('ppt/slides/slide1.xml.rels', '/ppt/media/image1.png')).toBe('ppt/media/image1.png');
    expect(resolveZipPath('ppt/slides/slide1.xml.rels', './notes\\note1.xml')).toBe('ppt/slides/notes/note1.xml');
  });

  it('defaults slide background to white when <p:bg> is absent even with dark shape fills', async () => {
    installXmlGlobals();
    const enc = new TextEncoder();
    const archive = zipSync({
      'ppt/presentation.xml': enc.encode(
        '<p:presentation xmlns:p="urn:p" xmlns:r="urn:r"><p:sldSz cx="12192000" cy="6858000"/><p:sldIdLst><p:sldId id="256" r:id="rId1"/><p:sldId id="257" r:id="rId2"/></p:sldIdLst></p:presentation>',
      ),
      'ppt/_rels/presentation.xml.rels': enc.encode(
        '<Relationships><Relationship Id="rId1" Target="/ppt/slides/slide1.xml"/><Relationship Id="rId2" Target="slides/slide2.xml"/><Relationship Id="rId3" Target="https://example.com" TargetMode="External"/></Relationships>',
      ),
      'ppt/slides/slide1.xml': enc.encode(
        '<p:sld xmlns:p="urn:p" xmlns:a="urn:a"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="7" name="Title"/></p:nvSpPr><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1000" cy="500"/></a:xfrm></p:spPr><p:txBody><a:p><a:r><a:rPr sz="1600"><a:solidFill><a:srgbClr val="000000"/></a:solidFill></a:rPr><a:t>Hello</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>',
      ),
      'ppt/slides/slide2.xml': enc.encode(
        '<p:sld xmlns:p="urn:p" xmlns:a="urn:a"><p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="102030"/></a:solidFill></p:bgPr></p:bg><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="8" name="Body"/></p:nvSpPr><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1000" cy="500"/></a:xfrm></p:spPr><p:txBody><a:p><a:r><a:rPr sz="2400"><a:solidFill><a:srgbClr val="ffffff"/></a:solidFill></a:rPr><a:t>Dark</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>',
      ),
    });

    const deck = await parsePptx(archive.buffer.slice(archive.byteOffset, archive.byteOffset + archive.byteLength));
    expect(deck.slides).toHaveLength(2);
    expect(deck.slides[0]!.backgroundColor).toBe('#ffffff');
    expect(deck.slides[0]!.shapes[0]!.color).toBe('#000000');
    expect(deck.slides[0]!.shapes[0]!.fontSizePt).toBe(16);
    expect(deck.slides[1]!.backgroundColor).toBe('#102030');
    expect(deck.slides[1]!.shapes[0]!.text).toBe('Dark');
  });

  it('updates text with namespace-agnostic XML nodes without leaving stale empty paragraphs', () => {
    installXmlGlobals();
    const xml =
      '<p0:sld xmlns:p0="urn:p" xmlns:d="urn:a"><p0:cSld><p0:spTree>' +
      '<p0:sp><p0:nvSpPr><p0:cNvPr id="42" name="Note"/></p0:nvSpPr>' +
      '<p0:txBody><d:p><d:r><d:t>Line 1</d:t></d:r></d:p><d:p><d:r><d:t>Line 2</d:t></d:r></d:p><d:p><d:r><d:t>Line 3</d:t></d:r></d:p></p0:txBody>' +
      '</p0:sp></p0:spTree></p0:cSld></p0:sld>';

    const shrunk = updateSlideXmlShapeText(xml, {
      id: '42',
      name: 'Note',
      kind: 'text',
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      text: 'Alpha & <Beta>',
      xmlId: '42',
    });
    expect(shrunk).toContain('Alpha &amp; &lt;Beta&gt;');
    expect(shrunk.match(/<d:p>/g)).toHaveLength(1);
    expect(shrunk).not.toContain('Line 2');
    expect(shrunk).not.toContain('Line 3');

    const expanded = updateSlideXmlShapeText(shrunk, {
      id: '42',
      name: 'Note',
      kind: 'text',
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      text: 'One\nTwo\nThree',
      xmlId: '42',
    });
    expect(expanded.match(/<d:p>/g)).toHaveLength(3);
    expect(expanded).toContain('One');
    expect(expanded).toContain('Two');
    expect(expanded).toContain('Three');
  });

  it('converts OOXML point sizes from EMU deck width to container CSS pixels', () => {
    const sixteenByNineEmu = 12192000;
    expect(sixteenByNineEmu / EMU_PER_INCH).toBeCloseTo(13.3333, 3);
    expect(computeSlideFontSizePx(16, sixteenByNineEmu, 960, false)).toBeCloseTo(16, 2);
    expect(computeSlideFontSizePx(32, sixteenByNineEmu, 960, false)).toBeCloseTo(32, 2);
    expect(computeSlideFontSizePx(16, sixteenByNineEmu, 140, true)).toBeCloseTo(2.33, 1);
    expect(computeSlideFontSizePx(16, sixteenByNineEmu, 960, false)).toBeLessThan(100);
  });
});
