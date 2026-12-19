import { assistantReadiness } from '../../lib/assistantReadiness';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, ExternalLink, RefreshCw, Search } from 'lucide-react';
import { openExternalUrl } from '../../api/workbenchCommands';
import {
  AGENT_PLATFORM_CATALOG,
  findPlatformCatalogEntry,
} from '../../config/platformDownloads';
import type {
  AgentPlatformId,
  EngineOpenMode,
  ReasoningStrengthId,
} from '../../types/guidance';
import type { CueMeshRuntimeEntry } from '../../types/workbench';
import type { DetectedAgent } from '../../types/agent';

const EFFORT_OPTIONS: ReadonlyArray<{ id: ReasoningStrengthId; zh: string; en: string; ja: string }> = [
  { id: 'default', zh: '默认', en: 'Default', ja: '既定' },
  { id: 'low', zh: '低', en: 'Low', ja: '低' },
  { id: 'medium', zh: '中', en: 'Medium', ja: '中' },
  { id: 'high', zh: '高', en: 'High', ja: '高' },
  { id: 'xhigh', zh: '极高', en: 'Max', ja: '最高' },
];

export interface AgentEngineSelection {
  platformId: AgentPlatformId;
  model: string;
  effort: ReasoningStrengthId;
  openMode: EngineOpenMode;
}

/**
 * Orca-inspired 3-Column Platform / Model / Reasoning Strength Picker.
 * - Uses `.dcc-scroll-none` on narrow platform rail and `.dcc-scroll-thin` on lists so
 *   Windows native thick scrollbars NEVER clip icons or cause horizontal leaks.
 * - Automatically stacks cleanly on narrow AuroraView DCC sidebars (< 520px).
 * - Uninstalled local runtimes display an honest status + 1-click "Official Download ->" link.
 */
