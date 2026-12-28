import { lazy, Suspense, useState } from 'react';
import { formatBuddyEventSummary } from '../../api/buddyClient';
import { CommandReceiptList } from '../../components/CommandReceiptBlock';
import type {
  CommandReceipt,
  ReceiptCapability,
  ToolOutputRef,
} from '../../lib/commandReceipts';
import { useBuddyStore } from '../../stores/useBuddyStore';
import {
  BUDDY_ROLE_COLORS,
  BUDDY_ROLE_LABELS,
  type BuddyStatus,
  type SessionSnapshot,
  type TimestampedBuddyEvent,
} from '../../types/buddy';
import type { GatewayCallEvent } from '../../types/gateway';
import type { ReviewRequest } from '../../lib/workspaceReceipts';
import type { WorkspaceLink } from './remote/workspaceClient';

const RemoteWorkspace = lazy(() => import('./remote/RemoteWorkspace'));

interface ObservabilityViewProps {
  events: GatewayCallEvent[];
  workspace?: WorkspaceLink;
  onReview?: (request: ReviewRequest) => void;
  buddyEvents?: TimestampedBuddyEvent[];
  buddySessions?: SessionSnapshot[];
  commandReceipts?: readonly CommandReceipt[];
  commandCapability?: ReceiptCapability | null;
  onExpandCommandLog?: (artifact: ToolOutputRef, receipt: CommandReceipt) => void;
  onDiagnoseCommand?: (receipt: CommandReceipt, prompt: string) => void;
  onRetryCommand?: (receipt: CommandReceipt) => void;
}

const STATUS_BADGE_CLASSES: Record<BuddyStatus, string> = {
  idle: 'border-[#2f2f37] bg-[#1b1b20] text-[#a1a1aa]',
  capture: 'border-[#0e7490] bg-[#132930] text-[#67e8f9]',
  search: 'border-[#3b82f6]/50 bg-[#172133] text-[#93c5fd]',
  busy: 'border-[#d97706]/50 bg-[#291e12] text-[#fcd34d]',
  connecting: 'border-[#8b5cf6]/50 bg-[#201930] text-[#c4b5fd]',
  done: 'border-[#22c55e]/50 bg-[#14261a] text-[#86efac]',
  failed: 'border-[#ef4444]/50 bg-[#2a1719] text-[#fca5a5]',
};

export default function ObservabilityView({
  events,
  workspace,
  onReview,
  buddyEvents,
  buddySessions,
  commandReceipts,
  commandCapability,
  onExpandCommandLog,
  onDiagnoseCommand,
  onRetryCommand,
}: ObservabilityViewProps) {
  const storeEvents = useBuddyStore((state) => state.recentEvents);
  const storeSessions = useBuddyStore((state) => state.sessions);
  const transport = useBuddyStore((state) => state.transport);
  const liveEvents = buddyEvents ?? storeEvents;
  const liveSessions = buddySessions ?? storeSessions;
  const [open, setOpen] = useState(false);

  return (
    <section className="space-y-4">
      <section className="min-w-0 rounded-lg border border-[var(--dcc-divider)] bg-[var(--dcc-card)] p-3 text-xs text-[var(--dcc-text)]">
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
          className="flex min-h-11 w-full min-w-0 shrink-0 items-center gap-2 whitespace-nowrap rounded text-left focus-visible:outline-2 focus-visible:outline-offset-2">
          <span className="min-w-0 flex-1 truncate text-sm font-medium">远程工作区</span>
          <span className="shrink-0 text-[var(--dcc-link)]">{open ? '收起' : '查看任务和命令'}</span>
        </button>
        {open && (workspace ? (
          <Suspense fallback={<p role="status">正在加载工作区…</p>}>
            <RemoteWorkspace key={workspace.scope} link={workspace} onReview={onReview} />
          </Suspense>
        ) : <p role="status">尚未连接。请先在会话中选择并连接 CueMesh 实例。</p>)}
      </section>
      <div className="rounded-[10px] border border-[#242429] bg-[#121214] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1e1e23] pb-2.5">
          <div>
            <h3 className="text-[13px] font-medium text-[#f4f4f5]">DCC Buddy 实时状态时间线</h3>
            <p className="mt-0.5 text-[11px] text-[#8b8b93]">
              订阅 agent-buddy-daemon 的 Query → Snapshot 与 WS/SSE 事件流 ({transport})
            </p>
          </div>
          <span className="font-mono text-[10px] text-[#a1a1aa]">
            {liveSessions.length} active sessions · {liveEvents.length} events
          </span>
        </div>

        {liveSessions.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-2">
            {liveSessions.map((session) => (
              <div
                key={session.session}
                className="flex items-center gap-2 rounded-[7px] border border-[#2a2a32] bg-[#18181c] px-2.5 py-1.5 text-[11px]"
              >
                <span
                  className="h-2 w-2 rounded-full"
                  style={{ backgroundColor: BUDDY_ROLE_COLORS[session.role] }}
                />
                <span className="font-medium text-[#f4f4f5]">{session.label}</span>
                <span className="font-mono text-[9.5px] text-[#8e8e93]">
                  {BUDDY_ROLE_LABELS[session.role]}
                </span>
                <span
                  className={`rounded border px-1.5 py-0.5 font-mono text-[9.5px] ${STATUS_BADGE_CLASSES[session.status]}`}
                >
                  {session.status}
                </span>
                {session.detail && (
                  <span className="max-w-[180px] truncate text-[10px] text-[#8e8e93]">
                    {session.detail}
                  </span>
                )}
              </div>
            ))}
          </div>
        )}

        <div className="mt-3 divide-y divide-[#1e1e23]">
          {liveEvents.slice(0, 24).map((entry) => (
            <div
              key={`${entry.seq}-${entry.timestamp_ms}`}
              className="flex items-center justify-between gap-3 py-2 font-mono text-[11px]"
            >
              <div className="flex min-w-0 items-center gap-2">
                <span className="text-[#66666f]">#{entry.seq}</span>
                <span className="rounded bg-[#1d1d22] px-1.5 py-0.5 text-[10px] text-[#b7e5ef]">
                  {entry.event.type}
                </span>
                <span className="truncate text-[#d4d4d8]">
                  {formatBuddyEventSummary(entry.event)}
                </span>
              </div>
              <span className="shrink-0 text-[10px] text-[#71717a]">
                {new Date(entry.timestamp_ms).toLocaleTimeString([], {
                  hour: '2-digit',
                  minute: '2-digit',
                  second: '2-digit',
                })}
              </span>
            </div>
          ))}
          {liveEvents.length === 0 && (
            <div className="py-3 text-[11px] text-[#71717a]">
              暂无 agent-buddy-daemon 事件，当 Gateway / CLI / CUA 发出状态事件后会实时显示在这里。
            </div>
          )}
        </div>
      </div>

      {((commandReceipts && commandReceipts.length > 0) || commandCapability != null) && (
        <CommandReceiptList
          receipts={commandReceipts ?? []}
          capability={commandCapability}
          onExpandLog={onExpandCommandLog}
          onDiagnose={onDiagnoseCommand}
          onRetry={onRetryCommand}
        />
      )}

      {events.length > 0 && (
        <div className="space-y-1">
          {events.map((event) => (
            <div
              key={event.trace_id}
              className="flex items-center justify-between border-b border-[#222225] py-2 font-mono text-[11px]"
            >
              <span className="text-[#d4d4d8]">{event.trace_id}</span>
              <span className="text-[#8e8e93]">
                {event.status} · {event.skill_action}
              </span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
