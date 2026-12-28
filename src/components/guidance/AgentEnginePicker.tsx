import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, RefreshCw, Search } from 'lucide-react';
import { ExternalSourceIcon } from '../ExternalSourceIcon';
import { ModelProviderLogo } from '../ModelProviderLogo';
import { AGENT_PLATFORM_CATALOG } from '../../config/platformDownloads';
import type { ModelOptionItem } from '../../types/workbench';
import type { AgentEngineSelection, BotRuntime } from './botRuntime';
import './agentEnginePicker.css';

export type { AgentEngineSelection } from './botRuntime';

interface Props {
  choices: readonly BotRuntime[];
  value: AgentEngineSelection | null;
  models: readonly ModelOptionItem[];
  modelsLoading: boolean;
  modelsFailed: boolean;
  status: 'loading' | 'ready' | 'offline';
  disabled: boolean;
  onChange: (next: AgentEngineSelection) => void;
  onRefresh: () => void;
}

export function RuntimeIcon({ choice }: { choice: BotRuntime }) {
  // The brand catalog supplies artwork only. Never offer its sample models or fallback platform.
  const entry = AGENT_PLATFORM_CATALOG.find(item => item.id !== 'cuemesh' && item.id === choice.icon)
    ?? { id: choice.icon === 'cuemesh' ? 'generic' : choice.icon, accentColor: 'var(--dcc-text)' };
  const installed = choice.status === 'ready';
  return <span aria-hidden className="dcc-bot-runtime-icon"
    style={{ color: installed ? entry.accentColor : 'var(--dcc-secondary)' }}>
    <ExternalSourceIcon source={entry.id} size={18} />
  </span>;
}

function ModelChoices({ choice, models, current, loading, disabled, onChange }: {
  choice: BotRuntime;
  models: readonly ModelOptionItem[];
  current?: string;
  loading: boolean;
  disabled: boolean;
  onChange: Props['onChange'];
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const filter = query.trim().toLowerCase();
  const matches = models.filter(model => [model.value, model.label].some(text => text.toLowerCase().includes(filter)));
  const useDefault = t('guidance.createBot.modelDefault', 'Use the assistant’s default model');
  if (loading) return <p role="status">{t('guidance.createBot.modelLoading', 'Loading available models…')}</p>;
  if (!models.length) return <p data-testid="bot-runtime-default">{choice.defaultModel || useDefault}</p>;

  return <>
    <label className="dcc-bot-model-search">
      <Search size={14} aria-hidden />
      <input value={query} disabled={disabled} onChange={event => setQuery(event.target.value)}
        onKeyDown={event => {
          if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey &&
              !event.nativeEvent.isComposing && event.keyCode !== 229) event.preventDefault();
        }}
        placeholder={t('guidance.createBot.modelSearch', 'Search available models')}
        aria-label={t('guidance.createBot.modelSearch', 'Search available models')} />
    </label>
    {current && <button type="button" className="dcc-bot-default-action" disabled={disabled}
      onClick={() => onChange({ templateId: choice.templateId })}>{useDefault}</button>}
    {matches.map(model => {
      const selected = model.value === (current || choice.defaultModel);
      return <button key={model.value} type="button" disabled={disabled} aria-pressed={selected}
        data-model-id={model.value} title={model.value} className="dcc-bot-engine-choice"
        onClick={() => onChange({
          templateId: choice.templateId, ...(model.value !== choice.defaultModel && { model: model.value }),
        })}>
        <ModelProviderLogo modelId={model.value} size={16} />
        <span className="dcc-bot-engine-text">
          <span>{model.label}</span>
          {model.label !== model.value && <small>{model.value}</small>}
        </span>
        {selected && <Check size={14} aria-hidden />}
      </button>;
    })}
    {!matches.length && <p role="status">{t('guidance.enginePicker.noModels', 'No matching models')}</p>}
  </>;
}

export function AgentEnginePicker({
  choices, value, models, modelsLoading, modelsFailed, status, disabled, onRefresh, onChange,
}: Props) {
  const { t } = useTranslation();
  const active = choices.find(item => item.status === 'ready' && item.templateId === value?.templateId);
  const ready = choices.some(choice => choice.status === 'ready');
  const label = t('guidance.createBot.runtime', 'Chat assistant');
  const states = {
    ready: t('guidance.assistant.available', 'Available'),
    checking: t('guidance.createBot.checking', 'Checking availability…'),
    installedDisconnected: t('guidance.createBot.installedDisconnected', 'Installed, disconnected'),
    disconnected: t('guidance.createBot.disconnected', 'Disconnected'),
    unavailable: t('guidance.createBot.unavailable', 'Unavailable'),
  };
  const summary = status === 'loading' ? states.checking : status === 'offline' ? states.disconnected
    : !ready ? t('guidance.createBot.noneReady', 'No chat assistant is available. Check the connection and refresh.')
    : active ? active.name || label : t('guidance.createBot.chooseRuntime', 'Choose a chat assistant');

  return <section className="dcc-bot-engines" data-testid="agent-engine-picker" aria-label={label}>
    <header>
      <span role="status" className="min-w-0">{summary}</span>
      {active && <small>{states.ready}</small>}
      <button type="button" onClick={onRefresh} disabled={disabled || status === 'loading'}
        title={t('guidance.common.refresh', 'Refresh')} aria-label={t('guidance.common.refresh', 'Refresh')}>
        <RefreshCw size={15} aria-hidden />
      </button>
    </header>
    {choices.length > 0 && <div className="dcc-bot-engine-body">
      <div className="dcc-bot-engine-rail dcc-scroll-none" role="group" aria-label={label} data-dcc-slot="picker-column">
        {choices.map((choice, index) => {
          const name = choice.name || label + ' ' + (index + 1);
          const description = name + ' · ' + states[choice.status];
          return <button type="button" key={choice.templateId} data-testid={'engine-platform-' + choice.templateId}
            title={description} aria-label={description} aria-pressed={active === choice}
            disabled={disabled || choice.status !== 'ready'}
            onClick={() => { if (active !== choice) onChange({ templateId: choice.templateId }); }}>
            <RuntimeIcon choice={choice} />
          </button>;
        })}
      </div>
      <div className="dcc-bot-engine-list dcc-scroll-thin" data-dcc-slot="picker-column">
        {active && modelsFailed && <p role="status">
          {t('guidance.createBot.modelsUnavailable', 'Couldn’t load the model list. Use the default model or refresh to try again.')}
        </p>}
        {active && <ModelChoices key={active.templateId} choice={active} models={models}
          current={value?.model} loading={modelsLoading} disabled={disabled} onChange={onChange} />}
        {choices.map((choice, index) => {
          if (active) return null;
          return <button type="button" key={choice.templateId} className="dcc-bot-engine-choice"
            disabled={disabled || choice.status !== 'ready'} onClick={() => onChange({ templateId: choice.templateId })}>
            <span className="dcc-bot-engine-text">
              <span>{choice.name || label + ' ' + (index + 1)}</span>
              <small>{states[choice.status]}</small>
            </span>
          </button>;
        })}
      </div>
    </div>}
  </section>;
}
