import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import CueMeshAvatar from './Avatar';
import type { Agent, DccReadScope, SubagentChild, SubagentPendingApproval, SubagentState, SubagentSuggestion } from './client';

const statusLabels: Record<string, string> = {
  queued: '排队中',
  starting: '启动中',
  running: '运行中',
  retry_wait: '等待重试',
  cancel_requested: '正在停止',
  completed: '已完成',
  succeeded: '已完成',
  failed: '失败',
  cancelled: '已停止',
  canceled: '已停止',
};

const cancellableStatuses = new Set(['queued', 'running', 'retry_wait']);
const maxApprovalTimerDelay = 2_147_000_000;

export interface SubagentActivityProps {
  state: SubagentState | null | undefined;
  agents: readonly Agent[];
  compact?: boolean;
  selectedSessionId?: string;
  loading?: boolean;
  error?: string | null;
  locked?: boolean;
  proposalLocked?: boolean;
  navigationLocked?: boolean;
  resultSessionIds?: ReadonlySet<string>;
  onOpenSession: (sessionId: string) => void;
  onStartProposal: (proposalId: string) => void;
  onCancelRun: (runId: string) => void;
}

type AgentDirectory = ReadonlyMap<string, Agent>;

const panelStyle: CSSProperties = {
  display: 'grid',
  minWidth: 0,
  gap: '0.8rem',
  padding: '0.9rem',
  border: '1px solid var(--cm-edge, #2b3034)',
  borderRadius: '0.65rem',
  background: 'var(--cm-panel, #141718)',
  color: 'var(--cm-text, #e0e6e5)',
  fontFamily: 'inherit',
  overflowWrap: 'anywhere',
};

const sectionStyle: CSSProperties = {
  display: 'grid',
  minWidth: 0,
  gap: '0.55rem',
};

const sectionHeadingStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '0.65rem',
  margin: 0,
  color: 'var(--cm-text, #e0e6e5)',
  fontSize: '0.8rem',
  fontWeight: 650,
};

const mutedStyle: CSSProperties = {
  margin: 0,
  color: 'var(--cm-muted, #98a19f)',
  fontSize: '0.74rem',
  lineHeight: 1.55,
};

const listStyle: CSSProperties = {
  display: 'grid',
  minWidth: 0,
  gap: '0.5rem',
  margin: 0,
  padding: 0,
  listStyle: 'none',
};

const cardStyle: CSSProperties = {
  minWidth: 0,
  border: '1px solid var(--cm-edge, #2b3034)',
  borderRadius: '0.55rem',
  background: 'var(--cm-surface, #181c1d)',
};

const quietButtonStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: '0.35rem',
  minHeight: '2rem',
  padding: '0.35rem 0.55rem',
  border: '1px solid var(--cm-edge, #2b3034)',
  borderRadius: '0.42rem',
  background: 'var(--cm-surface, #181c1d)',
  color: 'var(--cm-text, #e0e6e5)',
  font: 'inherit',
  fontSize: '0.73rem',
  cursor: 'pointer',
};

const primaryButtonStyle: CSSProperties = {
  ...quietButtonStyle,
  borderColor: 'var(--cm-accent, #d6eea5)',
  background: 'var(--cm-accent, #d6eea5)',
  color: '#20291c',
  fontWeight: 650,
};

const approvalBadgeStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: '0.28rem',
  padding: '0.14rem 0.42rem',
  border: '1px solid #76684e',
  borderRadius: '999px',
  background: '#2d2821',
  color: '#f0c879',
  fontSize: '0.65rem',
  fontWeight: 650,
  whiteSpace: 'nowrap',
};

const compactPanelStyle: CSSProperties = {
  display: 'grid',
  minWidth: 0,
  gap: '0.45rem',
  color: 'var(--cm-text, #e0e6e5)',
  fontFamily: 'inherit',
  overflowWrap: 'anywhere',
};

const compactSummaryStyle: CSSProperties = {
  display: 'flex',
  minHeight: '2rem',
  alignItems: 'center',
  gap: '0.45rem',
  padding: '0.2rem 0.1rem',
  color: 'var(--cm-muted, #98a19f)',
  fontSize: '0.72rem',
  cursor: 'pointer',
  listStyle: 'none',
};

const compactListStyle: CSSProperties = {
  ...listStyle,
  gap: '0.3rem',
  maxHeight: '24rem',
  overflowY: 'auto',
};

const compactCardStyle: CSSProperties = {
  ...cardStyle,
  overflow: 'hidden',
  background: 'transparent',
};

