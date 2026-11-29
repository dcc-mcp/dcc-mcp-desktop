import { Search } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { errorMessage, read, type Agent, type Connection } from './client';

interface Server {
  id: string;
  name: string;
  description?: string | null;
  transport?: string | null;
  enabled: boolean;
}

interface ServerList {
  status: string;
  items?: Server[];
  reason?: string;
}

interface RegistryEntry {
  id: string;
  name: string;
  version: string;
  description?: string | null;
  remotes: Array<{ endpoint: string; host: string }>;
}

interface RegistryPage {
  plugins: RegistryEntry[];
  next_cursor?: string | null;
}

function RegistrySearch({ connection }: { connection: Connection }) {
  const [input, setInput] = useState('');
  const [search, setSearch] = useState<{ query: string; cursor?: string }>();
  const [page, setPage] = useState<RegistryPage>();
  const [error, setError] = useState('');

  useEffect(() => {
    if (!search) return;
    let active = true;
    setPage(undefined);
    setError('');
    void read<RegistryPage>(connection, { kind: 'plugin_search', ...search })
      .then((value) => { if (active) setPage(value); })
      .catch((cause) => { if (active) setError(errorMessage(cause)); });
    return () => { active = false; };
  }, [connection, search]);

  function submit(event: FormEvent) {
    event.preventDefault();
    const query = input.trim();
    if (query.length >= 3) setSearch({ query });
  }

  return <section className="cm-data-section" aria-label="MCP 商城">
    <h2>MCP Registry</h2>
    <form onSubmit={submit} className="cm-data-toolbar">
      <input type="search" className="cm-field" aria-label="搜索 MCP Registry" placeholder="搜索 MCP 服务名称"
        value={input} maxLength={100} onChange={(event) => setInput(event.target.value)} />
      <button type="submit" className="cm-secondary" disabled={input.trim().length < 3}><Search size={14} aria-hidden />搜索</button>
    </form>
    {search && !page && !error && <p role="status">正在搜索 {search.query}…</p>}
    {error && <p className="cm-error" role="alert">{error}</p>}
    {page && <p className="cm-data-hint">{page.plugins.length ? search?.query + ' · 匹配的远程服务' : '没有匹配的远程服务。'}</p>}
    {!!page?.plugins.length && <ul className="cm-data-list">{page.plugins.map((item) => <li key={item.id}>
      <strong>{item.name}</strong><small>{item.id} · {item.version}</small>
      {item.description && <p>{item.description}</p>}
      <small>{Array.from(new Set(item.remotes.map(({ host }) => host))).join(' · ')}</small>
    </li>)}</ul>}
    {page?.next_cursor && search && <button type="button" className="cm-secondary"
      onClick={() => setSearch({ query: search.query, cursor: page.next_cursor! })}>下一页</button>}
    {search?.cursor && <button type="button" className="cm-secondary"
      onClick={() => setSearch({ query: search.query })}>返回首页</button>}
  </section>;
}

function AgentServers({ connection, agent }: { connection: Connection; agent: Agent }) {
  const [servers, setServers] = useState<ServerList>();
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    void read<{ servers: ServerList }>(connection, { kind: 'agent_mcp_servers', id: agent.id })
      .then((result) => { if (active) setServers(result.servers); })
      .catch((cause) => { if (active) setError(errorMessage(cause)); });
    return () => { active = false; };
  }, [connection, agent.id]);

  async function toggle(item: Server) {
    setBusy(item.id);
    setError('');
    try {
      const result = await read<{ enabled: boolean }>(connection, {
        kind: 'set_agent_plugin', id: agent.id, plugin_id: item.id, enabled: !item.enabled,
      });
      setServers((current) => current && ({
        ...current,
        items: current.items?.map((server) => server.id === item.id ? { ...server, enabled: result.enabled } : server),
      }));
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy('');
    }
  }

  return <>
    {error && <p className="cm-error" role="alert">{error}</p>}
    {!servers && !error && <p role="status">正在读取 Agent 的 MCP 连接…</p>}
    {servers && !servers.items?.length && <p>{servers.reason || '此 Agent 暂无已配置的 MCP 服务。'}</p>}
    {!!servers?.items?.length && <ul className="cm-data-list">{servers.items.map((item) => <li key={item.id}>
      <div className="cm-data-row">
        <strong>{item.name}</strong>
        {agent.type === 'claude' && item.transport === 'streamable-http'
          ? <button type="button" className="cm-secondary" disabled={!!busy}
            onClick={() => void toggle(item)}>{busy === item.id ? '保存中…' : item.enabled ? '停用' : '启用'}</button>
          : <small>{item.enabled ? '已启用' : '未启用'}</small>}
      </div>
      <small>{item.transport || 'MCP'}{item.id !== item.name && ' · ' + item.id}</small>
      {item.description && <p>{item.description}</p>}
    </li>)}</ul>}
  </>;
}

export default function McpConnections({ connection, agents, currentAgentId }: {
  connection: Connection;
  agents: Agent[];
  currentAgentId: string;
}) {
  const [agentId, setAgentId] = useState(currentAgentId);
  const agent = agents.find((item) => item.id === agentId) ?? agents[0];

  return <div className="cm-data-page">
    <section className="cm-data-section" aria-label="Agent MCP 连接">
      <div className="cm-data-row">
        <h2>已配置的 MCP 服务</h2>
        {agent && <select className="cm-field" aria-label="查看 Agent 的 MCP 连接" value={agent.id}
          onChange={(event) => setAgentId(event.target.value)}>
          {agents.map((item) => <option key={item.id} value={item.id}>{item.name || item.id}</option>)}
        </select>}
      </div>
      {agent ? <AgentServers key={agent.id} connection={connection} agent={agent} /> : <p>暂无可选 Agent。</p>}
    </section>
    <RegistrySearch connection={connection} />
  </div>;
}
