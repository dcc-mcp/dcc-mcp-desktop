import { AgentUsageRing } from '@auroraview/agent-ui/usage-meter';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, RotateCcw } from 'lucide-react';
import { executeGuidanceAction } from '../../lib/guidanceActions';
import { FIRST_TASK_PROMPT_MARKER } from '../../lib/firstUse';
import { useGuidanceStore } from '../../stores/useGuidanceStore';
import type { GuidanceAction } from '../../types/guidance';

export interface DerivedChecklistMilestone {
  id: string;
  label: string;
  complete: boolean;
  actionLabel: string;
  action: GuidanceAction;
}

/**
 * Derive live-verified Getting Started milestones directly from real store state
 * (zero fake manual checkboxes). Shared by Sidebar card and Settings footer.
 */
export function useDerivedChecklistMilestones(): {
  items: DerivedChecklistMilestone[];
  completedCount: number;
  totalCount: number;
} {
  const { t } = useTranslation();
  const {
    onboardingStatus,
    checklistFlags,
    microTourCompleted,
    resumeStep,
  } = useGuidanceStore();
  return useMemo(() => {
    const items: DerivedChecklistMilestone[] = [
      {
        id: 'setup',
        label: t('guidance.checklist.setup'),
        complete: onboardingStatus === 'completed',
        actionLabel: t(resumeStep && resumeStep > 1 ? 'guidance.tips.resume' : 'guidance.checklist.actWizard'),
        action: { type: 'open_wizard' },
      },
      {
        id: 'assistant',
        label: t('guidance.tips.assistant'),
        complete: Boolean(checklistFlags.choseAssistant),
        actionLabel: t('guidance.checklist.actOpen'),
        action: { type: 'open_wizard', step: 3 },
      },
      {
        id: 'first-task',
        label: t('guidance.checklist.firstTask'),
        // A legacy boolean records a reply, not an authoritative scene receipt.
        complete: false,
        actionLabel: t('guidance.checklist.actFirstTask'),
        action: {
          type: 'prefill_prompt',
          send: true,
          prompt: {
            'en-US': `${FIRST_TASK_PROMPT_MARKER} ${t('homeIdeas.firstTaskDraft', { defaultValue: 'Inspect the currently connected sample scene in read-only mode. Report the scene name and object count only. Do not modify, create or delete anything.' })}`,
            'zh-CN': `${FIRST_TASK_PROMPT_MARKER} ${t('homeIdeas.firstTaskDraft', { defaultValue: '请以只读方式检查当前已连接的示例场景，只返回场景名称与对象数量，不要修改、创建或删除任何内容。' })}`,
            'ja-JP': `${FIRST_TASK_PROMPT_MARKER} ${t('homeIdeas.firstTaskDraft', { defaultValue: '現在接続中のサンプルシーンを読み取り専用で確認し、シーン名とオブジェクト数のみを返してください。変更・作成・削除は行わないでください。' })}`,
          },
        },
      },
      {
        id: 'dcc-connect',
        label: t('guidance.checklist.connectDcc'),
        complete: Boolean(checklistFlags.connectedDcc),
        actionLabel: t('guidance.checklist.actInspect'),
        action: { type: 'navigate_rail', view: 'plugins' },
      },
      {
        id: 'browser',
        label: t('guidance.tips.browser'),
        complete: Boolean(checklistFlags.openedBrowser),
        actionLabel: t('guidance.checklist.actOpen'),
        action: { type: 'open_right_pane', tab: 'browser' },
      },
      {
        id: 'magpie',
        label: t('guidance.tips.magpie'),
        complete: Boolean(checklistFlags.openedMagpie),
        actionLabel: t('guidance.checklist.actOpen'),
        action: { type: 'open_right_pane', tab: 'artifacts' },
      },
      {
        id: 'create-bot',
        label: t('guidance.checklist.createBot'),
        complete: checklistFlags.createdSpecialist,
        actionLabel: t('guidance.checklist.actCreate'),
        action: { type: 'open_specialist_modal' },
      },
      {
        id: 'tour',
        label: t('guidance.tips.tour'),
        complete: microTourCompleted,
        actionLabel: t('guidance.checklist.actTour'),
        action: { type: 'start_micro_tour' },
      },
      {
        id: 'computer-control',
        label: t('guidance.checklist.computerControl'),
        complete: checklistFlags.visitedComputerControl,
        actionLabel: t('guidance.checklist.actConfigure'),
        action: { type: 'open_settings', tab: 'computer' },
      },
      {
        id: 'whats-new',
        label: t('guidance.checklist.whatsNew'),
        complete: checklistFlags.viewedWhatsNew,
        actionLabel: t('guidance.checklist.actView'),
        action: { type: 'open_whats_new' },
      },
    ];

    const completedCount = items.filter((item) => item.complete).length;
    return { items, completedCount, totalCount: items.length };
  }, [
    t,
    onboardingStatus,
    checklistFlags,
    microTourCompleted,
    resumeStep,
  ]);
}

