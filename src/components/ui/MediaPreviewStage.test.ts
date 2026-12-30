import { createElement as h } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { openExternalUrlMock, openPathInOsMock, detectPlatformCapabilitiesMock } = vi.hoisted(() => ({
  openExternalUrlMock: vi.fn().mockResolvedValue(undefined),
  openPathInOsMock: vi.fn().mockResolvedValue(undefined),
  detectPlatformCapabilitiesMock: vi.fn<() => {
    isTauri: boolean; isRemoteOrigin: boolean; isAuroraDock?: boolean;
  }>(),
}));

vi.mock('../../api/workbenchCommands', () => ({
  openExternalUrl: openExternalUrlMock,
  openPathInOs: openPathInOsMock,
}));

vi.mock('../../platform/platformAdapter', async (original) => ({
  ...await original<typeof import('../../platform/platformAdapter')>(),
  detectPlatformCapabilities: detectPlatformCapabilitiesMock,
}));

import { MediaPreviewStage } from './MediaPreviewStage';

let ui: ReactTestRenderer | undefined;

async function flushMicrotasks() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

function findButtonByText(renderer: ReactTestRenderer, label: string) {
  return renderer.root.findAllByType('button').find((btn) =>
    btn.findAll((node) => node.children.includes(label)).length > 0,
  );
}

beforeEach(() => {
  openExternalUrlMock.mockClear();
  openPathInOsMock.mockClear();
  detectPlatformCapabilitiesMock.mockReturnValue({ isTauri: true, isRemoteOrigin: false });
});

afterEach(() => {
  if (ui) {
    act(() => ui!.unmount());
    ui = undefined;
  }
  vi.restoreAllMocks();
});

