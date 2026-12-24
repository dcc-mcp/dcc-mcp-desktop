import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Music } from 'lucide-react';
import {
  Ringback,
  availableStyles,
  browserRingbackDeps,
  nextRingbackStyle,
  resolveRingtoneSource,
  type RingbackStyle,
} from '@dcc-mcp/live-call/ringback';

const STYLE_KEY = 'dcc.ringback';
const TONE_KEY = 'dcc.ringtone';

function storage(): Storage | null {
  return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined'
    ? window.localStorage
    : null;
}

function readStyle(): RingbackStyle {
  const saved = storage()?.getItem(STYLE_KEY);
  return saved === 'classic' || saved === 'melody' || saved === 'custom' || saved === 'off'
    ? saved
    : 'classic';
}

/**
 * Ringback configuration.
 *
 * The default tones are synthesised so nothing ships as an asset; a person can
 * point at their own MP3/WAV/Ogg to replace them, and the choice follows the
 * call bar. Picking a file only offers the `custom` style once it resolves to a
 * supported format, so a typo cannot silence the dial tone.
 */
export function RingtoneCard() {
  const { t } = useTranslation();
  const [source, setSource] = useState('');
  const [saved, setSaved] = useState<string | null>(null);
  const [style, setStyle] = useState<RingbackStyle>('classic');
  const [error, setError] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState(false);

  useEffect(() => {
    setStyle(readStyle());
    setSaved(storage()?.getItem(TONE_KEY) ?? null);
  }, []);

  const resolved = resolveRingtoneSource(saved);
  const styles = availableStyles(resolved);

  const save = useCallback(() => {
    const parsed = resolveRingtoneSource(source);
    if (!parsed) {
      setError(t('ringtone.invalid'));
      return;
    }
    storage()?.setItem(TONE_KEY, parsed.value);
    setSaved(parsed.value);
    setSource('');
    setError(null);
  }, [source, t]);

  const clear = useCallback(() => {
    storage()?.removeItem(TONE_KEY);
    setSaved(null);
    setError(null);
    if (style === 'custom') {
      storage()?.setItem(STYLE_KEY, 'classic');
      setStyle('classic');
    }
  }, [style]);

  const cycle = useCallback(() => {
    const next = nextRingbackStyle(style, styles);
    storage()?.setItem(STYLE_KEY, next);
    setStyle(next);
  }, [style, styles]);

  const preview = useCallback(async () => {
    if (previewing || typeof window === 'undefined') return;
    setPreviewing(true);
    try {
      const ringback = new Ringback(browserRingbackDeps());
      ringback.setSource(resolveRingtoneSource(saved));
      ringback.start(style === 'off' ? 'classic' : style);
      window.setTimeout(() => {
        ringback.stop();
        setPreviewing(false);
      }, 2600);
    } catch (cause) {
      setPreviewing(false);
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [previewing, saved, style]);

  return (
    <section
      aria-label={t('ringtone.title')}
      className="rounded-[14px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-4"
    >
      <header className="flex items-center gap-2">
        <Music size={14} className="text-[var(--dcc-secondary)]" />
        <h3 className="text-[13px] font-medium">{t('ringtone.title')}</h3>
      </header>

      <p className="mt-2 text-[11.5px] leading-relaxed text-[var(--dcc-secondary)]">
        {t('ringtone.description')}
      </p>

      <div className="mt-2 flex items-center gap-2 text-[11.5px]">
        <span className="text-[var(--dcc-muted)]">{t('ringtone.current')}</span>
        <button
          type="button"
          onClick={cycle}
          className="rounded border border-[var(--dcc-border-strong)] px-2 py-1 text-[11px]"
        >
          {t(`ringtone.${style}`)}
        </button>
        <button
          type="button"
          onClick={() => void preview()}
          disabled={previewing}
          className="rounded px-2 py-1 text-[11px] text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] disabled:opacity-50"
        >
          {previewing ? t('ringtone.previewing') : t('ringtone.preview')}
        </button>
      </div>

      {resolved ? (
        <div className="mt-2 flex items-center justify-between gap-2 rounded border border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] px-2 py-1.5 text-[10.5px]">
          <span className="truncate font-mono text-[var(--dcc-muted)]">{resolved.value}</span>
          <button
            type="button"
            onClick={clear}
            className="shrink-0 text-[var(--dcc-muted)] hover:text-[#f0a3a3]"
          >
            {t('ringtone.remove')}
          </button>
        </div>
      ) : null}

      <div className="mt-2 flex items-center gap-2">
        <input
          value={source}
          onChange={(event) => setSource(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') save();
          }}
          placeholder={t('ringtone.placeholder')}
          className="min-w-0 flex-1 rounded border border-[var(--dcc-border-strong)] bg-[var(--dcc-canvas)] px-2 py-1.5 text-[11px]"
        />
        <button
          type="button"
          onClick={save}
          disabled={!source.trim()}
          className="shrink-0 rounded bg-[var(--dcc-ink-btn)] px-2.5 py-1.5 text-[11px] text-[var(--dcc-ink-btn-fg)] disabled:opacity-50"
        >
          {t('ringtone.save')}
        </button>
      </div>

      {error ? <p className="mt-2 text-[11px] text-[#f0a3a3]">{error}</p> : null}
    </section>
  );
}
