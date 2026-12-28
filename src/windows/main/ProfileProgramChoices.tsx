import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, RefreshCw } from 'lucide-react';
import { ExternalSourceIcon } from '../../components/ExternalSourceIcon';
import { BUILT_IN_RUNTIME_OPTIONS, type PersonalAgentBackend, type RuntimeStatus } from '../../lib/runtimeCatalog';

interface ProfileProgramChoicesProps {
  selected: PersonalAgentBackend;
  switching: PersonalAgentBackend | null;
  statuses: ReadonlyMap<PersonalAgentBackend, RuntimeStatus>;
  checking: boolean;
  onChoose: (id: PersonalAgentBackend) => Promise<void>;
}

export function ProfileProgramChoices({
  selected, switching, statuses, checking, onChoose,
}: ProfileProgramChoicesProps) {
  const { t } = useTranslation();
  const title = useId();
  const hint = useId();
  return (
    <section className="dcc-profile-program-panel min-w-0 space-y-2">
      <h3 id={title} className="text-[14px] font-semibold leading-5 text-[var(--dcc-text)]">
        {t('agentProfile.programs')}
      </h3>
      <div role="group" aria-labelledby={title} aria-describedby={hint}
        data-testid="profile-runtime-options" className="dcc-profile-programs">
        {BUILT_IN_RUNTIME_OPTIONS.map(option => {
          const status = statuses.get(option.id);
          const current = selected === option.id;
          const busy = switching === option.id;
          const available = status?.selectable === true;
          const state = busy ? t('agentProfile.switching')
            : status?.status === 'checking' ? t('agentProfile.checking')
            : t('runtimePicker.' + (status?.status ?? 'unknown'));
          const label = option.label + ' · ' + state;
          return (
            <button key={option.id} type="button" data-testid={'profile-runtime-' + option.id}
              aria-pressed={current} aria-busy={busy} aria-label={label} title={label}
              disabled={Boolean(switching) || !available} onClick={() => void onChoose(option.id)}
              className={`rounded-lg border text-left transition-colors disabled:cursor-not-allowed ${
                current ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)]'
                  : 'border-[var(--dcc-card-border)] bg-[var(--dcc-card)] enabled:hover:border-[var(--dcc-border-strong)] enabled:hover:bg-[var(--dcc-hover)]'
              }`}>
              <span className="text-[13px] font-semibold leading-5 text-[var(--dcc-text)]">
                <span aria-hidden className="shrink-0"><ExternalSourceIcon source={option.id} size={16} /></span>
                <span className="min-w-0">{option.label}</span>
              </span>
              <span className="dcc-profile-program-status text-[12px] leading-4 text-[var(--dcc-secondary)]">
                <span className="min-w-0">{state}</span>
                {busy ? <RefreshCw size={14} aria-hidden className="shrink-0 motion-safe:animate-spin" />
                  : current && <Check size={16} aria-hidden className="shrink-0 text-[var(--dcc-text)]" />}
              </span>
            </button>
          );
        })}
      </div>
      <p id={hint} className="text-[12px] leading-4 text-[var(--dcc-secondary)]">
        {checking ? t('agentProfile.checkingApps') : t('agentProfile.programHint')}
      </p>
    </section>
  );
}
