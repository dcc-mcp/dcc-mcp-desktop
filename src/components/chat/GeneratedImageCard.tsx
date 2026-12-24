import { Box, Expand, ExternalLink, Image as ImageIcon, Sparkles } from 'lucide-react';
import type { GeneratedImageStepMeta } from '../../types/workbench';

interface GeneratedImageCardProps {
  meta: GeneratedImageStepMeta;
  onZoom?: (url: string) => void;
  onOpenInRightPane?: (url: string, title: string) => void;
  onSendToDcc?: (url: string, prompt: string, targetDcc: string) => void;
}

/**
 * Progressive studio card for Antigravity / Gemini Text-to-Image generation inside chat.
 * Renders a calm matte shimmer while generating and reveals the finished design sheet
 * with zoom, right-pane inspection, and one-click DCC reference handoff.
 */
export function GeneratedImageCard({
  meta,
  onZoom,
  onOpenInRightPane,
  onSendToDcc,
}: GeneratedImageCardProps) {
  const isGenerating = meta.status === 'generating';
  const isFailed = meta.status === 'failed';
  const progress = Math.max(8, Math.min(100, Math.round(meta.progressPct ?? (isGenerating ? 62 : 100))));
  const modelLabel = meta.model || 'Antigravity · Gemini Image';
  const targetDcc = meta.targetDcc || 'blender';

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
            {isGenerating ? <Sparkles size={11.5} className="dcc-pulse" /> : <ImageIcon size={11.5} />}
          </span>
          <span className="min-w-0 truncate font-medium text-[var(--dcc-text)]">
            {isGenerating
              ? meta.stageLabel || '正在生成概念设计稿…'
              : isFailed
                ? '概念图生成失败'
                : '概念设计稿已生成'}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {!isGenerating && meta.imageUrl && onOpenInRightPane && (
            <button
              type="button"
              data-testid="generated-image-open-right-btn"
              onClick={() => onOpenInRightPane(meta.imageUrl!, meta.stageLabel || '概念设计稿')}
              title="在右侧容器对照预览"
              className="inline-flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[6px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 text-[10.5px] text-[var(--dcc-secondary)] transition-colors hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
            >
              <ExternalLink size={11} />
              <span>右侧对照</span>
            </button>
          )}
          {!isGenerating && meta.imageUrl && onSendToDcc && (
            <button
              type="button"
              data-testid="generated-image-send-dcc-btn"
              onClick={() => onSendToDcc(meta.imageUrl!, meta.prompt, targetDcc)}
              title="作为参考图发送到 DCC 建模管线"
              className="inline-flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[6px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] px-2 text-[10.5px] font-medium text-[var(--dcc-text)] transition-opacity hover:opacity-90"
            >
              <Box size={11} />
              <span>送入 {targetDcc.toUpperCase()} 建模</span>
            </button>
          )}
        </div>
      </div>

      {/* Visual Canvas: Shimmer skeleton -> Crisp revealed concept art */}
      <div className="relative bg-[var(--dcc-viewport-bg)]">
        {isGenerating || !meta.imageUrl ? (
          <div className="flex aspect-video w-full flex-col items-center justify-center gap-3 px-6 py-8 text-center">
            <div className="relative flex h-12 w-12 items-center justify-center rounded-full border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)]">
              <Sparkles size={18} className="dcc-pulse text-[var(--dcc-running)]" />
            </div>
            <div className="max-w-[440px] space-y-1">
              <div className="text-[12.5px] font-medium text-[var(--dcc-text)]">
                {meta.stageLabel || 'Antigravity Text-to-Image 渲染中…'}
              </div>
              <div className="line-clamp-2 text-[11px] leading-relaxed text-[var(--dcc-muted)]">
                {meta.prompt}
              </div>
            </div>
            <div className="w-full max-w-[280px] space-y-1.5 pt-1">
              <div className="h-[4px] w-full overflow-hidden rounded-full bg-[var(--dcc-divider)]">
                <div
                  style={{ width: `${progress}%` }}
                  className="h-full rounded-full bg-[var(--dcc-running)] transition-all duration-300"
                />
              </div>
              <div className="flex items-center justify-between font-mono-tabular text-[10px] text-[var(--dcc-muted)]">
                <span>{meta.aspectRatio || '16:9'} · PBR Lookdev Sheet</span>
                <span>{progress}%</span>
              </div>
            </div>
          </div>
        ) : (
          <div className="group relative">
            <img
              src={meta.imageUrl}
              alt={meta.prompt || 'Generated concept art'}
              onClick={() => onZoom?.(meta.imageUrl!)}
              className="block max-h-[420px] w-full cursor-zoom-in object-cover transition-opacity duration-300"
            />
            {onZoom && (
              <button
                type="button"
                onClick={() => onZoom(meta.imageUrl!)}
                title="放大查看原图"
                className="absolute right-2.5 top-2.5 inline-flex h-[26px] items-center gap-1 rounded-[7px] border border-[var(--dcc-border-strong)] bg-[color-mix(in_srgb,var(--dcc-pane)_88%,transparent)] px-2 text-[10.5px] text-[var(--dcc-text)] opacity-0 backdrop-blur-md transition-opacity group-hover:opacity-100"
              >
                <Expand size={11} />
                <span>原图</span>
              </button>
            )}
          </div>
        )}
      </div>

      {/* Prompt caption footer */}
      {meta.prompt && !isGenerating && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--dcc-divider)] px-3.5 py-2 text-[11px] text-[var(--dcc-muted)]">
          <div className="min-w-0 flex-1">
            <span className="font-medium text-[var(--dcc-secondary)]">Prompt: </span>
            <span className="line-clamp-1">{meta.prompt}</span>
          </div>
          <span className="shrink-0 rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 py-[1px] font-mono-tabular text-[10px] text-[var(--dcc-muted)] whitespace-nowrap">
            {modelLabel}{meta.width && meta.height ? ` · ${meta.width}×${meta.height}` : ''}
          </span>
        </div>
      )}
    </div>
  );
}
