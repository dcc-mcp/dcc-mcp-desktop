import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AssistantAvatar } from '../../../components/AssistantAvatar';
import { createComposition } from '../../../lib/homeArt';
import { ComposerSnow } from '../ComposerSnow';
import { useHomePreferences } from '../homePreferences';
import { useLocalDay } from './localClock';
import { Illustration } from './HomeIllustration';
import { useTodayArt } from './artDirection';
import { useWorkbenchStore } from '../../../stores/useWorkbenchStore';

const options = ['today', 'winter', 'lunar'] as const;
type Preview = typeof options[number];

/** A sample never changes the device clock, the selected design or tomorrow's preference. */
export function SeasonPreview() {
  const { t } = useTranslation();
  const [sample, setSample] = useState<Preview>('today');
  const enabled = useHomePreferences(state => state.snow !== 'off');
  const date = useLocalDay();
  const agent = useWorkbenchStore(state => state.leadAgentId);
  const revision = useWorkbenchStore(state => state.cuemeshOnline ? state.liveRosterRevision : undefined);
  const today = useTodayArt(date, agent, revision);
  if (!enabled) return null;
  const design = sample === 'today' ? today.design : createComposition(date, sample);
  return <section className="min-w-0 px-1 text-xs text-[var(--dcc-secondary)]" aria-label={t('occasion.preview')}>
    <div className="dcc-season-preview relative isolate overflow-hidden rounded-lg bg-[var(--dcc-canvas)]">
      <ComposerSnow empty background preview={sample === 'today' ? undefined : sample} />
      <Illustration design={design} winter={sample === 'today' ? today.season === 'winter' : sample === 'winter'}
        portrait={<AssistantAvatar size={60} />} />
    </div>
    <div className="mt-1 flex justify-center gap-2" role="group" aria-label={t('occasion.preview')}>
      {options.map(key => <button key={key} type="button" data-season-preview={key}
        aria-pressed={key === sample} onClick={() => setSample(key)}
        className="min-h-8 min-w-0 shrink-0 whitespace-nowrap rounded-md px-2 hover:bg-[var(--dcc-hover)] aria-pressed:bg-[var(--dcc-active)] aria-pressed:text-[var(--dcc-text)]">
        {t('occasion.' + key)}
      </button>)}
    </div>
    <p className="mt-1 leading-5">{t('occasion.auto')}</p>
  </section>;
}
