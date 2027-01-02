import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, ChevronDown, RefreshCw } from 'lucide-react';
import { DccBrandLogo } from '../DccBrandLogo';
import {
  CREATIVE_GOALS,
  FIRST_TASK_STATUS_COPY,
  creativeGoalById,
  deriveDetectedApps,
  firstTaskPrompt,
  pickLocalized,
  type CreativeGoalId,
} from '../../lib/goalFirstOnboarding';
import { useAssistantReadiness } from '../../lib/useAssistantReadiness';
import { firstTaskAdmission, firstTaskReplyReceived } from '../../lib/firstUse';
import { useGuidanceStore } from '../../stores/useGuidanceStore';
import { useProactiveAgentStore } from '../../stores/useProactiveAgentStore';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import { scanDccInstallations } from '../../api/workbenchCommands';
import { executeGuidanceAction } from '../../lib/guidanceActions';

const pill = 'inline-flex h-[30px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 text-[11.5px] text-[var(--dcc-secondary)] transition-colors hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]';

export function GoalFirstIntro() {
  const { t } = useTranslation();
  return (
    <div className="rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-4 py-3">
      <p className="text-[13px] font-medium leading-[1.55] text-[var(--dcc-text)]">
        {t('guidance.wizard.goalFirstIntro')}
      </p>
      <p className="mt-1 text-[11.5px] leading-[1.5] text-[var(--dcc-muted)]">
        {t('guidance.wizard.goalFirstHint')}
      </p>
    </div>
  );
}

