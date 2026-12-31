import { ChevronDown } from 'lucide-react';
import { RemoteDisplayIcon } from '@auroraview/icons/ui/remote-display';
import { useTranslation } from 'react-i18next';
import { DccBrandLogo } from '../DccBrandLogo';

export interface ViewportSource {
  key: string;
  dccApp: string;
  pid?: number;
  label: string;
  scene?: string;
  online: boolean;
  mcpConnected: boolean;
}

function sourceLabel(choice: ViewportSource) {
  const pid = choice.pid && !choice.label.includes('#' + choice.pid) ? ' #' + choice.pid : '';
  return choice.label + pid;
}

/** Both presentations choose the exact live record. No implicit selection on refresh. */
export function ViewportSources({ choices, activeKey, onSelect }: {
  choices: readonly ViewportSource[];
  activeKey?: string;
  onSelect: (app: string, title: string, pid?: number) => void;
}) {
  const { t } = useTranslation();
  const select = (choice: ViewportSource) =>
    onSelect(choice.dccApp, sourceLabel(choice), choice.pid);
  const active = choices.find(choice => choice.key === activeKey);
  if (!choices.length) {
    return (
      <span data-testid="viewport-standby-status" title={t('viewport.standby')}
        className="inline-flex h-[24px] min-w-0 items-center gap-1.5 rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 font-mono-tabular text-[10.5px] text-[var(--dcc-muted)]">
        <RemoteDisplayIcon decorative size={11} className="shrink-0 opacity-75" />
        <span className="min-w-0 flex-1 truncate">{t('viewport.standby')}</span>
      </span>
    );
  }
  return (
    <div className="dcc-viewport-sources min-w-0 flex-1">
      <label className="dcc-viewport-source-picker relative hidden h-6 min-w-0 items-center gap-2 rounded-md border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-1.5 text-[var(--dcc-text)] focus-within:ring-1 focus-within:ring-[var(--dcc-focus-border)]">
        <span className="min-w-0 flex-1 truncate">{active ? sourceLabel(active) : t('viewport.selectSource')}</span>
        <ChevronDown size={11} className="shrink-0" />
        <select data-testid="viewport-source-select" aria-label={t('viewport.selectSource')}
          title={active ? sourceLabel(active) : t('viewport.selectSource')}
          className="absolute inset-0 h-full w-full min-w-0 cursor-pointer opacity-0"
          value={active?.key ?? ''}
          onChange={event => {
            const choice = choices.find(row => row.key === event.target.value);
            if (choice) select(choice);
          }}>
          {!active && <option value="" disabled>{t('viewport.selectSource')}</option>}
          {choices.map(choice => (
            <option key={choice.key} value={choice.key}>{sourceLabel(choice)}</option>
          ))}
        </select>
      </label>
      <div className="dcc-viewport-source-list flex min-w-0 items-center gap-1 overflow-x-auto">
        {choices.map(choice => (
          <button key={choice.key} type="button" data-dcc-pid={choice.pid ?? ''}
            aria-pressed={choice.key === active?.key} onClick={() => select(choice)}
            title={sourceLabel(choice) + (choice.scene ? ' · ' + choice.scene : '')}
            className={`inline-flex h-[24px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2 text-[11px] transition-colors ${
              choice.key === active?.key
                ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                : 'border-transparent text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-secondary)]'
            }`}>
            <DccBrandLogo dccApp={choice.dccApp} size={12} />
            <span>{sourceLabel(choice)}</span>
            {choice.online && (
              <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                choice.mcpConnected ? 'bg-[var(--dcc-connected)]' : 'bg-[var(--dcc-deferred)]'
              }`} />
            )}
          </button>
        ))}
      </div>
    </div>
  );
}
