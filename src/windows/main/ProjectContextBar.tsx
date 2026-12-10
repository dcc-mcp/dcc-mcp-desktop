import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Check,
  ChevronDown,
  Download,
  Folder,
  FolderOpen,
  GitBranch,
  Laptop,
  X,
} from 'lucide-react';
import {
  inspectGitProjectNative,
  isTauriRuntime,
  pickProjectFolderNative,
  type GitProjectInfoNative,
} from '../../api/workbenchCommands';
import { useOverlayOcclusion } from '../../lib/useOverlayOcclusion';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';

/** Strip Windows verbatim `\\?\` prefix for clean display & storage. */
export function cleanProjectPath(raw?: string | null): string {
  if (!raw) return '';
  const trimmed = raw.trim();
  if (trimmed.startsWith('\\\\?\\UNC\\')) {
    return `\\\\${trimmed.slice(8)}`;
  }
  if (trimmed.startsWith('\\\\?\\')) {
    return trimmed.slice(4);
  }
  return trimmed;
}

function shortFolderName(path: string): string {
  const normalized = cleanProjectPath(path).replace(/[\\/]+$/, '');
  const parts = normalized.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || normalized;
}

/**
 * Codex / Antigravity-style Workspace & Git Context strip docked above the composer.
 * - `This Computer` host pill
 * - `📁 <project>` popover: pick from recent projects, open native OS folder picker, or paste a path
 * - `⎇ <branch>` popover: automatically inspects local Git branches & worktrees for the chosen folder
 * - `Import` button: read-only Codex / Claude Code / Antigravity session & memory importer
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

  const currentProjectDir = cleanProjectPath(activeThread?.projectDir ?? draftProjectDir);
  const currentBranch = (activeThread?.gitBranch ?? draftGitBranch ?? '').trim();
  const currentWorktree = cleanProjectPath(activeThread?.worktreePath ?? draftWorktreePath);

  const recentProjects = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    for (const th of threads) {
      const cleaned = cleanProjectPath(th.projectDir);
      if (cleaned && !seen.has(cleaned.toLowerCase())) {
        seen.add(cleaned.toLowerCase());
        list.push(cleaned);
      }
    }
    return list.slice(0, 8);
  }, [threads]);

  const [projectMenuOpen, setProjectMenuOpen] = useState(false);
  const [branchMenuOpen, setBranchMenuOpen] = useState(false);
  const [manualPath, setManualPath] = useState('');
  const [gitInfo, setGitInfo] = useState<GitProjectInfoNative | null>(null);
  const barRef = useRef<HTMLDivElement | null>(null);

  useOverlayOcclusion(projectMenuOpen || branchMenuOpen);

  // Close popovers on outside click.
  useEffect(() => {
    if (!projectMenuOpen && !branchMenuOpen) return undefined;
    const onPointerDown = (ev: MouseEvent) => {
      if (barRef.current && !barRef.current.contains(ev.target as Node)) {
        setProjectMenuOpen(false);
        setBranchMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    return () => window.removeEventListener('mousedown', onPointerDown);
  }, [projectMenuOpen, branchMenuOpen]);

  // Automatically inspect Git branch & worktrees whenever the project directory changes.
  useEffect(() => {
    if (!currentProjectDir) {
      setGitInfo(null);
      return;
    }
    let cancelled = false;
    void inspectGitProjectNative(currentProjectDir).then((info) => {
      if (cancelled || !info) return;
      setGitInfo(info);
      if (!currentBranch && info.branch) {
        void updateActiveThreadProject({
          projectDir: info.path,
          gitBranch: info.branch,
        });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [currentProjectDir]);

  const selectProjectDirectory = async (rawDir: string) => {
    const cleaned = cleanProjectPath(rawDir);
    setProjectMenuOpen(false);
    setManualPath('');
    if (!cleaned) {
      await updateActiveThreadProject({ projectDir: '', gitBranch: '', worktreePath: '' });
      setGitInfo(null);
      return;
    }
    const info = await inspectGitProjectNative(cleaned);
    setGitInfo(info);
    await updateActiveThreadProject({
      projectDir: info?.path || cleaned,
      gitBranch: info?.branch || '',
      worktreePath: '',
    });
  };

  const handleBrowseNativeFolder = async () => {
    const picked = await pickProjectFolderNative();
    if (picked) {
      await selectProjectDirectory(picked);
    }
  };

  return (
    <div ref={barRef} className="relative mb-1.5 flex items-center gap-1.5 px-1 text-[11px] text-[var(--dcc-muted)]">
      {/* Host pill */}
      <span className="inline-flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-[var(--dcc-card-border)] bg-[var(--dcc-pane)] px-2 text-[10.5px] text-[var(--dcc-secondary)]">
        <Laptop size={11} className="shrink-0" />
        <span>{t('projectBar.thisComputer', 'This Computer')}</span>
      </span>

      {/* Project Workspace Dropdown */}
      <div className="relative min-w-0">
        <button
          type="button"
          onClick={() => {
            setBranchMenuOpen(false);
            setProjectMenuOpen((v) => !v);
          }}
          title={currentProjectDir || t('projectBar.selectProject', 'Set project folder')}
          className={`inline-flex h-[24px] max-w-[240px] items-center gap-1.5 rounded-md border px-2 text-[10.5px] transition-colors ${
            projectMenuOpen || currentProjectDir
              ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] text-[var(--dcc-text)]'
              : 'border-[var(--dcc-card-border)] bg-[var(--dcc-pane)] text-[var(--dcc-secondary)] hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]'
          }`}
        >
          <Folder size={11} className="shrink-0 text-[var(--dcc-secondary)]" />
          <span className="min-w-0 truncate font-medium">
            {currentProjectDir
              ? shortFolderName(currentProjectDir)
              : t('projectBar.selectProject', 'Select workspace')}
          </span>
          <ChevronDown size={10.5} className="shrink-0 opacity-65" />
        </button>

        {projectMenuOpen && (
          <div
            className="absolute bottom-[30px] left-0 z-40 w-[300px] rounded-[13px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-popover)] p-2 text-[11.5px] text-[var(--dcc-text)]"
            style={{ boxShadow: 'var(--dcc-shadow-pop)' }}
          >
            <div className="mb-1.5 flex items-center justify-between px-1.5">
              <span className="text-[10px] font-medium uppercase tracking-wide text-[var(--dcc-muted)]">
                {t('projectBar.projectDirLabel', 'Workspace')}
              </span>
              {currentProjectDir && (
                <button
                  type="button"
                  onClick={() => void selectProjectDirectory('')}
                  className="inline-flex items-center gap-0.5 text-[10.5px] text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]"
                >
                  <X size={10.5} />
                  <span>{t('projectBar.clear', 'Clear')}</span>
                </button>
              )}
            </div>

            {isTauriRuntime() && (
              <button
                type="button"
                onClick={() => void handleBrowseNativeFolder()}
                className="mb-1.5 flex w-full items-center gap-2 whitespace-nowrap rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 py-1.5 text-left text-[11.5px] font-medium text-[var(--dcc-text)] transition-colors hover:border-[var(--dcc-border-strong)] hover:bg-[var(--dcc-hover)]"
              >
                <FolderOpen size={13} className="shrink-0 text-[var(--dcc-secondary)]" />
                <span>{t('projectBar.selectProject', 'Open local folder…')}</span>
              </button>
            )}

            {recentProjects.length > 0 && (
              <div className="max-h-[168px] space-y-0.5 overflow-y-auto py-0.5">
                <div className="px-1.5 py-0.5 text-[10px] text-[var(--dcc-muted)]">
                  {t('projectBar.recent', 'Recent')}
                </div>
                {recentProjects.map((proj) => {
                  const selected = proj.toLowerCase() === currentProjectDir.toLowerCase();
                  return (
                    <button
                      key={proj}
                      type="button"
                      onClick={() => void selectProjectDirectory(proj)}
                      className={`flex w-full items-center justify-between gap-2 rounded-[8px] px-2 py-1.5 text-left transition-colors ${
                        selected
                          ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                          : 'text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[11.5px]">{shortFolderName(proj)}</div>
                        <div className="truncate font-mono-tabular text-[9.5px] text-[var(--dcc-muted)]">
                          {proj}
                        </div>
                      </div>
                      {selected && <Check size={12} className="shrink-0 text-[#22c55e]" />}
                    </button>
                  );
                })}
              </div>
            )}

            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (manualPath.trim()) {
                  void selectProjectDirectory(manualPath);
                }
              }}
              className="mt-1.5 flex items-center gap-1 border-t border-[var(--dcc-divider)] pt-1.5"
            >
              <input
                type="text"
                value={manualPath}
                onChange={(e) => setManualPath(e.target.value)}
                placeholder="Paste folder path..."
                className="min-w-0 flex-1 rounded-md border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2 py-1 font-mono-tabular text-[10.5px] text-[var(--dcc-text)] outline-none focus:border-[var(--dcc-focus-border)]"
              />
              <button
                type="submit"
                disabled={!manualPath.trim()}
                className="inline-flex h-[24px] shrink-0 items-center whitespace-nowrap rounded-md border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] px-2 text-[10.5px] font-medium text-[var(--dcc-text)] hover:bg-[var(--dcc-hover)] disabled:opacity-40"
              >
                {t('projectBar.apply', 'Apply')}
              </button>
            </form>
          </div>
        )}
      </div>

      {/* Git Branch & Worktree Selector Pill (auto-populated from Git repo) */}
      {(currentBranch || (gitInfo && gitInfo.isGit)) && (
        <div className="relative min-w-0">
          <button
            type="button"
            onClick={() => {
              setProjectMenuOpen(false);
              setBranchMenuOpen((v) => !v);
            }}
            title={currentWorktree ? `Worktree: ${currentWorktree}` : currentBranch}
            className={`inline-flex h-[24px] max-w-[190px] items-center gap-1 rounded-md border px-2 font-mono-tabular text-[10.5px] transition-colors ${
              branchMenuOpen
                ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] text-[var(--dcc-text)]'
                : 'border-[var(--dcc-card-border)] bg-[var(--dcc-pane)] text-[var(--dcc-secondary)] hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]'
            }`}
          >
            <GitBranch size={11} className="shrink-0" />
            <span className="min-w-0 truncate">{currentBranch || gitInfo?.branch || 'HEAD'}</span>
            {currentWorktree && (
              <span className="hidden rounded bg-[var(--dcc-active)] px-1 text-[9px] text-[var(--dcc-muted)] sm:inline">
                wt
              </span>
            )}
            <ChevronDown size={10} className="shrink-0 opacity-65" />
          </button>

          {branchMenuOpen && (
            <div
              className="absolute bottom-[30px] left-0 z-40 w-[264px] rounded-[13px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-popover)] p-2 text-[11.5px] text-[var(--dcc-text)]"
              style={{ boxShadow: 'var(--dcc-shadow-pop)' }}
            >
              {gitInfo && gitInfo.worktrees.length > 0 && (
                <div className="mb-1.5 space-y-0.5">
                  <div className="px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-[var(--dcc-muted)]">
                    Worktrees
                  </div>
                  <div className="max-h-[120px] space-y-0.5 overflow-y-auto">
                    {gitInfo.worktrees.map((wt) => {
                      const active =
                        cleanProjectPath(wt.path).toLowerCase() ===
                        (currentWorktree || currentProjectDir).toLowerCase();
                      return (
                        <button
                          key={wt.path}
                          type="button"
                          onClick={() => {
                            setBranchMenuOpen(false);
                            void updateActiveThreadProject({
                              projectDir: currentProjectDir,
                              gitBranch: wt.branch || currentBranch,
                              worktreePath: cleanProjectPath(wt.path),
                            });
                          }}
                          className={`flex w-full items-center justify-between gap-2 rounded-[8px] px-2 py-1.5 text-left transition-colors ${
                            active
                              ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                              : 'text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
                          }`}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="truncate font-mono-tabular text-[11px]">
                              {wt.branch || shortFolderName(wt.path)}
                            </div>
                            <div className="truncate text-[9.5px] text-[var(--dcc-muted)]">
                              {shortFolderName(wt.path)}
                            </div>
                          </div>
                          {active && <Check size={11.5} className="shrink-0 text-[#22c55e]" />}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {gitInfo && gitInfo.branches.length > 0 && (
                <div className="space-y-0.5 border-t border-[var(--dcc-divider)] pt-1.5">
                  <div className="px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-[var(--dcc-muted)]">
                    {t('projectBar.branchLabel', 'Branches')}
                  </div>
                  <div className="max-h-[120px] space-y-0.5 overflow-y-auto">
                    {gitInfo.branches.slice(0, 15).map((br) => {
                      const selected = br === currentBranch;
                      return (
                        <button
                          key={br}
                          type="button"
                          onClick={() => {
                            setBranchMenuOpen(false);
                            void updateActiveThreadProject({
                              projectDir: currentProjectDir,
                              gitBranch: br,
                            });
                          }}
                          className={`flex w-full items-center justify-between gap-2 rounded-[8px] px-2 py-1 text-left font-mono-tabular text-[11px] transition-colors ${
                            selected
                              ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                              : 'text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
                          }`}
                        >
                          <span className="truncate">{br}</span>
                          {selected && <Check size={11.5} className="shrink-0 text-[#22c55e]" />}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Read-only Ecosystem Importer Button */}
      <button
        type="button"
        onClick={() => setImportModalOpen(true)}
        title={t('importer.openTooltip', 'Import sessions & memories from Codex, Claude Code, or Antigravity')}
        className="ml-auto inline-flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-[var(--dcc-card-border)] bg-[var(--dcc-pane)] px-2 text-[10.5px] text-[var(--dcc-secondary)] transition-colors hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
      >
        <Download size={11} className="shrink-0" />
        <span>{t('importer.buttonLabel', 'Import')}</span>
      </button>
    </div>
  );
}
