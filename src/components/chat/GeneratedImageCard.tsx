import { FitViewIcon } from '@auroraview/icons/ui';
import { Box, ExternalLink, Image as ImageIcon } from 'lucide-react';
import { AgentStreamingCard } from '@auroraview/agent-ui/streaming-cards';
import { useTranslation } from 'react-i18next';
import { publishedRaster } from '../../lib/chatAttachments';
import { publicActivityText } from '../../lib/chatActivity';
import { ImageDownload } from './ChatAttachments';
import { ImagePreviewGroup } from '../ConversationGallery';
import { linkedPicture } from '../RichMarkdown';
import type { GeneratedImageStepMeta } from '../../types/workbench';

interface GeneratedImageCardProps {
  meta: GeneratedImageStepMeta;
  onZoom?: (url: string) => void;
  onOpenInRightPane?: (url: string, title: string) => void;
  onSendToDcc?: (url: string, prompt: string, targetDcc: string) => void;
}

export function GeneratedImageCard({
  meta,
  onZoom,
  onOpenInRightPane,
  onSendToDcc,
}: GeneratedImageCardProps) {
  const { t } = useTranslation();
  const targetDcc = meta.targetDcc && /^[a-z0-9_-]{1,64}$/i.test(meta.targetDcc) ? meta.targetDcc : undefined;
  const prompt = publicActivityText(meta.prompt ?? '');
  const image = publishedRaster(meta.imageUrl);
  if (meta.status === 'done' && !image) {
    const link = linkedPicture(meta.imageUrl);
    if (link) return <>
      {onOpenInRightPane && <button type="button" className="text-[var(--dcc-link)] hover:underline"
        onClick={() => onOpenInRightPane(link.src, link.alt)}>{link.alt}</button>}
      <ImagePreviewGroup key={link.src} pictures={[link]} source="linked" />
    </>;
    return <div role="status" className="text-xs text-[var(--dcc-secondary)]">{t('chat.attachments.unavailable')}</div>;
  }
  if (meta.status !== 'done') {
    const running = meta.status === 'generating';
    const title = running ? t('chat.activity.generating') : t('chat.activity.imageFailed');
    return <div data-testid="generated-image-card" data-image-status={meta.status}>
      <AgentStreamingCard title={title} variant="inline" status={running ? 'running' : 'error'}
        progress={running && Number.isFinite(meta.progressPct) ? meta.progressPct : undefined}
        labels={{ running: t('sidebar.running'), error: t('personaStatus.failed') }} />
    </div>;
  }

  return (
    <div
      data-testid="generated-image-card"
      data-image-status={meta.status}
      className="mt-2.5 overflow-hidden rounded-[13px] border border-[var(--dcc-card-border)] bg-[var(--dcc-pane)]"
    >
      {/* Header metadata bar */}
      <div className="flex items-center justify-between gap-2 border-b border-[var(--dcc-divider)] px-3.5 py-2 text-[11.5px]">
        <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
          <span className="grid h-[20px] w-[20px] shrink-0 place-items-center rounded-[6px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-[var(--dcc-running)]">
            <ImageIcon size={12} />
          </span>
          <span className="min-w-0 truncate font-medium text-[var(--dcc-text)]">
            {publicActivityText(meta.model ?? '') || t('personaStatus.success')}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <ImageDownload src={image} name={'image.' + image.slice(11, image.indexOf(';'))} />
          {onOpenInRightPane && (
            <button
              type="button"
              data-testid="generated-image-open-right-btn"
              onClick={() => onOpenInRightPane(image, publicActivityText(meta.stageLabel ?? '') || 'Image')}
              title="在右侧容器对照预览"
              className="inline-flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[6px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 text-[10.5px] text-[var(--dcc-secondary)] transition-colors hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
            >
              <ExternalLink size={11} />
              <span>右侧对照</span>
            </button>
          )}
          {targetDcc && onSendToDcc && (
            <button
              type="button"
              data-testid="generated-image-send-dcc-btn"
              onClick={() => onSendToDcc(image, prompt, targetDcc)}
              title="作为参考图发送到 DCC 建模管线"
              className="inline-flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[6px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] px-2 text-[10.5px] font-medium text-[var(--dcc-text)] transition-opacity hover:opacity-90"
            >
              <Box size={11} />
              <span>送入 {targetDcc.toUpperCase()} 建模</span>
            </button>
          )}
        </div>
      </div>

      <div className="px-3.5">
        <ImagePreviewGroup source="generated" pictures={[{ src: image, alt: prompt || 'Generated image' }]} />
        {onZoom && <button type="button" onClick={() => onZoom(image)}
          className="mb-2 inline-flex items-center gap-1 text-xs text-[var(--dcc-link)] hover:underline">
          <FitViewIcon decorative size={12} />{t('chat.openImage')}
        </button>}
      </div>

      {/* Prompt caption footer */}
      {prompt && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--dcc-divider)] px-3.5 py-2 text-[11px] text-[var(--dcc-muted)]">
          <div className="min-w-0 flex-1">
            <span className="font-medium text-[var(--dcc-secondary)]">Prompt: </span>
            <span className="line-clamp-1">{prompt}</span>
          </div>
          <span className="shrink-0 rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 py-[1px] font-mono-tabular text-[10px] text-[var(--dcc-muted)] whitespace-nowrap">
            {meta.width && meta.height ? `${meta.width}×${meta.height}` : meta.aspectRatio}
          </span>
        </div>
      )}
    </div>
  );
}
