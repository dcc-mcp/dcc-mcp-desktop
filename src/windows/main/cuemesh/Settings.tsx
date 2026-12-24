import { DevBridgeCard } from '../settings/DevBridgeCard';
import { RingtoneCard } from '../settings/RingtoneCard';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import AgentAvatar, { avatarPresets, validAvatar } from './Avatar';
import EnterpriseConnection from './EnterpriseConnection';
import WorkBuddyCloudConnection from './WorkBuddyCloudConnection';
import WorkBuddyHttpAuth from './WorkBuddyHttpAuth';
import WorkBuddyLocalConnection from './WorkBuddyLocalConnection';
import { managedWorkBuddyRuntime } from './managedWorkBuddyRuntime';
import type { AgentProposal } from './chatRequests';
import { errorMessage, field, primary, read, request, secondary, type Agent, type AgentProfile, type AgentRuntime, type Channel, type Connection, type Operation, type Preferences, type Provider, type Reply, type RuntimeEntrypoint, type WorkBuddyCloudConnectionStatus } from './client';

const status: Record<string, string> = {
  ready: '已就绪', unavailable: '不可用', unhealthy: '检查失败', unknown: '待检查',
};

function profileForm(agent: Agent): AgentProfile {
  return { name: agent.name ?? '', avatar: agent.avatar ?? '', description: agent.description ?? '', instructions: agent.instructions ?? '' };
}

function sameConnection(left: Connection, right: Connection) {
  return left.baseUrl === right.baseUrl && left.token === right.token;
}

function ProfileFields({ profile, onChange, required = false }: {
  profile: AgentProfile; onChange: (profile: AgentProfile) => void; required?: boolean;
}) {
  const avatar = profile.avatar.trim();
  const isPreset = avatarPresets.some((item) => item.value === avatar);
  const [customAvatar, setCustomAvatar] = useState(!!avatar && !isPreset);
  return <>
    <label className="block space-y-1 text-xs text-[var(--dcc-muted)]">Agent 名称
      <input className={field} required={required} value={profile.name} onChange={(event) => onChange({ ...profile, name: event.target.value })} />
    </label>
    <div className="flex items-end gap-3">
      <div className="cm-avatar-preview"><AgentAvatar avatar={profile.avatar} /></div>
      <label className="flex-1 space-y-1 text-xs text-[var(--dcc-muted)]">头像样式
        <select className={field} value={customAvatar ? 'custom' : isPreset ? avatar : ''} onChange={(event) => {
          const choice = event.target.value;
          setCustomAvatar(choice === 'custom');
          onChange({ ...profile, avatar: choice === 'custom' ? '' : choice });
        }}>
          <option value="">默认</option>
          {avatarPresets.map((item) => <option key={item.value} value={item.value}>{item.name}</option>)}
          <option value="custom">自定义</option>
        </select>
      </label>
    </div>
    {customAvatar && <label className="block space-y-1 text-xs text-[var(--dcc-muted)]">自定义头像
      <textarea className={field} rows={3} maxLength={4096} value={profile.avatar} placeholder="表情、缩写或 Open Bot Avatar JSON"
        aria-invalid={!validAvatar(profile.avatar)} onChange={(event) => onChange({ ...profile, avatar: event.target.value })} />
      {!validAvatar(profile.avatar) && <span className="text-red-300">头像定义无效。</span>}
    </label>}
    <label className="block space-y-1 text-xs text-[var(--dcc-muted)]">描述
      <input className={field} value={profile.description} onChange={(event) => onChange({ ...profile, description: event.target.value })} />
    </label>
    <label className="block space-y-1 text-xs text-[var(--dcc-muted)]">自定义指令
      <textarea className={field} rows={4} value={profile.instructions} onChange={(event) => onChange({ ...profile, instructions: event.target.value })} />
    </label>
  </>;
}

