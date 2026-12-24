/**
 * Thin CueMesh + Zustand host adapter over `@auroraview/agent-ui/work-tracker`.
 *
 * Bridges CueMesh's unified `/api/v1/issues`, `/api/v1/issues/prs`,
 * `/api/v1/trackers`, and `/api/v1/inbox/needs-you` endpoints to the canonical
 * `WorkItemsWorkspace` component while keeping zero duplicated table/board/drawer UI.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  WorkItemsWorkspace,
  type CreateWorkItemDraft,
  type LinkPrDraft,
  type WorkExternalItem,
  type WorkItem as AgentWorkItem,
  type WorkItemArtifactLink,
  type WorkItemPendingApproval,
  type WorkItemPrRow,
  type WorkItemSessionBinding,
  type WorkItemStatus,
  type WorkNeedsYouItem,
  type WorkProjectSummary,
  type WorkSyncPreview,
  type WorkTrackerLabels,
  type WorkTrackerSource,
  type WorkTrackerTab,
} from '@auroraview/agent-ui/work-tracker';
import {
  commentOnIssue,
  createIssue,
  decidePolicyApproval,
  dispatchIssueAgent,
  dispatchTrackerItem,
  getIssue,
  getNeedsYouInbox,
  importExternalIssue,
  linkPrToIssue,
  listIssuePrs,
  listIssues,
  listTrackerItems,
  listWorkTrackers,
  patchIssue,
  syncIssue,
  transitionTrackerItem,
  unlinkPrFromIssue,
  type IssueProjectSummary,
  type IssuePrRow,
  type IssueRecord,
  type NeedsYouInboxResponse,
  type WorkItem as ExternalTrackerItem,
  type WorkTrackerSummary,
} from '../../api/cuemeshNextClient';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import { useGuidanceStore } from '../../stores/useGuidanceStore';
import { CollaborationSidebar } from './collaboration/CollaborationSidebar';
import { projectCounts, scopeItems, scopeRelations } from './collaboration/scope';
import { useNavigationLabels } from './navigationLabels';
import './collaboration/workspace.css';

const ZH_WORK_TRACKER_LABELS: Partial<WorkTrackerLabels> = {
  workspaceTitle: '工单',
  allProjects: '全部项目',
  openMetric: '待办',
  inProgressMetric: '进行中',
  externalPendingMetric: '待纳管',
  refresh: '刷新',
  sourcesAction: '桥接',
  newItem: '新建',
  tabList: '工单',
  tabPrs: 'PR',
  tabProjects: '项目',
  tabBoard: '看板',
  tabNeedsYou: '待审',
  filters: '筛选',
  clearFilters: '重置',
  searchPlaceholder: 'is:open type:task…',
  statusTodo: '待办',
  statusInProgress: '进行中',
  statusInReview: '评审中',
  statusBlocked: '阻塞',
  statusDone: '已完成',
  statusCancelled: '已取消',
  emptyListTitle: '暂无工单',
  emptyListHint: '新建工单或从外部工作平台纳管。',
  emptyPrsTitle: '暂无 PR',
  emptyPrsHint: '在工单详情中关联 PR 后汇总于此。',
  emptyNeedsYouTitle: '暂无待审',
  emptyNeedsYouHint: 'PolicyGuard 拦截或人工确认项会在此提醒。',
  projectsHeading: '项目',
  projectsHint: '点击项目按范围筛选工单与 PR。',
  bridgesHeading: '外部数据源',
  externalHeading: '待纳管',
  importAction: '纳管',
  importing: '纳管中…',
  dispatchAction: '派发',
  approveAndExecute: '批准',
  reject: '拒绝',
  drawerStatus: '状态',
  drawerKind: '类型',
  drawerPriority: '优先级',
  drawerAssignee: '负责人',
  drawerTags: '标签',
  subtasksHeading: '子任务',
  addSubtask: '添加',
  subtaskPlaceholder: '子任务标题…',
  createAction: '创建',
  cancelAction: '取消',
  sessionsHeading: '会话',
  dispatchSubagent: '派发',
  prsHeading: 'PR',
  linkPr: '关联 PR',
  artifactsHeading: '产物',
  locateConversation: '定位',
  externalSyncHeading: '外部同步',
  syncStatusPlaceholder: '远端状态 (如 In Review)',
  previewDryRun: '预览',
  executeSync: '写回',
  commentsHeading: '评论',
  commentPlaceholder: '输入评论…',
  sendComment: '发送',
  syncCommentToExternal: '同步到外部',
  newModalTitle: '新建工单',
  titlePlaceholder: '标题',
  descriptionPlaceholder: '描述或验收标准…',
  projectPlaceholder: '项目 (可选)',
  dccAppPlaceholder: 'DCC (如 maya / blender)',
  prUrlPlaceholder: 'PR URL (可选)',
};

function toAgentWorkStatus(raw: string): WorkItemStatus {
  const normalized = (raw || '').toLowerCase();
  if (normalized === 'not_started' || normalized === 'todo' || normalized === 'backlog') {
    return 'todo';
  }
  if (normalized === 'in_progress' || normalized === 'doing' || normalized === 'active') {
    return 'in_progress';
  }
  if (normalized === 'review' || normalized === 'in_review') {
    return 'in_review';
  }
  if (normalized === 'blocked') {
    return 'blocked';
  }
  if (normalized === 'done' || normalized === 'completed' || normalized === 'closed') {
    return 'done';
  }
  if (normalized === 'cancelled' || normalized === 'canceled') {
    return 'cancelled';
  }
  return 'todo';
}

function mapIssueToAgentWorkItem(
  issue: IssueRecord,
  subtaskCountMap: Map<string, number>,
): AgentWorkItem {
  const project =
    (typeof issue.metadata?.project === 'string' && issue.metadata.project) ||
    issue.folder?.project ||
    null;
  return {
    id: issue.id,
    key: issue.key,
    title: issue.title,
    description: issue.description,
    kind: issue.kind || 'issue',
    rawType: issue.raw_type ?? null,
    parentId: issue.parent_id ?? null,
    parentKey: issue.parent_key ?? null,
    subtaskCount: issue.subtask_count ?? subtaskCountMap.get(issue.id) ?? 0,
    status: toAgentWorkStatus(issue.status_state || issue.raw_status),
    priority: (issue.priority as AgentWorkItem['priority']) || 'medium',
    assignee: issue.assignee ?? null,
    project,
    dccApp: issue.dcc_app ?? null,
    labels: issue.labels || [],
    externalBindings: (issue.external_bindings || []).map((b) => ({
      trackerId: b.tracker_id,
      driver: b.driver || b.tracker_id,
      externalId: b.external_id,
      externalKey: b.external_key ?? null,
      url: b.url ?? null,
      syncDirection: b.sync_direction,
      syncState: b.sync_state,
      remoteStatus: b.remote_status ?? null,
      lastSyncedAt: b.last_synced_at ?? null,
    })),
    boundSessions: (issue.bound_sessions || []).map((s) => ({
      sessionId: s.session_id,
      parentSessionId: s.parent_session_id ?? null,
      agentId: s.agent_id,
      label: s.label ?? null,
      role: s.role ?? null,
      relation: s.relation,
      state: s.state,
    })),
    linkedPrs: (issue.linked_prs || []).map((p) => ({
      id: p.id,
      repo: p.repo,
      number: p.number,
      title: p.title,
      url: p.url,
      branch: p.branch ?? null,
      status: p.status,
      ciStatus: p.ci_status,
      linkedAt: p.linked_at,
    })),
    linkedArtifacts: (issue.linked_artifacts || []).map((a) => ({
      outputId: a.output_id,
      kind: a.kind,
      title: a.title,
      path: a.path,
      previewUrl: a.preview_url ?? null,
      sessionId: a.session_id ?? null,
      messageId: a.message_id ?? null,
    })),
    comments: (issue.comments || []).map((c) => ({
      id: c.id,
      author: c.author,
      body: c.body,
      createdAt: c.created_at,
    })),
    updatedAt: issue.updated_at,
  };
}

export function WorkTrackersAndInboxView({ collaboration = false }: { collaboration?: boolean } = {}) {
  const nav = useNavigationLabels();
  const [source, setSource] = useState('all');
  const [loadError, setLoadError] = useState(false);
  const request = useRef(0);
  const {
    cuemeshAgents,
    activeThreadId,
    threads,
    openSessionTab,
    openFileInRightPane,
    openBrowserTab,
    selectThread,
    setRailView,
    setCustomizeSection,
    refreshNeedsYouCount,
    showToast,
  } = useWorkbenchStore();

  const [activeTab, setActiveTab] = useState<WorkTrackerTab>(collaboration ? 'board' : 'list');
  const [searchQuery, setSearchQuery] = useState('');
  const [projectFilter, setProjectFilter] = useState('all');
  const [loading, setLoading] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const [sources, setSources] = useState<WorkTrackerSummary[]>([]);
  const [projects, setProjects] = useState<IssueProjectSummary[]>([]);
  const [issues, setIssues] = useState<IssueRecord[]>([]);
  const [prRows, setPrRows] = useState<IssuePrRow[]>([]);
  const [externalItems, setExternalItems] = useState<ExternalTrackerItem[]>([]);
  const [inbox, setInbox] = useState<NeedsYouInboxResponse | null>(null);

  const [selectedIssueId, setSelectedIssueId] = useState<string | null>(null);
  const [selectedSubtasks, setSelectedSubtasks] = useState<IssueRecord[]>([]);
  const [selectedApprovals, setSelectedApprovals] = useState<
    Array<{ id: string; status: string; summary: string; created_at: string }>
  >([]);

  const [syncPreview, setSyncPreview] = useState<WorkSyncPreview | null>(null);
  const [pendingReplay, setPendingReplay] = useState<
    Record<string, { issueId?: string; trackerId: string; externalId: string; status: string }>
  >({});

  const activeThread = useMemo(
    () => threads.find((t) => t.id === activeThreadId) ?? null,
    [threads, activeThreadId],
  );

  const defaultChatAgentId = useMemo(
    () => cuemeshAgents.find((a) => a.can_chat !== false)?.id || 'generalist',
    [cuemeshAgents],
  );

  const serverQuery = searchQuery.includes(':') ? searchQuery.trim() : undefined;
  const loadAll = useCallback(async () => {
    const current = ++request.current;
    setLoadError(false);
    setLoading(true);
    try {
      const [issuesRes, prsRes, trackersRes, inboxRes] = await Promise.all([
        listIssues({
          limit: 200,
          q: serverQuery,
        }),
        listIssuePrs({ limit: 150 }).catch(() => ({ count: 0, items: [] as IssuePrRow[] })),
        listWorkTrackers().catch(() => ({ count: 0, trackers: [] as WorkTrackerSummary[] })),
        getNeedsYouInbox(50).catch(() => null),
      ]);
      if (current !== request.current) return;
      setIssues(issuesRes.items || []);
      setProjects(issuesRes.projects || []);
      setPrRows(prsRes.items || []);
      const combinedSources: WorkTrackerSummary[] =
        issuesRes.sources && issuesRes.sources.length > 0
          ? issuesRes.sources
          : [
              { id: 'local', name: 'CueMesh 本地', driver: 'local', enabled: true },
              ...(trackersRes.trackers || []),
            ];
      setSources(combinedSources);
      setInbox(inboxRes);

      const extTrackers = (trackersRes.trackers || []).filter((t) => t.enabled);
      if (extTrackers.length > 0) {
        const fetched = await Promise.all(
          extTrackers.map(async (tr) => {
            try {
              const r = await listTrackerItems(tr.id, { limit: 30 });
              return r.items || [];
            } catch {
              return [];
            }
          }),
        );
        if (current === request.current) setExternalItems(fetched.flat());
      } else {
        setExternalItems([]);
      }
    } catch (err) {
      if (current !== request.current) return;
      setLoadError(true);
      if (!collaboration) showToast(err instanceof Error ? err.message : '加载工单与审批数据失败');
    } finally {
      if (current === request.current) setLoading(false);
    }
  }, [serverQuery, collaboration, showToast]);

  useEffect(() => {
    const timer = window.setTimeout(
      () => {
        void loadAll();
      },
      serverQuery ? 240 : 0,
    );
    return () => { window.clearTimeout(timer); request.current++; };
  }, [loadAll, serverQuery]);

  useEffect(() => {
    if (!selectedIssueId) {
      setSelectedApprovals([]);
      setSelectedSubtasks([]);
      return;
    }
    let cancelled = false;
    void getIssue(selectedIssueId)
      .then((res) => {
        if (!cancelled) {
          setSelectedApprovals(res.pending_approvals || []);
          setSelectedSubtasks(res.subtasks || []);
          setIssues((prev) => prev.map((item) => (item.id === res.issue.id ? res.issue : item)));
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [selectedIssueId]);

  const subtaskCountMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const iss of issues) {
      if (iss.parent_id) {
        map.set(iss.parent_id, (map.get(iss.parent_id) || 0) + 1);
      }
    }
    return map;
  }, [issues]);

  const rawById = useMemo(() => {
    const map = new Map<string, IssueRecord>();
    for (const iss of issues) map.set(iss.id, iss);
    return map;
  }, [issues]);

  const mappedItems = useMemo<AgentWorkItem[]>(
    () => scopeItems(issues.map((iss) => mapIssueToAgentWorkItem(iss, subtaskCountMap)), source),
    [issues, subtaskCountMap, source],
  );

  const selectedItem = useMemo(
    () => mappedItems.find((item) => item.id === selectedIssueId) ?? null,
    [mappedItems, selectedIssueId],
  );

  const mappedSubtasks = useMemo<AgentWorkItem[]>(
    () => selectedSubtasks.map((iss) => mapIssueToAgentWorkItem(iss, subtaskCountMap)),
    [selectedSubtasks, subtaskCountMap],
  );

  const mappedPendingApprovals = useMemo<WorkItemPendingApproval[]>(
    () =>
      selectedApprovals.map((a) => ({
        id: a.id,
        status: a.status,
        summary: a.summary,
      })),
    [selectedApprovals],
  );

  const mappedPrs = useMemo<WorkItemPrRow[]>(
    () =>
      prRows.map((p) => ({
        id: p.id,
        repo: p.repo,
        number: p.number,
        title: p.title,
        url: p.url,
        branch: p.branch ?? null,
        status: p.status,
        ciStatus: p.ci_status,
        linkedAt: p.linked_at,
        issueId: p.issue_id,
        issueKey: p.issue_key,
        issueTitle: p.issue_title,
        issueStatus: p.issue_status_state ? toAgentWorkStatus(p.issue_status_state) : undefined,
        project: p.project ?? null,
      })),
    [prRows],
  );

  const mappedProjects = useMemo<WorkProjectSummary[]>(
    () => projectCounts(mappedItems, source === 'all' ? projects : []),
    [mappedItems, projects, source],
  );

  const mappedSources = useMemo<WorkTrackerSource[]>(
    () =>
      sources.map((s) => ({
        id: s.id,
        name: s.name,
        driver: s.driver,
        enabled: s.enabled,
        defaultProject: s.default_project ?? null,
        healthStatus: s.health?.status ?? 'online',
      })),
    [sources],
  );

  const mappedExternalItems = useMemo<WorkExternalItem[]>(() => {
    const imported = new Set<string>();
    for (const iss of issues) {
      for (const eb of iss.external_bindings) {
        imported.add(`${eb.tracker_id}::${eb.external_id}`);
      }
    }
    return externalItems
      .filter((ext) => source === 'all' || ext.tracker_id === source)
      .filter((ext) => !imported.has(`${ext.tracker_id}::${ext.external_id}`))
      .map((ext) => ({
        trackerId: ext.tracker_id,
        driver: sources.find((s) => s.id === ext.tracker_id)?.driver,
        externalId: ext.external_id,
        title: ext.title,
        rawStatus: ext.raw_status,
        project: ext.folder?.project ?? null,
      }));
  }, [externalItems, issues, sources, source]);

  const mappedNeedsYou = useMemo<WorkNeedsYouItem[]>(
    () =>
      (inbox?.items || []).map((entry) => {
        if (entry.kind === 'approval') {
          return {
            id: entry.id,
            kind: 'approval',
            title: entry.title || entry.summary,
            summary: entry.summary,
            priority: entry.priority,
            sessionId: entry.session_id ?? null,
            createdAt: entry.created_at,
          };
        }
        if (entry.kind === 'tracker_attention') {
          return {
            id: `tracker:${entry.tracker_id}:${entry.external_id}`,
            kind: 'tracker_attention',
            title: entry.title,
            summary: entry.agent_session?.state
              ? `${entry.tracker_id} · ${entry.external_id} (${entry.agent_session.state})`
              : `${entry.tracker_id} · ${entry.external_id}`,
            priority: entry.priority,
            sessionId: entry.agent_session?.session_id ?? null,
            trackerId: entry.tracker_id,
            externalId: entry.external_id,
          };
        }
        return {
          id: entry.id,
          kind: 'run_failed',
          title: entry.title,
          summary: entry.error || entry.agent_id,
          priority: entry.priority,
          sessionId: entry.session_id ?? null,
          createdAt: entry.updated_at,
        };
      }),
    [inbox],
  );

  // CueMesh mutations bridged cleanly from WorkItemsWorkspace callbacks
  const handleCreateItem = async (draft: CreateWorkItemDraft) => {
    setBusyKey('create_issue');
    try {
      let prPayload:
        | { repo: string; number: number; title: string; url: string; status: string; ci_status: string }
        | undefined;
      const prMatch = (draft.prUrl || '').trim().match(/github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/i);
      if (prMatch) {
        prPayload = {
          repo: prMatch[1],
          number: Number(prMatch[2]),
          title: `PR #${prMatch[2]} · ${draft.title}`,
          url: draft.prUrl!.trim(),
          status: 'open',
          ci_status: 'passing',
        };
      }
      const res = await createIssue({
        title: draft.title,
        description: draft.description,
        kind: draft.kind || 'task',
        status: draft.status || 'todo',
        priority: draft.priority || 'high',
        dcc_app: draft.dccApp || undefined,
        parent_id: draft.parentId || undefined,
        metadata: draft.project ? { project: draft.project } : undefined,
        pr: prPayload,
        source_surface: 'desktop',
        session_binding: activeThread?.cuemeshSessionId
          ? {
              session_id: activeThread.cuemeshSessionId,
              agent_id: activeThread.agentId || defaultChatAgentId,
              label: activeThread.title || 'Main Chat',
              relation: 'primary',
              state: 'working',
              bound_at: new Date().toISOString(),
            }
          : undefined,
      });
      await loadAll();
      setSelectedIssueId(res.issue.id);
      showToast(`已创建工单 ${res.issue.key}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '创建工单失败');
    } finally {
      setBusyKey(null);
    }
  };

  const handleUpdateItem = async (
    item: AgentWorkItem,
    patch: Partial<Pick<AgentWorkItem, 'status' | 'kind' | 'priority' | 'assignee'>>,
  ) => {
    setBusyKey(`patch:${item.id}`);
    try {
      const res = await patchIssue(item.id, {
        ...(patch.status ? { status: patch.status } : {}),
        ...(patch.kind ? { kind: patch.kind } : {}),
        ...(patch.priority ? { priority: patch.priority } : {}),
        ...(patch.assignee !== undefined ? { assignee: patch.assignee || '' } : {}),
      });
      setIssues((prev) => prev.map((x) => (x.id === res.issue.id ? res.issue : x)));
      showToast(`已更新 ${res.issue.key}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '更新工单失败');
    } finally {
      setBusyKey(null);
    }
  };

  const handleCreateSubtask = async (parent: AgentWorkItem, title: string) => {
    setBusyKey(`subtask:${parent.id}`);
    try {
      const res = await createIssue({
        title,
        kind: 'subtask',
        raw_type: 'Sub-task',
        parent_id: parent.id,
        priority: parent.priority || 'medium',
        dcc_app: parent.dccApp || undefined,
        metadata: parent.project ? { project: parent.project } : undefined,
        source_surface: 'desktop',
      });
      await loadAll();
      const fresh = await getIssue(parent.id);
      setSelectedSubtasks(fresh.subtasks || []);
      showToast(`已创建子任务 ${res.issue.key}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '创建子任务失败');
    } finally {
      setBusyKey(null);
    }
  };

  const handleOpenSession = (session: WorkItemSessionBinding) => {
    setRailView('home');
    openSessionTab({
      sessionId: session.sessionId,
      parentSessionId: session.parentSessionId || undefined,
      label: session.label || session.agentId,
      agentId: session.agentId,
      role: session.role || undefined,
    });
  };

  const handleDispatchSubagent = async (item: AgentWorkItem) => {
    setBusyKey(`dispatch:${item.id}`);
    try {
      const label = `${item.key}-worker`;
      const res = await dispatchIssueAgent(item.id, {
        parent_session_id: activeThread?.cuemeshSessionId || undefined,
        agent_id: defaultChatAgentId,
        label,
        role: 'worker',
        open_in_pane: true,
        prompt: `执行工单 ${item.key}: ${item.title}${item.description ? `\n\n${item.description}` : ''}`,
      });
      await loadAll();
      const child = (
        res.dispatch as { subagent?: { session_id?: string; label?: string; agent_id?: string } } | null
      )?.subagent;
      if (child?.session_id) {
        setRailView('home');
        openSessionTab({
          sessionId: child.session_id,
          parentSessionId: activeThread?.cuemeshSessionId || undefined,
          label: child.label || label,
          agentId: child.agent_id || defaultChatAgentId,
          role: 'worker',
        });
      }
      showToast(`已派发子代理处理工单 ${item.key}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '派发子代理失败');
    } finally {
      setBusyKey(null);
    }
  };

  const handleLinkPr = async (item: AgentWorkItem, draft: LinkPrDraft) => {
    setBusyKey(`link_pr:${item.id}`);
    try {
      const res = await linkPrToIssue(item.id, {
        repo: draft.repo,
        number: draft.number,
        title: draft.title,
        url: draft.url,
        branch: draft.branch || undefined,
        status: 'open',
        ci_status: 'passing',
      });
      setIssues((prev) => prev.map((x) => (x.id === res.issue.id ? res.issue : x)));
      await loadAll();
      showToast(`已关联 PR #${draft.number} 到 ${item.key}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '关联 PR 失败');
    } finally {
      setBusyKey(null);
    }
  };

  const handleUnlinkPr = async (item: AgentWorkItem, prId: string) => {
    setBusyKey(`unlink_pr:${prId}`);
    try {
      const res = await unlinkPrFromIssue(item.id, prId);
      setIssues((prev) => prev.map((x) => (x.id === res.issue.id ? res.issue : x)));
      await loadAll();
      showToast('已解除 PR 关联');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '解除 PR 关联失败');
    } finally {
      setBusyKey(null);
    }
  };

  const handleLocateArtifact = (art: WorkItemArtifactLink) => {
    if (art.sessionId) {
      const targetThread = threads.find(
        (t) => t.cuemeshSessionId === art.sessionId || t.id === art.sessionId,
      );
      if (targetThread) {
        void selectThread(targetThread.id);
        setRailView('home');
        if (art.messageId) {
          window.setTimeout(() => {
            window.dispatchEvent(
              new CustomEvent('dcc:jump-to-turn', {
                detail: { turnAnchor: art.messageId },
              }),
            );
          }, 180);
        }
        return;
      }
    }
    setRailView('home');
    void openFileInRightPane(art.previewUrl || art.path, art.title);
  };

  const handlePreviewSync = async (item: AgentWorkItem, targetStatus: string) => {
    const raw = rawById.get(item.id);
    const eb = raw?.external_bindings[0];
    if (!eb) return;
    setBusyKey(`sync_preview:${item.id}`);
    try {
      const res = await syncIssue(item.id, {
        tracker_id: eb.tracker_id,
        direction: 'push',
        dry_run: true,
        status: targetStatus,
      });
      setSyncPreview({
        issueId: item.id,
        externalId: eb.external_id,
        targetStatus,
        summary: res.push?.message || `Dry-run: ${eb.external_id} -> ${targetStatus}`,
      });
      showToast('已生成 dry_run 变更预览');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '预览同步失败');
    } finally {
      setBusyKey(null);
    }
  };

  const handleExecuteSync = async (item: AgentWorkItem, targetStatus: string) => {
    const raw = rawById.get(item.id);
    const eb = raw?.external_bindings[0];
    if (!eb) return;
    setBusyKey(`sync_exec:${item.id}`);
    try {
      const res = await syncIssue(item.id, {
        tracker_id: eb.tracker_id,
        direction: 'push',
        dry_run: false,
        status: targetStatus,
      });
      if (res.push?.status === 'requires_approval' && res.push.approval_id) {
        setPendingReplay((prev) => ({
          ...prev,
          [res.push!.approval_id!]: {
            issueId: item.id,
            trackerId: eb.tracker_id,
            externalId: eb.external_id,
            status: targetStatus,
          },
        }));
        showToast('PolicyGuard 已拦截外部写回，请前往「待审批」批准');
      } else if (res.push?.executed) {
        showToast(`已将 ${item.key} 写回外部平台`);
      }
      setSyncPreview(null);
      await loadAll();
      await refreshNeedsYouCount();
    } catch (err) {
      showToast(err instanceof Error ? err.message : '写回外部平台失败');
    } finally {
      setBusyKey(null);
    }
  };

  const handleResolveApproval = async (approvalId: string, approve: boolean) => {
    setBusyKey(`${approve ? 'approve' : 'deny'}:${approvalId}`);
    try {
      await decidePolicyApproval(approvalId, approve ? 'allow' : 'deny');
      if (approve) {
        const ctx = pendingReplay[approvalId];
        if (ctx?.issueId) {
          await syncIssue(ctx.issueId, {
            tracker_id: ctx.trackerId,
            direction: 'push',
            dry_run: false,
            status: ctx.status,
            approval_id: approvalId,
          });
          showToast(`已批准并执行写回 ${ctx.externalId} → ${ctx.status}`);
        } else if (ctx) {
          await transitionTrackerItem(ctx.trackerId, ctx.externalId, {
            status: ctx.status,
            dry_run: false,
            approval_id: approvalId,
          });
          showToast(`已批准并执行 ${ctx.externalId}`);
        } else {
          showToast('已批准该审批请求');
        }
        setPendingReplay((prev) => {
          const next = { ...prev };
          delete next[approvalId];
          return next;
        });
      } else {
        showToast('已拒绝该审批请求');
      }
      await loadAll();
      await refreshNeedsYouCount();
    } catch (err) {
      showToast(err instanceof Error ? err.message : '处理审批失败');
    } finally {
      setBusyKey(null);
    }
  };

  const handleAddComment = async (item: AgentWorkItem, body: string, syncExternal: boolean) => {
    setBusyKey(`comment:${item.id}`);
    try {
      const res = await commentOnIssue(item.id, {
        body,
        sync_external: syncExternal,
        dry_run: false,
      });
      setIssues((prev) => prev.map((x) => (x.id === res.issue.id ? res.issue : x)));
      showToast(syncExternal ? '已发布评论并触发外部同步' : '已添加评论');
      await loadAll();
    } catch (err) {
      showToast(err instanceof Error ? err.message : '发送评论失败');
    } finally {
      setBusyKey(null);
    }
  };

  const handleImportExternal = async (item: WorkExternalItem) => {
    setBusyKey(`import:${item.trackerId}:${item.externalId}`);
    try {
      const res = await importExternalIssue({
        tracker_id: item.trackerId,
        external_id: item.externalId,
        project: item.project || undefined,
        sync_direction: 'bidirectional',
      });
      await loadAll();
      setSelectedIssueId(res.issue.id);
      setActiveTab('list');
      showToast(
        res.reused
          ? `已刷新双向工单 ${res.issue.key}`
          : `已纳管 ${item.externalId} → ${res.issue.key}`,
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : '纳管外部工单失败');
    } finally {
      setBusyKey(null);
    }
  };

  const handleDispatchExternal = async (item: WorkExternalItem) => {
    setBusyKey(`dispatch_ext:${item.trackerId}:${item.externalId}`);
    try {
      await dispatchTrackerItem(item.trackerId, item.externalId, {
        mode: 'auto',
        agent_id: defaultChatAgentId,
        project: item.project || undefined,
      });
      showToast(`已派发 Agent 处理 ${item.externalId}`);
      await loadAll();
    } catch (err) {
      showToast(err instanceof Error ? err.message : '派发外部任务失败');
    } finally {
      setBusyKey(null);
    }
  };

  const scoped = useMemo(
    () => scopeRelations(mappedItems, mappedPrs, mappedNeedsYou, source, projectFilter),
    [mappedItems, mappedPrs, mappedNeedsYou, source, projectFilter],
  );
  const changeView = (tab: WorkTrackerTab, project?: string) => {
    setActiveTab(tab);
    if (project !== undefined) setProjectFilter(project);
    setSelectedIssueId(null);
    setSyncPreview(null);
  };
  const openSources = () => {
    setCustomizeSection('mcp');
    useGuidanceStore.getState().requestSettingsTab('mcp');
    setRailView('settings');
  };

  return (
    <div
      data-testid={collaboration ? 'collaboration-workspace' : 'work-trackers-view'}
      data-collaboration-view={collaboration ? activeTab : undefined}
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[var(--dcc-canvas)] lg:flex-row"
    >
      {collaboration && (
        <CollaborationSidebar projects={mappedProjects} sources={mappedSources}
          itemCount={scoped.items.length} prCount={scoped.prs.length} inboxCount={scoped.inbox.length}
          loading={loading} tab={activeTab} project={projectFilter} source={source}
          onSource={(next) => {
            setSource(next);
            setSearchQuery('');
            changeView('board', 'all');
          }}
          onView={changeView}
          onReturn={() => setRailView('home')}
          onSettings={() => {
            // Collaboration settings must open the DCC-MCP/plugin section,
            // regardless of the last unrelated settings tab the user visited.
            useGuidanceStore.getState().requestSettingsTab('mcp');
            setRailView('settings');
          }}
          onConnect={openSources} onReview={() => setRailView('assay')} />
      )}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col" aria-busy={loading}>
        {collaboration && loadError && (
          <div role="alert" className="flex items-center justify-between gap-2 px-4 py-2 text-sm text-[var(--dcc-warning)]">
            <span>{nav.failed}</span>
            <button type="button" className="h-8 shrink-0 whitespace-nowrap px-2 underline" onClick={() => void loadAll()}>{nav.retry}</button>
          </div>
        )}
        <WorkItemsWorkspace
          key={source}
          items={mappedItems}
          prs={collaboration ? scoped.prs : mappedPrs}
          projects={mappedProjects}
          sources={mappedSources}
          externalItems={mappedExternalItems}
          needsYouItems={collaboration ? scoped.inbox : mappedNeedsYou}
          selectedItem={selectedItem}
          selectedSubtasks={mappedSubtasks}
          selectedPendingApprovals={mappedPendingApprovals}
          syncPreview={syncPreview}
          activeTab={activeTab}
          onTabChange={(tab) => changeView(tab)}
          query={searchQuery}
          onQueryChange={setSearchQuery}
          projectFilter={projectFilter}
          onProjectFilterChange={(project) => changeView(activeTab, project)}
          loading={loading}
          busyKey={busyKey}
          labels={collaboration ? { ...ZH_WORK_TRACKER_LABELS, workspaceTitle: nav[activeTab] } : ZH_WORK_TRACKER_LABELS}
          className={collaboration ? 'dcc-collaboration-tracker' : 'flex-1'}
          onRefresh={() => void loadAll()}
          onOpenSources={openSources}
          onSelectItem={(id) => {
            setSelectedIssueId(id);
            setSyncPreview(null);
          }}
          onCreateItem={handleCreateItem}
          onUpdateItem={handleUpdateItem}
          onCreateSubtask={handleCreateSubtask}
          onOpenSession={handleOpenSession}
          onDispatchSubagent={handleDispatchSubagent}
          onLinkPr={handleLinkPr}
          onUnlinkPr={handleUnlinkPr}
          onLocateArtifact={handleLocateArtifact}
          onPreviewSync={handlePreviewSync}
          onExecuteSync={handleExecuteSync}
          onClearSyncPreview={() => setSyncPreview(null)}
          onResolveApproval={handleResolveApproval}
          onAddComment={handleAddComment}
          onOpenUrl={(url) => openBrowserTab(url, 'External')}
          onImportExternal={handleImportExternal}
          onDispatchExternal={handleDispatchExternal}
        />
      </div>
    </div>
  );
}
