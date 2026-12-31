/**
 * Thin CueMesh + Zustand host adapter over `@auroraview/agent-ui/deliverables`.
 *
 * Aggregates CueMesh indexed outputs, Magpie Spaces artifacts, and live
 * in-memory thread media into `AgentDeliverableLibrary`, while projecting
 * DCC Buddy's live DCC scene outliner and workspace files into `systemSlot`.
 */

import { useMemo, useState } from 'react';
import { LayersIcon } from '@auroraview/icons/ui';
import { Crosshair, FileCode2 } from 'lucide-react';
import {
  AgentDeliverableLibrary,
  type AgentDeliverableFacet,
  type AgentDeliverableItem,
  type AgentDeliverableLabels,
} from '@auroraview/agent-ui/deliverables';
import { DccBrandLogo } from '../../components/DccBrandLogo';
import { ResourceSpace, type OpenResource } from '../../components/resources/ResourceSpace';
import { libraryKinds } from '../../lib/assistantActions';
import { useTranslation } from 'react-i18next';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import { useLibrarySearch } from './library/useLibrarySearch';
import type { LibraryEntry } from './library/projection';

const ZH_DELIVERABLE_LABELS: Partial<AgentDeliverableLabels> = {
  libraryTitle: '资源库',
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
};

function toAgentDeliverableItem({ record, timestamp, location, thread, locator }: LibraryEntry): AgentDeliverableItem {
  // Only already-published raster bytes can be displayed without a fresh service grant.
  const previewUrl = !locator && location.type === 'picture' ? location.read() : null;
  return {
    id: record.id,
    kind: record.kind,
    title: record.title,
    path: record.path,
    previewUrl,
    createdAt: timestamp,
    sizeBytes: record.size_bytes ?? null,
    durationMs: record.duration_ms ?? null,
    sessionId: thread?.cuemeshSessionId ?? null,
    parentSessionId: record.parent_session_id ?? null,
    messageId: record.message_id ?? null,
    turnIndex: record.turn_index ?? null,
    agentId: record.agent_id ?? null,
    issueKey: record.issue_key ?? null,
    metadata: record.metadata,
  };
}

export function LibraryView() {
  const host = useWorkbenchStore();
  const {
    instances, workspaceFiles, sceneOutlinerDcc, sceneOutlinerObjects,
    setRailView, openArtifactTab, attachWorkspaceFile,
    refreshSceneOutliner, triggerDccDeepLink,
  } = host;
  const { t } = useTranslation();
  const {
    query, kind, project, projects, scope, text, local, ready, searchState, rows, filtered, loading,
    setKind, searchLocal, jumpToMessage, loadLibrary, openItem, changeProject, changeQuery,
    outputsOnly, canSearch, partial, truncated,
  } = useLibrarySearch(host, t('materials.notLoaded'), t('materials.previewUnavailable'));
  const [facet, setFacet] = useState<AgentDeliverableFacet>('all');
  const items = useMemo(() => filtered.map(toAgentDeliverableItem), [filtered]);
  // The Files section can resolve legacy resources directly. Keep scoped locators on the checked opener.
  const resources = useMemo(() => items.filter((_, index) => !filtered[index].locator), [items, filtered]);
  const status = !ready ? 'offline' : searchState === 'searching' ? 'searching' : loading ? 'loading'
    : partial ? 'partial' : truncated ? 'truncated'
    : searchState === 'done' ? 'searched' : 'ready';

  const systemSlot = (open: OpenResource) => (
    <div className="space-y-5">
      <section className="space-y-3 rounded-[15px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-[13px] font-semibold text-[var(--dcc-text)]">
            <LayersIcon decorative size={15} className="text-[var(--dcc-secondary)]" />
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

      {local && <section className="space-y-2">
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
                  onClick={() => open(f)}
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
      </section>}
    </div>
  );

  return (
    <ResourceSpace key={JSON.stringify([host.liveRosterRevision, host.leadAgentId])} connectionRevision={host.liveRosterRevision}
      ready={ready} local={local} items={resources} onOpenArtifact={(item) => void openItem(item, 'preview')}>
      {(open) => <>
      <div className="shrink-0 space-y-2 px-4 pt-3">
        <h1 className="text-base font-semibold text-[var(--dcc-text)]">{t('materials.title')}</h1>
        <form className="flex min-w-0 flex-wrap items-center gap-2 text-[13px]" onSubmit={(event) => {
          event.preventDefault();
          void searchLocal();
        }}>
          <input type="search" aria-label={t('materials.search')} placeholder={t('materials.search')} value={query}
            className="h-9 min-w-0 flex-[1_1_14rem] rounded-lg bg-[var(--dcc-card)] px-3 [@media(pointer:coarse)]:min-h-11"
            onChange={(event) => changeQuery(event.currentTarget.value)} />
          <select value={kind} aria-label={t('materials.type')} className="h-9 min-w-0 max-w-full truncate rounded-lg bg-[var(--dcc-card)] px-2 [@media(pointer:coarse)]:min-h-11"
            onChange={(event) => { setKind(event.currentTarget.value); setFacet('all'); }}>
            {['all','sent','text','link','file','image','output'].map((key) =>
              <option key={key} value={key}>{t('materials.' + key)}</option>)}
            <optgroup label={t('materials.output')}>
              {libraryKinds.map((key) =>
                <option key={key} value={'output:' + key}>{t('materials.generated.' + key)}</option>)}
            </optgroup>
          </select>
          <select value={project} aria-label={t('materials.project')} className="h-9 min-w-0 max-w-48 truncate rounded-lg bg-[var(--dcc-card)] px-2 [@media(pointer:coarse)]:min-h-11"
            onChange={(event) => changeProject(event.currentTarget.value)}>
            <option value="">{t('materials.allProjects')}</option>
            {projects.map((key) => <option value={key} key={key}>{key}</option>)}
          </select>
          {local && <button type="submit" disabled={!canSearch || searchState === 'searching'}
            className="h-9 shrink-0 whitespace-nowrap rounded-lg bg-[var(--dcc-active)] px-3 disabled:opacity-50 [@media(pointer:coarse)]:min-h-11">
            {t('materials.local')}
          </button>}
        </form>
        <p className="pb-2 text-xs text-[var(--dcc-secondary)]" role="status">
          {t('materials.' + status)}
          {status === 'partial' && truncated && ' ' + t('materials.truncated')}
        </p>
      </div>
      {!outputsOnly && (kind !== 'all' || text) && (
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
      {(kind === 'all' || outputsOnly) && <AgentDeliverableLibrary
        items={items}
        loading={loading}
        activeFacet={facet}
        onFacetChange={(next) => {
          if (kind.startsWith('output:')) setKind('output');
          setFacet(next);
        }}
        onPreview={(item) => void openItem(item, 'preview')}
        onJumpToTurn={(item) => void openItem(item, 'origin')}
        onRefresh={() => void loadLibrary()}
        onCreateSpace={() => {
          setRailView('home');
          openArtifactTab();
        }}
        systemSlot={systemSlot(open)}
        labels={{ ...ZH_DELIVERABLE_LABELS, libraryTitle: t('materials.output'),
          emptyHint: t('materials.outputHint'), searchPlaceholder: t('materials.outputSearch') }}
        className="flex-1"
      />}
      </>}
    </ResourceSpace>
  );
}
