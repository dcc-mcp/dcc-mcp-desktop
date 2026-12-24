import { unzipSync, zipSync } from 'fflate';

const REL_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
export const EMU_PER_INCH = 914400;

export interface PptxShape {
  id: string;
  name: string;
  kind: 'text' | 'image';
  x: number;
  y: number;
  width: number;
  height: number;
  text: string;
  fontSizePt?: number;
  color?: string;
  imageUrl?: string;
  xmlId?: string;
}

export interface PptxSlide {
  id: string;
  index: number;
  xmlPath: string;
  xml: string;
  backgroundColor: string;
  shapes: PptxShape[];
}

export interface PptxDeck {
  width: number;
  height: number;
  slides: PptxSlide[];
  entries: Record<string, Uint8Array>;
  objectUrls: string[];
}

type XmlContainer = Document | Element;

function localName(node: XmlContainer | null, name: string): Element | null {
  if (!node) return null;
  return node.getElementsByTagNameNS('*', name)[0] || null;
}

function allLocal(node: XmlContainer, name: string): Element[] {
  return Array.from(node.getElementsByTagNameNS('*', name));
}

function attr(node: Element | null, name: string, namespace?: string): string {
  if (!node) return '';
  return namespace ? node.getAttributeNS(namespace, name) || '' : node.getAttribute(name) || '';
}

function numberAttr(node: Element | null, name: string, fallback = 0): number {
  const value = Number(attr(node, name));
  return Number.isFinite(value) ? value : fallback;
}

export function resolveZipPath(basePath: string, target: string): string {
  const normalizedTarget = target.replace(/\\/g, '/');
  const base = normalizedTarget.startsWith('/') ? [] : basePath.replace(/\\/g, '/').split('/').slice(0, -1);
  for (const part of normalizedTarget.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') base.pop();
    else base.push(part);
  }
  return base.join('/');
}

function decode(bytes: Uint8Array | undefined): string {
  return bytes ? new TextDecoder().decode(bytes) : '';
}

function toCssColor(node: Element | null): string | undefined {
  if (!node) return undefined;
  const srgb = localName(node, 'srgbClr');
  const value = srgb ? attr(srgb, 'val') : '';
  return value ? `#${value}` : undefined;
}

function mediaType(path: string): string {
  const ext = path.split('.').pop()?.toLowerCase();
  if (ext === 'png') return 'image/png';
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
  if (ext === 'gif') return 'image/gif';
  if (ext === 'svg') return 'image/svg+xml';
  return 'application/octet-stream';
}

function readRelationships(entries: Record<string, Uint8Array>, relsPath: string): Map<string, string> {
  const xml = decode(entries[relsPath]);
  if (!xml) return new Map();
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const map = new Map<string, string>();
  for (const relationship of Array.from(doc.getElementsByTagName('*'))) {
    if (!relationship.localName?.toLowerCase().includes('relationship')) continue;
    const id = attr(relationship, 'Id');
    const target = attr(relationship, 'Target');
    const targetMode = attr(relationship, 'TargetMode');
    if (targetMode.toLowerCase() === 'external') continue;
    if (id && target) map.set(id, resolveZipPath(relsPath.replace('/_rels/', '/'), target));
  }
  return map;
}

function parseShape(shape: Element, slideRelationships: Map<string, string>, entries: Record<string, Uint8Array>, objectUrls: string[]): PptxShape | null {
  const nv = localName(shape, 'cNvPr');
  const transform = localName(localName(shape, 'spPr') || shape, 'xfrm');
  const off = localName(transform || shape, 'off');
  const ext = localName(transform || shape, 'ext');
  const x = numberAttr(off, 'x');
  const y = numberAttr(off, 'y');
  const width = Math.max(1, numberAttr(ext, 'cx', EMU_PER_INCH));
  const height = Math.max(1, numberAttr(ext, 'cy', EMU_PER_INCH));
  const id = attr(nv, 'id') || `${x}-${y}`;
  const name = attr(nv, 'name') || id;

  if (shape.localName === 'pic') {
    const blip = localName(shape, 'blip');
    const relationshipId = attr(blip, 'embed', REL_NS) || attr(blip, 'r:embed');
    const mediaPath = slideRelationships.get(relationshipId);
    if (!mediaPath || !entries[mediaPath]) return null;
    const bytes = entries[mediaPath]!;
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const url = URL.createObjectURL(new Blob([copy.buffer], { type: mediaType(mediaPath) }));
    objectUrls.push(url);
    return { id, name, kind: 'image', x, y, width, height, text: '', imageUrl: url, xmlId: id };
  }

  if (shape.localName !== 'sp') return null;
  const paragraphs = allLocal(shape, 'p')
    .map((paragraph) => allLocal(paragraph, 't').map((text) => text.textContent || '').join(''))
    .filter((text) => text.length > 0);
  if (paragraphs.length === 0) return null;
  const runProperties = localName(shape, 'rPr') || localName(shape, 'defRPr');
  const fontSize = numberAttr(runProperties, 'sz');
  return {
    id,
    name,
    kind: 'text',
    x,
    y,
    width,
    height,
    text: paragraphs.join('\n'),
    fontSizePt: fontSize > 0 ? fontSize / 100 : undefined,
    color: toCssColor(runProperties),
    xmlId: id,
  };
}

const DRAWING_NS = 'http://schemas.openxmlformats.org/drawingml/2006/main';

function findShapeElement(doc: Document, xmlId: string): Element | null {
  for (const node of allLocal(doc.documentElement, 'sp')) {
    const nv = localName(node, 'cNvPr');
    if (nv && attr(nv, 'id') === xmlId) return node;
  }
  return null;
}

