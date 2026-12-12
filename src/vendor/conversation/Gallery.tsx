import { createContext, lazy, Suspense, useContext, useLayoutEffect, useState, type ComponentType, type ReactNode } from 'react';
import { galleryColumns, imageShape, type Picture } from './images.js';

const Preview = lazy(() => import('./Preview.js'));

/** A native host can reserve the surface for the lifetime of a modal. */
export const PreviewGuard = createContext<ComponentType | null>(null);

function Thumbnail({ picture, open }: { picture: Picture; open: () => void }) {
  const [shape, setShape] = useState<ReturnType<typeof imageShape>>('unknown');
  const [failed, setFailed] = useState(false);
  const [size, setSize] = useState('');
  return <button type="button" className="dc-thumb" data-shape={shape}
    title={picture.alt + (size ? ' · ' + size : '')} aria-haspopup={failed ? undefined : 'dialog'}
    aria-label={(failed ? '重试加载 ' : '预览 ') + picture.alt}
    onClick={() => failed ? setFailed(false) : open()}>
    {failed ? <span role="status">加载失败 · 重试</span> : <img src={picture.src} alt={picture.alt}
      loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => setFailed(true)}
      onLoad={({ currentTarget: img }) => {
        setShape(imageShape(img.naturalWidth, img.naturalHeight));
        setSize(img.naturalWidth + ' × ' + img.naturalHeight);
      }} />}
    {!failed && size && <span className="dc-size" aria-hidden>{size}</span>}
  </button>;
}

export function Gallery({ pictures, compact = false, actions }: {
  pictures: readonly Picture[];
  compact?: boolean;
  actions?: (picture: Picture) => ReactNode;
}) {
  // Streams rebuild picture objects and can reorder, replace or clear the list.
  const [selection, setSelection] = useState<{ src: string; index: number } | null>(null);
  const index = !selection ? -1 : pictures[selection.index]?.src === selection.src
    ? selection.index : pictures.findIndex(picture => picture.src === selection.src);
  useLayoutEffect(() => {
    if (selection && index < 0) setSelection(null);
  }, [selection, index]);
  function select(next: number | null) {
    setSelection(next === null ? null : { src: pictures[next].src, index: next });
  }
  const Guard = useContext(PreviewGuard);
  if (!pictures.length) return null;
  return <span className="dc-gallery" data-columns={galleryColumns(pictures.length)} data-compact={compact}
    role="group" aria-label={'图片 · ' + pictures.length}>
    {pictures.map((picture, i) => <span className="dc-item" key={i}>
      <Thumbnail key={picture.src} picture={picture} open={() => select(i)} />
      {!compact && <span className="dc-caption">
        <span title={picture.alt}>{picture.alt}</span>{actions?.(picture)}
      </span>}
    </span>)}
    {index >= 0 && <>
      {Guard && <Guard />}
      <Suspense fallback={<span role="status">正在打开预览…</span>}>
        <Preview pictures={pictures} index={index} select={select} />
      </Suspense>
    </>}
  </span>;
}
