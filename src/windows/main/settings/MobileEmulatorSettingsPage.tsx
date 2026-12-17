import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  FolderOpen,
  RefreshCw,
  Smartphone,
  Terminal,
} from 'lucide-react';
import { openExternalUrl, pickProjectFolderNative } from '../../../api/workbenchCommands';
import { ANDROID_STUDIO_DOWNLOAD_URL } from '../../../config/platformDownloads';
import { JustInTimeSkillBar } from '../../../components/guidance/WhatsNewShowcaseModal';
import { useWorkbenchStore } from '../../../stores/useWorkbenchStore';

interface EmulatorPrefs {
  enabled: boolean;
  sdkPath: string;
  defaultDevice: 'last_used' | 'pixel_9_api35' | 'webview_mobile';
  cliSkillInstalled: boolean;
}

const EMULATOR_STORAGE_KEY = 'dcc_buddy_emulator_prefs_v1';

function loadEmulatorPrefs(): EmulatorPrefs {
  try {
    const raw = window.localStorage.getItem(EMULATOR_STORAGE_KEY);
    if (!raw) {
      return {
        enabled: true,
        sdkPath: '',
        defaultDevice: 'last_used',
        cliSkillInstalled: false,
      };
    }
    const parsed = JSON.parse(raw) as Partial<EmulatorPrefs>;
    return {
      enabled: parsed.enabled !== false,
      sdkPath: typeof parsed.sdkPath === 'string' ? parsed.sdkPath : '',
      defaultDevice:
        parsed.defaultDevice === 'pixel_9_api35' || parsed.defaultDevice === 'webview_mobile'
          ? parsed.defaultDevice
          : 'last_used',
      cliSkillInstalled: Boolean(parsed.cliSkillInstalled),
    };
  } catch {
    return {
      enabled: true,
      sdkPath: '',
      defaultDevice: 'last_used',
      cliSkillInstalled: false,
    };
  }
}