export default function CueMeshSettings({ section, connection, agentId, mainAgentId, onSetMainAgent, proposal, templates, locked, onAgent, onCreated, onManage, runtime, onRuntime, onRuntimes }: {
  section: 'agents' | 'connectors' | 'appearance';
  connection: Connection;
  agentId: string;
  mainAgentId?: string;
  onSetMainAgent?: (id: string) => void;
  proposal?: AgentProposal;
  templates: Agent[];
  locked: boolean;
  onAgent: (agent: Agent) => void;
  onCreated: (agent: Agent) => void;
  onManage: () => void;
  runtime?: RuntimeEntrypoint;
  onRuntime: (id: string, runtime: RuntimeEntrypoint) => void;
  onRuntimes?: (runtimes: AgentRuntime[]) => void;
}) {
  const [agentVersion, setAgentVersion] = useState<number | null>(null);
  const [profile, setProfile] = useState<AgentProfile>();
  const [preferences, setPreferences] = useState<Reply<Preferences>>();
  const [providers, setProviders] = useState<Provider[]>([]);
  const [channels, setChannels] = useState<Channel[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [cloudStatus, setCloudStatus] = useState<WorkBuddyCloudConnectionStatus>();
  const [workbuddyManagedRuntime, setWorkbuddyManagedRuntime] = useState<boolean>();
  const mounted = useRef(false);
  const context = useRef({ connection, agentId, generation: 0 });
  const defaultTemplate = templates.find((item) => item.id === agentId)?.id ?? templates[0]?.id;
  const workbuddyLocal = section === 'agents' && runtime?.transport === 'workbuddy-local-assistant';
  const workbuddyHttp = section === 'agents' && runtime?.transport === 'workbuddy-http-acp';
  const workbuddyCloudTransport = section === 'agents' && runtime?.transport === 'workbuddy-cloud-task-acp';
  const workbuddyCloud = workbuddyCloudTransport && runtime.runtime_configurable === true;
  const [draft, setDraft] = useState<{ template: string; profile: AgentProfile } | undefined>(() =>
    proposal && defaultTemplate ? { template: defaultTemplate, profile: { ...proposal, avatar: '' } } : undefined);

  if (!sameConnection(context.current.connection, connection) || context.current.agentId !== agentId) {
    context.current = { connection, agentId, generation: context.current.generation + 1 };
  }

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    setCloudStatus(undefined);
    setWorkbuddyManagedRuntime(undefined);
    void Promise.all([
      section === 'agents' && agentId ? request<Agent>(connection, { kind: 'agent', id: agentId }) : undefined,
      section === 'appearance' ? request<Preferences>(connection, { kind: 'preferences' }) : undefined,
      section === 'connectors' ? read<{ providers: Provider[] }>(connection, { kind: 'providers' }) : undefined,
      section === 'connectors' ? read<{ channels: Channel[] }>(connection, { kind: 'connections' }) : undefined,
      section === 'agents' && agentId && runtime?.transport === 'workbuddy-enterprise-acp' && runtime.runtime_configurable
        ? read<RuntimeEntrypoint>(connection, { kind: 'enterprise_connection', id: agentId }) : undefined,
      workbuddyCloud ? read<WorkBuddyCloudConnectionStatus>(connection, { kind: 'workbuddy_cloud_connection', id: agentId }) : undefined,
      workbuddyHttp ? read<{ runtimes: AgentRuntime[] }>(connection, { kind: 'runtimes' }).catch(() => undefined) : undefined,
    ]).then(([agent, prefs, inventory, connected, remote, cloud, managedRuntimes]) => {
      if (!active) return;
      setProfile(agent ? profileForm(agent.data) : undefined);
      setAgentVersion(agent?.revision ?? null);
      setPreferences(prefs);
      setProviders(inventory?.providers ?? []);
      setChannels(connected?.channels ?? []);
      setCloudStatus(cloud);
      if (workbuddyHttp && managedRuntimes) {
        setWorkbuddyManagedRuntime(managedWorkBuddyRuntime(managedRuntimes.runtimes, agentId));
        onRuntimes?.(managedRuntimes.runtimes);
      } else {
        setWorkbuddyManagedRuntime(undefined);
      }
      if (remote) onRuntime(agentId, remote);
    }).catch((cause: unknown) => { if (active) setError(errorMessage(cause)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [connection.baseUrl, connection.token, agentId, reload, section, runtime?.transport, runtime?.runtime_configurable, workbuddyCloud]);

  async function refreshCloudRuntimes(operation: { connection: Connection; agentId: string; generation: number }) {
    const { runtimes } = await read<{ runtimes: AgentRuntime[] }>(operation.connection, { kind: 'runtimes' });
    if (!mounted.current || context.current.generation !== operation.generation
      || context.current.agentId !== operation.agentId
      || !sameConnection(context.current.connection, operation.connection)) return;

    const entrypoint = runtimes.find((item) => item.agent_id === operation.agentId)?.entrypoints.acp;
    setCloudStatus(entrypoint
      ? { configured: entrypoint.configured === true, source: entrypoint.source }
      : { configured: false, source: 'disabled' });
    onRuntimes?.(runtimes);
  }

  async function refreshWorkBuddyHttpRuntimes(operation: { connection: Connection; agentId: string; generation: number }) {
    const { runtimes } = await read<{ runtimes: AgentRuntime[] }>(operation.connection, { kind: 'runtimes' });
    if (!mounted.current || context.current.generation !== operation.generation
      || context.current.agentId !== operation.agentId
      || !sameConnection(context.current.connection, operation.connection)) return;

    const runtime = runtimes.find((item) => item.agent_id === operation.agentId)?.entrypoints.acp;
    if (!runtime) throw new Error('WorkBuddy HTTP ACP runtime missing after lifecycle update');
    setWorkbuddyManagedRuntime(managedWorkBuddyRuntime(runtimes, operation.agentId));
    onRuntimes?.(runtimes);
    onRuntime(operation.agentId, runtime);
  }

  function cloudOperationContext() {
    return { connection, agentId, generation: context.current.generation };
  }

  async function perform(label: string, action: () => Promise<void>, success: string) {
    if (busy) return;
    setBusy(label);
    setError('');
    setNotice('');
    try {
      await action();
      setNotice(success);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy('');
    }
  }

  function saveAgent(event: FormEvent) {
    event.preventDefault();
    if (!profile || agentVersion === null || !validAvatar(profile.avatar)) return;
    void perform('profile', async () => {
      const result = await request<Agent>(connection, { kind: 'update_agent', id: agentId, revision: agentVersion, profile });
      setAgentVersion(result.revision);
      setProfile(profileForm(result.data));
      onAgent(result.data);
    }, 'Agent 设置已保存');
  }

  function createAgent(event: FormEvent) {
    event.preventDefault();
    if (!draft || locked || !validAvatar(draft.profile.avatar)) return;
    void perform('create', async () => {
      const agent = await read<Agent>(connection, { kind: 'create_agent', template_id: draft.template, profile: draft.profile });
      setDraft(undefined);
      onCreated(agent);
    }, '已创建 Agent');
  }

  function savePreferences(event: FormEvent) {
    event.preventDefault();
    if (!preferences || preferences.revision === null) return;
    const { data, revision } = preferences;
    void perform('preferences', async () => {
      const result = await request<Preferences>(connection, { kind: 'update_preferences', theme: data.theme, locale: data.locale ?? '', revision });
      setPreferences(result);
    }, '工作区偏好已保存');
  }

  function check(id: string) {
    void perform(id, async () => {
      let operation = await read<Operation>(connection, { kind: 'check_provider', id });
      const deadline = Date.now() + 70_000;
      while ((operation.state === 'running' || operation.state === 'queued') && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 1000));
        operation = await read<Operation>(connection, { kind: 'operation', id: operation.id });
      }
      const { providers: latest } = await read<{ providers: Provider[] }>(connection, { kind: 'providers' });
      setProviders(latest);
      if (operation.state !== 'succeeded') throw new Error('运行时检查未通过，请确认 Agent 能正常登录和回复。');
    }, '运行时检查通过');
  }

  return <section aria-label="CueMesh 设置" className="space-y-4">
    <div className="flex items-center justify-between">
      <h4 className="text-base font-semibold">{workbuddyLocal ? 'WorkBuddy 本地助理'
        : workbuddyHttp ? 'WorkBuddy HTTP ACP 登录' : section === 'agents' ? 'Agent' : section === 'connectors' ? '连接器' : '外观与语言'}</h4>
      <div className="flex gap-2">
        {section === 'agents' && !workbuddyLocal && onSetMainAgent && agentId !== mainAgentId && !draft
          && <button type="button" className={secondary} disabled={locked || !!busy} onClick={() => onSetMainAgent(agentId)}>设为主 Agent</button>}
        {section === 'agents' && !workbuddyLocal && defaultTemplate && !draft && <button type="button" className={primary} disabled={locked || !!busy}
          onClick={() => setDraft({ template: defaultTemplate,
            profile: { name: '', avatar: '', description: '', instructions: '' } })}>新建 Agent</button>}
        <button type="button" className={secondary} disabled={loading || !!busy} onClick={() => setReload((value) => value + 1)}>刷新设置</button>
      </div>
    </div>
    {notice && <p role="status" className="text-sm text-[#d9f99d]">{notice}</p>}
    {error && <p role="alert" className="rounded-lg border border-red-900/60 bg-red-950/30 p-3 text-sm text-red-300">{error}</p>}
    {loading && <p role="status" className="py-5 text-sm text-[var(--dcc-muted)]">正在加载设置</p>}
    {!loading && <div className="space-y-4">
        <RingtoneCard />
        <DevBridgeCard />
      {workbuddyLocal && <>
        <section aria-label="WorkBuddy Local 能力边界"
          className="rounded-xl border border-[#526166] bg-[#1b2021] p-4">
          <h5 className="text-sm font-semibold">本机文本提交连接器</h5>
          <p className="mt-1 text-xs text-[var(--dcc-muted)]">
            仅向 WorkBuddy 提交文本，不提供流式或逐次回复；提交成功只表示网关接受了文本。
            账号历史与单次提交没有关联，不能用于确认本次处理结果，也不支持模型、思考强度、远端取消或设为主 Agent。
          </p>
          <p className="mt-2 text-xs text-[var(--dcc-muted)]">
            ACP 登录暂不可用：本地助理连接器不等同于 ACP 认证。要使用 WorkBuddy 登录验证，需配置本机 WorkBuddy HTTP ACP 服务，并让 Agent 的运行时明确报告 workbuddy-http-acp；当前设置不会伪造登录入口或状态。
          </p>
        </section>
        <WorkBuddyLocalConnection key={`${agentId}:${connection.baseUrl}`} connection={connection} agentId={agentId} locked={locked || !!busy} />
      </>}
      {workbuddyHttp && !draft && <WorkBuddyHttpAuth
        key={`${context.current.generation}:${agentId}`} connection={connection} agentId={agentId} locked={locked || !!busy}
        managedRuntime={workbuddyManagedRuntime}
        onRuntimeChanged={() => refreshWorkBuddyHttpRuntimes(cloudOperationContext())} />}
      {section === 'agents' && (draft ? <form onSubmit={createAgent} className="space-y-3 rounded-xl border border-[var(--dcc-divider)] bg-[var(--dcc-sidebar)] p-4">
        <h5 className="text-sm font-semibold">新建自定义 Agent</h5>
        <label className="block space-y-1 text-xs text-[var(--dcc-muted)]">运行时模板
          <select className={field} value={draft.template} onChange={(event) => setDraft({ ...draft, template: event.target.value })}>
            {templates.map((item) => <option key={item.id} value={item.id}>{item.name || item.id}</option>)}
          </select>
        </label>
        <ProfileFields required profile={draft.profile} onChange={(profile) => setDraft({ ...draft, profile })} />
        <div className="flex gap-2">
          <button className={primary} disabled={locked || !!busy || !draft.profile.name.trim() || !validAvatar(draft.profile.avatar)}>创建 Agent</button>
          <button type="button" className={secondary} disabled={!!busy} onClick={() => setDraft(undefined)}>取消</button>
        </div>
      </form> : profile && <form onSubmit={saveAgent} className="space-y-3 rounded-xl border border-[var(--dcc-divider)] bg-[var(--dcc-sidebar)] p-4">
        <h5 className="text-sm font-semibold">Agent 资料</h5>
        <ProfileFields key={agentId} profile={profile} onChange={setProfile} />
        <button className={primary} disabled={!!busy || agentVersion === null || !validAvatar(profile.avatar)}>保存 Agent</button>
      </form>)}
      {section === 'agents' && !draft && runtime?.transport === 'workbuddy-enterprise-acp' && (runtime.runtime_configurable
        ? <EnterpriseConnection key={agentId} configured={runtime.configured === true} source={runtime.source} locked={locked || !!busy}
            onSave={async ({ url, session, token }) => {
              const updated = await read<RuntimeEntrypoint>(connection, { kind: 'update_enterprise_connection', id: agentId,
                agent_url: url, session_id: session, token });
              onRuntime(agentId, updated);
            }}
            onClear={async () => {
              const updated = await read<RuntimeEntrypoint>(connection, { kind: 'clear_enterprise_connection', id: agentId });
              onRuntime(agentId, updated);
            }} />
        : <p className="text-xs text-[var(--dcc-muted)]">连接配置仅可在启用 CueMesh 令牌的本机网关中编辑。</p>)}
      {workbuddyCloudTransport && !workbuddyCloud && !draft
        && <p className="rounded-xl border border-[var(--dcc-divider)] bg-[var(--dcc-sidebar)] p-4 text-xs text-[var(--dcc-muted)]">
          WorkBuddy Cloud 连接仅可在启用认证的本机 CueMesh 网关中配置。
        </p>}
      {workbuddyCloud && !draft && <WorkBuddyCloudConnection
        key={`${context.current.generation}:${agentId}`}
        configured={cloudStatus?.configured ?? runtime?.configured === true}
        source={cloudStatus?.source ?? runtime?.source}
        locked={locked || !!busy}
        onSave={async (credentials) => {
          const operation = cloudOperationContext();
          await read<WorkBuddyCloudConnectionStatus>(operation.connection, {
            kind: 'update_workbuddy_cloud_connection', id: operation.agentId, ...credentials,
          });
          await refreshCloudRuntimes(operation);
        }}
        onClear={async () => {
          const operation = cloudOperationContext();
          await read<WorkBuddyCloudConnectionStatus>(operation.connection, {
            kind: 'clear_workbuddy_cloud_connection', id: operation.agentId,
          });
          await refreshCloudRuntimes(operation);
        }} />}
      <div className="space-y-4">
        {section === 'appearance' && preferences && <form onSubmit={savePreferences} className="space-y-3 rounded-xl border border-[var(--dcc-divider)] bg-[var(--dcc-sidebar)] p-4">
          <h5 className="text-sm font-semibold">工作区偏好</h5>
          <div className="grid grid-cols-2 gap-3">
            <label className="space-y-1 text-xs text-[var(--dcc-muted)]">外观
              <select className={field} value={preferences.data.theme} onChange={(event) => setPreferences({ ...preferences, data: { ...preferences.data, theme: event.target.value as Preferences['theme'] } })}>
                <option value="system">跟随系统</option><option value="light">浅色</option><option value="dark">深色</option>
              </select>
            </label>
            <label className="space-y-1 text-xs text-[var(--dcc-muted)]">语言
              <input className={field} placeholder="例如 zh-CN" value={preferences.data.locale ?? ''} onChange={(event) => setPreferences({ ...preferences, data: { ...preferences.data, locale: event.target.value } })} />
            </label>
          </div>
          <button className={secondary} disabled={!!busy || preferences.revision === null}>保存偏好</button>
        </form>}
        {section === 'connectors' && <><div className="rounded-xl border border-[var(--dcc-divider)] bg-[var(--dcc-sidebar)] p-4">
          <h5 className="text-sm font-semibold">AI 提供方</h5>
          {!providers.length && <p className="mt-2 text-xs text-[var(--dcc-muted)]">暂无已配置的运行时</p>}
          {providers.map((provider) => <div key={provider.id} className="mt-3 flex items-center justify-between gap-2 border-t border-[var(--dcc-divider)] pt-3 text-sm">
            <div>{provider.name}<p className="text-xs text-[var(--dcc-muted)]">{status[provider.health_status] ?? provider.health_status}</p></div>
            {provider.actions.includes('check') && <button type="button" className={secondary} disabled={!!busy} onClick={() => check(provider.id)}>
              {busy === provider.id ? '检查中…' : '检查运行时'}
            </button>}
          </div>)}
        </div>
        <div className="rounded-xl border border-[var(--dcc-divider)] bg-[var(--dcc-sidebar)] p-4">
          <h5 className="text-sm font-semibold">频道</h5>
          {!channels.length && <p className="mt-2 text-xs text-[var(--dcc-muted)]">暂无已配置的频道。</p>}
          {channels.map((channel) => <div className="mt-2 flex justify-between gap-2 text-xs text-[var(--dcc-muted)]" key={channel.id}>
            <span>{channel.id}</span><span>{channel.status.connected ? '已连接' : channel.status.configured ? '已配置' : '待配置'}</span>
          </div>)}
        </div></>}
      </div>
      {section !== 'appearance' && <button type="button" className={secondary} disabled={locked} onClick={onManage}>
        {section === 'agents' ? '管理本机 Agent' : '管理本机连接器'}
      </button>}
    </div>}
  </section>;
}
