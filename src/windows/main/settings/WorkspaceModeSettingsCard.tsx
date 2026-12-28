import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, LayoutTemplate, RotateCcw, SlidersHorizontal } from 'lucide-react';
import {
  resolveEffectiveLayoutConfig,
  resolveWorkspaceModePreset,
  WORKSPACE_MODE_LIST,
  type WorkspaceLayoutConfig,
  type WorkspaceModeId,
} from '../../../config/workspaceModes';
import { useWorkbenchStore } from '../../../stores/useWorkbenchStore';
import './WorkspaceModeSettingsCard.css';

type BooleanLayoutKey = {
  [K in keyof WorkspaceLayoutConfig]: WorkspaceLayoutConfig[K] extends boolean ? K : never;
}[keyof WorkspaceLayoutConfig];

const LAYOUT_TOGGLE_ITEMS: readonly BooleanLayoutKey[] = [
  'showIconRail', 'defaultSidebarOpen', 'defaultRightPaneOpen', 'minimalPersonalHeader',
  'showSpacesShelf', 'showExternalSessions', 'showCodeReview', 'showSideChats',
  'showOngoingGoalBar', 'showComposerContextGauge', 'showDccGatewayStrip', 'showBotGeometricAvatars',
];

const SIDEBAR_WIDTH_OPTIONS = [240, 248, 264, 288] as const;
const focus = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--dcc-link)]';

function ModeLayoutPreview({ mode }: { mode: WorkspaceModeId }) {
  const split = mode === 'studio';
  return (
    <span className="dcc-workspace-mode-preview" data-split={split || undefined} aria-hidden="true">
      <span>
        <span className="w-4/5" />
        <span />
        <span className="w-2/3" />
        {split && <span className="mt-auto w-4/5" />}
      </span>
      <span>
        <span className="ml-auto w-1/2" />
        <span className="w-4/5" />
        <span className="w-2/3" />
        <span className="dcc-workspace-mode-input" />
      </span>
      {split && (
        <span>
          <span className="w-3/5" />
          <span />
          <span className="w-4/5" />
          <span className="w-1/2" />
        </span>
      )}
    </span>
  );
}