function saveEmulatorPrefs(prefs: EmulatorPrefs): void {
  try {
    window.localStorage.setItem(EMULATOR_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage errors in restricted environments.
  }
}

const CLI_COMMANDS = [
  'cuemesh emulator list --json',
  'cuemesh emulator attach "Pixel 9" --json',
  'cuemesh emulator tap 0.5 0.7 --json',
  'cuemesh emulator type "hello" --json',
];

const EXAMPLE_PROMPTS = [
  'Using CueMesh CLI, attach to the active Android emulator, open DCC Buddy Mobile pairing, complete onboarding, and report any unclear step.',
  'With CueMesh CLI, test the remote Maya viewport status flow on mobile portrait layout, capture any overflow, and summarize which step fails.',
  'Using CueMesh CLI, verify QR pairing and push notification delivery from desktop to mobile, then confirm the final connected state.',
];

export function MobileEmulatorSettingsPage() {
  const { t } = useTranslation();
  const { showToast } = useWorkbenchStore();
  const [prefs, setPrefs] = useState<EmulatorPrefs>(() => loadEmulatorPrefs());

  const updatePrefs = (patch: Partial<EmulatorPrefs>) => {
    setPrefs((prev) => {
      const next = { ...prev, ...patch };
      saveEmulatorPrefs(next);
      return next;
    });
  };

  const sdkReady = Boolean(prefs.sdkPath.trim());

  const handleLocateSdk = async () => {
    const picked = await pickProjectFolderNative();
    if (picked) {
      updatePrefs({ sdkPath: picked });
      showToast(t('guidance.emulator.sdkLinkedToast', { path: picked }));
    }
  };

  const handleInstallSkill = async () => {
    updatePrefs({ cliSkillInstalled: true });
    await navigator.clipboard
      ?.writeText('cuemesh skills install-stub emulator --all')
      .catch(() => undefined);
    showToast(t('guidance.emulator.skillInstalledToast'));
  };

  return (
    <div className="space-y-5" data-testid="settings-emulator-page">
      {/* Core Emulator Configuration */}
      <section className="space-y-4 rounded-[14px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-4">
        {/* Enable Toggle */}
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 text-[13.5px] font-semibold text-[var(--dcc-text)]">
              <Smartphone size={14.5} className="shrink-0 text-[var(--dcc-secondary)]" />
              <span>{t('guidance.emulator.enableTitle')}</span>
            </div>
            <p className="mt-0.5 text-[12px] text-[var(--dcc-muted)]">
              {t('guidance.emulator.enableDesc')}
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={prefs.enabled}
            onClick={() => updatePrefs({ enabled: !prefs.enabled })}
            className={`relative mt-0.5 inline-flex h-[20px] w-[36px] shrink-0 items-center rounded-full border transition-colors ${
              prefs.enabled
                ? 'border-[var(--dcc-text)] bg-[var(--dcc-ink-btn)]'
                : 'border-[var(--dcc-border-strong)] bg-[var(--dcc-canvas)]'
            }`}
          >
            <span
              className={`inline-block h-[14px] w-[14px] rounded-full transition-transform ${
                prefs.enabled
                  ? 'translate-x-[18px] bg-[var(--dcc-ink-btn-fg)]'
                  : 'translate-x-[2px] bg-[var(--dcc-muted)]'
              }`}
            />
          </button>
        </div>

        {/* Availability / Android SDK */}
        <div className="space-y-2.5 border-t border-[var(--dcc-divider)] pt-3.5">
          <div className="flex items-center justify-between gap-2">
            <div className="text-[12.5px] font-medium text-[var(--dcc-text)]">
              {t('guidance.emulator.availabilityTitle')}
            </div>
            <span
              className={`rounded-full border px-2 py-0.5 text-[10.5px] font-medium ${
                sdkReady
                  ? 'border-[var(--dcc-connected)]/35 bg-[var(--dcc-connected)]/10 text-[var(--dcc-connected)]'
                  : 'border-[var(--dcc-warning)]/35 bg-[var(--dcc-warning)]/10 text-[var(--dcc-warning)]'
              }`}
            >
              {sdkReady ? t('guidance.emulator.sdkReady') : t('guidance.emulator.sdkNeedsSetup')}
            </span>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-[10px] border border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] p-3">
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="text-[12.5px] font-medium text-[var(--dcc-text)]">Android SDK</div>
              <p className="truncate text-[11.5px] text-[var(--dcc-muted)]">
                {sdkReady ? prefs.sdkPath : t('guidance.emulator.sdkMissingDesc')}
              </p>
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void openExternalUrl(ANDROID_STUDIO_DOWNLOAD_URL)}
                className="inline-flex h-[30px] items-center gap-1.5 whitespace-nowrap rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 text-[11.5px] font-medium text-[var(--dcc-text)] transition-colors hover:border-[var(--dcc-border-strong)]"
              >
                <span>{t('guidance.emulator.downloadAndroidStudio')}</span>
                <ExternalLink size={11} />
              </button>
              <button
                type="button"
                onClick={() => void handleLocateSdk()}
                className="inline-flex h-[30px] items-center gap-1.5 whitespace-nowrap rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 text-[11.5px] text-[var(--dcc-secondary)] transition-colors hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
              >
                <FolderOpen size={12} />
                <span>{t('guidance.emulator.locateSdkBtn')}</span>
              </button>
            </div>
          </div>
        </div>

        {/* Default Open Device */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--dcc-divider)] pt-3.5">
          <div className="min-w-0 flex-1">
            <div className="text-[12.5px] font-medium text-[var(--dcc-text)]">
              {t('guidance.emulator.onOpenTitle')}
            </div>
            <p className="mt-0.5 text-[11.5px] text-[var(--dcc-muted)]">
              {t('guidance.emulator.onOpenDesc')}
            </p>
          </div>
          <select
            value={prefs.defaultDevice}
            onChange={(e) =>
              updatePrefs({
                defaultDevice: e.target.value as EmulatorPrefs['defaultDevice'],
              })
            }
            aria-label={t('guidance.emulator.onOpenTitle')}
            className="h-[32px] shrink-0 rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 text-[12px] text-[var(--dcc-text)] focus:border-[var(--dcc-border-strong)] focus:outline-none"
          >
            <option value="last_used">{t('guidance.emulator.deviceLastUsed')}</option>
            <option value="pixel_9_api35">Android Pixel 9 (API 35)</option>
            <option value="webview_mobile">{t('guidance.emulator.deviceWebView')}</option>
          </select>
        </div>
      </section>

      {/* CueMesh CLI Emulator Control */}
      <section className="space-y-4 rounded-[14px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex items-center gap-2">
              <Terminal size={14.5} className="shrink-0 text-[var(--dcc-secondary)]" />
              <h3 className="text-[13.5px] font-semibold text-[var(--dcc-text)]">
                {t('guidance.emulator.cliTitle')}
              </h3>
              <span
                className={`rounded-full border px-2 py-0.5 text-[10.5px] font-medium ${
                  prefs.cliSkillInstalled
                    ? 'border-[var(--dcc-connected)]/35 bg-[var(--dcc-connected)]/10 text-[var(--dcc-connected)]'
                    : 'border-[var(--dcc-warning)]/35 bg-[var(--dcc-warning)]/10 text-[var(--dcc-warning)]'
                }`}
              >
                {prefs.cliSkillInstalled
                  ? t('guidance.orchestration.installed')
                  : t('guidance.orchestration.notInstalled')}
              </span>
            </div>
            <p className="text-[12px] text-[var(--dcc-muted)]">
              {t('guidance.emulator.cliDesc')}
            </p>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => void handleInstallSkill()}
              className="inline-flex h-[30px] items-center gap-1.5 whitespace-nowrap rounded-[8px] bg-[var(--dcc-ink-btn)] px-3 text-[12px] font-semibold text-[var(--dcc-ink-btn-fg)] transition-opacity hover:opacity-90"
            >
              {prefs.cliSkillInstalled ? <Check size={12.5} /> : <Download size={12.5} />}
              <span>
                {prefs.cliSkillInstalled
                  ? t('guidance.orchestration.reinstallBtn')
                  : t('guidance.orchestration.installBtn')}
              </span>
            </button>
            <button
              type="button"
              onClick={() => showToast(t('guidance.orchestration.recheckToast'))}
              className="inline-flex h-[30px] items-center gap-1.5 whitespace-nowrap rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 text-[12px] text-[var(--dcc-secondary)] hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
            >
              <RefreshCw size={12} />
              <span>{t('guidance.orchestration.recheckBtn')}</span>
            </button>
          </div>
        </div>

        {/* Common CLI Commands */}
        <div className="space-y-2 border-t border-[var(--dcc-divider)] pt-3">
          <div className="text-[12px] font-medium text-[var(--dcc-text)]">
            {t('guidance.emulator.commonCommandsTitle')}
          </div>
          <div className="grid gap-1.5 sm:grid-cols-2">
            {CLI_COMMANDS.map((cmd) => (
              <button
                key={cmd}
                type="button"
                onClick={() => {
                  void navigator.clipboard?.writeText(cmd).catch(() => undefined);
                  showToast(`${t('guidance.common.copied')}: ${cmd}`);
                }}
                className="flex items-center justify-between gap-2 rounded-[8px] border border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] px-2.5 py-2 text-left font-mono-tabular text-[11px] text-[var(--dcc-secondary)] transition-colors hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
              >
                <span className="min-w-0 truncate">{cmd}</span>
                <Copy size={11} className="shrink-0 text-[var(--dcc-muted)]" />
              </button>
            ))}
          </div>
        </div>

        {/* Example Prompts */}
        <div className="space-y-2 border-t border-[var(--dcc-divider)] pt-3">
          <div className="text-[12px] font-medium text-[var(--dcc-text)]">
            {t('guidance.emulator.examplePromptsTitle')}
          </div>
          <div className="space-y-1.5">
            {EXAMPLE_PROMPTS.map((prompt, idx) => (
              <button
                key={idx}
                type="button"
                onClick={() => {
                  void navigator.clipboard?.writeText(prompt).catch(() => undefined);
                  showToast(t('guidance.common.copied'));
                }}
                className="flex w-full items-start justify-between gap-3 rounded-[9px] border border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] px-3 py-2.5 text-left text-[11.5px] leading-[1.5] text-[var(--dcc-secondary)] transition-colors hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
              >
                <span className="min-w-0 flex-1">&ldquo;{prompt}&rdquo;</span>
                <Copy size={12} className="mt-0.5 shrink-0 text-[var(--dcc-muted)]" />
              </button>
            ))}
          </div>
        </div>
      </section>

      {/* Just-in-Time Skill Bar when CLI skill is not yet installed */}
      {!prefs.cliSkillInstalled && (
        <JustInTimeSkillBar
          barId="mobile-emulator-cli-skill"
          message={`${t('guidance.emulator.jitLabel')} · ${t('guidance.emulator.jitDesc')}`}
          actionLabel={t('guidance.emulator.jitAction')}
          onInstall={() => void handleInstallSkill()}
        />
      )}
    </div>
  );
}
