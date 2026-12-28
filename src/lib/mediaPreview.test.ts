import { describe, expect, it } from 'vitest';
import {
  classifyVideoMediaError,
  detectMediaKind,
  isRelativeMediaPath,
  resolveRelativeMediaPath,
} from './mediaPreview';

describe('mediaPreview helpers', () => {
  it('detects video and image media kinds', () => {
    expect(detectMediaKind('renders/clip.mp4')).toBe('video');
    expect(detectMediaKind('renders/clip.WEBM?t=1')).toBe('video');
    expect(detectMediaKind('renders/clip.mp4#t=5')).toBe('video');
    expect(detectMediaKind('renders/my%23clip.mp4')).toBe('video');
    expect(detectMediaKind('renders/my#clip.mp4')).toBe('video');
    expect(detectMediaKind('renders/demo.mp4#2.mp4', { isDecodedPath: true })).toBe('video');
    expect(detectMediaKind('renders/demo.mp4#2.txt', { isDecodedPath: true })).toBeNull();
    expect(detectMediaKind('renders/shot%20A.mp4', { isDecodedPath: true })).toBe('video');
    expect(detectMediaKind('shots/frame.png')).toBe('image');
    expect(detectMediaKind('shots/frame#2.png?v=1')).toBe('image');
    expect(detectMediaKind('notes/readme.md')).toBeNull();
  });

  it('recognizes relative media paths and excludes schemes or absolute drive paths', () => {
    expect(isRelativeMediaPath('renders/demo.mp4')).toBe(true);
    expect(isRelativeMediaPath('./renders/my video 中文.mp4')).toBe(true);
    expect(isRelativeMediaPath('renders/my%23clip.mp4')).toBe(true);
    expect(isRelativeMediaPath('renders/my#clip.mp4')).toBe(true);
    expect(isRelativeMediaPath('https://example.com/demo.mp4')).toBe(false);
    expect(isRelativeMediaPath('file:///C:/renders/demo.mp4')).toBe(false);
    expect(isRelativeMediaPath('C:/renders/demo.mp4')).toBe(false);
    expect(isRelativeMediaPath('/artifacts/demo.mp4')).toBe(false);
    expect(isRelativeMediaPath('/absolute/demo.mp4')).toBe(false);
    expect(isRelativeMediaPath('\\renders\\demo.mp4')).toBe(false);
    expect(isRelativeMediaPath('\\demo.mp4')).toBe(false);
    expect(isRelativeMediaPath('\\\\server\\share\\demo.mp4')).toBe(false);
    expect(isRelativeMediaPath('//server/share/demo.mp4')).toBe(false);
  });

  it('resolves relative media links against workspace root including spaces and non-ASCII names', () => {
    expect(resolveRelativeMediaPath('renders/clip.mp4', 'P:/ws/project')).toBe(
      'P:/ws/project/renders/clip.mp4',
    );
    expect(resolveRelativeMediaPath('./demos/my clip 中文.mp4', 'P:\\ws\\project\\')).toBe(
      'P:/ws/project/demos/my clip 中文.mp4',
    );
    expect(
      resolveRelativeMediaPath('demos/my%20clip%20%E4%B8%AD%E6%96%87.mp4', '/home/user/proj'),
    ).toBe('/home/user/proj/demos/my clip 中文.mp4');
    expect(resolveRelativeMediaPath('renders/my%23clip.mp4', '/home/user/proj')).toBe(
      '/home/user/proj/renders/my#clip.mp4',
    );
    expect(resolveRelativeMediaPath('renders/my#clip.mp4', '/home/user/proj')).toBe(
      '/home/user/proj/renders/my#clip.mp4',
    );
    expect(resolveRelativeMediaPath('renders/clip.mp4#t=5', '/home/user/proj')).toBe(
      '/home/user/proj/renders/clip.mp4',
    );
    expect(resolveRelativeMediaPath('sub/../renders/clip.mp4', '/home/user/proj')).toBe(
      '/home/user/proj/renders/clip.mp4',
    );
    expect(
      resolveRelativeMediaPath('renders/demo.mp4#2.mp4', '/home/user/proj', { isDecodedPath: true }),
    ).toBe('/home/user/proj/renders/demo.mp4#2.mp4');
    expect(
      resolveRelativeMediaPath('renders/shot%20A.mp4', '/home/user/proj', { isDecodedPath: true }),
    ).toBe('/home/user/proj/renders/shot%20A.mp4');
  });

  it('rejects path traversal that escapes the workspace root', () => {
    for (const encoded of ['%2Froot.mp4', '%5C%5Cserver%5Cfile.mp4', 'file%3Asecret.mp4', 'a%00b.mp4', '%2e%2e%2fmovie.mp4']) {
      expect(resolveRelativeMediaPath(encoded, 'P:/ws')).toBeNull();
    }
    expect(resolveRelativeMediaPath('../../secret.mp4', '/home/user/proj')).toBeNull();
    expect(resolveRelativeMediaPath('sub/../../escape.mp4', '/home/user/proj')).toBeNull();
    expect(resolveRelativeMediaPath('\\renders\\demo.mp4', '/home/user/proj')).toBeNull();
    expect(resolveRelativeMediaPath('\\\\server\\share\\demo.mp4', '/home/user/proj')).toBeNull();
  });

  it('classifies missing, auth, access, network, and unsupported media errors', () => {
    expect(classifyVideoMediaError(null, 404).kind).toBe('missing');
    expect(classifyVideoMediaError(null, 401).kind).toBe('access');
    expect(classifyVideoMediaError(null, 401).title).toBe('Authentication required');
    const forbidden = classifyVideoMediaError(null, 403);
    expect(forbidden.kind).toBe('access');
    expect(forbidden.detail).toMatch(/missing|outside/i);
    expect(classifyVideoMediaError(2).kind).toBe('network');
    expect(classifyVideoMediaError(null, 503).kind).toBe('network');
    expect(classifyVideoMediaError(null, 415).kind).toBe('unsupported');
    expect(classifyVideoMediaError(null, 415, 'image').detail).toMatch(/image format/i);
    expect(classifyVideoMediaError(null, 503, 'image').detail).toMatch(/image stream/i);
    expect(classifyVideoMediaError(null, null, 'image').title).toBe('Unable to preview image');
    expect(classifyVideoMediaError(3).kind).toBe('unsupported');
    expect(classifyVideoMediaError(4).kind).toBe('unsupported');
    expect(classifyVideoMediaError(null).kind).toBe('unsupported');
  });
});
