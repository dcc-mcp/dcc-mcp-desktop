import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ArrowRight,
  Check,
  ChevronDown,
  ChevronRight,
  Cloud,
  Download,
  Folder,
  FolderOpen,
  GitBranch,
  Laptop,
  Search,
  Server,
  X,
} from 'lucide-react';
import {
  inspectGitProjectNative,
  isTauriRuntime,
  pickProjectFolderNative,
  type GitProjectInfoNative,
} from '../../api/workbenchCommands';
import { resolveCueMeshOrigin } from '../../platform/platformAdapter';
import { loopbackAwareFetch } from '../../api/tauriLoopbackFetch';
import { useOverlayOcclusion } from '../../lib/useOverlayOcclusion';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';

export interface WorkLocationTarget {
  id: string;
  kind: 'local' | 'cloud' | 'remote';
  label: string;
  subtitle?: string;
  online?: boolean;
}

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
 * Refined Codex / Antigravity-style Workspace & Git Context strip docked above the composer.
 * Uses borderless ghost triggers that stay quiet until hovered or bound to a workspace.
 */
export function ProjectContextBar({
  mode = 'full',
  explicitlyExpanded = false,
  onRequestExpand,
  onDismiss,
}: {
  mode?: 'full' | 'bound-pill';
  explicitlyExpanded?: boolean;
  onRequestExpand?: () => void;
  onDismiss?: () => void;
} = {}) {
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

  const [locationMenuOpen, setLocationMenuOpen] = useState(false);
  const [locationQuery, setLocationQuery] = useState('');
  const [remotePeers, setRemotePeers] = useState<WorkLocationTarget[]>([]);
  const [cloudSubtitle, setCloudSubtitle] = useState<string | null>(null);
  const [cloudOnline, setCloudOnline] = useState(false);
  const [activeLocationId, setActiveLocationId] = useState<string>('local');
  const [projectMenuOpen, setProjectMenuOpen] = useState(false);
  const [branchMenuOpen, setBranchMenuOpen] = useState(false);
  const [manualPath, setManualPath] = useState('');
  const [gitInfo, setGitInfo] = useState<GitProjectInfoNative | null>(null);
  const barRef = useRef<HTMLDivElement | null>(null);

  useOverlayOcclusion(locationMenuOpen || projectMenuOpen || branchMenuOpen);

  const workLocations = useMemo<WorkLocationTarget[]>(
    () => [
      {
        id: 'local',
        kind: 'local',
        label: t('projectBar.thisComputer', 'This Computer'),
        online: true,
      },
      {
        id: 'cloud',
        kind: 'cloud',
        label: t('projectBar.cloud', 'Cloud'),
        subtitle: cloudSubtitle || t('projectBar.defaultEnv', 'Default environment'),
        online: cloudOnline,
      },
      ...remotePeers,
    ],
    [t, cloudSubtitle, cloudOnline, remotePeers],
  );

  // Discover remote federated / relay compute hosts from CueMesh when opening Work Location menu.
  useEffect(() => {
    if (!locationMenuOpen) return;
    let cancelled = false;
    const origin = resolveCueMeshOrigin();
    void loopbackAwareFetch(`${origin}/api/v1/relay/status`)
      .then((res) => (res.ok ? res.json() : null))
      .then(
        (
          data: {
            peers?: Array<{ node_id?: string; label?: string; online?: boolean }>;
            cloud_url?: string;
          } | null,
        ) => {
          if (cancelled || !data) return;
          setCloudSubtitle(data.cloud_url ? data.cloud_url.replace(/^https?:\/\//, '') : null);
          setCloudOnline(Boolean(data.cloud_url));
          const peers: WorkLocationTarget[] = [];
          if (Array.isArray(data.peers)) {
            for (const peer of data.peers) {
              const id = peer.node_id || peer.label;
              if (!id) continue;
              peers.push({
                id: `remote:${id}`,
                kind: 'remote',
                label: peer.label || id,
                subtitle: peer.node_id,
                online: peer.online !== false,
              });
            }
          }
          setRemotePeers(peers);
        },
      )
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [locationMenuOpen]);

  const activeLocation = useMemo(
    () => workLocations.find((loc) => loc.id === activeLocationId) ?? workLocations[0],
    [workLocations, activeLocationId],
  );

  const filteredLocations = useMemo(() => {
    const q = locationQuery.trim().toLowerCase();
    if (!q) return workLocations;
    return workLocations.filter(
      (loc) =>
        loc.label.toLowerCase().includes(q) ||
        (loc.subtitle || '').toLowerCase().includes(q),
    );
  }, [workLocations, locationQuery]);

  const filteredRecentProjects = useMemo(() => {
    const q = manualPath.trim().toLowerCase();
    if (!q) return recentProjects;
    return recentProjects.filter((p) => p.toLowerCase().includes(q));
  }, [recentProjects, manualPath]);

  // Close popovers on outside click.
  useEffect(() => {
    if (!locationMenuOpen && !projectMenuOpen && !branchMenuOpen) return undefined;
    const onPointerDown = (ev: MouseEvent) => {
      if (barRef.current && !barRef.current.contains(ev.target as Node)) {
        setLocationMenuOpen(false);
        setProjectMenuOpen(false);
        setBranchMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    return () => window.removeEventListener('mousedown', onPointerDown);
  }, [locationMenuOpen, projectMenuOpen, branchMenuOpen]);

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

  if (mode === 'bound-pill' && currentProjectDir) {
    return (
      <div
        ref={barRef}
        data-testid="personal-bound-workspace-pill"
        className="mb-1.5 flex items-center gap-1.5 px-1 text-[11px] text-[var(--dcc-muted)]"
      >
        <button
          type="button"
          onClick={() => onRequestExpand?.()}
          title={`${currentProjectDir} · 点击展开工作区与分支切换`}
          className="inline-flex h-[24px] max-w-[260px] items-center gap-1.5 rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 text-[11px] text-[var(--dcc-secondary)] transition-colors hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
        >
          <FolderOpen size={11.5} className="shrink-0 text-[var(--dcc-link)]" />
          <span className="truncate font-medium">{shortFolderName(currentProjectDir)}</span>
          {currentBranch && (
            <span className="inline-flex shrink-0 items-center gap-0.5 font-mono-tabular text-[10px] text-[var(--dcc-muted)]">
              <GitBranch size={10} />
              <span>{currentBranch}</span>
            </span>
          )}
        </button>
        <button
          type="button"
          onClick={() => void selectProjectDirectory('')}
          aria-label="解绑当前代码项目目录"
          title="解绑代码目录，回到纯净个人助理对话"
          className="grid h-[20px] w-[20px] shrink-0 place-items-center rounded-full text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
        >
          <X size={11} />
        </button>
      </div>
    );
  }

  return (
    <div
      ref={barRef}
      data-testid="project-context-bar"
      data-explicit-open={explicitlyExpanded || undefined}
      className="relative mb-1.5 flex items-center gap-0.5 px-1 text-[11.5px] text-[var(--dcc-muted)]"
    >
      {/* Work Location Switcher (`This Computer` / `Cloud` / `Remote Hosts`) */}
      <div className="relative shrink-0">
        <button
          type="button"
          onClick={() => {
            setProjectMenuOpen(false);
            setBranchMenuOpen(false);
            setLocationMenuOpen((v) => !v);
          }}
          className={`inline-flex h-[24px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2 text-[11px] transition-colors ${
            locationMenuOpen
              ? 'bg-[var(--dcc-active)] text-[var(--dcc-text)]'
              : 'text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
          }`}
        >
          {activeLocation.kind === 'cloud' ? (
            <Cloud size={12} className="shrink-0" />
          ) : activeLocation.kind === 'remote' ? (
            <span className="relative inline-flex shrink-0">
              <Server size={12} />
              <span
                className={`absolute -bottom-0.5 -right-0.5 h-1.5 w-1.5 rounded-full ${
                  activeLocation.online ? 'bg-[#22c55e]' : 'bg-[var(--dcc-muted)]'
                }`}
              />
            </span>
          ) : (
            <Laptop size={12} className="shrink-0 opacity-80" />
          )}
          <span>{activeLocation.label}</span>
        </button>

        {locationMenuOpen && (
          <div
            className="absolute bottom-[30px] left-0 z-40 w-[244px] rounded-[12px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-popover)] p-1.5 text-[11.5px] text-[var(--dcc-text)]"
            style={{ boxShadow: 'var(--dcc-shadow-pop)' }}
          >
            <div className="relative mb-1">
              <Search
                size={11.5}
                className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--dcc-muted)]"
              />
              <input
                type="text"
                value={locationQuery}
                onChange={(e) => setLocationQuery(e.target.value)}
                placeholder={t('projectBar.locationPlaceholder', 'Filter locations…')}
                className="h-[28px] w-full rounded-[8px] bg-[var(--dcc-canvas)] pl-7 pr-2 text-[11.5px] text-[var(--dcc-text)] outline-none placeholder:text-[var(--dcc-muted)] focus:ring-1 focus:ring-[var(--dcc-focus-border)]"
              />
            </div>
            <div className="space-y-0.5">
              {filteredLocations.map((loc) => {
                const selected = loc.id === activeLocation.id;
                return (
                  <button
                    key={loc.id}
                    type="button"
                    onClick={() => {
                      setActiveLocationId(loc.id);
                      setLocationMenuOpen(false);
                    }}
                    className={`flex w-full items-center justify-between gap-2 rounded-[8px] px-2 py-1.5 text-left transition-colors ${
                      selected
                        ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                        : 'text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
                    }`}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      {loc.kind === 'cloud' ? (
                        <Cloud size={12.5} className="shrink-0 text-[var(--dcc-muted)]" />
                      ) : loc.kind === 'remote' ? (
                        <Server size={12.5} className="shrink-0 text-[var(--dcc-muted)]" />
                      ) : (
                        <Laptop size={12.5} className="shrink-0 text-[var(--dcc-muted)]" />
                      )}
                      <span className="truncate">{loc.label}</span>
                      {loc.subtitle && (
                        <span className="truncate text-[10px] text-[var(--dcc-muted)]">
                          {loc.subtitle}
                        </span>
                      )}
                    </span>
                    {selected ? (
                      <Check size={12} className="shrink-0 text-[#22c55e]" />
                    ) : loc.kind !== 'local' ? (
                      <ChevronRight size={11.5} className="shrink-0 text-[var(--dcc-muted)]" />
                    ) : null}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Project Workspace Dropdown */}
      <div className="relative min-w-0 max-w-[180px] shrink">
        <button
          type="button"
          onClick={() => {
            setLocationMenuOpen(false);
            setBranchMenuOpen(false);
            setProjectMenuOpen((v) => !v);
          }}
          title={currentProjectDir || t('projectBar.selectProject', 'Select workspace')}
          className={`flex h-[24px] max-w-full min-w-0 items-center gap-1.5 overflow-hidden rounded-md px-2 text-[11px] transition-colors ${
            projectMenuOpen
              ? 'bg-[var(--dcc-active)] text-[var(--dcc-text)]'
              : currentProjectDir
                ? 'text-[var(--dcc-text)] hover:bg-[var(--dcc-hover)]'
                : 'text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
          }`}
        >
          <Folder size={12} className="shrink-0 opacity-80" />
          <span className="min-w-0 truncate font-medium">
            {currentProjectDir
              ? shortFolderName(currentProjectDir)
              : t('projectBar.selectProject', 'Select workspace')}
          </span>
          <ChevronDown size={10.5} className="shrink-0 opacity-55" />
        </button>

        {projectMenuOpen && (
          <div
            className="absolute bottom-[30px] left-0 z-40 w-[300px] rounded-[12px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-popover)] p-1.5 text-[11.5px] text-[var(--dcc-text)]"
            style={{ boxShadow: 'var(--dcc-shadow-pop)' }}
          >
            {/* Unified search / paste-path input at top (no nested bordered chrome) */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (manualPath.trim()) {
                  void selectProjectDirectory(manualPath);
                }
              }}
              className="relative mb-1 flex min-w-0 items-center gap-1"
            >
              <Search
                size={12}
                className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--dcc-muted)]"
              />
              <input
                type="text"
                autoFocus
                value={manualPath}
                onChange={(e) => setManualPath(e.target.value)}
                placeholder={t(
                  'projectBar.pathPlaceholder',
                  'Search or paste folder path…',
                )}
                className="h-[29px] min-w-0 flex-1 rounded-[8px] bg-[var(--dcc-canvas)] pl-7 pr-2 text-[11.5px] text-[var(--dcc-text)] outline-none placeholder:text-[var(--dcc-muted)] focus:ring-1 focus:ring-[var(--dcc-focus-border)]"
              />
              {manualPath.trim() && (
                <button
                  type="submit"
                  title={t('projectBar.apply', 'Apply')}
                  aria-label={t('projectBar.apply', 'Apply')}
                  className="grid h-[29px] w-[29px] shrink-0 place-items-center rounded-[6px] bg-[var(--dcc-active)] text-[var(--dcc-text)] hover:bg-[var(--dcc-hover)]"
                >
                  <ArrowRight size={11.5} />
                </button>
              )}
            </form>

            {isTauriRuntime() && (
              <button
                type="button"
                onClick={() => void handleBrowseNativeFolder()}
                className="flex w-full items-center gap-2 whitespace-nowrap rounded-[8px] px-2 py-1.5 text-left text-[11.5px] font-medium text-[var(--dcc-text)] transition-colors hover:bg-[var(--dcc-hover)]"
              >
                <FolderOpen size={13} className="shrink-0 text-[var(--dcc-secondary)]" />
                <span>{t('projectBar.selectProject', 'Choose local folder…')}</span>
              </button>
            )}

            {filteredRecentProjects.length > 0 && (
              <div className="mt-1 border-t border-[var(--dcc-divider)] pt-1">
                <div className="flex items-center justify-between px-2 py-0.5 text-[10px] font-medium text-[var(--dcc-muted)]">
                  <span>{t('projectBar.recent', 'Recent')}</span>
                  {currentProjectDir && (
                    <button
                      type="button"
                      onClick={() => void selectProjectDirectory('')}
                      className="inline-flex items-center gap-0.5 text-[10px] text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]"
                    >
                      <X size={10} />
                      <span>{t('projectBar.clear', 'Clear')}</span>
                    </button>
                  )}
                </div>
                <div className="max-h-[172px] space-y-0.5 overflow-y-auto pt-0.5">
                  {filteredRecentProjects.map((proj) => {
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
                        <div className="flex min-w-0 flex-1 items-center gap-2">
                          <Folder size={12} className="shrink-0 opacity-65" />
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-[11.5px] text-[var(--dcc-text)]">
                              {shortFolderName(proj)}
                            </div>
                            <div className="truncate font-mono-tabular text-[9.5px] text-[var(--dcc-muted)]">
                              {proj}
                            </div>
                          </div>
                        </div>
                        {selected && <Check size={12} className="shrink-0 text-[#22c55e]" />}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Git Branch & Worktree Selector Pill (auto-populated from Git repo) */}
      {(currentBranch || (gitInfo && gitInfo.isGit)) && (
        <div className="relative min-w-0 max-w-[155px] shrink">
          <button
            type="button"
            onClick={() => {
              setLocationMenuOpen(false);
              setProjectMenuOpen(false);
              setBranchMenuOpen((v) => !v);
            }}
            title={currentWorktree ? `Worktree: ${currentWorktree}` : currentBranch}
            className={`flex h-[24px] max-w-full min-w-0 items-center gap-1 overflow-hidden rounded-md px-2 font-mono-tabular text-[11px] transition-colors ${
              branchMenuOpen
                ? 'bg-[var(--dcc-active)] text-[var(--dcc-text)]'
                : 'text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
            }`}
          >
            <GitBranch size={11.5} className="shrink-0 opacity-80" />
            <span className="min-w-0 truncate">{currentBranch || gitInfo?.branch || 'HEAD'}</span>
            {currentWorktree && (
              <span className="hidden rounded bg-[var(--dcc-active)] px-1 text-[9px] text-[var(--dcc-muted)] sm:inline">
                wt
              </span>
            )}
            <ChevronDown size={10} className="shrink-0 opacity-55" />
          </button>

          {branchMenuOpen && (
            <div
              className="absolute bottom-[30px] left-0 z-40 w-[264px] rounded-[12px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-popover)] p-1.5 text-[11.5px] text-[var(--dcc-text)]"
              style={{ boxShadow: 'var(--dcc-shadow-pop)' }}
            >
              {gitInfo && gitInfo.worktrees.length > 0 && (
                <div className="mb-1 space-y-0.5">
                  <div className="px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide text-[var(--dcc-muted)]">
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
                <div className="space-y-0.5 border-t border-[var(--dcc-divider)] pt-1">
                  <div className="px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide text-[var(--dcc-muted)]">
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

      {/* Read-only Ecosystem Importer Ghost Action */}
      <button
        type="button"
        onClick={() => setImportModalOpen(true)}
        title={t(
          'importer.openTooltip',
          'Import sessions & memories from Codex, Claude Code, or Antigravity',
        )}
        className="ml-auto inline-flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2 text-[11px] text-[var(--dcc-muted)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
      >
        <Download size={11.5} className="shrink-0 opacity-80" />
        <span>{t('importer.buttonLabel', 'Import')}</span>
      </button>
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          aria-label="收起代码工作区条"
          title="收起代码工作区条"
          className="grid h-[22px] w-[22px] shrink-0 place-items-center rounded-md text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
        >
          <X size={11.5} />
        </button>
      )}
    </div>
  );
}