const compactSelectedCardStyle: CSSProperties = {
  borderColor: 'var(--cm-accent, #d6eea5)',
  background: 'var(--cm-active, #252528)',
};

const compactRowStyle: CSSProperties = {
  display: 'grid',
  flex: '1 1 auto',
  minWidth: 0,
  gridTemplateColumns: '1.8rem minmax(0, 1fr) auto',
  alignItems: 'center',
  gap: '0.45rem',
  padding: '0.45rem 0.5rem',
  border: 0,
  background: 'transparent',
  color: 'inherit',
  font: 'inherit',
  textAlign: 'left',
  cursor: 'pointer',
};

export default function SubagentActivity({
  state,
  agents,
  compact = false,
  selectedSessionId,
  loading = false,
  error,
  locked = false,
  proposalLocked = false,
  navigationLocked = false,
  resultSessionIds,
  onOpenSession,
  onStartProposal,
  onCancelRun,
}: SubagentActivityProps) {
  const directory = useMemo<AgentDirectory>(
    () => new Map(agents.map((agent) => [agent.id, agent])),
    [agents],
  );
  const children = state?.children ?? [];
  const [expanded, setExpanded] = useState(true);
  const [approvalClockRevision, setApprovalClockRevision] = useState(0);
  const approvalNow = Date.now();
  const proposal = state?.proposal ?? null;
  const hasVisibleContent = children.length > 0 || !!proposal?.children.length || !!state?.parent;

  useEffect(() => {
    const now = Date.now();
    const nextExpiry = nextPendingApprovalExpiry(children, now);
    if (nextExpiry === undefined) return;
    const delay = Math.min(maxApprovalTimerDelay, Math.max(0, nextExpiry - now));
    const timer = setTimeout(() => setApprovalClockRevision((revision) => revision + 1), delay);
    return () => clearTimeout(timer);
  }, [children, approvalClockRevision]);

  if (compact) {
    return <CompactSubagentActivity
      children={children}
      directory={directory}
      approvalNow={approvalNow}
      selectedSessionId={selectedSessionId}
      loading={loading}
      error={error}
      locked={locked}
      navigationLocked={navigationLocked}
      onOpenSession={onOpenSession}
      onCancelRun={onCancelRun}
    />;
  }

  if (!hasVisibleContent && !error) return null;

  return <section className="cm-subagent-activity" aria-label="子 Agent 活动" aria-busy={loading || undefined} style={panelStyle}>
    <header style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '0.75rem' }}>
      <div style={{ display: 'grid', minWidth: 0, gap: '0.18rem' }}>
        <span style={{ color: 'var(--cm-muted, #98a19f)', fontSize: '0.64rem', letterSpacing: '0.08em' }}>SUB-AGENTS</span>
        <h2 style={{ margin: 0, fontSize: '0.98rem', fontWeight: 650 }}>子 Agent 活动</h2>
      </div>
      {state?.parent && <button type="button" aria-label="返回上级会话" disabled={navigationLocked}
        style={quietButtonStyle} onClick={() => onOpenSession(state.parent!.session_id)}>
        <span aria-hidden="true">←</span>返回上级
      </button>}
    </header>

    {error && <p role="alert" style={{ ...mutedStyle, padding: '0.45rem 0.55rem', border: '1px solid #553632', borderRadius: '0.4rem', background: '#342522', color: '#ffc3b4' }}>{error}</p>}
    {!!state?.parent?.effective_skill_ids?.length && <p style={mutedStyle}>本子会话的技能指导：{state.parent.effective_skill_ids.join('、')}</p>}
    {state?.parent && <p style={mutedStyle}>{dccScopeLabel(state.parent.dcc_read_scope)}。写操作仍需返回父会话审批。</p>}

    {children.length > 0 && <details aria-label="子任务" open={expanded} onToggle={(event) => setExpanded(event.currentTarget.open)}>
        <summary style={{ ...sectionHeadingStyle, cursor: 'pointer', marginBottom: expanded ? '0.55rem' : 0 }}>
          <span>子任务</span><span style={{ color: 'var(--cm-muted, #98a19f)', fontSize: '0.68rem', fontWeight: 500 }}>{children.length} 个 <span aria-hidden="true">{expanded ? '⌄' : '›'}</span></span>
        </summary>
        <ul style={listStyle}>{children.map((child) => <ChildActivity key={`${child.session_id}:${child.proposal_id}:${child.run_id}`}
          child={child} directory={directory} approvalNow={approvalNow} navigationLocked={navigationLocked} locked={locked || !!child.stopDisabled}
          hasFollowupResult={resultSessionIds?.has(child.session_id) === true}
          onOpenSession={onOpenSession} onCancelRun={onCancelRun} />)}</ul>
      </details>
    }

    {proposal?.children.length ? <ProposalActivity proposal={proposal} directory={directory} locked={locked}
      proposalLocked={proposalLocked} onStartProposal={onStartProposal} /> : null}
  </section>;
}

