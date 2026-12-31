import { useEffect, useId, useRef, useState } from 'react';
import { DockLeftIcon } from '@auroraview/icons/ui';
import {
  ArrowLeft, Bell, ChevronDown, Columns3, Folder, FolderKanban, GitPullRequest,
  List, PanelLeftClose, PanelLeftOpen, Plug, Settings, X,
} from 'lucide-react';
import type { WorkProjectSummary, WorkTrackerSource, WorkTrackerTab } from '@auroraview/agent-ui/work-tracker';
import { AnchoredPopover } from '../../../components/ui/AnchoredPopover';
import { QuietUpdateCorner } from '../../../components/updater/QuietUpdateCorner';
import { useNavigationLabels } from '../navigationLabels';

interface Props {
  projects: readonly WorkProjectSummary[];
  sources: readonly WorkTrackerSource[];
  itemCount: number;
  prCount: number;
  inboxCount: number;
  loading: boolean;
  tab: WorkTrackerTab;
  project: string;
  source: string;
  onSource: (source: string) => void;
  onView: (tab: WorkTrackerTab, project?: string) => void;
  onReturn: () => void;
  onSettings: () => void;
  onConnect: () => void;
  onReview: () => void;
}

const action = 'shrink-0 whitespace-nowrap rounded-lg text-[var(--dcc-secondary)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)] aria-[current=page]:bg-[var(--dcc-active)] aria-[current=page]:text-[var(--dcc-text)] aria-pressed:bg-[var(--dcc-active)] aria-pressed:text-[var(--dcc-text)] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--dcc-link)] [@media(pointer:coarse)]:min-h-11';
const row = action + ' flex h-8 w-full min-w-0 items-center gap-2 px-2 text-left text-sm leading-5';
const icon = action + ' grid size-8 place-items-center [@media(pointer:coarse)]:size-11';

