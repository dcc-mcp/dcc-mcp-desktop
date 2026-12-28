import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowRight, X } from 'lucide-react';
import { ExternalSourceIcon } from '../../../components/ExternalSourceIcon';
import { getBuiltInRuntimeOption } from '../../../lib/runtimeCatalog';
import type { EngineSelection, EngineContext } from '../../../stores/engineSelection';

interface Props {
  name: string;
  from: string;
  candidate: EngineSelection;
  back: () => void;
  confirm: (context: EngineContext) => void;
  busy: boolean;
}

export function EngineConfirmation({ name, from, candidate, back, confirm, busy }: Props) {
  const { t } = useTranslation();
  const [recent, setRecent] = useState(false);
  const next = getBuiltInRuntimeOption(candidate.engine);
  const previous = getBuiltInRuntimeOption(from);
  const canShare = candidate.owner.sessionId !== null;
  const heading = t('runtimePicker.confirmFor', { name });
  return <div className="dcc-engine-confirm dcc-scroll-thin" data-testid="engine-confirm"
    onKeyDown={event => {
      if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
        event.stopPropagation();
        event.preventDefault();
        back();
      }
    }}>
    <header className="dcc-picker-heading">
      <strong className="dcc-picker-name" title={heading}>{heading}</strong>
      <button type="button" onClick={back} aria-label={t('guidance.common.close')}><X size={15} /></button>
    </header>
    <div className="dcc-engine-proposal">
      <ExternalSourceIcon source={from} size={18} />
      <span>{previous?.shortLabel ?? t('runtimePicker.current')}</span>
      <ArrowRight size={14} />
      <ExternalSourceIcon source={candidate.engine} size={18} />
      <strong>{next?.shortLabel}</strong>
    </div>
    <p className="dcc-engine-candidate">{candidate.label}</p>
    <p>{t('runtimePicker.confirmHint')}</p>
    {canShare && <label className="dcc-engine-context">
      <input type="checkbox" checked={recent} disabled={busy} onChange={event => setRecent(event.target.checked)} />
      <span>{t('runtimePicker.includeRecent')}</span>
    </label>}
    <p className="dcc-picker-note">{t(recent && canShare ? 'runtimePicker.recentLimit' : 'runtimePicker.noHistory')}</p>
    <footer className="dcc-picker-footer">
      <button autoFocus type="button" data-testid="engine-cancel" onClick={back}>{t('runtimePicker.cancel')}</button>
      <button type="button" data-testid="engine-accept" className="dcc-engine-accept"
        disabled={busy} onClick={() => confirm(recent && canShare ? 'recent' : 'none')}>
        {t('runtimePicker.confirm')}
      </button>
    </footer>
  </div>;
}