function setParagraphText(doc: Document, paragraph: Element, text: string): void {
  const textNodes = allLocal(paragraph, 't');
  if (textNodes.length > 0) {
    textNodes[0]!.textContent = text;
    for (let i = 1; i < textNodes.length; i += 1) {
      textNodes[i]!.textContent = '';
    }
    return;
  }
  const existingRun = localName(paragraph, 'r');
  if (existingRun) {
    const tEl = doc.createElementNS(existingRun.namespaceURI || DRAWING_NS, `${existingRun.prefix ? `${existingRun.prefix}:` : ''}t`);
    tEl.textContent = text;
    existingRun.appendChild(tEl);
    return;
  }
  const ns = paragraph.namespaceURI || DRAWING_NS;
  const prefix = paragraph.prefix ? `${paragraph.prefix}:` : '';
  const run = doc.createElementNS(ns, `${prefix}r`);
  const tEl = doc.createElementNS(ns, `${prefix}t`);
  tEl.textContent = text;
  run.appendChild(tEl);
  const endPara = localName(paragraph, 'endParaRPr');
  if (endPara && endPara.parentNode === paragraph) paragraph.insertBefore(run, endPara);
  else paragraph.appendChild(run);
}

export function updateSlideXmlShapeText(xml: string, shape: PptxShape): string {
  if (shape.kind !== 'text' || !shape.xmlId) return xml;
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length > 0) return xml;
  const shapeEl = findShapeElement(doc, shape.xmlId);
  if (!shapeEl) return xml;
  const txBody = localName(shapeEl, 'txBody');
  if (!txBody) return xml;
  const lines = shape.text.split(/\r?\n/);
  const existingParagraphs = allLocal(txBody, 'p');
  if (existingParagraphs.length === 0) {
    const ns = DRAWING_NS;
    for (const line of lines) {
      const pEl = doc.createElementNS(ns, 'a:p');
      const rEl = doc.createElementNS(ns, 'a:r');
      const tEl = doc.createElementNS(ns, 'a:t');
      tEl.textContent = line;
      rEl.appendChild(tEl);
      pEl.appendChild(rEl);
      txBody.appendChild(pEl);
    }
    return new XMLSerializer().serializeToString(doc);
  }
  const templateParagraph = existingParagraphs[0]!;
  for (let i = 0; i < lines.length; i += 1) {
    let pEl = existingParagraphs[i];
    if (!pEl) {
      pEl = templateParagraph.cloneNode(true) as Element;
      const runs = allLocal(pEl, 'r');
      for (let r = 1; r < runs.length; r += 1) {
        runs[r]!.parentNode?.removeChild(runs[r]!);
      }
      txBody.appendChild(pEl);
    }
    setParagraphText(doc, pEl, lines[i] ?? '');
  }
  for (let i = lines.length; i < existingParagraphs.length; i += 1) {
    const stale = existingParagraphs[i]!;
    stale.parentNode?.removeChild(stale);
  }
  return new XMLSerializer().serializeToString(doc);
}

function replaceShapeText(xml: string, shape: PptxShape): string {
  return updateSlideXmlShapeText(xml, shape);
}

export async function parsePptx(arrayBuffer: ArrayBuffer): Promise<PptxDeck> {
  const entries = unzipSync(new Uint8Array(arrayBuffer));
  const presentationPath = 'ppt/presentation.xml';
  const presentationXml = decode(entries[presentationPath]);
  if (!presentationXml) throw new Error('PPTX 缺少 ppt/presentation.xml');
  const presentation = new DOMParser().parseFromString(presentationXml, 'application/xml');
  const slideSize = localName(presentation, 'sldSz');
  const width = numberAttr(slideSize, 'cx', 12192000);
  const height = numberAttr(slideSize, 'cy', 6858000);
  const presentationRels = readRelationships(entries, 'ppt/_rels/presentation.xml.rels');
  const slideIds = allLocal(presentation, 'sldId');
  const objectUrls: string[] = [];
  const slides: PptxSlide[] = [];

  for (let index = 0; index < slideIds.length; index += 1) {
    const slideId = slideIds[index]!;
    const relationshipId = attr(slideId, 'id', REL_NS) || attr(slideId, 'r:id');
    const slidePath = presentationRels.get(relationshipId);
    if (!slidePath) continue;
    const xml = decode(entries[slidePath]);
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    const slideRelsPath = slidePath.replace('/slides/', '/slides/_rels/') + '.rels';
    const relationships = readRelationships(entries, slideRelsPath);
    const backgroundNode = localName(doc.documentElement, 'bg');
    const background = toCssColor(localName(backgroundNode, 'solidFill')) || '#ffffff';
    const shapes = allLocal(doc.documentElement, 'sp')
      .concat(allLocal(doc.documentElement, 'pic'))
      .map((shape) => parseShape(shape, relationships, entries, objectUrls))
      .filter((shape): shape is PptxShape => Boolean(shape));
    slides.push({ id: attr(slideId, 'id') || `slide-${index + 1}`, index, xmlPath: slidePath, xml, backgroundColor: background, shapes });
  }

  return { width, height, slides, entries, objectUrls };
}

export function disposePptxDeck(deck: PptxDeck): void {
  deck.objectUrls.forEach((url) => URL.revokeObjectURL(url));
}

export function buildPptxBlob(deck: PptxDeck, slides: PptxSlide[]): Blob {
  const entries: Record<string, Uint8Array> = { ...deck.entries };
  for (const slide of slides) {
    let xml = slide.xml;
    for (const shape of slide.shapes) xml = replaceShapeText(xml, shape);
    entries[slide.xmlPath] = new TextEncoder().encode(xml);
  }
  const zipped = zipSync(entries, { level: 6 });
  return new Blob([zipped], { type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' });
}
