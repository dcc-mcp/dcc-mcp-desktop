/**
 * Read-only settings projection, not a wire contract.
 *
 * The caller supplies current, scope-checked and redacted registry evidence.
 * Until the negotiated CueMesh contract is wired, this panel is fixture-only.
 * Do not populate it with process guesses, legacy discovery, paths or secrets.
 */
import { useLayoutEffect, useRef, useState, type MouseEvent } from 'react';
import { ProfileLockIcon } from '@auroraview/icons/ui';
import { BrushGlyph, QuestionSparkGlyph } from '../../../../components/ui/choiceIcons';
import {
  AppWindow, Box, Check, ChevronRight, CircleAlert, Clapperboard,
  FolderOpen, Minus, Plus, RefreshCw, Search,
  ShieldX, Terminal, Workflow, X,
} from 'lucide-react';
import { AgentHostIcon, AgentIconProvider } from '@auroraview/agent-ui/icons';
import { RemoteDisplayIcon } from '@auroraview/icons/ui/remote-display';
import { resolveDesktopIcon } from '../../../../components/DccBrandLogo';
import './AppsRegistryPanel.css';

type EvidenceDomain = 'discovery' | 'installation' | 'authorization' | 'connection' | 'capability';
type EvidenceStatus = 'confirmed' | 'unconfirmed' | 'denied' | 'unavailable' | 'not-required';

interface AppsRegistryRow {
  id: string;
  name: string;
  aliases: readonly string[];
  sourceLabel: string;
  custom: boolean;
  kind?: 'interactive' | 'job' | 'service';
  /** Optional generic presentation glyph only; never derives privileges or a host identity. */
  glyph?: 'editor' | 'scene' | 'media' | 'job' | 'service' | 'assets';
  /** Exact catalog ID supplied by a trusted presentation adapter, never inferred from app name. */
  brandCatalogId?: string;
  evidence: Readonly<Record<EvidenceDomain, EvidenceStatus>>;
}

export type AppsRegistryViewState =
  | { kind: 'unsupported' | 'disconnected' | 'loading' | 'error' }
  | {
      kind: 'ready';
      nodeLabel: string;
      applications: readonly AppsRegistryRow[];
    };

type AppFilter = 'All' | 'Installed' | 'Discovered' | 'Custom';
const filters: readonly AppFilter[] = ['All', 'Installed', 'Discovered', 'Custom'];
const evidenceLabels: Readonly<Record<EvidenceDomain, string>> = {
  discovery: 'Discovery',
  installation: 'Installation',
  authorization: 'Authorization',
  connection: 'Connection',
  capability: 'Capability',
};
const evidenceAppearance = {
  confirmed: { icon: Check, label: 'Confirmed' },
  unconfirmed: { icon: QuestionSparkGlyph, label: 'Not confirmed' },
  denied: { icon: ShieldX, label: 'Denied' },
  unavailable: { icon: CircleAlert, label: 'Unavailable' },
  'not-required': { icon: Minus, label: 'Not required' },
};
const notices = {
  unsupported: 'This CueMesh version does not support Apps. Upgrade to a compatible service.',
  disconnected: 'Connect to CueMesh to inspect applications on the selected node.',
  loading: 'Checking Apps support and registry evidence…',
  error: 'The registry could not be checked. Refresh status before taking action.',
};
const glyphs = {
  editor: BrushGlyph, scene: Box, media: Clapperboard,
  job: Terminal, service: Workflow, assets: FolderOpen,
};
const kindLabels = { interactive: 'Interactive', job: 'Job', service: 'Service' };
const installationLabels: Record<EvidenceStatus, string> = {
  confirmed: 'Installed', unconfirmed: 'Install unknown', denied: 'Install denied',
  unavailable: 'Install unavailable', 'not-required': 'Install not required',
};
const authorizationLabels: Record<EvidenceStatus, string> = {
  confirmed: 'Access confirmed', unconfirmed: 'Access unknown', denied: 'Access denied',
  unavailable: 'Access unavailable', 'not-required': 'Access not required',
};

function matchesFilter(app: AppsRegistryRow, filter: AppFilter) {
  return filter === 'All'
    || (filter === 'Installed' && app.evidence.installation === 'confirmed')
    || (filter === 'Discovered' && app.evidence.discovery === 'confirmed')
    || (filter === 'Custom' && app.custom);
}

