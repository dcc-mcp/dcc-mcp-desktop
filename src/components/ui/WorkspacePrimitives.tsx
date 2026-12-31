/** Host adapters for workspace paths, context actions and assistant identity. */
import { memo, type ReactNode } from 'react';
import { AgentFileReferenceChip } from '@auroraview/agent-ui/surface-controls';
import {
  Box,
  FileCode2,
  Film,
  FolderOpen,
  Image as ImageIcon,
} from 'lucide-react';
import { formatFileChipDisplay, type ParsedFileRef } from '../../lib/fileUri';
import { DocumentIcon } from '@auroraview/icons/ui/document';
import { ThemeSunIcon } from '@auroraview/icons/ui/theme-sun';
import { AssistantAvatar } from '../AssistantAvatar';
import type { AssistantAppearance } from '../../types/workbench';

export interface FileReferenceChipProps {
  fileRef: ParsedFileRef;
  displayOverride?: string;
  titleOverride?: string;
  onOpen: (cleanPath: string, ref: ParsedFileRef) => void;
  onContextMenu?: (e: React.MouseEvent<HTMLButtonElement>, ref: ParsedFileRef) => void;
  className?: string;
}

/**
 * Unified clickable file / folder / media / 3D reference pill.
 * Renders the accurate icon for the normalized file extension and splits trailing
 * `:line` / `#L1-L20` anchors into a quiet secondary badge so paths always open cleanly.
 */
export const FileReferenceChip = memo(function FileReferenceChip({
  fileRef,
  displayOverride,
  titleOverride,
  onOpen,
  onContextMenu,
  className = '',
}: FileReferenceChipProps) {
  const { label, lineBadge } = formatFileChipDisplay(fileRef);
  const shownLabel = displayOverride?.trim() || label;

  const icon = fileRef.isFolderLike ? (
    <FolderOpen size={11.5} className="shrink-0 text-[var(--dcc-warning)]" />
  ) : fileRef.mediaKind === 'model3d' ? (
    <Box size={11.5} className="shrink-0 text-[var(--dcc-link)]" />
  ) : fileRef.mediaKind === 'hdr' ? (
    <ThemeSunIcon decorative size={12} className="shrink-0 text-[var(--dcc-warning)]" />
  ) : fileRef.mediaKind === 'image' ? (
    <ImageIcon size={11.5} className="shrink-0 text-[var(--dcc-link)]" />
  ) : fileRef.mediaKind === 'video' ? (
    <Film size={11.5} className="shrink-0 text-[var(--dcc-link)]" />
  ) : fileRef.mediaKind === 'document' ? (
    <DocumentIcon decorative size={12} className="shrink-0 text-[var(--dcc-link)]" />
  ) : (
    <FileCode2 size={11.5} className="shrink-0 opacity-80" />
  );

  const actionHint = fileRef.isFolderLike
    ? '点击在右侧内置容器中浏览目录资产画廊'
    : fileRef.mediaKind === 'model3d'
      ? '点击在右侧内置 3D 视口中交互预览模型资产'
      : fileRef.mediaKind === 'image' || fileRef.mediaKind === 'video'
        ? '点击在右侧内置媒体容器中预览'
        : '点击在右侧内置容器中打开预览';

  return <AgentFileReferenceChip referenceId={fileRef.path} label={shownLabel} badge={lineBadge ?? undefined}
    title={titleOverride || `${fileRef.path}${lineBadge ? ` (${lineBadge})` : ''}\n${actionHint}`}
    icon={icon} className={`mx-0.5 ${className}`}
    onOpen={path => onOpen(path, fileRef)}
    onContextMenu={onContextMenu && (event => onContextMenu(event, fileRef))} />;
});

export interface FloatingAgentPillProps {
  appearance: AssistantAppearance;
  displayName: string;
  statusLabel: string;
  isActive: boolean;
  animate: boolean;
  onClick: () => void;
  title?: string;
}

export const FloatingAgentPill = memo(function FloatingAgentPill({
  appearance,
  displayName,
  statusLabel,
  isActive,
  animate,
  onClick,
  title,
}: FloatingAgentPillProps) {
  return (
    <div className="pointer-events-none absolute left-1/2 top-2 z-20 -translate-x-1/2 select-none">
      <button
        type="button"
        data-testid="codex-floating-avatar"
        onClick={onClick}
        title={title || `${displayName} · 点击切换形象、记忆与个人档案 (Ctrl+Shift+I)`}
        style={{
          boxShadow: 'var(--dcc-shadow-pop)',
          transitionTimingFunction: 'var(--dcc-ease-out)',
        }}
        className="pointer-events-auto group flex flex-col items-center rounded-[14px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)]/90 px-3.5 pb-1.5 pt-1 backdrop-blur-md transition-transform duration-150 hover:scale-[1.03] active:scale-[0.95]"
      >
        <span className="-mt-4 mb-0.5 block">
          <AssistantAvatar {...appearance} size={46} animate={animate} />
        </span>
        <span className="max-w-[140px] truncate text-[12px] font-semibold leading-tight text-[var(--dcc-text)]">
          {displayName}
        </span>
        <span
          data-testid="voxy-muse-micro-status"
          data-dcc-status={appearance.state}
          className="mt-0.5 inline-flex items-center gap-1 text-[10px] leading-none text-[var(--dcc-muted)]"
        >
          <span
            className={`h-1.5 w-1.5 rounded-full ${
              isActive ? 'dcc-pulse bg-[var(--dcc-running)]' : 'bg-[var(--dcc-connected)]'
            }`}
          />
          <span>{statusLabel}</span>
        </span>
      </button>
    </div>
  );
});
