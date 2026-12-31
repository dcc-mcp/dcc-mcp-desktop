import { useEffect, useRef, useState } from 'react';
import { DocumentIcon } from '@auroraview/icons/ui';
import { Blocks, Link2, RefreshCw, Search, ShieldAlert, WandSparkles } from 'lucide-react';
import { supportsRuntimeProviderFeature } from './chatRequests';
import {
  errorMessage,
  field,
  primary,
  read,
  readMcpBindingConnections,
  secondary,
  type Agent,
  type AgentPlugin,
  type AgentResourceList,
  type AgentRuntime,
  type AgentSkill,
  type Connection,
  type InstalledPluginRegistration,
  type InstalledPluginsResponse,
  type McpBindingIndex,
  type PluginConnection,
  type PluginSearchEntry,
  type PluginSearchRemote,
  type PluginSearchResponse,
} from './client';

type Resources = {
  skills?: AgentResourceList<AgentSkill>;
  plugins?: AgentResourceList<AgentPlugin>;
  installed?: Record<string, InstalledPluginRegistration>;
  bindings: McpBindingIndex;
  errors: string[];
};

type ScopedSearch = {
  connection: Connection;
  agentId: string;
  query: string;
  entries: PluginSearchEntry[];
  nextCursor: string | null;
  loading: boolean;
  error?: string;
};

type ConnectionIds = {
  connection: Connection;
  agentId: string;
  items: Record<string, string>;
};

function literalLoopback(connection: Connection) {
  try {
    const host = new URL(connection.baseUrl).hostname.replace(/^\[|\]$/g, '').toLowerCase();
    const octets = host.split('.').map(Number);
    return host === '::1'
      || (octets.length === 4 && octets.every((part) => Number.isInteger(part) && part >= 0 && part <= 255) && octets[0] === 127);
  } catch {
    return false;
  }
}

function pluginManagement(connection: Connection): { enabled: boolean; reason: string } {
  if (!literalLoopback(connection)) {
    return { enabled: false, reason: 'MCP 插件注册和 Agent 绑定仅支持 literal loopback CueMesh 网关。' };
  }
  if (!connection.token.trim()) {
    return { enabled: false, reason: '插件管理需要 gateway token；请先完成 CueMesh 网关认证。' };
  }
  return { enabled: true, reason: '' };
}

async function loadResources(connection: Connection, id: string): Promise<Resources> {
  const [skillResult, pluginResult] = await Promise.allSettled([
    read<{ skills: AgentResourceList<AgentSkill> }>(connection, { kind: 'agent_skills', id }),
    read<{ servers: AgentResourceList<AgentPlugin> }>(connection, { kind: 'agent_plugins', id }),
  ]);
  const errors = [skillResult, pluginResult].flatMap((result) => result.status === 'rejected' ? [errorMessage(result.reason)] : []);
  let installed: Record<string, InstalledPluginRegistration> | undefined;
  let bindings: McpBindingIndex = { ids: {}, ambiguous: [], invalid: [] };
  if (pluginResult.status === 'fulfilled'
    && pluginResult.value.servers.status === 'supported'
    && pluginManagement(connection).enabled) {
    const [installedResult] = await Promise.allSettled([
      read<InstalledPluginsResponse>(connection, { kind: 'installed_plugins' }),
    ]);
    if (installedResult.status === 'fulfilled') {
      installed = installedResult.value.plugins;
      const [connectionResult] = await Promise.allSettled([
        read<unknown>(connection, { kind: 'connections' }),
      ]);
      if (connectionResult.status === 'fulfilled') {
        bindings = readMcpBindingConnections(connectionResult.value, id, Object.keys(installed));
        if (bindings.error) errors.push(bindings.error);
      } else {
        errors.push(errorMessage(connectionResult.reason));
      }
    } else {
      errors.push(errorMessage(installedResult.reason));
    }
  }
  return {
    skills: skillResult.status === 'fulfilled' ? skillResult.value.skills : undefined,
    plugins: pluginResult.status === 'fulfilled' ? pluginResult.value.servers : undefined,
    installed,
    bindings,
    errors,
  };
}

export function bindingSupported(agent: Agent, runtime: AgentRuntime | undefined, plugin: AgentPlugin | undefined) {
  return Boolean(plugin
    && plugin.transport === 'streamable-http'
    && !plugin.drift
    && (runtime?.runtime_contract != null
      ? supportsRuntimeProviderFeature(runtime, 'mcp_plugin_binding')
      : agent.type === 'claude'));
}

