import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { RemoteDisplayGlyph, ThemeMoonGlyph, ThemeSunGlyph } from '../ui/choiceIcons';
import {
  Check,
  ChevronDown,
  ChevronLeft,
  Globe,
} from 'lucide-react';
import { DCC_ECOSYSTEM_CATALOG, DccBrandLogo } from '../DccBrandLogo';
import DccMcpBrand from '../DccMcpBrand';
import { AgentInstallPanelHost } from './AgentInstallPanelHost';
import { agentInstallCopy } from './agentInstallCopy';
import { AssistantSetup, AssistantVerification } from './AssistantSetup';
import {
  DetectedAppsPanel,
  FirstTaskPanel,
  GoalFirstIntro,
  GoalPicker,
} from './GoalFirstOnboarding';
import {
  creativeGoalById,
  firstTaskPrompt,
  type CreativeGoalId,
} from '../../lib/goalFirstOnboarding';
import { executeGuidanceAction } from '../../lib/guidanceActions';
import { useAssistantReadiness } from '../../lib/useAssistantReadiness';
import { WORKSPACE_MODE_LIST, type WorkspaceModeId } from '../../config/workspaceModes';
import { getAvailableLocales } from '../../i18n';
import { useOverlayOcclusion } from '../../lib/useOverlayOcclusion';
import { useGuidanceStore } from '../../stores/useGuidanceStore';
import { canInheritEnginePermissions, draftPermissionChoice, useWorkbenchStore } from '../../stores/useWorkbenchStore';
import { CHAT_SKIN_PRESETS, skinLabel } from '../../windows/main/HybridComposer';
import type { ReasoningDisplayMode } from '../../types/ecosystem';

type ThemeChoice = 'system' | 'dark' | 'light';

const FEATURED_DCC_IDS = [
  'blender',
  'maya',
  'houdini',
  'unreal',
  'speedtree',
  'photoshop',
  'nuke',
  'unity',
];