export function GoalPicker({
  selected,
  onSelect,
}: {
  selected: CreativeGoalId | null;
  onSelect: (goal: CreativeGoalId) => void;
}) {
  const { t, i18n } = useTranslation();
  return (
    <section className="space-y-2.5" aria-labelledby="goal-first-picker-title">
      <h2 id="goal-first-picker-title" className="text-[13px] font-medium text-[var(--dcc-text)]">
        {t('guidance.wizard.goal')}
      </h2>
      <div className="grid gap-2.5 sm:grid-cols-2">
        {CREATIVE_GOALS.map((goal) => {
          const active = selected === goal.id;
          return (
            <button
              key={goal.id}
              type="button"
              data-testid={`onboarding-goal-${goal.id}`}
              aria-pressed={active}
              onClick={() => onSelect(goal.id)}
              className={`flex min-w-0 items-start gap-2.5 rounded-[12px] border p-3 text-left transition-colors ${
                active
                  ? 'border-[var(--dcc-text)] bg-[var(--dcc-active)]'
                  : 'border-[var(--dcc-card-border)] bg-[var(--dcc-card)] hover:border-[var(--dcc-border-strong)]'
              }`}
            >
              <span className="min-w-0 flex-1">
                <span className="block text-[13.5px] font-semibold text-[var(--dcc-text)]">
                  {pickLocalized(goal.title, i18n.language)}
                </span>
                <span className="mt-1 block text-[11.5px] leading-[1.5] text-[var(--dcc-muted)]">
                  {pickLocalized(goal.summary, i18n.language)}
                </span>
              </span>
              <span
                className={`mt-0.5 grid h-[18px] w-[18px] shrink-0 place-items-center rounded-full border ${
                  active
                    ? 'border-[var(--dcc-ink-btn)] bg-[var(--dcc-ink-btn)] text-[var(--dcc-ink-btn-fg)]'
                    : 'border-[var(--dcc-border-strong)] text-transparent'
                }`}
              >
                <Check size={11} strokeWidth={2.8} />
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}

export function DetectedAppsPanel({ onOpenSetup }: { onOpenSetup: (dccId: string) => void }) {
  const { t } = useTranslation();
  const detected = useProactiveAgentStore(s => s.detectedDccs);
  const instances = useWorkbenchStore(s => s.instances);
  const refreshLiveDccsAndFiles = useWorkbenchStore(s => s.refreshLiveDccsAndFiles);
  const rows = useMemo(
    () => deriveDetectedApps({
      detected,
      onlineInstances: instances.filter(i => i.online === true).map(i => i.dccApp),
      offlineInstances: instances.filter(i => i.online === false).map(i => i.dccApp),
      t,
    }),
    [detected, instances, t],
  );

  return (
    <section className="space-y-2.5" aria-labelledby="goal-first-apps-title">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="goal-first-apps-title" className="text-[13px] font-medium text-[var(--dcc-text)]">
          {t('guidance.wizard.step2Title')}
        </h2>
        <button type="button" data-testid="onboarding-redetect-apps" className={pill}
          onClick={() => {
            void refreshLiveDccsAndFiles();
            void scanDccInstallations().then(items => {
              if (items.length) useProactiveAgentStore.setState({ detectedDccs: items });
            }).catch(() => undefined);
          }}>
          <RefreshCw size={12} />
          <span>{t('guidance.wizard.pluginStateRecovery')}</span>
        </button>
      </div>
      {rows.length === 0 ? (
        <p className="rounded-[10px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-3.5 py-2.5 text-[12.5px] text-[var(--dcc-muted)]">
          {t('guidance.wizard.pluginStateNoEditor')}
        </p>
      ) : (
        <div className="space-y-1.5">
          {rows.map(row => (
            <div key={row.id} data-testid={`onboarding-app-${row.id}`} data-app-state={row.state}
              className="flex min-w-0 items-center justify-between gap-2 rounded-[10px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-3 py-2">
              <span className="flex min-w-0 items-center gap-2">
                <DccBrandLogo dccApp={row.id} size={15} />
                <span className="min-w-0 truncate text-[12.5px] font-medium text-[var(--dcc-text)]">
                  {row.name}
                </span>
              </span>
              <span className="flex shrink-0 items-center gap-2">
                <span className="whitespace-nowrap text-[11.5px] text-[var(--dcc-secondary)]">
                  {row.label}
                </span>
                {row.setupAvailable && (
                  <button type="button" data-testid={`onboarding-app-setup-${row.id}`}
                    className={pill} onClick={() => onOpenSetup(row.id)}>
                    {t('guidance.wizard.pluginStateSetup')}
                  </button>
                )}
              </span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

export function FirstTaskPanel({
  goal,
  onRun,
}: {
  goal: CreativeGoalId | null;
  onRun?: () => void;
}) {
  const { t, i18n } = useTranslation();
  const readiness = useAssistantReadiness(true);
  const instances = useWorkbenchStore(s => s.instances);
  const priorReply = useGuidanceStore(s => Boolean(s.checklistFlags.verifiedFirstTask));
  const replied = useWorkbenchStore(s => firstTaskReplyReceived(s.threads)) || priorReply;
  const admission = firstTaskAdmission(useWorkbenchStore());
  const targetId = admission.ready && admission.intent.target?.kind === 'instance'
    ? admission.intent.target.binding.id : undefined;
  const target = instances.find(row => row.id === targetId);
  const [running, setRunning] = useState(false);
  const [launched, setLaunched] = useState(false);
  const available = !readiness.checking && !readiness.failed && admission.ready;

  const runFirstTask = () => {
    if (running || !available) return;
    setRunning(true);
    setLaunched(true);
    if (onRun) onRun();
    else executeGuidanceAction({
      type: 'prefill_prompt',
      send: true,
      prompt: firstTaskPrompt(creativeGoalById(goal), i18n.language),
    });
    window.setTimeout(() => setRunning(false), 1500);
  };

  return (
    <section className="space-y-2.5" aria-labelledby="goal-first-task-title">
      <h2 id="goal-first-task-title" className="text-[13px] font-medium text-[var(--dcc-text)]">
        {t('guidance.wizard.firstTaskTitle')}
      </h2>
      <p className="text-[12px] leading-[1.55] text-[var(--dcc-secondary)]">
        {t('guidance.wizard.firstTaskDesc')}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" data-testid="onboarding-first-task-btn"
          disabled={!available || running}
          onClick={runFirstTask}
          className="inline-flex h-[34px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[9px] bg-[var(--dcc-ink-btn)] px-3.5 text-[12.5px] font-semibold text-[var(--dcc-ink-btn-fg)] transition-opacity hover:opacity-90 disabled:opacity-60">
          {running ? t('guidance.wizard.firstTaskRunning') : t('guidance.wizard.firstTaskButton')}
        </button>
        <button type="button" data-testid="onboarding-first-task-recovery" className={pill}
          onClick={() => executeGuidanceAction({ type: 'open_wizard', step: admission.ready === false ? admission.step : 3 })}>
          {pickLocalized(FIRST_TASK_STATUS_COPY.recovery, i18n.language)}
        </button>
      </div>
      {replied && (
        <div data-testid="onboarding-first-task-unverified" role="status"
          className="rounded-[10px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-3.5 py-2.5 text-[12px] leading-[1.5] text-[var(--dcc-secondary)]">
          <div className="font-medium text-[var(--dcc-text)]">{pickLocalized(FIRST_TASK_STATUS_COPY.replied, i18n.language)}</div>
          <div className="mt-0.5">{pickLocalized(FIRST_TASK_STATUS_COPY.unverified, i18n.language)}</div>
        </div>
      )}
      {!replied && launched && (
        <p role="status" className="text-[11.5px] text-[var(--dcc-muted)]">
          {pickLocalized(FIRST_TASK_STATUS_COPY.pending, i18n.language)}
        </p>
      )}
      {!available && (
        <p role="status" className="text-[11.5px] text-[var(--dcc-warning)]">
          {t('guidance.wizard.firstTaskUnavailable')}
        </p>
      )}
      <p className="text-[11.5px] leading-[1.5] text-[var(--dcc-muted)]">
        {instances.filter(i => i.online === true).length > 0
          ? [t('guidance.wizard.pluginStateCallable'), target?.name].filter(Boolean).join(' · ')
          : t('guidance.wizard.pluginStateContinue')}
      </p>
    </section>
  );
}
