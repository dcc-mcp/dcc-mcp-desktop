import { useEffect, useState, type FormEvent } from 'react';
import PlatformConnections from './PlatformConnections';
import AgentAvatar, { avatarPresets, validAvatar } from './Avatar';
import { errorMessage, field, primary, read, request, secondary, type Agent, type AgentProfile, type Channel, type Connection, type Operation, type Preferences, type Provider, type Reply } from './client';

const status: Record<string, string> = {
  ready: '已就绪', unavailable: '不可用', unhealthy: '检查失败', unknown: '待检查',
};

function profileForm(agent: Agent): AgentProfile {
  return { name: agent.name ?? '', avatar: agent.avatar ?? '', description: agent.description ?? '', instructions: agent.instructions ?? '' };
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

export default function CueMeshSettings({ section, connection, agentId, templates, locked, agents, onOpenChat, onAgent, onCreated, onManage }: {
  section: 'agents' | 'connectors' | 'appearance';
  connection: Connection;
  agentId: string;
  templates: Agent[];
  agents: readonly Agent[];
  onOpenChat?: (id: string) => void;
  locked: boolean;
  onAgent: (agent: Agent) => void;
  onCreated: (agent: Agent) => void;
  onManage: () => void;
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
  const [draft, setDraft] = useState<{ template: string; profile: AgentProfile }>();

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    void Promise.all([
      section === 'agents' && agentId ? request<Agent>(connection, { kind: 'agent', id: agentId }) : undefined,
      section === 'appearance' ? request<Preferences>(connection, { kind: 'preferences' }) : undefined,
      section === 'connectors' ? read<{ providers: Provider[] }>(connection, { kind: 'providers' }) : undefined,
      section === 'connectors' ? read<{ channels: Channel[] }>(connection, { kind: 'connections' }) : undefined,
    ]).then(([agent, prefs, inventory, connected]) => {
      if (!active) return;
      setProfile(agent ? profileForm(agent.data) : undefined);
      setAgentVersion(agent?.revision ?? null);
      setPreferences(prefs);
      setProviders(inventory?.providers ?? []);
      setChannels(connected?.channels ?? []);
    }).catch((cause: unknown) => { if (active) setError(errorMessage(cause)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [connection, agentId, reload, section]);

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
      <h4 className="text-base font-semibold">{section === 'agents' ? 'Agent' : section === 'connectors' ? '连接器' : '外观与语言'}</h4>
      <div className="flex gap-2">
        {section === 'agents' && !!templates.length && !draft && <button type="button" className={primary} disabled={locked || !!busy}
          onClick={() => setDraft({ template: templates.find((item) => item.id === agentId)?.id ?? templates[0].id,
            profile: { name: '', avatar: '', description: '', instructions: '' } })}>新建 Agent</button>}
        <button type="button" className={secondary} disabled={loading || !!busy} onClick={() => setReload((value) => value + 1)}>刷新设置</button>
      </div>
    </div>
    {notice && <p role="status" className="text-sm text-[#d9f99d]">{notice}</p>}
    {error && <p role="alert" className="rounded-lg border border-red-900/60 bg-red-950/30 p-3 text-sm text-red-300">{error}</p>}
    {loading && <p role="status" className="py-5 text-sm text-[var(--dcc-muted)]">正在加载设置</p>}
    {!loading && <div className="space-y-4">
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
        {section === 'connectors' && <><PlatformConnections connection={connection} agents={agents} onOpenChat={onOpenChat} /><div className="rounded-xl border border-[var(--dcc-divider)] bg-[var(--dcc-sidebar)] p-4">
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