function CompactSubagentActivity({
  children,
  directory,
  approvalNow,
  selectedSessionId,
  loading,
  error,
  locked,
  navigationLocked,
  onOpenSession,
  onCancelRun,
}: {
  children: readonly SubagentChild[];
  directory: AgentDirectory;
  approvalNow: number;
  selectedSessionId: string | undefined;
  loading: boolean;
  error: string | null | undefined;
  locked: boolean;
  navigationLocked: boolean;
  onOpenSession: (sessionId: string) => void;
  onCancelRun: (runId: string) => void;
}) {
  const [expanded, setExpanded] = useState(true);
  if (children.length === 0 && !error) return null;

  const approvalCount = children.reduce((count, child) => count
    + livePendingApprovals(child.pending_approvals, child.session_id, approvalNow).length, 0);

  return <section className="cm-subagent-activity cm-subagent-activity-compact"
    aria-label="子 Agent 活动" aria-busy={loading || undefined} style={compactPanelStyle}>
    {error && <p role="alert" style={{ ...mutedStyle, padding: '0.42rem 0.5rem', border: '1px solid #553632', borderRadius: '0.4rem', background: '#342522', color: '#ffc3b4' }}>{error}</p>}
    {children.length > 0 && <details aria-label="子智能体列表" open={expanded}
      onToggle={(event) => setExpanded(event.currentTarget.open)}>
      <summary style={compactSummaryStyle}>
        <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {children.length} 个子会话
        </span>
        {approvalCount > 0 && <span style={{ color: '#f0c879', whiteSpace: 'nowrap' }}>{approvalCount} 个待审批</span>}
        <span aria-hidden="true" style={{ marginLeft: 'auto', color: 'var(--cm-subtle, #626268)' }}>{expanded ? '⌄' : '›'}</span>
      </summary>
      <ul style={compactListStyle} data-testid="compact-subagent-list">
        {children.map((child) => <CompactChildActivity
          key={`${child.session_id}:${child.proposal_id}:${child.run_id}`}
          child={child}
          directory={directory}
          approvalNow={approvalNow}
          selected={!!selectedSessionId && child.session_id === selectedSessionId}
          navigationLocked={navigationLocked}
          locked={locked || !!child.stopDisabled}
          onOpenSession={onOpenSession}
          onCancelRun={onCancelRun}
        />)}
      </ul>
    </details>}
  </section>;
}

