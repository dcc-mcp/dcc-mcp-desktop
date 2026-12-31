import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  ChevronRight,
  CircleAlert,
  CircleCheck,
  CircleDashed,
  CircleX,
  Clock3,
  FolderKanban,
  LoaderCircle,
  MessageSquareText,
  Search,
  Settings2,
  SlidersHorizontal,
  Sparkles,
  UserRound,
  X,
} from 'lucide-react';
import CueMeshAvatar from './Avatar';
import type { PersonaState } from '../../../vendor/conversation/Persona';
import AgentIntegrations, { type AgentIntegrationsData } from './AgentIntegrations';
import { supportsCueMeshConversation } from './chatRequests';
import { errorMessage } from './client';
import type { GatewayCallEvent } from '../../../types/gateway';
import type {
  Agent,
  AgentResourceList,
  AgentRuntime,
  AgentSkill,
  Run,
  Session,
  SubagentChild,
  SubagentState,
} from './client';
import { resolveRuntimeProvider } from './runtimeContract';
import './AgentOverview.css';

export type AgentOverviewDataState = 'idle' | 'loading' | 'ready' | 'error';

export interface AgentOverviewDataStatus {
  runtime?: AgentOverviewDataState;
  runs?: AgentOverviewDataState;
  sessions?: AgentOverviewDataState;
  skills?: AgentOverviewDataState;
  artifacts?: AgentOverviewDataState;
}

export interface AgentOverviewErrors {
  runtime?: string | null;
  runs?: string | null;
  sessions?: string | null;
  skills?: string | null;
  artifacts?: string | null;
}

export interface AgentOverviewArtifact {
  agentId: string;
  sessionId?: string;
  createdAt?: string;
  artifact: NonNullable<GatewayCallEvent['artifact']>;
}

export interface AgentOverviewSubagentSnapshot {
  sessionId: string;
  state: SubagentState;
}

export type AgentOverviewWorkTarget =
  | { kind: 'session'; agentId: string; session: Session; runs: readonly Run[] }
  | { kind: 'run'; agentId: string; run: Run }
  | { kind: 'subagent'; agentId: string; parentSessionId: string; child: SubagentChild }
  | { kind: 'artifact'; agentId: string; artifact: AgentOverviewArtifact };

export interface AgentOverviewProps {
  agent: Agent;
  runtime?: AgentRuntime;
  sessions?: readonly Session[];
  runs?: readonly Run[];
  skills?: AgentResourceList<AgentSkill>;
  artifacts?: readonly AgentOverviewArtifact[];
  agentDirectory?: readonly Agent[];
  subagentSnapshots?: readonly AgentOverviewSubagentSnapshot[];
  dataStatus?: AgentOverviewDataStatus;
  errors?: AgentOverviewErrors;
  integrations?: AgentIntegrationsData;
  working?: boolean;
  activity?: PersonaState;
  onChat: (agent: Agent) => void;
  onOpenSettings: (agent: Agent) => void;
  onOpenWork: (target: AgentOverviewWorkTarget) => void;
  onManageSkills: (agent: Agent) => void;
  onManageConnections?: () => void;
  onClose?: () => void;
}

type WorkFilter = 'all' | 'active' | 'ended' | 'attention' | 'unknown';
type WorkCategory = Exclude<WorkFilter, 'all'>;

interface WorkItem {
  key: string;
  target: AgentOverviewWorkTarget;
  title: string;
  code: string;
  meta: string;
  status: string;
  statusLabel: string;
  category: WorkCategory;
  searchText: string;
}

const activeRunStatuses = new Set(['queued', 'running', 'retry_wait', 'cancel_requested']);
const endedRunStatuses = new Set(['cancelled', 'completed', 'succeeded', 'success']);
const attentionRunStatuses = new Set(['blocked', 'error', 'failed']);

const sessionTimeFormatter = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});

