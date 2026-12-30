import { memo, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowUpRight } from 'lucide-react';
import { openExternalUrl } from '../../../api/workbenchCommands.js';
import { useWorkbenchStore } from '../../../stores/useWorkbenchStore.js';
import { FocusWelcome } from '../../../vendor/conversation/FocusWelcome.js';
import { useTodayArt } from './artDirection.js';
import { useLocalDay } from './localClock.js';
import '../../../vendor/conversation/focus-welcome.css';

export { FocusIllustration as Illustration } from '../../../vendor/conversation/FocusWelcome.js';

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
  const detail = event && (
    <button type="button" data-occasion={event.id} onClick={() => {
      void openExternalUrl(event.source).catch(() => useWorkbenchStore.getState().showToast(t('occasion.linkError')));
    }} title={headline + ' · ' + event.sourceName}
      aria-label={headline + ' · ' + t('occasion.source', { publisher: event.sourceName })}
      className="dcc-history-link inline-flex min-w-0 max-w-full shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-md">
      <span className="min-w-0 truncate">{headline}</span>
      <ArrowUpRight size={14} className="shrink-0" aria-hidden />
    </button>
  );
  return <div className="contents" data-art-date={date} data-agent-art={authored || undefined}>
    <FocusWelcome design={design} portrait={portrait} winter={season === 'winter'}
      heading={heading} detail={detail} />
  </div>;
});
