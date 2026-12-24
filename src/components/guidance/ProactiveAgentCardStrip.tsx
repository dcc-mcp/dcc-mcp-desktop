import { useMemo, useState } from 'react';
import {
  CalendarClock,
  ChevronLeft,
  ChevronRight,
  Loader2,
  PlugZap,
  Sparkles,
  X,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { DccBrandLogo } from '../DccBrandLogo';
import {
  buildDailyAutomationPrompt,
  buildDailyReflectionPrompt,
  evaluateConversationNudges,
} from '../../lib/proactiveNudges';
import { useProactiveAgentStore } from '../../stores/useProactiveAgentStore';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';

export function ProactiveAgentCardStrip() {
  const { t, i18n } = useTranslation();
  const [cursorIndex, setCursorIndex] = useState(0);
  const [creatingAutomation, setCreatingAutomation] = useState(false);

  const preferences = useProactiveAgentStore((s) => s.preferences);
  const detectedDccs = useProactiveAgentStore((s) => s.detectedDccs);
  const agentPushedDcc = useProactiveAgentStore((s) => s.agentPushedDcc);
  const forceReflectionPreview = useProactiveAgentStore((s) => s.forceReflectionPreview);
  const dismissDccForever = useProactiveAgentStore((s) => s.dismissDccForever);
  const snoozeKey = useProactiveAgentStore((s) => s.snoozeKey);
  const dismissReflectionToday = useProactiveAgentStore((s) => s.dismissReflectionToday);

  const runningDccWindows = useWorkbenchStore((s) => s.runningDccWindows);
  const liveInstances = useWorkbenchStore((s) => s.instances);
  const threads = useWorkbenchStore((s) => s.threads);
  const automations = useWorkbenchStore((s) => s.automations);
  const leadAgentId = useWorkbenchStore((s) => s.leadAgentId);
  const openDccSetupDrawer = useWorkbenchStore((s) => s.openDccSetupDrawer);
  const sendPrompt = useWorkbenchStore((s) => s.sendPrompt);
  const saveAutomationJob = useWorkbenchStore((s) => s.saveAutomationJob);
  const showToast = useWorkbenchStore((s) => s.showToast);

  const nudges = useMemo(
    () =>
      evaluateConversationNudges({
        preferences,
        detectedDccs: detectedDccs ?? [],
        runningDccWindows: runningDccWindows ?? [],
        liveInstances: liveInstances ?? [],
        agentPushedDcc,
        threads: threads ?? [],
        automations: automations ?? [],
        forceReflection: forceReflectionPreview,
      }),
    [
      preferences,
      detectedDccs,
      runningDccWindows,
      liveInstances,
      agentPushedDcc,
      threads,
      automations,
      forceReflectionPreview,
    ],
  );

  if (nudges.length === 0) return null;

  const safeIndex = Math.min(cursorIndex, nudges.length - 1);
  const active = nudges[safeIndex];
  const locale = i18n?.resolvedLanguage || i18n?.language || 'zh-CN';

  return (
    <section
      aria-label={t('proactive.stripAriaLabel')}
      data-testid="proactive-agent-card-strip"
      data-nudge-kind={active.kind}
      className="mx-auto mb-2 w-full max-w-[min(780px,96%)] px-3 sm:px-4 xl:max-w-[820px]"
    >
      <div className="rounded-[12px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] px-3.5 py-2.5 text-[var(--dcc-text)]">
        {/* Compact Header Row: Persona Badge + Pager + Dismiss */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            {active.kind === 'new_dcc_detected' ? (
              <DccBrandLogo dccApp={active.primaryDcc.dccId} size={14} />
            ) : (
              <Sparkles size={14} className="shrink-0 text-[var(--dcc-link)]" />
            )}
            <span className="truncate text-[11.5px] font-semibold text-[var(--dcc-text)]">
              {active.kind === 'new_dcc_detected'
                ? t('proactive.newDcc.badge')
                : t('proactive.reflection.badge')}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {nudges.length > 1 && (
              <div className="mr-1 inline-flex items-center gap-0.5 rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-1 py-0.5 font-mono-tabular text-[10px] text-[var(--dcc-muted)]">
                <button
                  type="button"
                  data-testid="proactive-nudge-prev"
                  aria-label={t('proactive.common.prev')}
                  onClick={() =>
                    setCursorIndex((idx) => (idx - 1 + nudges.length) % nudges.length)
                  }
                  className="grid h-4 w-4 place-items-center rounded-full hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
                >
                  <ChevronLeft size={10.5} />
                </button>
                <span className="px-1">
                  {safeIndex + 1}/{nudges.length}
                </span>
                <button
                  type="button"
                  data-testid="proactive-nudge-next"
                  aria-label={t('proactive.common.next')}
                  onClick={() => setCursorIndex((idx) => (idx + 1) % nudges.length)}
                  className="grid h-4 w-4 place-items-center rounded-full hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
                >
                  <ChevronRight size={10.5} />
                </button>
              </div>
            )}

            <button
              type="button"
              data-testid="proactive-nudge-dismiss"
              aria-label={t('proactive.common.dismiss')}
              onClick={() => {
                if (active.kind === 'new_dcc_detected') {
                  snoozeKey(`dcc:${active.primaryDcc.dccId}`);
                } else {
                  dismissReflectionToday();
                }
              }}
              className="grid h-6 w-6 place-items-center rounded-md text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
            >
              <X size={12.5} />
            </button>
          </div>
        </div>

        {/* Conversational Body + Chips + Consent Actions */}
        {active.kind === 'new_dcc_detected' && (
          <div className="mt-1.5 space-y-2">
            <p className="text-[12.5px] leading-[1.5] text-[var(--dcc-secondary)]">
              {active.additionalDccs.length > 0
                ? t('proactive.newDcc.promptMultiple', {
                    dcc: active.primaryDcc.version
                      ? `${active.primaryDcc.displayName} ${active.primaryDcc.version}`
                      : active.primaryDcc.displayName,
                    extra: active.additionalDccs.length,
                  })
                : t('proactive.newDcc.promptSingle', {
                    dcc: active.primaryDcc.version
                      ? `${active.primaryDcc.displayName} ${active.primaryDcc.version}`
                      : active.primaryDcc.displayName,
                  })}
            </p>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                data-testid="proactive-dcc-authorize-btn"
                onClick={() => {
                  void openDccSetupDrawer(active.primaryDcc.dccId);
                  showToast(
                    t('proactive.newDcc.openingSetupToast', {
                      dcc: active.primaryDcc.displayName,
                    }),
                  );
                }}
                className="inline-flex h-[28px] items-center gap-1.5 whitespace-nowrap rounded-[8px] bg-[var(--dcc-ink-btn)] px-3 text-[11.5px] font-semibold text-[var(--dcc-ink-btn-fg)] transition-opacity hover:opacity-90"
              >
                <PlugZap size={12} />
                <span>{t('proactive.newDcc.authorizeAction')}</span>
              </button>
              <button
                type="button"
                data-testid="proactive-dcc-snooze-btn"
                onClick={() => snoozeKey(`dcc:${active.primaryDcc.dccId}`)}
                className="inline-flex h-[28px] items-center whitespace-nowrap rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 text-[11.5px] text-[var(--dcc-secondary)] hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
              >
                {t('proactive.common.remindLater')}
              </button>
              <button
                type="button"
                data-testid="proactive-dcc-never-btn"
                onClick={() => dismissDccForever(active.primaryDcc.dccId)}
                className="inline-flex h-[28px] items-center whitespace-nowrap rounded-[8px] px-2 text-[11px] text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
              >
                {t('proactive.newDcc.neverAskApp')}
              </button>
            </div>
          </div>
        )}

        {active.kind === 'daily_reflection_automation' && (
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
        )}
      </div>
    </section>
  );
}