function MiniModeWireframe({ mode, active }: { mode: WorkspaceModeId; active: boolean }) {
  const frameBorder = active ? 'border-[var(--dcc-border-strong)]' : 'border-[var(--dcc-divider)]';
  const strongBar = active ? 'bg-[var(--dcc-text)]/50' : 'bg-[var(--dcc-muted)]/35';
  const softBar = 'bg-[var(--dcc-muted)]/20';

  if (mode === 'muse') {
    return (
      <div
        aria-hidden="true"
        className={`flex h-[68px] w-full overflow-hidden rounded-[8px] border ${frameBorder} bg-[var(--dcc-canvas)]`}
      >
        <div className="flex w-[32%] flex-col justify-between border-r border-[var(--dcc-divider)] bg-[var(--dcc-sidebar)] p-1.5">
          <div className="space-y-1">
            <div className={`h-1.5 w-3/4 rounded ${strongBar}`} />
            <div className={`h-1.5 w-full rounded ${softBar}`} />
            <div className={`h-1.5 w-2/3 rounded ${softBar}`} />
          </div>
          <div className={`h-1.5 w-4/5 rounded ${softBar}`} />
        </div>
        <div className="flex flex-1 flex-col items-center justify-between px-3 py-2">
          <span className="h-3 w-3 rounded-full border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)]" />
          <div className="w-full space-y-1">
            <div className={`ml-auto h-1.5 w-1/2 rounded-full ${softBar}`} />
            <div className={`h-1.5 w-3/4 rounded ${strongBar}`} />
          </div>
          <div className="h-3 w-full rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)]" />
        </div>
      </div>
    );
  }

  if (mode === 'grok-bots') {
    return (
      <div
        aria-hidden="true"
        className={`flex h-[68px] w-full overflow-hidden rounded-[8px] border ${frameBorder} bg-[var(--dcc-canvas)]`}
      >
        <div className="flex w-[36%] flex-col justify-between border-r border-[var(--dcc-divider)] bg-[var(--dcc-sidebar)] p-1.5">
          <div className="space-y-1">
            {['var(--dcc-link)', 'var(--dcc-connected)', 'var(--dcc-warning)'].map((color, i) => (
              <div key={color} className="flex items-center gap-1">
                <span
                  className="h-2 w-2 shrink-0 rounded-[3px]"
                  style={{ backgroundColor: color, opacity: 0.8 }}
                />
                <span
                  className={`h-1.5 rounded ${i === 0 ? strongBar : softBar}`}
                  style={{ width: i === 0 ? '70%' : '56%' }}
                />
              </div>
            ))}
          </div>
          <div className={`h-1.5 w-2/3 rounded ${softBar}`} />
        </div>
        <div className="flex flex-1 flex-col justify-between p-2">
          <div className={`h-1.5 w-1/2 rounded ${strongBar}`} />
          <div className="h-3 w-full rounded-[6px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)]" />
        </div>
      </div>
    );
  }

  return (
    <div
      aria-hidden="true"
      className={`flex h-[68px] w-full overflow-hidden rounded-[8px] border ${frameBorder} bg-[var(--dcc-canvas)]`}
    >
      <div className="w-[10%] border-r border-[var(--dcc-divider)] bg-[var(--dcc-rail)]" />
      <div className="flex w-[28%] flex-col gap-1 border-r border-[var(--dcc-divider)] bg-[var(--dcc-sidebar)] p-1.5">
        <div className={`h-1.5 w-3/4 rounded ${strongBar}`} />
        <div className={`h-1.5 w-4/5 rounded ${softBar}`} />
        <div className={`h-1.5 w-3/5 rounded ${softBar}`} />
      </div>
      <div className="flex flex-1 flex-col justify-end p-1.5">
        <div className="h-3 w-full rounded-[5px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)]" />
      </div>
      <div className="w-[24%] border-l border-[var(--dcc-divider)] bg-[var(--dcc-pane)] p-1.5">
        <div className="space-y-1">
          <div className="h-1 w-4/5 rounded bg-[var(--dcc-connected)]/45" />
          <div className="h-1 w-3/5 rounded bg-[var(--dcc-failed)]/45" />
          <div className={`h-1 w-full rounded ${softBar}`} />
        </div>
      </div>
    </div>
  );
}

/**
 * Orca-inspired 4-step First-Run Setup Wizard.
 * - Live dimmed workbench mirror: switching Mode / Theme / Chat Skin updates the real canvas behind it in <16ms.
 * - Zero legacy user migration bloat: unavailable local runtimes expose clean official download links.
 * - Registers WebView2 airspace occlusion via `useOverlayOcclusion(wizardOpen)`.
 */