describe('restricted preview and playback handoff', () => {
  it('invalidates pending and stale external actions when the source or permission changes', async () => {
    const props = {
      title: 'take', mediaKind: 'video' as const, url: 'https://example.test/take', initialError: true,
    };
    let reject!: (error: Error) => void;
    openExternalUrlMock.mockReturnValueOnce(new Promise<void>((_, fail) => { reject = fail; }));
    act(() => { ui = create(h(MediaPreviewStage, { ...props, allowExternalOpen: true })); });
    const oldOpen = findButtonByText(ui!, '外部打开')!.props.onClick;
    act(() => oldOpen());
    act(() => ui!.update(h(MediaPreviewStage, { ...props, url: 'https://example.test/next' })));
    act(() => oldOpen());
    await act(async () => { reject(new Error('stale action')); });
    expect(JSON.stringify(ui!.toJSON())).not.toContain('stale action');
    const nextOpen = findButtonByText(ui!, '外部打开')!.props.onClick;
    act(() => ui!.update(h(MediaPreviewStage, { ...props, allowExternalOpen: false })));
    expect(findButtonByText(ui!, '外部打开')).toBeUndefined();
    act(() => nextOpen());
    expect(openExternalUrlMock).toHaveBeenCalledOnce();
    expect(openPathInOsMock).not.toHaveBeenCalled();
  });

  it.each(['image', 'video'] as const)('keeps restricted %s failures in place even on Desktop', mediaKind => {
    const url = 'http://127.0.0.1:7474/media?grant=demo';
    const onReload = vi.fn();
    const props = {
      title: 'take', url, filePath: '/private/take', mediaKind, initialErrorStatus: 404, onReload,
    };
    act(() => { ui = create(h(MediaPreviewStage, { ...props, allowExternalOpen: false })); });
    expect(ui!.root.findByProps({ role: 'alert' })).toBeDefined();
    expect(ui!.root.findAllByType('button')).toHaveLength(1);
    expect(JSON.stringify(ui!.toJSON())).not.toMatch(/外部打开|复制地址|externally|grant=|\/private\//);
    act(() => findButtonByText(ui!, '重试加载')!.props.onClick());
    expect(onReload).toHaveBeenCalledWith(url);
    expect(ui!.root.findByType(mediaKind === 'video' ? 'video' : 'img').props.src).toBe(url);
    expect(openExternalUrlMock).not.toHaveBeenCalled();
    expect(openPathInOsMock).not.toHaveBeenCalled();
  });

  it('seeks once on metadata, leaves the video paused and resets the handoff for the next source', () => {
    const props = {
      title: 'dragged clip', mediaKind: 'video' as const, url: 'blob:clip-one',
      allowExternalOpen: false, initialTimeSeconds: 6.125, onVideoFrameChange: vi.fn(), sourceFps: 24,
    };
    const player = { currentTime: 0, duration: 10, play: vi.fn() };
    const video = () => ui!.root.findByType('video').props;
    const metadata = () => act(() => video().onLoadedMetadata({ currentTarget: player }));
    act(() => { ui = create(h(MediaPreviewStage, props)); });
    expect(video().autoPlay).toBeUndefined();
    expect(video().controlsList).toContain('nofullscreen');
    expect(player.currentTime).toBe(0);
    metadata();
    expect(player.currentTime).toBe(6.125);
    act(() => video().onSeeked({ currentTarget: player }));
    expect(props.onVideoFrameChange).toHaveBeenCalledWith({ time: 6.125, frame: 148, fps: 24 });
    player.currentTime = 8;
    act(() => ui!.update(h(MediaPreviewStage, { ...props, initialTimeSeconds: 4 })));
    metadata();
    expect(player.currentTime).toBe(8);
    act(() => ui!.update(h(MediaPreviewStage, { ...props, url: 'blob:clip-two', initialTimeSeconds: 50 })));
    metadata();
    expect(player.currentTime).toBe(10);
    expect(player.play).not.toHaveBeenCalled();
  });

  it.each([
    [undefined, 12], [0, 12], [-4, 12], [NaN, 12], [Infinity, 12], [2, Infinity], [2, NaN], [2, 0],
  ])('ignores unusable resume time %s or duration %s', (initialTimeSeconds, duration) => {
    const seek = vi.fn();
    const currentTarget = { duration, set currentTime(time: number) { seek(time); } };
    act(() => {
      ui = create(h(MediaPreviewStage, { mediaKind: 'video', title: 'clip', url: 'blob:take', initialTimeSeconds }));
    });
    act(() => ui!.root.findByType('video').props.onLoadedMetadata({ currentTarget }));
    expect(seek).not.toHaveBeenCalled();
  });

  it('keeps a non-seekable clip playable if the engine rejects a metadata seek', () => {
    const currentTarget = { duration: 8, set currentTime(_time: number) { throw new Error('not seekable'); } };
    act(() => {
      ui = create(h(MediaPreviewStage, { mediaKind: 'video', title: 'clip', url: 'blob:take', initialTimeSeconds: 4 }));
    });
    act(() => ui!.root.findByType('video').props.onLoadedMetadata({ currentTarget }));
    expect(ui!.root.findByType('video').props.src).toBe('blob:take');
    expect(ui!.root.findAllByProps({ role: 'alert' })).toHaveLength(0);
  });

  it('seeks the original blob again on a user-initiated retry without a new URL or autoplay', () => {
    act(() => {
      ui = create(h(MediaPreviewStage, {
        title: 'take', mediaKind: 'video', url: 'blob:dragged', allowExternalOpen: false, initialTimeSeconds: 2.25,
      }));
    });
    const video = () => ui!.root.findByType('video').props;
    const target = { currentTime: 0, duration: 9, play: vi.fn() };
    act(() => video().onLoadedMetadata({ currentTarget: target }));
    act(() => video().onError({ currentTarget: { error: { code: 3 } } }));
    act(() => findButtonByText(ui!, '重试加载')!.props.onClick());
    target.currentTime = 0;
    act(() => video().onLoadedMetadata({ currentTarget: target }));
    expect(video().src).toBe('blob:dragged');
    expect(target.currentTime).toBe(2.25);
    expect(target.play).not.toHaveBeenCalled();
  });
});

describe('MediaPreviewStage error handling and external open', () => {
  it('keeps dock playback and failure recovery inside the host, including signed URLs', () => {
    detectPlatformCapabilitiesMock.mockReturnValue({ isTauri: false, isRemoteOrigin: false, isAuroraDock: true });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected request'));
    const url = 'https://example.test/review.mp4?scope=clip%2F42';
    const onReload = vi.fn();
    act(() => {
      ui = create(h(MediaPreviewStage, {
        mediaKind: 'video', title: 'review.mp4', url, filePath: '/project/review.mp4', videoLoop: false, onReload,
      }));
    });
    const video = ui!.root.findByType('video');
    expect(video.props).toMatchObject({
      'aria-label': 'review.mp4', src: url, playsInline: true, preload: 'metadata', controls: false,
      loop: false, disablePictureInPicture: true, disableRemotePlayback: true, crossOrigin: 'anonymous',
    });
    expect(video.props.autoPlay).toBeUndefined();
    expect(video.props.controlsList).toContain('nofullscreen');
    act(() => video.props.onError({ currentTarget: { error: { code: 4 } } }));
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(findButtonByText(ui!, '外部打开')).toBeUndefined();
    expect(findButtonByText(ui!, '复制地址')).toBeUndefined();
    expect(JSON.stringify(ui!.toJSON())).not.toMatch(/scope=|\/project\/|system media player/);
    act(() => findButtonByText(ui!, '重试加载')!.props.onClick());
    expect(onReload).toHaveBeenCalledWith(url);
    expect(ui!.root.findByType('video').props.src).toBe(url);
    expect(openPathInOsMock).not.toHaveBeenCalled();
    expect(openExternalUrlMock).not.toHaveBeenCalled();
  });

  it('defers to a dock reload callback for pre-read failures without rendering a file path', () => {
    detectPlatformCapabilitiesMock.mockReturnValue({ isTauri: true, isRemoteOrigin: false, isAuroraDock: true });
    const onReload = vi.fn(() => true);
    const props = { title: 'take', filePath: '/project/take', mediaKind: 'video' as const, initialErrorStatus: 403 };
    act(() => { ui = create(h(MediaPreviewStage, props)); });
    expect(ui!.root.findAllByType('button')).toHaveLength(0);
    expect(JSON.stringify(ui!.toJSON())).not.toContain(props.filePath);
    act(() => ui!.update(h(MediaPreviewStage, { ...props, onReload })));
    act(() => findButtonByText(ui!, '重试加载')!.props.onClick());
    expect(onReload).toHaveBeenCalledWith(props.filePath);
    expect(ui!.root.findByProps({ role: 'alert' })).toBeDefined();
  });

  it.each(['http://[', 'http://[invalid-host/demo.mp4', 'https://user@localhost/demo.mp4',
    'https://:pass@localhost/demo.mp4', 'blob:demo'])(
    'does not substitute a local file handler for an unusable source %s', url => {
      act(() => {
        ui = create(h(MediaPreviewStage, {
          url, filePath: 'P:/ws/demo.mp4', title: 'demo.mp4', mediaKind: 'video', initialError: true,
        }));
      });
      expect(findButtonByText(ui!, '外部打开')).toBeUndefined();
      expect(openPathInOsMock).not.toHaveBeenCalled();
      expect(openExternalUrlMock).not.toHaveBeenCalled();
    });

  it.each(['http://localhost:7474/demo.mp4', 'http://[::1]:7474/demo.mp4'])(
    'keeps a local path on a verified loopback service %s', async url => {
      openPathInOsMock.mockRejectedValueOnce('viewer unavailable');
      act(() => {
        ui = create(h(MediaPreviewStage, {
          url, filePath: 'P:/ws/demo.mp4', title: 'demo.mp4', mediaKind: 'video', initialError: true,
        }));
      });
      act(() => findButtonByText(ui!, '外部打开')!.props.onClick());
      await flushMicrotasks();
      expect(openPathInOsMock).toHaveBeenCalledWith('P:/ws/demo.mp4');
      expect(JSON.stringify(ui!.toJSON())).toContain('viewer unavailable');
    });

  it('keeps a remote media URL independent of a same-named native file', () => {
    const url = 'https://example.org/demo.mp4';
    act(() => {
      ui = create(h(MediaPreviewStage, {
        url, filePath: 'P:/ws/demo.mp4', title: 'demo.mp4', mediaKind: 'video', initialError: true,
      }));
    });
    act(() => findButtonByText(ui!, '外部打开')!.props.onClick());
    expect(openExternalUrlMock).toHaveBeenCalledWith(url);
    expect(openPathInOsMock).not.toHaveBeenCalled();
    detectPlatformCapabilitiesMock.mockReturnValue({ isTauri: true, isRemoteOrigin: true });
    act(() => {
      ui!.update(h(MediaPreviewStage, {
        filePath: 'P:/ws/demo.mp4', title: 'demo.mp4', mediaKind: 'video', initialError: true,
      }));
    });
    expect(findButtonByText(ui!, '外部打开')).toBeUndefined();
  });

  it('probes HTTP status on video error to distinguish 404 (missing) and 403 (access)', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce({ status: 404 } as Response)
      .mockResolvedValueOnce({ status: 403 } as Response);

    act(() => {
      ui = create(
        h(MediaPreviewStage, {
          url: 'http://127.0.0.1:7474/api/media?path=P%3A%2Fws%2Fmissing.mp4',
          filePath: 'P:/ws/missing.mp4',
          title: 'missing.mp4',
          mediaKind: 'video',
        }),
      );
    });

    act(() => {
      ui!.root.findByType('video').props.onError({
        currentTarget: { error: { code: 4 } },
      });
    });
    await flushMicrotasks();

    expect(fetchSpy).toHaveBeenCalledWith(
      'http://127.0.0.1:7474/api/media?path=P%3A%2Fws%2Fmissing.mp4',
      expect.objectContaining({ method: 'HEAD' }),
    );
    expect(ui!.root.findByProps({ role: 'alert' }).findAll((n) => n.children.includes('File not found')).length).toBeGreaterThan(0);

    // Retry and trigger 403 error
    act(() => {
      findButtonByText(ui!, '重试加载')!.props.onClick();
    });
    act(() => {
      ui!.root.findByType('video').props.onError({
        currentTarget: { error: { code: 4 } },
      });
    });
    await flushMicrotasks();

    expect(ui!.root.findByProps({ role: 'alert' }).findAll((n) => n.children.includes('Unable to access media file')).length).toBeGreaterThan(0);
  });

  it('uses openPathInOs for local file paths and openExternalUrl for HTTP URLs', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({ status: 404 } as Response);

    act(() => {
      ui = create(
        h(MediaPreviewStage, {
          url: 'http://127.0.0.1:7474/api/media?path=P%3A%2Fws%2Fdemo.mp4',
          filePath: 'P:/ws/demo.mp4',
          title: 'demo.mp4',
          mediaKind: 'video',
        }),
      );
    });

    act(() => {
      ui!.root.findByType('video').props.onError({
        currentTarget: { error: { code: 4 } },
      });
    });
    await flushMicrotasks();

    act(() => {
      findButtonByText(ui!, '外部打开')!.props.onClick();
    });

    expect(openPathInOsMock).toHaveBeenCalledWith('P:/ws/demo.mp4');
    expect(openExternalUrlMock).not.toHaveBeenCalled();

    // Now render an HTTP-only video URL without local filePath
    act(() => {
      ui!.update(
        h(MediaPreviewStage, {
          url: 'https://example.com/demo.mp4',
          title: 'demo.mp4',
          mediaKind: 'video',
        }),
      );
    });
    act(() => {
      ui!.root.findByType('video').props.onError({
        currentTarget: { error: { code: 2 } },
      });
    });
    await flushMicrotasks();

    act(() => {
      findButtonByText(ui!, '外部打开')!.props.onClick();
    });

    expect(openExternalUrlMock).toHaveBeenCalledWith('https://example.com/demo.mp4');
  });

  it('keeps crossOrigin="anonymous" on video elements for CORS frame capture', () => {
    act(() => {
      ui = create(
        h(MediaPreviewStage, {
          url: 'https://example.com/demo.mp4',
          title: 'demo.mp4',
          mediaKind: 'video',
        }),
      );
    });

    expect(ui!.root.findByType('video').props.crossOrigin).toBe('anonymous');
  });

  it('renders classified access-denied card with retry and external open when initialErrorStatus is 403', () => {
    const onReload = vi.fn().mockReturnValue(true);
    const onCopiedPath = vi.fn();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(globalThis, 'navigator', {
      value: { clipboard: { writeText } },
      configurable: true,
    });

    act(() => {
      ui = create(
        h(MediaPreviewStage, {
          filePath: 'P:/ws/restricted.mp4',
          title: 'restricted.mp4',
          mediaKind: 'video',
          initialError: true,
          initialErrorStatus: 403,
          onReload,
          onCopiedPath,
        }),
      );
    });

    expect(ui!.root.findByProps({ role: 'alert' }).findAll((n) => n.children.includes('Unable to access media file')).length).toBeGreaterThan(0);

    act(() => {
      findButtonByText(ui!, '外部打开')!.props.onClick();
    });
    expect(openPathInOsMock).toHaveBeenCalledWith('P:/ws/restricted.mp4');

    act(() => {
      findButtonByText(ui!, '复制地址')!.props.onClick();
    });
    expect(writeText).toHaveBeenCalledWith('P:/ws/restricted.mp4');
    expect(onCopiedPath).toHaveBeenCalledTimes(1);

    // Retry handled by host keeps the error card and all 3 actions visible when 403 repeats.
    act(() => {
      findButtonByText(ui!, '重试加载')!.props.onClick();
    });
    expect(onReload).toHaveBeenCalledWith('P:/ws/restricted.mp4');
    expect(ui!.root.findByProps({ role: 'alert' }).findAll((n) => n.children.includes('Unable to access media file')).length).toBeGreaterThan(0);
    expect(findButtonByText(ui!, '重试加载')).toBeDefined();
    expect(findButtonByText(ui!, '复制地址')).toBeDefined();
    expect(findButtonByText(ui!, '外部打开')).toBeDefined();
  });

  it('renders fallback error card with actions when initialError is true without HTTP status', () => {
    const onReload = vi.fn().mockReturnValue(true);
    act(() => {
      ui = create(
        h(MediaPreviewStage, {
          filePath: 'P:/ws/ipc-fail.mp4',
          title: 'ipc-fail.mp4',
          mediaKind: 'video',
          initialError: true,
          onReload,
        }),
      );
    });

    expect(ui!.root.findByProps({ role: 'alert' }).findAll((n) => n.children.includes('Unable to play media')).length).toBeGreaterThan(0);
    expect(findButtonByText(ui!, '重试加载')).toBeDefined();
    expect(findButtonByText(ui!, '复制地址')).toBeDefined();
    expect(findButtonByText(ui!, '外部打开')).toBeDefined();
  });

  it('renders empty state when neither url nor error is set', () => {
    act(() => {
      ui = create(
        h(MediaPreviewStage, {
          title: 'empty.mp4',
          mediaKind: 'video',
        }),
      );
    });

    expect(ui!.root.findAll((n) => n.children.includes('暂无可预览的媒体资源')).length).toBeGreaterThan(0);
  });

  it('supports image zoom controls, wheel zoom, lightbox click, and error fallback', () => {
    const onZoomLightbox = vi.fn();
    act(() => {
      ui = create(
        h(MediaPreviewStage, {
          url: 'https://example.com/frame.png',
          title: 'frame.png',
          onZoomLightbox,
        }),
      );
    });

    const zoomIn = ui!.root.findByProps({ 'aria-label': '放大' });
    const zoomOut = ui!.root.findByProps({ 'aria-label': '缩小' });
    const reset = ui!.root.findByProps({ title: '重置为 100%' });

    act(() => zoomIn.props.onClick());
    expect(reset.children.join('')).toBe('125%');

    act(() => zoomOut.props.onClick());
    expect(reset.children.join('')).toBe('100%');

    act(() => zoomIn.props.onClick());
    act(() => reset.props.onClick());
    expect(reset.children.join('')).toBe('100%');

    const rootDiv = ui!.root.findByType('div');
    const preventDefault = vi.fn();
    act(() => rootDiv.props.onWheel({ ctrlKey: false, deltaY: -10, preventDefault }));
    expect(preventDefault).not.toHaveBeenCalled();

    act(() => rootDiv.props.onWheel({ ctrlKey: true, deltaY: -10, preventDefault }));
    act(() => rootDiv.props.onWheel({ ctrlKey: true, deltaY: 10, preventDefault }));
    expect(preventDefault).toHaveBeenCalledTimes(2);

    const img = ui!.root.findByType('img');
    act(() => img.props.onClick());
    expect(onZoomLightbox).toHaveBeenCalledWith('https://example.com/frame.png');

    act(() => img.props.onError());
    expect(ui!.root.findByProps({ role: 'alert' })).toBeDefined();
  });

  it('forwards video time and seek events and skips HEAD probe for non-http sources', async () => {
    const onVideoFrameChange = vi.fn();
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('network'));

    act(() => {
      ui = create(
        h(MediaPreviewStage, {
          url: 'blob:http://127.0.0.1/clip',
          title: 'clip.mp4',
          mediaKind: 'video',
          sourceFps: 24,
          onVideoFrameChange,
        }),
      );
    });

    const video = ui!.root.findByType('video');
    act(() => {
      video.props.onTimeUpdate({ currentTarget: { currentTime: 1 } });
      video.props.onSeeked({ currentTarget: { currentTime: 2 } });
    });
    expect(onVideoFrameChange).toHaveBeenCalledTimes(2);

    act(() => {
      video.props.onError({ currentTarget: { error: { code: 3 } } });
    });
    await flushMicrotasks();
    expect(fetchSpy).not.toHaveBeenCalled();

    // Update without onVideoFrameChange to cover optional callback guards, null error code, and non-error HEAD status.
    fetchSpy.mockResolvedValueOnce({ status: 200 } as Response);
    act(() => {
      ui!.update(
        h(MediaPreviewStage, {
          url: 'https://example.com/other.mp4',
          title: 'other.mp4',
          mediaKind: 'video',
        }),
      );
    });
    const nextVideo = ui!.root.findByType('video');
    act(() => {
      ui!.root.findByType('div').props.onWheel({ ctrlKey: true, deltaY: -10, preventDefault: vi.fn() });
      nextVideo.props.onTimeUpdate({ currentTarget: { currentTime: 1 } });
      nextVideo.props.onSeeked({ currentTarget: { currentTime: 2 } });
      nextVideo.props.onError({ currentTarget: {} });
    });
    await flushMicrotasks();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(ui!.root.findByProps({ role: 'alert' }).findAll((n) => n.children.includes('Unable to play media')).length).toBeGreaterThan(0);

    // Also cover rejected HEAD probe path.
    fetchSpy.mockRejectedValueOnce(new Error('network down'));
    act(() => {
      findButtonByText(ui!, '重试加载')!.props.onClick();
    });
    act(() => {
      ui!.root.findByType('video').props.onError({ currentTarget: { error: { code: 2 } } });
    });
    await flushMicrotasks();
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('ignores aborted HEAD probes when retrying before the probe resolves', async () => {
    let resolveProbe!: (res: Response) => void;
    vi.spyOn(globalThis, 'fetch').mockReturnValueOnce(
      new Promise<Response>((resolve) => {
        resolveProbe = resolve;
      }),
    );

    act(() => {
      ui = create(
        h(MediaPreviewStage, {
          url: 'https://example.com/slow.mp4',
          title: 'slow.mp4',
          mediaKind: 'video',
        }),
      );
    });

    const video = ui!.root.findByType('video');
    act(() => {
      video.props.onError({ currentTarget: { error: { code: 4 } } });
      video.props.onError({ currentTarget: { error: { code: 4 } } });
    });
    act(() => {
      findButtonByText(ui!, '重试加载')!.props.onClick();
    });
    await act(async () => {
      resolveProbe({ status: 403 } as Response);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(ui!.root.findAllByType('video')).toHaveLength(1);
  });

  it('hides local-only external open in browser mode and surfaces rejection feedback for HTTP URLs', async () => {
    detectPlatformCapabilitiesMock.mockReturnValue({ isTauri: false, isRemoteOrigin: false });
    openExternalUrlMock.mockRejectedValueOnce(new Error('blocked by host'));

    act(() => {
      ui = create(
        h(MediaPreviewStage, {
          filePath: 'P:/ws/renders/demo.mp4',
          title: 'demo.mp4',
          mediaKind: 'video',
          initialError: true,
          initialErrorStatus: 404,
        }),
      );
    });
    expect(findButtonByText(ui!, '外部打开')).toBeUndefined();

    act(() => {
      ui!.update(
        h(MediaPreviewStage, {
          url: 'https://example.com/demo.mp4',
          filePath: 'P:/ws/renders/demo.mp4',
          title: 'demo.mp4',
          mediaKind: 'video',
          initialError: true,
          initialErrorStatus: 404,
        }),
      );
    });
    const externalBtn = findButtonByText(ui!, '外部打开');
    expect(externalBtn).toBeDefined();
    await act(async () => {
      externalBtn!.props.onClick();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(openExternalUrlMock).toHaveBeenCalledWith('https://example.com/demo.mp4');
    expect(
      ui!.root.findByProps({ role: 'alert' }).findAll((n) =>
        typeof n.children?.[0] === 'string' && n.children[0].includes('外部打开失败'),
      ).length,
    ).toBeGreaterThan(0);
  });

  it('distinguishes remote and loopback URLs in Tauri mode and formats non-Error failures', async () => {
    detectPlatformCapabilitiesMock.mockReturnValue({ isTauri: true, isRemoteOrigin: false });

    // Remote HTTPS URL with filePath should use openExternalUrl, not openPathInOs.
    act(() => {
      ui = create(
        h(MediaPreviewStage, {
          url: 'https://cdn.example.com/demo.mp4',
          filePath: '/workspace/renders/demo.mp4',
          title: 'demo.mp4',
          mediaKind: 'video',
          initialError: true,
          initialErrorStatus: 404,
        }),
      );
    });
    openExternalUrlMock.mockRejectedValueOnce('string denial');
    await act(async () => {
      findButtonByText(ui!, '外部打开')!.props.onClick();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(openExternalUrlMock).toHaveBeenCalledWith('https://cdn.example.com/demo.mp4');
    expect(openPathInOsMock).not.toHaveBeenCalled();
    expect(
      ui!.root.findByProps({ role: 'alert' }).findAll((n) =>
        typeof n.children?.[0] === 'string' && n.children[0].includes('外部打开失败：string denial'),
      ).length,
    ).toBeGreaterThan(0);

    // Only a verified loopback origin can delegate a local path to the OS.
    for (const url of [
      'http://localhost:7474/api/v1/files/stream?path=demo.mp4',
      'http://[::1]:7474/api/v1/files/stream?path=demo.mp4',
    ]) {
      openPathInOsMock.mockClear();
      act(() => {
        ui!.update(
          h(MediaPreviewStage, {
            url,
            filePath: '/workspace/renders/demo.mp4',
            title: 'demo.mp4',
            mediaKind: 'video',
            initialError: true,
            initialErrorStatus: 404,
          }),
        );
      });
      await act(async () => {
        findButtonByText(ui!, '外部打开')!.props.onClick();
        await Promise.resolve();
      });
      expect(openPathInOsMock).toHaveBeenCalledWith('/workspace/renders/demo.mp4');
    }
  });

  it('reports a server read failure when the video status probe returns 503', async () => {
    const sourceUrl = 'http://localhost:7474/api/v1/files/stream?path=%2Fproject%2Fclip.mp4';
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 503 }));
    act(() => {
      ui = create(
        h(MediaPreviewStage, {
          title: 'clip.mp4',
          filePath: '/project/clip.mp4',
          url: sourceUrl,
          mediaKind: 'video',
        }),
      );
    });
    await act(async () => {
      ui!.root.findByType('video').props.onError({ currentTarget: { error: { code: 4 } } });
    });
    expect(fetchSpy).toHaveBeenCalledWith(sourceUrl, expect.objectContaining({ method: 'HEAD' }));
    const alert = ui!.root
      .findByProps({ role: 'alert' })
      .findAll(
        (n) =>
          n.children.includes('Unsupported media format') ||
          n.children.includes('Network or read error'),
      )
      .map((n) => n.children[0]);
    expect(alert).toEqual(['Network or read error']);
  });
});
