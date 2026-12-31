import { Plus, Search, Send } from 'lucide-react';
import { ChatIcon, PinIcon } from '@auroraview/icons/ui';
import { useRef, useState, type ReactNode } from 'react';
import { useVirtualWindow } from '../../../hooks/useVirtualWindow';
import { pinMainAgentFirst } from './agentOrdering';
import AgentAvatar from './Avatar';
import type { PersonaState } from '../../../vendor/conversation/Persona';
import { hasRuntimeProvider, supportsCueMeshConversation } from './chatRequests';
import type { Agent, AgentRuntime, Session } from './client';

const timestamp = new Intl.DateTimeFormat('zh-CN', { month: 'short', day: 'numeric' });
type DesktopRoute = 'dcc' | 'plugins' | 'artifacts' | 'daemon';
export type AgentForkAvailability = 'unknown' | 'available' | 'unavailable';

export interface WorkspaceSidebarProps {
  agents: Agent[];
  runtimes?: AgentRuntime[];
  mainAgentId?: string;
  workbuddyLocalAgentIds: ReadonlySet<string>;
  agentId: string;
  sessions: Session[];
  subagentSessionIds?: ReadonlySet<string>;
  sessionId: string;
  query: string;
  locked: boolean;
  navigationLocked?: boolean;
  connected: boolean;
  workingAgentIds: ReadonlySet<string>;
  activity?: PersonaState;
  tools: ReactNode;
  onDesktopNavigate?: (route: DesktopRoute) => void;
  onSelectMainAgent?: (agent: Agent) => void;
  onForkAgent?: (agent: Agent) => void;
  forkAgentAvailability?: AgentForkAvailability;
  forkAgentPending?: boolean;
  forkAgentDisabled?: boolean;
  forkAgentDisabledReason?: string;
  onSearch: (query: string) => void;
  onAgent: (agent: Agent) => void;
  onSession: (id: string) => void;
  onNew: () => void;
}

