import { memo, Suspense, useEffect, useId, useMemo, useRef, useState, type ComponentType, type ReactNode } from 'react';
import { ChevronDown, Images, SquareTerminal, Wrench } from 'lucide-react';
import { DiffCodeIcon } from '@auroraview/icons/ui/diff-code';
import { Gallery, ReplyPictures } from './Gallery.js';
import { publishedPictures, type Picture, type PublishedImage } from './images.js';
import type { PublicDetail, TranscriptBlock } from './transcript-types.js';
import { useSmoothStreamedText } from './useSmoothStreamedText.js';
import { useThrottledStreamingValue } from './useThrottledStreamingValue.js';

export type { TranscriptBlock } from './transcript-types.js';

type Prose = ComponentType<{content: string}>;
const emptyMedia: readonly Picture[] = [];
type Diff = Extract<PublicDetail, {kind:'diff'}>;
export interface TranscriptProps {
  /** A public projection, never the transport event objects. */
  blocks?: readonly TranscriptBlock[];
  text?: string;
  pictures?: readonly Picture[];
  streaming?: boolean;
  showDetails?: boolean;
  Markdown: Prose;
  renderDiff?: (detail: Diff) => ReactNode;
}

// Completed blocks remain memoized while the last block grows. Smoothing and
// throttling live here so plain-text and ordered-block streams share one path.
const Paragraph = memo(function Paragraph({text, live, Markdown}: {text: string; live: boolean; Markdown: Prose}) {
  const previous = useRef(text);
  const progressive = live && text.length > 24 && !!previous.current && text.startsWith(previous.current);
  useEffect(() => { previous.current = text; }, [text]);
  const smooth = useSmoothStreamedText(text, progressive);
  const long = progressive && smooth.length > 2000;
  const throttled = useThrottledStreamingValue(
    smooth, long, smooth.length > 6000 ? 80 : 48,
  );
  const visible = progressive
    ? (long && throttled && smooth.startsWith(throttled) ? throttled : smooth)
    : text;
  const plain = useMemo(() => live &&
    !/[\x60*_~<>\[\]\\|&]|(?:^|\n)(?:\s{2}|#{1,6}\s|[-+>]|[0-9]+[.)]\s)|https?:|www\./i.test(visible),
    [live, visible]);
  const fallback = <div className="dc-live-text">{visible}</div>;
  return <div className="av-agent-reply dc-prose" aria-busy={live}>
    {plain ? fallback : <Suspense fallback={fallback}><Markdown content={visible} /></Suspense>}
  </div>;
});

export function mediaEqual(a: {images: readonly PublishedImage[]; viewed: boolean}, b: {images: readonly PublishedImage[]; viewed: boolean}) {
  return a.viewed === b.viewed && a.images.length === b.images.length && a.images.every((item,i) =>
    item.id === b.images[i].id && item.data === b.images[i].data && item.mimeType === b.images[i].mimeType && item.name === b.images[i].name);
}

const Media = memo(function Media({images, viewed}: {images: readonly PublishedImage[]; viewed: boolean}) {
  const pictures = useMemo(() => publishedPictures(images), [images]);
  const [open, setOpen] = useState(true);
  const id = useId();
  if (!pictures.length) return null;
  if (!viewed) return <Gallery pictures={pictures} />;
  return <section className="dc-viewed">
    <button type="button" className="dc-record" aria-expanded={open} aria-controls={id} onClick={() => setOpen(value => !value)}>
      <Images size={16} aria-hidden /><span>{'已查看 ' + pictures.length + ' 张图像'}</span>
      <ChevronDown size={14} aria-hidden />
    </button>
    <div id={id} className="dc-viewed-grid" hidden={!open}>
      <Gallery pictures={pictures} viewed />
    </div>
  </section>;
}, mediaEqual);

const labels = {
  tool: {pending:'工具待执行', running:'正在使用工具', completed:'已使用工具', failed:'工具执行失败', cancelled:'已取消工具调用'},
  command: {pending:'命令待执行', running:'正在运行命令', completed:'运行了命令', failed:'命令执行失败', cancelled:'已取消命令'},
  diff: {pending:'更改待处理', running:'正在修改文件', completed:'文件更改', failed:'更改失败', cancelled:'已取消更改'},
};

/** Show no command arguments, working directories or tool results from the provider. */
function RecordRow({detail, showDetails, renderDiff}: {
  detail: PublicDetail; showDetails: boolean; renderDiff?: TranscriptProps['renderDiff'];
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  if (detail.kind === 'summary') return showDetails ? <p className="dc-record-note">{detail.text}</p> : null;
  if (showDetails && detail.kind === 'diff' && renderDiff) return renderDiff(detail);
  const icon = detail.kind === 'tool' ? <Wrench size={16} aria-hidden />
    : detail.kind === 'command' ? <SquareTerminal size={16} aria-hidden /> : <DiffCodeIcon size={16} decorative />;
  const name = detail.kind === 'command' ? detail.command : detail.kind === 'tool' ? detail.name : detail.path;
  const summary = labels[detail.kind][detail.status];
  const row = <>{icon}<span>{summary}{showDetails && ' · ' + name}</span></>;
  return <article className="dc-execution" data-kind={detail.kind} data-status={detail.status}>
    {showDetails ? <>
      <button type="button" className="dc-record" aria-expanded={open} aria-controls={open ? id : undefined}
        onClick={() => setOpen(value => !value)}>{row}<ChevronDown size={14} aria-hidden /></button>
      {open && <div className="dc-record-body" id={id}>
        <pre>{name}</pre>
        {detail.kind === 'command' && detail.exitCode !== undefined && <span>退出码 {detail.exitCode}</span>}
        {detail.kind === 'diff' && <pre>{detail.patch}</pre>}
      </div>}
    </> : <div className="dc-record">{row}</div>}
  </article>;
}

/** Host adapters retain ownership of status, permission prompts, copy and retry. */
export function Transcript({blocks, text, pictures, streaming = false, showDetails = true, Markdown, renderDiff}: TranscriptProps) {
  // A scoped activity can disappear on settlement. Its removal must not reset
  // a neighbouring disclosure, gallery selection, or code block.
  const ordinal = {text:0, viewed:0, images:0, tool:0, command:0, diff:0, summary:0};
  // Skip the extra media projection entirely on the ordinary text stream.
  const media = useMemo(() => {
    if (!blocks) return pictures?.length ? pictures : emptyMedia;
    if (!blocks.some(block => block.kind === 'text' && block.text.includes('#image-'))) return emptyMedia;
    return blocks.flatMap(block => block.kind === 'viewed' || block.kind === 'images'
      ? publishedPictures(block.images) : []);
  }, [blocks, pictures]);
  return <ReplyPictures.Provider value={media}><div className="dc-transcript">
    {blocks ? blocks.map((block,index) => {
      const kind = block.kind === 'activity' ? block.detail.kind : block.kind;
      const key = kind + ordinal[kind]++;
      if (block.kind === 'text') return <Paragraph key={key} Markdown={Markdown} text={block.text}
        live={streaming && index === blocks.length - 1} />;
      if (block.kind === 'activity') return <RecordRow key={key} detail={block.detail}
        showDetails={showDetails} renderDiff={renderDiff} />;
      return <Media key={key} images={block.images} viewed={block.kind === 'viewed'} />;
    }) : <>
      {text && <Paragraph text={text} live={streaming} Markdown={Markdown} />}
      {pictures && <Gallery pictures={pictures} />}
    </>}
  </div></ReplyPictures.Provider>;
}
