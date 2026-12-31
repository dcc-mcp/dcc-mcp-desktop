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
  const trigger = useRef<HTMLButtonElement>(null);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [intent, setIntent] = useState<'auto' | 'opened' | 'dismissed'>('auto');
  const open = intent === 'opened' || (intent === 'auto' && (hovered || focused));
  useOverlayOcclusion(open);
  // A background WebView can blur without a new focus target. Keep explicit
  // activation until the next interaction without forcing foreground focus.
  useEffect(() => {
    const button = trigger.current;
    if (intent !== 'opened' || !button) return;
    const doc = button.ownerDocument;
    const outside = (event: Event) => {
      if (!event.composedPath().includes(button)) setIntent('dismissed');
    };
    doc.addEventListener('pointerdown', outside, true);
    doc.addEventListener('focusin', outside, true);
    return () => {
      doc.removeEventListener('pointerdown', outside, true);
      doc.removeEventListener('focusin', outside, true);
    };
  }, [intent]);
  const reveal = () => setIntent(value => value === 'dismissed' ? 'auto' : value);
  const label = t('runtimePicker.modelChanged', { from, to });
  return (
    <div className="dcc-model-change" data-testid="model-change-divider" role="note">
      <Box size={14} className="shrink-0" aria-hidden />
      <span className="dcc-model-change-text">{label}</span>
      <button ref={trigger} type="button" className="shrink-0 whitespace-nowrap" aria-label={t('runtimePicker.modelChangeInfo')}
        aria-expanded={open} aria-controls={id} aria-describedby={id}
        onPointerEnter={() => { setHovered(true); reveal(); }}
        onPointerLeave={() => setHovered(false)}
        onFocus={() => { setFocused(true); reveal(); }}
        onBlur={event => {
          setFocused(false);
          if (event.relatedTarget) setIntent('auto');
        }}
        onClick={() => setIntent(value => value === 'opened' ? 'dismissed' : 'opened')}
        onKeyDown={event => {
          if (event.key === 'Escape' && open) {
            event.stopPropagation();
            setIntent('dismissed');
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