export function AgentEnginePicker({
  value,
  onChange,
  runtimes = [],
  detectedAgents = [],
  onRefresh,
  compact = false,
}: {
  value: AgentEngineSelection;
  onChange: (next: AgentEngineSelection) => void;
  runtimes?: readonly CueMeshRuntimeEntry[];
  detectedAgents?: readonly DetectedAgent[];
  onRefresh?: () => void;
  compact?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const [query, setQuery] = useState('');

  const online = useWorkbenchStore(s => s.cuemeshOnline);
  const agents = useWorkbenchStore(s => s.cuemeshAgents);
  const inventory = useWorkbenchStore(s => s.assistantInventory);
  const { status } = assistantReadiness({ online, agents, inventory, runtimes, detected: detectedAgents });

  const activePlatform = findPlatformCatalogEntry(value.platformId);
  const activeInstalled = status(activePlatform.id) === 'available';

  const filteredModels = useMemo(() => {
    const q = query.trim().toLowerCase();
    return activePlatform.defaultModels.filter((m) => !q || m.toLowerCase().includes(q));
  }, [activePlatform, query]);

  const lang = (i18n.language || 'zh-CN').toLowerCase();
  const effortLabel = (opt: (typeof EFFORT_OPTIONS)[number]) =>
    lang.startsWith('zh') ? opt.zh : lang.startsWith('ja') ? opt.ja : opt.en;

  return (
    <div
      data-testid="agent-engine-picker"
      className="flex flex-col overflow-hidden rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)]"
    >
      {/* Search + Refresh Header */}
      <div className="flex items-center gap-2 border-b border-[var(--dcc-divider)] px-3 py-2">
        <Search size={13} className="shrink-0 text-[var(--dcc-muted)]" />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t('guidance.enginePicker.searchPlaceholder')}
          className="min-w-0 flex-1 bg-transparent text-[12.5px] text-[var(--dcc-text)] placeholder:text-[var(--dcc-muted)]"
        />
        {onRefresh && (
          <button
            type="button"
            onClick={onRefresh}
            title={t('guidance.common.refresh')}
            aria-label={t('guidance.common.refresh')}
            className="grid h-6 w-6 shrink-0 place-items-center rounded-md text-[var(--dcc-muted)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
          >
            <RefreshCw size={12.5} />
          </button>
        )}
      </div>

      {/* Responsive Body: horizontal platform strip on narrow DCC docks; crisp 3-col on desktop */}
      <div
        className={
          compact
            ? 'flex flex-col'
            : 'grid grid-cols-1 sm:grid-cols-[48px_minmax(0,1fr)_116px]'
        }
      >
        {/* Left / Top Platform Icon Rail (ZERO thick scrollbar) */}
        <div
          data-dcc-slot="picker-column"
          className={
            compact
              ? 'dcc-scroll-none flex items-center gap-1.5 overflow-x-auto border-b border-[var(--dcc-divider)] px-2.5 py-2'
              : 'dcc-scroll-none flex max-h-[212px] flex-row items-center gap-1 overflow-x-auto border-b border-[var(--dcc-divider)] p-1.5 sm:flex-col sm:overflow-y-auto sm:border-b-0 sm:border-r'
          }
        >
          {AGENT_PLATFORM_CATALOG.map((entry) => {
            const active = entry.id === activePlatform.id;
            const installed = status(entry.id) === 'available';
            return (
              <button
                key={entry.id}
                type="button"
                data-testid={`engine-platform-${entry.id}`}
                onClick={() =>
                  onChange({
                    ...value,
                    platformId: entry.id,
                    model: entry.defaultModels[0] ?? '',
                  })
                }
                title={`${entry.name}${installed ? '' : ` (${t(`guidance.assistant.${status(entry.id)}`)})`}`}
                aria-label={entry.name}
                className={`grid h-[32px] w-[32px] shrink-0 place-items-center rounded-[8px] font-mono-tabular text-[11.5px] font-bold transition-colors ${
                  active
                    ? 'bg-[var(--dcc-active)] ring-1 ring-[var(--dcc-border-strong)]'
                    : 'hover:bg-[var(--dcc-hover)]'
                } ${installed ? '' : 'opacity-45'}`}
                style={{ color: installed ? entry.accentColor : 'var(--dcc-muted)' }}
              >
                {entry.short}
              </button>
            );
          })}
        </div>

        {/* Middle Model List */}
        <div
          data-dcc-slot="picker-column"
          className={`dcc-scroll-thin flex max-h-[212px] min-w-0 flex-col gap-0.5 overflow-y-auto p-1.5 ${
            compact ? 'border-b border-[var(--dcc-divider)]' : 'border-b border-[var(--dcc-divider)] sm:border-b-0 sm:border-r'
          }`}
        >
          {activeInstalled ? (
            filteredModels.length > 0 ? (
              filteredModels.map((model) => {
                const selected = value.model === model;
                return (
                  <button
                    key={model}
                    type="button"
                    onClick={() => onChange({ ...value, model })}
                    className={`flex w-full items-center justify-between gap-2 rounded-[7px] px-2.5 py-2 text-left text-[12.5px] transition-colors ${
                      selected
                        ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                        : 'text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
                    }`}
                  >
                    <span className="min-w-0 flex-1 truncate">{model}</span>
                    {selected && <Check size={13} className="shrink-0 text-[var(--dcc-text)]" />}
                  </button>
                );
              })
            ) : (
              <div className="px-3 py-5 text-center text-[12px] text-[var(--dcc-muted)]">
                {t('guidance.enginePicker.noModels')}
              </div>
            )
          ) : (
            <div className="flex flex-col items-start gap-2.5 px-3 py-4">
              <div className="text-[13px] font-semibold text-[var(--dcc-text)]">
                {activePlatform.name} · {t(`guidance.assistant.${status(activePlatform.id)}`)}
              </div>
              {status(activePlatform.id) === 'missing' && (
                <>
                  <p className="text-[11.5px] leading-[1.55] text-[var(--dcc-muted)]">
                    {t('guidance.enginePicker.missingHint')}
                  </p>
                  <button
                    type="button"
                    data-testid={`engine-download-${activePlatform.id}`}
                    onClick={() => void openExternalUrl(activePlatform.downloadUrl)}
                    className="inline-flex h-[30px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[8px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] px-3 text-[12px] font-medium text-[var(--dcc-text)] transition-colors hover:bg-[var(--dcc-active)]"
                  >
                    <span>{t('guidance.common.officialDownload')}</span>
                    <ExternalLink size={11.5} className="shrink-0" />
                  </button>
                </>
              )}
            </div>
          )}
        </div>

        {/* Right Reasoning Strength Column */}
        <div
          data-dcc-slot="picker-column"
          className={
            compact
              ? 'flex flex-wrap items-center gap-1 p-2'
              : 'dcc-scroll-none flex max-h-[212px] flex-row flex-wrap gap-1 overflow-y-auto p-1.5 sm:flex-col sm:flex-nowrap'
          }
        >
          {!compact && (
            <div className="hidden px-2 py-1 text-[10.5px] font-medium text-[var(--dcc-muted)] sm:block">
              {t('guidance.enginePicker.effortTitle')}
            </div>
          )}
          {EFFORT_OPTIONS.map((opt) => {
            const selected = value.effort === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => onChange({ ...value, effort: opt.id })}
                className={`flex items-center justify-between gap-2 rounded-[7px] px-2.5 py-1.5 text-left text-[12px] transition-colors ${
                  selected
                    ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                    : 'text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
                }`}
              >
                <span className="truncate">{effortLabel(opt)}</span>
                {selected && <Check size={12} className="shrink-0 text-[var(--dcc-text)]" />}
              </button>
            );
          })}
        </div>
      </div>

      {/* Footer: Chat vs Terminal Open Mode */}
      <div className="flex items-center justify-between gap-3 border-t border-[var(--dcc-divider)] px-3 py-2 text-[12px] text-[var(--dcc-muted)]">
        <span className="shrink-0 whitespace-nowrap">{t('guidance.enginePicker.openMode')}</span>
        <div className="inline-flex shrink-0 rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-sidebar)] p-0.5">
          {(['chat', 'terminal'] as const).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => onChange({ ...value, openMode: m })}
              className={`whitespace-nowrap rounded-[6px] px-2.5 py-1 text-[11.5px] transition-colors ${
                value.openMode === m
                  ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                  : 'text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]'
              }`}
            >
              {m === 'chat'
                ? t('guidance.enginePicker.modeChat')
                : t('guidance.enginePicker.modeTerminal')}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