export function OnboardingWizardModal() {
  const { t, i18n } = useTranslation();
  const {
    wizardOpen,
    tutorialsEnabled,
    microTourCompleted,
    wizardStep,
    closeWizard,
    setWizardStep,
    startMicroTour,
  } = useGuidanceStore();

  const {
    locale,
    setLocale,
    setRailView,
    openDccSetupDrawer,
  } = useWorkbenchStore();
  const minimal = useWorkbenchStore(state => state.layoutOverrides.chatLayout === 'minimal');

  useOverlayOcclusion(wizardOpen);

  const [creativeGoal, setCreativeGoal] = useState<CreativeGoalId | null>('inspect');
  const goalRef = useRef(creativeGoal);
  goalRef.current = creativeGoal;
  useEffect(() => {
    if (!wizardOpen) setCreativeGoal(goalRef.current);
  }, [wizardOpen]);
  const locales = useMemo(() => getAvailableLocales(), []);

  useEffect(() => {
    if (!wizardOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
        event.preventDefault();
        if (wizardStep < 4) {
          setWizardStep(wizardStep + 1);
        } else {
          closeWizard('completed');
          setRailView('home');
          if (!minimal && tutorialsEnabled !== false && !microTourCompleted) startMicroTour(1);
        }
      } else if (event.key === 'Escape') {
        event.preventDefault();
        closeWizard('skipped');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [wizardOpen, wizardStep, setWizardStep, closeWizard, setRailView, startMicroTour, tutorialsEnabled, microTourCompleted, minimal]);

  if (!wizardOpen) return null;

  const cycleLanguage = () => {
    if (locales.length === 0) return;
    const idx = locales.findIndex((l) => l.code === locale || l.code === i18n.language);
    const next = locales[(idx + 1) % locales.length];
    if (next) setLocale(next.code);
  };

  const currentLocaleLabel =
    locales.find((l) => l.code === locale || l.code === i18n.language)?.nativeName ?? 'Language';

  const handleContinue = () => {
    if (wizardStep < 4) {
      setWizardStep(wizardStep + 1);
    } else {
      closeWizard('completed');
      setRailView('home');
      if (!minimal && tutorialsEnabled !== false && !microTourCompleted) startMicroTour(1);
    }
  };

  const handleFinishAndTryFirstTask = () => {
    closeWizard('completed');
    executeGuidanceAction({
      type: 'prefill_prompt',
      send: true,
      prompt: firstTaskPrompt(creativeGoalById(creativeGoal), i18n.language),
    });
  };

  return (
    <div
      data-testid="onboarding-wizard-backdrop"
      className="fixed inset-0 z-[55] flex items-center justify-center bg-black/58 p-4 backdrop-blur-[1.5px]"
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="onboarding-wizard-title"
        data-testid="onboarding-wizard-modal"
        style={{ boxShadow: 'var(--dcc-shadow-pop)' }}
        className="flex max-h-[calc(100vh-32px)] w-full max-w-[740px] flex-col overflow-hidden rounded-[18px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-sidebar)] text-[var(--dcc-text)]"
      >
        {/* Modal Body (Orca generous padding 28px 32px) */}
        <div className="dcc-scroll-thin min-h-0 flex-1 space-y-5 overflow-y-auto px-7 pb-6 pt-7 sm:px-8">
          {/* Top Brand + Language Switcher */}
          <div className="flex items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-2.5">
              <DccMcpBrand size={20} showLabel={false} />
              <span className="truncate text-[14.5px] font-semibold tracking-[-0.015em] text-[var(--dcc-text)]">
                DCC Buddy
              </span>
            </div>
            <button
              type="button"
              data-testid="onboarding-lang-switch"
              onClick={cycleLanguage}
              className="inline-flex h-[30px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 text-[12px] text-[var(--dcc-secondary)] transition-colors hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
            >
              <Globe size={13} className="shrink-0" />
              <span>{currentLocaleLabel}</span>
            </button>
          </div>

          {/* 4-Segment Horizontal Stepper */}
          <div className="flex items-center gap-3">
            <div className="flex w-[168px] gap-1.5" aria-hidden="true">
              {[1, 2, 3, 4].map((step) => (
                <span
                  key={step}
                  className={`h-[3px] flex-1 rounded-full transition-colors ${
                    step === wizardStep
                      ? 'bg-[var(--dcc-text)]'
                      : step < wizardStep
                        ? 'bg-[var(--dcc-muted)]'
                        : 'bg-[var(--dcc-divider)]'
                  }`}
                />
              ))}
            </div>
            <span className="font-mono-tabular text-[11.5px] text-[var(--dcc-muted)]">
              {wizardStep} / 4
            </span>
          </div>

          {/* STEP 1: Creative goal first, then workspace mode preferences */}
          {wizardStep === 1 && (
            <div className="space-y-4">
              <div>
                <h1
                  id="onboarding-wizard-title"
                  className="text-[22px] font-semibold tracking-[-0.025em] text-[var(--dcc-text)]"
                >
                  {t('guidance.wizard.step1Title')}
                </h1>
                <p className="mt-1.5 text-[13px] text-[var(--dcc-muted)]">
                  {t('guidance.wizard.step1Sub')}
                </p>
              </div>

              <GoalFirstIntro />
              <GoalPicker selected={creativeGoal} onSelect={setCreativeGoal} />

              <DetailsDisclosure step={1} />
            </div>
          )}

          {/* STEP 2: Detect local creative software and show minimal actionable states */}
          {wizardStep === 2 && (
            <div className="space-y-4">
              <div>
                <h1
                  id="onboarding-wizard-title"
                  className="text-[22px] font-semibold tracking-[-0.025em] text-[var(--dcc-text)]"
                >
                  {t('guidance.wizard.step2Title')}
                </h1>
                <p className="mt-1.5 text-[13px] text-[var(--dcc-muted)]">
                  {t('guidance.wizard.step2Sub')}
                </p>
              </div>
              <DetectedAppsPanel onOpenSetup={(dccId) => {
                closeWizard();
                setRailView('home');
                void openDccSetupDrawer(dccId);
              }} />
            </div>
          )}

          {/* STEP 3: Assistant setup & verification, with technical details optional */}
          {wizardStep === 3 && (
            <div className="space-y-4">
              <div>
                <h1
                  id="onboarding-wizard-title"
                  className="text-[22px] font-semibold tracking-[-0.025em] text-[var(--dcc-text)]"
                >
                  {t('guidance.wizard.step3Title')}
                </h1>
                <p className="mt-1.5 text-[13px] text-[var(--dcc-muted)]">
                  {t('guidance.wizard.step3Sub')}
                </p>
              </div>
              <OnboardingAgentInstall />
            </div>
          )}

          {/* STEP 4: Safe first read-only task and recovery */}
          {wizardStep === 4 && (
            <div className="space-y-4">
              <div>
                <h1
                  id="onboarding-wizard-title"
                  className="text-[22px] font-semibold tracking-[-0.025em] text-[var(--dcc-text)]"
                >
                  {t('guidance.wizard.step4Title')}
                </h1>
                <p className="mt-1.5 text-[13px] text-[var(--dcc-muted)]">
                  {t('guidance.wizard.step4Sub')}
                </p>
              </div>
              <FirstTaskPanel goal={creativeGoal} onRun={handleFinishAndTryFirstTask} />
              <p className="rounded-[10px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-3.5 py-2.5 text-[12px] leading-[1.55] text-[var(--dcc-muted)]">
                {t('guidance.wizard.readyNote')}
              </p>
              <DetailsDisclosure step={4} />
            </div>
          )}
        </div>

        {/* Footer (Orca: Skip on left, Back + Continue Ctrl+Enter on right) */}
        <footer className="flex shrink-0 items-center justify-between gap-2 border-t border-[var(--dcc-divider)] px-3 py-4 sm:px-8">
          <button
            type="button"
            data-testid="onboarding-skip-btn"
            onClick={() => closeWizard('skipped')}
            className="shrink-0 whitespace-nowrap rounded-md px-1 py-1 text-[12.5px] text-[var(--dcc-muted)] transition-colors hover:text-[var(--dcc-text)]"
          >
            {t('guidance.wizard.skip')}
          </button>

          <div className="flex shrink-0 items-center gap-2.5">
            {wizardStep > 1 && (
              <button
                type="button"
                data-testid="onboarding-back-btn"
                onClick={() => setWizardStep(wizardStep - 1)}
                className="inline-flex h-[36px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-3.5 text-[13px] font-medium text-[var(--dcc-secondary)] transition-colors hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
              >
                <ChevronLeft size={14} className="shrink-0" />
                <span>{t('guidance.wizard.back')}</span>
              </button>
            )}
            <button
              type="button"
              data-testid="onboarding-next-btn"
              onClick={handleContinue}
              className="inline-flex h-[36px] shrink-0 items-center gap-2 whitespace-nowrap rounded-[9px] bg-[var(--dcc-ink-btn)] px-4 text-[13px] font-semibold text-[var(--dcc-ink-btn-fg)] transition-opacity hover:opacity-90 active:scale-[0.98]"
            >
              <span>
                {wizardStep === 4 ? t('guidance.wizard.finish') : t('guidance.wizard.continue')}
              </span>
              <span className="hidden rounded bg-black/15 px-1.5 py-0.5 font-mono-tabular text-[10.5px] opacity-80 sm:inline">
                Ctrl ↵
              </span>
            </button>
          </div>
        </footer>
      </section>
    </div>
  );
}

function DetailsDisclosure({ step }: { step: 1 | 4 }) {
  const { t } = useTranslation();
  const {
    closeWizard,
    requestSettingsTab,
    preferredOpenMode,
    setPreferredOpenMode,
    preferredDccStack,
    togglePreferredDcc,
  } = useGuidanceStore();
  const {
    workspaceMode, setWorkspaceMode, themePreference, setThemePreference,
    chatSkin, setChatSkin, reasoningDisplayMode, setReasoningDisplayMode,
    setPermissionMode, instances,
    setRailView, openDccSetupDrawer,
  } = useWorkbenchStore();
  const minimal = useWorkbenchStore(state => state.layoutOverrides.chatLayout === 'minimal');
  const updateLayout = useWorkbenchStore(state => state.updateLayoutOverride);
  const canInherit = step === 4 && canInheritEnginePermissions();
  const [themeChoice, setThemeChoice] = useState<ThemeChoice>(themePreference);
  const applyThemeChoice = (choice: ThemeChoice) => {
    setThemeChoice(choice);
    setThemePreference(choice);
  };
  const onlineCount = instances.filter(item => item.online === true).length;
  const dccChoices = FEATURED_DCC_IDS.map((id) => {
    const cat = DCC_ECOSYSTEM_CATALOG.find((c) => c.id === id);
    return {
      id,
      name: cat
        ? cat.name.replace(/^(?:Autodesk|Adobe|SideFX|Foundry|Maxon|Epic Games)\s+/i, '')
        : id.toUpperCase(),
      online: instances.some(item => item.online === true && item.dccApp.toLowerCase() === id),
    };
  });

  return (
    <details data-testid={`onboarding-advanced-${step}`}
      className="rounded-[10px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-3.5 py-2.5">
      <summary className="flex min-h-8 cursor-pointer list-none items-center justify-between gap-2 text-[12px] text-[var(--dcc-link)]">
        <span>{t('guidance.wizard.advanced')}</span>
        <ChevronDown size={13} className="shrink-0" aria-hidden="true" />
      </summary>
      <p className="mt-1.5 text-[11.5px] leading-[1.5] text-[var(--dcc-muted)]">
        {t('guidance.wizard.advancedHint')}
      </p>
      <div className="mt-3 space-y-4">
        {step === 1 && (
          <>
            <div className="grid gap-3 sm:grid-cols-3">
              {WORKSPACE_MODE_LIST.map((preset) => {
                const active = !minimal && workspaceMode === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    data-testid={`onboarding-mode-${preset.id}`}
                    onClick={() => setWorkspaceMode(preset.id, { applyDefaults: true })}
                    aria-pressed={active}
                    className={`flex flex-col justify-between gap-2.5 rounded-[13px] border p-3 text-left transition-colors ${
                      active
                        ? 'border-[var(--dcc-text)] bg-[var(--dcc-active)]'
                        : 'border-[var(--dcc-card-border)] bg-[var(--dcc-card)] hover:border-[var(--dcc-border-strong)]'
                    }`}
                  >
                    <div className="space-y-2.5">
                      <MiniModeWireframe mode={preset.id} active={active} />
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="truncate text-[13.5px] font-semibold text-[var(--dcc-text)]">
                            {preset.shortName}
                          </div>
                          <div className="mt-0.5 truncate font-mono-tabular text-[10.5px] text-[var(--dcc-muted)]">
                            {preset.badge}
                          </div>
                        </div>
                        <span
                          className={`grid h-[18px] w-[18px] shrink-0 place-items-center rounded-full border ${
                            active
                              ? 'border-[var(--dcc-ink-btn)] bg-[var(--dcc-ink-btn)] text-[var(--dcc-ink-btn-fg)]'
                              : 'border-[var(--dcc-border-strong)] text-transparent'
                          }`}
                        >
                          <Check size={11} strokeWidth={2.8} />
                        </span>
                      </div>
                      <p className="text-[12px] leading-[1.52] text-[var(--dcc-muted)]">
                        {preset.tagline}
                      </p>
                    </div>
                  </button>
                );
              })}
              <button type="button" data-testid="onboarding-mode-minimal" aria-pressed={minimal}
                onClick={() => updateLayout({ chatLayout: 'minimal' })}
                className={`min-w-0 space-y-2.5 self-stretch rounded-[13px] border p-3 text-left transition-colors ${
                  minimal ? 'border-[var(--dcc-text)] bg-[var(--dcc-active)]'
                    : 'border-[var(--dcc-card-border)] bg-[var(--dcc-card)] hover:border-[var(--dcc-border-strong)]'
                }`}>
                <span aria-hidden className="flex h-[68px] flex-col justify-center gap-1 rounded-lg border border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] px-5">
                  <span className="ml-auto h-1.5 w-1/2 rounded-full bg-[var(--dcc-muted)]" />
                  <span className="h-1.5 w-3/4 rounded-full bg-[var(--dcc-secondary)]" />
                  <span className="mt-1 h-3 rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)]" />
                </span>
                <span className="flex items-center justify-between gap-2 text-sm font-semibold">
                  {t('chatLayout.minimal')}{minimal && <Check aria-hidden size={14} />}
                </span>
                <span className="block text-xs leading-5 text-[var(--dcc-secondary)]">{t('chatLayout.description')}</span>
              </button>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 rounded-[11px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-4 py-3">
              <div className="min-w-0 flex-1">
                <div className="text-[13px] font-medium text-[var(--dcc-text)]">
                  {t('guidance.wizard.openModeLabel')}
                </div>
                <div className="mt-0.5 text-[11.5px] text-[var(--dcc-muted)]">
                  {t('guidance.wizard.openModeDesc')}
                </div>
              </div>
              <div className="inline-flex shrink-0 rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] p-0.5">
                {(['chat', 'terminal'] as const).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => setPreferredOpenMode(mode)}
                    className={`whitespace-nowrap rounded-[7px] px-3 py-1 text-[12px] transition-colors ${
                      preferredOpenMode === mode
                        ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                        : 'text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]'
                    }`}
                  >
                    {mode === 'chat'
                      ? t('guidance.wizard.openModeChat')
                      : t('guidance.wizard.openModeTerminal')}
                  </button>
                ))}
              </div>
            </div>
          </>
        )}

        {step === 4 && (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="inline-flex rounded-[10px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] p-0.5">
                {(
                  [
                    { id: 'system', label: t('guidance.wizard.themeSystem'), icon: RemoteDisplayGlyph },
                    { id: 'dark', label: t('guidance.wizard.themeDark'), icon: ThemeMoonGlyph },
                    { id: 'light', label: t('guidance.wizard.themeLight'), icon: ThemeSunGlyph },
                  ] as const
                ).map(({ id, label, icon: Icon }) => (
                  <button
                    key={id}
                    type="button"
                    data-testid={`onboarding-theme-${id}`}
                    onClick={() => applyThemeChoice(id)}
                    className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[8px] px-3 py-1.5 text-[12px] transition-colors ${
                      themeChoice === id
                        ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                        : 'text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]'
                    }`}
                  >
                    <Icon size={13} className="shrink-0" />
                    <span>{label}</span>
                  </button>
                ))}
              </div>
              <span className="font-mono-tabular text-[11.5px] text-[var(--dcc-muted)]">
                {t('guidance.wizard.skinsCount', { count: CHAT_SKIN_PRESETS.length })}
              </span>
            </div>

            <div className="grid gap-2.5 sm:grid-cols-3">
              {CHAT_SKIN_PRESETS.map((preset) => {
                const active = chatSkin === preset.id;
                return (
                  <button key={preset.id} type="button" data-testid={`onboarding-skin-${preset.id}`}
                    onClick={() => setChatSkin(preset.id)}
                    className={`flex flex-col gap-2 rounded-[11px] border p-2.5 text-left transition-colors ${
                      active
                        ? 'border-[var(--dcc-text)] bg-[var(--dcc-active)]'
                        : 'border-[var(--dcc-card-border)] bg-[var(--dcc-card)] hover:border-[var(--dcc-border-strong)]'
                    }`}>
                    <div className="flex h-[48px] flex-col justify-between rounded-[7px] border border-white/10 p-2"
                      style={{ backgroundColor: preset.swatchBg }}>
                      <div className="ml-auto h-1.5 w-1/2 rounded-full bg-white/15" />
                      <div className="flex items-center justify-between gap-2">
                        <span className="h-1.5 w-3/5 rounded-full opacity-75" style={{ backgroundColor: preset.swatchAccent }} />
                        <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: preset.swatchAccent }} />
                      </div>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="min-w-0 truncate text-[12.5px] font-medium text-[var(--dcc-text)]">
                        {skinLabel(t, preset)}
                      </span>
                      {active && <Check size={13} className="shrink-0 text-[var(--dcc-text)]" />}
                    </div>
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 rounded-[11px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-4 py-3">
              <span className="text-[12.5px] font-medium text-[var(--dcc-text)]">
                {t('guidance.wizard.reasoningLabel')}
              </span>
              <div className="inline-flex shrink-0 rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] p-0.5">
                {(
                  [
                    ['hidden', t('guidance.wizard.reasoningCalm')],
                    ['minimal', t('guidance.wizard.reasoningMinimal')],
                  ] as Array<[ReasoningDisplayMode, string]>
                ).map(([val, lbl]) => (
                  <button key={val} type="button" onClick={() => setReasoningDisplayMode(val)}
                    className={`whitespace-nowrap rounded-[7px] px-2.5 py-1 text-[11.5px] transition-colors ${
                      reasoningDisplayMode === val
                        ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                        : 'text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]'
                    }`}>
                    {lbl}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2 text-[12px] font-medium text-[var(--dcc-secondary)]">
                <span>{t('guidance.wizard.dccStackLabel')}</span>
                <span className="font-mono-tabular text-[11px] text-[var(--dcc-muted)]">
                  {onlineCount} {t('guidance.wizard.dccOnlineCount')}
                </span>
              </div>
              <div className="flex flex-wrap gap-2">
                {dccChoices.map((dcc) => {
                  const selected = preferredDccStack.includes(dcc.id);
                  return (
                    <button
                      key={dcc.id}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => togglePreferredDcc(dcc.id)}
                      className={`inline-flex h-[32px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[9px] border px-2.5 text-[12px] transition-colors ${
                        selected
                          ? 'border-[var(--dcc-text)] bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                          : 'border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-[var(--dcc-secondary)] hover:border-[var(--dcc-border-strong)]'
                      }`}
                    >
                      <DccBrandLogo dccApp={dcc.id} size={13} />
                      <span>{dcc.name}</span>
                      {dcc.online && <span className="h-1.5 w-1.5 rounded-full bg-[var(--dcc-connected)]" />}
                    </button>
                  );
                })}
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-[10px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-3.5 py-2.5 text-[12px]">
                <span className="min-w-0 flex-1 text-[var(--dcc-muted)]">{t('guidance.wizard.dccSetupTip')}</span>
                <div className="flex shrink-0 flex-col items-stretch gap-1.5 sm:flex-row sm:items-center">
                  <button type="button" data-testid="onboarding-setup-dcc-now-btn"
                    onClick={() => {
                      const target = preferredDccStack[0] ?? dccChoices.find(dcc => dcc.online)?.id ?? 'blender';
                      closeWizard();
                      setRailView('home');
                      void openDccSetupDrawer(target);
                    }}
                    className="inline-flex h-[28px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[7px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-canvas)] px-2.5 text-[11.5px] font-medium text-[var(--dcc-text)]">
                    <span>{t('guidance.wizard.dccSetupNowBtn')}</span>
                  </button>
                  <button type="button" data-testid="onboarding-studio-discovery-btn"
                    onClick={() => {
                      closeWizard();
                      requestSettingsTab('mcp');
                      setRailView('settings');
                    }}
                    className="inline-flex h-[28px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[7px] px-2 text-[11.5px] text-[var(--dcc-link)]">
                    <span>{t('guidance.wizard.dccStudioDiscoveryBtn')}</span>
                  </button>
                </div>
              </div>
            </div>

            <div className={canInherit ? 'grid gap-3 sm:grid-cols-3' : 'grid gap-3 sm:grid-cols-2'}>
              {(
                [
                  { id: 'inherit' as const, title: t('executionPolicy.inherit'),
                    badge: t('guidance.common.recommended'), desc: t('executionPolicy.inheritHint') },
                  { id: 'approval' as const, title: t('guidance.wizard.permApprovalTitle'),
                    badge: '', desc: t('guidance.wizard.permApprovalDesc') },
                  { id: 'auto' as const, title: t('executionPolicy.workspaceDefault'),
                    badge: '', desc: t('executionPolicy.workspaceDefaultHint') },
                ] as const
              ).filter(opt => opt.id !== 'inherit' || canInherit).map((opt) => {
                const choice = draftPermissionChoice(useWorkbenchStore.getState());
                const active = (choice === 'workspace-write' ? 'auto' : choice) === opt.id;
                return (
                  <button key={opt.id} type="button" aria-pressed={active}
                    data-permission-choice={opt.id} onClick={() => setPermissionMode(opt.id)}
                    className={`flex flex-col gap-2 rounded-[13px] border p-4 text-left transition-colors ${
                      active
                        ? 'border-[var(--dcc-text)] bg-[var(--dcc-active)]'
                        : 'border-[var(--dcc-card-border)] bg-[var(--dcc-card)] hover:border-[var(--dcc-border-strong)]'
                    }`}>
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="truncate text-[13.5px] font-semibold text-[var(--dcc-text)]">
                          {opt.title}
                        </span>
                        {opt.badge && (
                          <span className="shrink-0 rounded-[5px] bg-[var(--dcc-hover)] px-1.5 py-0.5 text-[10.5px] text-[var(--dcc-secondary)]">
                            {opt.badge}
                          </span>
                        )}
                      </div>
                      <span className={`grid h-[18px] w-[18px] shrink-0 place-items-center rounded-full border ${
                        active
                          ? 'border-[var(--dcc-ink-btn)] bg-[var(--dcc-ink-btn)] text-[var(--dcc-ink-btn-fg)]'
                          : 'border-[var(--dcc-border-strong)] text-transparent'
                      }`}>
                        <Check size={11} strokeWidth={2.8} />
                      </span>
                    </div>
                    <p className="text-[12px] leading-[1.55] text-[var(--dcc-muted)]">{opt.desc}</p>
                  </button>
                );
              })}
            </div>
          </>
        )}
      </div>
    </details>
  );
}

function OnboardingAgentInstall() {
  const { i18n } = useTranslation();
  const readiness = useAssistantReadiness(true);
  return (
    <AgentInstallPanelHost
      renderVerification={id => <AssistantVerification id={id} readiness={readiness} />}
      renderConnections={canSuggestInstall => (
        <section className="min-w-0 space-y-2" aria-labelledby="onboarding-assistant-availability">
          <h2 id="onboarding-assistant-availability" className="text-base font-semibold text-[var(--dcc-text)]">
            {agentInstallCopy(i18n.language).ready}
          </h2>
          <AssistantSetup canSuggestInstall={canSuggestInstall} readiness={readiness} />
        </section>
      )}
    />
  );
}

export default OnboardingWizardModal;
