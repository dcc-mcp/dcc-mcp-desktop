import { createContext, lazy, Suspense, useContext, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ComponentType, type ReactNode } from 'react';
import { Image as ImageIcon } from 'lucide-react';
import { findPictureIndex, galleryColumns, imageShape, pictureIdentity, type Picture, type PictureSelection } from './images.js';

const Preview = lazy(() => import('./Preview.js'));

/** A native host can reserve the surface for the lifetime of a modal. */
export const PreviewGuard = createContext<ComponentType | null>(null);

function Thumbnail({ picture, open, viewed }: { picture: Picture; open: () => void; viewed: boolean }) {
  const [ratio, setRatio] = useState(1);
  const [shape, setShape] = useState<ReturnType<typeof imageShape>>('unknown');
  const [failed, setFailed] = useState(false);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const [size, setSize] = useState('');
  // Source-dependent state must reset when a refreshed URL replaces a failed one.
  useEffect(() => {
    if (failed && failedSrc !== picture.src) {
      setFailed(false);
      setFailedSrc(null);
      setSize('');
      setShape('unknown');
      setRatio(1);
    }
  }, [failed, failedSrc, picture.src]);
  return <button type="button" className="dc-thumb" data-shape={shape}
    style={viewed ? {'--dc-image-ratio': ratio} as CSSProperties : undefined}
    title={picture.alt + (size ? ' · ' + size : '')} aria-haspopup={failed ? undefined : 'dialog'}
    aria-label={(failed ? '重试加载 ' : '预览 ') + picture.alt}
    onClick={() => failed ? (setFailed(false), setFailedSrc(null)) : open()}>
    {failed ? <span role="status">加载失败 · 重试</span> : <img src={picture.src} alt={picture.alt}
      loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => {
        setFailed(true);
        setFailedSrc(picture.src);
      }}
      onLoad={({ currentTarget: img }) => {
        if (viewed) setRatio(referenceRatio(img.naturalWidth, img.naturalHeight));
        setShape(imageShape(img.naturalWidth, img.naturalHeight));
        setSize(img.naturalWidth + ' × ' + img.naturalHeight);
      }} />}
    {!failed && size && <span className="dc-size" aria-hidden>{size}</span>}
  </button>;
}

export function Gallery({ pictures, compact = false, viewed = false, actions }: {
  pictures: readonly Picture[];
  compact?: boolean;
  viewed?: boolean;
  actions?: (picture: Picture) => ReactNode;
}) {
  // Streams rebuild picture objects and can reorder, replace or clear the list.
  // Prefer the stable host artifact ID over array index or refreshing URL.
  const [selection, setSelection] = useState<PictureSelection | null>(null);
  const index = !selection ? -1 : findPictureIndex(pictures, selection);
  useLayoutEffect(() => {
    if (index < 0) {
      if (selection) setSelection(null);
    } else {
      const current = pictures[index];
      if (!selection || selection.id !== current.id || selection.src !== current.src || selection.index !== index) {
        setSelection({ id: current.id, src: current.src, index });
      }
    }
  }, [pictures, index, selection]);
  function select(next: number | null) {
    setSelection(next === null ? null : {
      id: pictures[next].id, src: pictures[next].src, index: next,
    });
  }
  const rail = useRef<HTMLSpanElement>(null);
  const identityKey = pictures.map((picture, i) => pictureIdentity(picture, i)).join('|');
  useLayoutEffect(() => {
    const node = rail.current;
    if (!viewed || !node) return;
    const edges = () => {
      const remaining = node.scrollWidth - node.clientWidth;
      const left = Math.abs(node.scrollLeft);
      node.dataset.start = String(left > 1);
      node.dataset.end = String(remaining - left > 1);
    };
    edges();
    const observer = new ResizeObserver(edges);
    observer.observe(node);
    for (const child of node.children) observer.observe(child);
    node.addEventListener('scroll', edges, {passive: true});
    return () => {
      observer.disconnect();
      node.removeEventListener('scroll', edges);
    };
  }, [viewed, identityKey]);
  const Guard = useContext(PreviewGuard);
  const currentThumb = () => index >= 0
    ? rail.current?.querySelectorAll<HTMLButtonElement>('.dc-thumb')[index] ?? null : null;
  if (!pictures.length) return null;
  return <><span ref={rail} className="dc-gallery" data-columns={viewed ? undefined : galleryColumns(pictures.length)}
    onKeyDown={viewed ? event => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return;
      const nodes = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('.dc-thumb'));
      const current = nodes.indexOf(event.target as HTMLButtonElement);
      if (current < 0) return;
      const next = event.key === 'ArrowRight' ? current + 1 : event.key === 'ArrowLeft' ? current - 1
        : event.key === 'Home' ? 0 : event.key === 'End' ? nodes.length - 1 : undefined;
      if (next === undefined) return;
      event.preventDefault();
      event.stopPropagation();
      const target = nodes[Math.max(0, Math.min(nodes.length - 1, next))];
      target.focus({preventScroll: true});
      target.scrollIntoView({block: 'nearest', inline: 'nearest'});
    } : undefined}
    data-compact={compact}
    data-viewed={viewed || undefined} role="group" aria-label={(viewed ? '已查看图像 · ' : '图片 · ') + pictures.length}>
    {pictures.map((picture, i) => <span className="dc-item" key={pictureIdentity(picture, i)}>
      <Thumbnail picture={picture} viewed={viewed} open={() => select(i)} />
      {!compact && !viewed && <span className="dc-caption">
        <span title={picture.alt}>{picture.alt}</span>{actions?.(picture)}
      </span>}
    </span>)}
  </span>
    {index >= 0 && <>
      {Guard && <Guard />}
      <Suspense fallback={<span role="status">正在打开预览…</span>}>
        <Preview pictures={pictures} index={index} select={select} focusFallback={currentThumb} />
      </Suspense>
    </>}
  </>;
}

