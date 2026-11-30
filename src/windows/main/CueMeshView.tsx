import { invoke } from '@tauri-apps/api/core';
import { ChevronDown, Circle, Coins, ListChecks, MessageSquare, PanelRight, Plug, Plus, Search, Settings2, UsersRound, Waypoints } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { AgentWorkspace } from '@auroraview/agent-ui';
import type { LiveUnrealCanvas } from '../../api/liveCanvas';
import '@auroraview/agent-ui/styles.css';
import UsageView from './cuemesh/Usage';
import McpConnections from './cuemesh/McpConnections';
import CueMeshReports from './cuemesh/Reports';
import AgentAvatar from './cuemesh/Avatar';
import CueMeshSettings from './cuemesh/Settings';
import CueMeshInstances from './cuemesh/Instances';
import CueMeshBots from './cuemesh/Bots';
import { readReference, ReferencePicker, ReferencePreview } from './cuemesh/ReferenceImage';
import TeamWorkflows from './cuemesh/TeamWorkflows';
import WorkItems from './cuemesh/WorkItems';
import StudioPanel from './cuemesh/StudioPanel';
import CueMeshThread, { type PendingTurn } from './cuemesh/Thread';
import { errorMessage, primary, read, type Agent, type Connection, type DccInstance, type Message, type MessageHistory, type Run, type RunOptions, type RunOptionsCatalog, type Session, type SessionEventPage } from './cuemesh/client';
import { loadInstances, localDefaultAddress, localInstanceId, storeInstances, type RemoteInstance } from './cuemesh/instanceProfiles';
import './cuemesh/workbench.css';

type Tab = 'chat' | 'reports' | 'settings' | 'team' | 'usage' | 'mcp' | 'work';
const pageTitles = { reports: '汇报', settings: '设置', team: '团队', usage: '用量与费用', mcp: 'MCP 连接', work: '工作项' };
const settingsSections = [
  ['instances', '实例'], ['agents', 'Agent'], ['connectors', '连接器'],
  ['bots', 'Bot 自动化'], ['appearance', '外观'],
] as const;
type SettingsSection = typeof settingsSections[number][0];
const effortNames: Record<string, string> = { low: '低', medium: '中', high: '高', xhigh: '很高', max: '最高' };
const tierNames: Record<string, string> = { standard: '标准', fast: '快速' };
const instanceNames = { gui: 'GUI', standalone: 'Standalone' };
const emptyCatalog: RunOptionsCatalog = { models: [], efforts: [], tiers: [] };
const timestamp = new Intl.DateTimeFormat('zh-CN', { month: 'short', day: 'numeric' });

interface LocalEndpoint { base_url: string; token_required: boolean }

