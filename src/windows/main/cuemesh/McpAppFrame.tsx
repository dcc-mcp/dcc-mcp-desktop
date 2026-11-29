
import { invoke } from '@tauri-apps/api/core';
import { AppBridge } from '@modelcontextprotocol/ext-apps/app-bridge';
import { CallToolResultSchema, JSONRPCMessageSchema, ToolSchema } from '@modelcontextprotocol/sdk/types.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { useEffect, useRef, useState } from 'react';
import { errorMessage, read, type Connection } from './client';

export interface AppTool {
  name: string;
  description?: string | null;
  resource_uri: string;
  inputSchema: { type: 'object'; properties?: Record<string, unknown> };
}

export interface OpenApp {
  app_id: string;
  tool: AppTool;
  tool_result: Parameters<AppBridge['sendToolResult']>[0];
}

class SandboxTransport implements Transport {
  onmessage?: Transport['onmessage'];
  onclose?: Transport['onclose'];
  onerror?: Transport['onerror'];

  constructor(private readonly target: Window, private readonly origin: string) {}

  private readonly receive = (event: MessageEvent) => {
    if (event.source !== this.target || event.origin !== this.origin) return;
    const message = JSONRPCMessageSchema.safeParse(event.data);
    if (message.success) this.onmessage?.(message.data);
    else this.onerror?.(new Error('Invalid MCP Apps message from the sandbox'));
  };

  async start() { window.addEventListener('message', this.receive); }
  async send(message: Parameters<Transport['send']>[0]) { this.target.postMessage(message, this.origin); }
  async close() {
    window.removeEventListener('message', this.receive);
    this.onclose?.();
  }
}

type Approval = {
  name: string;
  args: Record<string, unknown>;
  complete: (approved: boolean) => void;
};

const denied = { isError: true, content: [{ type: 'text' as const, text: 'The user did not approve this tool call.' }] };

export default function McpAppFrame({ connection, sessionId, app, input, serverName }: {
  connection: Connection;
  sessionId: string;
  app: OpenApp;
  input: Record<string, unknown>;
  serverName: string;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const request = useRef<Approval | undefined>(undefined);
  const [approval, setApproval] = useState<Approval>();
  const [ready, setReady] = useState(false);
  const [height, setHeight] = useState(360);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    let initialized = false;
    let calling = false;
    let bridge: AppBridge | undefined;
    const iframe = frame.current;
    const host = window.location.origin;
    const fail = (cause: unknown) => { if (active) setError(errorMessage(cause)); };
    const timer = window.setTimeout(() => fail(new Error('MCP App 沙箱或页面初始化超时。')), 15_000);

    async function start() {
      const [address, resource] = await Promise.all([
        invoke<string>('mcp_app_sandbox'),
        read<{ contents: Array<{ uri: string; mimeType: string; text: string }> }>(connection, {
          kind: 'mcp_app_resource', session_id: sessionId, app_id: app.app_id,
        }),
      ]);
      if (!active || !iframe?.contentWindow) return;
      const sandbox = new URL(address);
      if (sandbox.protocol !== 'http:' || sandbox.hostname !== '127.0.0.1'
        || sandbox.origin === host || host === 'null') throw new Error('无法建立独立的 MCP App 沙箱。');
      const matching = resource.contents.find((entry) =>
        entry.uri === app.tool.resource_uri && entry.mimeType === 'text/html;profile=mcp-app');
      if (!matching) throw new Error('MCP App 资源与原工具不匹配。');

      const definition = ToolSchema.safeParse({ ...app.tool, description: app.tool.description ?? undefined });
      const current = new AppBridge(null, { name: 'DCC-MCP Desktop', version: '1.0.0' },
        { serverTools: {}, serverResources: {} }, {
          hostContext: { theme: 'dark', locale: 'zh-CN', toolInfo: definition.success ? { tool: definition.data } : undefined },
        });
      bridge = current;
      current.onsandboxready = () => {
        if (active) void current.sendSandboxResourceReady({ html: matching.text }).catch(fail);
      };
      current.oninitialized = () => {
        if (!active) return;
        initialized = true;
        window.clearTimeout(timer);
        setReady(true);
        void current.sendToolInput({ arguments: input })
          .then(() => current.sendToolResult(app.tool_result)).catch(fail);
      };
      current.onsizechange = ({ height }) => {
        if (typeof height === 'number' && Number.isFinite(height)) setHeight(Math.max(140, Math.min(840, height)));
      };
      current.onopenlink = async () => ({ isError: true });
      current.onreadresource = async ({ uri }) => {
        if (!active || !initialized || uri !== matching.uri) throw new Error('Resource is outside this MCP App');
        return { contents: [matching] };
      };
      current.oncalltool = async ({ name, arguments: args = {} }, { signal }) => {
        if (!active || !initialized || calling || request.current || signal.aborted) return denied;
        const approved = await new Promise<boolean>((resolve) => {
          const abort = () => finish(false);
          function finish(value: boolean) {
            signal.removeEventListener('abort', abort);
            if (request.current?.complete === finish) {
              request.current = undefined;
              if (active) setApproval(undefined);
            }
            resolve(value);
          }
          request.current = { name, args, complete: finish };
          setApproval(request.current);
          signal.addEventListener('abort', abort, { once: true });
        });
        if (!approved || !active || signal.aborted) return denied;
        calling = true;
        try {
          const result = await read<unknown>(connection, {
            kind: 'mcp_app_call', session_id: sessionId, app_id: app.app_id, name, arguments: args,
          });
          return CallToolResultSchema.parse(result);
        } finally {
          calling = false;
        }
      };
      const transport = new SandboxTransport(iframe.contentWindow, sandbox.origin);
      await current.connect(transport);
      if (!active) return;
      sandbox.hash = encodeURIComponent(host);
      iframe.src = sandbox.href;
    }

    void start().catch(fail);
    return () => {
      active = false;
      window.clearTimeout(timer);
      request.current?.complete(false);
      if (bridge) {
        const current = bridge;
        if (initialized) {
          void current.teardownResource({ reason: 'Workspace closed' }, { timeout: 350 })
            .catch(() => undefined).finally(() => void current.close().catch(() => undefined));
        } else {
          void current.close().catch(() => undefined);
        }
      }
    };
  }, [app, connection, input, sessionId]);

  return <div className="cm-mcp-app">
    {error && <p className="cm-error" role="alert">{error}</p>}
    {!ready && !error && <p role="status">正在加载 MCP App…</p>}
    {approval && <section className="cm-mcp-approval" aria-label="MCP App 调用确认">
      <strong>{serverName} · {approval.name}</strong>
      <pre className="cm-file-text">{JSON.stringify(approval.args, null, 2)}</pre>
      <div className="cm-data-toolbar">
        <button type="button" className="cm-primary" onClick={() => approval.complete(true)}>允许此次调用</button>
        <button type="button" className="cm-secondary" onClick={() => approval.complete(false)}>拒绝</button>
      </div>
    </section>}
    <iframe ref={frame} title={app.tool.name} hidden={!ready || !!error}
      sandbox="allow-scripts allow-same-origin" referrerPolicy="no-referrer" style={{ height }} />
  </div>;
}
