import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { portraitMotionOptions, setPortraitMotion, usePortraitMotion } from '../../../lib/portraitMotion';

export function PortraitMotionControl() {
  const { t } = useTranslation();
  const preference = usePortraitMotion();
  const group = useId();
  const help = group + '-help';
  return (
    <fieldset className="min-w-0" aria-describedby={help}>
      <legend className="text-sm font-medium text-[var(--dcc-text)]">{t('portraitMotion.label')}</legend>
      <p id={help} className="mt-1 text-xs leading-5 text-[var(--dcc-secondary)]">{t('portraitMotion.help')}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        {portraitMotionOptions.map(option => (
          <label key={option} className="flex min-h-11 cursor-pointer items-center gap-2 whitespace-nowrap rounded-lg border border-[var(--dcc-card-border)] px-3 text-sm text-[var(--dcc-text)] hover:bg-[var(--dcc-hover)] focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-[var(--dcc-focus-border)]">
            <input type="radio" name={group} value={option} checked={preference === option}
              onChange={() => setPortraitMotion(option)} />
            {t('portraitMotion.' + option)}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
