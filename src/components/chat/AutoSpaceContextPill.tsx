import { useEffect, useRef, useState } from 'react';
import { TimelineBranchIcon } from '@auroraview/icons/ui';
import { FolderOpen, Pencil, Sparkles, X } from 'lucide-react';
import { resolveWorkspaceContextApi } from '../../api/externalSessionsClient';
import { pickProjectFolderNative } from '../../api/workbenchCommands';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import type { ResolvedWorkspaceContext } from '../../types/externalSessions';

/**
 * Quiet, invisible-by-default Space/Project indicator above the main chat composer.
 * - Stays completely hidden on ordinary general chat (weakening project/process noise).
 * - Automatically detects matching local repositories / spaces as the user types.
 * - Clicking the ghost pill opens a lightweight inline editor to change path/space or clear it.
 */
export function AutoSpaceContextPill({
  composerText,
  boundProjectDir,
  boundBranch,
}: {
  composerText: string;
  boundProjectDir: string;
  boundBranch: string;
}) {
  const { setDraftProjectContext, updateActiveThreadProject, showToast } = useWorkbenchStore();

  const [autoResult, setAutoResult] = useState<ResolvedWorkspaceContext | null>(null);
  const [dismissedTextKey, setDismissedTextKey] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [spaceDraft, setSpaceDraft] = useState('');
  const [pathDraft, setPathDraft] = useState('');
  const [customSpaceLabel, setCustomSpaceLabel] = useState('');
  const lastQueriedRef = useRef('');

  useEffect(() => {
    const clean = composerText.trim();
    if (clean.length < 3 || boundProjectDir) {
      if (!boundProjectDir && clean.length < 3) {
        lastQueriedRef.current = '';
        setAutoResult(null);
      }
      return;
    }
    if (clean === lastQueriedRef.current) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      lastQueriedRef.current = clean;
      void resolveWorkspaceContextApi(clean).then((res) => {
        if (!cancelled) {
          setAutoResult(res.matched ? res : null);
        }
      });
    }, 260);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [composerText, boundProjectDir]);

  const effectiveDir = boundProjectDir || (autoResult?.matched ? autoResult.project_dir || '' : '');
  const effectiveBranch =
    boundBranch || (autoResult?.matched ? autoResult.git_branch || '' : '');
  const effectiveSpaceName =
    customSpaceLabel ||
    (autoResult?.matched && !boundProjectDir
      ? autoResult.space_name || ''
      : effectiveDir
          .replace(/[\\/]+$/, '')
          .split(/[\\/]/)
          .filter(Boolean)
          .pop() || '');

  const isAuto = Boolean(!boundProjectDir && autoResult?.matched);

  // Stay completely hidden when no space/project is relevant or user dismissed it
  if (!effectiveDir && !editing) return null;
  if (isAuto && dismissedTextKey === autoResult?.space_name && !editing) return null;

  const openEditor = () => {
    setSpaceDraft(effectiveSpaceName);
    setPathDraft(effectiveDir);
    setEditing(true);
  };

  const applySpace = (ev: React.FormEvent) => {
    ev.preventDefault();
    const cleanDir = pathDraft.trim();
    const label =
      spaceDraft.trim() ||
      cleanDir.replace(/[\\/]+$/, '').split(/[\\/]/).filter(Boolean).pop() ||
      '';
    setCustomSpaceLabel(label);
    const branchDirChanged = cleanDir !== effectiveDir;
    const worktreeInvalidated = cleanDir !== boundProjectDir.trim() || !cleanDir;
    const nextPatch = {
      projectDir: cleanDir,
      gitBranch: branchDirChanged || !cleanDir ? '' : effectiveBranch || '',
      ...(worktreeInvalidated ? { worktreePath: '' } : {}),
    };
    setDraftProjectContext(nextPatch);
    void updateActiveThreadProject(nextPatch).catch(() => undefined);
    setEditing(false);
    showToast(label ? `已关联空间：${label}` : '已回到纯对话模式');
  };

  const clearSpace = () => {
    if (isAuto && autoResult?.space_name) {
      setDismissedTextKey(autoResult.space_name);
    }
    lastQueriedRef.current = '';
    setAutoResult(null);
    setCustomSpaceLabel('');
    setDraftProjectContext({ projectDir: '', gitBranch: '', worktreePath: '' });
    void updateActiveThreadProject({ projectDir: '', gitBranch: '', worktreePath: '' }).catch(
      () => undefined,
    );
    setEditing(false);
  };

  const handleBrowse = async () => {
    const picked = await pickProjectFolderNative();
    if (picked) {
      setPathDraft(picked);
      if (!spaceDraft.trim()) {
        setSpaceDraft(picked.replace(/[\\/]+$/, '').split(/[\\/]/).filter(Boolean).pop() || '');
      }
    }
  };

  return (
    <div
      data-testid="auto-space-context-pill"
      data-auto-detected={isAuto ? 'true' : 'false'}
      data-space-name={effectiveSpaceName}
      className="mb-1.5 flex flex-col gap-1.5 px-1"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <button
            type="button"
            data-testid="auto-space-pill-trigger"
            onClick={openEditor}
            title={effectiveDir ? `${effectiveDir}（点击可修改路径与空间）` : '编辑关联空间'}
            className="inline-flex max-w-[360px] items-center gap-1.5 rounded-full border border-[var(--dcc-divider)] bg-[var(--dcc-card)]/75 px-2.5 py-[2.5px] text-[11px] text-[var(--dcc-secondary)] transition-colors hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
          >
            <Sparkles size={11} className="shrink-0 text-[var(--dcc-pr-ready-fg)]" />
            <span className="truncate">
              {isAuto ? `自动识别空间：${effectiveSpaceName}` : `空间：${effectiveSpaceName}`}
            </span>
            {effectiveBranch && (
              <span className="inline-flex shrink-0 items-center gap-0.5 font-mono-tabular text-[10px] text-[var(--dcc-muted)]">
                <TimelineBranchIcon decorative size={9.5} />
                {effectiveBranch}
              </span>
            )}
            <Pencil size={9.5} className="shrink-0 opacity-60" />
          </button>

          <button
            type="button"
            data-testid="auto-space-pill-clear"
            onClick={clearSpace}
            title="解除空间关联，回到纯对话"
            className="grid h-5 w-5 place-items-center rounded-full text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
          >
            <X size={11} />
          </button>
        </div>
      </div>

      {editing && (
        <form
          onSubmit={applySpace}
          data-testid="auto-space-editor-form"
          className="flex flex-wrap items-center gap-1.5 rounded-[10px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-popover)] p-2 text-[11.5px]"
          style={{ boxShadow: 'var(--dcc-shadow-pop)' }}
        >
          <input
            value={spaceDraft}
            onChange={(e) => setSpaceDraft(e.target.value)}
            placeholder="空间名称"
            className="h-[28px] w-[124px] rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2 text-[var(--dcc-text)]"
          />
          <input
            value={pathDraft}
            onChange={(e) => setPathDraft(e.target.value)}
            placeholder="本地路径"
            className="h-[28px] min-w-[180px] flex-1 rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2 font-mono-tabular text-[11px] text-[var(--dcc-text)]"
          />
          <button
            type="button"
            onClick={() => void handleBrowse()}
            className="inline-flex h-[28px] items-center gap-1 rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
          >
            <FolderOpen size={11.5} />
            <span>目录</span>
          </button>
          <button
            type="submit"
            data-testid="auto-space-editor-save"
            className="h-[28px] rounded-[7px] bg-[var(--dcc-ink-btn)] px-2.5 font-medium text-[var(--dcc-ink-btn-fg)]"
          >
            应用
          </button>
        </form>
      )}
    </div>
  );
}
