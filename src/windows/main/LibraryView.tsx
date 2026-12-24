/**
 * Thin CueMesh + Zustand host adapter over `@auroraview/agent-ui/deliverables`.
 *
 * Aggregates CueMesh indexed outputs, Magpie Spaces artifacts, and live
 * in-memory thread media into `AgentDeliverableLibrary`, while projecting
 * DCC Buddy's live DCC scene outliner and workspace files into `systemSlot`.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Crosshair, FileCode2, Layers } from 'lucide-react';
import {
  AgentDeliverableLibrary,
  type AgentDeliverableFacet,
  type AgentDeliverableItem,
  type AgentDeliverableLabels,
} from '@auroraview/agent-ui/deliverables';
import {
  listLibraryOutputs,
  type OutputAssetKind,
  type OutputAssetRecord,
} from '../../api/cuemeshNextClient';
import { DccBrandLogo } from '../../components/DccBrandLogo';
import { resolvePreviewableMediaUrl } from '../../components/RichMarkdown';
import { useTranslation } from 'react-i18next';
import { cuemeshClient } from '../../api/cuemeshClient';
import { isTauriShell, resolveCueMeshOrigin } from '../../platform/platformAdapter';
import { useExternalSessionsStore } from '../../stores/useExternalSessionsStore';
import { canSearchLocal, materialProject, materialThreads, scopedOutputs, sentMaterials, type SentMaterial } from './materialSearch';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';

const ZH_DELIVERABLE_LABELS: Partial<AgentDeliverableLabels> = {
  libraryTitle: '资源库',
  searchPlaceholder: '搜索产物或工单号…',
  filesSection: '文件',
  mediaSection: '媒体',
  facetAll: '全部',
  facetSpace: 'Spaces',
  facetDocument: '文档',
  facetModel3d: '3D / DCC',
  facetImage: '图片',
  facetVideo: '视频',
  facetAudio: '音频',
  facetSystem: '场景',
  allIssues: '全部工单',
  sortRecent: '最新',
  sortName: '名称',
  selectAction: '选择',
  cancelSelectAction: '完成',
  refreshAction: '刷新',
  createSpaceAction: '新建 Space',
  previewAction: '预览',
  jumpToTurnAction: '定位',
  emptyTitle: '暂无产物',
  emptyHint: '生成的视频、图片、3D 资产与交互 Space 会自动归档于此。',
};

function safeIsoDate(raw?: string | number | null): string {
  if (raw != null && raw !== '') {
    const d = new Date(raw);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  return new Date().toISOString();
}

function toAgentDeliverableItem(record: OutputAssetRecord): AgentDeliverableItem {
  const resolvedMedia = resolvePreviewableMediaUrl(record.path);
  const previewUrl =
    record.preview_url ||
    (typeof resolvedMedia === 'string' ? resolvedMedia : resolvedMedia?.url || null);
  return {
    id: record.id,
    kind: record.kind,
    title: record.title,
    path: record.path,
    previewUrl: record.id.startsWith('local_') && !record.path.startsWith('/artifacts/') ? null : previewUrl,
    snippet: record.snippet ?? null,
    createdAt: record.created_at ?? null,
    sizeBytes: record.size_bytes ?? null,
    durationMs: record.duration_ms ?? null,
    sessionId: record.session_id ?? null,
    parentSessionId: record.parent_session_id ?? null,
    sessionTitle: record.session_title ?? null,
    messageId: record.message_id ?? null,
    turnIndex: record.turn_index ?? null,
    agentId: record.agent_id ?? null,
    issueKey: record.issue_key ?? null,
    metadata: record.metadata,
  };
}

export function LibraryView() {
  const {
    instances,
    workspaceFiles,
    spacesArtifacts,
    threads, leadAgentId, cuemeshOnline, bootstrapPhase, liveRosterRevision,
    sceneOutlinerDcc,
    sceneOutlinerObjects,
    selectThread,
    setRailView,
    openArtifactTab,
    openFileInRightPane,
    attachWorkspaceFile,
    refreshSpacesArtifacts,
    refreshSceneOutliner,
    triggerDccDeepLink,
    showToast,
  } = useWorkbenchStore();

  const {t} = useTranslation();
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState('all');
  const [project, setProject] = useState('');
  const [matches, setMatches] = useState<Awaited<ReturnType<typeof cuemeshClient.searchSessions>>>([]);
  const [extraOutputs, setExtraOutputs] = useState<OutputAssetRecord[]>([]);
  const request = useRef(0);
  const [searchState, setSearchState] = useState<'idle' | 'searching' | 'done' | 'error'>('idle');
  const ready = cuemeshOnline && bootstrapPhase === 'ready' && liveRosterRevision === cuemeshClient.getConnectionRevision();
  const roster = useMemo(() => materialThreads(threads, leadAgentId, ready), [threads, leadAgentId, ready]);
  const projects = useMemo(() => Array.from(new Set(roster.map(materialProject).filter(Boolean))), [roster]);
  const scope = useMemo(() => project ? roster.filter((th) => materialProject(th) === project) : roster, [roster, project]);
  const text = query.trim().toLocaleLowerCase();
  const local = ready && canSearchLocal(cuemeshClient.getBaseUrl(), resolveCueMeshOrigin(), isTauriShell(),
    typeof window !== 'undefined' ? window.location?.origin : undefined);
  const clearSearch = useCallback(() => {
    request.current++;
    setMatches([]);
    setExtraOutputs([]);
    setSearchState('idle');
  }, []);
  useEffect(() => {
    clearSearch();
    return () => { request.current++; };
  }, [clearSearch, leadAgentId, ready, liveRosterRevision]);
  const searchLocal = async () => {
    if (!text || !local || !scope.length || liveRosterRevision !== cuemeshClient.getConnectionRevision()) return;
    const serial = ++request.current;
    const base = cuemeshClient.getBaseUrl();
    setSearchState('searching');
    const [sessions, assets] = await Promise.allSettled([
      cuemeshClient.searchSessions({ query: query.trim(), agentId: leadAgentId, includeArchived: false, limit: 50 }),
      listLibraryOutputs({ q: query.trim(), limit: 200 }),
    ]);
    if (serial !== request.current || base !== cuemeshClient.getBaseUrl() ||
        liveRosterRevision !== cuemeshClient.getConnectionRevision()) return;
    const ids = new Set(scope.map((thread) => thread.cuemeshSessionId));
    setMatches(sessions.status === 'fulfilled' ? sessions.value.filter((hit) => ids.has(hit.session_id)) : []);
    setExtraOutputs(assets.status === 'fulfilled' ? scopedOutputs(assets.value.items ?? [], scope) : []);
    setSearchState(sessions.status === 'fulfilled' && assets.status === 'fulfilled' ? 'done' : 'error');
  };
  const sent = useMemo(() => sentMaterials(scope, matches), [scope, matches]);
  const rows = useMemo(() => sent.filter((item) => (kind === 'all' || kind === 'sent' || item.kind === kind) &&
    (!text || item.label.toLocaleLowerCase().includes(text))), [sent, kind, text]);
  const jumpToMessage = async (item: SentMaterial) => {
    if (liveRosterRevision !== cuemeshClient.getConnectionRevision()) return;
    if (!scope.some((th) => th.id === item.threadId && th.cuemeshSessionId === item.sessionId)) return;
    useExternalSessionsStore.getState().closeExternalSession();
    setRailView('home');
    await selectThread(item.threadId).catch(() => undefined);
    const state = useWorkbenchStore.getState();
    const source = state.threads.find((th) => th.id === item.threadId && th.cuemeshSessionId === item.sessionId);
    if (liveRosterRevision !== cuemeshClient.getConnectionRevision() || !source || state.activeThreadId !== source.id || state.railView !== 'home') return;
    const turn = source.turns.find((entry) => entry.id === item.messageId);
    if (!turn) {
      showToast(t('materials.notLoaded'));
      return;
    }
    window.requestAnimationFrame(() => {
      const latest = useWorkbenchStore.getState();
      if (latest.activeThreadId !== item.threadId || latest.railView !== 'home') return;
      window.dispatchEvent(new CustomEvent('dcc:jump-to-turn', {detail: { turnAnchor: turn.id }}));
    });
  };
  const [facet, setFacet] = useState<AgentDeliverableFacet>('all');
  const [loading, setLoading] = useState(false);
  const [serverOutputs, setServerOutputs] = useState<OutputAssetRecord[]>([]);

  const loadSerial = useRef(0);
  const loadLibrary = useCallback(async () => {
    const serial = ++loadSerial.current;
    setLoading(true);
    try {
      const [libRes] = await Promise.all([
        listLibraryOutputs({ limit: 200 }).catch(() => ({
          count: 0,
          facet_counts: {},
          items: [] as OutputAssetRecord[],
        })),
        refreshSpacesArtifacts().catch(() => undefined),
      ]);
      if (serial === loadSerial.current && liveRosterRevision === cuemeshClient.getConnectionRevision()) {
        setServerOutputs(libRes.items || []);
      }
    } finally {
      if (serial === loadSerial.current) setLoading(false);
    }
  }, [refreshSpacesArtifacts, liveRosterRevision]);

  useEffect(() => {
    setServerOutputs([]);
    void loadLibrary();
    return () => { loadSerial.current++; };
  }, [loadLibrary]);

  const items = useMemo<AgentDeliverableItem[]>(() => {
    const map = new Map<string, OutputAssetRecord>();

    const outputs = scopedOutputs([...serverOutputs, ...extraOutputs], scope);
    for (const item of outputs) {
      map.set(`${item.session_id || ''}::${item.path}`, item);
    }

    for (const sp of project || !ready ? [] : spacesArtifacts) {
      const key = `space::${sp.id}`;
      if (!map.has(key)) {
        map.set(key, {
          id: `space_${sp.id}`,
          kind: 'space',
          title: sp.title || sp.id,
          path: `/api/v1/artifacts/${sp.id}`,
          preview_url: `/api/v1/artifacts/${sp.id}`,
          snippet: sp.description || `交互 Space · v${sp.version ?? 1}`,
          created_at: sp.updated_at || new Date().toISOString(),
          metadata: { artifact_id: sp.id, version: sp.version ?? 1 },
        });
      }
    }

    for (const th of scope) {
      th.turns.forEach((turn, idx) => {
        const text = turn.replyMarkdown || '';
        const matches = text.match(
          /(?:\/artifacts\/|https?:\/\/|file:\/\/\/)[^\s)"'`<>]+\.(?:mp4|webm|mov|png|jpe?g|webp|gif|glb|usd|fbx|blend|html|pdf)/gi,
        );
        if (!matches) return;
        for (const raw of matches) {
          const dedupKey = `${th.cuemeshSessionId || th.id}::${raw}`;
          if (map.has(dedupKey)) continue;
          const clean = raw.split(/[?#]/)[0];
          const title = clean.split(/[\\/]/).pop() || clean;
          const ext = (clean.split('.').pop() || '').toLowerCase();
          const kind: OutputAssetKind = ['mp4', 'webm', 'mov'].includes(ext)
            ? 'video'
            : ['png', 'jpg', 'jpeg', 'webp', 'gif'].includes(ext)
              ? 'image'
              : ['glb', 'usd', 'fbx', 'blend'].includes(ext)
                ? 'model3d'
                : ext === 'html'
                  ? 'space'
                  : 'document';
          const resolvedMedia = raw.startsWith('/artifacts/') ? resolvePreviewableMediaUrl(raw) : null;
          const previewUrl =
            typeof resolvedMedia === 'string'
              ? resolvedMedia
              : resolvedMedia?.url || null;
          map.set(dedupKey, {
            id: `local_${th.id}_${turn.id}_${title}`,
            kind,
            title,
            path: raw,
            preview_url: previewUrl,
            session_id: th.cuemeshSessionId || th.id,
            session_title: th.title,
            message_id: turn.runId || turn.id,
            turn_index: idx,
            agent_id: th.agentId || undefined,
            snippet: (turn.userText || turn.replyMarkdown || '').slice(0, 110),
            created_at: safeIsoDate(turn.timestamp || th.updatedAt),
          });
        }
      });
    }

    return Array.from(map.values())
      .filter((entry) => !text || [entry.title, entry.snippet, entry.path, entry.issue_key]
        .some((value) => value?.toLocaleLowerCase().includes(text)))
      .map(toAgentDeliverableItem);
  }, [serverOutputs, extraOutputs, spacesArtifacts, scope, project, text, ready]);

  const handleOpenPreview = (item: AgentDeliverableItem) => {
    const artifactId =
      typeof item.metadata?.artifact_id === 'string' ? item.metadata.artifact_id : null;
    setRailView('home');
    if (artifactId) {
      openArtifactTab({ artifactId, title: item.title });
      return;
    }
    void openFileInRightPane(item.previewUrl || item.path, item.title);
  };

  const handleJumpToTurn = (item: AgentDeliverableItem) => {
    if (!item.sessionId) {
      handleOpenPreview(item);
      return;
    }
    const targetThread = threads.find(
      (t) =>
        t.cuemeshSessionId === item.sessionId ||
        t.id === item.sessionId ||
        (item.parentSessionId &&
          (t.cuemeshSessionId === item.parentSessionId || t.id === item.parentSessionId)),
    );
    if (!targetThread) {
      showToast('未在本地会话列表中找到源对话，已在右侧直接预览产物');
      handleOpenPreview(item);
      return;
    }
    void selectThread(targetThread.id);
    setRailView('home');
    window.setTimeout(() => {
      window.dispatchEvent(
        new CustomEvent('dcc:jump-to-turn', {
          detail: {
            turnAnchor: item.messageId || undefined,
            turnIndex: typeof item.turnIndex === 'number' ? item.turnIndex : undefined,
          },
        }),
      );
    }, 180);
  };

  const systemSlot = (
    <div className="space-y-5">
      <section className="space-y-3 rounded-[15px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-[13px] font-semibold text-[var(--dcc-text)]">
            <Layers size={15} className="text-[var(--dcc-secondary)]" />
            <span>DCC 场景大纲</span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {instances.map((inst) => (
              <button
                key={inst.id}
                type="button"
                onClick={() => void refreshSceneOutliner(inst.dccApp)}
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] ${
                  sceneOutlinerDcc === inst.dccApp
                    ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                    : 'border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] text-[var(--dcc-muted)]'
                }`}
              >
                <DccBrandLogo dccApp={inst.dccApp} size={13} />
                <span>{inst.name}</span>
              </button>
            ))}
            <button
              type="button"
              onClick={() => void refreshSceneOutliner(sceneOutlinerDcc)}
              className="rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 py-1 text-[11px] text-[var(--dcc-secondary)]"
            >
              刷新场景
            </button>
          </div>
        </div>
        {sceneOutlinerObjects.length === 0 ? (
          <div className="rounded-[10px] border border-dashed border-[var(--dcc-divider)] p-5 text-center text-[12px] text-[var(--dcc-muted)]">
            当前 {sceneOutlinerDcc.toUpperCase()} 场景中暂无可枚举对象
          </div>
        ) : (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(168px,1fr))] gap-2">
            {sceneOutlinerObjects.slice(0, 24).map((obj) => (
              <button
                key={obj.uri}
                type="button"
                onClick={() => void triggerDccDeepLink(obj.uri)}
                className="group flex items-center justify-between gap-2 rounded-[10px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 py-2 text-left hover:border-[var(--dcc-border-strong)] hover:bg-[var(--dcc-hover)]"
              >
                <div className="min-w-0">
                  <div className="truncate font-mono-tabular text-[12px] font-medium text-[var(--dcc-text)]">
                    {obj.name}
                  </div>
                  <div className="truncate font-mono-tabular text-[10px] text-[var(--dcc-muted)]">
                    {obj.uri}
                  </div>
                </div>
                <Crosshair size={13} className="shrink-0 text-[var(--dcc-muted)]" />
              </button>
            ))}
          </div>
        )}
      </section>

      <section className="space-y-2">
        <h2 className="text-[13px] font-semibold text-[var(--dcc-text)]">
          工作区文件 ({workspaceFiles.length})
        </h2>
        <div className="grid gap-2">
          {workspaceFiles.slice(0, 32).map((f) => (
            <div
              key={f.path}
              className="flex items-center justify-between gap-3 rounded-[11px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-3.5 py-2"
            >
              <div className="flex min-w-0 flex-1 items-center gap-2.5">
                <FileCode2 size={15} className="shrink-0 text-[var(--dcc-link)]" />
                <div className="min-w-0 flex-1">
                  <div className="truncate font-mono-tabular text-[12px] font-medium text-[var(--dcc-text)]">
                    {f.name}
                  </div>
                  <div className="truncate font-mono-tabular text-[10.5px] text-[var(--dcc-muted)]">
                    {f.relativePath}
                  </div>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setRailView('home');
                    void openFileInRightPane(f.path, f.name);
                  }}
                  className="rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 py-1 text-[11px] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
                >
                  打开
                </button>
                <button
                  type="button"
                  onClick={() => {
                    attachWorkspaceFile(f);
                    setRailView('home');
                  }}
                  className="rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 py-1 text-[11px] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
                >
                  引用
                </button>
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );

  return (
    <div
      data-testid="library-view"
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[var(--dcc-canvas)]"
    >
      <div className="shrink-0 space-y-2 px-4 pt-3">
        <h1 className="text-base font-semibold text-[var(--dcc-text)]">{t('materials.title')}</h1>
        <form className="flex min-w-0 flex-wrap items-center gap-2 text-[13px]" onSubmit={(event) => {
          event.preventDefault();
          void searchLocal();
        }}>
          <input type="search" aria-label={t('materials.search')} placeholder={t('materials.search')} value={query}
            className="h-9 min-w-0 flex-[1_1_14rem] rounded-lg bg-[var(--dcc-card)] px-3"
            onChange={(event) => { clearSearch(); setQuery(event.currentTarget.value); }} />
          <select value={kind} aria-label={t('materials.type')} className="h-9 max-w-full rounded-lg bg-[var(--dcc-card)] px-2"
            onChange={(event) => setKind(event.currentTarget.value)}>
            {['all','sent','text','link','file','image','output'].map((key) =>
              <option key={key} value={key}>{t('materials.' + key)}</option>)}
          </select>
          <select value={project} aria-label={t('materials.project')} className="h-9 min-w-0 max-w-48 truncate rounded-lg bg-[var(--dcc-card)] px-2"
            onChange={(event) => { clearSearch(); setProject(event.currentTarget.value); }}>
            <option value="">{t('materials.allProjects')}</option>
            {projects.map((key) => <option value={key} key={key}>{key}</option>)}
          </select>
          {local && <button type="submit" disabled={!text || searchState === 'searching' || !scope.length}
            className="h-9 shrink-0 whitespace-nowrap rounded-lg bg-[var(--dcc-active)] px-3 disabled:opacity-50">
            {t('materials.local')}
          </button>}
        </form>
        <p className="pb-2 text-xs text-[var(--dcc-muted)]" role="status">{t('materials.' + searchState)}</p>
      </div>
      {kind !== 'output' && (kind !== 'all' || text) && (
        <div className={'dcc-scroll-thin min-h-0 overflow-y-auto px-4 pb-2 ' + (kind === 'all' ? 'max-h-[34vh]' : 'flex-1')}>
          {rows.length === 0 && <p className="py-3 text-sm text-[var(--dcc-muted)]">{t('materials.empty')}</p>}
          {rows.map((item) => (
            <button type="button" key={JSON.stringify([item.threadId,item.messageId,item.kind,item.label])}
              title={item.label.slice(0,400)} onClick={() => void jumpToMessage(item)}
              className="flex h-10 w-full min-w-0 items-center gap-3 rounded-lg px-2 text-left text-sm hover:bg-[var(--dcc-hover)] focus-visible:outline-2 focus-visible:outline-[var(--dcc-focus)] [content-visibility:auto]">
              <span className="w-12 shrink-0 truncate text-xs text-[var(--dcc-muted)]">{t('materials.' + item.kind)}</span>
              <span className="min-w-0 flex-1 truncate">{item.label}</span>
              <span className="min-w-0 max-w-[30%] truncate text-xs text-[var(--dcc-secondary)]">
                {scope.find((th) => th.id === item.threadId)?.title}
              </span>
            </button>
          ))}
        </div>
      )}
      {(kind === 'all' || kind === 'output') && <AgentDeliverableLibrary
        items={items}
        loading={loading}
        activeFacet={facet}
        onFacetChange={setFacet}
        onPreview={handleOpenPreview}
        onJumpToTurn={handleJumpToTurn}
        onRefresh={() => void loadLibrary()}
        onCreateSpace={() => {
          setRailView('home');
          openArtifactTab();
        }}
        systemSlot={systemSlot}
        labels={{ ...ZH_DELIVERABLE_LABELS, libraryTitle: t('materials.output') }}
        className="flex-1"
      />}
    </div>
  );
}