function CompactChildActivity({ child, directory, approvalNow, selected, navigationLocked, locked, onOpenSession, onCancelRun }: {
  child: SubagentChild;
  directory: AgentDirectory;
  approvalNow: number;
  selected: boolean;
  navigationLocked: boolean;
  locked: boolean;
  onOpenSession: (sessionId: string) => void;
  onCancelRun: (runId: string) => void;
}) {
  const identity = resolveIdentity(child.agent_id, child.label, directory);
  const accessibleName = identity.label ? `${identity.name}（${identity.label}）` : identity.name;
  const status = child.status?.trim() || null;
  const normalizedStatus = status?.toLowerCase() ?? null;
  const working = normalizedStatus === 'running';
  const cancellable = normalizedStatus ? cancellableStatuses.has(normalizedStatus) : false;
  const pendingApprovals = livePendingApprovals(child.pending_approvals, child.session_id, approvalNow);
  const approvalSummary = pendingApprovals.length
    ? `，${pendingApprovals.length} 个请求等待审批` : '';
  const selectedSummary = selected ? '，当前选中' : '';
  const secondary = identity.label ?? shortId(child.session_id);

  return <li data-session-id={child.session_id} data-selected={selected ? 'true' : undefined}
    style={selected ? { ...compactCardStyle, ...compactSelectedCardStyle } : compactCardStyle}>
    <div style={{ display: 'flex', minWidth: 0, alignItems: 'stretch' }}>
      <button type="button" aria-current={selected ? 'page' : undefined}
        aria-label={`打开 ${accessibleName} 的独立会话 ${child.session_id}${approvalSummary}${selectedSummary}`}
        disabled={navigationLocked} onClick={() => onOpenSession(child.session_id)}
        style={{ ...compactRowStyle, opacity: navigationLocked ? 0.62 : 1 }}>
        <AgentIdentity identity={identity} working={working} compact />
        <span style={{ display: 'grid', minWidth: 0, gap: '0.1rem' }}>
          <strong style={{ overflow: 'hidden', color: 'var(--cm-text, #e0e6e5)', fontSize: '0.76rem', fontWeight: 620, textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{identity.name}</strong>
          <span title={`session ${child.session_id}`} style={{ overflow: 'hidden', color: 'var(--cm-muted, #98a19f)', fontSize: '0.66rem', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{secondary}</span>
        </span>
        <span style={{ display: 'grid', justifyItems: 'end', gap: '0.18rem' }}>
          <StatusBadge status={status} working={working} />
          {pendingApprovals.length > 0 && <PendingApprovalBadge approvals={pendingApprovals} />}
        </span>
      </button>
      {cancellable && <button type="button" aria-label={`停止 ${accessibleName} 的运行 ${child.run_id}`}
        title="停止运行" disabled={locked} onClick={() => onCancelRun(child.run_id)}
        style={{ ...quietButtonStyle, alignSelf: 'stretch', minWidth: '2rem', paddingInline: '0.45rem', borderWidth: '0 0 0 1px', borderRadius: 0, opacity: locked ? 0.48 : 1 }}>
        <span aria-hidden="true">■</span>
      </button>}
    </div>
  </li>;
}

function ChildActivity({ child, directory, approvalNow, navigationLocked, locked, hasFollowupResult, onOpenSession, onCancelRun }: {
  child: SubagentChild;
  directory: AgentDirectory;
  approvalNow: number;
  navigationLocked: boolean;
  locked: boolean;
  hasFollowupResult: boolean;
  onOpenSession: (sessionId: string) => void;
  onCancelRun: (runId: string) => void;
}) {
  const identity = resolveIdentity(child.agent_id, child.label, directory);
  const accessibleName = identity.label ? `${identity.name}（${identity.label}）` : identity.name;
  const status = child.status?.trim() || null;
  const normalizedStatus = status?.toLowerCase() ?? null;
  const working = normalizedStatus === 'running';
  const cancellable = normalizedStatus ? cancellableStatuses.has(normalizedStatus) : false;
  const pendingApprovals = livePendingApprovals(child.pending_approvals, child.session_id, approvalNow);
  const approvalSummary = pendingApprovals.length
    ? `，${pendingApprovals.length} 个请求等待审批` : '';

  return <li style={cardStyle}>
    <div style={{ display: 'flex', minWidth: 0, alignItems: 'stretch' }}>
      <button type="button" aria-label={`打开 ${accessibleName} 的独立会话 ${child.session_id}${approvalSummary}`} disabled={navigationLocked}
        style={{ display: 'grid', flex: 1, minWidth: 0, gridTemplateColumns: '2.35rem minmax(0, 1fr) auto', alignItems: 'center', gap: '0.6rem', padding: '0.58rem', border: 0, borderRadius: cancellable ? '0.55rem 0 0 0.55rem' : '0.55rem', background: 'transparent', color: 'inherit', font: 'inherit', textAlign: 'left', cursor: 'pointer' }}
        onClick={() => onOpenSession(child.session_id)}>
        <AgentIdentity identity={identity} working={working} />
        <span style={{ display: 'grid', minWidth: 0, gap: '0.2rem' }}>
          <span style={{ overflow: 'hidden', color: 'var(--cm-text, #e0e6e5)', fontSize: '0.78rem', fontWeight: 620, textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{identity.name}</span>
          <span style={{ color: 'var(--cm-muted, #98a19f)', fontSize: '0.66rem' }} title={`session ${child.session_id}`}>{identity.label ? `${identity.label} · ` : ''}独立会话 · {shortId(child.session_id)}</span>
          <span style={{ color: 'var(--cm-muted, #98a19f)', fontSize: '0.66rem' }}>{dccScopeLabel(child.dcc_read_scope)}</span>
          {!!child.effective_skill_ids?.length && <span style={{ color: 'var(--cm-muted, #98a19f)', fontSize: '0.66rem' }}>技能指导：{child.effective_skill_ids.join('、')}</span>}
        </span>
        <span style={{ display: 'grid', justifyItems: 'end', gap: '0.22rem' }}>
          <StatusBadge status={status} working={working} />
          {pendingApprovals.length > 0 && <PendingApprovalBadge approvals={pendingApprovals} />}
          {hasFollowupResult && <span style={{ color: 'var(--cm-muted, #98a19f)', fontSize: '0.65rem' }}>子会话有后续结果</span>}
          <span aria-hidden="true" style={{ color: 'var(--cm-muted, #98a19f)', fontSize: '0.9rem' }}>›</span>
        </span>
      </button>
      {cancellable && <button type="button" aria-label={`停止 ${accessibleName} 的运行 ${child.run_id}`} disabled={locked}
        style={{ ...quietButtonStyle, alignSelf: 'stretch', borderWidth: '0 0 0 1px', borderRadius: '0 0.55rem 0.55rem 0', paddingInline: '0.65rem' }}
        onClick={() => onCancelRun(child.run_id)}>
        <span aria-hidden="true">■</span>停止
      </button>}
    </div>
  </li>;
}

function ProposalActivity({ proposal, directory, locked, proposalLocked, onStartProposal }: {
  proposal: NonNullable<SubagentState['proposal']>;
  directory: AgentDirectory;
  locked: boolean;
  proposalLocked: boolean;
  onStartProposal: (proposalId: string) => void;
}) {
  const startable = proposal.children.length > 0;
  return <section aria-label="待启动的子任务方案" style={{ ...sectionStyle, paddingTop: '0.7rem', borderTop: '1px solid var(--cm-edge, #2b3034)' }}>
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.55rem' }}>
      <h3 style={sectionHeadingStyle}><span>待启动方案</span><span style={{ padding: '0.12rem 0.42rem', border: '1px solid var(--cm-edge, #2b3034)', borderRadius: '999px', color: 'var(--cm-muted, #98a19f)', fontSize: '0.64rem', fontWeight: 500 }}>未自动启动</span></h3>
      <button type="button" aria-label="启动子任务方案" disabled={locked || proposalLocked || !startable}
        style={{ ...primaryButtonStyle, opacity: locked || proposalLocked || !startable ? 0.48 : 1 }}
        onClick={() => onStartProposal(proposal.id)}>
        <span aria-hidden="true">▶</span>{startable ? '启动子任务' : '没有可启动任务'}
      </button>
    </div>
    {startable
      ? <ul style={listStyle}>{proposal.children.map((suggestion, index) => <ProposalSuggestionItem
        key={`${suggestion.agent_id}:${index}`} suggestion={suggestion} directory={directory} />)}</ul>
      : <p style={mutedStyle}>方案中没有子任务内容。</p>}
  </section>;
}

function ProposalSuggestionItem({ suggestion, directory }: { suggestion: SubagentSuggestion; directory: AgentDirectory }) {
  const identity = resolveIdentity(suggestion.agent_id, suggestion.label, directory);
  const detailAvailable = !!suggestion.instructions.trim() || suggestion.skill_ids.length > 0;
  return <li style={{ ...cardStyle, display: 'grid', gap: '0.5rem', padding: '0.62rem' }}>
    <div style={{ display: 'grid', gridTemplateColumns: '2rem minmax(0, 1fr)', alignItems: 'center', gap: '0.55rem' }}>
      <AgentIdentity identity={identity} working={false} compact />
      <div style={{ display: 'grid', minWidth: 0, gap: '0.15rem' }}>
        <strong style={{ fontSize: '0.76rem', fontWeight: 620 }}>{identity.name}</strong>
        <small style={{ color: 'var(--cm-muted, #98a19f)', fontSize: '0.65rem' }}>{suggestion.agent_id}</small>
      </div>
    </div>
    <p style={{ ...mutedStyle, color: 'var(--cm-text, #e0e6e5)', whiteSpace: 'pre-wrap' }}>{suggestion.task || '未提供服务说明'}</p>
    {detailAvailable && <details>
      <summary style={{ color: 'var(--cm-muted, #98a19f)', cursor: 'pointer', fontSize: '0.7rem' }}>查看指导与技能</summary>
      {suggestion.instructions.trim() && <p style={{ ...mutedStyle, marginTop: '0.4rem', whiteSpace: 'pre-wrap' }}>{suggestion.instructions}</p>}
      {!!suggestion.skill_ids.length && <div aria-label="建议技能" style={{ display: 'flex', flexWrap: 'wrap', gap: '0.3rem', marginTop: '0.4rem' }}>
        {suggestion.skill_ids.map((skillId) => <code key={skillId} style={{ padding: '0.12rem 0.35rem', border: '1px solid var(--cm-edge, #2b3034)', borderRadius: '0.3rem', color: 'var(--cm-muted, #98a19f)', fontSize: '0.65rem' }}>{skillId}</code>)}
      </div>}
    </details>}
  </li>;
}

function AgentIdentity({ identity, working, compact = false }: {
  identity: ReturnType<typeof resolveIdentity>;
  working: boolean;
  compact?: boolean;
}) {
  const size = compact ? '1.8rem' : '2.15rem';
  return <span aria-hidden="true" style={{ display: 'grid', flex: 'none', placeItems: 'center', width: size, height: size, border: '1px solid var(--cm-edge, #2b3034)', borderRadius: '0.45rem', background: 'var(--cm-panel, #141718)', overflow: 'hidden' }}>
    <CueMeshAvatar avatar={identity.avatar} working={working} />
  </span>;
}

function StatusBadge({ status, working }: { status: string | null; working: boolean }) {
  const label = statusLabel(status);
  return <span data-status={status ?? 'unknown'} style={{ display: 'inline-flex', alignItems: 'center', gap: '0.28rem', color: working ? 'var(--cm-accent, #d6eea5)' : 'var(--cm-muted, #98a19f)', fontSize: '0.66rem', whiteSpace: 'nowrap' }}>
    <span aria-hidden="true" style={{ width: '0.38rem', height: '0.38rem', borderRadius: '50%', background: 'currentColor' }} />{label}
  </span>;
}

function PendingApprovalBadge({ approvals }: { approvals: readonly SubagentPendingApproval[] }) {
  const latestExpiry = approvals.map(({ expires_at }) => expires_at).sort().at(-1);
  const runs = [...new Set(approvals.map(({ run_id }) => run_id))];
  return <span data-testid="subagent-pending-approval"
    title={`等待明确审批；运行 ${runs.join('、')}${latestExpiry ? `；最晚 ${latestExpiry}` : ''}`}
    style={approvalBadgeStyle}>
    <span aria-hidden="true" style={{ width: '0.38rem', height: '0.38rem', borderRadius: '50%', background: 'currentColor' }} />
    等待审批{approvals.length > 1 ? ` · ${approvals.length}` : ''}
  </span>;
}

function livePendingApprovals(
  approvals: unknown,
  sessionId: string,
  now: number,
) {
  if (!Array.isArray(approvals)) return [];
  return approvals.filter((approval): approval is SubagentPendingApproval => {
    if (!approval || typeof approval !== 'object') return false;
    const candidate = approval as Record<string, unknown>;
    const expiresAt = typeof candidate.expires_at === 'string'
      ? Date.parse(candidate.expires_at) : Number.NaN;
    return candidate.session_id === sessionId
      && typeof candidate.approval_id === 'string' && candidate.approval_id.trim().length > 0
      && typeof candidate.run_id === 'string' && candidate.run_id.trim().length > 0
      && Number.isFinite(expiresAt) && expiresAt > now;
  });
}

function nextPendingApprovalExpiry(children: readonly SubagentChild[], now: number) {
  let next = Number.POSITIVE_INFINITY;
  for (const child of children) {
    for (const approval of livePendingApprovals(child.pending_approvals, child.session_id, now)) {
      next = Math.min(next, Date.parse(approval.expires_at));
    }
  }
  return Number.isFinite(next) ? next : undefined;
}

function resolveIdentity(agentId: string, label: string | null | undefined, directory: AgentDirectory) {
  const agent = directory.get(agentId);
  const roleLabel = label?.trim() || null;
  const name = agent?.name?.trim() || roleLabel || agentId;
  return {
    name,
    label: roleLabel && roleLabel !== name ? roleLabel : null,
    avatar: agent?.avatar ?? null,
  };
}

function statusLabel(status: string | null) {
  if (!status) return '状态未知';
  return statusLabels[status.toLowerCase()] ?? status;
}

function shortId(id: string) {
  return id.length > 12 ? `…${id.slice(-8)}` : id;
}

function dccScopeLabel(scope: DccReadScope | null | undefined) {
  if (!scope) return 'DCC：未授权只读范围';
  if (typeof scope.app !== 'string' || !scope.app.trim()
    || typeof scope.instance_id !== 'string' || !scope.instance_id
    || typeof scope.gateway_id !== 'string' || !scope.gateway_id) {
    return 'DCC：范围数据无效，未授权';
  }
  return `DCC 只读：${scope.app} · 实例 ${scope.instance_id} · 网关 ${scope.gateway_id}`;
}
