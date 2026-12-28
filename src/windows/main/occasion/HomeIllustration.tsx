import { memo, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowUpRight } from 'lucide-react';
import { openExternalUrl } from '../../../api/workbenchCommands';
import type { Composition } from '../../../lib/homeArt';
import { useWorkbenchStore } from '../../../stores/useWorkbenchStore';
import { useTodayArt } from './artDirection';
import { useLocalDay } from './localClock';
import { HistoryScene } from './HistoryScene';
import { Ornament } from './Motif';
import { Spring, Winter } from './Seasons';
import './illustration.css';

const placements = {
  arc: [[52, 67], [77, 20], [185, 22], [272, 14], [383, 23], [411, 81]],
  pair: [[63, 41], [34, 61], [176, 35], [277, 29], [419, 39], [402, 63]],
  cascade: [[39, 30], [63, 55], [78, 95], [286, 15], [378, 22], [415, 55]],
} as const;

export function Illustration({ design, winter, portrait }: {
  design: Composition;
  winter: boolean;
  portrait: ReactNode;
}) {
  return <div className="dcc-home-art" data-scene={design.scene} data-palette={design.palette}
    data-arrangement={design.layout} aria-hidden="true">
    <svg viewBox="0 0 460 120" width="460" height="120" fill="none" focusable="false">
      {winter && <Winter skyline={design.scene === 'winter'} />}
      {design.scene === 'lunar' ? <Spring /> : <HistoryScene scene={design.scene} />}
      {placements[design.layout].map(([x, y], index) =>
        <Ornament key={index} name={design.accents[index % design.accents.length]} x={x} y={y}
          scale={[.57, .36, .52, .45, .4, .59][index]} />)}
    </svg>
    <span className="dcc-art-portrait">{portrait}</span>
  </div>;
}

function localeKey(locale: string) {
  return locale.startsWith('zh') ? 'zh-CN' : locale.startsWith('ja') ? 'ja-JP' : 'en-US';
}

export const HomeIllustration = memo(function HomeIllustration({ portrait, heading }: {
  portrait: ReactNode;
  heading: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const date = useLocalDay();
  const agent = useWorkbenchStore(state => state.leadAgentId);
  const revision = useWorkbenchStore(state => state.cuemeshOnline ? state.liveRosterRevision : undefined);
  const { design, event, season, authored } = useTodayArt(date, agent, revision);
  const headline = event && t('occasion.event', {
    year: event.year, title: event.title[localeKey(i18n?.resolvedLanguage || i18n?.language || 'en-US')],
  });
  return <div className="dcc-illustrated-greeting" data-art-date={date} data-agent-art={authored || undefined}>
    <Illustration design={design} portrait={portrait} winter={season === 'winter'} />
    {heading}
    {event && <button type="button" data-occasion={event.id} onClick={() => {
      void openExternalUrl(event.source).catch(() => useWorkbenchStore.getState().showToast(t('occasion.linkError')));
    }} title={headline + ' · ' + event.sourceName}
      aria-label={headline + ' · ' + t('occasion.source', { publisher: event.sourceName })}
      className="dcc-history-link inline-flex min-w-0 max-w-full shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-md">
      <span className="min-w-0 truncate">{headline}</span>
      <ArrowUpRight size={14} className="shrink-0" aria-hidden />
    </button>}
  </div>;
});