export default function WorkspaceSidebar({ agents, runtimes, mainAgentId, agentId, sessions, sessionId, query, locked, navigationLocked = locked,
  subagentSessionIds, workbuddyLocalAgentIds, connected, workingAgentIds, activity, tools, onDesktopNavigate, onSelectMainAgent,
  onForkAgent, forkAgentAvailability = 'unknown', forkAgentPending = false, forkAgentDisabled = false,
  forkAgentDisabledReason, onSearch, onAgent, onSession, onNew }: WorkspaceSidebarProps) {
  const [searchOpen, setSearchOpen] = useState(false);
  const ordered = pinMainAgentFirst(agents, mainAgentId);
  const mainAgent = mainAgentId ? ordered.find(({ id }) => id === mainAgentId) : undefined;
  const term = query.trim().toLowerCase();
  const visibleAgents = ordered.filter(({ id, name, description }) => id !== mainAgent?.id
    && [name, id, description].some((part) => part?.toLowerCase().includes(term)));
  const runtimeFor = (agent: Agent) => runtimes?.find((item) => item.agent_id === agent.id);
  const isConfiguredChatAgent = (agent: Agent) => !workbuddyLocalAgentIds.has(agent.id)
    && supportsCueMeshConversation(agent, runtimeFor(agent));
  const conversationAgents = ordered.filter(isConfiguredChatAgent);
  const alternativeAgents = conversationAgents.filter(({ id }) => id !== mainAgent?.id);
  const localWorkBuddy = visibleAgents.find((agent) => !isConfiguredChatAgent(agent)
    && runtimeFor(agent)?.entrypoints?.acp?.transport === 'workbuddy-http-acp');
  const configurationAgents = visibleAgents.filter((agent) => !isConfiguredChatAgent(agent) && agent.id !== localWorkBuddy?.id);
  const forkUnavailable = forkAgentAvailability === 'unavailable';
  const forkStatus = forkAgentPending
    ? '正在复制文本历史并创建新会话。'
    : forkAgentDisabled
      ? forkAgentDisabledReason || '当前会话不能复制历史。'
      : forkAgentAvailability === 'available'
        ? '复制能力已验证；可携带用户与助手文本，附件、权限和设置不会随之迁移。'
        : forkAgentAvailability === 'unavailable'
          ? '当前网关未提供复制文本历史能力。'
          : '后端未提供只读能力探测接口；可明确尝试执行，若返回 404/405 将标记为不可用。';
  const visibleSessions = sessions.filter((session) => (!mainAgent || session.agent_id === mainAgent.id)
    && !subagentSessionIds?.has(session.id)
    && (!term || [session.title, session.id].some((part) => part?.toLowerCase().includes(term))));
  const sidebarScrollRef = useRef<HTMLDivElement>(null);
  const selectedSessionIdx = visibleSessions.findIndex((s) => s.id === sessionId);
  const sessionWindow = useVirtualWindow({
    scrollRef: sidebarScrollRef,
    itemCount: visibleSessions.length,
    estimatedItemHeight: 46,
    threshold: 30,
    overscan: 6,
    resetKey: mainAgent?.id ?? 'all',
    alwaysIncludeIndex: selectedSessionIdx >= 0 ? selectedSessionIdx : null,
  });
  return <aside className="cm-history" aria-label="Agent 侧栏">
    <header className="cm-sidebar-toolbar" aria-label="会话操作">
      <button type="button" className="cm-icon cm-sidebar-search-toggle" aria-label="搜索 Agent 或会话"
        aria-expanded={searchOpen || !!query} aria-controls="cm-sidebar-search"
        onClick={() => setSearchOpen((open) => !open)}><Search size={16} /></button>
      <button type="button" className="cm-icon cm-new-chat" aria-label="新对话" title="新对话"
        disabled={locked || !mainAgentId} onClick={onNew}><Plus size={17} /></button>
    </header>
    {(searchOpen || query) && <label className="cm-history-search" id="cm-sidebar-search"><Search size={14} />
      <input autoFocus aria-label="搜索 Agent 或会话" placeholder="搜索 Agent 或会话" value={query}
        onChange={(event) => onSearch(event.target.value)} />
    </label>}
    <div ref={sidebarScrollRef} className="cm-sidebar-scroll">
      {mainAgent && <nav className="cm-primary-agent" aria-label="主 Agent">
        <button type="button" className="cm-main-agent" data-main-agent="true"
          data-local-connector={!hasRuntimeProvider(runtimes?.find((item) => item.agent_id === mainAgent.id))
            && workbuddyLocalAgentIds.has(mainAgent.id) ? 'true' : undefined}
          aria-current={mainAgent.id === agentId || undefined} disabled={navigationLocked} onClick={() => onAgent(mainAgent)}>
          <span className="cm-main-agent-avatar">
            <AgentAvatar animate identity={mainAgent} avatar={mainAgent.avatar} working={workingAgentIds.has(mainAgent.id)}
              state={mainAgent.id === agentId ? activity : 'idle'} />
          </span>
          <span className="cm-main-agent-copy">
            <strong title={mainAgent.name || mainAgent.id}>{mainAgent.name || mainAgent.id}</strong>
            <small className="cm-main-agent-label"><PinIcon decorative size={10} />主 Agent</small>
          </span>
        </button>
        <div className="cm-main-agent-actions" aria-label="主 Agent 管理">
          <button type="button" className="cm-runtime-switch" disabled
            title="当前网关未提供将同一主 Agent 的原会话迁移到另一执行端的 API">
            <span>执行端切换</span><small>未提供</small>
          </button>
          {alternativeAgents.length > 0 && onSelectMainAgent ? <details className="cm-main-agent-switcher">
            <summary>切换主 Agent <span>{onForkAgent ? '独立或复制' : '独立会话'}</span></summary>
            <p>{onForkAgent
              ? '独立会话会保留当前时间线；复制会创建新会话并携带用户与助手文本。附件、权限、DCC 上下文、审批和设置不会迁移。'
              : '只更换主 Agent，当前会话会保留。所选 Agent 使用自己的独立会话，历史不会迁移。'}</p>
            {onForkAgent && <p className="cm-agent-fork-status" role="status" aria-live="polite"
              data-state={forkAgentPending ? 'pending' : forkAgentDisabled ? 'disabled' : forkAgentAvailability}>{forkStatus}</p>}
            <div role="group" aria-label="选择主 Agent">
              {conversationAgents.map((agent) => {
                const current = agent.id === mainAgent.id;
                return <div className="cm-agent-switch-option" key={agent.id} data-current={current || undefined}>
                  <button type="button" className="cm-agent-session-switch" aria-current={current || undefined}
                    disabled={locked} onClick={() => { if (!current) onSelectMainAgent(agent); }}>
                    <strong>{agent.name || agent.id}</strong><small>{current ? '当前主 Agent' : '独立会话'}</small>
                  </button>
                  {onForkAgent && !current && <button type="button" className="cm-agent-fork-action"
                    data-fork-agent={agent.id} aria-label={`将当前会话文本复制到 ${agent.name || agent.id} 的新会话`}
                    aria-busy={forkAgentPending || undefined} title={forkStatus}
                    disabled={locked || forkAgentPending || forkAgentDisabled || forkUnavailable}
                    onClick={() => onForkAgent(agent)}>复制文本历史到新会话</button>}
                </div>;
              })}
            </div>
          </details> : <span className="cm-main-agent-single">仅有一个可用主 Agent</span>}
        </div>
      </nav>}
      {!mainAgent && <nav className="cm-agent-roster" aria-label="Agent 名单">
        <h2 className="cm-history-heading">Agent 配置</h2>
        {visibleAgents.map((agent) => {
          const runtime = runtimeFor(agent);
          const isWorkBuddyLocal = !hasRuntimeProvider(runtime) && workbuddyLocalAgentIds.has(agent.id);
          const chatReady = supportsCueMeshConversation(agent, runtime);
          const working = workingAgentIds.has(agent.id);
          return <button key={agent.id} type="button" className="cm-roster-item"
            data-local-connector={isWorkBuddyLocal ? 'true' : undefined}
            aria-label={isWorkBuddyLocal ? `${agent.name || agent.id}，打开连接与文本提交面板` : undefined}
            aria-current={agent.id === agentId || undefined} disabled={locked} onClick={() => onAgent(agent)}>
            <span className="cm-roster-avatar"><AgentAvatar identity={agent} avatar={agent.avatar} working={working} state={agent.id === agentId ? activity : 'idle'} /></span>
            <span className="cm-roster-identity">
              <strong title={agent.name || agent.id}>{agent.name || agent.id}</strong>
              <small className="cm-roster-meta">
                {working && <span>工作中</span>}
                {isWorkBuddyLocal
                  ? <span className="cm-local-connector-label" title="仅提交文本；无流式回复，账号历史不关联单次提交">
                      <Send size={10} aria-hidden />文本提交 · 无实时回复
                    </span>
                  : !working && <span>{!chatReady ? '工具与配置' : agent.description || '专用 Agent'}</span>}
              </small>
            </span>
          </button>;
        })}
        {!visibleAgents.length && <p className="cm-sidebar-empty">{term ? '没有匹配的 Agent'
          : connected ? '网关尚未配置可对话的主 Agent' : '等待连接网关'}</p>}
      </nav>}
      {mainAgent && localWorkBuddy && <div className="cm-agent-config-list">
        <button type="button" className="cm-workbuddy-setup" disabled={locked}
          onClick={() => onAgent(localWorkBuddy)}>
          <strong>{localWorkBuddy.name || 'WorkBuddy'} · 本机 ACP</strong>
          <small>启动并登录</small>
        </button>
      </div>}
      {mainAgent && configurationAgents.length > 0 && <details className="cm-agent-config-list">
        <summary>其他 Agent 配置 <span>{configurationAgents.length}</span></summary>
        <p>这些条目不能作为当前主对话运行时，打开后仅进入各自配置。</p>
        <div>{configurationAgents.map((agent) => <button type="button" key={agent.id}
          data-local-connector={workbuddyLocalAgentIds.has(agent.id) ? 'true' : undefined} disabled={locked}
          aria-label={workbuddyLocalAgentIds.has(agent.id) ? `${agent.name || agent.id}，打开连接与文本提交面板` : undefined}
          onClick={() => onAgent(agent)}><strong>{agent.name || agent.id}</strong><small>配置</small></button>)}</div>
      </details>}
      <nav className="cm-history-list" aria-label="主 Agent 会话">
        <h2 className="cm-history-heading" title="后端未提供父子关系的记录按当前主 Agent 归属显示">主 Agent 会话</h2>
        {!visibleSessions.length && <p>{term ? '没有匹配的会话' : mainAgent ? '此主 Agent 暂无会话' : '暂无主 Agent'}</p>}
        {sessionWindow.virtualized && sessionWindow.topSpacerPx > 0 && (
          <div style={{ height: sessionWindow.topSpacerPx }} aria-hidden="true" />
        )}
        {visibleSessions.slice(sessionWindow.startIndex, sessionWindow.endIndex).map((item) => <button type="button" key={item.id} disabled={navigationLocked}
          title="仅排除后端已确认的子会话；后端未提供该会话的独立父子字段"
          aria-current={sessionId === item.id ? 'page' : undefined} onClick={() => onSession(item.id)}>
          <ChatIcon decorative size={14} />
          <span><strong title={item.title || item.id}>{item.title || '会话 ' + item.id.slice(-8)}</strong>
            <small>{[agents.find(({ id }) => id === item.agent_id)?.name || item.agent_id, timestamp.format(new Date(item.updated_at))].join(' · ')}</small></span>
        </button>)}
        {sessionWindow.virtualized && sessionWindow.bottomSpacerPx > 0 && (
          <div style={{ height: sessionWindow.bottomSpacerPx }} aria-hidden="true" />
        )}
      </nav>
    </div>
    {tools}
    {onDesktopNavigate && <details className="cm-workspace-menu">
      <summary aria-label="打开工作区导航"><span>工作区</span><span aria-hidden>⌄</span></summary>
      <div className="cm-workspace-routes">
        <button type="button" onClick={() => onDesktopNavigate('dcc')}>DCC 工作区</button>
        <button type="button" onClick={() => onDesktopNavigate('plugins')}>插件市场</button>
        <button type="button" onClick={() => onDesktopNavigate('artifacts')}>产物</button>
        <button type="button" onClick={() => onDesktopNavigate('daemon')}>服务状态</button>
      </div>
    </details>}
  </aside>;
}
