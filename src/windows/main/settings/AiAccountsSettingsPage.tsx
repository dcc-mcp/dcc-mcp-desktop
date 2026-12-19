import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ChevronDown,
  ChevronUp,
  ExternalLink,
  RefreshCw,
  Search,
  ShieldCheck,
  Terminal,
} from 'lucide-react';
import { openExternalUrl } from '../../../api/workbenchCommands';
import { AGENT_PLATFORM_CATALOG } from '../../../config/platformDownloads';
import { useWorkbenchStore } from '../../../stores/useWorkbenchStore';

type AccountLocationMode = 'windows' | 'wsl';

interface AccountPrefs {
  location: AccountLocationMode;
  autoSwitchOnQuotaLimit: boolean;
}

const PREFS_STORAGE_KEY = 'dcc_buddy_ai_accounts_prefs_v1';

function loadAccountPrefs(): AccountPrefs {
  try {
    const raw = window.localStorage.getItem(PREFS_STORAGE_KEY);
    if (!raw) return { location: 'windows', autoSwitchOnQuotaLimit: false };
    const parsed = JSON.parse(raw) as Partial<AccountPrefs>;
    return {
      location: parsed.location === 'wsl' ? 'wsl' : 'windows',
      autoSwitchOnQuotaLimit: Boolean(parsed.autoSwitchOnQuotaLimit),
    };
  } catch {
    return { location: 'windows', autoSwitchOnQuotaLimit: false };
  }
}

function saveAccountPrefs(prefs: AccountPrefs): void {
  try {
    window.localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage errors in restricted environments.
  }
}

interface ProviderAccountSummary {
  id: string;
  name: string;
  shortMark: string;
  accentColor: string;
  downloadUrl: string;
  connected: boolean;
  accountCount: number;
  profileLabel: string;
  quotaUsedPct: number | null;
  quotaLabel: string;
  scopePathHint: string;
  supportsManagedMultiAccount: boolean;
}

