import { act, createElement as h, type ReactNode, type RefObject } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { VideoReviewDialog } from './VideoReviewDialog';
import { useOverlayOcclusion } from '../../lib/useOverlayOcclusion';

const model = vi.hoisted(() => ({
  video: { currentTime: 8.25, readyState: 1, pause: vi.fn() },
  stage: vi.fn(),
}));
vi.mock('../../lib/useOverlayOcclusion', () => ({ useOverlayOcclusion: vi.fn() }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('react-dom', async original => ({
  ...await original<typeof import('react-dom')>(),
  createPortal: (children: ReactNode) => children,
}));
vi.mock('../ui/MediaPreviewStage', () => ({
  MediaPreviewStage(props: { videoRef: RefObject<unknown> }) {
    props.videoRef.current = model.video;
    model.stage(props);
    return null;
  },
}));

let view: ReactTestRenderer | undefined;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.clearAllMocks();
});
afterEach(() => {
  act(() => view?.unmount());
  view = undefined;
  vi.unstubAllGlobals();
});

async function mount() {
  class Opener {
    isConnected = true;
    focus = vi.fn();
  }
  const opener = new Opener();
  const doc = Object.assign(new EventTarget(), { body: {}, hidden: false, activeElement: opener });
  const dialog = { ownerDocument: doc, showModal: vi.fn(), close: vi.fn() };
  const source = { src: 'blob:video', pause: vi.fn(), currentTime: 3.5, isConnected: true };
  const inline = { current: source as unknown as HTMLVideoElement };
  const close = vi.fn();
  vi.stubGlobal('HTMLElement', Opener);
  vi.stubGlobal('document', doc);
  await act(async () => {
    view = create(h(VideoReviewDialog, { url: source.src, title: 'clip.mp4', inline, onClose: close }), {
      createNodeMock: element => element.type === 'dialog' ? dialog : null,
    });
  });
  return { source, close, dialog, doc, opener, inline };
}

it('pauses the tray, contains playback, preserves the playhead and restores keyboard focus', async () => {
  const { source, close, dialog, doc, opener } = await mount();
  expect(useOverlayOcclusion).toHaveBeenCalledWith(true);
  expect(dialog.showModal).toHaveBeenCalledOnce();
  expect(source.pause).toHaveBeenCalledOnce();
  expect(model.stage).toHaveBeenCalledWith(expect.objectContaining({
    url: 'blob:video', initialTimeSeconds: 3.5, videoLoop: false, allowExternalOpen: false,
  }));
  doc.hidden = true;
  doc.dispatchEvent(new Event('visibilitychange'));
  expect(model.video.pause).toHaveBeenCalledOnce();
  const modal = view!.root.findByType('dialog');
  const event = { stopPropagation: vi.fn(), preventDefault: vi.fn() };
  modal.props.onKeyDown(event);
  expect(event.stopPropagation).toHaveBeenCalledOnce();
  modal.props.onCancel(event);
  expect(event.preventDefault).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledOnce();
  act(() => view!.unmount());
  view = undefined;
  expect(dialog.close).toHaveBeenCalledOnce();
  expect(source.currentTime).toBe(8.25);
  expect(opener.focus).toHaveBeenCalledWith({ preventScroll: true });
  doc.dispatchEvent(new Event('visibilitychange'));
  expect(model.video.pause).toHaveBeenCalledTimes(2);
});

it('does not pass the old playhead or focus to a replacement draft', async () => {
  const { source, close, opener, inline } = await mount();
  opener.isConnected = false;
  inline.current = { ...source } as unknown as HTMLVideoElement;
  view!.root.findByType('button').props.onClick();
  expect(close).toHaveBeenCalledOnce();
  act(() => view!.unmount());
  view = undefined;
  expect(source.currentTime).toBe(3.5);
  expect(inline.current.currentTime).toBe(3.5);
  expect(opener.focus).not.toHaveBeenCalled();
});