function AppMark({ app }: { app: AppsRegistryRow }) {
  const Glyph = app.glyph ? glyphs[app.glyph]
    : app.kind === 'job' ? Terminal
      : app.kind === 'service' ? Workflow : AppWindow;
  // The registry only accepts an explicit canonical ID, never a display-name guess.
  const id = app.brandCatalogId;
  const fallback = <Glyph size={21} strokeWidth={1.75} />;
  return (
    <span className="apps-registry-mark" aria-hidden="true">
      {id ? <AgentIconProvider resolve={resolveDesktopIcon}>
        <AgentHostIcon kind="dcc" name={id} size={30} decorative fallback={fallback} />
      </AgentIconProvider> : fallback}
    </span>
  );
}

function EvidenceCue({ status, label }: { status: EvidenceStatus; label: string }) {
  const Icon = evidenceAppearance[status].icon;
  return (
    <span className="apps-registry-cue" data-evidence={status} title={label}>
      <Icon size={13} strokeWidth={1.9} aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}

function AppInspector({ app, onClose }: {
  app: AppsRegistryRow;
  onClose?: (event: MouseEvent<HTMLButtonElement>) => void;
}) {
  return (
    <section className="apps-registry-inspector" aria-label={`Evidence for ${app.name}`}>
      {!onClose && (
        <>
          <div className="apps-registry-inspector-heading">
            <AppMark app={app} />
            <div className="apps-registry-identity">
              <h3 title={app.name}>{app.name}</h3>
              <p>{app.sourceLabel}</p>
            </div>
          </div>
          <div className="apps-registry-inspector-meta">
            <span>{app.kind ? kindLabels[app.kind] : 'Application'}</span>
            <span>{app.custom ? 'Custom' : 'Provider inventory'}</span>
          </div>
        </>
      )}
      <div className="apps-registry-inspector-title">
        <h4>Capability evidence</h4>
        {onClose && (
          <button type="button" className="apps-registry-close" aria-label="Close details" title="Close details" onClick={onClose}>
            <X aria-hidden="true" size={15} />
          </button>
        )}
      </div>
      <p className="apps-registry-inspector-hint">Each dimension has its own readback.</p>
      <dl className="apps-registry-evidence">
        {(Object.keys(evidenceLabels) as EvidenceDomain[]).map(domain => (
          <div key={domain}>
            <dt>{evidenceLabels[domain]}</dt>
            <dd aria-label={`${evidenceLabels[domain]}: ${evidenceAppearance[app.evidence[domain]].label}`}>
              <EvidenceCue status={app.evidence[domain]} label={evidenceAppearance[app.evidence[domain]].label} />
            </dd>
          </div>
        ))}
      </dl>
      {app.aliases.length > 0 && (
        <div className="apps-registry-aliases">
          <h4>Aliases</h4>
          <p>{app.aliases.join(', ')}</p>
        </div>
      )}
      <p className="apps-registry-inspector-note">
        <ProfileLockIcon decorative size={14} strokeWidth={1.8} />
        <span>Declarations alone do not authorize or verify an action.</span>
      </p>
    </section>
  );
}

function AppLibrary({ applications }: { applications: readonly AppsRegistryRow[] }) {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<AppFilter>('All');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [wide, setWide] = useState(false);
  const toolbar = useRef<HTMLDivElement>(null);
  const inlineInspector = useRef<HTMLDivElement>(null);

  // Match the named CSS container's 780px breakpoint, not the viewport width.
  // Render only the applicable inspector so its visual and accessible states agree.
  useLayoutEffect(() => {
    const element = toolbar.current;
    if (!element) return;
    const update = (width: number) => {
      const nextWide = width >= 780;
      const inspector = inlineInspector.current;
      if (nextWide && inspector?.contains(inspector.ownerDocument.activeElement)) {
        inspector.closest('li')?.querySelector('button')?.focus();
      }
      setWide(nextWide);
    };
    update(element.getBoundingClientRect().width);
    const observer = new ResizeObserver(([entry]) => update(entry.contentRect.width));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const query = search.trim().toLocaleLowerCase();
  const searched = applications.filter(app =>
    [app.name, ...app.aliases].some(value => value.toLocaleLowerCase().includes(query)),
  );
  const visible = searched.filter(app => matchesFilter(app, filter));
  const selected = visible.find(app => app.id === selectedId) ?? (wide ? visible[0] : undefined);

  return (
    <>
      <div className="apps-registry-toolbar" ref={toolbar}>
        <div className="apps-registry-search">
          <Search aria-hidden="true" size={17} strokeWidth={1.8} />
          <input
            aria-label="Search applications by name or alias"
            placeholder="Search applications"
            value={search}
            onChange={e => setSearch(e.target.value)}
          />
          {search && (
            <button type="button" aria-label="Clear search" title="Clear search" onClick={() => setSearch('')}>
              <X aria-hidden="true" size={15} />
            </button>
          )}
        </div>
        <div aria-label="Filter applications" role="group" className="apps-registry-filters">
          {filters.map(item => (
            <button
              type="button"
              key={item}
              aria-label={item}
              aria-pressed={filter === item}
              title={item === 'Discovered' ? 'Provider-confirmed discovery, not installation or access' : item}
              onClick={() => setFilter(item)}
            >
              <span>{item}</span>
              <span className="apps-registry-filter-count" aria-hidden="true">
                {searched.filter(app => matchesFilter(app, item)).length}
              </span>
            </button>
          ))}
        </div>
      </div>
      <div className="apps-registry-library-heading">
        <h3>Library</h3>
        <span role="status">{visible.length} {visible.length === 1 ? 'application' : 'applications'}</span>
      </div>
      {visible.length === 0 ? (
        <div className="apps-registry-empty" role="status">
          <Search size={24} strokeWidth={1.6} aria-hidden="true" />
          <p>No matching applications.</p>
          <span>Try a different name or filter.</span>
        </div>
      ) : (
        <div className="apps-registry-library">
          <ul className="apps-registry-list">
            {visible.map(app => (
              <li key={app.id}>
                <button
                  type="button"
                  className="apps-registry-row"
                  aria-pressed={wide ? selected?.id === app.id : undefined}
                  aria-expanded={wide ? undefined : selected?.id === app.id}
                  onClick={() => setSelectedId(!wide && selectedId === app.id ? null : app.id)}
                >
                  <AppMark app={app} />
                  <span className="apps-registry-identity">
                    <span className="apps-registry-name" title={app.name}>{app.name}</span>
                    <span className="apps-registry-source" title={app.sourceLabel}>
                      {app.sourceLabel}{app.kind && ` · ${kindLabels[app.kind]}`}
                    </span>
                  </span>
                  <span className="apps-registry-row-evidence">
                    <EvidenceCue status={app.evidence.installation} label={installationLabels[app.evidence.installation]} />
                    <EvidenceCue status={app.evidence.authorization} label={authorizationLabels[app.evidence.authorization]} />
                  </span>
                  <ChevronRight className="apps-registry-chevron" aria-hidden="true" size={16} strokeWidth={1.8} />
                </button>
                {!wide && selected?.id === app.id && (
                  <div className="apps-registry-inline-inspector" ref={inlineInspector}>
                    <AppInspector
                      app={selected}
                      onClose={event => {
                        event.currentTarget.closest('li')?.querySelector('button')?.focus();
                        setSelectedId(null);
                      }}
                    />
                  </div>
                )}
              </li>
            ))}
          </ul>
          {wide && selected && (
            <aside className="apps-registry-wide-inspector">
              <AppInspector app={selected} />
            </aside>
          )}
        </div>
      )}
    </>
  );
}

export function AppsRegistryPanel({
  state,
  onRefresh,
}: {
  state: AppsRegistryViewState;
  /** Read-back only; must not install, acquire grants or launch applications. */
  onRefresh?: () => void;
}) {
  return (
    <section aria-label="Apps" className="apps-registry">
      <header className="apps-registry-header">
        <div className="apps-registry-title">
          <h2>Apps</h2>
          {state.kind === 'ready' ? (
            <span className="apps-registry-context" title={state.nodeLabel}>
              <RemoteDisplayIcon decorative size={14} strokeWidth={1.8} />
              <span>{state.nodeLabel}</span>
            </span>
          ) : (
            <p>Application library</p>
          )}
        </div>
        <button
          type="button"
          aria-label="Refresh status"
          title="Refresh status"
          onClick={onRefresh}
          disabled={!onRefresh || state.kind === 'loading'}
          className="apps-registry-action"
        >
          <RefreshCw aria-hidden="true" size={17} strokeWidth={1.8} />
        </button>
        <button
          type="button"
          aria-label="Register app"
          title="Registration is not connected to the registry yet"
          disabled
          className="apps-registry-action"
        >
          <Plus aria-hidden="true" size={17} strokeWidth={1.8} /> <span>Register app</span>
        </button>
      </header>
      <p className="apps-registry-readonly">
        <ProfileLockIcon decorative size={14} strokeWidth={1.8} />
        <span><strong>Read-only.</strong> Registration and execution are unavailable until the scoped registry contract is connected.</span>
      </p>
      {state.kind !== 'ready' ? (
        <p role="status" className="apps-registry-notice">
          <CircleAlert size={18} strokeWidth={1.8} aria-hidden="true" />
          <span>{notices[state.kind]}</span>
        </p>
      ) : (
        <AppLibrary key={state.nodeLabel} applications={state.applications} />
      )}
    </section>
  );
}
