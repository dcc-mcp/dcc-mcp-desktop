/**
 * Read-only settings projection, not a wire contract.
 *
 * The caller supplies current, scope-checked and redacted registry evidence.
 * Until the negotiated CueMesh contract is wired, this panel is fixture-only.
 * Do not populate it with process guesses, legacy discovery, paths or secrets.
 */
import { useState } from 'react';
import { AppWindow, Check, CircleAlert, CircleHelp, Minus, Plus, RefreshCw, Search, ShieldX } from 'lucide-react';

type EvidenceDomain = 'discovery' | 'installation' | 'authorization' | 'connection' | 'capability';
type EvidenceStatus = 'confirmed' | 'unconfirmed' | 'denied' | 'unavailable' | 'not-required';

interface AppsRegistryRow {
  id: string;
  name: string;
  aliases: readonly string[];
  sourceLabel: string;
  custom: boolean;
  evidence: Readonly<Record<EvidenceDomain, EvidenceStatus>>;
}

export type AppsRegistryViewState =
  | { kind: 'unsupported' | 'disconnected' | 'loading' | 'error' }
  | {
      kind: 'ready';
      nodeLabel: string;
      applications: readonly AppsRegistryRow[];
    };

type AppFilter = 'All' | 'Installed' | 'Available' | 'Custom';
const filters: readonly AppFilter[] = ['All', 'Installed', 'Available', 'Custom'];
const evidenceLabels: Readonly<Record<EvidenceDomain, string>> = {
  discovery: 'Discovery',
  installation: 'Installation',
  authorization: 'Authorization',
  connection: 'Connection',
  capability: 'Capability',
};
const evidenceAppearance = {
  confirmed: { icon: Check, label: 'Confirmed' },
  unconfirmed: { icon: CircleHelp, label: 'Not confirmed' },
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

export function AppsRegistryPanel({
  state,
  onRefresh,
}: {
  state: AppsRegistryViewState;
  /** Read-back only; must not install, acquire grants or launch applications. */
  onRefresh?: () => void;
}) {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<AppFilter>('All');
  const query = search.trim().toLocaleLowerCase();
  const applications = state.kind === 'ready'
    ? state.applications.filter(app => {
        const matchesSearch = [app.name, ...app.aliases].some(value => value.toLocaleLowerCase().includes(query));
        return matchesSearch && (
          filter === 'All'
          || (filter === 'Installed' && app.evidence.installation === 'confirmed')
          || (filter === 'Available' && app.evidence.discovery === 'confirmed')
          || (filter === 'Custom' && app.custom)
        );
      })
    : [];

  return (
    <section aria-label="Apps" className="flex min-w-0 flex-col gap-3 text-sm text-[var(--dcc-text)]">
      <header className="flex min-w-0 items-center gap-3">
        <AppWindow aria-hidden="true" size={20} className="shrink-0" />
        <div className="min-w-0 flex-1">
          <h2 className="font-medium">Apps</h2>
          {state.kind === 'ready' && (
            <p className="truncate text-xs text-[var(--dcc-secondary)]">{state.nodeLabel}</p>
          )}
        </div>
        <button
          type="button"
          aria-label="Refresh status"
          title="Refresh status"
          onClick={onRefresh}
          disabled={!onRefresh || state.kind === 'loading'}
          className="shrink-0 whitespace-nowrap rounded-md border border-[var(--dcc-divider)] p-2 disabled:opacity-50"
        >
          <RefreshCw aria-hidden="true" size={16} />
        </button>
        <button
          type="button"
          aria-label="Register app"
          title="Registration is not connected to the registry yet"
          disabled
          className="flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-[var(--dcc-divider)] p-2 opacity-50"
        >
          <Plus aria-hidden="true" size={16} /> <span>Register</span>
        </button>
      </header>

      {state.kind !== 'ready' ? (
        <p role="status" className="rounded-md border border-[var(--dcc-divider)] bg-[var(--dcc-card)] p-3 text-[var(--dcc-secondary)]">
          {notices[state.kind]}
        </p>
      ) : (
        <>
          <label className="flex min-w-0 items-center gap-2 rounded-md border border-[var(--dcc-divider)] px-3 py-2">
            <Search aria-hidden="true" size={16} className="shrink-0 text-[var(--dcc-secondary)]" />
            <input
              aria-label="Search applications by name or alias"
              className="min-w-0 flex-1 bg-transparent outline-none"
              placeholder="Search name or alias"
              value={search}
              onChange={e => setSearch(e.target.value)}
            />
          </label>
          <div aria-label="Filter applications" role="group" className="dcc-scroll-thin flex min-w-0 gap-1 overflow-x-auto">
            {filters.map(item => (
              <button
                type="button"
                key={item}
                aria-label={item}
                aria-pressed={filter === item}
                onClick={() => setFilter(item)}
                className={`shrink-0 whitespace-nowrap rounded-md px-2 py-1 text-xs ${filter === item ? 'bg-[var(--dcc-card)] text-[var(--dcc-text)]' : 'text-[var(--dcc-secondary)]'}`}
              >
                {item}
              </button>
            ))}
          </div>
          {applications.length === 0 ? (
            <p role="status" className="text-[var(--dcc-secondary)]">No matching applications.</p>
          ) : (
            <ul className="flex min-w-0 flex-col gap-2">
              {applications.map(app => (
                <li key={app.id} className="min-w-0 rounded-md border border-[var(--dcc-divider)] bg-[var(--dcc-card)] px-3 py-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <AppWindow aria-hidden="true" size={20} className="shrink-0" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-medium">{app.name}</p>
                      <p className="truncate text-xs text-[var(--dcc-secondary)]">{app.sourceLabel}</p>
                    </div>
                  </div>
                  <dl className="mt-2 grid min-w-0 grid-cols-1 gap-1 text-xs sm:grid-cols-2">
                    {(Object.keys(evidenceLabels) as EvidenceDomain[]).map(domain => {
                      const appearance = evidenceAppearance[app.evidence[domain]];
                      const Icon = appearance.icon;
                      return (
                        <div key={domain} className="flex min-w-0 items-center gap-1">
                          <dt className="sr-only">{evidenceLabels[domain]}</dt>
                          <dd aria-label={`${evidenceLabels[domain]}: ${appearance.label}`} className="flex min-w-0 items-center gap-1 text-[var(--dcc-secondary)]">
                            <Icon aria-hidden="true" size={13} className="shrink-0" />
                            <span className="truncate">{evidenceLabels[domain]}: {appearance.label}</span>
                          </dd>
                        </div>
                      );
                    })}
                  </dl>
                </li>
              ))}
            </ul>
          )}
          <p className="text-xs text-[var(--dcc-secondary)]">Application actions are unavailable until the scoped registry contract is connected.</p>
        </>
      )}
    </section>
  );
}
