import { memo, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Snowflake } from 'lucide-react';
import { create } from 'zustand';
import { inSnowSeason } from './homeSuggestions';
import './composerSnow.css';

const key = 'dcc-buddy.composer.snow';
function initialPreference() {
  try { return localStorage.getItem(key) !== 'off'; } catch { return true; }
}
const useSnow = create<{enabled: boolean}>(() => ({enabled: initialPreference()}));

export function SnowPreference() {
  const { t } = useTranslation();
  const enabled = useSnow((state) => state.enabled);
  return <button type="button" role="switch" aria-checked={enabled}
    onClick={() => {
      useSnow.setState({enabled: !enabled});
      try { localStorage.setItem(key, enabled ? 'off' : 'on'); } catch { /* In-memory preference remains active. */ }
    }}
    className="flex min-h-9 w-full items-center gap-2 rounded-lg px-2 text-left text-xs text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)]">
    <Snowflake size={14} className="shrink-0" />
    <span className="min-w-0 flex-1 truncate">{t('homeIdeas.snow')}</span>
    <span aria-hidden className="dcc-snow-switch" />
  </button>;
}

export const ComposerSnow = memo(function ComposerSnow({ empty }: { empty: boolean }) {
  const enabled = useSnow((state) => state.enabled);
  const [season, setSeason] = useState(() => inSnowSeason(new Date()));
  useEffect(() => {
    const check = () => setSeason(inSnowSeason(new Date()));
    if (typeof window === 'undefined') return;
    window.addEventListener('focus', check);
    return () => window.removeEventListener('focus', check);
  }, []);
  if (!enabled || !empty || !season) return null;
  return <div className="dcc-composer-snow" aria-hidden>
    {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((index) => (
      <i
        key={index}
        style={{
          left: `${(index * 8.2 + 3) % 96}%`,
          animationDelay: `${-(index * 0.83)}s`,
          animationDuration: `${5.8 + (index % 4) * 0.7}s`,
          ['--snow-size' as string]: `${index % 3 === 0 ? 10 : 7 + (index % 3) * 2}px`,
        }}
      >✦</i>
    ))}
  </div>;
});
