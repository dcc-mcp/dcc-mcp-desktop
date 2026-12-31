import {
  useEffect, useId, useLayoutEffect, useMemo, useRef, useState,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import { useShallow } from 'zustand/react/shallow';
import { DownloadsIcon, MoreIcon, TimelineBranchIcon } from '@auroraview/icons/ui';
import { RemoteDisplayGlyph } from '../../components/ui/choiceIcons';
import {
  ArrowRight, Check, ChevronDown, Cloud, FolderOpen,
  Laptop, Search, Server, Settings2, X,
} from 'lucide-react';
import { cuemeshClient } from '../../api/cuemeshClient';
import {
  inspectGitProjectNative, isTauriRuntime, pickProjectFolderNative, type GitProjectInfoNative,
} from '../../api/workbenchCommands';
import { resolveCueMeshOrigin } from '../../platform/platformAdapter';
import { requiresLinkedInput, useLinkedInput } from '../../platform/linkedInput.js';
import { loopbackAwareFetch } from '../../api/tauriLoopbackFetch';
import { AnchoredPopover } from '../../components/ui/AnchoredPopover';
import { useOverlayOcclusion } from '../../lib/useOverlayOcclusion';
import { captureDraftGuard, useWorkbenchStore, type WorkbenchState } from '../../stores/useWorkbenchStore';
import { OutputRegistrationToggle } from './projects/OutputRegistrationToggle';
import {
  FocusPickerOptions, FocusProjectPicker, focusPickerTrigger, type FocusProjectPanelProps,
} from '../../vendor/conversation/FocusProjectPicker.js';
import '../../vendor/conversation/focus-project.css';
import './projectContextBar.css';

export interface WorkLocationTarget {
  id: string;
  kind: 'local' | 'cloud' | 'remote';
  label: string;
  subtitle?: string;
  online?: boolean;
}

export interface ProjectContextBarProps {
  mode?: 'full' | 'bound-pill';
  compactRow?: boolean;
  explicitlyExpanded?: boolean;
  onRequestExpand?: () => void;
  onDismiss?: () => void;
}

type Picker = 'location' | 'project' | 'branch';
type ProjectPatch = Parameters<WorkbenchState['updateActiveThreadProject']>[0];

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
  return parts[parts.length - 1] || cleanProjectPath(path);
}

// An existing thread owns the whole tuple. Missing fields must not come from a different draft.
function projectContext(state: WorkbenchState) {
  const thread = state.threads.find(item => item.id === state.activeThreadId);
  const draft = !state.activeThreadId;
  const dir = cleanProjectPath(draft ? state.draftProjectDir : thread?.projectDir);
  return {
    owner: JSON.stringify([state.activeThreadId, state.activeAgentId, thread?.agentId,
      thread?.cuemeshSessionId, thread?.isDraft, state.liveRosterRevision, cuemeshClient.getConnectionRevision()]),
    unavailable: !draft && !thread,
    dir,
    branch: dir ? (draft ? state.draftGitBranch : thread?.gitBranch)?.trim() || '' : '',
    worktree: dir ? cleanProjectPath(draft ? state.draftWorktreePath : thread?.worktreePath) : '',
  };
}

type Context = ReturnType<typeof projectContext>;

function stillCurrent(context: Context) {
  const now = projectContext(useWorkbenchStore.getState());
  return !now.unavailable && now.owner === context.owner && now.dir === context.dir &&
    now.branch === context.branch && now.worktree === context.worktree;
}

function pathKey(path: string) {
  const value = cleanProjectPath(path).replace(/\\/g, '/');
  const normalized = value.replace(/\/+$/, '') || value;
  return /^(?:[a-z]:|\/\/)/i.test(normalized) ? normalized.toLowerCase() : normalized;
}

