import { Sparkles } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useProactiveAgentStore } from '../../stores/useProactiveAgentStore';

const DAILY_TIME_PRESETS = ['08:00', '09:00', '10:00', '18:00', '21:00'] as const;

/**
 * Settings card controlling the Personal Agent's proactive guidance behaviors:
 * newly installed DCC onboarding prompts, authorized background ecosystem hot-updates,
 * and end-of-day reflection / scheduled automation suggestions.
 */
export function ProactiveAgentSettingsCard() {
  const { t } = useTranslation();
  const preferences = useProactiveAgentStore((s) => s.preferences);
  const updatePreferences = useProactiveAgentStore((s) => s.updatePreferences);

  const toggleRows: Array<{
    key: 'enableNewDccPrompt' | 'enableEcosystemUpdatePrompt' | 'enableDailyReflectionPrompt';
    title: string;
    desc: string;
    testId: string;
  }> = [
    {
      key: 'enableNewDccPrompt',
      title: t('proactive.settings.newDccTitle'),
      desc: t('proactive.settings.newDccDesc'),
      testId: 'proactive-pref-new-dcc',
    },
    {
      key: 'enableEcosystemUpdatePrompt',
      title: t('proactive.settings.ecosystemUpdateTitle'),
      desc: t('proactive.settings.ecosystemUpdateDesc'),
      testId: 'proactive-pref-ecosystem-updates',
    },
    {
      key: 'enableDailyReflectionPrompt',
      title: t('proactive.settings.dailyReflectionTitle'),
      desc: t('proactive.settings.dailyReflectionDesc'),
      testId: 'proactive-pref-daily-reflection',
    },
  ];

  return (
    <section
      data-testid="proactive-agent-settings-card"
      className="space-y-3 rounded-[15px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-4"
    >
      <div className="space-y-0.5">
        <h2 className="flex items-center gap-1.5 text-[13.5px] font-semibold text-[var(--dcc-text)]">
          <Sparkles size={14.5} className="shrink-0 text-[var(--dcc-link)]" />
          <span>{t('proactive.settings.heading')}</span>
        </h2>
        <p className="text-[11.5px] text-[var(--dcc-muted)]">
          {t('proactive.settings.subtitle')}
        </p>
      </div>

      <div className="divide-y divide-[var(--dcc-divider)] rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3.5">
        {toggleRows.map((row) => {
          const checked = preferences[row.key];
          return (
            <div key={row.key} className="flex items-start justify-between gap-3 py-2.5">
              <div className="min-w-0">
                <div className="text-[12px] font-medium text-[var(--dcc-text)]">{row.title}</div>
                <p className="mt-0.5 text-[11px] leading-[1.45] text-[var(--dcc-muted)]">
                  {row.desc}
                </p>
              </div>
              <button
                type="button"
                role="switch"
                data-testid={row.testId}
                aria-checked={checked}
                aria-label={row.title}
                onClick={() => updatePreferences({ [row.key]: !checked })}
                className={`relative mt-0.5 inline-flex h-[22px] w-[40px] shrink-0 cursor-pointer items-center rounded-full border transition-colors ${
                  checked
                    ? 'border-[var(--dcc-link)] bg-[var(--dcc-link)]'
                    : 'border-[var(--dcc-card-border)] bg-[var(--dcc-card)]'
                }`}
              >
                <span
                  className={`inline-block h-[16px] w-[16px] transform rounded-full bg-[var(--dcc-canvas)] transition-transform ${
                    checked ? 'translate-x-[20px]' : 'translate-x-[2px]'
                  }`}
                />
              </button>
            </div>
          );
        })}

        <div className="flex flex-wrap items-center justify-between gap-2 py-2.5">
          <div className="min-w-0">
            <div className="text-[12px] font-medium text-[var(--dcc-text)]">
              {t('proactive.settings.dailyTimeTitle')}
            </div>
            <p className="mt-0.5 text-[11px] text-[var(--dcc-muted)]">
              {t('proactive.settings.dailyTimeDesc')}
            </p>
          </div>
          <div className="inline-flex flex-wrap items-center gap-1">
            {DAILY_TIME_PRESETS.map((preset) => (
              <button
                key={preset}
                type="button"
                data-testid={`proactive-daily-time-${preset.replace(':', '')}`}
                onClick={() => updatePreferences({ dailyBriefingTime: preset })}
                className={`h-[26px] rounded-[7px] border px-2 font-mono-tabular text-[11px] transition-colors ${
                  preferences.dailyBriefingTime === preset
                    ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] font-semibold text-[var(--dcc-text)]'
                    : 'border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]'
                }`}
              >
                {preset}
              </button>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
