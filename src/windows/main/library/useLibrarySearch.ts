import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AgentDeliverableItem } from '@auroraview/agent-ui/deliverables';
import { cuemeshClient } from '../../../api/cuemeshClient';
import { bindCueMeshConnection } from '../../../api/cuemeshNextClient';
import { subscribeLibraryChanges } from '../../../api/libraryIndex';
import { libraryKinds } from '../../../lib/assistantActions';
import { useExternalSessionsStore } from '../../../stores/useExternalSessionsStore';
import { useWorkbenchStore } from '../../../stores/useWorkbenchStore';
import { materialProject, materialThreads, sentMaterials, type SentMaterial } from '../materialSearch';
import { emptyLibrary, loadLibraryData, localLibrarySearch, type LibraryData } from './data';
import { safeSearchTerm } from './locations';
import { openLibraryEntry } from './open';
import { filterLibrary, libraryEntries } from './projection';
import { resolveLibraryItem } from './references';

type LibraryHost = Pick<ReturnType<typeof useWorkbenchStore.getState>,
  'threads' | 'leadAgentId' | 'cuemeshOnline' | 'bootstrapPhase' | 'liveRosterRevision' |
  'selectThread' | 'setRailView' | 'showToast'>;
type Snapshot = { current: () => boolean; data: LibraryData };
type Search = Snapshot & {
  matches: Awaited<ReturnType<typeof cuemeshClient.searchSessions>>;
  failed: boolean;
  capped: boolean;
};

function grants(threads: LibraryHost['threads']) {
  return JSON.stringify(threads.map(thread => [thread.id, thread.cuemeshSessionId, materialProject(thread)]).sort());
}

