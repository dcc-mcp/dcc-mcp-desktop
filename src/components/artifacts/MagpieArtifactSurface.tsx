import { useMountedLesson } from '../../lib/useFirstUseLessons';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { LayersIcon } from '@auroraview/icons/ui';
import {
  CheckCircle2,
  Database,
  ExternalLink,
  MessageSquarePlus,
  Plus,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import {
  listArtifactComments,
  listArtifactDataCollection,
  listGatewayReviews,
  listMagpieArtifacts,
  listMagpieArtifactVersions,
  postArtifactComment,
  postGatewayReviewComment,
  publishMagpieArtifact,
  readGatewayReview,
  subscribeArtifactWorkspaceEvents,
} from '../../api/artifactsClient';
import {
  detectPlatformCapabilities,
  resolveCueMeshOrigin,
} from '../../platform/platformAdapter';
import type {
  ArtifactViewerComment,
  GatewayReviewManifest,
  GatewayReviewSummary,
  MagpieArtifactSummary,
} from '../../types/artifacts';

interface MagpieArtifactSurfaceProps {
  initialArtifactId?: string;
  initialGatewayReviewId?: string;
  agentDisplayName?: string;
  captureFeedbackRecipient?: () => ((promptText: string) => void) | undefined;
  pendingSubmissions?: Map<string, Promise<ArtifactViewerComment>>;
  onOpenTopLevelUrl?: (url: string, title: string) => void;
  onOpenAssetUrl?: (url: string, title: string) => void;
}

type CommentStatus = 'open' | 'approved' | 'changes_requested';
type ArtifactView = {
  key: string;
  versions: MagpieArtifactSummary[];
  comments: ArtifactViewerComment[];
  dbDocs: Array<{ id: string; data: unknown; updated_at: string }>;
  manifest: GatewayReviewManifest | null;
};
const emptyView: ArtifactView = { key: '', versions: [], comments: [], dbDocs: [], manifest: null };
const emptyDraft = { key: '', revision: 0, text: '', status: 'open' as CommentStatus, notify: false };

const DEMO_DCC_PANEL_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>DCC 灯光与表情微调面板</title>
<style>
  :root { color-scheme: light dark; }
  body { margin: 0; padding: 16px; background: Canvas; color: CanvasText; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
  .card { background: color-mix(in srgb, CanvasText 5%, Canvas); border: 1px solid color-mix(in srgb, CanvasText 18%, Canvas); border-radius: 12px; padding: 14px; margin-bottom: 12px; }
  h3 { margin: 0 0 6px; font-size: 14px; }
  p { margin: 0 0 12px; font-size: 12px; }
  .row { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 10px; font-size: 12.5px; }
  input[type=range] { flex: 1; min-width: 0; }
  .val { font-family: ui-monospace, monospace; width: 46px; text-align: right; }
  button { background: CanvasText; color: Canvas; border: 0; border-radius: 999px; padding: 6px 14px; font-size: 12px; font-weight: 600; cursor: pointer; }
  .status { font-size: 11.5px; margin-left: 8px; }
</style>
</head>
<body>
  <div class="card">
    <h3>实时灯光 / Rig 参数微工具 (Magpie Runtime)</h3>
    <p>状态通过 <code>await claude.use("db")</code> 自动持久化并跨桌面端与手机端 HTTP 实时同步。</p>
    <div class="row"><span>Key Light Intensity</span><input id="key" type="range" min="0" max="500" value="180"><span class="val" id="key_v">1.80</span></div>
    <div class="row"><span>Rim Warmth (K)</span><input id="rim" type="range" min="2500" max="8500" value="4600"><span class="val" id="rim_v">4600</span></div>
    <div class="row"><span>Brow Up Blendshape</span><input id="brow" type="range" min="0" max="100" value="42"><span class="val" id="brow_v">0.42</span></div>
    <div>
      <button id="saveBtn">保存预设到 CueMesh DB</button>
      <span class="status" id="msg">就绪</span>
    </div>
  </div>
<script>
  (async function () {
    const k = document.getElementById("key"), r = document.getElementById("rim"), b = document.getElementById("brow");
    const kv = document.getElementById("key_v"), rv = document.getElementById("rim_v"), bv = document.getElementById("brow_v");
    const msg = document.getElementById("msg");
    function renderVals() {
      kv.textContent = (Number(k.value) / 100).toFixed(2);
      rv.textContent = r.value;
      bv.textContent = (Number(b.value) / 100).toFixed(2);
    }
    [k, r, b].forEach((el) => el.addEventListener("input", renderVals));
    const db = window.claude ? await window.claude.use("db") : null;
    if (db) {
      db.doc("rig/preset").onSnapshot(function (snap) {
        const d = snap && snap.value;
        if (d) {
          if (d.key !== undefined) k.value = d.key;
          if (d.rim !== undefined) r.value = d.rim;
          if (d.brow !== undefined) b.value = d.brow;
          renderVals();
          msg.textContent = "已同步预设";
        }
      });
    }
    document.getElementById("saveBtn").addEventListener("click", async function () {
      if (!db) return;
      await db.doc("rig/preset").set({ key: Number(k.value), rim: Number(r.value), brow: Number(b.value) });
      msg.textContent = "已写入 SQLite (" + new Date().toLocaleTimeString() + ")";
    });
  })();
</script>
</body>
</html>`;

export function MagpieArtifactSurface({
  initialArtifactId,
  initialGatewayReviewId,
  agentDisplayName = 'DCC Buddy',
  captureFeedbackRecipient,
  pendingSubmissions,
  onOpenTopLevelUrl,
  onOpenAssetUrl,
}: MagpieArtifactSurfaceProps) {
  const { t } = useTranslation();
  const [sourceTab, setSourceTab] = useState<'magpie' | 'gateway'>(
    initialGatewayReviewId ? 'gateway' : 'magpie',
  );
  useMountedLesson('magpie', sourceTab === 'magpie');
  const [artifacts, setArtifacts] = useState<MagpieArtifactSummary[]>([]);
  const [selectedArtifactId, setSelectedArtifactId] = useState<string>(initialArtifactId || '');
  const [selectedVersion, setSelectedVersion] = useState<number | null>(null);
  const [showDbDrawer, setShowDbDrawer] = useState(false);

  const [gatewayAvailable, setGatewayAvailable] = useState(false);
  const [gatewayReviews, setGatewayReviews] = useState<GatewayReviewSummary[]>([]);
  const [selectedReviewId, setSelectedReviewId] = useState<string>(initialGatewayReviewId || '');
  const [view, setView] = useState<ArtifactView>(emptyView);
  const [draft, setDraft] = useState(emptyDraft);
  const currentView = useRef<{ key: string } | null>(null);
  const catalogRequest = useRef(0);
  const commentReadRevision = useRef(0);
  const drawerReadRevision = useRef(0);
  const localSubmissions = useRef(new Map<string, Promise<ArtifactViewerComment>>());
  const submissions = pendingSubmissions ?? localSubmissions.current;
  const [commentRefresh, setCommentRefresh] = useState(0);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [catalogFailed, setCatalogFailed] = useState(false);
  const [publishingDemo, setPublishingDemo] = useState(false);

  const origin = useMemo(() => resolveCueMeshOrigin(), []);
  const caps = useMemo(() => detectPlatformCapabilities(), []);

  const refreshCatalogs = useCallback(async () => {
    const request = ++catalogRequest.current;
    setLoading(true);
    try {
      const [artList, gwResp] = await Promise.all([
        listMagpieArtifacts({ limit: 40 }).catch(() => null),
        listGatewayReviews({ limit: 30 }).catch(() => ({
          available: false,
          gateway_url: '',
          publications: [],
        })),
      ]);
      if (catalogRequest.current !== request) return;
      setCatalogFailed(!artList);
      if (artList) setArtifacts(artList);
      setGatewayAvailable(gwResp.available);
      setGatewayReviews(gwResp.publications || []);

      setSelectedArtifactId(id => id || artList?.[0]?.id || '');
      setSelectedReviewId(id => id || gwResp.publications?.[0]?.id || '');
    } finally {
      if (catalogRequest.current === request) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshCatalogs();
    const unsubscribe = subscribeArtifactWorkspaceEvents((evt) => {
      if (evt.kind === 'artifact_published' || evt.kind === 'artifact_open_requested') {
        void refreshCatalogs();
        if (evt.artifact_id) {
          setSourceTab('magpie');
          setSelectedArtifactId(evt.artifact_id);
          setSelectedVersion(evt.version ?? null);
        }
      } else if (
        evt.kind === 'artifact_comment_created' ||
        evt.kind === 'gateway_review_comment_created'
      ) {
        void refreshCatalogs();
      }
    });
    return () => {
      ++catalogRequest.current;
      unsubscribe();
    };
  }, [refreshCatalogs]);

  useEffect(() => {
    if (initialArtifactId) {
      setSourceTab('magpie');
      setSelectedArtifactId(initialArtifactId);
      setSelectedVersion(null);
    }
  }, [initialArtifactId]);

  useEffect(() => {
    if (initialGatewayReviewId) {
      setSourceTab('gateway');
      setSelectedReviewId(initialGatewayReviewId);
    }
  }, [initialGatewayReviewId]);

  const activeArtifact = useMemo(
    () => selectedArtifactId
      ? artifacts.find(artifact => artifact.id === selectedArtifactId) ?? null
      : artifacts[0] ?? null,
    [artifacts, selectedArtifactId],
  );
  const selectedReview = gatewayReviews.find(review => review.id === selectedReviewId);
  const artifactVersion = selectedVersion ?? activeArtifact?.version;
  const viewKey = sourceTab === 'magpie' && activeArtifact
    ? JSON.stringify(['artifact', activeArtifact.id, artifactVersion])
    : sourceTab === 'gateway' && selectedReview
      ? JSON.stringify(['gateway_review', selectedReview.id, selectedReview.version])
      : '';
  const { versions, comments, dbDocs, manifest: activeReviewManifest } =
    view.key === viewKey ? view : emptyView;
  const currentDraft = draft.key === viewKey ? draft : emptyDraft;
  const { text: commentText, status: commentStatus, notify: alsoNotifyAgent } = currentDraft;
  const updateDraft = (patch: Partial<Pick<typeof emptyDraft, 'text' | 'status' | 'notify'>>) =>
    setDraft(previous => ({
      ...(previous.key === viewKey ? previous : emptyDraft), ...patch,
      key: viewKey, revision: previous.revision + 1,
    }));

  useLayoutEffect(() => {
    const owner = { key: viewKey };
    currentView.current = owner;
    setSubmitError(null);
    return () => {
      if (currentView.current === owner) currentView.current = null;
    };
  }, [viewKey]);

  // The workspace owns outstanding writes, even while an artifact tab is unmounted.
  // On return, read the actual ledger again after that write settles; never
  // deliver its former view's opt-in callback or clear the new draft.
  useEffect(() => {
    const owner = currentView.current;
    const pending = submissions.get(viewKey);
    if (!owner || !pending) return;
    const settled = () => {
      if (currentView.current === owner) {
        ++commentReadRevision.current;
        setCommentRefresh(value => value + 1);
        void refreshCatalogs();
      }
    };
    void pending.then(settled, settled);
  }, [viewKey, submissions, refreshCatalogs]);

  useEffect(() => {
    const owner = currentView.current;
    if (!viewKey || !owner) return;
    let disposed = false;
    const current = () => !disposed && currentView.current === owner;
    const readRevision = commentReadRevision.current;
    const drawerRevision = drawerReadRevision.current;
    const update = (patch: Partial<Omit<ArtifactView, 'key'>>) => {
      if (current()) setView(previous => ({
        ...(previous.key === viewKey ? previous : emptyView), ...patch, key: viewKey,
      }));
    };
    update({ dbDocs: [] });
    if (sourceTab === 'magpie' && activeArtifact) {
      const id = activeArtifact.id;
      void listMagpieArtifactVersions(id)
        .then(values => update({ versions: values.filter(value => value.id === id) }))
        .catch(() => update({ versions: [] }));
      void listArtifactComments(id)
        .then(values => {
          if (commentReadRevision.current === readRevision) {
            update({ comments: values.filter(value => value.target_kind === 'artifact' && value.target_id === id) });
          }
        })
        .catch(() => {
          if (commentReadRevision.current === readRevision) update({ comments: [] });
        });
      if (showDbDrawer) {
        void Promise.all([
          listArtifactDataCollection(id, 'rig'),
          listArtifactDataCollection(id, 'default').catch(() => []),
        ]).then(([rigDocs, defaultDocs]) => {
          if (drawerReadRevision.current === drawerRevision) update({ dbDocs: [...rigDocs, ...defaultDocs] });
        }).catch(() => {
          if (drawerReadRevision.current === drawerRevision) update({ dbDocs: [] });
        });
      }
    } else if (sourceTab === 'gateway' && selectedReview) {
      void readGatewayReview(selectedReview.id, selectedReview.version)
        .then(manifest => {
          if (manifest.id !== selectedReview.id || manifest.version !== selectedReview.version) return;
          update({
            manifest,
            ...(commentReadRevision.current === readRevision && {
              comments: (manifest.comments || []).filter(value =>
                value.target_kind === 'gateway_review' && value.target_id === selectedReview.id),
            }),
          });
        })
        .catch(() => {
          update({ manifest: null });
          if (commentReadRevision.current === readRevision) update({ comments: [] });
        });
    }
    return () => { disposed = true; };
  }, [viewKey, sourceTab, activeArtifact, selectedReview, showDbDrawer, commentRefresh]);

  const handlePublishStarterPanel = async () => {
    const owner = currentView.current;
    setPublishingDemo(true);
    try {
      const created = await publishMagpieArtifact({
        title: 'DCC 灯光与表情微调面板',
        label: 'Initial interactive studio pad',
        description: 'Magpie-compatible interactive DCC parameter pad with SQLite db sync',
        html: DEMO_DCC_PANEL_HTML,
        capabilities: { db: {}, comments: {}, user: {} },
      });
      await refreshCatalogs();
      if (currentView.current !== owner) return;
      setSourceTab('magpie');
      setSelectedArtifactId(created.id);
      setSelectedVersion(created.version);
    } finally {
      setPublishingDemo(false);
    }
  };

  const handleSubmitComment = async () => {
    const trimmed = commentText.trim();
    const owner = currentView.current;
    if (!trimmed || !viewKey || !owner || submissions.has(viewKey)) return;
    const target = sourceTab === 'magpie' && activeArtifact && artifactVersion != null
      ? { kind: 'artifact', id: activeArtifact.id, version: artifactVersion, title: activeArtifact.title } as const
      : sourceTab === 'gateway' && activeReviewManifest
        ? { kind: 'gateway_review', id: activeReviewManifest.id,
          version: activeReviewManifest.version, title: activeReviewManifest.title } as const
        : null;
    if (!target) return;
    setSubmitError(null);
    const draftRevision = currentDraft.revision;
    const recipient = alsoNotifyAgent ? captureFeedbackRecipient?.() : undefined;
    const surface = caps.isMobileWeb ? 'mobile' : caps.isAuroraDock ? 'dcc' : 'desktop';
    const payload = { body: trimmed, version: target.version, status: commentStatus, surface };
    try {
      const pending = target.kind === 'artifact'
        ? postArtifactComment(target.id, payload)
        : postGatewayReviewComment(target.id, payload);
      submissions.set(viewKey, pending);
      const created = await pending;
      if (currentView.current !== owner) return;
      if (created.target_id !== target.id || created.target_kind !== target.kind ||
          created.version !== target.version) {
        setSubmitError(viewKey);
        return;
      }
      ++commentReadRevision.current;
      setView(previous => {
        const existing = previous.key === viewKey ? previous : { ...emptyView, key: viewKey };
        return { ...existing, comments: [...existing.comments.filter(comment => comment.id !== created.id), created] };
      });
      setDraft(previous => previous.key === viewKey && previous.revision === draftRevision
        ? { ...previous, text: '', revision: previous.revision + 1 } : previous);
      // The receipt is already visible. Refresh the catalog so a pre-submit
      // comment read cannot be the last snapshot of the ledger.
      void refreshCatalogs();
      if (recipient) {
        const label = target.kind === 'artifact' ? 'Artifact' : 'Gateway';
        const id = target.kind === 'artifact' ? target.id : 'review:' + target.id;
        recipient(`[${label} 评审反馈 · ${target.title} (${id} v${target.version}) · 状态:${commentStatus}] ${trimmed}`);
      }
    } catch {
      if (currentView.current === owner) setSubmitError(viewKey);
    } finally {
      submissions.delete(viewKey);
    }
  };

  const iframeSrc = activeArtifact
    ? `${origin}/a/${encodeURIComponent(activeArtifact.id)}/v/${artifactVersion}/?embed=1`
    : '';

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-[var(--dcc-pane)] text-[var(--dcc-text)]">
      {/* Top Sub-Toolbar: Mode Switcher (Interactive Artifact App vs Gateway Production Review Ledger) */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--dcc-divider)] bg-[var(--dcc-sidebar)] px-3 py-2">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setSourceTab('magpie')}
            className={`inline-flex h-[28px] items-center gap-1.5 rounded-lg px-2.5 text-[11.5px] font-medium transition-colors ${
              sourceTab === 'magpie'
                ? 'bg-[var(--dcc-active)] text-[var(--dcc-text)]'
                : 'text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]'
            }`}
          >
            <Sparkles size={12} />
            <span>交互微应用 ({artifacts.length})</span>
          </button>
          <button
            type="button"
            onClick={() => setSourceTab('gateway')}
            className={`inline-flex h-[28px] items-center gap-1.5 rounded-lg px-2.5 text-[11.5px] font-medium transition-colors ${
              sourceTab === 'gateway'
                ? 'bg-[var(--dcc-active)] text-[var(--dcc-text)]'
                : 'text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]'
            }`}
          >
            <ShieldCheck size={12} />
            <span>Gateway 评审台账 ({gatewayReviews.length})</span>
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          {sourceTab === 'magpie' && (
            <button
              type="button"
              disabled={publishingDemo}
              onClick={() => void handlePublishStarterPanel()}
              className="inline-flex h-[27px] items-center gap-1 rounded-lg border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 text-[11px] text-[var(--dcc-text)] hover:border-[var(--dcc-border-strong)] disabled:opacity-50"
            >
              <Plus size={11} />
              <span>新建示例微面板</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => void refreshCatalogs()}
            className="inline-flex h-[27px] w-[27px] items-center justify-center rounded-lg border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
            title="刷新列表"
          >
            <RefreshCw size={12} className={loading ? 'animate-spin' : ''} />
          </button>
        </div>
      </div>

      {/* Selector & Version Bar */}
      {sourceTab === 'magpie' ? (
        !activeArtifact && (loading || catalogFailed) ? (
          <div role="status" className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 overflow-auto bg-[var(--dcc-canvas)] p-4 text-center text-sm text-[var(--dcc-secondary)]">
            {t(loading ? 'spacesStatus.loading' : 'spacesStatus.failed')}
            {!loading && <button type="button" onClick={() => void refreshCatalogs()}
              className="shrink-0 whitespace-nowrap rounded-lg border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] px-3 py-1.5 text-[var(--dcc-text)] hover:bg-[var(--dcc-hover)]">{t('spacesStatus.retry')}</button>}
          </div>
        ) : !activeArtifact && selectedArtifactId ? (
          <div role="status" data-testid="artifact-unavailable"
            className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 overflow-auto bg-[var(--dcc-canvas)] p-4 text-center text-sm text-[var(--dcc-secondary)]">
            所选 Artifact 不可用
            <select value={selectedArtifactId} onChange={e => {
              setSelectedArtifactId(e.target.value);
              setSelectedVersion(null);
            }} className="h-[27px] max-w-[220px] truncate rounded-md border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2">
              <option value={selectedArtifactId}>{selectedArtifactId}</option>
              {artifacts.map(artifact => <option key={artifact.id} value={artifact.id}>{artifact.title}</option>)}
            </select>
            <button type="button" onClick={() => void refreshCatalogs()}
              className="shrink-0 whitespace-nowrap rounded-lg border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] px-3 py-1.5 text-[var(--dcc-text)]">{t('spacesStatus.retry')}</button>
          </div>
        ) : activeArtifact ? (
          <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] px-3 py-1.5 text-[11.5px]">
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
              <select
                value={activeArtifact.id}
                onChange={(e) => {
                  setSelectedArtifactId(e.target.value);
                  setSelectedVersion(null);
                }}
                className="h-[27px] min-w-[130px] max-w-[200px] flex-1 truncate rounded-md border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 text-[11.5px] text-[var(--dcc-text)]"
              >
                {artifacts.map((art) => (
                  <option key={art.id} value={art.id}>
                    {art.title} (v{art.head_version})
                  </option>
                ))}
              </select>

              <select
                value={artifactVersion}
                onChange={(e) => setSelectedVersion(Number(e.target.value))}
                className="h-[27px] max-w-[140px] truncate rounded-md border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 font-mono-tabular text-[11px] text-[var(--dcc-secondary)]"
              >
                {artifactVersion != null && !versions.some(value => value.version === artifactVersion) &&
                  artifactVersion !== activeArtifact.version && <option value={artifactVersion}>v{artifactVersion}</option>}
                {(versions.length > 0 ? versions : [activeArtifact]).map((v) => (
                  <option key={v.version} value={v.version}>
                    v{v.version}
                    {v.version === activeArtifact.head_version ? ' · 最新' : ''}
                    {v.label ? ` (${v.label})` : ''}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  ++drawerReadRevision.current;
                  setView(previous => previous.key === viewKey ? { ...previous, dbDocs: [] } : previous);
                  setShowDbDrawer(v => !v);
                }}
                className={`inline-flex h-[26px] items-center gap-1 rounded-md border px-2 text-[11px] ${
                  showDbDrawer
                    ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] text-[var(--dcc-text)]'
                    : 'border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-[var(--dcc-muted)]'
                }`}
              >
                <Database size={11} />
                <span>DB</span>
              </button>
              <button
                type="button"
                onClick={() =>
                  onOpenTopLevelUrl?.(
                    `${origin}/a/${encodeURIComponent(activeArtifact.id)}/`,
                    activeArtifact.title,
                  )
                }
                className="inline-flex h-[26px] items-center gap-1 rounded-md border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 text-[11px] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
              >
                <ExternalLink size={11} />
                <span>内嵌独立页</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
            <LayersIcon decorative size={26} className="text-[var(--dcc-muted)]" />
            <div className="space-y-1">
              <div className="text-[13px] font-medium text-[var(--dcc-text)]">
                暂无交互式 Artifact 微应用
              </div>
              <p className="max-w-[340px] text-[11.5px] text-[var(--dcc-muted)]">
                本地任意 Agent（Codex / Claude Code / {agentDisplayName}）调用 CueMesh{' '}
                <code>publish_artifact</code> 后会自动在此呈现，并同步支持手机端 HTTP 访问。
              </p>
            </div>
            <button
              type="button"
              disabled={publishingDemo}
              onClick={() => void handlePublishStarterPanel()}
              className="inline-flex h-[32px] items-center gap-1.5 rounded-full bg-[var(--dcc-ink-btn)] px-4 text-[12px] font-medium text-[var(--dcc-ink-btn-fg)] hover:opacity-90"
            >
              <Sparkles size={13} />
              <span>生成示例 DCC 交互调参微面板</span>
            </button>
          </div>
        )
      ) : null}

      {/* Main Content Stage */}
      {sourceTab === 'magpie' && activeArtifact && (
        <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
          <iframe
            key={iframeSrc}
            src={iframeSrc}
            title={activeArtifact.title}
            className="min-h-0 w-full flex-1 border-0 bg-[var(--dcc-canvas)] [color-scheme:inherit]"
          />
          {showDbDrawer && (
            <div className="max-h-[160px] overflow-y-auto border-t border-[var(--dcc-divider)] bg-[var(--dcc-sidebar)] p-2.5 font-mono-tabular text-[11px]">
              <div className="mb-1 text-[10.5px] font-semibold text-[var(--dcc-muted)]">
                SQLite 持久化状态 (<code>cuemesh.use(&quot;db&quot;)</code>)
              </div>
              {dbDocs.length === 0 ? (
                <div className="text-[var(--dcc-muted)]">暂无写入文档（在上方微面板点击保存即可实时观察）</div>
              ) : (
                dbDocs.map((d) => (
                  <div
                    key={`${d.id}-${d.updated_at}`}
                    className="mb-1 rounded border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 py-1"
                  >
                    <span className="text-[var(--dcc-secondary)]">{d.id}: </span>
                    <span>{JSON.stringify(d.data)}</span>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      )}

      {/* Gateway `#3069` Immutable Production Review View (Zero `frame-ancestors` iframe trap!) */}
      {sourceTab === 'gateway' && (
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-3">
          {!gatewayAvailable || gatewayReviews.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
              <ShieldCheck size={24} className="text-[var(--dcc-muted)]" />
              <div className="text-[13px] font-medium text-[var(--dcc-text)]">
                当前无 Gateway 生产签收评审页
              </div>
              <p className="max-w-[360px] text-[11.5px] text-[var(--dcc-muted)]">
                对齐 <code>dcc-mcp-core#3069</code>：当 DCC 工具调用{' '}
                <code>artefact_publication__publish</code> 发布不可变 <code>FileRef</code>{' '}
                评审台账（<code>/reviews/</code>）后，CueMesh 会单端口安全代理其附件并在此支持手机端查看与外挂批注，不双写存储。
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <select
                  value={selectedReviewId}
                  onChange={(e) => setSelectedReviewId(e.target.value)}
                  className="h-[30px] min-w-[200px] flex-1 rounded-lg border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 text-[12px]"
                >
                  {gatewayReviews.map((rev) => (
                    <option key={`${rev.id}-${rev.version}`} value={rev.id}>
                      {rev.title} · v{rev.version}
                      {rev.project_id ? ` [${rev.project_id}]` : ''}
                    </option>
                  ))}
                </select>
                {activeReviewManifest?.version_url && (
                  <button
                    type="button"
                    onClick={() => {
                      if (activeReviewManifest.version_url) {
                        onOpenTopLevelUrl?.(
                          activeReviewManifest.version_url,
                          activeReviewManifest.title,
                        );
                      }
                    }}
                    className="inline-flex h-[30px] items-center gap-1 rounded-lg border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 text-[11.5px] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
                  >
                    <ExternalLink size={12} />
                    <span>顶层打开 /reviews/</span>
                  </button>
                )}
              </div>

              {activeReviewManifest && (
                <div className="grid gap-3 sm:grid-cols-2">
                  {Object.entries(activeReviewManifest.files || {})
                    .filter(([name]) => name !== 'index.html')
                    .map(([name, file]) => {
                      const fileUrl = `${origin}${
                        file.proxy_url ||
                        `/api/v1/gateway/reviews/${activeReviewManifest.id}/${activeReviewManifest.version}/files/${name}`
                      }`;
                      const isPresentation = /\.(?:pptx?|potx|odp)$/i.test(name) || /presentation/i.test(file.mime);
                      return (
                        <div
                          key={name}
                          className="overflow-hidden rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)]"
                        >
                          {file.mime.startsWith('image/') ? (
                            <img
                              src={fileUrl}
                              alt={name}
                              loading="lazy"
                              className="max-h-[220px] w-full bg-[var(--dcc-viewport-bg)] object-contain"
                            />
                          ) : file.mime.startsWith('video/') ? (
                            <video
                              src={fileUrl}
                              controls
                              preload="metadata"
                              className="max-h-[220px] w-full bg-[var(--dcc-viewport-bg)]"
                            />
                          ) : isPresentation ? (
                            <button
                              type="button"
                              onClick={() => onOpenAssetUrl?.(fileUrl, name)}
                              className="flex min-h-[160px] w-full flex-col items-center justify-center gap-2 bg-[var(--dcc-viewport-panel)] text-[var(--dcc-text)] hover:bg-[var(--dcc-active)]"
                            >
                              <span className="grid h-12 w-12 place-items-center rounded-xl border border-[var(--dcc-focus-border)]/40 bg-[var(--dcc-focus-border)]/15 text-xl text-[var(--dcc-link)]">▣</span>
                              <span className="text-[12px] font-medium">打开 PPTX 演示与编辑</span>
                            </button>
                          ) : null}
                          <div className="flex items-center justify-between px-3 py-2 text-[11.5px]">
                            <span className="truncate font-medium">{name}</span>
                            <button
                              type="button"
                              onClick={() => onOpenTopLevelUrl?.(fileUrl, name)}
                              className="font-mono-tabular text-[11px] text-[var(--dcc-secondary)] underline"
                            >
                              {(file.size_bytes / 1024).toFixed(1)} KB
                            </button>
                          </div>
                        </div>
                      );
                    })}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Unified Viewer Comment & Mobile Sign-Off Bar */}
      {((sourceTab === 'magpie' && activeArtifact) ||
        (sourceTab === 'gateway' && activeReviewManifest)) && (
        <div className="border-t border-[var(--dcc-divider)] bg-[var(--dcc-sidebar)] p-2.5">
          {comments.length > 0 && (
            <div className="mb-2 max-h-[96px] space-y-1 overflow-y-auto pr-1">
              {comments.slice(-4).map((c) => (
                <div
                  key={c.id}
                  className="flex items-start justify-between gap-2 rounded-lg border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 py-1.5 text-[11.5px]"
                >
                  <div className="min-w-0 flex-1">
                    <span className="font-medium text-[var(--dcc-text)]">{c.author}</span>
                    <span className="mx-1.5 text-[10.5px] text-[var(--dcc-muted)]">
                      [{c.surface} · v{c.version || 1}]
                    </span>
                    <span className="text-[var(--dcc-secondary)]">{c.body}</span>
                  </div>
                  {c.status === 'approved' && (
                    <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-400">
                      <CheckCircle2 size={10} />
                      已批准
                    </span>
                  )}
                </div>
              ))}
            </div>
          )}

          {submitError === viewKey && <p role="status" className="mb-1 text-[11px] text-[var(--dcc-secondary)]">
            无法确认批注回执，请刷新查看结果后再提交。
          </p>}
          <div className="flex flex-wrap items-center gap-1.5">
            <select
              value={commentStatus}
              onChange={e => updateDraft({ status: e.target.value as CommentStatus })}
              className="h-[31px] rounded-lg border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 text-[11.5px]"
            >
              <option value="open">批注建议</option>
              <option value="approved">批准签收</option>
              <option value="changes_requested">请求修改</option>
            </select>
            <input
              type="text"
              value={commentText}
              onChange={e => updateDraft({ text: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void handleSubmitComment();
                }
              }}
              placeholder={`添加评审意见或调参反馈（可直推 ${agentDisplayName}）...`}
              className="h-[31px] min-w-[160px] flex-1 rounded-lg border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 text-[12px]"
            />
            <label className="inline-flex items-center gap-1 text-[11px] text-[var(--dcc-muted)] select-none">
              <input
                type="checkbox"
                checked={alsoNotifyAgent}
                onChange={e => updateDraft({ notify: e.target.checked })}
              />
              <span>回流主脑</span>
            </label>
            <button
              type="button"
              onClick={() => void handleSubmitComment()}
              className="inline-flex h-[31px] items-center gap-1 rounded-lg bg-[var(--dcc-ink-btn)] px-3 text-[11.5px] font-medium text-[var(--dcc-ink-btn-fg)] hover:opacity-90"
            >
              <MessageSquarePlus size={12} />
              <span>提交</span>
              <Send size={11} />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
