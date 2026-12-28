import { memo, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Snowflake } from 'lucide-react';
import { saveHomePreferences, snowModes, useHomePreferences } from './homePreferences';
import { calendarDay } from './occasion/calendar';
import { useLocalDay } from './occasion/localClock';
import './composerSnow.css';

export function SnowPreference() {
  const { t } = useTranslation();
  const snow = useHomePreferences(state => state.snow);
  return <fieldset className="min-w-0 p-1 text-xs text-[var(--dcc-secondary)]">
    <legend className="flex items-center gap-2 pb-1">
      <Snowflake aria-hidden size={14} className="shrink-0" />
      <span className="min-w-0 flex-1 truncate">{t('occasion.calendar')}</span>
    </legend>
    <div className="grid grid-cols-3 rounded-lg bg-[var(--dcc-inset)] p-0.5">
      {snowModes.map(mode => <button type="button" key={mode} data-snow-mode={mode}
        aria-pressed={snow === mode} onClick={() => saveHomePreferences({ snow: mode })}
        className="min-h-8 shrink-0 whitespace-nowrap rounded-md px-1 hover:bg-[var(--dcc-hover)] aria-pressed:bg-[var(--dcc-active)] aria-pressed:text-[var(--dcc-text)]">
        {t('chatLayout.' + mode)}
      </button>)}
    </div>
  </fieldset>;
}

type Season = ReturnType<typeof calendarDay>;

export const ComposerSnow = memo(function ComposerSnow({ empty, background = false, preview }: {
  empty: boolean;
  background?: boolean;
  preview?: Exclude<Season, 'studio'>;
}) {
  const snow = useHomePreferences(state => state.snow);
  const date = useLocalDay();
  const season = preview ?? calendarDay(date);
  const [reduced, setReduced] = useState(() =>
    !!globalThis.window?.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
  useEffect(() => {
    const query = globalThis.window?.matchMedia?.('(prefers-reduced-motion: reduce)');
    const check = () => setReduced(!!query?.matches);
    query?.addEventListener?.('change', check);
    return () => query?.removeEventListener?.('change', check);
  }, []);
  if (snow === 'off' || !empty || season === 'studio' || reduced) return null;
  return <div className="dcc-composer-snow" aria-hidden data-snow={snow} data-season={season}
    data-background={background || undefined}>
    {Array.from({ length: snow === 'festive' ? 24 : 12 }, (_, index) => {
      const duration = background ? 16 + (index * 7) % 13 : 4 + (index % 3);
      const large = index % 3 === 0;
      return <i key={index} style={{
        left: ((index * 61.803 + 3) % 98) + '%',
        animationDelay: -(duration * ((index * .38197 + .16) % 1)) + 's',
        animationDuration: duration + 's',
        ['--flake' as string]: (background ? (large ? 21 : 12 + (index % 5)) : 11 + (index % 3)) + 'px',
        ['--drift' as string]: (index % 2 ? 1 : -1) * (background ? 16 + (index % 5) * 8 : 6) + 'px',
      }} />;
    })}
  </div>;
});