export function WorkspaceModeSettingsCard() {
  const { t } = useTranslation();
  const id = useId();
  const { workspaceMode, layoutOverrides, setWorkspaceMode, updateLayoutOverride, resetLayoutOverrides } = useWorkbenchStore();
  const effectiveLayout = resolveEffectiveLayoutConfig(workspaceMode, layoutOverrides);
  const activeMode = resolveWorkspaceModePreset(workspaceMode).id;
  const hasOverrides = Object.keys(layoutOverrides).length > 0;

  return (
    <section data-testid="workspace-mode-settings-card" aria-labelledby={id}
      className="min-w-0 space-y-4 rounded-2xl border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-4 text-[var(--dcc-text)]">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1 basis-[14rem]">
          <h2 id={id} className="flex items-center gap-2 text-[16px] font-semibold leading-6">
            <LayoutTemplate aria-hidden size={16} className="shrink-0 text-[var(--dcc-secondary)]" />
            {t('workspaceLayout.title')}
          </h2>
          <p className="mt-1 text-[13px] leading-5 text-[var(--dcc-secondary)]">{t('workspaceLayout.hint')}</p>
        </div>
        {hasOverrides && (
          <button type="button" data-testid="workspace-layout-reset" onClick={resetLayoutOverrides}
            className={`${focus} inline-flex min-h-8 shrink-0 items-center gap-2 whitespace-nowrap rounded-lg border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 text-[12px] font-medium text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)] [@media(pointer:coarse)]:min-h-11`}>
            <RotateCcw aria-hidden size={14} />
            {t('workspaceLayout.reset')}
          </button>
        )}
      </div>

      <div data-testid="workspace-mode-choices" role="group" aria-labelledby={id} className="dcc-workspace-mode-choices">
        {WORKSPACE_MODE_LIST.map(({ id: mode }) => {
          const active = activeMode === mode;
          const label = t(mode === 'muse' ? 'workspaceLayout.personal' : 'workspaceLayout.studio');
          const hintId = id + '-' + mode;
          return (
            <button key={mode} type="button" data-mode-card={mode} aria-pressed={active}
              aria-label={label} aria-describedby={hintId}
              onClick={() => setWorkspaceMode(mode, { applyDefaults: true })}
              className={`${focus} flex min-w-0 flex-col gap-3 whitespace-normal rounded-xl border p-3 text-left transition-colors [overflow-wrap:anywhere] ${
                active ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)]'
                  : 'border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] hover:border-[var(--dcc-border-strong)] hover:bg-[var(--dcc-hover)]'
              }`}>
              <ModeLayoutPreview mode={mode} />
              <span className="block w-full min-w-0">
                <span className="flex items-center justify-between gap-2">
                  <span className="min-w-0 text-[14px] font-semibold leading-5">{label}</span>
                  <span aria-hidden className={`grid h-5 w-5 shrink-0 place-items-center rounded-full border ${
                    active ? 'border-[var(--dcc-ink-btn)] bg-[var(--dcc-ink-btn)] text-[var(--dcc-ink-btn-fg)]'
                      : 'border-[var(--dcc-border-strong)]'
                  }`}>{active && <Check size={14} strokeWidth={2.5} />}</span>
                </span>
                <span id={hintId} className="mt-1 block text-[13px] leading-5 text-[var(--dcc-secondary)]">
                  {t(mode === 'muse' ? 'workspaceLayout.personalHint' : 'workspaceLayout.studioHint')}
                </span>
              </span>
            </button>
          );
        })}
      </div>

      <div className="space-y-3 border-t border-[var(--dcc-divider)] pt-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 text-[14px] font-semibold leading-5">
            <SlidersHorizontal size={16} aria-hidden className="shrink-0 text-[var(--dcc-secondary)]" />
            {t('workspaceLayout.options')}
          </h3>
          <div className="flex min-w-0 flex-wrap items-center gap-2" role="group" aria-label={t('workspaceLayout.width')}>
            <span className="text-[12px] text-[var(--dcc-secondary)]">{t('workspaceLayout.width')}</span>
            <div className="inline-flex flex-wrap rounded-lg border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] p-0.5">
              {SIDEBAR_WIDTH_OPTIONS.map(width => {
                const selected = effectiveLayout.sidebarWidthPx === width;
                return (
                  <button key={width} type="button" data-sidebar-width={width} aria-pressed={selected}
                    aria-label={t('workspaceLayout.width') + ' ' + width + ' px'}
                    onClick={() => updateLayoutOverride({ sidebarWidthPx: width })}
                    className={`${focus} min-h-8 shrink-0 whitespace-nowrap rounded-md px-2 font-mono-tabular text-[12px] transition-colors [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11 ${
                      selected ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                        : 'text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]'
                    }`}>{width}</button>
                );
              })}
            </div>
          </div>
        </div>
        <div className="dcc-workspace-layout-options">
          {LAYOUT_TOGGLE_ITEMS.map(key => {
            const enabled = effectiveLayout[key];
            return (
              <button key={key} type="button" data-layout-key={key} role="switch" aria-checked={enabled}
                onClick={() => updateLayoutOverride({ [key]: !enabled })}
                className={`${focus} flex min-h-11 min-w-0 items-center justify-between gap-3 whitespace-normal rounded-lg border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 py-2 text-left text-[13px] leading-5 hover:border-[var(--dcc-border-strong)]`}>
                <span className="min-w-0 [overflow-wrap:anywhere]">{t('workspaceLayout.' + key)}</span>
                <span aria-hidden className={`flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition-colors ${
                  enabled ? 'bg-[var(--dcc-ink-btn)]' : 'bg-[var(--dcc-active)]'
                }`}>
                  <span className={`h-4 w-4 rounded-full motion-safe:transition-transform ${
                    enabled ? 'translate-x-4 bg-[var(--dcc-ink-btn-fg)]' : 'bg-[var(--dcc-muted)]'
                  }`} />
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </section>
  );
}
