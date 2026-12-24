import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Loader2, Mic, Shield } from 'lucide-react';
import {
  getCueMeshLiveConfig,
  patchCueMeshLiveConfig,
  type CueMeshLiveApprovalConfig,
  type CueMeshLiveConfig,
} from '../../../api/liveCallClient';
import { useWorkbenchStore } from '../../../stores/useWorkbenchStore';

const VOICE_PERSONAS = ['juniper', 'coral', 'alloy', 'sage', 'shimmer', 'ash', 'echo', 'verse'] as const;
const SPEECH_MODEL_PRESETS = [
  { value: '', label: 'Default' },
  { value: 'gpt-realtime', label: 'gpt-realtime' },
  { value: 'gpt-realtime-mini', label: 'gpt-realtime-mini' },
  { value: 'gpt-4o-realtime-preview', label: 'gpt-4o-realtime-preview' },
] as const;
const EXECUTION_EFFORTS = ['', 'low', 'medium', 'high', 'xhigh', 'ultra'] as const;

const DEFAULT_APPROVAL: CueMeshLiveApprovalConfig = {
  mode: 'ui',
  voice_max_risk: 'read',
  always_ui: ['delete', 'overwrite', 'format', 'publish', 'payment'],
};

export function VoiceModelsConfigCard() {
  const { t } = useTranslation();
  const { modelCatalog, setPermissionMode, showToast } = useWorkbenchStore();

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [voiceModel, setVoiceModel] = useState('');
  const [voice, setVoice] = useState('juniper');
  const [executionModel, setExecutionModel] = useState('');
  const [executionEffort, setExecutionEffort] = useState('');
  const [approval, setApproval] = useState<CueMeshLiveApprovalConfig>(DEFAULT_APPROVAL);
  const [errorText, setErrorText] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    void getCueMeshLiveConfig()
      .then((cfg) => {
        if (!active) return;
        setVoiceModel(cfg.voice_model ?? '');
        setVoice(cfg.voice?.trim() || 'juniper');
        setExecutionModel(cfg.execution_model ?? '');
        setExecutionEffort(cfg.execution_effort ?? '');
        setApproval(cfg.approval ?? DEFAULT_APPROVAL);
        setErrorText(null);
      })
      .catch(() => {
        if (!active) return;
        // Keep editable defaults when CueMesh is still starting up.
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const handleSave = async () => {
    setSaving(true);
    setErrorText(null);
    const payload: CueMeshLiveConfig = {
      approval,
      voice_model: voiceModel.trim() || null,
      voice: voice.trim() || 'juniper',
      execution_model: executionModel.trim() || null,
      execution_effort: executionEffort.trim() || null,
    };
    try {
      const saved = await patchCueMeshLiveConfig(payload);
      setVoiceModel(saved.voice_model ?? '');
      setVoice(saved.voice?.trim() || 'juniper');
      setExecutionModel(saved.execution_model ?? '');
      setExecutionEffort(saved.execution_effort ?? '');
      const savedApproval = saved.approval ?? approval;
      setApproval(savedApproval);
      setPermissionMode(savedApproval.mode === 'auto' ? 'auto' : 'approval');
      showToast(t('voiceSettings.savedToast', 'Voice & execution model settings saved'));
    } catch (err) {
      const msg = err instanceof Error ? err.message : t('voiceSettings.saveError');
      setErrorText(msg);
      showToast(t('voiceSettings.saveError', 'Failed to save voice settings'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <section
      data-testid="voice-models-config-card"
      className="space-y-4 rounded-[15px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-4"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <div className="flex items-center gap-2">
            <Mic size={14} className="shrink-0 text-[var(--dcc-secondary)]" />
            <h2 className="truncate text-[13.5px] font-semibold text-[var(--dcc-text)]">
              {t('voiceSettings.modelsTitle', 'Voice & Execution Models')}
            </h2>
          </div>
          <p className="text-[11.5px] text-[var(--dcc-muted)]">
            {t(
              'voiceSettings.modelsSubtitle',
              'Configure the realtime speech model separately from the backend execution brain that runs tools and commands.',
            )}
          </p>
        </div>
        {loading && <Loader2 size={14} className="shrink-0 animate-spin text-[var(--dcc-muted)]" />}
      </div>

      <fieldset disabled={loading || saving} className="space-y-4 disabled:opacity-75">
      {/* 1. Realtime Speech Model (Audio Transport) */}
      <div className="space-y-2 border-t border-[var(--dcc-divider)] pt-3">
        <label className="block space-y-1 text-[12px]">
          <span className="font-medium text-[var(--dcc-text)]">
            {t('voiceSettings.speechModelLabel', 'Realtime Speech Model')}
          </span>
          <input
            type="text"
            value={voiceModel}
            onChange={(e) => setVoiceModel(e.target.value)}
            data-testid="voice-speech-model-input"
            placeholder={t(
              'voiceSettings.speechModelPlaceholder',
              'Default (leave blank to use provider default)',
            )}
            className="h-[34px] w-full rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 font-mono-tabular text-[12px] text-[var(--dcc-text)] placeholder:text-[var(--dcc-muted)] focus:border-[var(--dcc-border-strong)] focus:outline-none"
          />
        </label>
        <div className="flex flex-wrap gap-1.5">
          {SPEECH_MODEL_PRESETS.map((preset) => {
            const active = voiceModel.trim() === preset.value;
            return (
              <button
                key={preset.value || 'default'}
                type="button"
                onClick={() => setVoiceModel(preset.value)}
                className={`h-[26px] shrink-0 whitespace-nowrap rounded-full border px-2.5 font-mono-tabular text-[11px] transition-colors ${
                  active
                    ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                    : 'border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]'
                }`}
              >
                {preset.label}
              </button>
            );
          })}
        </div>

        <div className="space-y-1.5 pt-1">
          <div className="text-[11.5px] font-medium text-[var(--dcc-secondary)]">
            {t('voiceSettings.voicePersonaLabel', 'Voice Persona')}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {VOICE_PERSONAS.map((v) => {
              const active = voice === v;
              return (
                <button
                  key={v}
                  type="button"
                  onClick={() => setVoice(v)}
                  className={`h-[26px] shrink-0 whitespace-nowrap rounded-full border px-2.5 text-[11.5px] capitalize transition-colors ${
                    active
                      ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                      : 'border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]'
                  }`}
                >
                  {v}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* 2. Execution Brain Model & Effort (Tool & Agent Worker) */}
      <div className="space-y-2.5 border-t border-[var(--dcc-divider)] pt-3">
        <label className="block space-y-1 text-[12px]">
          <span className="font-medium text-[var(--dcc-text)]">
            {t('voiceSettings.execModelLabel', 'Voice Execution Brain Model')}
          </span>
          <select
            value={executionModel}
            onChange={(e) => setExecutionModel(e.target.value)}
            data-testid="voice-exec-model-select"
            className="h-[34px] w-full rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 text-[12px] text-[var(--dcc-text)] focus:border-[var(--dcc-border-strong)] focus:outline-none"
          >
            <option value="">
              {t('voiceSettings.execModelFollow', 'Follow active composer / agent model')}
            </option>
            {modelCatalog.models.map((m) => (
              <option key={m.value} value={m.value}>
                {m.label ? `${m.label} (${m.value})` : m.value}
              </option>
            ))}
            {executionModel && !modelCatalog.models.some((m) => m.value === executionModel) && (
              <option value={executionModel}>{executionModel}</option>
            )}
          </select>
        </label>

        <div className="space-y-1.5">
          <div className="text-[11.5px] font-medium text-[var(--dcc-secondary)]">
            {t('voiceSettings.execEffortLabel', 'Voice Execution Effort')}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {EXECUTION_EFFORTS.map((ef) => {
              const active = executionEffort === ef;
              return (
                <button
                  key={ef || 'auto'}
                  type="button"
                  onClick={() => setExecutionEffort(ef)}
                  className={`h-[26px] shrink-0 whitespace-nowrap rounded-full border px-2.5 text-[11.5px] transition-colors ${
                    active
                      ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                      : 'border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]'
                  }`}
                >
                  {ef ? ef : t('voiceSettings.effortAuto', 'Auto')}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* 3. Voice & Tool Approval Policy */}
      <div className="space-y-2.5 border-t border-[var(--dcc-divider)] pt-3">
        <div className="flex items-center gap-1.5 text-[12px] font-medium text-[var(--dcc-text)]">
          <Shield size={13} className="shrink-0 text-[var(--dcc-secondary)]" />
          <span>{t('voiceSettings.approvalPolicyLabel', 'Voice & Tool Approval Mode')}</span>
        </div>
        <div className="grid gap-2 sm:grid-cols-3">
          {(
            [
              ['ui', t('voiceSettings.approvalUi', 'UI Card Only')],
              ['voice', t('voiceSettings.approvalVoice', 'Voice + UI Card')],
              ['auto', t('voiceSettings.approvalAuto', 'Auto Approve')],
            ] as const
          ).map(([mode, label]) => (
            <button
              key={mode}
              type="button"
              onClick={() => setApproval((prev) => ({ ...prev, mode }))}
              className={`h-[32px] shrink-0 whitespace-nowrap rounded-[9px] border px-2.5 text-[11.5px] transition-colors ${
                approval.mode === mode
                  ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                  : 'border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {approval.mode === 'voice' && (
          <div className="space-y-1.5">
            <div className="text-[11.5px] text-[var(--dcc-muted)]">
              {t('voiceSettings.voiceRiskLabel', 'Max Voice-Approvable Risk')}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  ['none', t('voiceSettings.riskNone', 'None (UI only)')],
                  ['read', t('voiceSettings.riskRead', 'Read only')],
                  ['write', t('voiceSettings.riskWrite', 'Read & Write')],
                ] as const
              ).map(([risk, label]) => (
                <button
                  key={risk}
                  type="button"
                  onClick={() => setApproval((prev) => ({ ...prev, voice_max_risk: risk }))}
                  className={`h-[26px] shrink-0 whitespace-nowrap rounded-full border px-2.5 text-[11.5px] transition-colors ${
                    approval.voice_max_risk === risk
                      ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                      : 'border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {errorText && (
        <div className="rounded-[9px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-canvas)] px-3 py-2 text-[11.5px] text-[var(--dcc-secondary)]">
          {errorText}
        </div>
      )}

      <div className="flex justify-end pt-1">
        <button
          type="button"
          disabled={loading || saving}
          data-testid="save-voice-models-btn"
          onClick={() => void handleSave()}
          className="inline-flex h-[32px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-[var(--dcc-ink-btn)] px-4 text-[12px] font-medium text-[var(--dcc-ink-btn-fg)] transition-opacity hover:opacity-90 disabled:opacity-50"
        >
          {saving ? <Loader2 size={12.5} className="animate-spin" /> : <Check size={12.5} />}
          <span>
            {saving
              ? t('voiceSettings.saving', 'Saving...')
              : t('voiceSettings.saveBtn', 'Save Voice Model Config')}
          </span>
        </button>
      </div>
      </fieldset>
    </section>
  );
}
