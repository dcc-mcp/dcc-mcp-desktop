import { useCallback, useEffect, useState } from 'react';
import { Check, Copy, Layers, RefreshCw, ShieldCheck } from 'lucide-react';
import { getMobileNetworkStatus } from '../../../api/artifactsClient';
import { provisionAgent, scanLocalAgents } from '../../../api/workbenchCommands';
import { detectPlatformCapabilities, resolveCueMeshOrigin } from '../../../platform/platformAdapter';
import type { DetectedAgent } from '../../../types/agent';

export function MagpieMcpCard() {
  const [agents, setAgents] = useState<DetectedAgent[]>([]);
  const [mcpUrl, setMcpUrl] = useState<string>(() => `${resolveCueMeshOrigin()}/mcp`);
  const [busyAgentId, setBusyAgentId] = useState<string | null>(null);
  const [copiedSnippet, setCopiedSnippet] = useState(false);
  const [statusNote, setStatusNote] = useState<string>('');

  const caps = detectPlatformCapabilities();

  const loadState = useCallback(async () => {
    try {
      const [net, detected] = await Promise.all([
        getMobileNetworkStatus().catch(() => null),
        scanLocalAgents().catch(() => []),
      ]);
      if (net?.mcp_http_url) {
        setMcpUrl(net.mcp_http_url);
      }
      setAgents(detected);
    } catch {
      // Ignore offline probe
    }
  }, []);

  useEffect(() => {
    void loadState();
  }, [loadState]);

  const mcpSnippet = JSON.stringify(
    {
      mcpServers: {
        'cuemesh-artifacts': {
          type: 'http',
          url: mcpUrl,
        },
      },
    },
    null,
    2,
  );

  const handleToggleAgent = async (agent: DetectedAgent) => {
    setBusyAgentId(agent.id);
    try {
      const res = await provisionAgent(agent.id, 'mcp', !agent.connected);
      setStatusNote(res.message);
      await loadState();
    } catch (err) {
      setStatusNote(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAgentId(null);
    }
  };

  const copyConfig = async () => {
    await navigator.clipboard.writeText(mcpSnippet);
    setCopiedSnippet(true);
    setTimeout(() => setCopiedSnippet(false), 1800);
  };

  return (
    <section className="space-y-3.5 rounded-[15px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Layers size={15} className="text-[var(--dcc-text)]" />
            <h2 className="text-[13.5px] font-semibold text-[var(--dcc-text)]">
              CueMesh Artifact MCP 能力闭环 (类 Magpie 本地 Agent 赋能)
            </h2>
          </div>
          <p className="text-[11.5px] text-[var(--dcc-muted)]">
            服务启动后自动暴露常驻 <code>/mcp</code>（及 <code>cuemesh mcp</code> stdio），为本机
            Codex / Claude Code / Antigravity 提供 <code>publish_artifact</code> 与{' '}
            <code>cuemesh.use</code> / <code>claude.use</code> 交互微应用能力。
          </p>
        </div>
        <span className="inline-flex items-center gap-1 rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 py-1 font-mono-tabular text-[11px] text-[var(--dcc-secondary)]">
          <ShieldCheck size={12} className="text-emerald-400" />
          <span>兼容 dcc-mcp-core#3069</span>
        </span>
      </div>

      {/* Endpoint & Copyable MCP Config */}
      <div className="rounded-[11px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] p-3">
        <div className="mb-1.5 flex items-center justify-between text-[11px]">
          <span className="text-[var(--dcc-muted)]">
            Streamable HTTP: <code className="text-[var(--dcc-text)]">{mcpUrl}</code> · Stdio:{' '}
            <code className="text-[var(--dcc-text)]">cuemesh mcp</code>
          </span>
          <button
            type="button"
            onClick={() => void copyConfig()}
            className="inline-flex items-center gap-1 rounded-md border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 py-0.5 text-[11px] text-[var(--dcc-text)] hover:border-[var(--dcc-border-strong)]"
          >
            {copiedSnippet ? <Check size={11} /> : <Copy size={11} />}
            <span>{copiedSnippet ? '已复制 JSON' : '复制 MCP 配置'}</span>
          </button>
        </div>
        <pre className="overflow-x-auto font-mono-tabular text-[11px] leading-relaxed text-[var(--dcc-secondary)]">
          {mcpSnippet}
        </pre>
      </div>

      {/* Backup-First Local Agent Provisioning */}
      {caps.canProvisionLocalAgentFiles && agents.length > 0 && (
        <div className="space-y-2">
          <div className="text-[11.5px] font-medium text-[var(--dcc-secondary)]">
            一键无损挂载到本机 Agent（Backup-First，绝不覆盖用户自有配置）
          </div>
          <div className="grid gap-2 sm:grid-cols-3">
            {agents.map((ag) => (
              <div
                key={ag.id}
                className="flex items-center justify-between rounded-[10px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-3 py-2"
              >
                <div className="min-w-0">
                  <div className="truncate text-[12px] font-medium text-[var(--dcc-text)]">
                    {ag.display_name}
                  </div>
                  <div className="truncate text-[10.5px] text-[var(--dcc-muted)]">
                    {ag.installed ? (ag.connected ? '已挂载桥接' : '已安装') : '未检测到目录'}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={busyAgentId === ag.id}
                  onClick={() => void handleToggleAgent(ag)}
                  className={`inline-flex h-[26px] shrink-0 items-center gap-1 rounded-full px-2.5 text-[11px] font-medium transition-colors ${
                    ag.connected
                      ? 'border border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] text-[var(--dcc-text)]'
                      : 'bg-[var(--dcc-ink-btn)] text-[var(--dcc-ink-btn-fg)]'
                  }`}
                >
                  {busyAgentId === ag.id && <RefreshCw size={10} className="animate-spin" />}
                  <span>{ag.connected ? '已启用' : '挂载'}</span>
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {statusNote && (
        <div className="text-[11px] text-[var(--dcc-muted)]">{statusNote}</div>
      )}
    </section>
  );
}
