import { Box, Info } from 'lucide-react';
import { memo, useEffect, useId, useRef, useState } from 'react';
import type { ModelChange } from '../../stores/modelChanges';
import { useTranslation } from 'react-i18next';
import { useOverlayOcclusion } from '../../lib/useOverlayOcclusion';
import './modelChangeDivider.css';

/** Keep a stable, initially empty live region. Historical rows remain non-live. */
export const ModelChangeAnnouncer = memo(function ModelChangeAnnouncer({ latest }: { latest?: ModelChange }) {
  const { t } = useTranslation();
  const seen = useRef(latest?.sequence);
  const [notice, setNotice] = useState<ModelChange>();
  useEffect(() => {
    if (seen.current === latest?.sequence) return;
    seen.current = latest?.sequence;
    setNotice(latest);
  }, [latest]);
  return <span className="sr-only" role="status" aria-live="polite" aria-atomic="true">
    {notice && t('runtimePicker.modelChanged', { from: notice.from, to: notice.to })}
  </span>;
});

export const ModelChangeDivider = memo(function ModelChangeDivider({ from, to }: { from: string; to: string }) {
  const { t } = useTranslation();
  const id = useId();
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const open = !dismissed && (hovered || focused);
  useOverlayOcclusion(open);
  const label = t('runtimePicker.modelChanged', { from, to });
  return (
    <div className="dcc-model-change" data-testid="model-change-divider" role="note">
      <Box size={14} className="shrink-0" aria-hidden />
      <span className="dcc-model-change-text">{label}</span>
      <button type="button" className="shrink-0 whitespace-nowrap" aria-label={t('runtimePicker.modelChangeInfo')}
        aria-describedby={id}
        onPointerEnter={() => { setHovered(true); setDismissed(false); }}
        onPointerLeave={() => setHovered(false)}
        onFocus={() => { setFocused(true); setDismissed(false); }}
        onBlur={() => setFocused(false)}
        onClick={event => {
          event.currentTarget.focus({ preventScroll: true });
          setFocused(true);
          setDismissed(false);
        }}
        onKeyDown={event => {
          if (event.key === 'Escape' && open) {
            event.stopPropagation();
            setDismissed(true);
          }
        }}>
        <Info size={13} aria-hidden />
      </button>
      <span id={id} role="tooltip" className="dcc-model-change-tooltip" hidden={!open}>
        {t('runtimePicker.modelWarning')}
      </span>
    </div>
  );
});
