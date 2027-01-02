import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowUpRight, Clock3, History, PenLine, RefreshCw, Settings2 } from 'lucide-react';
import { cuemeshClient } from '../../api/cuemeshClient';
import { scanLocalAgents } from '../../api/workbenchCommands';
import { useExternalSessionsStore } from '../../stores/useExternalSessionsStore';
import { useGuidanceStore } from '../../stores/useGuidanceStore';
import { useProactiveAgentStore } from '../../stores/useProactiveAgentStore';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import { homeDraftKey, homeSuggestions, type HomeAction } from './homeSuggestions';
import { captureHomePromptScope, homePromptScope } from './homePromptScope';
import { applyPromptCardIntent } from '../../lib/promptCardIntent';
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

function HomeAgentDiscovery() {
  const { t } = useTranslation();
  const agentCount = useWorkbenchStore((state) => state.cuemeshAgents.length);
  const online = useWorkbenchStore((state) => state.cuemeshOnline);
  const [checking, setChecking] = useState(false);
  const [found, setFound] = useState<string[]>([]);
  const requestIdRef = useRef(0);
  const remoteRequestIdRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      requestIdRef.current += 1;
      remoteRequestIdRef.current += 1;
    };
  }, []);

  const discover = useCallback(async () => {
    const requestId = ++requestIdRef.current;
    const remoteRequestId = ++remoteRequestIdRef.current;
    const connectionRevision = cuemeshClient.getConnectionRevision();
    const initialAgents = useWorkbenchStore.getState().cuemeshAgents;
    setChecking(true);
    try {
      const [agents, local] = await Promise.all([
        cuemeshClient.listAgents().catch(() => []),
        scanLocalAgents().catch(() => []),
      ]);
      if (!mountedRef.current || requestId !== requestIdRef.current) {
        return;
      }
      const canApplyRemote =
        remoteRequestId === remoteRequestIdRef.current &&
        connectionRevision === cuemeshClient.getConnectionRevision();
      const currentAgents = useWorkbenchStore.getState().cuemeshAgents;
      if (
        canApplyRemote &&
        agents.length > 0 &&
        currentAgents === initialAgents &&
        currentAgents.length === 0
      ) {
        useWorkbenchStore.setState({ cuemeshAgents: agents });
        return;
      }
      useWorkbenchStore.setState({ detectedAgents: local });
      setFound(local.filter((item) => item.installed).map((item) => item.display_name).slice(0, 4));
    } finally {
      if (mountedRef.current && requestId === requestIdRef.current) {
        setChecking(false);
      }
    }
  }, []);

  useEffect(() => {
    if (agentCount === 0 && online) {
      void discover();
    } else {
      remoteRequestIdRef.current += 1;
      if (agentCount > 0) {
        requestIdRef.current += 1;
        setChecking(false);
      }
    }
    return () => {
      remoteRequestIdRef.current += 1;
    };
  }, [agentCount, online, discover]);

  if (agentCount > 0) return null;
  return (
    <div data-testid="home-agent-discovery" className="mb-3 rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-3 py-2.5">
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 text-[12px] font-medium text-[var(--dcc-text)]">{t('homeDiscovery.noAgents')}</span>
        <button type="button" onClick={() => void discover()} disabled={checking}
          className="inline-flex h-7 items-center gap-1 rounded-lg border border-[var(--dcc-card-border)] px-2 text-[11px] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)] disabled:opacity-50">
          <RefreshCw size={12} className={checking ? 'animate-spin' : ''} aria-hidden="true" />
          <span>{t('homeDiscovery.refresh')}</span>
        </button>
        <button type="button" onClick={() => useWorkbenchStore.getState().setAgentProfileOpen(true, 'backend')}
          title={t('homeDiscovery.openSettings')} aria-label={t('homeDiscovery.openSettings')}
          className="grid size-7 place-items-center rounded-lg text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]">
          <Settings2 size={13} aria-hidden="true" />
        </button>
      </div>
      <p className="mt-1 text-[11px] text-[var(--dcc-muted)]">{t('homeDiscovery.description')}</p>
      {found.length > 0 && <div className="mt-2 flex flex-wrap gap-1.5">{found.map((name) => <span key={name} className="rounded-full border border-[var(--dcc-card-border)] px-2 py-0.5 text-[10px] text-[var(--dcc-secondary)]">{name}</span>)}</div>}
    </div>
  );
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
  useWorkbenchStore(homePromptScope);
  const sameScope = captureHomePromptScope(useWorkbenchStore.getState());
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
    if (!sameScope(state)) return;
    if ('threadId' in action) {
      const target = state.threads.find(
        (thread) => thread.id === action.threadId || thread.cuemeshSessionId === action.threadId,
      );
      if (!target || target.isDraft || !target.cuemeshSessionId) {
        state.showToast(t('homeIdeas.sessionUnavailable', { defaultValue: 'The selected session is no longer available in the live roster.' }));
        return;
      }
      if (!currentIdeas().actions.some((candidate) => keyOf(candidate) === keyOf(action))) return;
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
      state.setComposerText(applyPromptCardIntent(state.composerText, {
        edit: 'replace', text: t(homeDraftKey(action.kind, state.activeBoundDccId)),
      }));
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
      {landing === 'standard' && <HomeAgentDiscovery />}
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
