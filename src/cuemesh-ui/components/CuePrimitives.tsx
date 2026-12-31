import React, { useEffect, useRef, useState } from 'react';
import { SnapshotCameraIcon } from '@auroraview/icons/ui';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Lock,
  PauseCircle,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Terminal,
  X,
} from 'lucide-react';
import {
  describePanelCapabilityScope,
  evaluatePanelToolCall,
} from '../sdk/panelCapabilities';
import type {
  AgentSleepState,
  CueActionProposal,
  CueMcpAppDescriptor,
  CueTargetEntity,
  CueToolReceipt,
} from '../sdk/types';

export function SleepStateBadge({
  state,
  compact = false,
}: {
  state: AgentSleepState;
  compact?: boolean;
}) {
  if (state === 'sleeping') {
    return (
      <span className="inline-flex items-center gap-1.5 rounded border border-[#2a2a2f] bg-[#161618] px-2 py-0.5 font-mono text-[10px] text-[#8e8e93] tabular-nums">
        <span className="h-1.5 w-1.5 rounded-full border border-[#71717a]" />
        {compact ? '0 tok' : 'Sleeping · 0 tok'}
      </span>
    );
  }
  if (state === 'deferred') {
    return (
      <span className="inline-flex items-center gap-1.5 rounded border border-[#f59e0b]/35 bg-[#f59e0b]/10 px-2 py-0.5 font-mono text-[10px] text-[#fbbf24] tabular-nums">
        <span className="h-1.5 w-1.5 rounded-full bg-[#f59e0b]" />
        {compact ? 'Deferred' : 'Deferred · 0 tok'}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 rounded border border-[#3b82f6]/40 bg-[#3b82f6]/10 px-2 py-0.5 font-mono text-[10px] text-[#93c5fd] tabular-nums">
      <span className="dcc-pulse h-1.5 w-1.5 rounded-full bg-[#3b82f6]" />
      {compact ? 'Awake' : 'Awake · Running'}
    </span>
  );
}

export function OpenBotAvatar({
  avatar,
  mark,
  sleepState,
  size = 'md',
}: {
  avatar: string;
  mark: string;
  sleepState?: AgentSleepState;
  size?: 'sm' | 'md';
}) {
  const box = size === 'sm' ? 'h-7 w-7 text-[10px]' : 'h-8 w-8 text-[11px]';
  const variant = avatar.split(':')[1] ?? 'controller';
  const ringTone =
    sleepState === 'deferred'
      ? 'border-[#f59e0b]/50'
      : sleepState === 'awake'
        ? 'border-[#3b82f6]/60'
        : 'border-[#323238]';

  return (
    <div
      className={`relative flex ${box} shrink-0 items-center justify-center rounded-[7px] border ${ringTone} bg-[#1c1c20] font-mono font-semibold text-[#e4e4e7] select-none`}
      title={avatar}
    >
      {variant === 'controller' ? (
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <rect x="2.5" y="3.5" width="11" height="9" rx="2" stroke="currentColor" strokeWidth="1.3" />
          <circle cx="6" cy="8" r="1" fill="currentColor" />
          <circle cx="10" cy="8" r="1" fill="currentColor" />
        </svg>
      ) : variant === 'automator' ? (
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <polygon points="8,2 13.5,5.2 13.5,10.8 8,14 2.5,10.8 2.5,5.2" stroke="currentColor" strokeWidth="1.3" />
          <circle cx="8" cy="8" r="1.5" fill="currentColor" />
        </svg>
      ) : (
        <span>{mark}</span>
      )}
      {sleepState && (
        <span
          className={`absolute -right-0.5 -bottom-0.5 h-2 w-2 rounded-full border border-[#141415] ${
            sleepState === 'deferred'
              ? 'bg-[#f59e0b]'
              : sleepState === 'awake'
                ? 'bg-[#3b82f6]'
                : 'bg-[#52525b]'
          }`}
        />
      )}
    </div>
  );
}

const APP_TAG_STYLE: Record<string, { short: string; tone: string }> = {
  blender: { short: 'BL', tone: 'text-[#fbbf24] border-[#fbbf24]/30' },
  maya: { short: 'MY', tone: 'text-[#38bdf8] border-[#38bdf8]/30' },
  houdini: { short: 'HD', tone: 'text-[#fb7185] border-[#fb7185]/30' },
  unreal: { short: 'UE', tone: 'text-[#e4e4e7] border-[#52525b]' },
  zbrush: { short: 'ZB', tone: 'text-[#d4d4d8] border-[#52525b]' },
  workspace: { short: 'WS', tone: 'text-[#86efac] border-[#22c55e]/30' },
  browser: { short: 'BR', tone: 'text-[#93c5fd] border-[#3b82f6]/30' },
};

export function TargetContextBadge({
  target,
  compact = false,
}: {
  target: Pick<
    CueTargetEntity,
    'app' | 'display_id' | 'pid_or_ref' | 'mode_badge' | 'dirty_state' | 'lease_owner'
  >;
  compact?: boolean;
}) {
  const meta = APP_TAG_STYLE[target.app.toLowerCase()] ?? {
    short: target.app.slice(0, 2).toUpperCase(),
    tone: 'text-[#d4d4d8] border-[#3f3f46]',
  };
  return (
    <span className="inline-flex items-center gap-1.5 rounded-[6px] border border-[#2a2a30] bg-[#18181b] px-2 py-1 text-[11px] text-[#d4d4d8]">
      <span
        className={`inline-flex h-4 w-4 items-center justify-center rounded-[3px] border bg-[#121214] font-mono text-[9px] font-semibold ${meta.tone}`}
      >
        {meta.short}
      </span>
      <span className="font-medium text-[#ececef]">{target.display_id}</span>
      {!compact && (
        <span className="font-mono text-[10px] text-[#71717a] tabular-nums">
          {target.pid_or_ref} · {target.mode_badge.toUpperCase()}
        </span>
      )}
      {target.dirty_state === 'unsaved' && (
        <span className="rounded bg-[#f59e0b]/15 px-1 py-0.2 font-mono text-[9px] text-[#fbbf24]">
          unsaved
        </span>
      )}
      {target.lease_owner && (
        <span className="inline-flex items-center gap-0.5 font-mono text-[9px] text-[#a1a1aa]">
          <Lock size={9} /> {compact ? 'locked' : target.lease_owner}
        </span>
      )}
    </span>
  );
}

/**
 * Lightweight streaming-safe Markdown & Code block renderer with copy support.
 */
export function CueMarkdownBlock({ content }: { content: string }) {
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null);
  const segments = content.split(/(```[\s\S]*?```)/g);

  const renderInline = (line: string) => {
    const parts = line.split(/(`[^`]+`|\*\*[^*]+\*\*)/g);
    return parts.map((part, i) => {
      if (part.startsWith('`') && part.endsWith('`')) {
        return (
          <code
            key={i}
            className="rounded border border-[#292930] bg-[#111114] px-1.5 py-0.2 font-mono text-[11.5px] text-[#e4e4e7]"
          >
            {part.slice(1, -1)}
          </code>
        );
      }
      if (part.startsWith('**') && part.endsWith('**')) {
        return (
          <strong key={i} className="font-semibold text-[#ececef]">
            {part.slice(2, -2)}
          </strong>
        );
      }
      return <React.Fragment key={i}>{part}</React.Fragment>;
    });
  };

  return (
    <div className="space-y-2 text-[13px] leading-relaxed text-[#d4d4d8]">
      {segments.map((seg, idx) => {
        if (seg.startsWith('```') && seg.endsWith('```')) {
          const raw = seg.slice(3, -3);
          const firstNewline = raw.indexOf('\n');
          const lang = firstNewline > -1 ? raw.slice(0, firstNewline).trim() : 'code';
          const code = firstNewline > -1 ? raw.slice(firstNewline + 1) : raw;
          return (
            <div
              key={idx}
              className="overflow-hidden rounded-[6px] border border-[#26262d] bg-[#0f0f12]"
            >
              <div className="flex items-center justify-between border-b border-[#1e1e24] bg-[#151519] px-2.5 py-1 font-mono text-[10px] text-[#71717a]">
                <span>{lang || 'snippet'}</span>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard?.writeText(code);
                    setCopiedIdx(idx);
                    globalThis.setTimeout(() => setCopiedIdx(null), 1200);
                  }}
                  className="inline-flex items-center gap-1 text-[#a1a1aa] hover:text-[#ececef]"
                >
                  <Copy size={10} />
                  <span>{copiedIdx === idx ? '已复制' : '复制'}</span>
                </button>
              </div>
              <pre className="overflow-x-auto p-2.5 font-mono text-[11px] leading-relaxed text-[#e4e4e7]">
                {code}
              </pre>
            </div>
          );
        }
        const trimmed = seg.trim();
        if (!trimmed) return null;
        return (
          <p key={idx} className="whitespace-pre-line">
            {renderInline(trimmed)}
          </p>
        );
      })}
    </div>
  );
}

const MCP_APP_CSP_META = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:;" />`;

export function enforceMcpAppCsp(rawHtml: string): string {
  const sanitized = rawHtml.replace(
    /<meta\b[^>]*http-equiv\s*=\s*["']?content-security-policy["']?[^>]*>/gi,
    '',
  );
  if (/<head(?:\s[^>]*)?>/i.test(sanitized)) {
    return sanitized.replace(/<head(?:\s[^>]*)?>/i, (match) => `${match}${MCP_APP_CSP_META}`);
  }
  if (/<html(?:\s[^>]*)?>/i.test(sanitized)) {
    return sanitized.replace(
      /<html(?:\s[^>]*)?>/i,
      (match) => `${match}<head>${MCP_APP_CSP_META}</head>`,
    );
  }
  return `<!doctype html><html><head><meta charset="utf-8" />${MCP_APP_CSP_META}</head><body>${sanitized}</body></html>`;
}

/**
 * Sandboxed MCP Apps Host implementing CueMesh's opaque-origin JSON-RPC bridge
 * (ui/notifications/sandbox-proxy-ready -> ui/notifications/sandbox-resource-ready).
 */
export function McpAppSandboxHost({
  app,
  onCallTool,
}: {
  app: CueMcpAppDescriptor;
  onCallTool?: (toolName: string, args: Record<string, unknown>) => Promise<unknown>;
}) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [bridgeStatus, setBridgeStatus] = useState<
    'mounting' | 'ready' | 'calling' | 'called' | 'preview_only' | 'denied' | 'failed'
  >('mounting');
  const [lastCallTool, setLastCallTool] = useState<string | null>(null);
  const [denialMessage, setDenialMessage] = useState<string | null>(null);

  const capabilityScopeLabel = describePanelCapabilityScope(app);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onMessage = (event: MessageEvent) => {
      if (event.source !== iframeRef.current?.contentWindow) return;
      const payload = event.data as {
        id?: string | number | null;
        method?: string;
        params?: { name?: string; arguments?: Record<string, unknown> };
      };
      if (payload?.method === 'ui/notifications/sandbox-proxy-ready') {
        setBridgeStatus('ready');
        iframeRef.current?.contentWindow?.postMessage(
          {
            jsonrpc: '2.0',
            method: 'ui/notifications/sandbox-resource-ready',
            params: { uri: app.resource_uri },
          },
          '*',
        );
      } else if (payload?.method === 'tools/call') {
        const toolName = payload.params?.name ?? '';
        const args = payload.params?.arguments ?? {};
        setLastCallTool(toolName || '(unnamed)');

        const auth = evaluatePanelToolCall(app, toolName);
        if (!auth.allowed) {
          const reasonMsg = auth.message ?? `Tool "${toolName}" is not permitted.`;
          setBridgeStatus('denied');
          setDenialMessage(reasonMsg);
          iframeRef.current?.contentWindow?.postMessage(
            {
              jsonrpc: '2.0',
              id: payload.id ?? null,
              error: {
                code: -32003,
                message: reasonMsg,
              },
            },
            '*',
          );
          return;
        }

        if (!onCallTool) {
          setBridgeStatus('preview_only');
          setDenialMessage(null);
          return;
        }
        setDenialMessage(null);
        setBridgeStatus('calling');
        void onCallTool(toolName, args)
          .then((result) => {
            setBridgeStatus('called');
            iframeRef.current?.contentWindow?.postMessage(
              { jsonrpc: '2.0', id: payload.id ?? null, result },
              '*',
            );
          })
          .catch((err: unknown) => {
            setBridgeStatus('failed');
            setDenialMessage(err instanceof Error ? err.message : 'App tool call failed');
            iframeRef.current?.contentWindow?.postMessage(
              {
                jsonrpc: '2.0',
                id: payload.id ?? null,
                error: {
                  code: -32000,
                  message: err instanceof Error ? err.message : 'App tool call failed',
                },
              },
              '*',
            );
          });
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [app, onCallTool]);

  const cspWrappedHtml = enforceMcpAppCsp(app.html_source);

  const statusText =
    bridgeStatus === 'called'
      ? `AppBridge RPC: ${lastCallTool} ✓`
      : bridgeStatus === 'calling'
        ? `Relaying ${lastCallTool}…`
        : bridgeStatus === 'denied'
          ? `Capability Denied: ${lastCallTool}`
          : bridgeStatus === 'preview_only'
            ? `Preview Sandbox (offline): ${lastCallTool}`
            : bridgeStatus === 'failed'
              ? `RPC Failed: ${lastCallTool}`
              : bridgeStatus === 'ready'
                ? `Sandbox Isolated · ${capabilityScopeLabel}`
                : 'Initializing…';

  return (
    <div className="overflow-hidden rounded-[6px] border border-[#282830] bg-[#101013]">
      <div className="flex items-center justify-between gap-2 border-b border-[#202026] bg-[#16161a] px-2.5 py-1 font-mono text-[10px] text-[#8e8e93]">
        <span className="flex min-w-0 items-center gap-1.5">
          <Sparkles size={10} className="shrink-0 text-[#a1a1aa]" />
          <span className="truncate">{app.title}</span>
          <span className="truncate text-[#5c5c62]">({app.resource_uri})</span>
        </span>
        <span
          className={`shrink-0 text-[9px] ${
            bridgeStatus === 'failed' || bridgeStatus === 'denied'
              ? 'text-[#fca5a5]'
              : bridgeStatus === 'preview_only'
                ? 'text-[#fbbf24]'
                : 'text-[#4ade80]'
          }`}
        >
          {statusText}
        </span>
      </div>
      {denialMessage && (
        <div
          role="alert"
          data-testid="mcp-app-capability-denied"
          className="border-b border-[var(--dcc-pr-error-border)] bg-[var(--dcc-pr-error-bg)] px-2.5 py-1.5 font-mono text-[10px] text-[var(--dcc-pr-error-fg)]"
        >
          {denialMessage}
        </div>
      )}
      <iframe
        ref={iframeRef}
        title={app.title}
        sandbox="allow-scripts"
        srcDoc={cspWrappedHtml}
        className="h-[108px] w-full border-0 bg-[#101013]"
      />
    </div>
  );
}

export function ToolReceiptCapsule({ item }: { item: CueToolReceipt }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="rounded-[6px] border border-[#242429] bg-[#141416] text-[11px]">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left hover:bg-[#1b1b1f]"
      >
        <span className="flex min-w-0 items-center gap-2">
          <Terminal size={12} className="shrink-0 text-[#8e8e93]" />
          <span className="truncate font-mono text-[11px] text-[#d4d4d8]">{item.tool_name}</span>
          <span className="truncate text-[10px] text-[#71717a]">· {item.target_label}</span>
        </span>
        <span className="flex shrink-0 items-center gap-2 font-mono text-[10px] text-[#71717a] tabular-nums">
          <span>{item.duration_ms}ms</span>
          {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        </span>
      </button>
      {open && (
        <div className="space-y-1 border-t border-[#222226] bg-[#101012] px-2.5 py-2 font-mono text-[10px]">
          <div className="text-[#8e8e93]">$ {item.command_preview}</div>
          <div className="text-[#22c55e]">{item.result_summary}</div>
        </div>
      )}
    </div>
  );
}

export function ActionProposalCard({
  proposal,
  onDecide,
  onCallMcpTool,
  compact = false,
}: {
  proposal: CueActionProposal;
  onDecide: (proposalId: string, decision: 'approved' | 'rejected') => void;
  onCallMcpTool?: (appId: string, toolName: string, args: Record<string, unknown>) => Promise<unknown>;
  compact?: boolean;
}) {
  const [showSandbox, setShowSandbox] = useState(!compact);
  const isPending = proposal.status === 'pending';

  return (
    <div
      className={`rounded-[8px] border ${
        isPending
          ? 'border-[#f59e0b]/40 bg-[#191816]'
          : proposal.status === 'approved'
            ? 'border-[#22c55e]/30 bg-[#161917]'
            : 'border-[#2a2a30] bg-[#17171a]'
      } p-3`}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="inline-flex items-center gap-1 rounded border border-[#f59e0b]/35 bg-[#f59e0b]/10 px-1.5 py-0.5 font-mono text-[9px] uppercase tracking-wider text-[#fbbf24]">
              <PauseCircle size={10} />
              {isPending ? 'Deferred Permission · 0 tok/hr' : `Proposal ${proposal.status}`}
            </span>
            <span className="font-mono text-[10px] text-[#8e8e93] tabular-nums">
              #{proposal.proposal_id} · Bound: {proposal.captured_target_label}
            </span>
          </div>
          <h4 className="text-[13px] font-semibold text-[#ececef]">{proposal.title}</h4>
        </div>

        {!compact && (
          <button
            type="button"
            onClick={() => setShowSandbox((v) => !v)}
            className="rounded border border-[#2e2e34] bg-[#202025] px-2 py-1 font-mono text-[10px] text-[#b4b4bc] hover:border-[#45454f] hover:text-[#ececef]"
          >
            {showSandbox ? '收起沙箱预演' : '展开 MCP App 预演'}
          </button>
        )}
      </div>

      <p className="mt-1.5 text-[12px] leading-relaxed text-[#b4b4bc]">{proposal.summary}</p>

      {isPending && (
        <div className="mt-2 flex items-center gap-1.5 rounded border border-[#2b2924] bg-[#131210] px-2.5 py-1.5 text-[11px] text-[#d6d3d1]">
          <ShieldAlert size={13} className="shrink-0 text-[#f59e0b]" />
          <span>{proposal.risk_reason}</span>
        </div>
      )}

      {showSandbox && (
        <div className="mt-2.5 space-y-2">
          {proposal.mcp_app_html && (
            <McpAppSandboxHost
              app={{
                app_id: `app_${proposal.proposal_id}`,
                server_id: 'cuemesh-broker',
                tool_name: 'preview_proposal',
                title: 'MCP Apps Opaque Preview',
                resource_uri: proposal.mcp_app_uri,
                html_source: proposal.mcp_app_html,
                read_only: true,
              }}
            />
          )}

          <div className="overflow-hidden rounded-[6px] border border-[#27272d] bg-[#111113]">
            <div className="grid grid-cols-1 gap-1.5 border-b border-[#1f1f24] p-2.5 font-mono text-[10px] sm:grid-cols-2">
              <div className="rounded border border-[#26262b] bg-[#151518] p-2">
                <div className="mb-0.5 text-[9px] uppercase tracking-wider text-[#71717a]">
                  Baseline
                </div>
                <div className="text-[#a1a1aa]">{proposal.before_spec}</div>
              </div>
              <div className="rounded border border-[#22c55e]/25 bg-[#141916] p-2">
                <div className="mb-0.5 text-[9px] uppercase tracking-wider text-[#4ade80]">
                  Projected After
                </div>
                <div className="text-[#ececef]">{proposal.after_spec}</div>
              </div>
            </div>
            <div className="divide-y divide-[#1d1d22]">
              {proposal.operations.map((op, index) => (
                <div key={op.id} className="px-2.5 py-1.5 text-[11px]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[10px] text-[#d4d4d8]">
                      {index + 1}. {op.tool}
                    </span>
                    {op.reversible && (
                      <span className="font-mono text-[9px] text-[#71717a]">reversible</span>
                    )}
                  </div>
                  <div className="text-[11px] text-[#8e8e93]">{op.summary}</div>
                  <div className="mt-0.5 font-mono text-[10px] text-[#a1a1aa]">
                    {op.diff_preview}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <span className="font-mono text-[10px] text-[#71717a]">
          单次确认将唤醒执行全部 {proposal.operations.length} 步并自动归入休眠
        </span>
        {isPending ? (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onDecide(proposal.proposal_id, 'rejected')}
              className="inline-flex items-center gap-1 rounded-[6px] border border-[#34343b] bg-[#1e1e22] px-2.5 py-1.5 text-[11px] text-[#b4b4bc] transition-transform active:scale-[0.97] hover:border-[#4d4d57] hover:text-[#ececef]"
            >
              <X size={12} /> 驳回
            </button>
            <button
              type="button"
              onClick={() => onDecide(proposal.proposal_id, 'approved')}
              className="inline-flex items-center gap-1.5 rounded-[6px] bg-[#ececef] px-3 py-1.5 text-[11px] font-semibold text-[#111112] transition-transform active:scale-[0.97] hover:bg-white"
            >
              <Check size={13} /> 放行并唤醒执行
            </button>
          </div>
        ) : (
          <span
            className={`font-mono text-[11px] font-medium ${
              proposal.status === 'approved' ? 'text-[#22c55e]' : 'text-[#8e8e93]'
            }`}
          >
            {proposal.status === 'approved' ? '✓ 已原子执行完毕' : '✕ 已驳回且未写入'}
          </span>
        )}
      </div>
    </div>
  );
}

export function ViewportCompareStage({ target }: { target?: CueTargetEntity }) {
  const [splitPct, setSplitPct] = useState(55);
  const [frameRev, setFrameRev] = useState(1);
  const [capturing, setCapturing] = useState(false);

  const handleCapture = () => {
    setCapturing(true);
    globalThis.setTimeout(() => {
      setFrameRev((r) => r + 1);
      setCapturing(false);
    }, 260);
  };

  if (!target) {
    return (
      <div className="rounded-[8px] border border-[#222226] bg-[#141416] p-3 text-[11px] text-[#71717a]">
        使用输入框下方的 <span className="font-mono text-[#d4d4d8]">@</span> 绑定在线宿主实例即可抓拍实时视口帧。
      </div>
    );
  }

  return (
    <div className="space-y-2 rounded-[8px] border border-[#242429] bg-[#141416] p-2.5">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1.5 text-[11px] font-medium text-[#d4d4d8]">
          <SnapshotCameraIcon decorative size={12} className="text-[#8e8e93]" />
          <span>实时视口抓帧 (640×360)</span>
        </div>
        <button
          type="button"
          onClick={handleCapture}
          className="inline-flex items-center gap-1 rounded border border-[#2e2e34] bg-[#1d1d21] px-2 py-0.5 font-mono text-[10px] text-[#b4b4bc] hover:border-[#464650] hover:text-[#ececef]"
        >
          <RefreshCw size={10} className={capturing ? 'animate-spin' : ''} />
          抓拍 #{frameRev}
        </button>
      </div>

      <div className="relative aspect-video w-full overflow-hidden rounded-[6px] border border-white/10 bg-[#0d0d0f] select-none">
        <svg viewBox="0 0 320 180" className="h-full w-full">
          <defs>
            <pattern id="cue-grid" width="20" height="20" patternUnits="userSpaceOnUse">
              <path d="M 20 0 L 0 0 0 20" fill="none" stroke="#1e1e24" strokeWidth="0.7" />
            </pattern>
            <clipPath id="cue-after-clip">
              <rect x={(320 * splitPct) / 100} y="0" width={320 - (320 * splitPct) / 100} height="180" />
            </clipPath>
          </defs>
          <rect width="320" height="180" fill="url(#cue-grid)" />
          <line x1="0" y1="138" x2="320" y2="138" stroke="#2c2c35" strokeWidth="1" />

          <g stroke="#71717a" strokeWidth="1.1" fill="#1d1d22">
            <polygon points="160,34 214,64 202,130 118,130 106,64" />
            <line x1="160" y1="34" x2="160" y2="130" strokeDasharray="3 2" />
            <line x1="106" y1="64" x2="214" y2="64" />
          </g>

          <g clipPath="url(#cue-after-clip)">
            <rect width="320" height="180" fill="#101216" fillOpacity="0.55" />
            <polygon
              points="160,34 214,64 202,130 118,130 106,64"
              fill="#272c35"
              stroke="#93c5fd"
              strokeWidth="1.4"
            />
            <polyline
              points="160,44 160,86 196,68"
              fill="none"
              stroke="#22c55e"
              strokeWidth="1.5"
            />
            <circle cx="160" cy="86" r="3" fill="#22c55e" />
            <circle cx="196" cy="68" r="2.5" fill="#22c55e" />
          </g>

          <line
            x1={(320 * splitPct) / 100}
            y1="0"
            x2={(320 * splitPct) / 100}
            y2="180"
            stroke="#ececef"
            strokeWidth="1"
          />
        </svg>

        <div className="pointer-events-none absolute top-2 left-2 rounded bg-black/65 px-1.5 py-0.5 font-mono text-[9px] text-[#a1a1aa]">
          BEFORE
        </div>
        <div className="pointer-events-none absolute top-2 right-2 rounded bg-black/65 px-1.5 py-0.5 font-mono text-[9px] text-[#86efac]">
          PROJECTED · #{frameRev}
        </div>
        <div className="pointer-events-none absolute bottom-1.5 left-2 font-mono text-[9px] text-[#8e8e93]">
          {target.resource_name ?? target.display_id} · Sel({target.selection.length})
        </div>
      </div>

      <div className="flex items-center gap-2">
        <span className="font-mono text-[9px] text-[#71717a]">A/B 对比</span>
        <input
          type="range"
          min={10}
          max={90}
          value={splitPct}
          onChange={(e) => setSplitPct(Number(e.target.value))}
          aria-label="视口前后对比滑杆"
          className="h-1 flex-1 accent-[#e4e4e7]"
        />
        <span className="w-8 text-right font-mono text-[9px] text-[#8e8e93] tabular-nums">
          {splitPct}%
        </span>
      </div>
    </div>
  );
}
