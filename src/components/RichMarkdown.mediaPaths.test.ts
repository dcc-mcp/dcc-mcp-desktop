import { describe, expect, it } from 'vitest';
import { resolvePreviewableMediaUrl } from './RichMarkdown';

describe('Markdown file references and native media paths', () => {
  it.each([
    ['Q:\\project\\renders\\审片 #1.mp4', 'video'],
    ['/project/stills/front #1.png', 'image'],
    ['Q:/project/renders/50%25 #12.mp4', 'video'],
    ['Q:/project/test%20with?question.mp4', 'video'],
  ])('does not decode the native filename again when previewing %s', (path, kind) => {
    const media = resolvePreviewableMediaUrl(path, { isDecodedPath: true });
    expect(media?.kind).toBe(kind);
    const url = new URL(media!.url);
    expect(url.pathname).toBe('/api/v1/files/stream');
    expect(url.searchParams.get('path')).toBe(path.replace(/\\/g, '/'));
    expect(url.hash).toBe('');
  });

  it('leaves relative links for the originating workspace and rejects unsupported paths', () => {
    for (const input of ['renders/clip.mp4', 'assets/frame.png', 'https://example.org/take.mov', '/tmp/report.html', ' ']) {
      expect(resolvePreviewableMediaUrl(input, { isDecodedPath: true })).toBeNull();
    }
    expect(resolvePreviewableMediaUrl('https://example.org/clip.mp4?part=3')).toEqual({
      kind: 'video', url: 'https://example.org/clip.mp4?part=3',
    });
  });
});