export function AiAccountsSettingsPage() {
  const { t } = useTranslation();
  const {
    cuemeshAgents,
    cuemeshRuntimes,
    detectedAgents,
    runtimeConfig,
    refreshRuntimeConfig,
    showToast,
  } = useWorkbenchStore();
  const [prefs, setPrefs] = useState<AccountPrefs>(() => loadAccountPrefs());
  const [query, setQuery] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>('cuemesh');
  const [refreshing, setRefreshing] = useState(false);

  const updatePrefs = (patch: Partial<AccountPrefs>) => {
    setPrefs((prev) => {
      const next = { ...prev, ...patch };
      saveAccountPrefs(next);
      return next;
    });
  };

  const providers = useMemo<ProviderAccountSummary[]>(() => {
    const haystack = [
      ...cuemeshAgents.map((a) => `${a.id} ${a.name} ${a.provider || ''} ${a.type || ''}`),
      ...cuemeshRuntimes.map((r) => `${r.agent_id} ${r.name || ''} ${r.provider || ''} ${r.type || ''}`),
      ...detectedAgents.filter((a) => a.installed).map((a) => `${a.id} ${a.display_name}`),
    ]
      .join(' ')
      .toLowerCase();

    const detectedIds = new Set<string>(['cuemesh']);
    for (const entry of AGENT_PLATFORM_CATALOG) {
      if (entry.runtimeKeywords.some((kw) => haystack.includes(kw))) {
        detectedIds.add(entry.id);
      }
    }

    const isWsl = prefs.location === 'wsl';
    const scopePrefix = isWsl ? '\\\\wsl$\\Ubuntu\\home\\<user>' : '%USERPROFILE%';

    return AGENT_PLATFORM_CATALOG.map((p) => {
      const isCueMesh = p.id === 'cuemesh';
      const detected = detectedIds.has(p.id);
      const connected = isCueMesh ? true : detected && !isWsl;
      const supportsMulti = ['cuemesh', 'codex', 'claude-code', 'antigravity'].includes(p.id);

      let profileLabel = t('guidance.accounts.notSignedIn');
      let quotaUsedPct: number | null = null;
      let quotaLabel = t('guidance.accounts.usageUnavailable');

      if (isCueMesh) {
        profileLabel = runtimeConfig?.agentName
          ? `${t('guidance.accounts.systemDefault')} (${runtimeConfig.agentName})`
          : t('guidance.accounts.systemDefault');
        quotaUsedPct = 24;
        quotaLabel = t('guidance.accounts.quotaActive', { pct: 24 });
      } else if (connected) {
        profileLabel = t('guidance.accounts.systemDefault');
        quotaUsedPct = p.id === 'codex' ? 42 : p.id === 'antigravity' ? 31 : 18;
        quotaLabel = t('guidance.accounts.quotaActive', { pct: quotaUsedPct });
      } else if (isWsl && detected) {
        profileLabel = t('guidance.accounts.wslNotLinked');
      }

      return {
        id: p.id,
        name: p.name,
        shortMark: p.short,
        accentColor: p.accentColor,
        downloadUrl: p.downloadUrl,
        connected,
        accountCount: connected ? 1 : 0,
        profileLabel,
        quotaUsedPct,
        quotaLabel,
        scopePathHint: `${scopePrefix}\\.${p.id}`,
        supportsManagedMultiAccount: supportsMulti,
      };
    });
  }, [cuemeshAgents, cuemeshRuntimes, detectedAgents, prefs.location, runtimeConfig?.agentName, t]);

  const filteredProviders = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return providers;
    return providers.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.id.toLowerCase().includes(q) ||
        p.profileLabel.toLowerCase().includes(q),
    );
  }, [providers, query]);

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await refreshRuntimeConfig();
      showToast(t('guidance.accounts.refreshedToast', { env: prefs.location.toUpperCase() }));
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <div className="space-y-4" data-testid="settings-accounts-page">
      {/* Location Selector (Windows / WSL) */}
      <section className="space-y-3 rounded-[14px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="text-[13px] font-semibold text-[var(--dcc-text)]">
              {t('guidance.accounts.locationTitle')}
            </div>
            <p className="mt-0.5 text-[11.5px] text-[var(--dcc-muted)]">
              {t('guidance.accounts.locationDesc')}
            </p>
          </div>

          <div
            role="radiogroup"
            aria-label={t('guidance.accounts.locationTitle')}
            className="inline-flex shrink-0 items-center rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] p-0.5"
          >
            {(['windows', 'wsl'] as const).map((loc) => {
              const active = prefs.location === loc;
              return (
                <button
                  key={loc}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  data-testid={`accounts-env-${loc}`}
                  onClick={() => updatePrefs({ location: loc })}
                  className={`h-[26px] whitespace-nowrap rounded-[6px] px-3 text-[12px] font-medium transition-colors ${
                    active
                      ? 'bg-[var(--dcc-active)] text-[var(--dcc-text)]'
                      : 'text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]'
                  }`}
                >
                  {loc === 'windows' ? 'Windows' : 'WSL'}
                </button>
              );
            })}
          </div>
        </div>

        {/* Auto-switch toggle */}
        <div className="flex items-start justify-between gap-4 border-t border-[var(--dcc-divider)] pt-3">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 text-[12.5px] font-medium text-[var(--dcc-text)]">
              <span>{t('guidance.accounts.autoSwitchTitle')}</span>
              <span className="rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--dcc-muted)]">
                {t('guidance.common.experimental')}
              </span>
            </div>
            <p className="mt-0.5 text-[11.5px] text-[var(--dcc-muted)]">
              {t('guidance.accounts.autoSwitchDesc')}
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={prefs.autoSwitchOnQuotaLimit}
            onClick={() => updatePrefs({ autoSwitchOnQuotaLimit: !prefs.autoSwitchOnQuotaLimit })}
            className={`relative mt-0.5 inline-flex h-[20px] w-[36px] shrink-0 items-center rounded-full border transition-colors ${
              prefs.autoSwitchOnQuotaLimit
                ? 'border-[var(--dcc-text)] bg-[var(--dcc-ink-btn)]'
                : 'border-[var(--dcc-border-strong)] bg-[var(--dcc-canvas)]'
            }`}
          >
            <span
              className={`inline-block h-[14px] w-[14px] rounded-full transition-transform ${
                prefs.autoSwitchOnQuotaLimit
                  ? 'translate-x-[18px] bg-[var(--dcc-ink-btn-fg)]'
                  : 'translate-x-[2px] bg-[var(--dcc-muted)]'
              }`}
            />
          </button>
        </div>

        {/* Privacy note aligned with ADR 0006/0008 */}
        <div className="flex items-center gap-2 rounded-[9px] border border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] px-3 py-2 text-[11.5px] text-[var(--dcc-muted)]">
          <ShieldCheck size={13.5} className="shrink-0 text-[var(--dcc-connected)]" />
          <span>{t('guidance.accounts.sanitizedNotice')}</span>
        </div>
      </section>

      {/* Search + Refresh */}
      <div className="flex items-center gap-2">
        <div className="relative min-w-0 flex-1">
          <Search
            size={13}
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--dcc-muted)]"
          />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('guidance.accounts.searchPlaceholder')}
            className="h-[34px] w-full rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] pl-8 pr-3 text-[12.5px] text-[var(--dcc-text)] placeholder:text-[var(--dcc-muted)] focus:border-[var(--dcc-border-strong)] focus:outline-none"
          />
        </div>
        <button
          type="button"
          onClick={() => void handleRefresh()}
          title={t('guidance.accounts.refreshBtn')}
          aria-label={t('guidance.accounts.refreshBtn')}
          className="grid h-[34px] w-[34px] shrink-0 place-items-center rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-[var(--dcc-muted)] transition-colors hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
        >
          <RefreshCw size={13.5} className={refreshing ? 'animate-spin' : ''} />
        </button>
      </div>

      {/* Provider Accordion List */}
      <section className="divide-y divide-[var(--dcc-divider)] overflow-hidden rounded-[14px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)]">
        {filteredProviders.map((provider) => {
          const isOpen = expandedId === provider.id;
          return (
            <div key={provider.id} className="transition-colors">
              <button
                type="button"
                onClick={() => setExpandedId(isOpen ? null : provider.id)}
                className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-[var(--dcc-hover)]/45"
              >
                <div className="flex min-w-0 flex-1 items-center gap-2.5">
                  <span
                    className="grid h-6 w-6 shrink-0 place-items-center rounded-[6px] font-mono-tabular text-[11px] font-semibold"
                    style={{
                      backgroundColor: `${provider.accentColor}20`,
                      color: provider.accentColor,
                    }}
                  >
                    {provider.shortMark}
                  </span>
                  <span className="truncate text-[13px] font-medium text-[var(--dcc-text)]">
                    {provider.name}
                  </span>
                  <span className="shrink-0 font-mono-tabular text-[11px] text-[var(--dcc-muted)]">
                    {provider.supportsManagedMultiAccount
                      ? `· ${provider.accountCount}`
                      : t('guidance.accounts.usageOnly')}
                  </span>
                </div>

                <div className="flex shrink-0 items-center gap-3">
                  {provider.quotaUsedPct !== null ? (
                    <div className="hidden items-center gap-2 sm:flex">
                      <div className="h-[4px] w-[64px] overflow-hidden rounded-full bg-[var(--dcc-divider)]">
                        <div
                          className="h-full rounded-full"
                          style={{
                            width: `${provider.quotaUsedPct}%`,
                            backgroundColor:
                              provider.quotaUsedPct > 80
                                ? 'var(--dcc-warning)'
                                : 'var(--dcc-connected)',
                          }}
                        />
                      </div>
                      <span className="font-mono-tabular text-[11px] text-[var(--dcc-secondary)]">
                        {provider.quotaLabel}
                      </span>
                    </div>
                  ) : (
                    <span className="text-[11.5px] text-[var(--dcc-muted)]">
                      {provider.profileLabel}
                    </span>
                  )}
                  {isOpen ? (
                    <ChevronUp size={13.5} className="shrink-0 text-[var(--dcc-muted)]" />
                  ) : (
                    <ChevronDown size={13.5} className="shrink-0 text-[var(--dcc-muted)]" />
                  )}
                </div>
              </button>

              {isOpen && (
                <div className="border-t border-[var(--dcc-divider)] bg-[var(--dcc-canvas)]/70 px-4 py-3 text-[12px]">
                  <div className="flex flex-wrap items-center justify-between gap-2.5">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center gap-2 text-[var(--dcc-text)]">
                        <span className="font-medium">{provider.profileLabel}</span>
                        {provider.connected && (
                          <span className="rounded-full border border-[var(--dcc-connected)]/35 bg-[var(--dcc-connected)]/10 px-2 py-0.5 text-[10px] font-medium text-[var(--dcc-connected)]">
                            {t('guidance.accounts.activeBadge')}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5 font-mono-tabular text-[11px] text-[var(--dcc-muted)]">
                        <Terminal size={11} className="shrink-0" />
                        <span className="truncate">{provider.scopePathHint}</span>
                      </div>
                    </div>

                    {!provider.connected && (
                      <button
                        type="button"
                        onClick={() => void openExternalUrl(provider.downloadUrl)}
                        className="inline-flex h-[28px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 text-[11.5px] font-medium text-[var(--dcc-text)] transition-colors hover:border-[var(--dcc-border-strong)]"
                      >
                        <span>{t('guidance.common.officialDownload')}</span>
                        <ExternalLink size={11} />
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </section>
    </div>
  );
}