function trimmed(value?: string | null) {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function shortId(value: string) {
  return value.length > 10 ? value.slice(-8) : value;
}

function formatSessionTime(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '时间未知' : sessionTimeFormatter.format(date);
}

function statusLabel(status?: string) {
  switch (status) {
    case 'queued': return '排队中';
    case 'running': return '进行中';
    case 'retry_wait': return '等待重试';
    case 'cancel_requested': return '取消中';
    case 'cancelled': return '已取消';
    case 'completed':
    case 'succeeded':
    case 'success': return '已完成';
    case 'error':
    case 'failed': return '失败';
    case 'blocked': return '已阻塞';
    case 'multiple': return '多个状态';
    case 'none': return '无关联运行';
    default: return trimmed(status) ?? '状态未知';
  }
}

function workCategory(status?: string): WorkCategory {
  const normalized = status?.toLowerCase();
  if (normalized && activeRunStatuses.has(normalized)) return 'active';
  if (normalized && endedRunStatuses.has(normalized)) return 'ended';
  if (normalized && attentionRunStatuses.has(normalized)) return 'attention';
  return 'unknown';
}

function metricValue(state: AgentOverviewDataState, size: number) {
  if (state === 'loading') return '读取中';
  if (state === 'idle') return '—';
  if (state === 'error') return size > 0 ? `${size}（上次读取）` : '读取失败';
  return String(size);
}

function sessionRunStatus(runs: readonly Run[], runState: AgentOverviewDataState) {
  if (runState !== 'ready' && runs.length === 0) return undefined;
  if (runs.length === 0) return 'none';
  const statuses = [...new Set(runs.map((run) => trimmed(run.status)?.toLowerCase()).filter(Boolean))];
  if (statuses.length === 1) return statuses[0];
  return 'multiple';
}

function WorkStatusIcon({ status, category }: { status: string; category: WorkCategory }) {
  if (status === 'cancelled') return <CircleX size={15} aria-hidden="true" />;
  if (category === 'attention') return <CircleAlert size={15} aria-hidden="true" />;
  if (category === 'active') return <LoaderCircle className="ao-spin" size={15} aria-hidden="true" />;
  if (category === 'ended') return <CircleCheck size={15} aria-hidden="true" />;
  return <CircleDashed size={15} aria-hidden="true" />;
}

export default function AgentOverview({
  agent,
  runtime,
  sessions,
  runs,
  skills,
  artifacts,
  agentDirectory,
  subagentSnapshots,
  dataStatus,
  errors,
  integrations,
  working = false,
  activity,
  onChat,
  onOpenSettings,
  onOpenWork,
  onManageSkills,
  onManageConnections,
  onClose,
}: AgentOverviewProps) {
  const [activeTab, setActiveTab] = useState<'overview' | 'integrations'>('overview');
  const [workOpen, setWorkOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [workFilter, setWorkFilter] = useState<WorkFilter>('all');
  const searchRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const dialogTitleId = useId();
  const dialogDescriptionId = useId();
  const tabsId = useId();
  const overviewTabId = `${tabsId}-overview-tab`;
  const overviewPanelId = `${tabsId}-overview-panel`;
  const integrationsTabId = `${tabsId}-integrations-tab`;
  const integrationsPanelId = `${tabsId}-integrations-panel`;

  const runtimeState = dataStatus?.runtime ?? (runtime ? 'ready' : 'idle');
  const sessionsState = dataStatus?.sessions ?? (sessions ? 'ready' : 'idle');
  const runsState = dataStatus?.runs ?? (runs ? 'ready' : 'idle');
  const skillsState = dataStatus?.skills ?? (skills ? 'ready' : 'idle');
  const artifactsState = dataStatus?.artifacts ?? (artifacts ? 'ready' : 'idle');
  const provider = resolveRuntimeProvider(runtime);
  const entrypointKey = agent.type === 'monica' ? 'monica' : 'acp';
  const entrypoint = runtime?.entrypoints?.[entrypointKey];
  const chatAvailable = supportsCueMeshConversation(agent, runtime);
  const instructions = trimmed(agent.instructions);
  const agentName = trimmed(agent.name) ?? agent.id;
  const description = trimmed(agent.description);

  const work = useMemo(() => {
    const sessionsById = new Map<string, Session[]>();
    for (const session of sessions ?? []) {
      const records = sessionsById.get(session.id) ?? [];
      records.push(session);
      sessionsById.set(session.id, records);
    }

    const ownedSessionsById = new Map<string, Session>();
    for (const session of sessions ?? []) {
      if (session.agent_id === agent.id && !ownedSessionsById.has(session.id)) {
        ownedSessionsById.set(session.id, session);
      }
    }
    const ownedSessions = [...ownedSessionsById.values()].sort((left, right) => {
      const leftTime = Date.parse(left.updated_at);
      const rightTime = Date.parse(right.updated_at);
      if (Number.isNaN(leftTime) && Number.isNaN(rightTime)) return left.id.localeCompare(right.id);
      if (Number.isNaN(leftTime)) return 1;
      if (Number.isNaN(rightTime)) return -1;
      return rightTime - leftTime;
    });

    const attributedRuns: Run[] = [];
    let excludedRuns = 0;
    for (const run of runs ?? []) {
      const directAgentId = trimmed(run.agent_id);
      const linkedSessions = run.session_id ? sessionsById.get(run.session_id) ?? [] : [];

      if (directAgentId) {
        const conflictingSession = linkedSessions.length > 0
          && (linkedSessions.length !== 1 || linkedSessions[0].agent_id !== agent.id);
        if (directAgentId === agent.id && !conflictingSession) attributedRuns.push(run);
        else excludedRuns += 1;
        continue;
      }

      if (run.session_id && linkedSessions.length === 1 && linkedSessions[0].agent_id === agent.id) {
        attributedRuns.push(run);
      } else {
        excludedRuns += 1;
      }
    }

    const runsBySession = new Map<string, Run[]>();
    for (const run of attributedRuns) {
      if (!run.session_id) continue;
      const records = runsBySession.get(run.session_id) ?? [];
      records.push(run);
      runsBySession.set(run.session_id, records);
    }

    const items: WorkItem[] = ownedSessions.map((session) => {
      const sessionRuns = runsBySession.get(session.id) ?? [];
      const status = sessionRunStatus(sessionRuns, runsState) ?? 'unknown';
      const category = workCategory(status);
      const runSummary = runsState === 'ready'
        ? (sessionRuns.length === 0 ? '无关联运行' : `${sessionRuns.length} 个运行`)
        : '运行状态未读取';
      return {
        key: `session:${session.id}`,
        target: { kind: 'session', agentId: agent.id, session, runs: sessionRuns },
        title: trimmed(session.title) ?? `会话 ${shortId(session.id)}`,
        code: shortId(session.id),
        meta: `${runSummary} · 更新 ${formatSessionTime(session.updated_at)}`,
        status,
        statusLabel: statusLabel(status),
        category,
        searchText: [session.id, session.title, status, ...sessionRuns.flatMap((run) => [run.id, run.kind, run.status])]
          .filter(Boolean).join(' ').toLowerCase(),
      };
    });

    for (const run of attributedRuns) {
      if (run.session_id && ownedSessionsById.has(run.session_id)) continue;
      const status = trimmed(run.status)?.toLowerCase() ?? 'unknown';
      const category = workCategory(status);
      const kind = run.kind === 'prompt' ? '对话任务' : trimmed(run.kind) ?? '运行';
      items.push({
        key: `run:${run.id}`,
        target: { kind: 'run', agentId: agent.id, run },
        title: `${kind} ${shortId(run.id)}`,
        code: shortId(run.id),
        meta: `未关联已知会话 · ${kind}`,
        status,
        statusLabel: statusLabel(status),
        category,
        searchText: [run.id, run.kind, run.status, run.output, run.error && errorMessage(run.error)].filter(Boolean).join(' ').toLowerCase(),
      });
    }

    return { ownedSessions, attributedRuns, items, excludedRuns, runsBySession };
  }, [agent.id, runs, runsState, sessions]);

  const activeRuns = work.attributedRuns.filter((run) => activeRunStatuses.has(trimmed(run.status)?.toLowerCase() ?? ''));
  const taskSubagents = useMemo(() => {
    const ownedSessionIds = new Set(work.ownedSessions.map((session) => session.id));
    const seen = new Set<string>();
    return (subagentSnapshots ?? []).flatMap((snapshot) => {
      if (!ownedSessionIds.has(snapshot.sessionId)) return [];
      return snapshot.state.children.flatMap((child) => {
        const key = `${child.agent_id}:${child.session_id}:${child.run_id}`;
        if (seen.has(key)) return [];
        seen.add(key);
        return [{
          key,
          parentSessionId: snapshot.sessionId,
          child,
          identity: agentDirectory?.find((candidate) => candidate.id === child.agent_id),
          status: trimmed(child.status)?.toLowerCase() ?? 'unknown',
        }];
      });
    });
  }, [agentDirectory, subagentSnapshots, work.ownedSessions]);
  const taskSubagentWorkItems = useMemo<WorkItem[]>(() => taskSubagents.map(({
    key, parentSessionId, child, identity, status,
  }) => {
    const category = workCategory(status);
    const name = trimmed(identity?.name) ?? trimmed(child.label) ?? child.agent_id;
    const taskLabel = trimmed(child.label);
    return {
      key: `subagent:${key}`,
      target: { kind: 'subagent', agentId: agent.id, parentSessionId, child },
      title: `${name}${taskLabel && taskLabel !== name ? ` · ${taskLabel}` : ''}`,
      code: shortId(child.run_id),
      meta: `子会话 ${shortId(child.session_id)} · ${statusLabel(status)}`,
      status,
      statusLabel: statusLabel(status),
      category,
      searchText: [name, taskLabel, child.agent_id, child.session_id, child.run_id, status]
        .filter(Boolean).join(' ').toLowerCase(),
    };
  }), [agent.id, taskSubagents]);
  const drawerItems = useMemo(() => [...work.items, ...taskSubagentWorkItems], [taskSubagentWorkItems, work.items]);
  const attributedArtifacts = useMemo(() => (artifacts ?? [])
    .filter((item) => {
      if (item.agentId !== agent.id) return false;
      if (!item.sessionId) return true;
      const linkedSessions = (sessions ?? []).filter((session) => session.id === item.sessionId);
      return linkedSessions.length === 0
        || (linkedSessions.length === 1 && linkedSessions[0].agent_id === agent.id);
    })
    .sort((left, right) => {
      const leftTime = left.createdAt ? Date.parse(left.createdAt) : Number.NaN;
      const rightTime = right.createdAt ? Date.parse(right.createdAt) : Number.NaN;
      if (Number.isNaN(leftTime) && Number.isNaN(rightTime)) return left.artifact.id.localeCompare(right.artifact.id);
      if (Number.isNaN(leftTime)) return 1;
      if (Number.isNaN(rightTime)) return -1;
      return rightTime - leftTime;
    }), [agent.id, artifacts, sessions]);
  const resultRun = work.attributedRuns.find((run) => trimmed(run.output) || trimmed(run.error));
  const resultText = resultRun?.error ? errorMessage(resultRun.error) : trimmed(resultRun?.output);
  const resultSession = resultRun?.session_id ? work.ownedSessions.find((session) => session.id === resultRun.session_id) : undefined;
  const skillsSupported = skills?.status === 'supported';
  const skillItems = skillsSupported ? skills.items ?? [] : [];
  const skillCount = skillsState === 'loading'
    ? '读取中'
    : skillsState === 'idle'
      ? '未读取'
      : skillsState === 'error'
        ? (skillsSupported ? `${skillItems.length}（上次读取）` : '读取失败')
        : skillsSupported ? String(skillItems.length) : '未确认';
  const conversationLabel = chatAvailable ? '可对话' : '不可用';
  const registrationLabel = runtimeState === 'loading'
    ? '读取中'
    : runtimeState === 'idle'
      ? '未读取'
      : runtimeState === 'error' ? (runtime ? '上次读取' : '读取失败')
      : !runtime
        ? '未提供'
        : provider
          ? (provider.registered ? '已注册' : '未注册')
          : entrypoint?.available === true
            ? '可用'
            : entrypoint?.available === false ? '不可用' : '未确认';
  const runtimeLabel = trimmed(entrypoint?.transport)
    ?? (provider ? `${provider.id} · ${provider.kind}` : '—');
  const dataErrors = [
    ['运行时', errors?.runtime],
    ['会话', errors?.sessions],
    ['运行记录', errors?.runs],
    ['Skills', errors?.skills],
    ['产物', errors?.artifacts],
  ].flatMap(([label, message]) => trimmed(message as string | null | undefined) ? [`${label}：${String(message).trim()}`] : []);

  useEffect(() => {
    setWorkOpen(false);
    setQuery('');
    setWorkFilter('all');
  }, [agent.id]);

  useEffect(() => {
    if (!workOpen) return;
    if (typeof document !== 'undefined') {
      returnFocusRef.current = document.activeElement instanceof HTMLElement
        ? document.activeElement : null;
      searchRef.current?.focus();
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setWorkOpen(false);
    };
    if (typeof window !== 'undefined') window.addEventListener('keydown', onKeyDown);
    return () => {
      if (typeof window !== 'undefined') window.removeEventListener('keydown', onKeyDown);
      returnFocusRef.current?.focus();
    };
  }, [workOpen]);

  const normalizedQuery = query.trim().toLowerCase();
  const visibleWork = drawerItems.filter((item) =>
    (workFilter === 'all' || item.category === workFilter)
    && (!normalizedQuery || item.searchText.includes(normalizedQuery)));
  const filters = ([
    { id: 'all', label: '全部', count: drawerItems.length },
    { id: 'active', label: '进行中', count: drawerItems.filter((item) => item.category === 'active').length },
    { id: 'ended', label: '已结束', count: drawerItems.filter((item) => item.category === 'ended').length },
    { id: 'attention', label: '需关注', count: drawerItems.filter((item) => item.category === 'attention').length },
    { id: 'unknown', label: '状态未知', count: drawerItems.filter((item) => item.category === 'unknown').length },
  ] satisfies Array<{ id: WorkFilter; label: string; count: number }>)
    .filter((filter) => filter.id === 'all' || filter.count > 0);

  function openAllWork() {
    setQuery('');
    setWorkFilter('all');
    setWorkOpen(true);
  }

  function openWorkTarget(target: AgentOverviewWorkTarget) {
    setWorkOpen(false);
    onOpenWork(target);
  }

  function targetForRun(run: Run): AgentOverviewWorkTarget {
    const session = run.session_id ? work.ownedSessions.find((candidate) => candidate.id === run.session_id) : undefined;
    if (!session) return { kind: 'run', agentId: agent.id, run };
    return {
      kind: 'session',
      agentId: agent.id,
      session,
      runs: work.runsBySession.get(session.id) ?? [],
    };
  }

  function subagentName(child: SubagentChild, identity?: Agent) {
    return trimmed(identity?.name) ?? trimmed(child.label) ?? child.agent_id;
  }

  function handleDialogKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') {
      event.preventDefault();
      setWorkOpen(false);
      return;
    }
    if (event.key !== 'Tab') return;
    const focusable = [...(dialogRef.current?.querySelectorAll<HTMLElement>(
      'button:not(:disabled), input:not(:disabled), select:not(:disabled), [tabindex]:not([tabindex="-1"])',
    ) ?? [])];
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable.at(-1)!;
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  function handleTabsKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    const order = ['overview', 'integrations'] as const;
    const currentIndex = order.indexOf(activeTab);
    let nextIndex: number | undefined;
    if (event.key === 'ArrowLeft') nextIndex = (currentIndex - 1 + order.length) % order.length;
    if (event.key === 'ArrowRight') nextIndex = (currentIndex + 1) % order.length;
    if (event.key === 'Home') nextIndex = 0;
    if (event.key === 'End') nextIndex = order.length - 1;
    if (nextIndex === undefined) return;
    event.preventDefault();
    const nextTab = order[nextIndex];
    setActiveTab(nextTab);
    event.currentTarget.querySelector<HTMLButtonElement>(`[data-tab="${nextTab}"]`)?.focus();
  }

  return <section className="ao-shell" aria-label={`${agentName} Agent 概览`}>
    <main className="ao-main">
      <div className="ao-main-inner">
        <header className="ao-agent-header">
          <span className="ao-avatar" data-testid="agent-avatar">
            <CueMeshAvatar identity={agent} avatar={agent.avatar} working={working} state={activity} />
          </span>
          <div className="ao-agent-copy">
            <div className="ao-kicker"><UserRound size={13} aria-hidden="true" />Agent</div>
            <h2>{agentName}</h2>
            {description && <p>{description}</p>}
            <div className="ao-identity-line">
              <span>{agent.provider || provider?.id || '—'}</span>
              <span aria-hidden="true">·</span>
              <span>{agent.model || '—'}</span>
            </div>
          </div>
          <div className="ao-agent-actions">
            {onClose && <button type="button" className="ao-overview-close" aria-label="关闭 Agent 概览"
              onClick={onClose}><X size={16} aria-hidden="true" /></button>}
            <button type="button" className="ao-quiet-button" aria-label="打开当前 Agent 设置"
              onClick={() => onOpenSettings(agent)}>
              <Settings2 size={15} aria-hidden="true" />设置
            </button>
            <button type="button" className="ao-primary-button" aria-label="打开对话"
              disabled={!chatAvailable} title={chatAvailable ? undefined : '当前 Agent 运行时不可对话'}
              onClick={() => onChat(agent)}>
              <MessageSquareText size={15} aria-hidden="true" />打开对话
            </button>
          </div>
        </header>

        <div className="ao-tabs" role="tablist" aria-label="Agent 详情视图" onKeyDown={handleTabsKeyDown}>
          <button type="button" id={overviewTabId} role="tab" data-tab="overview"
            aria-selected={activeTab === 'overview'} aria-controls={overviewPanelId}
            tabIndex={activeTab === 'overview' ? 0 : -1} onClick={() => setActiveTab('overview')}>概览</button>
          <button type="button" id={integrationsTabId} role="tab" data-tab="integrations"
            aria-selected={activeTab === 'integrations'} aria-controls={integrationsPanelId}
            tabIndex={activeTab === 'integrations' ? 0 : -1} onClick={() => setActiveTab('integrations')}>
            <Settings2 size={14} aria-hidden="true" />集成
          </button>
        </div>

        {activeTab === 'overview' && <div id={overviewPanelId} role="tabpanel" aria-labelledby={overviewTabId}>
        {dataErrors.length > 0 && <div className="ao-data-errors" role="alert">
          {dataErrors.map((message) => <p key={message}>{message}</p>)}
        </div>}

        <section className="ao-section" aria-labelledby="ao-result-heading">
          <div className="ao-section-heading">
            <div>
              <h3 id="ao-result-heading">结果摘要</h3>
              <p>来自当前 Agent 的真实运行输出与已归属产物。</p>
            </div>
          </div>
          <div className="ao-result-grid">
            <div className="ao-result-panel">
              <div className="ao-result-label"><span>运行输出</span>{resultRun && <button type="button"
                aria-label="打开产生结果的运行" onClick={() => openWorkTarget(targetForRun(resultRun))}>打开<ChevronRight size={13} aria-hidden="true" /></button>}</div>
              {runsState === 'loading' && <p className="ao-summary-empty" role="status">正在读取运行输出…</p>}
              {runsState === 'idle' && <p className="ao-summary-empty">未读取</p>}
              {runsState === 'error' && !resultRun && <p className="ao-summary-empty">运行输出读取失败。</p>}
              {runsState === 'ready' && !resultRun && <p className="ao-summary-empty">暂无可显示的输出。</p>}
              {resultRun && <p className="ao-result-copy" title={resultText}>
                {resultText}
              </p>}
              {resultRun && <p className="ao-result-source">
                {resultSession?.title ? `${resultSession.title} · ` : ''}运行 {shortId(resultRun.id)}
              </p>}
            </div>
            <div className="ao-result-panel">
              <div className="ao-result-label"><span>产物</span><strong>{metricValue(artifactsState, attributedArtifacts.length)}</strong></div>
              {artifactsState === 'loading' && <p className="ao-summary-empty" role="status">正在读取产物…</p>}
              {artifactsState === 'idle' && <p className="ao-summary-empty">未读取</p>}
              {artifactsState === 'error' && !attributedArtifacts.length && <p className="ao-summary-empty">产物读取失败。</p>}
              {artifactsState === 'ready' && !attributedArtifacts.length && <p className="ao-summary-empty">暂无已归属产物。</p>}
              {!!attributedArtifacts.length && <button type="button" className="ao-artifact-summary"
                aria-label={`打开产物 ${attributedArtifacts[0].artifact.filename}`}
                title={attributedArtifacts[0].artifact.path}
                onClick={() => openWorkTarget({ kind: 'artifact', agentId: agent.id, artifact: attributedArtifacts[0] })}>
                <span>{attributedArtifacts[0].artifact.filename}</span><ChevronRight size={14} aria-hidden="true" />
              </button>}
              {attributedArtifacts.length > 1 && <p className="ao-result-source">另有 {attributedArtifacts.length - 1} 个已归属产物</p>}
            </div>
          </div>
        </section>

        <section className="ao-section" aria-labelledby="ao-work-heading">
          <div className="ao-section-heading">
            <div>
              <h3 id="ao-work-heading"><FolderKanban size={15} aria-hidden="true" />任务概况</h3>
              <p>任务管理按需展开；这里只显示可验证的当前状态与数量。</p>
            </div>
            {!!drawerItems.length && <button type="button" className="ao-text-button" onClick={openAllWork}>
              管理工作<ChevronRight size={14} aria-hidden="true" />
            </button>}
          </div>
          {runsState === 'loading' && <div className="ao-state-row" role="status"><LoaderCircle className="ao-spin" size={16} aria-hidden="true" />正在读取实时运行</div>}
          {runsState === 'idle' && <div className="ao-state-row"><CircleDashed size={16} aria-hidden="true" />运行状态尚未读取。</div>}
          {runsState === 'error' && !activeRuns.length && <div className="ao-state-row" data-tone="attention"><CircleAlert size={16} aria-hidden="true" />无法确认当前运行状态。</div>}
          {runsState === 'ready' && !activeRuns.length && <div className="ao-state-row"><CircleDashed size={16} aria-hidden="true" />当前没有可验证归属的运行。</div>}
          {!!activeRuns.length && <div className="ao-current-run">
            <WorkStatusIcon status={activeRuns[0].status} category="active" />
            <div className="ao-current-run-copy">
              <strong>{activeRuns.length === 1
                ? trimmed(activeRuns[0].kind) === 'prompt' ? '对话任务' : trimmed(activeRuns[0].kind) ?? '运行任务'
                : `${activeRuns.length} 个任务正在进行`}</strong>
              <span>{trimmed(activeRuns[0].kind) && activeRuns.length === 1 ? `${trimmed(activeRuns[0].kind)} · ` : ''}运行 {shortId(activeRuns[0].id)}</span>
            </div>
            <span className="ao-status-copy" data-category="active">{activeRuns.length === 1 ? statusLabel(activeRuns[0].status) : '实时'}</span>
            <button type="button" className="ao-row-open" aria-label={activeRuns.length === 1 ? '打开当前运行' : '查看当前运行列表'}
              onClick={() => activeRuns.length === 1 ? openWorkTarget(targetForRun(activeRuns[0])) : openAllWork()}>
              {activeRuns.length === 1 ? '打开' : '查看'}<ChevronRight size={14} aria-hidden="true" />
            </button>
          </div>}
          <dl className="ao-summary-grid">
            <div><dt>会话</dt><dd>{metricValue(sessionsState, work.ownedSessions.length)}</dd></div>
            <div><dt>运行</dt><dd>{metricValue(runsState, work.attributedRuns.length)}</dd></div>
            <div><dt>Subagent</dt><dd>{subagentSnapshots ? taskSubagents.length : '—'}</dd></div>
            <div><dt>产物</dt><dd>{metricValue(artifactsState, attributedArtifacts.length)}</dd></div>
          </dl>
          {work.excludedRuns > 0 && <p className="ao-attribution-note">
            {work.excludedRuns} 条运行记录缺少可验证的 Agent 归属或与所关联会话冲突，未纳入当前 Agent。
          </p>}
        </section>

        {!!taskSubagents.length && <section className="ao-section" aria-labelledby="ao-subagents-heading">
          <div className="ao-section-heading">
            <div>
              <h3 id="ao-subagents-heading"><MessageSquareText size={15} aria-hidden="true" />任务中的 Subagent</h3>
              <p>仅在当前 Agent 的会话派生子任务时显示，状态来自实时 Subagent 记录。</p>
            </div>
            <span className="ao-section-count">{taskSubagents.length}</span>
          </div>
          <div className="ao-subagent-list">
            {taskSubagents.slice(0, 2).map(({ key, parentSessionId, child, identity, status }) => {
              const category = workCategory(status);
              const effectiveSkills = child.effective_skill_ids ?? [];
              const pendingApprovals = child.pending_approvals?.length ?? 0;
              return <button type="button" className="ao-subagent-row" key={key}
                aria-label={`打开 Subagent ${subagentName(child, identity)}${trimmed(child.label) && trimmed(child.label) !== subagentName(child, identity)
                  ? `，${trimmed(child.label)}` : ''}`}
                onClick={() => openWorkTarget({ kind: 'subagent', agentId: agent.id, parentSessionId, child })}>
                <span className="ao-subagent-avatar">
                  {identity ? <CueMeshAvatar identity={identity} avatar={identity.avatar} working={category === 'active'} />
                    : <CircleDashed size={16} aria-hidden="true" />}
                </span>
                <span className="ao-subagent-copy">
                  <strong>{subagentName(child, identity)}</strong>
                  <small>{trimmed(child.label) && trimmed(child.label) !== subagentName(child, identity)
                    ? `${trimmed(child.label)} · ` : ''}子会话 {shortId(child.session_id)} · 运行 {shortId(child.run_id)}</small>
                  {(!!effectiveSkills.length || !!pendingApprovals || !!child.dcc_read_scope)
                    && <span className="ao-subagent-meta">
                      {!!effectiveSkills.length && <span>Skills {effectiveSkills.length}</span>}
                      {!!pendingApprovals && <span>{pendingApprovals} 个审批待处理</span>}
                      {child.dcc_read_scope && <span>DCC {child.dcc_read_scope.app}</span>}
                    </span>}
                </span>
                <span className="ao-status-with-icon" data-category={category}>
                  <WorkStatusIcon status={status} category={category} />{statusLabel(status)}
                </span>
                <ChevronRight size={15} aria-hidden="true" />
              </button>;
            })}
            {taskSubagents.length > 2 && <button type="button" className="ao-subagent-more" onClick={openAllWork}>
              查看其余 {taskSubagents.length - 2} 个任务 Subagent<ChevronRight size={14} aria-hidden="true" />
            </button>}
          </div>
        </section>}

        <section className="ao-section" aria-labelledby="ao-instructions-heading">
          <div className="ao-section-heading">
            <div><h3 id="ao-instructions-heading">指令</h3><p>Agent 使用的现有系统指令</p></div>
            <button type="button" className="ao-text-button" onClick={() => onOpenSettings(agent)}>
              <Settings2 size={14} aria-hidden="true" />编辑
            </button>
          </div>
          {instructions
            ? <div className="ao-instruction-text" tabIndex={0} aria-label={`${agentName} Agent 指令`}>{instructions}</div>
            : <div className="ao-state-row"><CircleDashed size={16} aria-hidden="true" />未提供 Agent 指令。</div>}
        </section>

        <section className="ao-section" aria-labelledby="ao-skills-heading">
          <div className="ao-section-heading">
            <div>
              <h3 id="ao-skills-heading"><Sparkles size={15} aria-hidden="true" />Skills</h3>
              <p>{skillsState === 'loading' ? '正在读取…' : `${skillCount} 项`}</p>
            </div>
            <button type="button" className="ao-text-button" aria-label="管理 Agent Skills"
              onClick={() => onManageSkills(agent)}>
              <Settings2 size={14} aria-hidden="true" />管理
            </button>
          </div>
          {skillsState === 'error' && <div className="ao-state-row" data-tone="attention"><CircleAlert size={16} aria-hidden="true" />Skills 列表读取失败。</div>}
          {(skillsState === 'idle' || skillsState === 'loading') && <div className="ao-state-row" role={skillsState === 'loading' ? 'status' : undefined}>
            {skillsState === 'loading' ? <LoaderCircle className="ao-spin" size={16} aria-hidden="true" /> : <CircleDashed size={16} aria-hidden="true" />}
            {skillsState === 'loading' ? '正在读取 Skills' : '尚未读取 Skills 列表。'}
          </div>}
          {skillsState !== 'idle' && skillsState !== 'loading' && skillsState !== 'error' && skills?.status === 'unsupported'
            && <div className="ao-state-row"><CircleDashed size={16} aria-hidden="true" />{trimmed(skills.reason) ?? '当前网关不支持读取该 Agent 的 Skills。'}</div>}
          {skillsState !== 'idle' && skillsState !== 'loading' && skillsState !== 'error' && skills?.status === 'unknown'
            && <div className="ao-state-row"><Clock3 size={16} aria-hidden="true" />{trimmed(skills.reason) ?? '网关尚未声明 Skill 列表能力。'}</div>}
          {skillsState === 'ready' && !skills
            && <div className="ao-state-row"><CircleDashed size={16} aria-hidden="true" />未提供 Skills 数据。</div>}
          {skillsState === 'ready' && skillsSupported && !skillItems.length
            && <div className="ao-state-row"><CircleDashed size={16} aria-hidden="true" />该 Agent 尚未声明 Skill。</div>}
          {skillsState === 'ready' && skillsSupported && !!skillItems.length && <ul className="ao-skill-list" aria-label="Agent Skills">
            {skillItems.map((skill) => <li key={skill.id} title={trimmed(skill.description)}>
              <span>{skill.name}</span>{!skill.enabled && <small>停用</small>}
            </li>)}
          </ul>}
        </section>
        </div>}

        {activeTab === 'integrations' && <div id={integrationsPanelId} role="tabpanel" aria-labelledby={integrationsTabId}>
          <AgentIntegrations agentId={agent.id} {...integrations} onManageConnections={onManageConnections} />
        </div>}
      </div>
    </main>

    <aside className="ao-details" aria-label="Agent 详情">
      <div className="ao-details-title">
        <h3>详情</h3>
        <button type="button" aria-label="打开详情设置" onClick={() => onOpenSettings(agent)}>
          <Settings2 size={15} aria-hidden="true" />
        </button>
      </div>
      <dl>
        <div><dt>状态</dt><dd data-live={working || undefined}>{working ? '工作中' : conversationLabel}</dd></div>
        <div><dt>Agent ID</dt><dd title={agent.id}>{agent.id}</dd></div>
        <div><dt>类型</dt><dd>{trimmed(agent.type) ?? '—'}</dd></div>
        <div><dt>模型</dt><dd title={trimmed(agent.model)}>{trimmed(agent.model) ?? '—'}</dd></div>
        <div><dt>运行时</dt><dd title={runtimeLabel}>{runtimeLabel}</dd></div>
        <div><dt>注册状态</dt><dd>{registrationLabel}</dd></div>
        <div><dt>会话</dt><dd>{metricValue(sessionsState, work.ownedSessions.length)}</dd></div>
        <div><dt>运行</dt><dd>{metricValue(runsState, work.attributedRuns.length)}</dd></div>
        <div><dt>Skills</dt><dd>{skillCount}</dd></div>
      </dl>
      <button type="button" className="ao-details-settings" onClick={() => onOpenSettings(agent)}>
        <Settings2 size={15} aria-hidden="true" />全部设置
      </button>
    </aside>

    {workOpen && <div className="ao-dialog-backdrop" onMouseDown={(event) => {
      if (event.target === event.currentTarget) setWorkOpen(false);
    }}>
      <div className="ao-dialog" role="dialog" aria-modal="true" aria-labelledby={dialogTitleId}
        aria-describedby={dialogDescriptionId} ref={dialogRef} onKeyDown={handleDialogKeyDown}>
        <header className="ao-dialog-header">
          <div><h2 id={dialogTitleId}>工作</h2><p id={dialogDescriptionId}>{agentName}</p></div>
          <button type="button" className="ao-dialog-close" aria-label="关闭工作列表"
            onClick={() => setWorkOpen(false)}><X size={19} aria-hidden="true" /></button>
        </header>
        <div className="ao-dialog-toolbar">
          <label className="ao-work-search">
            <Search size={15} aria-hidden="true" />
            <input ref={searchRef} type="search" value={query} aria-label="搜索工作"
              placeholder="搜索会话、运行或状态…" onChange={(event) => setQuery(event.currentTarget.value)} />
          </label>
          <div className="ao-filter-group" aria-label="筛选工作状态">
            <SlidersHorizontal size={14} aria-hidden="true" />
            {filters.map((filter) => <button type="button" key={filter.id} aria-pressed={workFilter === filter.id}
              onClick={() => setWorkFilter(filter.id)}>{filter.label}<span>{filter.count}</span></button>)}
          </div>
        </div>
        <div className="ao-dialog-summary" role="status">
          <span>{normalizedQuery ? `“${query.trim()}” 的匹配结果` : '已归属当前 Agent 的任务'}</span>
          <strong>{visibleWork.length}</strong>
        </div>
        <div className="ao-work-list">
          {!visibleWork.length && <div className="ao-dialog-empty">
            <CircleDashed size={20} aria-hidden="true" />
            <strong>{drawerItems.length ? '没有匹配的工作' : '没有可验证归属的工作'}</strong>
            <p>{drawerItems.length ? '调整搜索词或状态筛选后再试。' : '未关联当前 Agent 的会话、运行或任务 Subagent 不会显示在这里。'}</p>
          </div>}
          {visibleWork.map((item) => <button type="button" className="ao-work-row" key={item.key}
            aria-label={`打开工作 ${item.title}`} onClick={() => openWorkTarget(item.target)}>
            <span className="ao-work-code">{item.code}</span>
            <span className="ao-work-title"><strong>{item.title}</strong><small>{item.meta}</small></span>
            <span className="ao-status-with-icon" data-category={item.category}>
              <WorkStatusIcon status={item.status} category={item.category} />{item.statusLabel}
            </span>
            <ChevronRight size={16} aria-hidden="true" />
          </button>)}
        </div>
      </div>
    </div>}
  </section>;
}
