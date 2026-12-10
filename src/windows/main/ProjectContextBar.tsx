import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Download, Folder, GitBranch, Laptop, X } from 'lucide-react';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';

function shortFolderName(path: string): string {
  const normalized = path.replace(/[\\/]+$/, '');
  const parts = normalized.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || normalized;
}

/**
 * Compact matte-dark project/workspace strip docked above the composer.
 * Displays `This Computer · 📁 <project> · ⎇ <branch>` and lets users bind
 * a project directory + branch/worktree to the active or next conversation,
 * or open the unified Codex / Claude Code / Antigravity importer.
 */
export function ProjectContextBar() {
  const { t } = useTranslation();
  const {
    threads,
    activeThreadId,
    draftProjectDir,
    draftGitBranch,
    draftWorktreePath,
    updateActiveThreadProject,
    setImportModalOpen,
  } = useWorkbenchStore();

  const activeThread = useMemo(
    () => threads.find((th) => th.id === activeThreadId) ?? null,
    [threads, activeThreadId],
  );

  const currentProjectDir = activeThread?.projectDir ?? draftProjectDir;
  const currentBranch = activeThread?.gitBranch ?? draftGitBranch;
  const currentWorktree = activeThread?.worktreePath ?? draftWorktreePath;

  const recentProjects = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    for (const th of threads) {
      if (th.projectDir && !seen.has(th.projectDir)) {
        seen.add(th.projectDir);
        list.push(th.projectDir);
      }
    }
    return list.slice(0, 6);
  }, [threads]);

  const [editing, setEditing] = useState(false);
  const [dirInput, setDirInput] = useState('');
  const [branchInput, setBranchInput] = useState('');
  const [worktreeInput, setWorktreeInput] = useState('');

  const openEditor = () => {
    setDirInput(currentProjectDir || '');
    setBranchInput(currentBranch || '');
    setWorktreeInput(currentWorktree || '');
    setEditing(true);
  };

  const handleSave = async () => {
    await updateActiveThreadProject({
      projectDir: dirInput.trim(),
      gitBranch: branchInput.trim(),
      worktreePath: worktreeInput.trim(),
    });
    setEditing(false);
  };

  const handleClear = async () => {
    await updateActiveThreadProject({
      projectDir: '',
      gitBranch: '',
      worktreePath: '',
    });
    setEditing(false);
  };

  return (
    <div className="mb-1.5 flex flex-col gap-1.5 text-[11px] text-[var(--dcc-muted)]">
      <div className="flex flex-wrap items-center gap-1.5 px-1">
        <span className="inline-flex items-center gap-1 rounded-md border border-[var(--dcc-divider)] bg-[var(--dcc-pane)] px-2 py-0.5 text-[10.5px] text-[var(--dcc-secondary)]">
          <Laptop size={11} />
          <span>{t('projectBar.thisComputer', 'This Computer')}</span>
        </span>

        <button
          type="button"
          onClick={openEditor}
          title={currentProjectDir || t('projectBar.selectProject', 'Set project folder')}
          className="inline-flex max-w-[240px] items-center gap-1 truncate rounded-md border border-[var(--dcc-divider)] bg-[var(--dcc-pane)] px-2 py-0.5 text-[10.5px] text-[var(--dcc-secondary)] transition-colors hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
        >
          <Folder size={11} className="shrink-0" />
          <span className="truncate">
            {currentProjectDir
              ? shortFolderName(currentProjectDir)
              : t('projectBar.selectProject', 'Set project folder')}
          </span>
        </button>

        {currentBranch ? (
          <button
            type="button"
            onClick={openEditor}
            title={currentWorktree ? `Worktree: ${currentWorktree}` : currentBranch}
            className="inline-flex max-w-[180px] items-center gap-1 truncate rounded-md border border-[var(--dcc-divider)] bg-[var(--dcc-pane)] px-2 py-0.5 font-mono-tabular text-[10.5px] text-[var(--dcc-secondary)] transition-colors hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
          >
            <GitBranch size={11} className="shrink-0" />
            <span className="truncate">{currentBranch}</span>
          </button>
        ) : null}

        {currentWorktree ? (
          <span className="hidden max-w-[140px] truncate rounded-md border border-[var(--dcc-divider)]/80 bg-[var(--dcc-canvas)] px-1.5 py-0.5 text-[10px] text-[var(--dcc-muted)] sm:inline">
            worktree: {shortFolderName(currentWorktree)}
          </span>
        ) : null}

        <button
          type="button"
          onClick={() => setImportModalOpen(true)}
          title={t('importer.openTooltip', 'Import sessions & memories from Codex, Claude Code, or Antigravity')}
          className="ml-auto inline-flex items-center gap-1 rounded-md border border-[var(--dcc-divider)] bg-[var(--dcc-pane)] px-2 py-0.5 text-[10.5px] text-[var(--dcc-secondary)] transition-colors hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
        >
          <Download size={11} />
          <span>{t('importer.buttonLabel', 'Import')}</span>
        </button>
      </div>

      {editing && (
        <div className="rounded-[12px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] p-2.5 text-[11px]">
          <div className="grid gap-2 sm:grid-cols-3">
            <label className="flex flex-col gap-1 sm:col-span-2">
              <span className="text-[10px] text-[var(--dcc-muted)]">
                {t('projectBar.projectDirLabel', 'Project directory')}
              </span>
              <input
                type="text"
                value={dirInput}
                onChange={(e) => setDirInput(e.target.value)}
                placeholder="/path/to/project"
                className="rounded-md border border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] px-2 py-1 text-[11px] text-[var(--dcc-text)] outline-none focus:border-[var(--dcc-border-strong)]"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[10px] text-[var(--dcc-muted)]">
                {t('projectBar.branchLabel', 'Git branch')}
              </span>
              <input
                type="text"
                value={branchInput}
                onChange={(e) => setBranchInput(e.target.value)}
                placeholder="main"
                className="rounded-md border border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] px-2 py-1 text-[11px] text-[var(--dcc-text)] outline-none focus:border-[var(--dcc-border-strong)]"
              />
            </label>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={worktreeInput}
              onChange={(e) => setWorktreeInput(e.target.value)}
              placeholder={t('projectBar.worktreePlaceholder', 'Optional worktree path')}
              className="min-w-[180px] flex-1 rounded-md border border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] px-2 py-1 text-[11px] text-[var(--dcc-text)] outline-none focus:border-[var(--dcc-border-strong)]"
            />
            <div className="flex items-center gap-1">
              {currentProjectDir ? (
                <button
                  type="button"
                  onClick={() => void handleClear()}
                  className="rounded-md border border-[var(--dcc-divider)] px-2 py-1 text-[10.5px] text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
                >
                  {t('projectBar.clear', 'Clear')}
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => setEditing(false)}
                className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-[var(--dcc-divider)] text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
              >
                <X size={12} />
              </button>
              <button
                type="button"
                onClick={() => void handleSave()}
                className="inline-flex items-center gap-1 rounded-md border border-[var(--dcc-border-strong)] bg-[var(--dcc-hover)] px-2.5 py-1 text-[10.5px] font-medium text-[var(--dcc-text)] hover:opacity-90"
              >
                <Check size={11} />
                <span>{t('projectBar.apply', 'Apply')}</span>
              </button>
            </div>
          </div>
          {recentProjects.length > 0 && (
            <div className="mt-2 flex flex-wrap items-center gap-1 border-t border-[var(--dcc-divider)]/60 pt-1.5">
              <span className="text-[10px] text-[var(--dcc-muted)]">
                {t('projectBar.recent', 'Recent')}:
              </span>
              {recentProjects.map((proj) => (
                <button
                  key={proj}
                  type="button"
                  onClick={() => setDirInput(proj)}
                  className="rounded border border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] px-1.5 py-0.5 text-[10px] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
                >
                  {shortFolderName(proj)}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