function useProjectSelection(context: Context) {
  const { t } = useTranslation();
  const linked = requiresLinkedInput();
  const input = useLinkedInput();
  const [pending, setPending] = useState(false);
  const [browsing, setBrowsing] = useState(false);
  const request = useRef(0);
  // A native folder picker outlives its portal. AnchoredPopover covers the menus themselves.
  useOverlayOcclusion(browsing);
  useLayoutEffect(() => {
    setPending(false);
    setBrowsing(false);
    return () => { request.current++; };
  }, [context.dir, context.branch, context.worktree, input]);

  async function select(choice: ProjectPatch | string | null) {
    if (pending || !stillCurrent(context) || linked !== requiresLinkedInput()) return;
    const id = ++request.current;
    const ownsDraft = captureDraftGuard(useWorkbenchStore.getState());
    const current = () => id === request.current && stillCurrent(context) && ownsDraft(useWorkbenchStore.getState());
    setPending(true);
    try {
      if (choice === null) {
        setBrowsing(true);
        if (linked) {
          if (!input?.capabilities.folder) return;
          choice = await input.pickFolder();
        } else {
          choice = await pickProjectFolderNative();
        }
        if (!current() || !choice) return;
        setBrowsing(false);
      }
      let patch: ProjectPatch;
      if (typeof choice === 'string') {
        const dir = cleanProjectPath(choice);
        if ((!dir && choice) || pathKey(dir) === pathKey(context.dir)) return;
        const info = dir && !linked ? await inspectGitProjectNative(dir) : null;
        if (!current()) return;
        patch = {
          projectDir: cleanProjectPath(info?.path) || dir,
          gitBranch: info?.isGit ? info.branch?.trim() || '' : '',
          worktreePath: '',
        };
      } else {
        patch = choice;
      }
      await useWorkbenchStore.getState().updateActiveThreadProject(patch);
    } catch {
      if (current()) useWorkbenchStore.getState().showToast(t('projectBar.updateFailed', 'Couldn’t update the project. Try again.'));
    } finally {
      if (id === request.current) {
        setPending(false);
        setBrowsing(false);
      }
    }
  }

  return { pending, select, linked, folder: input?.capabilities.folder };
}

function useProjectGit(context: Context, compact: boolean, open: boolean) {
  const [info, setInfo] = useState<GitProjectInfoNative | null>();
  const inspect = !!context.dir && (!compact || open) && !requiresLinkedInput();
  useEffect(() => {
    setInfo(undefined);
    if (!inspect) return;
    const ownsDraft = captureDraftGuard(useWorkbenchStore.getState());
    let cancelled = false;
    void inspectGitProjectNative(context.dir).then(result => {
      if (cancelled) return;
      if (!stillCurrent(context) || !ownsDraft(useWorkbenchStore.getState())) return setInfo(null);
      setInfo(result);
      // Only the detailed editor may hydrate missing project metadata.
      if (!compact && !context.branch && !context.worktree && result?.isGit && result.branch) {
        void useWorkbenchStore.getState().updateActiveThreadProject({
          projectDir: cleanProjectPath(result.path) || context.dir, gitBranch: result.branch,
        });
      }
    }, () => { if (!cancelled) setInfo(null); });
    return () => { cancelled = true; };
  }, [inspect, compact, context]);
  return inspect ? info : null;
}

function LocationIcon({ kind, compact }: { kind: WorkLocationTarget['kind']; compact: boolean }) {
  const Icon = kind === 'cloud' ? Cloud : kind === 'remote' ? Server : compact ? RemoteDisplayGlyph : Laptop;
  return <Icon size={compact ? 16 : 13} aria-hidden />;
}

