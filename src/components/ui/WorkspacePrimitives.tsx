/**
 * Reusable matte-dark workspace UI primitives (`WorkspacePrimitives.tsx`).
 *
 * Centralizes icon buttons, non-wrapping action pills, clickable file/protocol
 * reference chips, and floating dynamic agent identity pills so all workspace
 * modes and secondary panes stay visually unified without CSS duplication.
 */

import { memo, type ReactNode } from 'react';
import {
  Box,
  FileCode2,
  FileText,
  Film,
  FolderOpen,
  Image as ImageIcon,
  Sun,
} from 'lucide-react';
import { formatFileChipDisplay, type ParsedFileRef } from '../../lib/fileUri';
import { AssistantAvatar } from '../AssistantAvatar';
import type { AssistantAppearance } from '../../types/workbench';

export interface SurfaceIconButtonProps {
  onClick: () => void;
  title: string;
  ariaLabel?: string;
  active?: boolean;
  disabled?: boolean;
  badgeDot?: 'running' | 'connected' | 'warning' | null;
  children: ReactNode;
  className?: string;
}

export const SurfaceIconButton = memo(function SurfaceIconButton({
  onClick,
  title,
  ariaLabel,
  active = false,
  disabled = false,
  badgeDot = null,
  children,
  className = '',
}: SurfaceIconButtonProps) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      title={title}
      aria-label={ariaLabel || title}
      className={`relative grid h-[30px] w-[30px] shrink-0 place-items-center rounded-[8px] transition-all duration-150 active:scale-[0.95] disabled:opacity-40 ${
        active
          ? 'bg-[var(--dcc-active)] text-[var(--dcc-text)]'
          : 'text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
      } ${className}`}
    >
      {children}
      {badgeDot && (
        <span
          className={`absolute right-1 top-1 h-1.5 w-1.5 rounded-full ${
            badgeDot === 'running'
              ? 'bg-[var(--dcc-running)]'
              : badgeDot === 'warning'
                ? 'bg-[var(--dcc-warning)]'
                : 'bg-[var(--dcc-connected)]'
          }`}
        />
      )}
    </button>
  );
});

export interface SurfaceActionPillProps {
  onClick: () => void;
  title?: string;
  active?: boolean;
  disabled?: boolean;
  icon?: ReactNode;
  label: ReactNode;
  trailing?: ReactNode;
  className?: string;
}

export const SurfaceActionPill = memo(function SurfaceActionPill({
  onClick,
  title,
  active = false,
  disabled = false,
  icon,
  label,
  trailing,
  className = '',
}: SurfaceActionPillProps) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      title={title}
      className={`inline-flex h-[30px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 text-[12px] transition-all duration-150 active:scale-[0.97] disabled:opacity-40 ${
        active
          ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
          : 'border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-[var(--dcc-secondary)] hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]'
      } ${className}`}
    >
      {icon && <span className="shrink-0">{icon}</span>}
      <span>{label}</span>
      {trailing}
    </button>
  );
});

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
    <Sun size={11.5} className="shrink-0 text-[var(--dcc-warning)]" />
  ) : fileRef.mediaKind === 'image' ? (
    <ImageIcon size={11.5} className="shrink-0 text-[var(--dcc-link)]" />
  ) : fileRef.mediaKind === 'video' ? (
    <Film size={11.5} className="shrink-0 text-[var(--dcc-link)]" />
  ) : fileRef.mediaKind === 'document' ? (
    <FileText size={11.5} className="shrink-0 text-[var(--dcc-link)]" />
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

  return (
    <button
      type="button"
      onClick={() => onOpen(fileRef.path, fileRef)}
      onContextMenu={onContextMenu ? (e) => onContextMenu(e, fileRef) : undefined}
      title={titleOverride || `${fileRef.path}${lineBadge ? ` (${lineBadge})` : ''}\n${actionHint}`}
      className={`mx-0.5 inline-flex max-w-full items-center gap-1 rounded-[6px] border border-[var(--dcc-divider)] bg-[var(--dcc-code-pill)] px-1.5 py-0.5 align-baseline font-mono-tabular text-[12.2px] leading-[1.45] text-[var(--dcc-file-link)] transition-colors hover:border-[var(--dcc-border-strong)] hover:bg-[var(--dcc-active)] ${className}`}
    >
      {icon}
      <span className="min-w-0 truncate">{shownLabel}</span>
      {lineBadge && (
        <span className="shrink-0 rounded bg-[var(--dcc-hover)] px-1 py-[0.5px] text-[10px] text-[var(--dcc-muted)]">
          {lineBadge}
        </span>
      )}
    </button>
  );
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
