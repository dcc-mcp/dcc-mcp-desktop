import { describe, expect, it } from 'vitest';
import { classifyDirectResourceUrl } from './useWorkbenchStore';

describe('classifyDirectResourceUrl', () => {
  it('routes media files inside a ppt directory to media instead of presentation', () => {
    expect(classifyDirectResourceUrl('/api/media?path=%2Fexports%2Fppt%2Frender.png')).toBe('media');
    expect(classifyDirectResourceUrl('http://127.0.0.1:8765/api/media?path=%2Fexports%2Fppt%2Frender.png')).toBe('media');
    expect(classifyDirectResourceUrl('http://127.0.0.1:8765/api/image-preview?path=%2Fexports%2Fppt%2Fshot.webp')).toBe('media');
    expect(classifyDirectResourceUrl('data:image/png;base64,iVBORw0KGgo=')).toBe('media');
  });

  it('routes direct API and HTTP presentation URLs including extra query parameters', () => {
    expect(classifyDirectResourceUrl('/api/media?path=%2Fexports%2Fdeck.pptx&v=2')).toBe('presentation');
    expect(classifyDirectResourceUrl('http://localhost:8765/api/media?path=C%3A%5Cexports%5Cdeck.pptx')).toBe('presentation');
    expect(classifyDirectResourceUrl('http://[::1]:8765/api/media?path=%2Ftmp%2Fshow.odp&raw=1')).toBe('presentation');
    expect(classifyDirectResourceUrl('https://example.com/slides/review.pptx?download=1')).toBe('presentation');
  });

  it('leaves local, relative, and ellipsis-truncated presentation paths to standard workspace resolution', () => {
    expect(classifyDirectResourceUrl('.../demo.pptx')).toBeNull();
    expect(classifyDirectResourceUrl('exports/demo.pptx')).toBeNull();
    expect(classifyDirectResourceUrl('/workspace/exports/demo.pptx')).toBeNull();
    expect(classifyDirectResourceUrl('C:/projects/demo.pptx')).toBeNull();
    expect(classifyDirectResourceUrl('file:///workspace/demo.pptx')).toBeNull();
  });
});
