import { ChevronRight, CircleAlert, RefreshCw, UsersRound } from 'lucide-react';
import { AssistantAvatar } from '../../components/AssistantAvatar';
import { BUDDY_ROLE_COLORS, type SessionSnapshot } from '../../types/buddy';
import type {
  QuickPanelAgentState,
  QuickPanelRecentSession,
  QuickPanelSnapshotV1,
  QuickPanelSessionState,
} from './quickPanelContract';

interface RecentAgentsProps {
  snapshot: QuickPanelSnapshotV1 | null;
  buddySessions?: SessionSnapshot[];
  loading: boolean;
  error: string | null;
  onOpenAgent: (snapshot: QuickPanelSnapshotV1) => void;
  onOpenSession: (snapshot: QuickPanelSnapshotV1, session: QuickPanelRecentSession) => void;
  onRefresh: () => void;
}

const stateLabels: Record<QuickPanelAgentState | QuickPanelSessionState, string> = {
  idle: '空闲',
  running: '运行中',
  waiting: '等待确认',
  error: '异常',
  completed: '已完成',
};

function relativeTime(value: string) {
  const delta = Date.now() - Date.parse(value);
  if (!Number.isFinite(delta) || delta < 0) return '';
  if (delta < 60_000) return '刚刚';
  if (delta < 3_600_000) return `${Math.floor(delta / 60_000)} 分钟前`;
  if (delta < 86_400_000) return `${Math.floor(delta / 3_600_000)} 小时前`;
  return `${Math.floor(delta / 86_400_000)} 天前`;
}

function AgentRow({ snapshot, onOpenAgent }: {
  snapshot: QuickPanelSnapshotV1;
  onOpenAgent: RecentAgentsProps['onOpenAgent'];
}) {
  const agent = snapshot.main_agent;
  if (!agent) {
    return <div className="tray-agent-empty">
      <UsersRound size={17} />
      <span><strong>尚未选择主 Agent</strong><small>在主窗口中配置可对话的 Agent</small></span>
    </div>;
  }
  const active = snapshot.recent_sessions.find(({ id }) => id === agent.active_session_id);
  const state = agent.state === 'waiting' ? 'waiting' : agent.state === 'error' ? 'failed'
    : agent.state === 'running' && active?.state === 'running' && snapshot.context.state === 'connected'
      ? agent.activity ?? 'thinking' : agent.activity === 'success' ? 'success' : 'idle';
  return <button type="button" className="tray-agent-row" data-current="true"
    onClick={() => onOpenAgent(snapshot)}
    aria-label={`打开主 Agent ${agent.name}${active ? `，会话 ${active.title}` : ''}`}>
    <AssistantAvatar avatar={agent.avatar} skin={agent.skin} state={state} size={28} />
    <span className="tray-agent-copy">
      <strong>{agent.name}</strong>
      <small>{active?.title || '开始新的主 Agent 对话'}</small>
    </span>
    <span className="tray-agent-status" data-state={agent.state}>
      <i aria-hidden />{stateLabels[agent.state]}
    </span>
    <ChevronRight size={14} aria-hidden />
  </button>;
}

function SessionRow({ session, active, onSelect }: {
  session: QuickPanelRecentSession;
  active: boolean;
  onSelect: () => void;
}) {
  return <button type="button" className="tray-session-row" data-active={active || undefined}
    aria-current={active ? 'page' : undefined} onClick={onSelect}>
    <span className="tray-session-title">
      <strong title={session.title}>{session.title}</strong>
      <small>
        {relativeTime(session.updated_at)}
        {session.subagent_count > 0 ? ` · ${session.subagent_count} 个 subagent` : ''}
      </small>
    </span>
    <span className="tray-agent-status" data-state={session.state}>
      <i aria-hidden />{stateLabels[session.state]}
    </span>
  </button>;
}

export function RecentAgents({ snapshot, buddySessions = [], loading, error, onOpenAgent, onOpenSession, onRefresh }: RecentAgentsProps) {
  const agent = snapshot?.main_agent;
  const sessions = [...(snapshot?.recent_sessions ?? [])]
    .sort((left, right) => Date.parse(right.updated_at) - Date.parse(left.updated_at));
  return <section className="tray-recent" aria-label="最近的 Agent">
    <div className="tray-section-heading">
      <div>
        <span>最近的 Agent</span>
        {snapshot && <small title={snapshot.context.context_id}>{snapshot.context.display_name}</small>}
      </div>
      <button type="button" onClick={onRefresh} disabled={loading} aria-label="刷新最近 Agent" title="刷新">
        <RefreshCw size={13} className={loading ? 'tray-spinning' : undefined} />
      </button>
    </div>

    {error && <div className="tray-inline-state" data-tone="error" role="alert">
      <CircleAlert size={14} /><span>{error}</span>
    </div>}

    {!snapshot && !error && <div className="tray-inline-state">
      <RefreshCw size={14} className={loading ? 'tray-spinning' : undefined} />
      <span>{loading ? '正在读取主窗口状态…' : '打开主窗口后显示最近的 Agent'}</span>
    </div>}

    {snapshot && <div className="tray-agent-group">
      <AgentRow snapshot={snapshot} onOpenAgent={onOpenAgent} />
      {agent && sessions.length > 0 && <div className="tray-session-list" aria-label={`${agent.name} 的最近会话`}>
        {sessions.slice(0, 4).map((session) => <SessionRow key={session.id} session={session}
          active={session.id === agent.active_session_id}
          onSelect={() => onOpenSession(snapshot, session)} />)}
      </div>}
      {agent && sessions.length === 0 && <p className="tray-session-empty">暂无会话，点击上方主 Agent 新建对话。</p>}
    </div>}

    {buddySessions.length > 0 && <div className="mt-2 flex flex-wrap gap-1.5" aria-label="DCC Buddy 活跃会话">
      {buddySessions.slice(0, 4).map((session) => <span key={session.session}
        className="inline-flex items-center gap-1 rounded border border-[#2a2a32] bg-[#18181c] px-1.5 py-0.5 font-mono text-[10px] text-[#d4d4d8]">
        <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: BUDDY_ROLE_COLORS[session.role] }} />
        <span>{session.label}</span>
        <small className="text-[#8e8e93]">{session.status}</small>
      </span>)}
    </div>}
  </section>;
}
