import { useLayoutEffect, useRef, useState } from 'react';
import { nextPicture, type Picture } from './images.js';

export default function Preview({ pictures, index, select }: {
  pictures: readonly Picture[]; index: number; select: (index: number | null) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const stage = useRef<HTMLSpanElement>(null);
  const [zoom, setZoom] = useState(false);
  const current = pictures[index];
  useLayoutEffect(() => {
    stage.current?.scrollTo(0, 0);
  }, [current.src, zoom]);
  function move(delta: number) {
    setZoom(false);
    select(nextPicture(index, pictures.length, delta));
  }
  useLayoutEffect(() => {
    const node = dialog.current!;
    const trigger = node.ownerDocument.activeElement;
    node.showModal();
    return () => {
      node.close();
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true });
    };
  }, []);
  return <dialog ref={dialog} className="dc-preview" aria-label="图片预览"
    onCancel={event => { event.preventDefault(); select(null); }}
    onClick={event => { if (event.target === event.currentTarget) select(null); }}
    onKeyDown={event => {
      event.stopPropagation();
      if (event.altKey || event.metaKey || event.ctrlKey || event.nativeEvent.isComposing) return;
      if (event.key === 'Escape') select(null);
      else if (event.key === 'ArrowLeft') move(-1);
      else if (event.key === 'ArrowRight') move(1);
      else if (event.key === '0' || event.key === '1') setZoom(event.key === '1');
      else return;
      event.preventDefault();
    }}>
    <span className="dc-preview-bar">
      <span aria-live="polite">{index + 1} / {pictures.length} · {current.alt}</span>
      {pictures.length > 1 && <>
        <button type="button" aria-label="上一张" aria-keyshortcuts="ArrowLeft" onClick={() => move(-1)}>←</button>
        <button type="button" aria-label="下一张" aria-keyshortcuts="ArrowRight" onClick={() => move(1)}>→</button>
      </>}
      <button type="button" aria-pressed={zoom} aria-keyshortcuts="0 1" onClick={() => setZoom(!zoom)}>{zoom ? '适应' : '1:1'}</button>
      <button type="button" aria-label="关闭预览" aria-keyshortcuts="Escape" onClick={() => select(null)}>×</button>
    </span>
    <span ref={stage} className="dc-stage" data-zoom={zoom} tabIndex={0}
      onClick={event => { if (event.target === event.currentTarget) select(null); }}>
      <img alt={current.alt} src={current.src} referrerPolicy="no-referrer" onClick={() => setZoom(!zoom)} />
    </span>
  </dialog>;
}
