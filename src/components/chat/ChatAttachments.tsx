import { memo, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { AgentAttachmentCard } from '@auroraview/agent-ui';
import { DownloadsIcon, FitViewIcon } from '@auroraview/icons/ui';
import { Archive, Box, FileAudio, FileVideo, RotateCcw, X } from 'lucide-react';
import type { VideoReviewDialog } from './VideoReviewDialog';
import { VideoPreview } from '../ui/VideoPreview';
import { detectPlatformCapabilities } from '../../platform/platformAdapter';
import { useTranslation } from 'react-i18next';
import {
  attachmentCategory, attachmentName, canOpenWorkspaceFile, fileCard, imageCard, isOversizedImage, localPlayer, publishedRaster,
} from '../../lib/chatAttachments';
import type { AttachedFileRef, AttachedImageRef } from '../../types/workbench';

const action = 'inline-flex h-8 w-8 shrink-0 items-center justify-center whitespace-nowrap rounded-md text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--dcc-focus)] [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:w-11';

interface Actions {
  onRemove?: (id: string) => void;
  onRetry?: (id: string) => void;
}

function FileActions({ id, name, onRemove, onRetry }: Actions & { id: string; name: string }) {
  const { t } = useTranslation();
  return <>
    {onRetry && <button type="button" className={action} aria-label={t('chat.attachments.retry', { name })}
      onClick={() => onRetry(id)}><RotateCcw size={15} /></button>}
    {onRemove && <button type="button" className={action} aria-label={t('chat.attachments.remove', { name })}
      onClick={() => onRemove(id)}><X size={15} /></button>}
  </>;
}

export function ImageDownload({ src, name }: { src: string; name: string }) {
  const { t } = useTranslation();
  if (!publishedRaster(src)) return null;
  const basename = attachmentName(name);
  const ext = src.slice(11, src.indexOf(';'));
  const matches = ext === 'jpeg' ? /\.jpe?g$/i.test(basename) : basename.toLowerCase().endsWith('.' + ext);
  const safeName = matches ? basename : basename + '.' + ext;
  return <a className={action} href={src} download={safeName} aria-label={t('chat.attachments.download', { name: safeName })}>
    <DownloadsIcon decorative size={15} />
  </a>;
}

export function ImageAttachment({ image, onRemove, onRetry, preview }: Actions & {
  image: AttachedImageRef;
  preview?: ReactNode;
}) {
  const { t } = useTranslation();
  const card = imageCard(image);
  const failed = image.uploadState === 'failed';
  return <div className="max-w-full min-w-0" data-attachment-state={image.uploadState ?? 'ready'}>
    <div className="flex min-w-0 items-center gap-1">
      {preview && <div className="w-12 shrink-0">{preview}</div>}
      <div className="min-w-0 max-w-44">
        <AgentAttachmentCard attachment={card} compact />
      </div>
      <FileActions id={card.id} name={card.name} onRemove={onRemove} onRetry={failed ? onRetry : undefined} />
    </div>
    {image.uploadState && !failed && <span role="status" className="text-xs text-[var(--dcc-secondary)]">
      {t(`chat.attachments.${image.uploadState}`)}
    </span>}
    {failed && <span role="alert" className="text-xs text-[var(--dcc-danger)]">{t('chat.attachments.uploadFailed')}</span>}
  </div>;
}

interface FileProps extends Actions {
  file: AttachedFileRef;
  /** Only a workbench with a native overlay owner can request an enlarged review. */
  reviewDialog?: typeof VideoReviewDialog;
  onOpenFile?: (path: string, name?: string) => void;
}

/** Reveal only the user's requested preview inside the independently scrolling input tray. */
function revealInTray(preview: HTMLElement | null) {
  const tray = preview?.closest('[data-attachment-tray]');
  if (!tray || !preview) return;
  const bounds = tray.getBoundingClientRect();
  const content = preview.getBoundingClientRect();
  if (content.top < bounds.top || content.height > bounds.height) {
    tray.scrollTop += content.top - bounds.top;
  } else if (content.bottom > bounds.bottom) {
    tray.scrollTop += content.bottom - bounds.bottom;
  }
}

export const FileAttachment = memo(function FileAttachment({ file, onRemove, onRetry, onOpenFile, reviewDialog: Review }: FileProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const excerpt = useRef<HTMLPreElement>(null);
  useLayoutEffect(() => {
    if (open && excerpt.current) revealInTray(excerpt.current);
  }, [open]);
  const [unsupported, setUnsupported] = useState(false);
  const inlineVideo = useRef<HTMLVideoElement>(null);
  const [review, setReview] = useState<string>();
  const [download, setDownload] = useState<{ file: File; url: string }>();
  const local = !file.metadataOnly && !file.readState ? file.localFile : undefined;
  useEffect(() => {
    if (!local) return;
    const bytes = localPlayer(file) ? local : local.slice(0, local.size, 'application/octet-stream');
    const url = URL.createObjectURL(bytes);
    setDownload({ file: local, url });
    return () => URL.revokeObjectURL(url);
  }, [file, local]);
  const url = local && download?.file === local ? download.url : undefined;
  const card = fileCard(file);
  const player = localPlayer(file);
  const category = attachmentCategory(card.name, file.mimeType);
  const Icon = category === 'audio' ? FileAudio : category === 'video' ? FileVideo :
    category === 'archive' ? Archive : category === 'model3d' ? Box : undefined;
  const openFile = canOpenWorkspaceFile(file) && onOpenFile ? () => onOpenFile(file.path, card.name)
    : (url && player && !unsupported) || card.previewText ? () => setOpen(value => !value) : undefined;
  const failed = file.readState === 'failed';
  const oversized = failed && isOversizedImage(file);
  const state = file.readState ?? (file.metadataOnly ? 'restored' : card.previewText ? 'excerpt' : 'metadata');
  return <div className="w-[19rem] min-w-0 max-w-full" data-attachment-state={state}>
    <div className="flex min-w-0 items-center gap-1">
      <div className="min-w-0 flex-1">
        <AgentAttachmentCard attachment={card} compact icon={Icon && <Icon size={16} />}
          openLabel={t(open ? 'chat.attachments.close' : 'chat.attachments.open')} onOpen={openFile} />
      </div>
      {url && <a className={action} href={url} download={card.name}
        aria-label={t('chat.attachments.download', { name: card.name })}><DownloadsIcon decorative size={15} /></a>}
      <FileActions id={card.id} name={card.name} onRemove={onRemove} onRetry={failed && !oversized ? onRetry : undefined} />
    </div>
    <div role={failed ? 'alert' : file.readState ? 'status' : undefined}
      className={failed ? 'text-xs text-[var(--dcc-danger)]' : 'text-xs text-[var(--dcc-secondary)]'}>
      {oversized ? t('chat.attachments.imageTooLarge', { size: file.sizeBytes.toLocaleString() }) : t(`chat.attachments.${state}`)}
      {unsupported && ' ' + t('chat.attachments.unavailable')}
    </div>
    {open && url && player === 'video' && !unsupported && <>
      <div className="flex h-[clamp(88px,30vh,192px)] w-full min-w-0 flex-col overflow-hidden rounded-lg">
        <VideoPreview key={url} videoRef={inlineVideo} src={url} title={card.name}
          embedded={detectPlatformCapabilities().isAuroraDock}
          onLoadedMetadata={event => revealInTray(event.currentTarget)}
          onError={() => setUnsupported(true)} />
      </div>
      {Review && <button type="button" className="inline-flex min-h-8 items-center gap-1 whitespace-nowrap text-xs text-[var(--dcc-link)] hover:underline [@media(pointer:coarse)]:min-h-11"
        aria-haspopup="dialog" onClick={() => setReview(url)}>
        <FitViewIcon decorative size={13} />{t('chat.attachments.expandVideo')}
      </button>}
      {review === url && Review && <Review key={url} url={url} title={card.name} inline={inlineVideo}
        onClose={() => setReview(undefined)} />}
    </>}
    {open && url && player === 'audio' && !unsupported &&
      <audio className="w-full" controls preload="metadata" src={url} aria-label={card.name}
        onLoadedMetadata={event => revealInTray(event.currentTarget)}
        onError={() => setUnsupported(true)} />}
    {open && card.previewText && <pre ref={excerpt} tabIndex={0}
      className="dcc-scroll-thin max-h-36 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-[var(--dcc-inset)] p-2 text-xs">{card.previewText}</pre>}
  </div>;
});