export function ChecklistProgressRing({
  completed,
  total,
  size = 15,
}: {
  completed: number;
  total: number;
  size?: number;
}) {
  const percent = total > 0 ? (100 * completed) / total : 0;
  return (
    <span className="inline-flex shrink-0" aria-hidden="true">
      <AgentUsageRing size={size} strokeWidth={size * 0.11}
        items={[{ id: 'checklist', label: `${completed}/${total}`, percent, color: 'var(--dcc-connected)' }]} />
    </span>
  );
}

/**
 * Compact collapsible Getting Started Checklist for the main workspace sidebar
 * (Orca pattern: single-row "Getting Started · Hide", permanently accessible from Settings footer when hidden).
 */
export function SidebarOnboardingChecklistCard() {
  const { t } = useTranslation();
  const {
    checklistHiddenInSidebar,
    checklistPinnedInSidebar,
    checklistExpandedInSidebar,
    setChecklistHiddenInSidebar,
    setChecklistExpandedInSidebar,
    onboardingStatus,
  } = useGuidanceStore();
  const { items, completedCount, totalCount } = useDerivedChecklistMilestones();

  // Skipping the first-run wizard suppresses automatic sidebar re-entry, but
  // an explicit "Show in Sidebar" restore still overrides that suppression.
  if (
    checklistHiddenInSidebar ||
    (onboardingStatus === 'skipped' && !checklistPinnedInSidebar) ||
    completedCount >= totalCount
  ) {
    return null;
  }

  return (
    <section
      data-testid="sidebar-onboarding-checklist"
      className="overflow-hidden rounded-[10px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)]"
    >
      <div className="flex items-center justify-between gap-2 px-2.5 py-2">
        <button
          type="button"
          onClick={() => setChecklistExpandedInSidebar(!checklistExpandedInSidebar)}
          aria-expanded={checklistExpandedInSidebar}
          className="flex min-w-0 flex-1 items-center gap-2 text-left text-[12.5px] font-medium text-[var(--dcc-text)]"
        >
          <ChecklistProgressRing completed={completedCount} total={totalCount} size={15} />
          <span className="min-w-0 truncate">{t('guidance.checklist.title')}</span>
          <span className="shrink-0 font-mono-tabular text-[11px] text-[var(--dcc-muted)]">
            {completedCount}/{totalCount}
          </span>
        </button>
        <button
          type="button"
          data-testid="sidebar-checklist-hide"
          onClick={() => setChecklistHiddenInSidebar(true)}
          className="shrink-0 whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] text-[var(--dcc-muted)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
        >
          {t('guidance.common.hide')}
        </button>
      </div>

      {checklistExpandedInSidebar && (
        <div className="space-y-0.5 border-t border-[var(--dcc-divider)] p-1.5">
          {items.slice(0, 6).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => executeGuidanceAction(item.action)}
              className="flex w-full items-center justify-between gap-2 rounded-[7px] px-2 py-1.5 text-left text-[12px] transition-colors hover:bg-[var(--dcc-hover)]"
            >
              <span className="flex min-w-0 flex-1 items-center gap-2">
                <span
                  className={`grid h-[15px] w-[15px] shrink-0 place-items-center rounded-full border ${
                    item.complete
                      ? 'border-[var(--dcc-connected)] bg-[var(--dcc-connected)] text-[var(--dcc-canvas)]'
                      : 'border-[var(--dcc-border-strong)] text-transparent'
                  }`}
                >
                  <Check size={9.5} strokeWidth={3} />
                </span>
                <span
                  className={`min-w-0 truncate ${
                    item.complete
                      ? 'text-[var(--dcc-muted)] line-through opacity-75'
                      : 'text-[var(--dcc-secondary)]'
                  }`}
                >
                  {item.label}
                </span>
              </span>
              {!item.complete && (
                <span className="shrink-0 whitespace-nowrap text-[11px] text-[var(--dcc-muted)]">
                  {item.actionLabel}
                </span>
              )}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

/**
 * Full Getting Started Checklist page hosted permanently inside Settings bottom nav ("Getting Started 4/8").
 */
export function SettingsChecklistPage() {
  const { t } = useTranslation();
  const {
    checklistHiddenInSidebar,
    setChecklistHiddenInSidebar,
    openWizard,
    tutorialsEnabled,
    setTutorialsEnabled,
    replayTips,
    openWhatsNew,
  } = useGuidanceStore();
  const { items, completedCount, totalCount } = useDerivedChecklistMilestones();

  return (
    <div className="space-y-4" data-testid="settings-checklist-page">
      <section className="rounded-[14px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <ChecklistProgressRing completed={completedCount} total={totalCount} size={26} />
            <div>
              <div className="text-[14px] font-semibold text-[var(--dcc-text)]">
                {t('guidance.checklist.progressTitle', {
                  done: completedCount,
                  total: totalCount,
                })}
              </div>
              <p className="mt-0.5 text-[12px] text-[var(--dcc-muted)]">
                {t('guidance.checklist.settingsHint')}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label className="inline-flex min-h-11 cursor-pointer items-center gap-2 text-sm">
              <input type="checkbox" checked={tutorialsEnabled !== false}
                onChange={event => setTutorialsEnabled(event.target.checked)} />
              {t('guidance.tips.enabled')}
            </label>
            <button type="button" onClick={replayTips}
              className="min-h-11 rounded-[8px] border border-[var(--dcc-card-border)] px-3 text-sm hover:bg-[var(--dcc-hover)]">
              {t('guidance.tips.replay')}
            </button>
            <button
              type="button"
              onClick={() => openWizard(1)}
              className="inline-flex h-[32px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 text-[12px] font-medium text-[var(--dcc-secondary)] transition-colors hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
            >
              <RotateCcw size={12.5} />
              <span>{t('guidance.checklist.replayWizard')}</span>
            </button>
            <button
              type="button"
              onClick={() => executeGuidanceAction({ type: 'start_micro_tour' })}
              className="inline-flex h-[32px] shrink-0 items-center whitespace-nowrap rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 text-[12px] font-medium text-[var(--dcc-secondary)] transition-colors hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
            >
              {t('guidance.checklist.replayTour')}
            </button>
            <button
              type="button"
              onClick={() => openWhatsNew()}
              className="inline-flex h-[32px] shrink-0 items-center whitespace-nowrap rounded-[8px] bg-[var(--dcc-ink-btn)] px-3 text-[12px] font-semibold text-[var(--dcc-ink-btn-fg)] transition-opacity hover:opacity-90"
            >
              {t('guidance.checklist.openWhatsNew')}
            </button>
          </div>
        </div>
      </section>

      <div className="space-y-2">
        {items.map((item) => (
          <div
            key={item.id}
            className="flex items-center justify-between gap-3 rounded-[11px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-4 py-3"
          >
            <div className="flex min-w-0 items-center gap-3">
              <span
                className={`grid h-[18px] w-[18px] shrink-0 place-items-center rounded-full border ${
                  item.complete
                    ? 'border-[var(--dcc-connected)] bg-[var(--dcc-connected)] text-[var(--dcc-canvas)]'
                    : 'border-[var(--dcc-border-strong)] text-transparent'
                }`}
              >
                <Check size={11} strokeWidth={3} />
              </span>
              <span
                className={`min-w-0 truncate text-[13px] ${
                  item.complete
                    ? 'text-[var(--dcc-muted)] line-through'
                    : 'font-medium text-[var(--dcc-text)]'
                }`}
              >
                {item.label}
              </span>
            </div>

            {item.complete ? (
              <span className="shrink-0 whitespace-nowrap font-mono-tabular text-[11.5px] text-[var(--dcc-connected)]">
                {t('guidance.common.done')}
              </span>
            ) : (
              <button
                type="button"
                onClick={() => executeGuidanceAction(item.action)}
                className="inline-flex h-[28px] shrink-0 items-center whitespace-nowrap rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 text-[12px] font-medium text-[var(--dcc-secondary)] transition-colors hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
              >
                {item.actionLabel}
              </button>
            )}
          </div>
        ))}
      </div>

      {checklistHiddenInSidebar && (
        <div className="flex items-center justify-between gap-3 rounded-[11px] border border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] px-4 py-3 text-[12.5px] text-[var(--dcc-muted)]">
          <span>{t('guidance.checklist.hiddenNotice')}</span>
          <button
            type="button"
            onClick={() => {
              setChecklistHiddenInSidebar(false);
            }}
            className="shrink-0 whitespace-nowrap rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-3 py-1 text-[12px] font-medium text-[var(--dcc-text)] hover:border-[var(--dcc-border-strong)]"
          >
            {t('guidance.checklist.restoreSidebar')}
          </button>
        </div>
      )}
    </div>
  );
}
