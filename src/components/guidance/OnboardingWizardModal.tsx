import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Check,
  ChevronLeft,
  ExternalLink,
  Globe,
  Monitor,
  Moon,
  Sun,
} from 'lucide-react';
import { openExternalUrl } from '../../api/workbenchCommands';
import { DCC_ECOSYSTEM_CATALOG, DccBrandLogo } from '../DccBrandLogo';
import DccMcpBrand from '../DccMcpBrand';
import { AGENT_PLATFORM_CATALOG } from '../../config/platformDownloads';
import { WORKSPACE_MODE_LIST, type WorkspaceModeId } from '../../config/workspaceModes';
import { getAvailableLocales } from '../../i18n';
import { useOverlayOcclusion } from '../../lib/useOverlayOcclusion';
import { useGuidanceStore } from '../../stores/useGuidanceStore';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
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
    wizardStep,
    preferredOpenMode,
    preferredDccStack,
    closeWizard,
    setWizardStep,
    setPreferredOpenMode,
    togglePreferredDcc,
    startMicroTour,
    requestSettingsTab,
  } = useGuidanceStore();

  const {
    workspaceMode,
    setWorkspaceMode,
    theme,
    setTheme,
    chatSkin,
    setChatSkin,
    reasoningDisplayMode,
    setReasoningDisplayMode,
    permissionMode,
    setPermissionMode,
    locale,
    setLocale,
    cuemeshOnline,
    cuemeshRuntimes,
    detectedAgents,
    instances,
    setRailView,
    openDccSetupDrawer,
  } = useWorkbenchStore();

  useOverlayOcclusion(wizardOpen);

  const [themeChoice, setThemeChoice] = useState<ThemeChoice>(theme);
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
          startMicroTour(1);
        }
      } else if (event.key === 'Escape') {
        event.preventDefault();
        closeWizard('skipped');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [wizardOpen, wizardStep, setWizardStep, closeWizard, setRailView, startMicroTour]);

  const platformStatuses = useMemo(() => {
    const runtimeText = [
      ...cuemeshRuntimes.map((r) => `${r.agent_id} ${r.name || ''} ${r.provider || ''} ${r.type || ''}`),
      ...detectedAgents.filter((a) => a.installed).map((a) => `${a.id} ${a.display_name}`),
    ]
      .join(' ')
      .toLowerCase();

    return AGENT_PLATFORM_CATALOG.slice(0, 7).map((entry) => {
      const installed =
        entry.id === 'cuemesh'
          ? cuemeshOnline || true
          : entry.runtimeKeywords.some((kw) => runtimeText.includes(kw));
      return { entry, installed };
    });
  }, [cuemeshOnline, cuemeshRuntimes, detectedAgents]);

  const dccChoices = useMemo(() => {
    const onlineApps = new Set(instances.map((i) => i.dccApp.toLowerCase()));
    return FEATURED_DCC_IDS.map((id) => {
      const cat = DCC_ECOSYSTEM_CATALOG.find((c) => c.id === id);
      return {
        id,
        name: cat
          ? cat.name.replace(/^(?:Autodesk|Adobe|SideFX|Foundry|Maxon|Epic Games)\s+/i, '')
          : id.toUpperCase(),
        online: onlineApps.has(id),
      };
    });
  }, [instances]);

  if (!wizardOpen) return null;

  const applyThemeChoice = (choice: ThemeChoice) => {
    setThemeChoice(choice);
    if (choice === 'system') {
      const prefersLight =
        typeof window !== 'undefined' &&
        window.matchMedia?.('(prefers-color-scheme: light)').matches;
      setTheme(prefersLight ? 'light' : 'dark');
    } else {
      setTheme(choice);
    }
  };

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
      startMicroTour(1);
    }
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

          {/* STEP 1: Workspace Mode & Default Open Mode */}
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

              <div className="grid gap-3 sm:grid-cols-2">
                {WORKSPACE_MODE_LIST.map((preset) => {
                  const active = workspaceMode === preset.id;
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
            </div>
          )}

          {/* STEP 2: Theme & 6 Chat Skins (Live Canvas Preview) */}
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

              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="inline-flex rounded-[10px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] p-0.5">
                  {(
                    [
                      { id: 'system', label: t('guidance.wizard.themeSystem'), icon: Monitor },
                      { id: 'dark', label: t('guidance.wizard.themeDark'), icon: Moon },
                      { id: 'light', label: t('guidance.wizard.themeLight'), icon: Sun },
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
                    <button
                      key={preset.id}
                      type="button"
                      data-testid={`onboarding-skin-${preset.id}`}
                      onClick={() => setChatSkin(preset.id)}
                      className={`flex flex-col gap-2 rounded-[11px] border p-2.5 text-left transition-colors ${
                        active
                          ? 'border-[var(--dcc-text)] bg-[var(--dcc-active)]'
                          : 'border-[var(--dcc-card-border)] bg-[var(--dcc-card)] hover:border-[var(--dcc-border-strong)]'
                      }`}
                    >
                      <div
                        className="flex h-[48px] flex-col justify-between rounded-[7px] border border-white/10 p-2"
                        style={{ backgroundColor: preset.swatchBg }}
                      >
                        <div className="ml-auto h-1.5 w-1/2 rounded-full bg-white/15" />
                        <div className="flex items-center justify-between gap-2">
                          <span
                            className="h-1.5 w-3/5 rounded-full opacity-75"
                            style={{ backgroundColor: preset.swatchAccent }}
                          />
                          <span
                            className="h-2.5 w-2.5 rounded-full"
                            style={{ backgroundColor: preset.swatchAccent }}
                          />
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
                    <button
                      key={val}
                      type="button"
                      onClick={() => setReasoningDisplayMode(val)}
                      className={`whitespace-nowrap rounded-[7px] px-2.5 py-1 text-[11.5px] transition-colors ${
                        reasoningDisplayMode === val
                          ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                          : 'text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]'
                      }`}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* STEP 3: Multi-Platform Auto-Discovery + Official Download Guidance + DCC Stack */}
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

              <div className="grid gap-2 sm:grid-cols-2">
                {platformStatuses.map(({ entry, installed }) => (
                  <div
                    key={entry.id}
                    className={`flex items-center justify-between gap-2.5 rounded-[10px] border px-3 py-2 text-[12px] ${
                      installed
                        ? 'border-[var(--dcc-card-border)] bg-[var(--dcc-card)]'
                        : 'border-[var(--dcc-divider)] bg-[var(--dcc-canvas)]/70'
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span
                        className="grid h-6 w-6 shrink-0 place-items-center rounded-[6px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] font-mono-tabular text-[11px] font-bold"
                        style={{ color: installed ? entry.accentColor : 'var(--dcc-muted)' }}
                      >
                        {entry.short}
                      </span>
                      <div className="min-w-0">
                        <div className="truncate font-medium text-[var(--dcc-text)]">
                          {entry.name}
                        </div>
                        <div className="truncate font-mono-tabular text-[11px] text-[var(--dcc-muted)]">
                          {installed
                            ? t('guidance.wizard.platformReady')
                            : t('guidance.wizard.platformMissing')}
                        </div>
                      </div>
                    </div>

                    {installed ? (
                      <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap font-mono-tabular text-[11px] text-[var(--dcc-connected)]">
                        <span className="h-1.5 w-1.5 rounded-full bg-[var(--dcc-connected)]" />
                        <span>{t('guidance.wizard.platformAggregated')}</span>
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void openExternalUrl(entry.downloadUrl)}
                        className="inline-flex h-[28px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[7px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] px-2.5 text-[11.5px] font-medium text-[var(--dcc-text)] transition-colors hover:bg-[var(--dcc-active)]"
                      >
                        <span>{t('guidance.common.officialDownload')}</span>
                        <ExternalLink size={11} className="shrink-0" />
                      </button>
                    )}
                  </div>
                ))}
              </div>

              <div className="space-y-2 pt-1">
                <div className="flex items-center justify-between gap-2 text-[12px] font-medium text-[var(--dcc-secondary)]">
                  <span>{t('guidance.wizard.dccStackLabel')}</span>
                  <span className="font-mono-tabular text-[11px] text-[var(--dcc-muted)]">
                    {instances.length} {t('guidance.wizard.dccOnlineCount')}
                  </span>
                </div>
                <div className="flex flex-wrap gap-2">
                  {dccChoices.map((dcc) => {
                    const selected = preferredDccStack.includes(dcc.id);
                    return (
                      <button
                        key={dcc.id}
                        type="button"
                        onClick={() => togglePreferredDcc(dcc.id)}
                        className={`inline-flex h-[32px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[9px] border px-2.5 text-[12px] transition-colors ${
                          selected
                            ? 'border-[var(--dcc-text)] bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                            : 'border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-[var(--dcc-secondary)] hover:border-[var(--dcc-border-strong)]'
                        }`}
                      >
                        <DccBrandLogo dccApp={dcc.id} size={13} />
                        <span>{dcc.name}</span>
                        {dcc.online && (
                          <span className="h-1.5 w-1.5 rounded-full bg-[var(--dcc-connected)]" />
                        )}
                      </button>
                    );
                  })}
                </div>

                {/* Actionable DCC Adapter Setup & Studio Discovery Strip */}
                <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-[10px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-3.5 py-2.5 text-[12px]">
                  <span className="min-w-0 flex-1 text-[var(--dcc-muted)]">
                    {t('guidance.wizard.dccSetupTip')}
                  </span>
                  <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                    <button type="button" className="inline-flex min-h-7 shrink-0 items-center whitespace-nowrap rounded-lg border border-[var(--dcc-border-strong)] px-2.5 text-xs hover:bg-[var(--dcc-hover)]"
                      onClick={() => {
                        closeWizard('skipped');
                        window.dispatchEvent(new CustomEvent('dcc-buddy:guide-connect'));
                      }}>
                      {t('desktopGuide.verify')}
                    </button>
                    <button
                      type="button"
                      data-testid="onboarding-setup-dcc-now-btn"
                      onClick={() => {
                        const targetDcc =
                          preferredDccStack.find(
                            (id) => !dccChoices.find((c) => c.id === id)?.online,
                          ) ||
                          preferredDccStack[0] ||
                          'maya';
                        closeWizard('completed');
                        setRailView('home');
                        void openDccSetupDrawer(targetDcc);
                      }}
                      className="inline-flex h-[28px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[7px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-canvas)] px-2.5 text-[11.5px] font-medium text-[var(--dcc-text)] transition-colors hover:bg-[var(--dcc-active)]"
                    >
                      <span>{t('guidance.wizard.dccSetupNowBtn')}</span>
                    </button>
                    <button
                      type="button"
                      data-testid="onboarding-studio-discovery-btn"
                      onClick={() => {
                        closeWizard('completed');
                        requestSettingsTab('mcp');
                        setRailView('settings');
                      }}
                      className="inline-flex h-[28px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[7px] px-2 text-[11.5px] text-[var(--dcc-link)] transition-colors hover:bg-[var(--dcc-hover)]"
                    >
                      <span>{t('guidance.wizard.dccStudioDiscoveryBtn')}</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* STEP 4: Safety Boundaries & Ready */}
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

              <div className="grid gap-3 sm:grid-cols-2">
                {(
                  [
                    {
                      id: 'approval' as const,
                      title: t('guidance.wizard.permApprovalTitle'),
                      badge: t('guidance.common.recommended'),
                      desc: t('guidance.wizard.permApprovalDesc'),
                    },
                    {
                      id: 'auto' as const,
                      title: t('guidance.wizard.permAutoTitle'),
                      badge: '',
                      desc: t('guidance.wizard.permAutoDesc'),
                    },
                  ] as const
                ).map((opt) => {
                  const active = permissionMode === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setPermissionMode(opt.id)}
                      className={`flex flex-col gap-2 rounded-[13px] border p-4 text-left transition-colors ${
                        active
                          ? 'border-[var(--dcc-text)] bg-[var(--dcc-active)]'
                          : 'border-[var(--dcc-card-border)] bg-[var(--dcc-card)] hover:border-[var(--dcc-border-strong)]'
                      }`}
                    >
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
                      <p className="text-[12px] leading-[1.55] text-[var(--dcc-muted)]">
                        {opt.desc}
                      </p>
                    </button>
                  );
                })}
              </div>

              <div className="rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-4 text-[12.5px] leading-[1.6] text-[var(--dcc-secondary)]">
                {t('guidance.wizard.readyNote')}
              </div>
            </div>
          )}
        </div>

        {/* Footer (Orca: Skip on left, Back + Continue Ctrl+Enter on right) */}
        <footer className="flex shrink-0 items-center justify-between gap-3 border-t border-[var(--dcc-divider)] px-7 py-4 sm:px-8">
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
              <span className="rounded bg-black/15 px-1.5 py-0.5 font-mono-tabular text-[10.5px] opacity-80">
                Ctrl ↵
              </span>
            </button>
          </div>
        </footer>
      </section>
    </div>
  );
}

export default OnboardingWizardModal;
