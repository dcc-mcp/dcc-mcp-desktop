/**
 * One-click local voice runtime installer, status, enable/disable/remove controls,
 * and offline customizable DCC glossary editor in Settings (#99).
 */

import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { DownloadsIcon } from '@auroraview/icons/ui';
import {
  AlertCircle,
  BookOpen,
  CheckCircle2,
  Loader2,
  Plus,
  Power,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import {
  formatBytesCompact,
  getLocalVoiceStatus,
  installLocalVoiceRuntime,
  removeLocalVoiceRuntime,
  setLocalVoiceEnabled,
  type LocalVoiceStatusSnapshot,
} from '../../../api/localVoiceClient';
import {
  BUILTIN_DCC_GLOSSARY,
  applyDccVoiceGlossary,
  loadCustomGlossaryTerms,
  saveCustomGlossaryTerms,
} from '../../../lib/voiceGlossary';
import { useWorkbenchStore } from '../../../stores/useWorkbenchStore';

type InstallPhase = 'idle' | 'downloading' | 'verifying' | 'enabling';

export function LocalVoiceSetupCard() {
  const { t } = useTranslation();
  const { showToast } = useWorkbenchStore();

  const [status, setStatus] = useState<LocalVoiceStatusSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [selectedModel, setSelectedModel] = useState('ggml-base');
  const [phase, setPhase] = useState<InstallPhase>('idle');
  const [busyAction, setBusyAction] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  const [customTerms, setCustomTerms] = useState<string[]>(() => loadCustomGlossaryTerms());
  const [termDraft, setTermDraft] = useState('');
  const [previewSample, setPreviewSample] = useState('');

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const snap = await getLocalVoiceStatus();
      setStatus(snap);
      if (snap?.selectedModel) {
        setSelectedModel(snap.selectedModel);
      } else if (snap?.models?.[0]?.id) {
        setSelectedModel(snap.models[0].id);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const activeModelObj =
    status?.models.find((m) => m.id === selectedModel) ?? status?.models[0] ?? null;
  const totalDownloadBytes = (status?.runtimeSizeBytes ?? 0) + (activeModelObj?.sizeBytes ?? 0);

  const handleOneClickInstallAndEnable = async () => {
    if (phase !== 'idle' || busyAction) return;
    setErrorText(null);
    setPhase('downloading');
    try {
      const report = await installLocalVoiceRuntime({ modelId: selectedModel });
      setPhase('verifying');
      if (report.model.status === 'failed') {
        throw new Error(
          t(
            'localVoice.modelVerifyFailed',
            'Model download or SHA-256 verification failed ({{error}}). Local voice remains disabled and existing dictation is unchanged.',
            { error: report.model.error },
          ),
        );
      }
      setPhase('enabling');
      const next = await setLocalVoiceEnabled(true, selectedModel);
      setStatus(next);
      showToast(t('localVoice.enabledToast', 'Local offline voice verified and enabled'));
    } catch (err) {
      // Failed download or SHA-256 mismatch must NEVER enable local voice.
      const msg = err instanceof Error ? err.message : String(err);
      setErrorText(msg);
      const latest = await getLocalVoiceStatus();
      if (latest) setStatus(latest);
    } finally {
      setPhase('idle');
    }
  };

  const handleToggleEnabled = async () => {
    if (!status || busyAction) return;
    setBusyAction(true);
    setErrorText(null);
    try {
      const next = await setLocalVoiceEnabled(!status.enabled, selectedModel);
      setStatus(next);
      showToast(
        next.enabled
          ? t('localVoice.enabledToast', 'Local offline voice verified and enabled')
          : t('localVoice.disabledToast', 'Local offline voice disabled (using existing dictation path)'),
      );
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(false);
    }
  };

  const handleRemove = async () => {
    if (busyAction) return;
    setBusyAction(true);
    setErrorText(null);
    try {
      const next = await removeLocalVoiceRuntime();
      setStatus(next);
      showToast(t('localVoice.removedToast', 'Local voice runtime removed'));
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(false);
    }
  };

  const handleAddTerm = () => {
    const clean = termDraft.trim();
    if (!clean) return;
    const saved = saveCustomGlossaryTerms([...customTerms, clean]);
    setCustomTerms(saved);
    setTermDraft('');
  };

  const handleRemoveTerm = (term: string) => {
    const saved = saveCustomGlossaryTerms(customTerms.filter((tItem) => tItem !== term));
    setCustomTerms(saved);
  };

  const previewResult = previewSample.trim()
    ? applyDccVoiceGlossary(previewSample, customTerms)
    : null;

  return (
    <section
      data-testid="local-voice-setup-card"
      className="space-y-4 rounded-[15px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-4"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <ShieldCheck size={14} className="shrink-0 text-[var(--dcc-secondary)]" />
            <h2 className="truncate text-[13.5px] font-semibold text-[var(--dcc-text)]">
              {t('localVoice.title', 'Local Offline Voice & DCC Glossary')}
            </h2>
            {status?.enabled && (
              <span className="inline-flex items-center gap-1 rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2 py-0.5 text-[10.5px] text-[var(--dcc-connected)]">
                <CheckCircle2 size={11} />
                {status.bridge.ready
                  ? t('localVoice.badgeReady', 'Local Ready')
                  : t('localVoice.badgeEnabled', 'Enabled')}
              </span>
            )}
          </div>
          <p className="text-[11.5px] text-[var(--dcc-muted)]">
            {t(
              'localVoice.subtitle',
              'Install the SHA-256 verified local speech runtime for private offline dictation across composer, CueMesh, and embedded DCC panels, with automatic fallback if unavailable.',
            )}
          </p>
        </div>
        {loading && <Loader2 size={14} className="shrink-0 animate-spin text-[var(--dcc-muted)]" />}
      </div>

      {/* Manifest summary & model selector */}
      <div className="space-y-2.5 border-t border-[var(--dcc-divider)] pt-3">
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <div className="rounded-[10px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 py-2 text-[11.5px]">
            <div className="text-[var(--dcc-muted)]">{t('localVoice.runtimeLabel', 'Pinned Runtime')}</div>
            <div className="mt-0.5 font-mono-tabular font-medium text-[var(--dcc-text)]">
              {status
                ? `${status.runtimeId} ${status.runtimeVersion} (${status.variant ?? status.target})`
                : 'whisper.cpp (manifest)'}
            </div>
            {status && status.runtimeSizeBytes > 0 && (
              <div className="mt-0.5 font-mono-tabular text-[10.5px] text-[var(--dcc-muted)]">
                {t('localVoice.downloadSize', 'Estimated download: {{size}}', {
                  size: formatBytesCompact(totalDownloadBytes),
                })}
              </div>
            )}
          </div>

          <label className="block rounded-[10px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 py-2 text-[11.5px]">
            <span className="text-[var(--dcc-muted)]">{t('localVoice.modelLabel', 'Speech Model')}</span>
            <select
              value={selectedModel}
              onChange={(e) => setSelectedModel(e.target.value)}
              disabled={phase !== 'idle' || busyAction || !status}
              data-testid="local-voice-model-select"
              className="mt-1 h-[28px] w-full rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 font-mono-tabular text-[11.5px] text-[var(--dcc-text)] focus:border-[var(--dcc-border-strong)] focus:outline-none"
            >
              {(status?.models ?? [{ id: 'ggml-base', file: 'ggml-base.bin', sizeBytes: 147951465, installed: false }]).map(
                (m) => (
                  <option key={m.id} value={m.id}>
                    {m.id} · {formatBytesCompact(m.sizeBytes)}
                    {m.installed ? ` (${t('localVoice.installedShort', 'Installed')})` : ''}
                  </option>
                ),
              )}
            </select>
          </label>
        </div>

        {/* Action row */}
        <div className="flex flex-wrap items-center gap-2">
          {!status?.installed ? (
            <>
              <button
                type="button"
                data-testid="local-voice-install-btn"
                disabled={phase !== 'idle' || loading || (status !== null && !status.supported)}
                onClick={() => void handleOneClickInstallAndEnable()}
                className="inline-flex h-[34px] items-center gap-1.5 rounded-[9px] bg-[var(--dcc-text)] px-3.5 text-[12px] font-medium text-[var(--dcc-canvas)] transition-opacity hover:opacity-90 disabled:opacity-50"
              >
                {phase !== 'idle' ? (
                  <Loader2 size={13} className="animate-spin" />
                ) : (
                  <DownloadsIcon decorative size={13} />
                )}
                <span>
                  {phase === 'downloading'
                    ? t('localVoice.phaseDownloading', 'Downloading & verifying SHA-256…')
                    : phase === 'verifying'
                      ? t('localVoice.phaseVerifying', 'Verifying integrity…')
                      : phase === 'enabling'
                        ? t('localVoice.phaseEnabling', 'Starting local voice bridge…')
                        : t('localVoice.oneClickInstall', 'Download & enable local voice')}
                </span>
              </button>
              {(Boolean(status?.runtimePath) || status?.models?.some((m) => m.installed)) && (
                <button
                  type="button"
                  data-testid="local-voice-remove-btn"
                  disabled={busyAction || phase !== 'idle'}
                  onClick={() => void handleRemove()}
                  className="inline-flex h-[34px] items-center gap-1.5 rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 text-[12px] text-[var(--dcc-secondary)] hover:border-[var(--dcc-failed)] hover:text-[var(--dcc-failed)] disabled:opacity-50"
                >
                  <Trash2 size={13} />
                  <span>{t('localVoice.removeBtn', 'Remove runtime')}</span>
                </button>
              )}
            </>
          ) : (
            <>
              <button
                type="button"
                data-testid="local-voice-toggle-btn"
                disabled={busyAction}
                onClick={() => void handleToggleEnabled()}
                className="inline-flex h-[32px] items-center gap-1.5 rounded-[9px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-canvas)] px-3 text-[12px] font-medium text-[var(--dcc-text)] hover:bg-[var(--dcc-hover)] disabled:opacity-50"
              >
                <Power size={13} />
                <span>
                  {status.enabled
                    ? t('localVoice.disableBtn', 'Disable local voice')
                    : t('localVoice.enableBtn', 'Enable local voice')}
                </span>
              </button>
              <button
                type="button"
                data-testid="local-voice-remove-btn"
                disabled={busyAction}
                onClick={() => void handleRemove()}
                className="inline-flex h-[32px] items-center gap-1.5 rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 text-[12px] text-[var(--dcc-secondary)] hover:border-[var(--dcc-failed)] hover:text-[var(--dcc-failed)] disabled:opacity-50"
              >
                <Trash2 size={13} />
                <span>{t('localVoice.removeBtn', 'Remove runtime')}</span>
              </button>
            </>
          )}
        </div>

        {status?.bridge.avx2FallbackUsed && (
          <p className="text-[11px] text-[var(--dcc-secondary)]">
            {t(
              'localVoice.avx2FallbackNotice',
              'CPU without AVX2 detected — automatically using the non-AVX2 fallback runtime.',
            )}
          </p>
        )}

        {errorText && (
          <div
            role="alert"
            data-testid="local-voice-error-alert"
            className="flex items-start gap-2 rounded-[10px] border border-[var(--dcc-failed)] bg-[var(--dcc-canvas)] px-3 py-2 text-[11.5px] text-[var(--dcc-failed)]"
          >
            <AlertCircle size={14} className="mt-0.5 shrink-0" />
            <span>{errorText}</span>
          </div>
        )}
      </div>

      {/* Offline DCC Glossary customization */}
      <div className="space-y-2.5 border-t border-[var(--dcc-divider)] pt-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-[12px] font-medium text-[var(--dcc-text)]">
            <BookOpen size={13} className="text-[var(--dcc-secondary)]" />
            <span>{t('localVoice.glossaryTitle', 'Offline DCC Domain Glossary')}</span>
          </div>
          <span className="font-mono-tabular text-[10.5px] text-[var(--dcc-muted)]">
            {t('localVoice.glossaryCount', '{{builtin}} built-in · {{custom}} custom', {
              builtin: BUILTIN_DCC_GLOSSARY.length,
              custom: customTerms.length,
            })}
          </span>
        </div>
        <p className="text-[11px] text-[var(--dcc-muted)]">
          {t(
            'localVoice.glossaryDesc',
            'Normalizes mixed Chinese/English DCC terms (Maya, Houdini, CueMesh, USD Stage, poleVectorConstraint) and your studio terms completely offline without LLM calls.',
          )}
        </p>

        <div className="flex gap-2">
          <input
            type="text"
            value={termDraft}
            onChange={(e) => setTermDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                handleAddTerm();
              }
            }}
            data-testid="local-voice-glossary-input"
            placeholder={t('localVoice.glossaryPlaceholder', 'Add custom studio term (e.g. RigControlNode)…')}
            className="h-[32px] flex-1 rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 text-[12px] text-[var(--dcc-text)] placeholder:text-[var(--dcc-muted)] focus:border-[var(--dcc-border-strong)] focus:outline-none"
          />
          <button
            type="button"
            onClick={handleAddTerm}
            data-testid="local-voice-glossary-add-btn"
            className="inline-flex h-[32px] shrink-0 items-center gap-1 rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 text-[12px] text-[var(--dcc-text)] hover:border-[var(--dcc-border-strong)] hover:bg-[var(--dcc-hover)]"
          >
            <Plus size={13} />
            <span>{t('localVoice.glossaryAdd', 'Add')}</span>
          </button>
        </div>

        {customTerms.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {customTerms.map((term) => (
              <span
                key={term}
                className="inline-flex items-center gap-1 rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 py-0.5 font-mono-tabular text-[11px] text-[var(--dcc-text)]"
              >
                <span>{term}</span>
                <button
                  type="button"
                  onClick={() => handleRemoveTerm(term)}
                  aria-label={`Remove ${term}`}
                  className="text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]"
                >
                  <X size={11} />
                </button>
              </span>
            ))}
          </div>
        )}

        <div className="space-y-1">
          <input
            type="text"
            value={previewSample}
            onChange={(e) => setPreviewSample(e.target.value)}
            data-testid="local-voice-glossary-preview-input"
            placeholder={t(
              'localVoice.glossaryTestPlaceholder',
              'Test offline glossary (e.g. "检查胡迪尼里的 pole vector constraint")…',
            )}
            className="h-[30px] w-full rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 text-[11.5px] text-[var(--dcc-text)] placeholder:text-[var(--dcc-muted)] focus:border-[var(--dcc-border-strong)] focus:outline-none"
          />
          {previewResult && (
            <div
              data-testid="local-voice-glossary-preview-output"
              className="rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 py-1.5 font-mono-tabular text-[11.5px] text-[var(--dcc-text)]"
            >
              {previewResult.text}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
