import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Loader2, Mic, Shield } from 'lucide-react';
import { cuemeshClient } from '../../../api/cuemeshClient';
import { CueMeshLiveError, type CueMeshLiveApprovalConfig } from '../../../api/liveCallClient';
import { resolveCueMeshOrigin } from '../../../platform/platformAdapter';
import { validCallModel } from '../../../stores/liveCallModels';
import {
  changedCallPreferences, readCallPreferences, saveCallPreferences, type CallPreferences,
} from '../../../stores/liveCallPreferences';
import { callExecutionModels } from '../liveCallControls';
import { useWorkbenchStore } from '../../../stores/useWorkbenchStore';

const VOICE_PERSONAS = ['juniper', 'coral', 'alloy', 'sage', 'shimmer', 'ash', 'echo', 'verse'] as const;
const SPEECH_MODEL_PRESETS = [
  { value: '', label: 'Default' },
  { value: 'gpt-realtime', label: 'gpt-realtime' },
  { value: 'gpt-realtime-mini', label: 'gpt-realtime-mini' },
  { value: 'gpt-4o-realtime-preview', label: 'gpt-4o-realtime-preview' },
] as const;
const EXECUTION_EFFORTS = ['', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'] as const;

export const DEFAULT_APPROVAL: CueMeshLiveApprovalConfig = {
  mode: 'voice',
  voice_max_risk: 'read',
  always_ui: ['delete', 'overwrite', 'format', 'publish', 'payment'],
};

const labels = {
  en: {
    timing: 'These defaults apply on the next call or reconnect. The current call stays connected.',
    useActive: 'Use current model', automatic: 'Provider default', invalid: 'Enter a model ID of up to 128 bytes on one line.',
  },
  zh: {
    timing: '这里保存的默认值在下次通话或重新连接时生效，当前通话不会中断。',
    useActive: '使用本次执行模型', automatic: '服务默认', invalid: '模型名称须为单行，最多 128 字节。',
  },
  ja: {
    timing: '保存した既定値は次の通話または再接続時に適用されます。現在の通話は続きます。',
    useActive: '現在の実行モデルを使用', automatic: 'サービスの既定値', invalid: 'モデル ID は 128 バイト以内で 1 行に入力してください。',
  },
};

type VoiceSettingsProps = {
  compact?: boolean;
  activeModel?: string | null;
  activeVoiceModel?: string | null;
  onBusyChange?: (busy: boolean) => void;
};

function ownerKey(chat: ReturnType<typeof useWorkbenchStore.getState>) {
  const thread = chat.threads.find(item => item.id === chat.activeThreadId);
  return JSON.stringify([cuemeshClient.getConnectionRevision(), cuemeshClient.getBaseUrl(), chat.activeThreadId,
    thread?.cuemeshSessionId, thread?.agentId, chat.activeAgentId, chat.runtimeConfig?.backend]);
}

export function VoiceModelsConfigCard(props: VoiceSettingsProps = {}) {
  const owner = useWorkbenchStore(ownerKey);
  return <CallModelForm key={owner} owner={owner} {...props} />;
}

function CallModelForm({ owner, compact, activeModel, activeVoiceModel, onBusyChange }: VoiceSettingsProps & { owner: string }) {
  const { t, i18n } = useTranslation();
  const workbench = useWorkbenchStore();
  const models = callExecutionModels(workbench) ?? [];
  const [original, setOriginal] = useState<CallPreferences | null>(null);
  const [draft, setDraft] = useState<CallPreferences | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [errorText, setErrorText] = useState('');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const writing = useRef(false);
  const generation = useRef(0);
  const current = (id: number) => id === generation.current && owner === ownerKey(useWorkbenchStore.getState()) &&
    cuemeshClient.getBaseUrl() === resolveCueMeshOrigin();
  const language = i18n.language?.split('-')[0];
  const copy = labels[language === 'zh' || language === 'ja' ? language : 'en'];
  const dirty = !!original && !!draft && changedCallPreferences(original, draft);

  const invalidate = (id: number) => {
    if (generation.current !== id) return;
    setOriginal(null);
    setDraft(null);
    setSaving(false);
    setErrorText(t('liveCall.disconnect.runtimeChanged'));
  };

  useEffect(() => {
    const id = ++generation.current;
    setErrorText('');
    setOriginal(null);
    setDraft(null);
    setSaved(false);
    if (!current(id)) return invalidate(id);
    void readCallPreferences().then(config => {
      if (!current(id)) return invalidate(id);
      setOriginal(config);
      setDraft(config);
    }).catch(() => {
      if (!current(id)) return invalidate(id);
      setErrorText(t('liveCall.model.unconfirmed'));
    });
    return () => { generation.current++; };
  }, [owner, attempt]);

  useEffect(() => {
    onBusyChange?.(dirty || saving);
    return () => onBusyChange?.(false);
  }, [onBusyChange, dirty, saving]);

  if (!draft || !original) {
    return <div className="flex min-w-0 items-center gap-2 p-3 text-xs text-[var(--dcc-secondary)]" role="status">
      {errorText ? <>
        <span className="min-w-0 flex-1">{errorText}</span>
        <button type="button" className="shrink-0 whitespace-nowrap text-[var(--dcc-link)]"
          onClick={() => setAttempt(value => value + 1)}>{t('chat.failure.retryBtn')}</button>
      </> : <><Loader2 size={14} className="shrink-0 animate-spin" />{t('liveCall.model.checking')}</>}
    </div>;
  }

  const { voice_model: voiceModel, voice, execution_model: executionModel, execution_effort: executionEffort, approval } = draft;
  const update = (change: Partial<CallPreferences>) => {
    setDraft(previous => previous && { ...previous, ...change });
    setSaved(false);
    setErrorText('');
  };
  const selectable = !executionModel || executionModel === original.execution_model ||
    models.some(model => model.value === executionModel);
  const validVoice = !voiceModel.trim() || validCallModel(voiceModel.trim());
  const customSpeech = [...new Set([activeVoiceModel, original.voice_model])]
    .filter(value => value && !SPEECH_MODEL_PRESETS.some(item => item.value === value));

  const handleSave = async () => {
    if (!dirty || !selectable || !validVoice || writing.current) return;
    const id = generation.current;
    writing.current = true;
    setSaving(true);
    setSaved(false);
    setErrorText('');
    try {
      const config = await saveCallPreferences(original, draft, () => current(id) &&
        (!executionModel || executionModel === original.execution_model ||
          !!callExecutionModels(useWorkbenchStore.getState())?.some(model => model.value === executionModel)));
      if (!current(id)) return;
      setOriginal(config);
      setDraft(config);
      setSaved(true);
    } catch (error) {
      if (current(id)) setErrorText(t(error instanceof CueMeshLiveError && [401, 403].includes(error.status)
        ? 'liveCall.model.denied' : 'voiceSettings.saveError'));
    } finally {
      writing.current = false;
      if (current(id)) setSaving(false);
      else invalidate(id);
    }
  };

  return (
    <section
      data-testid="voice-models-config-card"
      className={compact
        ? 'dcc-scroll-thin max-h-[min(46vh,340px)] min-w-0 space-y-2 overflow-y-auto border-t border-[var(--dcc-divider)] p-3'
        : 'space-y-4 rounded-[15px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-4'}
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
            {!compact && t(
              'voiceSettings.modelsSubtitle',
              'Configure the realtime speech model separately from the backend execution brain that runs tools and commands.',
            )}
            <span className="block text-[var(--dcc-secondary)]">{copy.timing}</span>
          </p>
        </div>
      </div>

      <fieldset disabled={saving} className="min-w-0 space-y-4 disabled:opacity-75">
      {/* 1. Realtime Speech Model (Audio Transport) */}
      <div className="space-y-2 border-t border-[var(--dcc-divider)] pt-3">
        <label className="block space-y-1 text-[12px]">
          <span className="font-medium text-[var(--dcc-text)]">
            {t('voiceSettings.speechModelLabel', 'Realtime Speech Model')}
          </span>
          <input
            type="text"
            value={voiceModel}
            aria-invalid={!validVoice}
            onChange={(e) => update({ voice_model: e.target.value })}
            data-testid="voice-speech-model-input"
            placeholder={t(
              'voiceSettings.speechModelPlaceholder',
              'Default (leave blank to use provider default)',
            )}
            className="h-[34px] w-full rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 font-mono-tabular text-[12px] text-[var(--dcc-text)] placeholder:text-[var(--dcc-muted)] focus:border-[var(--dcc-border-strong)] focus:outline-none"
          />
        </label>
        {!validVoice && <p role="alert" className="text-xs text-[var(--dcc-danger)]">{copy.invalid}</p>}
        <div className="flex flex-wrap gap-1.5">
          {[...SPEECH_MODEL_PRESETS, ...customSpeech.map(value => ({ value, label: value }))].map((preset) => {
            const active = voiceModel.trim() === preset.value;
            return (
              <button
                key={preset.value || 'default'}
                type="button"
                onClick={() => update({ voice_model: preset.value })}
                aria-pressed={active}
                title={preset.value ? preset.label : copy.automatic}
                className={`h-[26px] max-w-full shrink-0 truncate whitespace-nowrap rounded-full border px-2.5 font-mono-tabular text-[11px] transition-colors ${
                  active
                    ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                    : 'border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]'
                }`}
              >
                {preset.value ? preset.label : copy.automatic}
              </button>
            );
          })}
        </div>

        {!compact && <div className="space-y-1.5 pt-1">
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
                  onClick={() => update({ voice: v })}
                  aria-pressed={active}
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
        </div>}
      </div>

      {/* 2. Execution Brain Model & Effort (Tool & Agent Worker) */}
      <div className="space-y-2.5 border-t border-[var(--dcc-divider)] pt-3">
        <label className="block space-y-1 text-[12px]">
          <span className="font-medium text-[var(--dcc-text)]">
            {t('voiceSettings.execModelLabel', 'Voice Execution Brain Model')}
          </span>
          <select
            value={executionModel}
            onChange={(e) => update({ execution_model: e.target.value })}
            data-testid="voice-exec-model-select"
            className="h-[34px] w-full rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 text-[12px] text-[var(--dcc-text)] focus:border-[var(--dcc-border-strong)] focus:outline-none"
          >
            <option value="">
              {t('voiceSettings.execModelFollow', 'Follow active composer / agent model')}
            </option>
            {models.map((m) => (
              <option key={m.value} value={m.value}>
                {m.label && m.label !== m.value ? `${m.label} (${m.value})` : m.value}
              </option>
            ))}
            {executionModel && !models.some((m) => m.value === executionModel) && (
              <option value={executionModel} disabled>{executionModel} · {t('liveCall.model.incompatible')}</option>
            )}
          </select>
        </label>

        {activeModel && executionModel !== activeModel && models.some(model => model.value === activeModel) &&
          <button type="button" data-testid="voice-use-active-model" onClick={() => update({ execution_model: activeModel })}
            className="block max-w-full truncate text-xs text-[var(--dcc-link)] hover:underline">
            {copy.useActive} · {activeModel}
          </button>}
        {!models.length && <p className="text-xs text-[var(--dcc-secondary)]">{t('liveCall.model.unavailable')}</p>}
        {!compact && <div className="space-y-1.5">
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
                  onClick={() => update({ execution_effort: ef })}
                  aria-pressed={active}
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
        </div>}
      </div>

      {/* 3. Voice & Tool Approval Policy */}
      {!compact && <div className="space-y-2.5 border-t border-[var(--dcc-divider)] pt-3">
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
              onClick={() => update({ approval: { ...approval, mode } })}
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
                  onClick={() => update({ approval: { ...approval, voice_max_risk: risk } })}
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
      </div>}

      {errorText && (
        <div role="alert" className="rounded-[9px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-canvas)] px-3 py-2 text-[11.5px] text-[var(--dcc-secondary)]">
          {errorText}
          <button type="button" className="ml-2 whitespace-nowrap text-[var(--dcc-link)]"
            onClick={() => setAttempt(value => value + 1)}>{t('chat.runReview.refresh')}</button>
        </div>
      )}
      {saved && <p role="status" className="text-xs text-[var(--dcc-connected)]">{t('voiceSettings.savedToast')}</p>}

      <div className="flex justify-end pt-1">
        <button
          type="button"
          disabled={saving || !dirty || !selectable || !validVoice}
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
