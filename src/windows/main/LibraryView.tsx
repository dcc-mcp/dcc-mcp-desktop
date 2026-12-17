/**
 * Thin CueMesh + Zustand host adapter over `@auroraview/agent-ui/deliverables`.
 *
 * Aggregates CueMesh indexed outputs, Magpie Spaces artifacts, and live
 * in-memory thread media into `AgentDeliverableLibrary`, while projecting
 * DCC Buddy's live DCC scene outliner and workspace files into `systemSlot`.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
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
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';

const ZH_DELIVERABLE_LABELS: Partial<AgentDeliverableLabels> = {
  libraryTitle: '资源库 (Library)',
  searchPlaceholder: '搜索视频、图片、Space 或工单号…',
  filesSection: '文件与资产',
  mediaSection: '媒体产物',
  facetAll: '全部产物',
  facetSpace: 'Spaces',
  facetDocument: '文档',
  facetModel3d: '3D / DCC',
  facetImage: '图片',
  facetVideo: '视频',
  facetAudio: '音频',
  facetSystem: '系统与 DCC 场景',
  allIssues: '全部工单',
  sortRecent: '最新',
  sortName: '名称',
  selectAction: '选择',
  cancelSelectAction: '取消选择',
  refreshAction: '刷新',
  createSpaceAction: '新建 Space',
  previewAction: '预览',
  jumpToTurnAction: '定位对话',
  emptyTitle: '暂无匹配的资源产物',
  emptyHint: 'Agent 生成的 StageCut 视频、DCC 截帧、3D 模型与交互 Space 会自动归档到这里。',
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
    previewUrl,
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
    threads,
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

  const [facet, setFacet] = useState<AgentDeliverableFacet>('all');
  const [loading, setLoading] = useState(false);
  const [serverOutputs, setServerOutputs] = useState<OutputAssetRecord[]>([]);

  const loadLibrary = useCallback(async () => {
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
      setServerOutputs(libRes.items || []);
    } finally {
      setLoading(false);
    }
  }, [refreshSpacesArtifacts]);

  useEffect(() => {
    void loadLibrary();
  }, [loadLibrary]);

  const items = useMemo<AgentDeliverableItem[]>(() => {
    const map = new Map<string, OutputAssetRecord>();

    for (const item of serverOutputs) {
      map.set(`${item.session_id || ''}::${item.path}`, item);
    }

    for (const sp of spacesArtifacts) {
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

    for (const th of threads) {
      th.turns.forEach((turn, idx) => {
        const text = `${turn.replyMarkdown || ''} ${turn.userText || ''}`;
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
          const resolvedMedia = resolvePreviewableMediaUrl(raw);
          const previewUrl =
            typeof resolvedMedia === 'string'
              ? resolvedMedia
              : resolvedMedia?.url || raw;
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

    return Array.from(map.values()).map(toAgentDeliverableItem);
  }, [serverOutputs, spacesArtifacts, threads]);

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
            <span>在线 DCC 场景大纲（dcc:// 一键跳转高亮选中）</span>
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
                  引用到对话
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
      className="flex min-h-0 min-w-0 flex-1 overflow-hidden bg-[var(--dcc-canvas)]"
    >
      <AgentDeliverableLibrary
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
        labels={ZH_DELIVERABLE_LABELS}
        className="flex-1"
      />
    </div>
  );
}
