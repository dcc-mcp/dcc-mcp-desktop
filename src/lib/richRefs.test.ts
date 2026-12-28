import { describe, expect, it } from 'vitest';
import {
  buildThreadRefUri,
  buildWebElementRefUri,
  formatBrowserAnnotationMessage,
  parseRichRefUri,
} from './richRefs';

describe('richRefs protocol', () => {
  it('preserves labels and rejects malformed browser annotation coordinates in transcript links', () => {
    expect(parseRichRefUri('https://example.org')).toBeNull();
    expect(parseRichRefUri('region://box?rect=1,2,3&count=unknown')).toMatchObject({
      kind: 'region', label: 'Region', rect: undefined, count: undefined,
    });
    expect(parseRichRefUri('web-el://pin?selector=main&rect=0,1,not-a-number,4')).toMatchObject({
      label: 'main', selector: 'main', rect: undefined,
    });
    expect(parseRichRefUri('web-el://pin')).toMatchObject({ label: 'Web Element' });
    expect(parseRichRefUri('region://box?rect=2.4,3.8,0,-3', 'The frame')).toMatchObject({
      label: 'The frame', rect: { x: 2, y: 4, width: 1, height: 1 },
    });
  });

  it('round trips bare session IDs and uses the explicit label only when provided', () => {
    expect(buildThreadRefUri(' shot/one ')).toBe('thread://shot%2Fone');
    expect(parseRichRefUri('thread://?id=shot%2Fone&label=Review')).toMatchObject({
      kind: 'thread', targetId: 'shot/one', label: 'Review',
    });
    expect(parseRichRefUri('thread://')?.label).toBe('thread');
  });

  it('builds and parses web-el:// element pin URIs', () => {
    const uri = buildWebElementRefUri({
      mode: 'element',
      url: 'https://github.com/dcc-mcp/cuemesh',
      tag: 'h1',
      selector: 'main > h1.title',
      text: 'CueMesh',
      rect: { x: 120, y: 80, width: 320, height: 42 },
      color: 'rgb(240, 240, 242)',
      background: 'rgba(0, 0, 0, 0)',
      opacity: '1',
      font: 'Inter, sans-serif',
      comment: 'Make this heading tighter',
    });
    expect(uri.startsWith('web-el://pin?')).toBe(true);
    const parsed = parseRichRefUri(uri);
    expect(parsed?.kind).toBe('web-el');
    expect(parsed?.tag).toBe('h1');
    expect(parsed?.selector).toBe('main > h1.title');
    expect(parsed?.rect).toEqual({ x: 120, y: 80, width: 320, height: 42 });
  });

  it('builds and parses region:// box selection URIs', () => {
    const uri = buildWebElementRefUri({
      mode: 'region',
      url: 'https://example.com/app',
      tag: 'region',
      selector: '',
      text: 'Selected 3 cards',
      rect: { x: 10, y: 20, width: 400, height: 260 },
      color: '',
      background: '',
      opacity: '1',
      font: '',
      comment: 'Align spacing in this region',
      elementCount: 3,
    });
    expect(uri.startsWith('region://box?')).toBe(true);
    const parsed = parseRichRefUri(uri);
    expect(parsed?.kind).toBe('region');
    expect(parsed?.count).toBe(3);
    expect(parsed?.rect).toEqual({ x: 10, y: 20, width: 400, height: 260 });
  });

  it('parses skill://, mcp-app://, and plugin:// references', () => {
    expect(parseRichRefUri('skill://dcc-model-quality')).toMatchObject({
      kind: 'skill',
      targetId: 'dcc-model-quality',
    });
    expect(parseRichRefUri('mcp-app://lighting-panel')).toMatchObject({
      kind: 'mcp-app',
      targetId: 'lighting-panel',
    });
    expect(parseRichRefUri('plugin://blender-adapter')).toMatchObject({
      kind: 'plugin',
      targetId: 'blender-adapter',
    });
  });

  it('builds and parses thread:// deep-link references safely', () => {
    const uri = buildThreadRefUri('ses_abc123', 'Lighting Review');
    expect(uri).toBe('thread://ses_abc123?label=Lighting+Review');
    expect(parseRichRefUri(uri)).toMatchObject({
      kind: 'thread',
      targetId: 'ses_abc123',
      label: 'Lighting Review',
    });
    expect(parseRichRefUri('thread://ses_raw_only', 'Fallback Title')).toMatchObject({
      kind: 'thread',
      targetId: 'ses_raw_only',
      label: 'Fallback Title',
    });
    expect(parseRichRefUri('thread://bad%ZZencoding')).toMatchObject({
      kind: 'thread',
      targetId: 'bad%ZZencoding',
    });
  });

  it('formats browser annotations with clickable protocol pill and structured details', () => {
    const md = formatBrowserAnnotationMessage({
      mode: 'element',
      url: 'https://github.com/dcc-mcp/dcc-mcp-desktop',
      tag: 'button',
      selector: '#submit-btn',
      text: 'Submit',
      color: '#fff',
      background: '#000',
      opacity: '1',
      font: 'Inter',
      comment: 'Add loading spinner',
    });
    expect(md).toContain('[<button> · github.com](web-el://pin?');
    expect(md).toContain('Add loading spinner');
    expect(md).toContain('Selector: `#submit-btn`');
  });
});