export function useLibrarySearch(host: LibraryHost, notLoaded: string, previewUnavailable = notLoaded) {
  const { threads, leadAgentId, cuemeshOnline, bootstrapPhase, liveRosterRevision, selectThread, setRailView, showToast } = host;
  const sameConnection = useMemo(bindCueMeshConnection, [leadAgentId, liveRosterRevision]);
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState('all');
  const [project, setProject] = useState('');
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [search, setSearch] = useState<Search>();
  const [loading, setLoading] = useState(false);
  const [searching, setSearching] = useState(false);
  const request = useRef(0);
  const loadSerial = useRef(0);
  const ready = !!leadAgentId && cuemeshOnline && bootstrapPhase === 'ready' && sameConnection() &&
    liveRosterRevision === cuemeshClient.getConnectionRevision();
  const roster = useMemo(() => materialThreads(threads, leadAgentId, ready), [threads, leadAgentId, ready]);
  const grantKey = useMemo(() => grants(roster), [roster]);
  const studio = cuemeshClient.getStudioBridgeUrl();
  const origin = cuemeshClient.getBaseUrl();
  const current = useCallback(() => {
    const state = useWorkbenchStore.getState();
    return ready && sameConnection() && state.cuemeshOnline && state.bootstrapPhase === 'ready' &&
      state.leadAgentId === leadAgentId && state.liveRosterRevision === liveRosterRevision &&
      liveRosterRevision === cuemeshClient.getConnectionRevision() && studio === cuemeshClient.getStudioBridgeUrl() &&
      origin === cuemeshClient.getBaseUrl() && grants(materialThreads(state.threads, leadAgentId, true)) === grantKey;
  }, [ready, sameConnection, leadAgentId, liveRosterRevision, studio, origin, grantKey]);
  const base = snapshot?.current === current ? snapshot.data : emptyLibrary;
  const result = search?.current === current ? search : undefined;
  const library = result?.data ?? base;
  const entries = useMemo(() => ready ? libraryEntries(library, roster, leadAgentId, studio, origin, liveRosterRevision)
    : [], [library, roster, leadAgentId, studio, origin, liveRosterRevision, ready]);
  const projects = useMemo(() => {
    const baseline = base === library ? [] : libraryEntries(base, roster, leadAgentId, studio, origin, liveRosterRevision, false);
    return Array.from(new Set([
      ...roster.map(materialProject), ...entries.map(entry => entry.project), ...baseline.map(entry => entry.project),
    ].filter(Boolean)));
  }, [roster, entries, base, library, leadAgentId, studio, origin, liveRosterRevision]);
  const scope = useMemo(() => project ? roster.filter(th => materialProject(th) === project) : roster, [roster, project]);
  const text = query.trim().toLocaleLowerCase();
  const local = ready && localLibrarySearch();
  const outputKind = libraryKinds.find(value => kind === 'output:' + value);
  const outputsOnly = kind === 'output' || !!outputKind;
  const clearSearch = useCallback(() => {
    request.current++;
    setSearch(undefined);
    setSearching(false);
  }, []);
  useEffect(() => {
    setProject('');
    setQuery('');
    clearSearch();
    return () => { request.current++; };
  }, [clearSearch, leadAgentId, ready, liveRosterRevision]);

  const loadLibrary = useCallback(async () => {
    clearSearch();
    if (!current()) return;
    const serial = ++loadSerial.current;
    const valid = () => serial === loadSerial.current && current();
    setLoading(true);
    const live = materialThreads(useWorkbenchStore.getState().threads, leadAgentId, true);
    const data = await loadLibraryData(live, valid, leadAgentId);
    if (valid()) {
      setSnapshot({ current, data });
      setLoading(false);
    }
  }, [current, leadAgentId, clearSearch]);

  useEffect(() => {
    setSnapshot(undefined);
    setLoading(false);
    void loadLibrary();
    return () => { loadSerial.current++; request.current++; };
  }, [loadLibrary]);

  useEffect(() => {
    if (!ready) return;
    let pending: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = subscribeLibraryChanges((revision, sessionId) => {
      if (revision !== liveRosterRevision || !current()) return;
      const live = materialThreads(useWorkbenchStore.getState().threads, leadAgentId, true);
      if (sessionId != null && !live.some(thread => thread.cuemeshSessionId === sessionId)) return;
      if (!pending) pending = setTimeout(() => {
        pending = undefined;
        if (current()) void loadLibrary();
      }, 100);
    });
    return () => {
      unsubscribe();
      clearTimeout(pending);
    };
  }, [ready, leadAgentId, liveRosterRevision, current, loadLibrary]);

  const searchLocal = async () => {
    if (!safeSearchTerm(query.trim()) || !local || !current()) return;
    const serial = ++request.current;
    const valid = () => serial === request.current && current();
    setSearching(true);
    const [sessions, data] = await Promise.all([
      outputsOnly || !scope.length ? [] : cuemeshClient.searchSessions({
        query: query.trim(), agentId: leadAgentId, includeArchived: false, limit: 50,
      }).catch(() => null),
      kind === 'all' || outputsOnly
        ? loadLibraryData(roster, valid, leadAgentId, { query, project, kind: outputKind }) : base,
    ]);
    if (!valid()) return;
    const ids = new Set(scope.map(thread => thread.cuemeshSessionId));
    const matches = (sessions ?? []).filter(hit => hit && ids.has(hit.session_id) && Array.isArray(hit.matched_snippets));
    if (data.failure === 'denied') {
      loadSerial.current++;
      setSnapshot({ current, data });
      setLoading(false);
    }
    setSearch({ current, matches, data, failed: !sessions, capped: sessions?.length >= 50 });
    setSearching(false);
  };

  const sent = useMemo(() => outputsOnly ? [] : sentMaterials(scope, result?.matches), [scope, result, outputsOnly]);
  const rows = useMemo(() => sent.filter(item => (kind === 'all' || kind === 'sent' || item.kind === kind) &&
    (!text || item.label.toLocaleLowerCase().includes(text))), [sent, kind, text]);
  const jumpToMessage = async (item: SentMaterial) => {
    if (!current() || !scope.some(th => th.id === item.threadId && th.cuemeshSessionId === item.sessionId)) return;
    useExternalSessionsStore.getState().closeExternalSession();
    setRailView('home');
    await selectThread(item.threadId).catch(() => undefined);
    const state = useWorkbenchStore.getState();
    const source = state.threads.find(th => th.id === item.threadId && th.cuemeshSessionId === item.sessionId);
    if (!current() || !source || state.activeThreadId !== source.id || state.railView !== 'home') return;
    const turn = source.turns.find(entry => entry.id === item.messageId);
    if (!turn) {
      showToast(notLoaded);
      return;
    }
    window.requestAnimationFrame(() => {
      const latest = useWorkbenchStore.getState();
      if (!current() || latest.activeThreadId !== item.threadId || latest.railView !== 'home') return;
      window.dispatchEvent(new CustomEvent('dcc:jump-to-turn', { detail: { turnAnchor: turn.id } }));
    });
  };
  const filtered = useMemo(() => filterLibrary(entries, { project, query: text, kind: outputKind }),
    [entries, project, text, outputKind]);
  const openItem = async (item: AgentDeliverableItem, target: 'preview' | 'origin') => {
    const entry = filtered.find(candidate => candidate.record.id === item.id && candidate.record.path === item.path &&
      (candidate.thread?.cuemeshSessionId ?? null) === (item.sessionId ?? null));
    if (!entry || !current()) return;
    const message = target === 'origin' ? notLoaded : previewUnavailable;
    try {
      const fresh = entry.locator ? await resolveLibraryItem(entry.locator, roster, leadAgentId, current) : entry;
      if (!current()) return;
      if (fresh.key !== entry.key || fresh.project !== entry.project || fresh.thread?.id !== entry.thread?.id ||
          fresh.projectId !== entry.projectId || fresh.record.kind !== entry.record.kind ||
          fresh.record.session_id !== entry.record.session_id || fresh.source !== entry.source) {
        showToast(message);
        return;
      }
      const opened = await openLibraryEntry(fresh, target, current);
      if (opened.status !== 'ok' && current()) showToast(message);
    } catch {
      if (current()) showToast(message);
    }
  };
  const searchState = searching ? 'searching' : library.failure || result?.failed ? 'error' : result ? 'done' : 'idle';
  return {
    query, kind, project, projects, scope, text, local, ready, searchState, rows, filtered, loading,
    outputsOnly, canSearch: local && safeSearchTerm(query.trim()) && (!!scope.length || kind === 'all' || outputsOnly),
    partial: library.partial || !!result?.failed, truncated: library.truncated || !!result?.capped,
    searchLocal, jumpToMessage, loadLibrary, openItem,
    setKind(next: string) { clearSearch(); setKind(next); },
    changeProject(next: string) { clearSearch(); setProject(next); },
    changeQuery(next: string) { clearSearch(); setQuery(next); },
  };
}