export function CollaborationSidebar(props: Props) {
  const { projects, sources, tab, project, source, onSource, onView } = props;
  const nav = useNavigationLabels();
  const [collapsed, setCollapsed] = useState(false);
  const [compactOpen, setCompactOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  useEffect(() => {
    if (!compactOpen || !window.matchMedia) return;
    const desktop = window.matchMedia('(min-width: 64rem)');
    const reset = () => { if (desktop.matches) setCompactOpen(false); };
    desktop.addEventListener('change', reset);
    return () => desktop.removeEventListener('change', reset);
  }, [compactOpen]);
  const close = () => {
    setCompactOpen(false);
    trigger.current?.focus({ preventScroll: true });
  };
  const navigate = (next: WorkTrackerTab, filter = project) => {
    if (compactOpen) close();
    onView(next, filter);
  };
  const selectProject = (filter: string) => navigate(tab === 'prs' || tab === 'list' ? tab : 'board', filter);
  const views = [
    ['needs_you', Bell, props.inboxCount],
    ['board', Columns3, null],
    ['list', List, props.itemCount],
    ['prs', GitPullRequest, props.prCount],
    ['projects', FolderKanban, projects.length],
  ] as const;
  const choices = new Map([['all', nav.allSources], ['local', nav.personal]]);
  for (const entry of sources) {
    if (entry.enabled && entry.id && !choices.has(entry.id)) choices.set(entry.id, entry.name || entry.id);
  }

  const navigation = (
    <nav aria-label={nav.work} className="flex min-w-0 flex-col gap-0.5">
      <div className="flex h-11 shrink-0 items-center gap-2 px-2">
        <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">{nav.work}</h2>
        {compactOpen && <button type="button" onClick={close} className={icon} aria-label={nav.closeWork}><X size={16} /></button>}
      </div>
      <div className="mb-2 flex min-w-0 items-center gap-1">
        <label className="relative flex min-w-0 flex-1 items-center gap-2">
          <select aria-label={nav.sources} value={source} autoFocus={compactOpen}
            onChange={(event) => onSource(event.currentTarget.value)}
            className={action + ' h-8 w-full min-w-0 flex-1 appearance-none truncate border border-[var(--dcc-divider)] bg-[var(--dcc-card)] pl-2 pr-7 text-[13px]'}>
            {[...choices].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>
          <ChevronDown size={14} className="pointer-events-none absolute right-2 shrink-0" />
        </label>
        <button type="button" aria-label={nav.connect} title={nav.connect} onClick={props.onConnect} className={icon}><Plug size={16} /></button>
      </div>
      {views.map(([id, Icon, count]) => (
        <button key={id} type="button" className={row} aria-current={id === tab ? 'page' : undefined}
          data-testid={'collaboration-tab-' + id} onClick={() => navigate(id, id === 'projects' ? 'all' : project)}>
          <Icon size={16} className="shrink-0" />
          <span className="min-w-0 flex-1 truncate">{nav[id]}</span>
          {count !== null && !props.loading && <span className="shrink-0 text-xs tabular-nums text-[var(--dcc-muted)]">{count}</span>}
        </button>
      ))}
      <button type="button" className={row} data-testid="collaboration-tab-git" onClick={props.onReview}>
        <GitPullRequest size={16} className="shrink-0" /><span className="min-w-0 truncate">{nav.assay}</span>
      </button>
      <div className="my-2 border-t border-[var(--dcc-divider)]" />
      <button type="button" className={row} aria-pressed={project === 'all' && tab !== 'projects'}
        data-testid="collaboration-project-all" onClick={() => selectProject('all')}>
        <Folder size={15} className="shrink-0" /><span className="min-w-0 flex-1 truncate">{nav.allProjects}</span>
      </button>
      {projects.map((entry) => (
        <button type="button" className={row} key={entry.id} title={entry.name}
          aria-pressed={entry.name === project} onClick={() => selectProject(entry.name)}>
          <Folder size={15} className="shrink-0" />
          <span className="min-w-0 flex-1 truncate">{entry.name}</span>
          <span className="shrink-0 text-xs tabular-nums text-[var(--dcc-muted)]">{entry.count}</span>
        </button>
      ))}
    </nav>
  );

  return (
    <aside data-testid="collaboration-sidebar" aria-label={nav.work}
      className="flex h-12 w-full min-w-0 shrink-0 items-center gap-1 border-b border-[var(--dcc-divider)] bg-[var(--dcc-sidebar)] px-2 text-[var(--dcc-text)] lg:h-full lg:w-auto lg:items-stretch lg:gap-0 lg:border-b-0 lg:border-r lg:px-0">
      <div className="dcc-scroll-none flex min-h-0 flex-1 items-center gap-1 overflow-x-hidden lg:w-[52px] lg:flex-none lg:flex-col lg:overflow-y-auto lg:py-2">
        <button type="button" title={nav.returnHome} aria-label={nav.returnHome} className={icon}
          data-testid="collaboration-return" onClick={props.onReturn}><ArrowLeft size={17} /></button>
        <button ref={trigger} type="button" aria-expanded={compactOpen} aria-haspopup="dialog" aria-label={nav.openWork}
          onClick={() => setCompactOpen(!compactOpen)} className={row + ' !w-auto !shrink lg:hidden'}>
          <DockLeftIcon decorative size={16} className="shrink-0" />
          <span className="min-w-0 truncate">{nav[tab]}{project !== 'all' && ' · ' + project}</span>
          <ChevronDown size={13} className="shrink-0" />
        </button>
        <button type="button" className={icon + ' hidden lg:grid'} data-testid="collaboration-toggle-panel"
          aria-expanded={!collapsed} aria-controls={collapsed ? undefined : panelId} title={collapsed ? nav.openWork : nav.closeWork}
          aria-label={collapsed ? nav.openWork : nav.closeWork} onClick={() => setCollapsed(!collapsed)}>
          {collapsed ? <PanelLeftOpen size={17} /> : <PanelLeftClose size={17} />}
        </button>
        <div className="ml-auto flex shrink-0 items-center gap-1 lg:ml-0 lg:mt-auto lg:flex-col">
          <QuietUpdateCorner />
          <button type="button" title={nav.settings} aria-label={nav.settings} className={icon} onClick={props.onSettings}>
            <Settings size={16} />
          </button>
        </div>
      </div>
      <AnchoredPopover open={compactOpen} anchorRef={trigger} onClose={close} role="dialog" ariaLabel={nav.work}
        margin={16} className="dcc-scroll-thin w-[248px] overflow-x-hidden overflow-y-auto rounded-xl border border-[var(--dcc-border-strong)] bg-[var(--dcc-popover)] p-2">
        {compactOpen && navigation}
      </AnchoredPopover>
      {!collapsed && !compactOpen && <div id={panelId} data-testid="collaboration-panel"
        className="dcc-scroll-thin hidden w-[196px] overflow-x-hidden overflow-y-auto border-l border-[var(--dcc-divider)] px-2 pb-2 lg:block xl:w-[212px]">
        {navigation}
      </div>}
    </aside>
  );
}
