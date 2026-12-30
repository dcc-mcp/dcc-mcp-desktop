import { Box, Info } from 'lucide-react';
import { memo, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useOverlayOcclusion } from '../../lib/useOverlayOcclusion';
import './modelChangeDivider.css';

export const ModelChangeDivider = memo(function ModelChangeDivider({ from, to }: { from: string; to: string }) {
  const { t } = useTranslation();
  const id = useId();
  const [open, setOpen] = useState(false);
  useOverlayOcclusion(open);
  const label = t('runtimePicker.modelChanged', { from, to });
  return (
    <div className="dcc-model-change" data-testid="model-change-divider" role="note">
      <Box size={14} className="shrink-0" aria-hidden />
      <span className="dcc-model-change-text">{label}</span>
      <button type="button" className="shrink-0 whitespace-nowrap" aria-label={t('runtimePicker.modelChangeInfo')}
        aria-describedby={id} onPointerEnter={() => setOpen(true)} onPointerLeave={() => setOpen(false)}
        onFocus={() => setOpen(true)} onBlur={() => setOpen(false)} onClick={() => setOpen(true)}
        onKeyDown={event => { if (event.key === 'Escape') setOpen(false); }}>
        <Info size={13} aria-hidden />
      </button>
      <span id={id} role="tooltip" className="dcc-model-change-tooltip" hidden={!open}>
        {t('runtimePicker.modelWarning')}
      </span>
    </div>
  );
});
