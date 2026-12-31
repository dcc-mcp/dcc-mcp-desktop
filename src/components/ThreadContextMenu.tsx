import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { PinIcon } from '@auroraview/icons/ui';
import {
  Archive,
  Check,
  GitFork,
  History,
  Pencil,
  PinOff,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import type { WorkbenchThread } from '../types/workbench';
import { useOverlayOcclusion } from '../lib/useOverlayOcclusion';

export interface ThreadContextMenuTarget {
  thread: WorkbenchThread;
  x: number;
  y: number;
}

interface ThreadContextMenuProps {
  target: ThreadContextMenuTarget | null;
  onClose: () => void;
  onRename: (threadId: string, nextTitle: string) => void;
  onTogglePin: (threadId: string) => void;
  onReference: (thread: WorkbenchThread) => void;
  onFork: (threadId: string) => void;
  onStartFresh?: (threadId: string) => void;
  onArchive: (threadId: string) => void;
  onDelete: (threadId: string) => void;
}

/**
 * Custom right-click context menu for sidebar conversation threads.
 * Suppresses native WebView2 browser menu ("Back / Reload / Print") and calls
 * `useOverlayOcclusion` so native child browser surfaces never paint over it.
 */
export function ThreadContextMenu({
  target,
  onClose,
  onRename,
  onTogglePin,
  onReference,
  onFork,
  onStartFresh,
  onArchive,
  onDelete,
}: ThreadContextMenuProps) {
  const { t } = useTranslation();
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [draftTitle, setDraftTitle] = useState('');

  useOverlayOcclusion(Boolean(target));

  useEffect(() => {
    setRenaming(false);
    setDraftTitle(target?.thread.title ?? '');
  }, [target]);

  useEffect(() => {
    if (!target) return undefined;
    const onPointerDown = (ev: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(ev.target as Node)) {
        onClose();
      }
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') onClose();
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [target, onClose]);

  if (!target) return null;

  const { thread } = target;
  const isInbox = Boolean(thread.cuemeshSessionId?.startsWith('personal_'));
  const clampedX =
    typeof window !== 'undefined' ? Math.min(target.x, Math.max(8, window.innerWidth - 224)) : target.x;
  const clampedY =
    typeof window !== 'undefined' ? Math.min(target.y, Math.max(8, window.innerHeight - 260)) : target.y;

  const submitRename = () => {
    const clean = draftTitle.trim();
    if (clean && clean !== thread.title) {
      onRename(thread.id, clean);
    }
    onClose();
  };

  return (
    <div
      ref={menuRef}
      role="menu"
      data-testid="thread-context-menu"
      onContextMenu={(e) => e.preventDefault()}
      style={{
        left: `${clampedX}px`,
        top: `${clampedY}px`,
        boxShadow: 'var(--dcc-shadow-pop)',
      }}
      className="fixed z-50 w-[212px] rounded-[12px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-popover)] p-1.5 text-[12px] text-[var(--dcc-secondary)] select-none"
    >
      {renaming ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            submitRename();
          }}
          className="flex items-center gap-1 p-1"
        >
          <input
            autoFocus
            value={draftTitle}
            onChange={(e) => setDraftTitle(e.target.value)}
            placeholder={t('threadMenu.renamePrompt', 'Enter a new thread title')}
            className="h-[28px] min-w-0 flex-1 rounded-[7px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-canvas)] px-2 text-[11.5px] text-[var(--dcc-text)] focus:outline-none"
          />
          <button
            type="submit"
            className="grid h-[28px] w-[28px] shrink-0 place-items-center rounded-[7px] bg-[var(--dcc-ink-btn)] text-[var(--dcc-ink-btn-fg)]"
          >
            <Check size={12.5} />
          </button>
        </form>
      ) : (
        <>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onReference(thread);
              onClose();
            }}
            className="flex w-full items-center gap-2 whitespace-nowrap rounded-[8px] px-2.5 py-1.5 text-left text-[var(--dcc-text)] transition-colors hover:bg-[var(--dcc-hover)]"
          >
            <History size={13} className="shrink-0 text-[var(--dcc-link)]" />
            <span className="truncate">{t('threadMenu.reference', 'Reference in current chat')}</span>
          </button>

          <button
            type="button"
            role="menuitem"
            onClick={() => setRenaming(true)}
            className="flex w-full items-center gap-2 whitespace-nowrap rounded-[8px] px-2.5 py-1.5 text-left transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
          >
            <Pencil size={13} className="shrink-0" />
            <span className="truncate">{t('threadMenu.rename', 'Rename thread')}</span>
          </button>

          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onTogglePin(thread.id);
              onClose();
            }}
            className="flex w-full items-center gap-2 whitespace-nowrap rounded-[8px] px-2.5 py-1.5 text-left transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
          >
            {thread.pinned ? <PinOff size={13} className="shrink-0" /> : <PinIcon decorative size={13} className="shrink-0" />}
            <span className="truncate">
              {thread.pinned
                ? t('threadMenu.unpin', 'Unpin')
                : t('threadMenu.pin', 'Pin to top')}
            </span>
          </button>

          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onFork(thread.id);
              onClose();
            }}
            className="flex w-full items-center gap-2 whitespace-nowrap rounded-[8px] px-2.5 py-1.5 text-left transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
          >
            <GitFork size={13} className="shrink-0" />
            <span className="truncate">{t('threadMenu.fork', 'Fork conversation')}</span>
          </button>

          {onStartFresh && !thread.isDraft && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                onStartFresh(thread.id);
                onClose();
              }}
              className="flex w-full items-center gap-2 whitespace-nowrap rounded-[8px] px-2.5 py-1.5 text-left transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
            >
              <RotateCcw size={13} className="shrink-0" />
              <span className="truncate">{t('threadMenu.startFresh', 'Start Fresh (reset context)')}</span>
            </button>
          )}

          {!isInbox && (
            <>
              <div className="my-1 h-[1px] bg-[var(--dcc-divider)]" />
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  onArchive(thread.id);
                  onClose();
                }}
                className="flex w-full items-center gap-2 whitespace-nowrap rounded-[8px] px-2.5 py-1.5 text-left transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
              >
                <Archive size={13} className="shrink-0" />
                <span className="truncate">{t('threadMenu.archive', 'Archive thread')}</span>
              </button>

              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  onDelete(thread.id);
                  onClose();
                }}
                className="flex w-full items-center gap-2 whitespace-nowrap rounded-[8px] px-2.5 py-1.5 text-left text-[#ef4444] transition-colors hover:bg-[#ef4444]/10"
              >
                <Trash2 size={13} className="shrink-0" />
                <span className="truncate">{t('threadMenu.delete', 'Delete thread')}</span>
              </button>
            </>
          )}
        </>
      )}
    </div>
  );
}
