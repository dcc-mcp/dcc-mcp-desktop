import { useMemo, useState } from 'react';
import { CalendarClock, Loader2, Sparkles, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { normalizeDccKey } from '../DccBrandLogo';
import { isProactiveTurn } from '../../lib/autonomy';
import { buildDailyAutomationPrompt, buildDailyReflectionPrompt, evaluateConversationNudges } from '../../lib/proactiveNudges';
import { useProactiveAgentStore } from '../../stores/useProactiveAgentStore';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import type { WorkbenchThread } from '../../types/workbench';

/** A local suggestion in the transcript, not an agent message or a run. */
export function ContextualDccQuestion({ thread, busy }: { thread?: WorkbenchThread | null; busy: boolean }) {
  const { t } = useTranslation();
  const preferences = useProactiveAgentStore(s => s.preferences);
  const detectedDccs = useProactiveAgentStore(s => s.detectedDccs);
  const agentPushedDcc = useProactiveAgentStore(s => s.agentPushedDcc);
  const runningDccWindows = useWorkbenchStore(s => s.runningDccWindows);
  const liveInstances = useWorkbenchStore(s => s.instances);
  const openSetup = useWorkbenchStore(s => s.openDccSetupDrawer);
  const snooze = useProactiveAgentStore(s => s.snoozeKey);
  const dismiss = useProactiveAgentStore(s => s.dismissDccForever);
  const turn = thread?.turns.at(-1);
  if (!thread || thread.isDraft || thread.personalPlaceholder || busy || thread.running ||
      thread.activeRunId || thread.runReview || !turn || turn.streaming || turn.localUnsent ||
      turn.kind === 'fresh-start' || isProactiveTurn(turn) || !turn.userText.trim()) return null;

  // The captured intent, rather than the display labels in dccRefs, owns
  // the current turn's scope. An unavailable, instance-specific or unbound
  // intention must not be upgraded into general app setup.
  const target = turn.dccRun?.target;
  const relevant = turn.dccRun
    ? new Set(target?.kind === 'app' ? [target.app] : [])
    : new Set([
        ...turn.dccRefs.filter(ref => ref.startsWith('dcc-target:')).map(ref => normalizeDccKey(ref.slice('dcc-target:'.length))),
        ...(thread.boundDccId ? [normalizeDccKey(thread.boundDccId)] : []),
      ]);
  if (relevant.size !== 1) return null;
  const nudge = evaluateConversationNudges({
    preferences: { ...preferences, enableDailyReflectionPrompt: false },
    detectedDccs: detectedDccs ?? [],
    runningDccWindows: runningDccWindows ?? [],
    liveInstances: liveInstances ?? [],
    agentPushedDcc,
    threads: [],
    automations: [],
  }).find(item => item.kind === 'new_dcc_detected');
  if (!nudge) return null;
  const app = [nudge.primaryDcc, ...nudge.additionalDccs].find(item => relevant.has(item.dccId));
  if (!app) return null;
  const running = runningDccWindows?.some(win => normalizeDccKey(win.dccApp) === app.dccId);
  return (
    <aside key={JSON.stringify([thread.id, app.dccId])} data-testid="contextual-dcc-question"
      aria-label={t('proactive.newDcc.contextLabel')}
      className="min-w-0 text-[13px] leading-relaxed text-[var(--dcc-secondary)]">
      <p>{t(running ? 'proactive.newDcc.contextRunning' : 'proactive.newDcc.contextAvailable', { dcc: app.displayName })}</p>
      <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1">
        <button type="button" className="shrink-0 whitespace-nowrap text-[var(--dcc-link)] hover:underline"
          data-testid="proactive-dcc-authorize-btn" onClick={() => {
            snooze('dcc:' + app.dccId);
            void openSetup(app.dccId);
          }}>{t('proactive.newDcc.viewSetup')}</button>
        <button type="button" className="shrink-0 whitespace-nowrap hover:underline"
          data-testid="proactive-dcc-snooze-btn" onClick={() => snooze('dcc:' + app.dccId)}>
          {t('proactive.common.remindLater')}
        </button>
        <button type="button" className="shrink-0 whitespace-nowrap hover:underline"
          data-testid="proactive-dcc-never-btn" onClick={() => dismiss(app.dccId)}>
          {t('proactive.newDcc.neverAskApp')}
        </button>
      </div>
    </aside>
  );
}

export function ProactiveAgentCardStrip() {
  const { t, i18n } = useTranslation();
  const [creatingAutomation, setCreatingAutomation] = useState(false);

  const preferences = useProactiveAgentStore((s) => s.preferences);
  const forceReflectionPreview = useProactiveAgentStore((s) => s.forceReflectionPreview);
  const dismissReflectionToday = useProactiveAgentStore((s) => s.dismissReflectionToday);

  const threads = useWorkbenchStore((s) => s.threads);
  const automations = useWorkbenchStore((s) => s.automations);
  const leadAgentId = useWorkbenchStore((s) => s.leadAgentId);
  const sendPrompt = useWorkbenchStore((s) => s.sendPrompt);
  const saveAutomationJob = useWorkbenchStore((s) => s.saveAutomationJob);
  const showToast = useWorkbenchStore((s) => s.showToast);

  const nudges = useMemo(
    () =>
      evaluateConversationNudges({
        preferences,
        detectedDccs: [],
        runningDccWindows: [],
        liveInstances: [],
        threads: threads ?? [],
        automations: automations ?? [],
        forceReflection: forceReflectionPreview,
      }),
    [
      preferences,
      threads,
      automations,
      forceReflectionPreview,
    ],
  );

  const active = nudges.find(nudge => nudge.kind === 'daily_reflection_automation');
  if (!active) return null;
  const locale = i18n?.resolvedLanguage || i18n?.language || 'zh-CN';

  return (
    <section
      aria-label={t('proactive.stripAriaLabel')}
      data-testid="proactive-agent-card-strip"
      data-nudge-kind={active.kind}
      className="min-w-0 w-full"
    >
      <div className="rounded-[12px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] px-3.5 py-2.5 text-[var(--dcc-text)]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <Sparkles size={14} className="shrink-0 text-[var(--dcc-link)]" />
            <span className="text-[12px] font-semibold text-[var(--dcc-text)]">
              {t('proactive.reflection.badge')}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              data-testid="proactive-nudge-dismiss"
              aria-label={t('proactive.common.dismiss')}
              onClick={() => dismissReflectionToday()}
              className="grid h-6 w-6 place-items-center rounded-md text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
            >
              <X size={12.5} />
            </button>
          </div>
        </div>
        <div className="mt-1.5 space-y-2">
          <p className="text-[12.5px] leading-[1.5] text-[var(--dcc-secondary)]">
            {t('proactive.reflection.prompt', {
              threads: Math.max(1, active.activity.activeThreadCount),
              topics:
                active.activity.topics.length > 0
                  ? active.activity.topics.slice(0, 2).join(' / ')
                  : t('proactive.reflection.fallbackTopic'),
              time: active.preferredTime,
            })}
          </p>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              data-testid="proactive-reflection-summarize-btn"
              onClick={() => {
                const prompt = buildDailyReflectionPrompt(active.activity, locale);
                dismissReflectionToday();
                void sendPrompt(prompt);
              }}
              className="inline-flex h-[28px] items-center gap-1.5 whitespace-nowrap rounded-[8px] bg-[var(--dcc-ink-btn)] px-3 text-[11.5px] font-semibold text-[var(--dcc-ink-btn-fg)] transition-opacity hover:opacity-90"
            >
              <Sparkles size={12} />
              <span>{t('proactive.reflection.summarizeNow')}</span>
            </button>
            <button
              type="button"
              data-testid="proactive-reflection-automate-btn"
              disabled={creatingAutomation}
              onClick={() => {
                setCreatingAutomation(true);
                const jobName = t('proactive.reflection.automationJobName', {
                  time: active.preferredTime,
                });
                const prompt = buildDailyAutomationPrompt(active.preferredTime, locale);
                void saveAutomationJob({
                  name: jobName,
                  agentId: leadAgentId || 'voxy-lead',
                  scheduleExpr: active.cronExpr,
                  scheduleLabel: `${active.preferredTime} daily`,
                  prompt,
                  enabled: true,
                })
                  .then((created) => {
                    if (!created) return;
                    dismissReflectionToday();
                    showToast(
                      t('proactive.reflection.automationCreatedToast', {
                        time: active.preferredTime,
                      }),
                    );
                  })
                  .finally(() => {
                    setCreatingAutomation(false);
                  });
              }}
              className="inline-flex h-[28px] items-center gap-1 whitespace-nowrap rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 text-[11.5px] text-[var(--dcc-secondary)] hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)] disabled:opacity-50"
            >
              {creatingAutomation ? (
                <Loader2 size={11.5} className="motion-safe:animate-spin" />
              ) : (
                <CalendarClock size={11.5} />
              )}
              <span>
                {t('proactive.reflection.createDailyAutomation', {
                  time: active.preferredTime,
                })}
              </span>
            </button>
            <button
              type="button"
              data-testid="proactive-reflection-dismiss-btn"
              onClick={() => dismissReflectionToday()}
              className="inline-flex h-[28px] items-center whitespace-nowrap rounded-[8px] px-2 text-[11px] text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
            >
              {t('proactive.reflection.skipToday')}
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
