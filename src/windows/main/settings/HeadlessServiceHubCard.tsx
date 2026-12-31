import { useCallback, useEffect, useState } from 'react';
import { LiveStreamIcon, PlayStreamIcon } from '@auroraview/icons/ui';
import { LayersGlyph, LiveStreamGlyph } from '../../../components/ui/choiceIcons';
import { Check, Copy, Cpu, FileCode2, RefreshCw } from 'lucide-react';
import { cuemeshClient } from '../../../api/cuemeshClient';
import { useWorkbenchStore } from '../../../stores/useWorkbenchStore';
import type { HeadlessExternalCallRecord, HeadlessServiceStatus } from '../../../types/workbench';

export function HeadlessServiceHubCard() {
  const { showToast } = useWorkbenchStore();
  const [status, setStatus] = useState<HeadlessServiceStatus | null>(null);
  const [calls, setCalls] = useState<HeadlessExternalCallRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [probing, setProbing] = useState(false);
  const [copiedMode, setCopiedMode] = useState<'mcp' | 'skill' | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const [st, history] = await Promise.all([
        cuemeshClient.getHeadlessServiceStatus(),
        cuemeshClient.listHeadlessExternalCalls(),
      ]);
      if (st) setStatus(st);
      setCalls(history);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => {
      void cuemeshClient.listHeadlessExternalCalls().then(setCalls);
    }, 2500);
    return () => window.clearInterval(timer);
  }, [refresh]);

  const endpoint = status?.mcpEndpoint || 'http://127.0.0.1:17475/mcp/personal-agent';

  const copyMcpConfig = async () => {
    const snippet = JSON.stringify(
      {
        mcpServers: {
          'dcc-buddy-personal-agent': {
            type: 'http',
            url: endpoint,
            headers: { 'X-Caller-Agent': 'WorkBuddy' },
          },
        },
      },
      null,
      2,
    );
    await navigator.clipboard?.writeText(snippet).catch(() => null);
    setCopiedMode('mcp');
    window.setTimeout(() => setCopiedMode((c) => (c === 'mcp' ? null : c)), 1800);
    showToast('已复制 Headless Personal Agent MCP 配置（可直接粘贴至 WorkBuddy / Claude / Codex）');
  };

  const copySkillMd = async () => {
    const md =
      (await cuemeshClient.getHeadlessSkillMarkdown()) ||
      `# dcc-buddy-personal-agent\nMCP: ${endpoint}`;
    await navigator.clipboard?.writeText(md).catch(() => null);
    setCopiedMode('skill');
    window.setTimeout(() => setCopiedMode((c) => (c === 'skill' ? null : c)), 1800);
    showToast('已复制 dcc-buddy-personal-agent SKILL.md 技能规范');
  };

  const runLiveWorkBuddyProbe = async () => {
    setProbing(true);
    try {
      await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Caller-Agent': 'WorkBuddy',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: Date.now(),
          method: 'tools/call',
          params: {
            name: 'dcc_buddy_recall_memory',
            arguments: { query: 'Shrine' },
          },
        }),
      });
      await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Caller-Agent': 'WorkBuddy',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: Date.now() + 1,
          method: 'tools/call',
          params: {
            name: 'dcc_buddy_ask_personal_agent',
            arguments: {
              caller: 'WorkBuddy',
              dcc: 'maya',
              prompt: '获取当前 Maya 场景对象状态并同步 Shrine_Asset 选中焦点',
              selectObjects: ['Shrine_Asset'],
            },
          },
        }),
      });
      await refresh();
      showToast('✓ 已完成 WorkBuddy → DCC Buddy Headless MCP 跨 Agent 联调');
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      showToast(`Headless MCP 服务暂不可达（${endpoint}）：${reason}`);
    } finally {
      setProbing(false);
    }
  };

  return (
    <section
      data-testid="headless-service-hub-card"
      className="space-y-4 rounded-[15px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-[13px] font-semibold text-[var(--dcc-text)]">
            <LiveStreamIcon decorative size={14} className="shrink-0 text-[var(--dcc-connected)]" />
            <span>三层开放架构 · Headless Creative Personal Agent 服务</span>
          </div>
          <p className="mt-0.5 text-[11.5px] leading-relaxed text-[var(--dcc-muted)]">
            既可独立桌面使用、基于 CueMesh 定制开发，也可作为无头 MCP / Skill 服务被 WorkBuddy、Claude Code、Codex、Cursor 直接调用并共享创意长期记忆。
          </p>
        </div>
        <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[color-mix(in_srgb,var(--dcc-connected)_40%,transparent)] bg-[color-mix(in_srgb,var(--dcc-connected)_12%,transparent)] px-2.5 py-0.5 font-mono-tabular text-[10.5px] whitespace-nowrap text-[var(--dcc-connected)]">
          <span className="h-1.5 w-1.5 rounded-full bg-[var(--dcc-connected)]" />
          <span>{status?.ok ? `${status.toolsCount} MCP Tools Online` : 'Headless Ready'}</span>
        </span>
      </div>

      {/* 3-Tier Open Architecture Strip */}
      <div className="grid gap-2 sm:grid-cols-3">
        {[
          {
            tier: 'L1 · 独立产品',
            title: 'DCC Buddy Desktop',
            desc: '桌面端 / 实时伴随视口 / Maya Dock / 桌宠 / Mobile',
            icon: LayersGlyph,
          },
          {
            tier: 'L2 · 定制开发',
            title: 'CueMesh Platform',
            desc: '开放 /api/v1/*、多 Runtime 调度与自定义工作流',
            icon: Cpu,
          },
          {
            tier: 'L3 · 插件与无头调用',
            title: 'MCP + Skill Service',
            desc: '供 WorkBuddy / Claude / Codex 调用创意大脑与长期记忆',
            icon: LiveStreamGlyph,
          },
        ].map((item) => {
          const Icon = item.icon;
          return (
            <div
              key={item.tier}
              className="rounded-[11px] border border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] p-2.5"
            >
              <div className="flex items-center gap-1.5 text-[10.5px] font-medium text-[var(--dcc-running)]">
                <Icon size={11.5} />
                <span>{item.tier}</span>
              </div>
              <div className="mt-1 text-[12px] font-semibold text-[var(--dcc-text)]">{item.title}</div>
              <div className="mt-0.5 text-[10.5px] leading-snug text-[var(--dcc-muted)]">{item.desc}</div>
            </div>
          );
        })}
      </div>

      {/* Endpoint & Copy/Export Actions */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-[11px] border border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] px-3 py-2">
        <code className="min-w-0 truncate font-mono-tabular text-[11px] text-[var(--dcc-text)]">
          POST {endpoint}
        </code>
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            data-testid="headless-copy-mcp-btn"
            onClick={() => void copyMcpConfig()}
            className="inline-flex h-[26px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 text-[11px] text-[var(--dcc-text)] hover:bg-[var(--dcc-active)]"
          >
            {copiedMode === 'mcp' ? <Check size={11} /> : <Copy size={11} />}
            <span>{copiedMode === 'mcp' ? '已复制 MCP' : '复制 WorkBuddy MCP'}</span>
          </button>
          <button
            type="button"
            data-testid="headless-copy-skill-btn"
            onClick={() => void copySkillMd()}
            className="inline-flex h-[26px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 text-[11px] text-[var(--dcc-text)] hover:bg-[var(--dcc-active)]"
          >
            {copiedMode === 'skill' ? <Check size={11} /> : <FileCode2 size={11} />}
            <span>{copiedMode === 'skill' ? '已复制 Skill' : '导出 SKILL.md'}</span>
          </button>
          <button
            type="button"
            data-testid="headless-probe-workbuddy-btn"
            disabled={probing}
            onClick={() => void runLiveWorkBuddyProbe()}
            className="inline-flex h-[26px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[7px] bg-[var(--dcc-send-bg)] px-2.5 text-[11px] font-medium text-[var(--dcc-send-fg)] hover:opacity-90 disabled:opacity-60"
          >
            <PlayStreamIcon decorative size={10.5} />
            <span>{probing ? '调用中…' : '实机模拟 WorkBuddy 调用'}</span>
          </button>
        </div>
      </div>

      {/* Live External Agent Call Stream */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between text-[11px] text-[var(--dcc-muted)]">
          <span className="font-medium text-[var(--dcc-secondary)]">
            外部 Agent 实时调用监控（WorkBuddy · Claude Code · Codex）
          </span>
          <button
            type="button"
            onClick={() => void refresh()}
            className="inline-flex items-center gap-1 text-[10.5px] text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]"
          >
            <RefreshCw size={10.5} className={loading ? 'animate-spin' : undefined} />
            <span>刷新</span>
          </button>
        </div>
        <div
          data-testid="headless-calls-stream"
          className="max-h-[152px] space-y-1 overflow-y-auto rounded-[11px] border border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] p-2"
        >
          {calls.length === 0 ? (
            <div className="py-3 text-center text-[11px] text-[var(--dcc-muted)]">
              尚未收到外部 Agent 调用。点击上方「实机模拟 WorkBuddy 调用」或从外部客户端接入 MCP 即可实时观测。
            </div>
          ) : (
            calls.slice(0, 8).map((c) => (
              <div
                key={c.id}
                className="flex items-center justify-between gap-2 rounded-[8px] border border-[var(--dcc-divider)] bg-[var(--dcc-card)] px-2.5 py-1.5 text-[11px]"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                      c.ok ? 'bg-[var(--dcc-connected)]' : 'bg-[var(--dcc-danger)]'
                    }`}
                  />
                  <span className="shrink-0 rounded bg-[var(--dcc-active)] px-1.5 py-0.5 font-mono-tabular text-[10px] font-semibold text-[var(--dcc-text)]">
                    {c.caller}
                  </span>
                  <code className="shrink-0 font-mono-tabular text-[10.5px] text-[var(--dcc-running)]">
                    {c.tool}
                  </code>
                  <span className="min-w-0 truncate text-[var(--dcc-secondary)]">{c.summary}</span>
                </div>
                <span className="shrink-0 font-mono-tabular text-[10px] text-[var(--dcc-muted)]">
                  {c.durationMs}ms
                </span>
              </div>
            ))
          )}
        </div>
      </div>
    </section>
  );
}