export default function AgentExtensions({ connection, agent, runtime, locked, onGenerate }: {
  connection: Connection;
  agent: Agent;
  runtime?: AgentRuntime;
  locked: boolean;
  onGenerate?: () => void;
}) {
  const [loaded, setLoaded] = useState<{ connection: Connection; agentId: string; resources: Resources }>();
  const resources = loaded?.connection === connection && loaded.agentId === agent.id ? loaded.resources : undefined;
  const generation = useRef(0);
  const [reload, setReload] = useState(0);
  const [changing, setChanging] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [searchState, setSearchState] = useState<ScopedSearch>();
  const [connectionIds, setConnectionIds] = useState<ConnectionIds>();
  const management = pluginManagement(connection);
  const scopedSearch = searchState?.connection === connection && searchState.agentId === agent.id ? searchState : undefined;
  const knownConnectionIds = connectionIds?.connection === connection && connectionIds.agentId === agent.id
    ? connectionIds.items : {};
  const recoveredConnectionIds = resources?.bindings.ids ?? {};
  const effectiveConnectionIds = { ...recoveredConnectionIds, ...knownConnectionIds };

  useEffect(() => {
    const current = ++generation.current;
    setChanging('');
    setNotice('');
    setError('');
    setQuery('');
    setSearchState(undefined);
    void loadResources(connection, agent.id).then((result) => {
      if (generation.current === current) setLoaded({ connection, agentId: agent.id, resources: result });
    });
    return () => { generation.current++; };
  }, [connection, agent.id, reload]);

  async function refresh(scopeConnection: Connection, scopeAgentId: string, current: number) {
    const updated = await loadResources(scopeConnection, scopeAgentId);
    if (generation.current !== current) return false;
    setLoaded({ connection: scopeConnection, agentId: scopeAgentId, resources: updated });
    return true;
  }

  async function setDeclaredPlugin(plugin: AgentPlugin) {
    if (locked || changing || !bindingSupported(agent, runtime, plugin)) return;
    const current = generation.current;
    setChanging(`declared:${plugin.id}`);
    setNotice('');
    setError('');
    try {
      const enabled = !plugin.enabled;
      const result = await read<{ enabled: boolean }>(connection, { kind: 'set_agent_plugin', id: agent.id, plugin_id: plugin.id, enabled });
      if (generation.current !== current || !(await refresh(connection, agent.id, current))) return;
      setNotice(`${plugin.name} ${result.enabled ? '已启用' : '已停用'}`);
    } catch (cause) {
      if (generation.current === current) setError(errorMessage(cause));
    } finally {
      if (generation.current === current) setChanging('');
    }
  }

  async function searchRegistry(nextCursor?: string) {
    const q = query.trim();
    if (locked || changing || scopedSearch?.loading || !management.enabled || q.length < 3 || q.length > 100) return;
    const current = generation.current;
    const scopeConnection = connection;
    const scopeAgentId = agent.id;
    const previous = nextCursor && scopedSearch?.query === q ? scopedSearch.entries : [];
    setSearchState({ connection: scopeConnection, agentId: scopeAgentId, query: q, entries: previous, nextCursor: null, loading: true });
    try {
      const result = await read<PluginSearchResponse>(scopeConnection, { kind: 'plugin_search', q, cursor: nextCursor });
      if (generation.current !== current) return;
      if (result.source !== 'mcp-registry' || !Array.isArray(result.plugins)) throw new Error('CueMesh returned an invalid plugin search response');
      setSearchState({
        connection: scopeConnection,
        agentId: scopeAgentId,
        query: q,
        entries: [...previous, ...result.plugins],
        nextCursor: typeof result.next_cursor === 'string' ? result.next_cursor : null,
        loading: false,
      });
    } catch (cause) {
      if (generation.current === current) {
        setSearchState({ connection: scopeConnection, agentId: scopeAgentId, query: q, entries: previous, nextCursor: null, loading: false, error: errorMessage(cause) });
      }
    }
  }

  async function registerPlugin(entry: PluginSearchEntry, remote: PluginSearchRemote) {
    if (locked || changing || !management.enabled || remote.declared_headers.length > 0) return;
    const current = generation.current;
    const operation = `register:${entry.id}`;
    setChanging(operation);
    setNotice('');
    setError('');
    try {
      await read<InstalledPluginRegistration>(connection, {
        kind: 'register_plugin', id: entry.id, version: entry.version, endpoint: remote.endpoint,
      });
      if (generation.current !== current || !(await refresh(connection, agent.id, current))) return;
      setNotice(`${entry.name} 已注册；请在该 Agent 的已注册插件列表中完成绑定。`);
    } catch (cause) {
      if (generation.current === current) setError(errorMessage(cause));
    } finally {
      if (generation.current === current) setChanging('');
    }
  }

  async function toggleInstalledPlugin(registration: InstalledPluginRegistration, plugin: AgentPlugin | undefined) {
    if (locked || changing || !management.enabled || !bindingSupported(agent, runtime, plugin)) return;
    const current = generation.current;
    const operation = `binding:${registration.id}`;
    const connectionId = effectiveConnectionIds[registration.id];
    const ambiguous = resources?.bindings.ambiguous.includes(registration.id);
    const invalid = resources?.bindings.invalid.includes(registration.id);
    if (ambiguous || invalid) {
      setError(ambiguous ? '发现多个启用连接，已禁止自动解除。' : '连接记录无效，已禁止自动修改。');
      return;
    }
    const enabled = Boolean(plugin?.enabled || connectionId);
    if (enabled && !connectionId) {
      setError('该插件已有启用绑定，但当前接口没有返回连接标识。为避免误删其他 Agent 的连接，本窗口不会解除它。');
      return;
    }
    setChanging(operation);
    setNotice('');
    setError('');
    try {
      if (enabled) {
        await read<null>(connection, { kind: 'disconnect_plugin', id: connectionId });
        setConnectionIds((state) => state?.connection === connection && state.agentId === agent.id
          ? { ...state, items: Object.fromEntries(Object.entries(state.items).filter(([id]) => id !== registration.id)) }
          : state);
      } else {
        const created = await read<PluginConnection>(connection, { kind: 'connect_plugin', agent_id: agent.id, plugin_id: registration.id });
        if (!created || typeof created.id !== 'string' || !created.id.trim() || created.enabled !== true) {
          throw new Error('CueMesh returned an invalid plugin connection response');
        }
        setConnectionIds((state) => state?.connection === connection && state.agentId === agent.id
          ? { ...state, items: { ...state.items, [registration.id]: created.id } }
          : { connection, agentId: agent.id, items: { [registration.id]: created.id } });
      }
      if (generation.current !== current || !(await refresh(connection, agent.id, current))) return;
      setNotice(`${registration.id} ${enabled ? '已解除绑定' : '已绑定到当前 Agent'}。`);
    } catch (cause) {
      if (generation.current === current) setError(errorMessage(cause));
    } finally {
      if (generation.current === current) setChanging('');
    }
  }

  const installed = resources?.installed ?? {};
  const declaredPlugins = resources?.plugins?.items?.filter((plugin) => !installed[plugin.id]) ?? [];

  return <section className="cm-extension-view" aria-label="Agent 技能与插件">
    <header className="cm-page-title">
      <div><h2>技能与插件</h2><p>{agent.name || agent.id}</p></div>
      <div className="cm-page-actions">
        <button type="button" className="cm-icon" aria-label="刷新技能与插件" title="刷新" disabled={!!changing} onClick={() => setReload((value) => value + 1)}><RefreshCw size={15} /></button>
        {onGenerate && <button type="button" className="cm-primary" disabled={locked} onClick={onGenerate}><WandSparkles size={15} />生成 Skill</button>}
      </div>
    </header>
    {!resources && <p role="status" className="cm-muted">正在读取该 Agent 在网关上的配置…</p>}
    {notice && <p role="status" className="cm-muted">{notice}</p>}
    {(error || !!resources?.errors.length) && <p role="alert" className="cm-error">{[error, ...(resources?.errors ?? [])].filter(Boolean).join(' · ')}</p>}
    {resources && <>
      <section className="cm-resource-group">
        <h3><DocumentIcon decorative size={16} />Agent Skills</h3>
        {resources.skills && <ResourceState list={resources.skills} empty="该 Agent 尚未声明 Skill。" />}
        <ul>{resources.skills?.items?.map((skill) => <li key={skill.id}>
          <div><strong>{skill.name}</strong><small>{[skill.version, skill.description].filter(Boolean).join(' · ') || skill.id}</small></div>
          <span className="cm-resource-status" data-enabled={skill.enabled}>{skill.enabled ? '已启用' : '已停用'}</span>
        </li>)}</ul>
      </section>
      <section className="cm-resource-group">
        <h3><Blocks size={16} />MCP 插件</h3>
        {resources.plugins && <ResourceState list={resources.plugins} empty="该 Agent 尚未声明 MCP 插件绑定。" />}
        <ul>{declaredPlugins.map((plugin) => <li key={plugin.id}>
          <div><strong>{plugin.name}</strong><small>{[plugin.transport, plugin.description].filter(Boolean).join(' · ') || plugin.id}</small></div>
          {bindingSupported(agent, runtime, plugin)
            ? <button type="button" role="switch" aria-checked={plugin.enabled} aria-label={`${plugin.name} 启用状态`} className="cm-resource-switch"
              disabled={locked || !!changing} onClick={() => void setDeclaredPlugin(plugin)}>{plugin.enabled ? '已启用' : '已停用'}</button>
            : <span className="cm-resource-status" data-enabled={plugin.enabled}>{plugin.enabled ? '已启用' : '已停用'}</span>}
        </li>)}</ul>
      </section>
      {resources.plugins?.status === 'supported' && <section className="cm-resource-group" aria-label="已注册 MCP 插件">
        <h3><Link2 size={16} />已注册 MCP 插件</h3>
        {!management.enabled
          ? <p role="status" className="cm-muted"><ShieldAlert size={14} /> {management.reason}</p>
          : <>
            {Object.keys(installed).length === 0 && <p className="cm-muted">尚未注册社区 MCP 插件。</p>}
            <ul>{Object.values(installed).map((registration) => {
              const plugin = resources.plugins?.items?.find((item) => item.id === registration.id);
              const supported = bindingSupported(agent, runtime, plugin);
              const connectionId = effectiveConnectionIds[registration.id];
              const ambiguous = resources.bindings.ambiguous.includes(registration.id);
              const invalid = resources.bindings.invalid.includes(registration.id);
              const enabled = Boolean(plugin?.enabled || connectionId);
              return <li key={registration.id}>
                <div><strong>{registration.id}</strong><small>{registration.version} · {registration.endpoint}</small></div>
                {supported
                  ? ambiguous
                    ? <span className="cm-resource-status">发现多个启用连接，已禁止解除</span>
                    : invalid
                      ? <span className="cm-resource-status">连接记录无效，已禁止修改</span>
                      : enabled && !connectionId
                        ? <span className="cm-resource-status">已启用 · 需要连接标识才能解除</span>
                    : <button type="button" role="button" aria-label={`${registration.id} Agent 绑定状态`} className="cm-resource-switch"
                      disabled={locked || !!changing} onClick={() => void toggleInstalledPlugin(registration, plugin)}>{enabled ? '解除绑定' : '绑定到当前 Agent'}</button>
                  : <span className="cm-resource-status">当前 Agent 未声明此插件的绑定能力</span>}
              </li>;
            })}</ul>
          </>}
      </section>}
      {resources.plugins?.status === 'supported' && management.enabled && <section className="cm-resource-group" aria-label="MCP 插件发现">
        <h3><Search size={16} />发现社区 MCP 插件</h3>
        <form onSubmit={(event) => { event.preventDefault(); void searchRegistry(); }} style={{ display: 'flex', gap: '.5rem', flexWrap: 'wrap' }}>
          <input className={field} type="search" aria-label="搜索 MCP Registry" minLength={3} maxLength={100} value={query}
            placeholder="输入至少 3 个字符" onChange={(event) => setQuery(event.target.value)} disabled={locked || !!changing || !!scopedSearch?.loading} />
          <button type="submit" className={secondary} disabled={locked || !!changing || !!scopedSearch?.loading || query.trim().length < 3}><Search size={14} />搜索</button>
        </form>
        {scopedSearch?.error && <p role="alert" className="cm-error">{scopedSearch.error}</p>}
        {scopedSearch?.loading && <p role="status" className="cm-muted">正在查询 MCP Registry…</p>}
        {scopedSearch && !scopedSearch.loading && scopedSearch.entries.length === 0 && !scopedSearch.error && <p className="cm-muted">未发现可用的 Streamable HTTP MCP 插件。</p>}
        <ul>{scopedSearch?.entries.map((entry) => <li key={entry.id}>
          <div>
            <strong>{entry.name}</strong>
            <small>{[entry.review, entry.version, entry.description].filter(Boolean).join(' · ') || entry.id}</small>
            {entry.remotes.map((remote) => <div key={remote.endpoint}>
              <small>{remote.transport} · {remote.host || '未报告主机'} · {remote.endpoint}</small>
              {remote.declared_headers.length > 0 && <small className="cm-muted">声明请求头 {remote.declared_headers.join(', ')}；当前注册接口不接受凭据。</small>}
              {installed[entry.id]
                ? <span className="cm-resource-status">已注册</span>
                : <button type="button" className={primary} disabled={locked || !!changing || remote.declared_headers.length > 0}
                  onClick={() => void registerPlugin(entry, remote)}><Link2 size={14} />注册此端点</button>}
            </div>)}
          </div>
        </li>)}</ul>
        {scopedSearch?.nextCursor && <button type="button" className={secondary} disabled={!!changing || scopedSearch.loading}
          onClick={() => void searchRegistry(scopedSearch.nextCursor ?? undefined)}>加载更多</button>}
      </section>}
    </>}
  </section>;
}

function ResourceState<T>({ list, empty }: { list: AgentResourceList<T>; empty: string }) {
  if (list.status !== 'supported') return <p className="cm-muted">{list.reason || (list.status === 'unsupported' ? '当前运行时不支持此能力。' : '网关尚未确认此能力。')}</p>;
  return list.items?.length ? null : <p className="cm-muted">{empty}</p>;
}