export default function CueMeshView({ onManageLocal, visible, requestedDcc, liveUnreal }: {
  onManageLocal: (section: 'agents' | 'connectors') => void; visible: boolean; requestedDcc?: { id: string };
  liveUnreal?: LiveUnrealCanvas;
}) {
  const [remoteInstances, setRemoteInstances] = useState(loadInstances);
  const [activeInstance, setActiveInstance] = useState<Pick<RemoteInstance, 'id' | 'name'>>();
  const [connectingId, setConnectingId] = useState<string>();
  const [localEndpoint, setLocalEndpoint] = useState<LocalEndpoint>();
  const [connection, setConnection] = useState<Connection | null>(null);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [templateIds, setTemplateIds] = useState<string[]>([]);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [agentId, setAgentId] = useState('');
  const [sessionId, setSessionId] = useState('');
  const [messages, setMessages] = useState<Message[]>([]);
  const [pending, setPending] = useState<PendingTurn>();
  const [activeRun, setActiveRun] = useState<string>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [studioRunning, setStudioRunning] = useState(false);
  const [tab, setTab] = useState<Tab>('chat');
  const [settingsSection, setSettingsSection] = useState<SettingsSection>('instances');
  const [openedTeamRun, setOpenedTeamRun] = useState<{ scope: string; id: string }>();
  const [panel, setPanel] = useState<'history' | 'conversation' | 'preview'>('conversation');
  const [inspector, setInspector] = useState(() => window.matchMedia('(min-width: 901px)').matches);
  const [approvalSlot, setApprovalSlot] = useState<HTMLDivElement | null>(null);
  const [query, setQuery] = useState('');
  const [catalog, setCatalog] = useState(emptyCatalog);
  const [options, setOptions] = useState<RunOptions>({});
  const [instances, setInstances] = useState<DccInstance[]>([]);
  const [instanceId, setInstanceId] = useState<string>();
  const [referenceFile, setReferenceFile] = useState<File>();
  const sending = useRef(false);
  const appliedDccRequest = useRef<typeof requestedDcc>(undefined);
  const connectionAttempt = useRef(0);
  const currentConnection = useRef<Connection | null>(null);
  const tokens = useRef(new Map<string, string>());
  const indexRevision = useRef(0);

  const agent = agents.find((item) => item.id === agentId);
  const selected = sessions.find((item) => item.id === sessionId);
  const available = agents.filter((item) => item.capabilities.acp === 'supported');
  const filtered = sessions.filter((item) =>
    [item.title, item.id, agents.find((candidate) => candidate.id === item.agent_id)?.name]
      .some((value) => value?.toLowerCase().includes(query.trim().toLowerCase())) || !query.trim());
  const locked = busy || !!pending || studioRunning || !!connectingId;
  const scopeKey = `${activeInstance?.id ?? ''}:${connection?.baseUrl ?? ''}`;
  const selectedInstance = instances.find((item) => item.id === instanceId);
  const latestMessage = messages.at(-1);
  const lastReference = messages.filter((message) => message.role === 'user'
    && typeof message.context?.attrs?.reference_image_id === 'string').at(-1)?.context?.attrs?.reference_image_id;
  const proposalId = latestMessage?.role === 'assistant' && latestMessage.content.includes('```dcc-plan')
    ? latestMessage.id : undefined;

  useEffect(() => {
    if (proposalId) setInspector(true);
  }, [proposalId]);

  const liveUnrealKey = liveUnreal && `${liveUnreal.instanceId}:${liveUnreal.graph.document_id}`;
  useEffect(() => {
    if (visible && liveUnrealKey) {
      setInspector(true);
      setPanel('preview');
    }
  }, [visible, liveUnrealKey]);

  useEffect(() => {
    void connectInstance(localInstanceId);
    return () => { connectionAttempt.current += 1; };
  }, []);

  useEffect(() => {
    let active = true;
    setCatalog(emptyCatalog);
    setOptions({});
    if (connection && agentId) {
      void read<RunOptionsCatalog>(connection, { kind: 'options', id: agentId })
        .then((value) => { if (active) setCatalog(value); })
        .catch((cause: unknown) => {
          if (active && !String(cause).includes('404')) setError(errorMessage(cause));
        });
    }
    return () => { active = false; };
  }, [connection, agentId]);

  useEffect(() => {
    if (!connection) return;
    let active = true;
    const refreshInstances = () => {
      void read<{ instances: DccInstance[] }>(connection, { kind: 'dcc_instances' })
        .then(({ instances }) => { if (active) setInstances(instances); })
        .catch(() => { if (active) setInstances([]); });
    };
    refreshInstances();
    window.addEventListener('focus', refreshInstances);
    return () => {
      active = false;
      window.removeEventListener('focus', refreshInstances);
    };
  }, [connection]);

  useEffect(() => {
    if (!visible || !connection || !sessionId) return;
    const request = connection;
    const id = sessionId;
    let active = true;
    let timer: number;
    let cursor: number | undefined;

    async function synchronize() {
      let delay = 600;
      try {
        if (sending.current) return;
        const page = cursor === undefined ? undefined
          : await read<SessionEventPage>(request, { kind: 'events', session_id: id, after: cursor });
        if (!active || sending.current) return;
        const changed = !page || page.events.some(({ event_type }) =>
          event_type === 'message.created' || event_type === 'session.imported');
        if (changed) {
          const history = await read<MessageHistory>(request, { kind: 'messages', session_id: id });
          if (!active || currentConnection.current !== request || sending.current) return;
          setMessages((current) => current.length > history.messages.length ? current : history.messages);
          cursor = history.event_cursor ?? page?.next_after ?? -1;
        } else {
          cursor = page.next_after;
        }
        if (page && page.events.length >= 128) delay = 0;
      } catch {
        delay = 2000;
      } finally {
        if (active) timer = window.setTimeout(synchronize, delay);
      }
    }

    void synchronize();
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [connection, sessionId, visible]);

  useEffect(() => {
    if (!visible || !connection) return;
    const request = connection;
    let active = true;
    let timer: number;
    async function refreshIndex() {
      const revision = indexRevision.current;
      try {
        const { sessions: latest } = await read<{ sessions: Session[] }>(request, { kind: 'sessions' });
        if (active && revision === indexRevision.current) setSessions(latest);
      } catch {
        // A transient connection failure leaves the current history visible.
      } finally {
        if (active) timer = window.setTimeout(refreshIndex, 5000);
      }
    }
    timer = window.setTimeout(refreshIndex, 5000);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [connection, visible]);

  useEffect(() => {
    if (!visible || !requestedDcc || connectingId || locked || appliedDccRequest.current === requestedDcc) return;
    appliedDccRequest.current = requestedDcc;
    const target = requestedDcc.id;
    void (async () => {
      try {
        const local = activeInstance?.id === localInstanceId
          ? currentConnection.current : await connectInstance(localInstanceId);
        if (!local || currentConnection.current !== local) return;
        const { instances: available } = await read<{ instances: DccInstance[] }>(local, { kind: 'dcc_instances' });
        if (currentConnection.current !== local) return;
        if (!available.some(({ id }) => id === target)) throw new Error('本机 CueMesh 的 DCC 网关没有这个实例。');
        setInstances(available);
        setInstanceId(target);
        navigate('chat');
      } catch (cause) { setError(errorMessage(cause)); }
    })();
  }, [requestedDcc, visible, locked, connectingId, activeInstance?.id]);

  async function perform(operation: () => Promise<void>) {
    setBusy(true);
    setError('');
    try { await operation(); }
    catch (cause) { setError(errorMessage(cause)); }
    finally { setBusy(false); }
  }

  function startConversation(id = agentId) {
    setReferenceFile(undefined);
    setPanel('conversation');
    setAgentId(id);
    setSessionId('');
    setInstanceId(undefined);
    setMessages([]);
    setError('');
    setTab('chat');
  }

  async function connectInstance(id: string, suppliedToken?: string) {
    const remote = remoteInstances.find((item) => item.id === id);
    if (id !== localInstanceId && !remote) return;
    setReferenceFile(undefined);
    const attempt = ++connectionAttempt.current;
    const name = remote?.name ?? '本机';
    const isCurrent = () => attempt === connectionAttempt.current;
    setConnectingId(id);
    setError('');
    try {
      let baseUrl = remote?.baseUrl ?? localDefaultAddress;
      let tokenRequired = false;
      if (!remote) {
        const endpoint = await invoke<LocalEndpoint | null>('cuemesh_discover');
        if (!isCurrent()) return;
        setLocalEndpoint(endpoint ?? undefined);
        baseUrl = endpoint?.base_url ?? localDefaultAddress;
        tokenRequired = !!endpoint?.token_required;
        if (!endpoint && !suppliedToken) throw new Error('未发现正在运行的本机 CueMesh 实例。');
      }
      const key = `${id}\n${baseUrl}`;
      if (suppliedToken !== undefined) tokens.current.set(key, suppliedToken.trim());
      const token = tokens.current.get(key) ?? '';
      if (tokenRequired && !token) throw new Error('请在设置里输入本机访问令牌。');
      const next = { baseUrl, token };
      const [directory, history] = await Promise.all([
        read<{ agents: Agent[]; templates?: string[] }>(next, { kind: 'agents' }),
        read<{ sessions: Session[] }>(next, { kind: 'sessions' }),
      ]);
      if (!isCurrent()) return;
      currentConnection.current = next;
      setConnection(next);
      setActiveInstance({ id, name });
      setAgents(directory.agents);
      setTemplateIds(directory.templates ?? []);
      indexRevision.current += 1;
      setSessions(history.sessions);
      setInstances([]);
      setQuery('');
      startConversation(directory.agents.find((item) => item.capabilities.acp === 'supported')?.id ?? '');
      return next;
    } catch (cause) {
      if (isCurrent()) {
        setError(`${name} · ${errorMessage(cause)}`);
        if (!currentConnection.current || /令牌|401|403/.test(errorMessage(cause))) {
          setSettingsSection('instances');
          setTab('settings');
        }
      }
    } finally {
      if (isCurrent()) setConnectingId(undefined);
    }
  }

  function saveInstance(instance: RemoteInstance, token: string) {
    const previous = remoteInstances.find(({ id }) => id === instance.id);
    const next = previous ? remoteInstances.map((item) => item.id === instance.id ? instance : item)
      : [...remoteInstances, instance];
    storeInstances(next);
    if (previous && previous.baseUrl !== instance.baseUrl) tokens.current.delete(`${previous.id}\n${previous.baseUrl}`);
    if (token) tokens.current.set(`${instance.id}\n${instance.baseUrl}`, token);
    setRemoteInstances(next);
    if (activeInstance?.id !== instance.id) return;
    if (previous?.baseUrl !== instance.baseUrl) disconnectInstance();
    else setActiveInstance({ id: instance.id, name: instance.name });
  }

  function removeInstance(id: string) {
    const previous = remoteInstances.find((item) => item.id === id);
    if (!previous) return;
    const next = remoteInstances.filter((item) => item.id !== id);
    storeInstances(next);
    tokens.current.delete(`${id}\n${previous.baseUrl}`);
    setRemoteInstances(next);
    if (activeInstance?.id !== id) return;
    disconnectInstance();
    void connectInstance(localInstanceId);
  }

  function disconnectInstance() {
    indexRevision.current += 1;
    currentConnection.current = null;
    setConnection(null);
    setActiveInstance(undefined);
    setAgents([]);
    setTemplateIds([]);
    setSessions([]);
    setInstances([]);
    startConversation('');
    setSettingsSection('instances');
    setTab('settings');
  }

  async function openSession(id: string) {
    if (!connection) return;
    const history = sessions.some((session) => session.id === id)
      ? sessions : (await read<{ sessions: Session[] }>(connection, { kind: 'sessions' })).sessions;
    const target = history.find((session) => session.id === id);
    if (!target) throw new Error('该会话暂时不可用，请刷新记录。');
    const result = await read<MessageHistory>(connection, { kind: 'messages', session_id: id });
    setReferenceFile(undefined);
    setInstanceId(undefined);
    if (!sessions.some((session) => session.id === id)) {
      indexRevision.current += 1;
      setSessions((current) => current.some((session) => session.id === id) ? current : [target, ...current]);
    }
    setAgentId(target.agent_id);
    setSessionId(id);
    setMessages(result.messages);
    setTab('chat');
    setPanel('conversation');
  }

  async function send(content: string) {
    if (!connection || !agentId || !content || sending.current || locked) return;
    sending.current = true;
    setError('');
    const key = crypto.randomUUID();
    const target = instances.find(({ id }) => id === instanceId);
    setPending({ key, input: content, text: '', source: target?.label ?? (instanceId ? undefined : 'dcc-mcp-desktop') });
    let id = sessionId;
    try {
      const context: NonNullable<Message['context']> = instanceId
        ? await read<NonNullable<Message['context']>>(connection, { kind: 'dcc_context', instance_id: instanceId })
        : { kind: 'runtime', app: 'dcc-mcp-desktop', captured_at: new Date().toISOString() };
      if (!id) {
        const session = await read<Session>(connection, { kind: 'create_session', agent_id: agentId });
        id = session.id;
        setSessionId(id);
        indexRevision.current += 1;
        setSessions((current) => [{ ...session, title: content }, ...current]);
      }
      if (referenceFile) {
        const image = await read<{ id: string }>(connection, {
          kind: 'upload_image', session_id: id, name: referenceFile.name, mime_type: referenceFile.type,
          data: await readReference(referenceFile),
        });
        context.attrs = { ...context.attrs, reference_image_id: image.id };
      }
      const origin = await read<MessageHistory>(connection, { kind: 'messages', session_id: id });
      let cursor = origin.event_cursor ?? -1;
      const queued = await read<Run>(connection, { kind: 'create_run', session_id: id, content, key, options, context });
      setReferenceFile(undefined);
      setActiveRun(queued.id);
      const deadline = Date.now() + 240_000;
      while (Date.now() < deadline) {
        const [run, page] = await Promise.all([
          read<Run>(connection, { kind: 'run', id: queued.id }),
          read<SessionEventPage>(connection, { kind: 'events', session_id: id, after: cursor }),
        ]);
        cursor = page.next_after;
        const events = page.events.filter((event) => event.data.run_id === queued.id);
        if (events.length) setPending((current) => {
          if (!current || current.key !== key) return current;
          let text = current.text;
          for (const event of events) {
            if (event.event_type === 'prompt.started') text = '';
            if (event.event_type === 'prompt.delta') text += event.data.delta ?? '';
          }
          return { ...current, text };
        });
        if (run.status === 'completed') {
          const result = await read<{ messages: Message[] }>(connection, { kind: 'messages', session_id: id });
          setMessages(result.messages);
          const next = await read<{ sessions: Session[] }>(connection, { kind: 'sessions' }).catch(() => undefined);
          if (next) {
            indexRevision.current += 1;
            setSessions(next.sessions);
          }
          return;
        }
        if (run.status === 'failed' || run.status === 'cancelled') throw new Error(run.error || (run.status === 'failed' ? '运行失败' : '运行已取消'));
        if (page.events.length < 128) await new Promise((resolve) => setTimeout(resolve, 250));
      }
      throw new Error('等待回复超时。运行可在 CueMesh 服务端继续。');
    } catch (cause) {
      if (id) {
        const result = await read<{ messages: Message[] }>(connection, { kind: 'messages', session_id: id }).catch(() => undefined);
        if (result) setMessages(result.messages);
      }
      setError(errorMessage(cause));
    } finally {
      setActiveRun(undefined);
      setPending(undefined);
      sending.current = false;
    }
  }

  async function cancel() {
    if (connection && activeRun) await read(connection, { kind: 'cancel_run', id: activeRun }).catch((cause: unknown) => setError(errorMessage(cause)));
  }

  function navigate(page: Tab) {
    setOpenedTeamRun(undefined);
    setTab(page);
    setPanel('conversation');
    setError('');
  }

  function openInstanceSettings() {
    setSettingsSection('instances');
    navigate('settings');
  }

  function openTeamRun(id: string) {
    navigate('team');
    setOpenedTeamRun({ scope: scopeKey, id });
  }

  const runControls = <div className="cm-run-controls">
    <ReferencePicker file={referenceFile} locked={locked || agent?.capabilities.acp !== 'supported'}
      onChange={setReferenceFile} onError={setError} />
    <span className="cm-run-option" title={selectedInstance?.label}>
      {selectedInstance ? `${selectedInstance.label} · MCP` : instanceId ? '所选实例离线' : '全局上下文'}
    </span>
    {([
      ['model', '模型', catalog.models, catalog.model_labels ?? {}],
      ['tier', '档位', catalog.tiers.filter((tier) => tier !== 'fast' || (!!options.model && catalog.fast_models?.includes(options.model))), tierNames],
      ['effort', '思考强度', catalog.efforts, effortNames],
    ] as const).map(([key, label, choices, names]) => choices.length > 0 && <label key={key} className="cm-run-option">
      <span>{label}</span>
      <select aria-label={label} value={options[key] ?? ''} disabled={locked}
        onChange={(event) => {
          const value = event.target.value || undefined;
          setOptions((current) => ({ ...current, [key]: value,
            ...(key === 'model' && current.tier === 'fast' && (!value || !catalog.fast_models?.includes(value)) ? { tier: undefined } : {}),
          }));
        }}>
        <option value="">默认</option>
        {choices.map((value) => <option key={value} value={value}>{(names as Record<string, string>)[value] ?? value}</option>)}
      </select>
      <ChevronDown size={12} aria-hidden />
    </label>)}
  </div>;

  return <AgentWorkspace className="cm-workbench" preset="desktop" layoutKey="dcc-mcp-desktop.cuemesh"
    layout={{ historyPercent: 20, previewPercent: 27 }}
    labels={{ history: '会话', conversation: '对话', preview: '预览' }}
    resizeLabels={{ history: '调整会话侧栏宽度', preview: '调整预览宽度' }}
    selectedPanel={panel} onPanelChange={setPanel}
    previewVisible={inspector && tab === 'chat'}
    history={<aside className="cm-history" aria-label="CueMesh 侧栏">
      <div className="cm-brand"><Waypoints size={18} /><strong>CueMesh</strong></div>
      {connection && <label className="cm-agent-select">
            <span className="cm-agent-select-avatar"><AgentAvatar avatar={agent?.avatar} /></span><select aria-label="选择 Agent" value={agentId} onChange={(event) => startConversation(event.target.value)} disabled={locked || !available.length}>
              {!available.length && <option value="">暂无对话 Agent</option>}
              {available.map((item) => <option key={item.id} value={item.id}>{item.name || item.id}</option>)}
            </select>
          </label>}
      <button type="button" onClick={() => startConversation()} disabled={locked || !connection} className="cm-new">
        <Plus size={16} />新对话
      </button>
      <nav className="cm-history-nav" aria-label="工作区">
        <button type="button" onClick={() => navigate('work')} aria-current={tab === 'work' ? 'page' : undefined}>
          <ListChecks size={15} aria-hidden />工作项</button>
        <button type="button" onClick={() => navigate('team')} aria-current={tab === 'team' ? 'page' : undefined}
          disabled={!connection}><UsersRound size={15} aria-hidden />团队</button>
        <button type="button" onClick={() => navigate('reports')} aria-current={tab === 'reports' ? 'page' : undefined}
          disabled={!connection}><ListChecks size={15} aria-hidden />汇报</button>
        <button type="button" onClick={() => navigate('usage')} aria-current={tab === 'usage' ? 'page' : undefined}
          disabled={!connection}><Coins size={15} aria-hidden />用量</button>
        <button type="button" onClick={() => navigate('mcp')} aria-current={tab === 'mcp' ? 'page' : undefined}
          disabled={!connection}><Plug size={15} aria-hidden />MCP</button>
      </nav>
      <label className="cm-history-search"><Search size={14} />
        <input aria-label="搜索会话" placeholder="搜索会话" value={query} onChange={(event) => setQuery(event.target.value)} />
      </label>
      <div className="cm-history-heading">会话历史</div>
      <div className="cm-history-list">
        {!filtered.length && <p>{query ? '没有匹配的会话' : '暂无会话'}</p>}
        {filtered.map((item) => <button type="button" key={item.id} disabled={locked}
          aria-current={sessionId === item.id ? 'page' : undefined}
          onClick={() => void perform(() => openSession(item.id))}>
          <MessageSquare size={14} aria-hidden />
          <span><strong title={item.title || item.id}>{item.title || '会话 ' + item.id.slice(-8)}</strong>
            <small>{agents.find((agent) => agent.id === item.agent_id)?.name || item.agent_id} · {timestamp.format(new Date(item.updated_at))}</small></span>
        </button>)}
      </div>
      <div className="cm-history-footer">
        <button type="button" onClick={() => navigate('settings')} aria-current={tab === 'settings' ? 'page' : undefined}>
          <Settings2 size={15} aria-hidden />设置
        </button>
      </div>
    </aside>}
    preview={<div className="cm-inspector-wrap">
      {connection && sessionId && typeof lastReference === 'string' && <ReferencePreview
        key={`${scopeKey}:${sessionId}:${lastReference}`} connection={connection} sessionId={sessionId} id={lastReference} />}
      <StudioPanel key={scopeKey} connection={connection} agentId={agentId} sessionId={sessionId} messageId={latestMessage?.id} inventory={instances} targetId={instanceId}
        visible={visible && inspector && tab === 'chat'} chatBusy={locked} onRunning={setStudioRunning} approvalSlot={approvalSlot} liveUnreal={liveUnreal}
        onCreateSession={connection && agentId ? () => void perform(async () => {
          if (locked) return;
          const created = await read<Session>(connection, { kind: 'create_session', agent_id: agentId });
          if (currentConnection.current === connection) {
            await openSession(created.id);
            setPanel('preview');
          }
        }) : undefined} />
    </div>}>
    <section className="cm-conversation" aria-label="主对话">
      <header className="cm-chat-header">
        <div className="cm-chat-heading">
          <button type="button" className="cm-title-button" onClick={() => navigate('chat')} title="返回对话">
            {tab !== 'chat' ? pageTitles[tab] : selected?.title || (sessionId ? '当前会话' : '新对话')}
          </button>
          <button type="button" className="cm-connection-status" onClick={openInstanceSettings}
            title={connection?.baseUrl} aria-label="CueMesh 实例设置">
            <Circle size={8} fill="currentColor" className={connection ? 'cm-online' : ''} />
            {connectingId ? '连接 CueMesh 实例中…' : `${activeInstance?.name ?? '本机'} · ${connection ? '已连接' : '未连接'}`}
          </button>
        </div>
        {tab === 'chat' && <div className="cm-header-actions">
          <select className="cm-instance-picker" aria-label="切换 CueMesh 实例"
            value={activeInstance?.id ?? localInstanceId} disabled={locked}
            onChange={(event) => void connectInstance(event.target.value)}>
            <option value={localInstanceId}>本机</option>
            {remoteInstances.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
          </select>
          <button type="button" aria-label="切换预览面板" aria-pressed={inspector} title="切换预览面板" className="cm-icon" onClick={() => {
            setPanel(inspector ? 'conversation' : 'preview');
            setInspector(!inspector);
          }}>
            <PanelRight size={17} />
          </button>
        </div>}
      </header>
      {error && <p className="cm-chat-error cm-error" role="alert">{error}</p>}
      {tab === 'chat' && !connection && <div className="cm-connection-pane">
        <div className="cm-connection-form">
          <Waypoints size={26} /><h2>{connectingId ? '正在发现本机 CueMesh…' : '选择 CueMesh 实例'}</h2>
          {!connectingId && <button className={primary} type="button" onClick={openInstanceSettings}>打开实例设置</button>}
        </div>
      </div>}
        {tab === 'reports' && connection && <div className="cm-page"><CueMeshReports key={scopeKey} connection={connection} onOpen={async (target) => {
          if (locked) throw new Error('等当前操作结束后再打开历史。');
          if (target.team_run_id) {
            await read(connection, { kind: 'team_run', id: target.team_run_id });
            if (currentConnection.current !== connection) return;
            openTeamRun(target.team_run_id);
          } else if (target.session_id) await openSession(target.session_id);
        }} /></div>}
        <div className="cm-page" hidden={tab !== 'work'}>
          <WorkItems connection={connection} active={visible && tab === 'work'} onSession={openSession} />
        </div>
        {tab === 'team' && connection && <div className="cm-page">
          <TeamWorkflows key={scopeKey} connection={connection} agents={agents} instances={instances}
            initialRunId={openedTeamRun?.scope === scopeKey ? openedTeamRun.id : undefined} />
        </div>}
        {tab === 'settings' && <div className="cm-page cm-settings-page">
          <nav className="cm-settings-nav" aria-label="设置分类">
            {settingsSections.map(([section, label]) => <button type="button" key={section}
              aria-current={settingsSection === section ? 'page' : undefined}
              disabled={!connection && section !== 'instances'}
              onClick={() => setSettingsSection(section)}>{label}</button>)}
          </nav>
          <div className="cm-settings-content">
          {settingsSection === 'instances' && <CueMeshInstances instances={remoteInstances} activeId={activeInstance?.id} connectingId={connectingId}
            localAddress={localEndpoint?.base_url} localRequiresToken={!!localEndpoint?.token_required || !localEndpoint}
            locked={locked} onConnect={(id, token) => void connectInstance(id, token)}
            onSave={saveInstance} onRemove={removeInstance} />}
          {connection && settingsSection === 'bots' && <CueMeshBots key={scopeKey} connection={connection}
            agents={agents} instances={instances} onRun={openTeamRun} />}
          {connection && settingsSection !== 'instances' && settingsSection !== 'bots'
            && <CueMeshSettings key={`${scopeKey}:${settingsSection}`} section={settingsSection} connection={connection} agentId={agentId}
            agents={agents} onOpenChat={locked ? undefined : (id) => id === agentId ? setTab('chat') : startConversation(id)}
            templates={agents.filter((item) => templateIds.includes(item.id))} locked={locked}
            onManage={() => onManageLocal(settingsSection === 'connectors' ? 'connectors' : 'agents')}
            onAgent={(updated) => {
              if (currentConnection.current === connection) setAgents((items) => items.map((item) => item.id === updated.id ? updated : item));
            }}
            onCreated={(created) => {
              if (currentConnection.current !== connection) return;
              setAgents((items) => [...items, created]); startConversation(created.id);
            }} />}
          </div>
        </div>}
        {tab === 'chat' && connection && <CueMeshThread key={`${scopeKey}:${sessionId || agentId}`} messages={messages} pending={pending}
          enabled={!locked && agent?.capabilities.acp === 'supported'} canCancel={!!activeRun} onSend={send} onCancel={cancel}
          renderAssistantExtension={(id) => id === proposalId && <div className="cm-inline-plan">
            <div ref={setApprovalSlot} />
            {!inspector && <button type="button" className="cm-primary" onClick={() => setInspector(true)}>显示操作计划</button>}
          </div>}
          targets={{
            items: instances.map(({ id, app, label, version, files, instance_type }) => ({
              id, label,
              badge: instance_type ? instanceNames[instance_type] : '未确认',
              detail: [version && !label.includes(version) ? version : undefined, ...(files ?? [])].filter(Boolean).join(' · '),
              keywords: [app, version ?? ''],
            })),
            selectedId: instanceId,
            onSelect: setInstanceId,
            label: '选择 DCC 实例',
            clearLabel: '清除 DCC 实例',
            emptyLabel: '没有匹配的在线 DCC 实例',
            unavailableLabel: '所选 DCC 实例已离线',
          }}
          controls={runControls} emptyLabel={agent?.name ?? 'CueMesh'} emptyAvatar={agent?.avatar} />}
      {tab === 'usage' && connection && <div className="cm-page"><UsageView key={scopeKey} connection={connection} agents={agents} /></div>}
      {tab === 'mcp' && connection && <div className="cm-page"><McpConnections key={scopeKey} connection={connection}
        agents={agents} currentAgentId={agentId} /></div>}
    </section>
  </AgentWorkspace>;
}