/** Reserve a useful hit area for thin images and cap panoramas. CSS uses
 * contain for both limits. No bitmap is stretched or clipped to fit the strip. */
export function referenceRatio(width: number, height: number) {
  const ratio = width / height;
  return Number.isFinite(ratio) && ratio > 0 ? Math.max(.68, Math.min(3, ratio)) : 1;
}

export const ReplyPictures = createContext<readonly Picture[]>([]);

/** The only interactive Markdown target is a local fragment in this reply.
 * Never dereference a free-form path, URL, data URI or a different message. */
export function ImageReference({href, children}: {href?: string; children?: ReactNode}) {
  const pictures = useContext(ReplyPictures);
  const [selection, setSelection] = useState<PictureSelection | null>(null);
  const Guard = useContext(PreviewGuard);
  const match = /^#image-([1-9]|1[0-2])$/.exec(href ?? '');
  const index = match ? Number(match[1]) - 1 : -1;
  const image = pictures[index];
  const activeIndex = selection ? findPictureIndex(pictures, selection) : -1;
  useLayoutEffect(() => {
    if (activeIndex < 0) {
      if (selection) setSelection(null);
    } else {
      const current = pictures[activeIndex];
      if (!selection || selection.id !== current.id || selection.src !== current.src || selection.index !== activeIndex) {
        setSelection({ id: current.id, src: current.src, index: activeIndex });
      }
    }
  }, [pictures, activeIndex, selection]);
  const select = (next: number | null) => setSelection(next === null || !pictures[next] ? null : {
    id: pictures[next].id, src: pictures[next].src, index: next,
  });
  return <>
    {image && <button type="button" className="dc-image-reference" aria-haspopup="dialog"
      title={image.alt} onClick={() => select(index)}>
      <ImageIcon size={14} aria-hidden />{children || image.alt}
    </button>}
    {activeIndex >= 0 && <>
      {Guard && <Guard />}
      <Suspense fallback={<span role="status">正在打开预览…</span>}>
        <Preview pictures={pictures} index={activeIndex} select={select}
          focusFallback={() => document.querySelector<HTMLButtonElement>('.dc-image-reference')} />
      </Suspense>
    </>}
    {!image && activeIndex < 0 && <span>{children}</span>}
  </>;
}
