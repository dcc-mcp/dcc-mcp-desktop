import { useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { MoreIcon } from '@auroraview/icons/ui';
import {
  CalendarClock,
  ChevronLeft,
  ChevronRight,
  Loader2,
  Sparkles,
  X,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { resolveDccCatalogEntry } from '../../config/dccCatalog';
import { DccBrandLogo } from '../DccBrandLogo';
import { AnchoredPopover } from '../ui/AnchoredPopover';
import {
  buildDailyAutomationPrompt,
  buildDailyReflectionPrompt,
  evaluateConversationNudges,
  type DetectedUnconfiguredDcc,
} from '../../lib/proactiveNudges';
import { useProactiveAgentStore } from '../../stores/useProactiveAgentStore';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import './proactiveAgentCardStrip.css';

function applicationLabel({ displayName, dccId, version }: DetectedUnconfiguredDcc) {
  const name = displayName.trim() || dccId;
  const release = version?.trim();
  if (!release) return name;

  // Scans may report either a bare version or a product-prefixed release name.
  const fold = (value: string) => value.toLowerCase().replace(/[\s_-]+/g, '');
  if (fold(name).endsWith(fold(release))) return name;
  const product = resolveDccCatalogEntry(dccId);
  const prefix = [product?.name, name, product?.shortName, dccId].find(
    part => part && release.toLowerCase().startsWith(part.toLowerCase()),
  );
  const suffix = prefix ? release.slice(prefix.length).replace(/^[\s_-]+/, '') : release;
  if (!suffix || fold(name).endsWith(fold(suffix))) return name;
  if (fold(release).includes(fold(name)) && !prefix) return release;
  return `${name} ${suffix}`;
}

function ConnectionInvitation({ app, extra, pager }: {
  app: DetectedUnconfiguredDcc;
  extra: number;
  pager: ReactNode;
}) {
  const { t } = useTranslation();
  const openSetup = useWorkbenchStore(s => s.openDccSetupDrawer);
  const snooze = useProactiveAgentStore(s => s.snoozeKey);
  const dismiss = useProactiveAgentStore(s => s.dismissDccForever);
  const strip = useRef<HTMLElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const [inline, setInline] = useState(false);
  const [menuFocus, setMenuFocus] = useState<'first' | 'last' | null>(null);
  const moreLabel = t('proactive.newDcc.moreActions', 'More reminder options');

  useLayoutEffect(() => {
    if (!strip.current || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      const wide = entry.contentRect.width >= 680;
      setInline(wide);
      if (wide) setMenuFocus(null);
    });
    observer.observe(strip.current);
    return () => observer.disconnect();
  }, []);

  const secondary = (
    <>
      <button
        type="button"
        data-testid="proactive-dcc-snooze-btn"
        role={inline ? undefined : 'menuitem'}
        tabIndex={inline ? undefined : -1}
        onClick={() => {
          setMenuFocus(null);
          snooze(`dcc:${app.dccId}`);
        }}
      >
        {t('proactive.common.remindLater')}
      </button>
      <button
        type="button"
        data-testid="proactive-dcc-never-btn"
        role={inline ? undefined : 'menuitem'}
        tabIndex={inline ? undefined : -1}
        onClick={() => {
          setMenuFocus(null);
          dismiss(app.dccId);
        }}
      >
        {t('proactive.newDcc.neverAskApp')}
      </button>
    </>
  );

  return (
    <section
      ref={strip}
      className="dcc-setup-invitation"
      aria-label={t('proactive.stripAriaLabel')}
      data-testid="proactive-agent-card-strip"
      data-nudge-kind="new_dcc_detected"
    >
      <div className="dcc-setup-row">
        <div className="dcc-setup-copy">
          <span aria-hidden="true"><DccBrandLogo dccApp={app.dccId} size={20} /></span>
          <p>
            {t('proactive.newDcc.invitation', { dcc: applicationLabel(app), defaultValue: 'Connect {{dcc}}?' })}
            {extra > 0 && (
              <span className="dcc-setup-count">
                <span aria-hidden="true">+{extra}</span>
                <span className="sr-only">
                  {t('proactive.newDcc.otherApps', { extra, defaultValue: 'Other apps ({{extra}})' })}
                </span>
              </span>
            )}
          </p>
        </div>
        {pager}
        <div className="dcc-setup-actions">
          <button
            type="button"
            className="dcc-setup-open"
            data-testid="proactive-dcc-authorize-btn"
            onClick={() => {
              setMenuFocus(null);
              void openSetup(app.dccId);
            }}
          >
            {t('proactive.newDcc.viewSetup', 'View setup')}
          </button>
          {inline ? secondary : (
            <>
              <button
                ref={trigger}
                type="button"
                className="dcc-setup-more"
                data-testid="proactive-dcc-more"
                aria-label={moreLabel}
                aria-haspopup="menu"
                aria-expanded={menuFocus !== null}
                aria-controls={menuFocus ? menuId : undefined}
                onClick={() => setMenuFocus(current => current ? null : 'first')}
                onKeyDown={event => {
                  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
                  event.preventDefault();
                  event.stopPropagation();
                  setMenuFocus(event.key === 'ArrowUp' ? 'last' : 'first');
                }}
              >
                <MoreIcon decorative size={18} />
              </button>
              <AnchoredPopover
                id={menuId}
                role="menu"
                ariaLabel={moreLabel}
                anchorRef={trigger}
                open={menuFocus !== null}
                initialMenuFocus={menuFocus ?? 'first'}
                onClose={() => setMenuFocus(null)}
                side="top"
                align="end"
                margin={16}
                estimatedWidth={216}
                estimatedHeight={100}
                className="dcc-setup-menu dcc-scroll-thin"
              >
                {secondary}
              </AnchoredPopover>
            </>
          )}
        </div>
      </div>
    </section>
  );
}

export function ProactiveAgentCardStrip() {
  const { t, i18n } = useTranslation();
  const [cursorIndex, setCursorIndex] = useState(0);
  const [creatingAutomation, setCreatingAutomation] = useState(false);

  const preferences = useProactiveAgentStore((s) => s.preferences);
  const detectedDccs = useProactiveAgentStore((s) => s.detectedDccs);
  const agentPushedDcc = useProactiveAgentStore((s) => s.agentPushedDcc);
  const forceReflectionPreview = useProactiveAgentStore((s) => s.forceReflectionPreview);
  const dismissReflectionToday = useProactiveAgentStore((s) => s.dismissReflectionToday);

  const runningDccWindows = useWorkbenchStore((s) => s.runningDccWindows);
  const liveInstances = useWorkbenchStore((s) => s.instances);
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

  const pager = nudges.length > 1 && (
    <div className="dcc-nudge-pager">
      <button
        type="button"
        data-testid="proactive-nudge-prev"
        aria-label={t('proactive.common.prev')}
        onClick={() => setCursorIndex((safeIndex + nudges.length - 1) % nudges.length)}
      >
        <ChevronLeft size={16} aria-hidden="true" />
      </button>
      <span>{safeIndex + 1}/{nudges.length}</span>
      <button
        type="button"
        data-testid="proactive-nudge-next"
        aria-label={t('proactive.common.next')}
        onClick={() => setCursorIndex((safeIndex + 1) % nudges.length)}
      >
        <ChevronRight size={16} aria-hidden="true" />
      </button>
    </div>
  );

  if (active.kind === 'new_dcc_detected') {
    return (
      <ConnectionInvitation
        key={active.id}
        app={active.primaryDcc}
        extra={active.additionalDccs.length}
        pager={pager}
      />
    );
  }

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
            {pager}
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
