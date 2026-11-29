
import { lazy, Suspense, useEffect, useState, type FormEvent } from 'react';
import type { AppTool, OpenApp } from './McpAppFrame';
import { errorMessage, read, type Connection } from './client';

const McpAppFrame = lazy(() => import('./McpAppFrame'));

interface Server {
  id: string;
  name: string;
}

export default function McpAppsPanel({ connection, sessionId }: { connection: Connection; sessionId: string }) {
  const [servers, setServers] = useState<Server[]>();
  const [selected, setSelected] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    void read<{ servers: Server[] }>(connection, { kind: 'mcp_app_servers', session_id: sessionId })
      .then(({ servers }) => { if (active) setServers(servers); })
      .catch((cause) => { if (active) setError(errorMessage(cause)); });
    return () => { active = false; };
  }, [connection, sessionId]);

  const server = servers?.find(({ id }) => id === selected);
  return <div className="cm-preview-body cm-mcp-apps">
    {error && <p className="cm-error" role="alert">{error}</p>}
    {!servers && !error && <p role="status">正在读取会话的 MCP 连接…</p>}
    {servers?.length === 0 && <p>当前 Agent 暂无已启用的 Streamable HTTP MCP 连接。</p>}
    {!!servers?.length && <select className="cm-field" aria-label="MCP App 服务器" value={selected}
      onChange={(event) => setSelected(event.target.value)}>
      <option value="">选择 MCP 服务器</option>
      {servers.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
    </select>}
    {server && <ServerApps key={server.id} connection={connection} sessionId={sessionId} server={server} />}
  </div>;
}

function ServerApps({ connection, sessionId, server }: { connection: Connection; sessionId: string; server: Server }) {
  const [tools, setTools] = useState<AppTool[]>();
  const [selected, setSelected] = useState('');
  const [args, setArgs] = useState('{}');
  const [opened, setOpened] = useState<{ app: OpenApp; input: Record<string, unknown> }>();
  const [error, setError] = useState('');
  const [running, setRunning] = useState(false);

  useEffect(() => {
    let active = true;
    void read<{ apps: AppTool[] }>(connection, { kind: 'mcp_app_tools', session_id: sessionId, server_id: server.id })
      .then(({ apps }) => { if (active) setTools(apps); })
      .catch((cause) => { if (active) setError(errorMessage(cause)); });
    return () => { active = false; };
  }, [connection, server.id, sessionId]);

  const tool = tools?.find(({ name }) => name === selected);
  async function open(event: FormEvent) {
    event.preventDefault();
    if (!tool || running) return;
    setError('');
    setRunning(true);
    try {
      const input: unknown = JSON.parse(args);
      if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('参数必须是 JSON 对象。');
      const values = input as Record<string, unknown>;
      const result = await read<OpenApp>(connection, { kind: 'open_mcp_app', session_id: sessionId,
        server_id: server.id, tool: tool.name, arguments: values });
      if (!result.app_id) {
        setError(result.tool_result.content.flatMap((part) => part.type === 'text' ? [part.text] : []).join('\n')
          || 'MCP 工具未能启动此 App。');
      } else {
        setOpened({ app: result, input: values });
      }
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setRunning(false);
    }
  }

  if (opened) return <>
    <div className="cm-data-row"><strong>{opened.app.tool.name}</strong>
      <button type="button" className="cm-secondary" onClick={() => setOpened(undefined)}>关闭 App</button>
    </div>
    <Suspense fallback={<p role="status">正在加载 MCP App 组件…</p>}>
      <McpAppFrame key={opened.app.app_id} connection={connection} sessionId={sessionId} serverName={server.name}
        app={opened.app} input={opened.input} />
    </Suspense>
  </>;

  return <>
    {!tools && !error && <p role="status">正在读取 Apps…</p>}
    {tools?.length === 0 && <p>此服务器没有声明可启动的 MCP App。</p>}
    {!!tools?.length && <form className="cm-mcp-open" onSubmit={(event) => void open(event)}>
      <select className="cm-field" aria-label="选择 MCP App" value={selected} disabled={running}
        onChange={(event) => { setSelected(event.target.value); setArgs('{}'); setError(''); }}>
        <option value="">选择 MCP App</option>
        {tools.map((item) => <option key={item.name} value={item.name}>{item.name}</option>)}
      </select>
      {tool?.description && <p>{tool.description}</p>}
      {tool && <>
        <label className="cm-mcp-open">工具参数（JSON）
          <textarea className="cm-field" value={args} onChange={(event) => setArgs(event.target.value)} rows={3} disabled={running} />
        </label>
        {Object.keys(tool.inputSchema?.properties ?? {}).length > 0 &&
          <details><summary>参数结构</summary><pre className="cm-file-text">{JSON.stringify(tool.inputSchema, null, 2)}</pre></details>}
      </>}
      <button type="submit" className="cm-primary" disabled={running || !tool}>{running ? '正在启动…' : '运行并打开 App'}</button>
    </form>}
    {error && <p className="cm-error" role="alert">{error}</p>}
  </>;
}
