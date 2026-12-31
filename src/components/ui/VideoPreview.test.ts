import { readFileSync } from 'node:fs';
import { act, createElement as h, createRef } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VideoPreview, videoControlLayout } from './VideoPreview';

let view: ReactTestRenderer;
beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); });
afterEach(() => {
  act(() => { view?.unmount(); });
  view = undefined;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mount(embedded = true, host = 'maya', hasObserver = true) {
  const panel = { clientWidth: 220, clientHeight: 380 };
  const trackBounds = { left: 10, width: 120, bottom: 180, height: 120 };
  const track = { getBoundingClientRect: () => trackBounds };
  const doc = Object.assign(new EventTarget(), { hidden: false, defaultView: new EventTarget() });
  const video = Object.assign(new EventTarget(), {
    parentElement: panel, ownerDocument: doc, videoWidth: 1920, videoHeight: 1080,
    currentTime: 0, duration: 12, paused: true, ended: false, muted: false,
    closest: () => embedded && host ? { getAttribute: () => host } : null,
    hasAttribute: vi.fn(() => true), setAttribute: vi.fn(), removeAttribute: vi.fn(), load: vi.fn(),
    pause: vi.fn(() => { video.paused = true; video.dispatchEvent(new Event('pause')); }),
    play: vi.fn(async () => { video.paused = false; video.dispatchEvent(new Event('play')); }),
  });
  const observe = vi.fn();
  const disconnect = vi.fn();
  let measure!: () => void;
  vi.stubGlobal('ResizeObserver', hasObserver ? class {
    constructor(callback: () => void) { measure = callback; }
    observe = observe;
    disconnect = disconnect;
  } : undefined);
  const videoRef = createRef<HTMLVideoElement>();
  const props = { videoRef, src: 'blob:take', title: 'take', embedded, onError: vi.fn() };
  act(() => {
    view = create(h(VideoPreview, props), {
      createNodeMock: node => {
        if (node.type === 'video') return video;
        if (node.props.className === 'dcc-video-track') return track;
        return null;
      },
    });
  });
  const player = () => view.root.findByType('video').props;
  const button = (label: string) => view.root.findByProps({ 'aria-label': label }).props;
  const range = () => view.root.findByType('input').props;
  const resize = (clientWidth: number, clientHeight: number) => act(() => {
    Object.assign(panel, { clientWidth, clientHeight });
    measure();
  });
  const key = (key: string, overrides: object = {}) => {
    const event = {
      key, target: video, currentTarget: video, nativeEvent: {}, preventDefault: vi.fn(), stopPropagation: vi.fn(),
      ...overrides,
    };
    act(() => player().onKeyDown(event));
    return event;
  };
  return { video, doc, props, panel, trackBounds, player, button, range, resize, key, videoRef, observe, disconnect };
}

describe('video preview geometry', () => {
  it('gives the replaced element the entire remaining track without an intrinsic size floor or crop', () => {
    const css = readFileSync(new URL('./VideoPreview.css', import.meta.url), 'utf8');
    const video = css.match(/\.dcc-video-preview > video \{([^}]+)\}/)?.[1];
    expect(css).toContain('minmax(0, 1fr)');
    expect(css).not.toMatch(/\d+v[hw]|max-width:\s*\d+px/);
    expect(video).toContain('object-fit: contain');
    expect(video).toContain('object-position: center');
    for (const axis of ['width', 'height']) {
      expect(video).toContain(axis + ': 100%');
      expect(video).toContain('min-' + axis + ': 0');
    }
  });

  it.each([
    [1440, 900, 3840, 2160, false, 'native'],
    [320, 160, 1080, 1920, false, 'native'],
    [380, 860, 3840, 1080, true, 'bottom'],
    [220, 380, 1080, 1920, true, 'bottom'],
    [220, 100, 1920, 1080, true, 'side'],
    [1280, 128, 1080, 1920, false, 'side'],
    [310, 170, 16000, 100, true, 'bottom'],
    [310, 170, 100, 16000, true, 'side'],
    [80, 460, 1, 20, true, 'bottom'],
    [360, 64, 0, 0, true, 'side'],
    [80, 40, 3840, 2160, true, 'side'],
    [40, 80, 1080, 1920, true, 'bottom'],
    [144, 144, 0, 0, false, 'bottom'],
    [144, 144, 1, 1, true, 'bottom'],
  ] as const)('fits %d×%d, source %d×%d, embedded %s', (w, h, vw, vh, dock, layout) => {
    expect(videoControlLayout(w, h, vw, vh, dock)).toBe(layout);
  });

  it('rechecks the panel on host resize when ResizeObserver is unavailable', () => {
    const { player, panel, doc, video } = mount(false, '', false);
    expect(player().controls).toBe(false);
    panel.clientWidth = 880;
    act(() => { doc.defaultView.dispatchEvent(new Event('resize')); });
    expect(player().controls).toBe(true);
    act(() => view.unmount());
    panel.clientHeight = 0;
    doc.defaultView.dispatchEvent(new Event('resize'));
    expect(video.pause).toHaveBeenCalledOnce();
  });

  it('reflows on panel resize and video rotation without changing the player or restarting playback', () => {
    const { video, panel, player, videoRef, range, observe, resize, key } = mount(false);
    expect(observe).toHaveBeenCalledWith(panel);
    expect(videoRef.current).toBe(video);
    expect(player().controls).toBe(false);
    expect(range()['aria-orientation']).toBe('horizontal');
    key(' ');
    video.currentTime = 4;
    resize(1080, 720);
    expect(player().controls).toBe(true);
    expect(player().disablePictureInPicture).toBe(false);
    expect(player().controlsList).toBeUndefined();
    expect(view.root.findAllByType('input')).toHaveLength(0);
    resize(300, 200);
    expect(range().value).toBe(4);
    act(() => {
      Object.assign(video, { videoWidth: 1080, videoHeight: 1920 });
      video.dispatchEvent(new Event('resize'));
    });
    expect(range()['aria-orientation']).toBe('vertical');
    expect(videoRef.current).toBe(video);
    expect(video.pause).not.toHaveBeenCalled();
    expect(video.load).not.toHaveBeenCalled();
  });
});

describe('focus and playback', () => {
  it('keeps host shortcuts, composition, modifiers, child controls and non-media keys untouched', () => {
    const { video, key } = mount();
    for (const overrides of [{ ctrlKey: true }, { altKey: true }, { metaKey: true }, { shiftKey: true },
      { keyCode: 229 }, { nativeEvent: { isComposing: true } }, { target: {} }, { defaultPrevented: true }]) {
      expect(key('Enter', overrides).preventDefault).not.toHaveBeenCalled();
    }
    for (const name of [' ', 'Tab', 'q', 'F1']) expect(key(name).preventDefault).not.toHaveBeenCalled();
    key('Enter', { repeat: true });
    expect(video.play).not.toHaveBeenCalled();
    expect(key('Enter').stopPropagation).toHaveBeenCalledOnce();
    expect(video.play).toHaveBeenCalledOnce();
    expect(key('Escape').preventDefault).not.toHaveBeenCalled();
    expect(video.pause).toHaveBeenCalledOnce();
  });

  it('defers Enter and Escape to a host that reserves them', () => {
    const { key, video } = mount(true, 'epic');
    expect(key('Enter').preventDefault).not.toHaveBeenCalled();
    key('Escape');
    expect(video.play).not.toHaveBeenCalled();
    expect(video.pause).not.toHaveBeenCalled();
  });

  it('leaves Space to the embedded host even outside the theme subtree', () => {
    const { video, key } = mount(true, '');
    expect(key(' ').preventDefault).not.toHaveBeenCalled();
    expect(video.play).not.toHaveBeenCalled();
    key('Enter');
    expect(video.play).toHaveBeenCalledOnce();
  });

  it('bounds five-second seeks and preserves unknown duration', () => {
    const { key, video } = mount();
    key('ArrowLeft');
    expect(video.currentTime).toBe(0);
    key('ArrowRight');
    expect(video.currentTime).toBe(5);
    key('End');
    expect(video.currentTime).toBe(12);
    key('ArrowRight');
    expect(video.currentTime).toBe(12);
    key('Home');
    expect(video.currentTime).toBe(0);
    video.duration = Infinity;
    expect(key('ArrowRight').preventDefault).not.toHaveBeenCalled();
    expect(video.currentTime).toBe(0);
  });

  it('supports play, pause, mute, natural end and recoverable playback rejection', async () => {
    const { video, player, button } = mount();
    act(() => button('播放').onClick());
    act(() => button('暂停').onClick());
    expect(video.paused).toBe(true);
    act(() => {
      button('静音').onClick();
      video.dispatchEvent(new Event('volumechange'));
    });
    expect(video.muted).toBe(true);
    act(() => button('取消静音').onClick());
    expect(video.muted).toBe(false);
    video.play.mockRejectedValueOnce(new DOMException('interrupted', 'AbortError'));
    await act(async () => { player().onClick(); });
    expect(view.root.findAllByProps({ role: 'status' })).toHaveLength(0);
    video.play.mockRejectedValueOnce(new Error('Playback denied'));
    await act(async () => { player().onClick(); });
    expect(view.root.findByProps({ role: 'status' })).toBeDefined();
    act(() => player().onClick());
    expect(view.root.findAllByProps({ role: 'status' })).toHaveLength(0);
    act(() => {
      video.ended = true;
      video.dispatchEvent(new Event('ended'));
    });
    expect(button('播放')).toBeDefined();
  });
});

describe('compact timeline', () => {
  it('uses the shared hour-aware timecode for long clips and safely labels invalid time', () => {
    const { range, video } = mount();
    act(() => {
      video.currentTime = 3662.75;
      video.duration = 7200.5;
      video.dispatchEvent(new Event('durationchange'));
    });
    expect(range()['aria-valuetext']).toBe('1:01:02 / 2:00:00');
    for (const invalid of [-1, Number.NaN]) {
      act(() => { video.currentTime = invalid; video.dispatchEvent(new Event('seeked')); });
      expect(range().value).toBe(0);
      expect(range()['aria-valuetext']).toBe('0:00 / 2:00:00');
    }
  });

  it('tracks native seek events, edits and unavailable durations', () => {
    const { range, video } = mount();
    act(() => range().onInput({ currentTarget: { valueAsNumber: 3 } }));
    expect(video.currentTime).toBe(3);
    expect(range()['aria-valuetext']).toBe('0:03 / 0:12');
    act(() => range().onChange({ currentTarget: { valueAsNumber: 20 } }));
    expect(video.currentTime).toBe(12);
    act(() => range().onChange({ currentTarget: { valueAsNumber: NaN } }));
    expect(video.currentTime).toBe(12);
    act(() => {
      video.currentTime = 6;
      video.dispatchEvent(new Event('seeked'));
    });
    const fill = () => view.root.findByProps({ className: 'dcc-video-track' }).children[0];
    expect(fill()).toMatchObject({ props: { style: { width: '50%' } } });
    act(() => {
      video.duration = NaN;
      video.dispatchEvent(new Event('durationchange'));
    });
    expect(range().disabled).toBe(true);
    expect(range()['aria-valuetext']).toBe('0:06 / –:––');
    act(() => range().onInput({ currentTarget: { valueAsNumber: 1 } }));
    expect(video.currentTime).toBe(6);
  });

  it('scrubs continuously in either direction and ignores unrelated pointer movement', () => {
    const { range, resize, video, trackBounds } = mount();
    const currentTarget = {
      getBoundingClientRect: () => ({ left: 6, width: 128, bottom: 184, height: 144 }),
      focus: vi.fn(), setPointerCapture: vi.fn(),
      hasPointerCapture: (id: number) => id === 7,
    };
    const pointer = { button: 0, pointerId: 7, currentTarget, clientX: 40, clientY: 90, preventDefault: vi.fn() };
    act(() => range().onPointerDown({ ...pointer, button: 2 }));
    expect(currentTarget.setPointerCapture).not.toHaveBeenCalled();
    act(() => range().onPointerDown(pointer));
    expect(currentTarget.setPointerCapture).toHaveBeenCalledWith(7);
    expect(video.currentTime).toBe(3);
    act(() => range().onPointerMove({ ...pointer, pointerId: 9, clientX: 0 }));
    expect(video.currentTime).toBe(3);
    act(() => range().onPointerMove({ ...pointer, clientX: 0 }));
    expect(video.currentTime).toBe(0);
    resize(580, 144);
    act(() => range().onPointerDown(pointer));
    expect(video.currentTime).toBe(9);
    act(() => range().onPointerMove({ ...pointer, clientY: 0 }));
    expect(video.currentTime).toBe(12);
    trackBounds.height = 0;
    act(() => range().onPointerMove(pointer));
    expect(video.currentTime).toBe(12);
  });

  it('limits ticking updates to 20 Hz but reflects a completed seek immediately', () => {
    const { video, range } = mount();
    const tick = (seconds: number, stamp: number) => act(() => {
      video.currentTime = seconds;
      video.dispatchEvent(Object.defineProperty(new Event('timeupdate'), 'timeStamp', { value: stamp }));
    });
    tick(1, 100);
    expect(range().value).toBe(1);
    tick(2, 110);
    expect(range().value).toBe(1);
    tick(3, 150);
    expect(range().value).toBe(3);
    act(() => {
      video.currentTime = 7;
      video.dispatchEvent(new Event('seeked'));
    });
    expect(range().value).toBe(7);
  });
});

describe('preview lifetime', () => {
  it('keeps the decoder across ref and loop changes, then detaches it on source replacement', () => {
    const { video, props, videoRef, disconnect, player } = mount();
    const nextRef = createRef<HTMLVideoElement>();
    act(() => view.update(h(VideoPreview, { ...props, loop: true, videoRef: nextRef })));
    expect(player().loop).toBe(true);
    expect(videoRef.current).toBeNull();
    expect(nextRef.current).toBe(video);
    expect(video.pause).not.toHaveBeenCalled();
    expect(disconnect).not.toHaveBeenCalled();
    video.hasAttribute.mockReturnValueOnce(false);
    act(() => view.update(h(VideoPreview, { ...props, src: 'blob:next', key: 'blob:next' })));
    expect(disconnect).toHaveBeenCalledOnce();
    expect(video.pause).toHaveBeenCalledOnce();
    expect(video.load).toHaveBeenCalledOnce();
    expect(nextRef.current).toBeNull();
    expect(videoRef.current).toBe(video);
    expect(video.setAttribute).toHaveBeenCalledWith('src', 'blob:next');
    expect(video.play).not.toHaveBeenCalled();
  });

  it('can restrict a playing Desktop preview without reloading the source or losing time', () => {
    const { resize, video, props, player, key } = mount(false);
    resize(760, 480);
    expect(player().controls).toBe(true);
    video.currentTime = 7;
    act(() => view.update(h(VideoPreview, { ...props, allowExternalOpen: false })));
    expect(player().controls).toBe(false);
    expect(player().disablePictureInPicture).toBe(true);
    expect(video.currentTime).toBe(7);
    expect(video.pause).not.toHaveBeenCalled();
    expect(video.load).not.toHaveBeenCalled();
    expect(key(' ').preventDefault).toHaveBeenCalledOnce();
    expect(video.play).toHaveBeenCalledOnce();
  });

  it('pauses collapsed and background panels and never resumes without input', () => {
    const { video, doc, key, resize } = mount();
    key('Enter');
    resize(0, 340);
    resize(220, 340);
    expect(video.paused).toBe(true);
    expect(video.play).toHaveBeenCalledOnce();
    key('Enter');
    act(() => {
      doc.hidden = true;
      doc.dispatchEvent(new Event('visibilitychange'));
      doc.hidden = false;
      doc.dispatchEvent(new Event('visibilitychange'));
    });
    expect(video.paused).toBe(true);
    expect(video.play).toHaveBeenCalledTimes(2);
    key('Enter');
    act(() => { doc.defaultView.dispatchEvent(new Event('pagehide')); });
    expect(video.pause).toHaveBeenCalledTimes(3);
    expect(video.load).not.toHaveBeenCalled();
  });

  it('releases the decoder and outer ref, disconnects observers and leaves blob ownership with the caller', () => {
    const { video, doc, videoRef, disconnect } = mount();
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    act(() => view.unmount());
    expect(videoRef.current).toBeNull();
    expect(disconnect).toHaveBeenCalledOnce();
    expect(video.removeAttribute).toHaveBeenCalledWith('src');
    expect(video.pause).toHaveBeenCalledBefore(video.removeAttribute);
    expect(video.removeAttribute).toHaveBeenCalledBefore(video.load);
    expect(video.load).toHaveBeenCalledOnce();
    expect(revoke).not.toHaveBeenCalled();
    doc.hidden = true;
    doc.dispatchEvent(new Event('visibilitychange'));
    doc.defaultView.dispatchEvent(new Event('pagehide'));
    expect(video.pause).toHaveBeenCalledOnce();
  });
});
