import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cuemeshClient } from '../api/cuemeshClient';
import { classifyDirectResourceUrl, useWorkbenchStore } from './useWorkbenchStore';

const initial = useWorkbenchStore.getState();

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

describe('right pane direct media and presentation routing actions', () => {
  beforeEach(() => {
    useWorkbenchStore.setState({ rightTabs: [], activeRightTabId: '', loadedFiles: {} });
    vi.spyOn(cuemeshClient, 'postTraceLog').mockResolvedValue(undefined);
    vi.spyOn(cuemeshClient, 'readWorkspaceFile').mockRejectedValue(
      new Error('should not call readWorkspaceFile for direct resource URLs'),
    );
  });

  afterEach(() => {
    useWorkbenchStore.setState(initial, true);
    vi.restoreAllMocks();
  });

  it('preserves full query params and derives presentation title for relative /api/media URLs', async () => {
    await useWorkbenchStore.getState().openFileInRightPane('/api/media?path=%2Fexports%2Fdeck.pptx&v=2');
    const { rightTabs, activeRightTabId } = useWorkbenchStore.getState();
    expect(rightTabs).toHaveLength(1);
    expect(rightTabs[0]).toMatchObject({
      kind: 'presentation',
      mediaKind: 'presentation',
      title: 'deck.pptx',
      url: 'http://127.0.0.1:17475/api/media?path=%2Fexports%2Fdeck.pptx&v=2',
      presentationUrl: 'http://127.0.0.1:17475/api/media?path=%2Fexports%2Fdeck.pptx&v=2',
    });
    expect(activeRightTabId).toBe(rightTabs[0].id);
  });

  it('keeps distinct relative /api/media presentations in separate tabs without collapsing query strings', () => {
    const nowSpy = vi.spyOn(Date, 'now');
    nowSpy.mockReturnValueOnce(1001).mockReturnValueOnce(1002);
    useWorkbenchStore.getState().openPresentationInRightPane('/api/media?path=%2Fexports%2Fa.pptx&v=1');
    useWorkbenchStore.getState().openPresentationInRightPane('/api/media?path=%2Fexports%2Fb.pptx&v=1');
    const { rightTabs } = useWorkbenchStore.getState();
    expect(rightTabs).toHaveLength(2);
    expect(rightTabs.map((tab) => tab.title)).toEqual(['a.pptx', 'b.pptx']);
    expect(rightTabs.map((tab) => tab.url)).toEqual([
      'http://127.0.0.1:17475/api/media?path=%2Fexports%2Fa.pptx&v=1',
      'http://127.0.0.1:17475/api/media?path=%2Fexports%2Fb.pptx&v=1',
    ]);
  });

  it('derives filename from path query param for full local HTTP /api/media presentation URLs', async () => {
    const url = 'http://127.0.0.1:8765/api/media?path=C%3A%5Cexports%5Creview.pptx&v=2';
    await useWorkbenchStore.getState().openFileInRightPane(url);
    const { rightTabs } = useWorkbenchStore.getState();
    expect(rightTabs).toHaveLength(1);
    expect(rightTabs[0]).toMatchObject({
      kind: 'presentation',
      mediaKind: 'presentation',
      title: 'review.pptx',
      url,
      presentationUrl: url,
    });
  });

  it('preserves query params and infers image/video kind and title for relative /api/media and /artifacts URLs', async () => {
    const nowSpy = vi.spyOn(Date, 'now');
    nowSpy.mockReturnValueOnce(2001).mockReturnValueOnce(2002).mockReturnValueOnce(2003);

    await useWorkbenchStore.getState().openFileInRightPane('/api/media?path=%2Fexports%2Fppt%2Frender.png&v=3');
    await useWorkbenchStore.getState().openFileInRightPane('/api/media?path=%2Fexports%2Fdemo.mp4&v=2');
    useWorkbenchStore.getState().openMediaInRightPane('/artifacts/run-1/preview.mov?token=abc');

    const { rightTabs } = useWorkbenchStore.getState();
    expect(rightTabs).toHaveLength(3);
    expect(rightTabs[0]).toMatchObject({
      kind: 'media',
      mediaKind: 'image',
      title: 'render.png',
      url: 'http://127.0.0.1:7474/api/v1/files/stream?path=%2Fexports%2Fppt%2Frender.png',
    });
    expect(rightTabs[1]).toMatchObject({
      kind: 'media',
      mediaKind: 'video',
      title: 'demo.mp4',
      url: 'http://127.0.0.1:7474/api/v1/files/stream?path=%2Fexports%2Fdemo.mp4',
    });
    expect(rightTabs[2]).toMatchObject({
      kind: 'media',
      mediaKind: 'video',
      title: 'preview.mov',
      url: 'http://127.0.0.1:17475/artifacts/run-1/preview.mov?token=abc',
    });
  });

  it('infers video kind and filename from path query param on full local HTTP /api/media video URLs', () => {
    const url = 'http://127.0.0.1:8765/api/media?path=%2Fexports%2Fclip.webm&download=1';
    useWorkbenchStore.getState().openMediaInRightPane(url);
    const { rightTabs } = useWorkbenchStore.getState();
    expect(rightTabs).toHaveLength(1);
    expect(rightTabs[0]).toMatchObject({
      kind: 'media',
      mediaKind: 'video',
      title: 'clip.webm',
      url: 'http://127.0.0.1:7474/api/v1/files/stream?path=%2Fexports%2Fclip.webm',
    });
  });

  it('falls back to Image Preview title for data image URLs', () => {
    const url = 'data:image/png;base64,iVBORw0KGgo=';
    useWorkbenchStore.getState().openMediaInRightPane(url);
    const { rightTabs } = useWorkbenchStore.getState();
    expect(rightTabs).toHaveLength(1);
    expect(rightTabs[0]).toMatchObject({
      kind: 'media',
      mediaKind: 'image',
      title: 'Image Preview',
      url,
    });
  });

  it('falls back to pathname when query path param is missing', () => {
    const url = 'http://127.0.0.1:8765/slides/review%20deck.pptx?download=1';
    useWorkbenchStore.getState().openPresentationInRightPane(url);
    const { rightTabs } = useWorkbenchStore.getState();
    expect(rightTabs).toHaveLength(1);
    expect(rightTabs[0]).toMatchObject({
      kind: 'presentation',
      mediaKind: 'presentation',
      title: 'review deck.pptx',
      url,
    });
  });
});