function LocationChoices({ active, onSelect }: {
  active: WorkLocationTarget;
  onSelect: (location: WorkLocationTarget) => void;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const [peers, setPeers] = useState<WorkLocationTarget[]>([]);
  const [cloud, setCloud] = useState<string>();
  // The picker only mounts on an explicit request. Discovery never changes the selection.
  useEffect(() => {
    let cancelled = false;
    const origin = resolveCueMeshOrigin();
    void loopbackAwareFetch(origin + '/api/v1/relay/status')
      .then(res => res.ok ? res.json() : null)
      .then((data: { cloud_url?: string; peers?: { node_id?: string; label?: string; online?: boolean }[] } | null) => {
        if (cancelled || !data) return;
        setCloud(data.cloud_url?.replace(/^https?:\/\//, ''));
        const found = new Map<string, WorkLocationTarget>();
        for (const peer of Array.isArray(data.peers) ? data.peers : []) {
          const id = peer.node_id || peer.label;
          if (id) found.set(id, {
            id: 'remote:' + id, kind: 'remote', label: peer.label || id,
            subtitle: peer.node_id, online: peer.online !== false,
          });
        }
        setPeers([...found.values()]);
      }).catch(() => undefined);
    return () => { cancelled = true; };
  }, []);

  const locations: WorkLocationTarget[] = [
    { id: 'local', kind: 'local', label: t('projectBar.thisComputer', 'This Computer'), online: true },
    { id: 'cloud', kind: 'cloud', label: t('projectBar.cloud', 'Cloud'),
      subtitle: cloud || t('projectBar.defaultEnv', 'Default environment'), online: !!cloud },
    ...peers,
  ];
  const filter = query.trim().toLowerCase();
  const matches = locations.filter(item =>
    [item.label, item.subtitle].some(value => value?.toLowerCase().includes(filter)));
  return <>
    <label className="dcc-context-search">
      <Search size={14} aria-hidden />
      <input value={query} onChange={event => setQuery(event.target.value)}
        aria-label={t('projectBar.locationLabel', 'Work location')}
        placeholder={t('projectBar.locationPlaceholder', 'Filter locations…')} />
    </label>
    {matches.map(item => (
      <button key={item.id} type="button" disabled={!item.online} aria-pressed={item.id === active.id}
        title={item.subtitle || item.label} onClick={() => onSelect(item)}>
        <LocationIcon kind={item.kind} compact />
        <span className="dcc-context-description">
          <span>{item.label}</span>
          {item.subtitle && item.subtitle !== item.label && <small>{item.subtitle}</small>}
        </span>
        {!item.online && <small>{t('projectBar.offline', 'Offline')}</small>}
        {item.id === active.id && <Check size={14} aria-hidden />}
      </button>
    ))}
    {!matches.length && <p role="status">{t('projectBar.noLocations', 'No matching locations')}</p>}
  </>;
}

function useRecentProjects(open: boolean) {
  const threads = useWorkbenchStore(state => open ? state.threads : undefined);
  return useMemo(() => {
    const paths = new Map<string, string>();
    for (const thread of threads ?? []) {
      if (thread.isDraft) continue;
      const path = cleanProjectPath(thread.projectDir);
      const key = pathKey(path);
      if (path && !paths.has(key)) paths.set(key, path);
      if (paths.size === 8) break;
    }
    return { paths, recent: Array.from(paths, ([id, path]) => ({ id, label: shortFolderName(path) })) };
  }, [threads]);
}

/** Only the Desktop workbench accepts a typed directory in addition to its known projects. */
function ProjectPathForm({ children, query, choose }: {
  children: ReactNode;
  query: string;
  choose: (path: string) => void;
}) {
  const { t } = useTranslation();
  const composing = useRef(false);
  return <form className="dcc-context-search"
    onCompositionStart={() => { composing.current = true; }}
    onCompositionEnd={() => { composing.current = false; }}
    onSubmit={event => {
      event.preventDefault();
      event.stopPropagation();
      if (!composing.current && query.trim()) choose(query);
    }}>
    {children}
    {query.trim() && <button type="submit" aria-label={t('projectBar.apply', 'Apply')}>
      <ArrowRight size={14} aria-hidden />
    </button>}
  </form>;
}

function BranchChoices({ context, info, onSelect }: {
  context: Context;
  info: GitProjectInfoNative | null | undefined;
  onSelect: (patch: ProjectPatch) => void;
}) {
  const { t } = useTranslation();
  const { dir, branch, worktree } = context;
  const trees = info?.isGit && Array.isArray(info.worktrees)
    ? info.worktrees.filter(item => cleanProjectPath(item?.path)) : [];
  const branches = info?.isGit && Array.isArray(info.branches)
    ? [...new Set(info.branches.filter(name => name?.trim()))] : [];
  return <>
    <div className="dcc-context-description dcc-context-current" title={worktree || dir}>
      {branch && <span>{branch}</span>}
      <small>{worktree || dir}</small>
    </div>
    {info === undefined ? <p role="status">{t('projectBar.loadingBranches', 'Loading branches…')}</p>
      : !trees.length && !branches.length && <p role="status">
        {t('projectBar.noBranches', 'No branches or worktrees available')}
      </p>}
    {trees.length > 0 && <p>{t('projectBar.worktrees', 'Worktrees')}</p>}
    {trees.map(item => {
      const path = cleanProjectPath(item.path);
      const selected = pathKey(path) === pathKey(worktree || dir);
      return <button type="button" key={path} title={path} aria-pressed={selected}
        onClick={() => onSelect({ projectDir: dir, gitBranch: item.branch?.trim() || '', worktreePath: path })}>
        <FolderOpen size={15} aria-hidden />
        <span className="dcc-context-description">
          <span>{item.branch || shortFolderName(path)}</span><small>{path}</small>
        </span>
        {selected && <Check size={14} aria-hidden />}
      </button>;
    })}
    {branches.length > 0 && <p>{t('projectBar.branchLabel', 'Git branch')}</p>}
    {branches.map(name => (
      <button type="button" key={name} title={name} aria-pressed={name === branch}
        onClick={() => onSelect({
          projectDir: dir, gitBranch: name, ...(worktree && name !== branch ? { worktreePath: '' } : {}),
        })}>
        <TimelineBranchIcon decorative size={15} />
        <span className="min-w-0 flex-1 truncate">{name}</span>
        {name === branch && <Check size={14} aria-hidden />}
      </button>
    ))}
  </>;
}

function PickerPanel({ id, label, anchor, close, last, children }: FocusProjectPanelProps) {
  return <AnchoredPopover open anchorRef={anchor} id={id} ariaLabel={label} role="dialog"
    side="top" align="start" offset={6} margin={12} fitAvailable estimatedWidth={312} estimatedHeight={356}
    onClose={() => close()} className="dcc-context-popover dcc-scroll-thin" dataTestId="project-context-popover">
    <FocusPickerOptions last={last} close={close}>{children}</FocusPickerOptions>
  </AnchoredPopover>;
}

export function ProjectContextBar(props: ProjectContextBarProps = {}) {
  const context = useWorkbenchStore(useShallow(projectContext));
  // Reset queries, location and pending native actions on owner changes, including draft materialization.
  return <ProjectControls key={context.owner} {...props} context={context} />;
}

function ProjectControls({
  context, mode = 'full', compactRow = false, explicitlyExpanded = false, onRequestExpand, onDismiss,
}: ProjectContextBarProps & { context: Context }) {
  const { t, i18n } = useTranslation();
  const [opened, setOpened] = useState<{ kind: Picker; context: Context; last: boolean } | null>(null);
  // An owner can rebind its project while a picker is waiting. Do not probe the replacement.
  const picker = opened?.context === context ? opened.kind : null;
  const [location, setLocation] = useState<WorkLocationTarget | null>(null);
  const anchor = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const { dir, branch, worktree } = context;
  const { select, pending, linked, folder } = useProjectSelection(context);
  const chinese = i18n?.language?.startsWith('zh');
  const info = useProjectGit(context, compactRow, picker === 'branch');
  const { paths, recent } = useRecentProjects(picker === 'project');
  const locked = context.unavailable || pending;
  const local = t('projectBar.thisComputer', 'This Computer');
  const active = location || { id: 'local', kind: 'local' as const, label: local };
  const locationName = active.kind === 'local' ? local : active.kind === 'cloud'
    ? t('projectBar.cloud', 'Cloud') : active.label;
  const projectName = dir ? shortFolderName(dir) : compactRow
    ? t('projectBar.chooseProject', 'Choose project') : t('projectBar.selectProject', 'Select workspace');
  const branchName = branch || (!compactRow && info?.isGit ? info.branch?.trim() : '');
  const worktreeLabel = t('projectBar.worktree', 'Worktree');
  const branchLabel = t('projectBar.branchLabel', 'Git branch');
  const branchTitle = [branchName, worktree && worktreeLabel + ' · ' + worktree].filter(Boolean).join(' · ');
  const showBranch = dir && (branchName || worktree || (!compactRow && info?.isGit));
  const labels = {
    location: t('projectBar.locationLabel', 'Work location'),
    project: t('projectBar.projectDirLabel', 'Project directory'),
    branch: branchLabel,
  };

  useLayoutEffect(() => { setOpened(null); }, [compactRow, mode]);

  function close(restoreFocus = false) {
    if (restoreFocus) anchor.current?.focus({ preventScroll: true });
    setOpened(null);
  }

  function choose(choice: string | ProjectPatch | null) {
    close(true);
    void select(choice);
  }

  function openPicker(kind: Picker, edge: 'first' | 'last' | null) {
    setOpened(edge ? { kind, context, last: edge === 'last' } : null);
  }

  function trigger(kind: 'location' | 'branch', title: string, content: ReactNode) {
    return <button type="button" data-context-trigger={kind} className="dcc-context-trigger"
      {...focusPickerTrigger(anchor, panelId, picker === kind, edge => openPicker(kind, edge))}
      aria-label={labels[kind] + ' · ' + title} title={title} disabled={locked}>
      {content}
      {(compactRow || kind !== 'location') && <ChevronDown className="dcc-context-chevron" size={12} aria-hidden />}
      {compactRow && kind === 'branch' && <MoreIcon decorative className="dcc-context-overflow" size={16} />}
    </button>;
  }

  if (!compactRow && mode === 'bound-pill' && dir) {
    return <div data-testid="personal-bound-workspace-pill"
      className="mb-1.5 flex min-w-0 items-center gap-1.5 px-1 text-[11px] text-[var(--dcc-muted)]">
      <button type="button" onClick={onRequestExpand} title={dir}
        className="inline-flex h-[24px] min-w-0 max-w-[260px] items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]">
        <FolderOpen size={12} className="shrink-0" aria-hidden />
        <span className="min-w-0 truncate font-medium">{projectName}</span>
        {branch && <><TimelineBranchIcon decorative size={11} className="shrink-0" />
          <span className="min-w-0 truncate font-mono-tabular">{branch}</span></>}
      </button>
      <button type="button" disabled={locked} onClick={() => void select('')}
        aria-label={t('projectBar.clearProject', 'Disconnect project')}
        className="grid size-5 shrink-0 place-items-center rounded-full hover:bg-[var(--dcc-hover)]">
        <X size={11} aria-hidden />
      </button>
    </div>;
  }

  return <div className={compactRow ? 'dcc-project-context dcc-context-row' : 'dcc-project-context dcc-context-full'}
    data-testid={compactRow ? 'project-context-row' : 'project-context-bar'}
    data-explicit-open={explicitlyExpanded || undefined} aria-busy={pending || undefined}>
    {trigger('location', locationName, <>
      <LocationIcon kind={active.kind} compact={compactRow} />
      <span className="dcc-context-name">{locationName}</span>
    </>)}
    <FocusProjectPicker
      selected={dir ? { id: pathKey(dir), label: projectName } : null}
      recent={recent} disabled={locked}
      onSelect={id => {
        const path = paths.get(id);
        if (path) void select(path);
      }}
      onBrowse={picker === 'project' && (linked ? folder : isTauriRuntime()) ? () => void select(null) : undefined}
      onClear={() => void select('')}
      desktop={{
        panel: PickerPanel, anchor, compact: compactRow, title: dir || projectName,
        openAt: picker === 'project' ? opened.last ? 'last' : 'first' : null,
        onOpenChange: edge => openPicker('project', edge),
        labels: {
          choose: projectName, search: labels.project,
          selectedFallback: t('projectBar.selectedFallback', 'Selected project'),
          placeholder: linked ? (chinese ? '搜索最近的项目…' : 'Search recent projects…')
            : t('projectBar.pathPlaceholder', 'Search or paste folder path…'),
          browse: linked ? (chinese ? '选择文件夹…' : 'Choose folder…')
            : t('projectBar.selectProject', 'Choose local folder…'),
          recent: t('projectBar.recent', 'Recent'),
          clear: t('projectBar.clearProject', 'Disconnect project'),
        },
        description: project => paths.get(project.id) ?? '',
        renderSearch: (field, query) => linked ? <div className="dcc-context-search">{field}</div>
          : <ProjectPathForm query={query} choose={choose}>{field}</ProjectPathForm>,
        footer: <>
          <OutputRegistrationToggle />
          {compactRow && onRequestExpand && <button type="button" onClick={() => { close(true); onRequestExpand(); }}>
            <Settings2 size={15} aria-hidden /><span className="truncate">{t('projectBar.workspaceDetails', 'Workspace details')}</span>
          </button>}
        </>,
      }} />
    {showBranch && trigger('branch', branchTitle || branchLabel, <>
      <TimelineBranchIcon decorative size={compactRow ? 16 : 13} />
      <span className="dcc-context-name">{branchName || (worktree ? shortFolderName(worktree) : branchLabel)}</span>
      {worktree && <span className="dcc-context-worktree">
        <span>· {compactRow ? worktreeLabel : 'wt'}</span>
        {compactRow && <FolderOpen size={14} aria-hidden />}
      </span>}
    </>)}
    {!compactRow && <>
      <button type="button" className="dcc-context-import" onClick={() => useWorkbenchStore.getState().setImportModalOpen(true)}
        title={t('importer.openTooltip', 'Import sessions & memories from Codex, Claude Code, or Antigravity')}>
        <DownloadsIcon decorative size={12} />
        <span>{t('importer.buttonLabel', 'Import')}</span>
      </button>
      {onDismiss && <button type="button" onClick={onDismiss} aria-label={t('projectBar.collapseWorkspace', 'Hide workspace details')}>
        <X size={12} aria-hidden />
      </button>}
    </>}
    {picker && picker !== 'project' && <PickerPanel key={picker} id={panelId} label={labels[picker]}
      anchor={anchor} close={close} last={opened.last}>
      {picker === 'location' && <LocationChoices active={active} onSelect={item => {
        setLocation(item);
        close(true);
      }} />}
      {picker === 'branch' && <BranchChoices context={context} info={info} onSelect={choose} />}
    </PickerPanel>}
  </div>;
}
