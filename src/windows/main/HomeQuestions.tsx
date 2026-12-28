import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowUpRight, Clock3, History, PenLine } from 'lucide-react';
import { cuemeshClient } from '../../api/cuemeshClient';
import { useExternalSessionsStore } from '../../stores/useExternalSessionsStore';
import { useGuidanceStore } from '../../stores/useGuidanceStore';
import { useProactiveAgentStore } from '../../stores/useProactiveAgentStore';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import { homeSuggestions, withSuggestion, type HomeAction } from './homeSuggestions';
import { useHomePreferences } from './homePreferences';
import { HomeIllustration } from './occasion/HomeIllustration';

function currentIdeas() {
  const state = useWorkbenchStore.getState();
  const proactive = useProactiveAgentStore.getState();
  const now = Date.now();
  return homeSuggestions({
    current: state.threads.find((thread) => thread.id === state.activeThreadId),
    threads: state.threads,
    lead: state.leadAgentId,
    online: state.bootstrapPhase === 'ready' && state.cuemeshOnline &&
      state.liveRosterRevision === cuemeshClient.getConnectionRevision(),
    firstLaunch: useGuidanceStore.getState().onboardingStatus === 'pending',
    detected: proactive.preferences.enableNewDccPrompt ? proactive.detectedDccs.filter((app) =>
      !proactive.preferences.dismissedDccIds.includes(app.id) &&
      !(proactive.preferences.snoozedUntilByKey['dcc:' + app.id] > now)) : [],
    connected: state.instances.filter((instance) => instance.online).map((instance) => instance.dccApp),
    approvals: state.pendingApprovalsBySession,
    resolving: state.resolvingApprovalIds,
    now,
  });
}

function keyOf(action: HomeAction) {
  if ('threadId' in action) return [action.kind, action.threadId, action.title].join(':');
  if (action.kind === 'setup') return action.kind + ':' + action.id;
  return action.kind;
}

export function HomeQuestions({ portrait, landing }: {
  portrait: React.ReactNode;
  landing?: 'standard' | 'minimal';
}) {
  const { t } = useTranslation();
  const [more, setMore] = useState(false);
  const [, refresh] = useState(0);
  // Keep suggestions reactive to live CueMesh roster, connection, sensor, and wizard changes.
  const threads = useWorkbenchStore((state) => state.threads);
  useWorkbenchStore((state) => state.activeThreadId);
  useWorkbenchStore((state) => state.leadAgentId);
  useWorkbenchStore((state) => state.bootstrapPhase);
  useWorkbenchStore((state) => state.cuemeshOnline);
  useWorkbenchStore((state) => state.liveRosterRevision);
  useWorkbenchStore((state) => state.instances);
  useWorkbenchStore((state) => state.pendingApprovalsBySession);
  useWorkbenchStore((state) => state.resolvingApprovalIds);
  useGuidanceStore((state) => state.onboardingStatus);
  useProactiveAgentStore((state) => state.detectedDccs);
  useProactiveAgentStore((state) => state.preferences);
  const { first, actions: suggestions } = currentIdeas();
  // The desktop landing page has its own editable shortcut row below the input.
  const actions = landing ? suggestions.filter(item => item.kind === 'approval' ||
    (landing === 'standard' && item.kind === 'setup')) : suggestions;
  const expires = actions.find((action) => 'expires' in action);
  const deadline = expires && 'expires' in expires ? expires.expires : undefined;
  useEffect(() => {
    if (!deadline) return;
    const timer = setTimeout(() => refresh((v) => v + 1), Math.min(2147483647, Math.max(1, deadline - Date.now())));
    return () => clearTimeout(timer);
  }, [deadline]);

  const activate = (action: HomeAction) => {
    const state = useWorkbenchStore.getState();
    if ('threadId' in action) {
      const target = state.threads.find(
        (thread) => thread.id === action.threadId || thread.cuemeshSessionId === action.threadId,
      );
      if (!target || target.isDraft || !target.cuemeshSessionId) {
        state.showToast(t('homeIdeas.sessionUnavailable', { defaultValue: 'The selected session is no longer available in the live roster.' }));
        return;
      }
      useExternalSessionsStore.getState().closeExternalSession();
      void state.selectThread(target.id, { focusComposer: true });
      return;
    }
    if (!currentIdeas().actions.some((candidate) => keyOf(candidate) === keyOf(action))) return;
    if (action.kind === 'setup') {
      void state.openDccSetupDrawer(action.id);
    } else if (action.kind === 'connection') {
      state.setRailView('plugins');
    } else {
      state.setComposerText(withSuggestion(state.composerText, t(`homeIdeas.${action.kind}Draft`)));
      document.querySelector<HTMLTextAreaElement>('.dcc-composer-box textarea')?.focus();
    }
  };

  const illustrated = useHomePreferences(state => landing === 'standard' && state.snow !== 'off');
  const heading = (
      <div className="dcc-welcome-heading mb-2 flex min-w-0 items-center gap-2 px-1">
        {!illustrated && landing !== 'minimal' && <span className="grid size-8 shrink-0 place-items-center">{portrait}</span>}
        <h1 className="min-w-0 flex-1 text-xl font-semibold leading-7 tracking-tight text-[var(--dcc-text)]">
          {t(first ? 'homeIdeas.first' : 'homeIdeas.welcome')}
        </h1>
        {actions.length > 2 && (
          <button type="button" aria-expanded={more} onClick={() => setMore(!more)}
            className="h-8 shrink-0 whitespace-nowrap rounded-lg px-2 text-xs text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)] focus-visible:outline-2 focus-visible:outline-[var(--dcc-focus)]">
            {t(more ? 'homeIdeas.less' : 'homeIdeas.more')}
          </button>
        )}
      </div>
  );
  return (
    <section data-testid="home-questions" className="w-full min-w-0">
      {illustrated ? <HomeIllustration portrait={portrait} heading={heading} /> : heading}
      <div className="dcc-chat-suggestions grid gap-0.5">
        {actions.slice(0, more ? 3 : 2).map((action) => {
          const label = t(`homeIdeas.${action.kind}`, {
            title: 'title' in action ? action.title : '', name: 'name' in action ? action.name : '',
          });
          const sessionId = 'threadId' in action
            ? threads.find((thread) => thread.id === action.threadId || thread.cuemeshSessionId === action.threadId)?.cuemeshSessionId || action.threadId
            : undefined;
          const Icon = action.kind === 'approval' ? Clock3 : action.kind === 'continue' ? History : PenLine;
          return <button type="button" key={keyOf(action)} title={label}
            data-home-action={action.kind} data-session-id={sessionId}
            onClick={() => activate(action)}
            className="group flex min-h-9 w-full min-w-0 items-center gap-3 rounded-lg px-4 text-left text-sm text-[var(--dcc-secondary)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)] focus-visible:outline-2 focus-visible:outline-[var(--dcc-focus)] [@media(pointer:coarse)]:min-h-11">
            <Icon aria-hidden size={15} className="shrink-0 text-[var(--dcc-muted)]" />
            <span className="min-w-0 flex-1 truncate">{label}</span>
            <ArrowUpRight aria-hidden size={14} className="shrink-0 text-[var(--dcc-muted)] opacity-50 group-hover:opacity-100 group-focus-visible:opacity-100" />
          </button>;
        })}
      </div>
    </section>
  );
}
