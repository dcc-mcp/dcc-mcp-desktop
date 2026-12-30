import { useState } from 'react';
import { ArrowRight, Check, MessageSquare, SquarePen } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { WorkbenchThread } from '../../../types/workbench';

interface Props {
  kind: 'model' | 'resume' | 'new';
  from: string;
  to: string;
  blocked: boolean;
  disabled: boolean;
  afterTurn?: boolean;
  switching?: boolean;
  offerText?: boolean;
  choices?: WorkbenchThread[];
  selected?: string;
  choose?(row?: WorkbenchThread): void;
  failure?: string;
  cancel(): void;
  confirm(copyText: boolean): void;
}

/** The destination is a separate CueMesh conversation unless the owner is changing its own model. */
export function SwitchPrompt({
  kind, afterTurn, from, to, blocked, disabled, switching, offerText, failure, cancel, confirm, choices, selected, choose,
}: Props) {
  const { t, i18n } = useTranslation();
  const [copy, setCopy] = useState(false);
  const model = kind === 'model';
  const title = t(afterTurn ? 'runtimePicker.afterTurn' : model ? 'runtimePicker.changeModel' : 'runtimePicker.changeAgent');
  return <section className="dcc-engine-confirm dcc-scroll-thin" role="group" aria-label={title}
    data-testid={model ? 'model-switch-confirm' : 'agent-switch-confirm'}>
    <strong>{title}</strong>
    <div className="dcc-engine-proposal">
      <span className="min-w-0 truncate" title={from}>{from}</span>
      <ArrowRight className="shrink-0" size={14} aria-hidden />
      <strong className="min-w-0 truncate" title={to}>{to}</strong>
    </div>
    {choose && (!!choices?.length || selected) && <div className="dcc-engine-destinations dcc-scroll-thin"
      role="group" aria-label={t('runtimePicker.destination')}>
      <button type="button" aria-pressed={!selected} disabled={switching} onClick={() => choose()}>
        <SquarePen size={14} aria-hidden /><span className="min-w-0 flex-1 truncate">{t('runtimePicker.fresh')}</span>
        {!selected && <Check size={14} aria-hidden />}
      </button>
      {choices?.map(row => {
        const when = new Date(row.updatedAt);
        const stamp = Number.isNaN(when.valueOf()) ? '' : when.toLocaleString(i18n?.language, {
          month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
        });
        const name = row.title || t('sidebar.newConversation');
        return <button type="button" key={row.id} aria-pressed={selected === row.id}
          aria-label={t('runtimePicker.resume', { name }) + (stamp ? ' · ' + stamp : '')} title={name}
          disabled={switching} onClick={() => choose(row)}>
          <MessageSquare size={14} aria-hidden />
          <span className="min-w-0 flex-1 truncate">{name}</span>
          {stamp && <time className="shrink-0 tabular-nums">{stamp}</time>}
          {selected === row.id && <Check size={14} aria-hidden />}
        </button>;
      })}
    </div>}
    <p className="dcc-picker-note">{t(afterTurn ? 'runtimePicker.changeHint' : model ? 'runtimePicker.modelWarning'
      : kind === 'resume' ? 'runtimePicker.restoreHint' : 'runtimePicker.newHint')}</p>
    {offerText && <label className="dcc-engine-context">
      <input type="checkbox" checked={copy} disabled={disabled}
        onChange={event => setCopy(event.currentTarget.checked)} />
      {t('runtimePicker.copyDraft')}
    </label>}
    {(blocked || failure) && <p role="alert">{blocked ? t('runtimePicker.busy') : failure}</p>}
    <footer className="dcc-picker-footer">
      <button type="button" onClick={cancel} disabled={switching}>{t('runtimePicker.cancel')}</button>
      <button type="button" className="dcc-engine-accept" disabled={disabled || blocked} aria-busy={switching}
        onClick={() => confirm(copy && !!offerText)}
        data-testid={model ? 'composer-confirm-model' : 'composer-runtime-new-chat'}>
        {t(switching ? 'runtimePicker.switching' : afterTurn ? 'runtimePicker.afterTurn' : 'runtimePicker.confirmSwitch')}
      </button>
    </footer>
  </section>;
}
