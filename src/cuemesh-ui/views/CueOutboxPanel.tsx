import { useMemo, useState } from 'react';
import { ChatIcon, LiveStreamIcon, PinIcon, ThemeMoonIcon } from '@auroraview/icons/ui';
import {
  AlertTriangle,
  Archive,
  ArrowUpRight,
  BellOff,
  CheckCircle2,
  Clock,
  Inbox,
  PauseCircle,
  RotateCcw,
  Zap,
} from 'lucide-react';
import {
  ActionProposalCard,
  OpenBotAvatar,
  SleepStateBadge,
  TargetContextBadge,
  ViewportCompareStage,
} from '../components/CuePrimitives';
import type { OutboxItemKind } from '../sdk/types';
import { useCueKitStore } from '../store/useCueKitStore';

type OutboxFilter = 'all' | 'pending' | 'unread' | 'issues';

const KIND_META: Record<OutboxItemKind, { label: string; dotClass: string }> = {
  approval: { label: '挂起待批', dotClass: 'bg-[#f59e0b]' },
  run_outcome: { label: '交付回执', dotClass: 'bg-[#22c55e]' },
  conversation: { label: '通道消息', dotClass: 'bg-[#3b82f6]' },
  delivery_issue: { label: '投递异常', dotClass: 'bg-[#ef4444]' },
};

export function CueOutboxPanel() {
  const {
    archetype,
    endpointStatus,
    supportsViewportCapture,
    agents,
    targets,
    outboxItems,
    selectedOutboxId,
    proposalsById,
    teamRuns,
    wakeLog,
    outboxPolicy,
    selectOutboxItem,
    toggleOutboxPin,
    archiveOutboxItem,
    decideProposal,
    callMcpAppTool,
    retryOutboxDelivery,
    selectSession,
    setActiveSection,
    selectWorkItem,
    setTeamsSubTab,
    wakeAgentNow,
    toggleQuietHours,
  } = useCueKitStore();

  const [filter, setFilter] = useState<OutboxFilter>('all');
  const [showWakeQueue, setShowWakeQueue] = useState(false);

  const visibleItems = useMemo(
    () => outboxItems.filter((i) => !i.archived),
    [outboxItems],
  );

  const counts = useMemo(() => {
    const sleeping = agents.filter((a) => a.sleep_state === 'sleeping').length;
    const awake = agents.filter((a) => a.sleep_state === 'awake').length;
    const deferred = agents.filter((a) => a.sleep_state === 'deferred').length;
    const pendingDecisions = visibleItems.filter((i) => i.pending_decision).length;
    const unread = visibleItems.filter((i) => i.unread).length;
    const issues = visibleItems.filter((i) => i.kind === 'delivery_issue').length;
    const tokensToday = agents.reduce((acc, a) => acc + a.tokens_today, 0);
    return { sleeping, awake, deferred, pendingDecisions, unread, issues, tokensToday };
  }, [agents, visibleItems]);

  const filteredItems = useMemo(() => {
    const list = visibleItems.filter((item) => {
      if (filter === 'pending') return item.pending_decision;
      if (filter === 'unread') return item.unread;
      if (filter === 'issues') return item.kind === 'delivery_issue';
      return true;
    });
    return [...list].sort((a, b) => Number(b.pinned) - Number(a.pinned));
  }, [visibleItems, filter]);

  const activeItem =
    filteredItems.find((i) => i.id === selectedOutboxId) ?? filteredItems[0] ?? null;

  const linkedProposal = activeItem?.target.proposal_id
    ? proposalsById[activeItem.target.proposal_id]
    : undefined;

  const linkedTarget = activeItem?.target.target_id
    ? targets.find((t) => t.id === activeItem.target.target_id)
    : undefined;

  const linkedRun = activeItem?.target.team_run_id
    ? teamRuns.find((r) => r.id === activeItem.target.team_run_id)
    : undefined;

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[var(--dcc-canvas)]">
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-[var(--dcc-divider)] bg-[#121214] px-5 py-3.5">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-[16px] font-semibold tracking-[-0.015em] text-[var(--dcc-text)]">
              当值简报 · Always-On Outbox
            </h1>
            <span className="rounded border border-[#2a2a30] bg-[#19191c] px-2 py-0.5 font-mono text-[10px] text-[var(--dcc-muted)]">
              Sleep by Default
            </span>
          </div>
          <p className="mt-0.5 text-[12px] text-[var(--dcc-muted)]">
            机器侧高频唤醒信号已隔离防抖；此处仅汇总零成本挂起提案、里程碑交付与外部通道消息
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] tabular-nums">
          <div className="flex items-center gap-3 rounded-[7px] border border-[#25252b] bg-[#17171a] px-3 py-1.5">
            <span className="flex items-center gap-1.5 text-[#a1a1aa]">
              <span className="h-1.5 w-1.5 rounded-full border border-[#71717a]" />
              {counts.sleeping} Sleeping (0 tok)
            </span>
            <span className="text-[#2e2e35]">|</span>
            <span className="flex items-center gap-1.5 text-[#93c5fd]">
              <span className="dcc-pulse h-1.5 w-1.5 rounded-full bg-[#3b82f6]" />
              {counts.awake} Awake
            </span>
            <span className="text-[#2e2e35]">|</span>
            <span className="flex items-center gap-1.5 text-[#fbbf24]">
              <span className="h-1.5 w-1.5 rounded-full bg-[#f59e0b]" />
              {counts.deferred} Deferred
            </span>
          </div>

          <button
            type="button"
            onClick={toggleQuietHours}
            className={`inline-flex items-center gap-1.5 rounded-[7px] border px-2.5 py-1.5 text-[11px] transition-colors ${
              outboxPolicy.quiet_hours_enabled
                ? 'border-[#32323a] bg-[#1c1c20] text-[#d4d4d8]'
                : 'border-[#25252b] bg-[#151518] text-[#71717a]'
            }`}
          >
            {outboxPolicy.quiet_hours_enabled ? <ThemeMoonIcon decorative size={12} /> : <BellOff size={12} />}
            <span>{outboxPolicy.quiet_hours_enabled ? '免打扰 22:30–08:30' : '全时段直推'}</span>
          </button>

          <button
            type="button"
            onClick={() => setShowWakeQueue((v) => !v)}
            className={`inline-flex items-center gap-1.5 rounded-[7px] border px-2.5 py-1.5 text-[11px] ${
              showWakeQueue
                ? 'border-[#e4e4e7] bg-[#e4e4e7] font-medium text-[#111112]'
                : 'border-[#28282f] bg-[#17171a] text-[#a1a1aa] hover:border-[#3c3c45] hover:text-[#ececef]'
            }`}
          >
            <LiveStreamIcon decorative size={12} />
            <span>机器唤醒队列 ({wakeLog.length})</span>
          </button>
        </div>
      </header>

      {showWakeQueue && (
        <section className="shrink-0 border-b border-[var(--dcc-divider)] bg-[#101012] px-5 py-3">
          <div className="mb-2 flex items-center justify-between">
            <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-[#71717a]">
              Event Inbox · 唤醒漏斗与防抖合并记录 (不污染人类收件箱)
            </span>
            <span className="font-mono text-[10px] text-[#71717a] tabular-nums">
              今日累计 {(counts.tokensToday / 1000).toFixed(1)}k tok · 休眠期 0 tok/hr
            </span>
          </div>
          <div className="grid grid-cols-1 gap-1.5 md:grid-cols-3">
            {wakeLog.slice(0, 6).map((ev) => (
              <div
                key={ev.id}
                className="flex items-center justify-between gap-2 rounded border border-[#202025] bg-[#151518] px-2.5 py-1.5 text-[11px]"
              >
                <div className="min-w-0 truncate">
                  <span className="mr-1.5 font-mono text-[10px] text-[#71717a] tabular-nums">
                    {ev.timestamp}
                  </span>
                  <span className="mr-1.5 rounded bg-[#222228] px-1 py-0.2 font-mono text-[9px] text-[#b4b4bc]">
                    {ev.source}
                  </span>
                  <span className="text-[#d4d4d8]">{ev.signal}</span>
                </div>
                <span className="shrink-0 font-mono text-[9px] text-[#8e8e93]">
                  {ev.disposition}
                </span>
              </div>
            ))}
          </div>
        </section>
      )}

      <div className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-12">
        <div className="flex min-h-0 flex-col border-r border-[var(--dcc-divider)] lg:col-span-5">
          <div className="flex items-center justify-between border-b border-[var(--dcc-divider)] px-4 py-2.5">
            <div className="flex items-center gap-1">
              {(
                [
                  ['all', `全部 ${visibleItems.length}`],
                  ['pending', `待拍板 ${counts.pendingDecisions}`],
                  ['unread', `未读 ${counts.unread}`],
                  ['issues', `异常 ${counts.issues}`],
                ] as Array<[OutboxFilter, string]>
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setFilter(key)}
                  className={`rounded-[5px] px-2.5 py-1 text-[11px] tabular-nums transition-colors ${
                    filter === key
                      ? 'bg-[#e4e4e7] font-medium text-[#111112]'
                      : 'text-[#8e8e93] hover:bg-[#1d1d21] hover:text-[#ececef]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <span className="font-mono text-[10px] text-[#5c5c62]">/api/v1/inbox</span>
          </div>

          <div className="min-h-0 flex-1 divide-y divide-[#1e1e22] overflow-y-auto">
            {filteredItems.length === 0 ? (
              <div className="flex h-48 flex-col items-center justify-center gap-1.5 text-[12px] text-[#71717a]">
                <Inbox size={18} />
                <span>全部事项已处理完毕 · 所有常驻角色安睡中</span>
              </div>
            ) : (
              filteredItems.map((item) => {
                const selected = activeItem?.id === item.id;
                const kindInfo = KIND_META[item.kind];
                return (
                  <div
                    key={item.id}
                    onClick={() => selectOutboxItem(item.id)}
                    className={`group flex cursor-pointer flex-col gap-1.5 px-4 py-3 transition-colors ${
                      selected ? 'bg-[#1c1c21]' : 'hover:bg-[#17171b]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className={`h-2 w-2 rounded-full ${kindInfo.dotClass}`} />
                        <span className="font-mono text-[10px] text-[#a1a1aa]">
                          {kindInfo.label} · {item.agent_name}
                        </span>
                        {item.target.target_label && (
                          <span className="rounded border border-[#2c2c33] bg-[#141417] px-1.5 py-0.2 font-mono text-[9px] text-[#b4b4bc]">
                            {item.target.target_label}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5 font-mono text-[10px] text-[#71717a] tabular-nums">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleOutboxPin(item.id);
                          }}
                          title="置顶/取消置顶 (PATCH /inbox/{id})"
                          className={`${
                            item.pinned ? 'text-[#fbbf24]' : ' opacity-0 group-hover:opacity-100'
                          } hover:text-white`}
                        >
                          <PinIcon decorative size={11} />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            archiveOutboxItem(item.id);
                          }}
                          title="归档事项"
                          className="opacity-0 hover:text-white group-hover:opacity-100"
                        >
                          <Archive size={11} />
                        </button>
                        {item.unread && <span className="h-1.5 w-1.5 rounded-full bg-[#ececef]" />}
                        <span>{item.updated_at}</span>
                      </div>
                    </div>

                    <div className="text-[13px] font-medium leading-snug text-[#ececef]">
                      {item.title}
                    </div>
                    <div className="line-clamp-2 text-[11px] leading-relaxed text-[#8e8e93]">
                      {item.preview}
                    </div>
                  </div>
                );
              })
            )}
          </div>

          <div className="border-t border-[var(--dcc-divider)] bg-[#111113] px-4 py-2.5">
            <div className="mb-1.5 flex items-center justify-between font-mono text-[9px] uppercase tracking-[0.14em] text-[#5c5c62]">
              <span>常驻角色休眠脉搏</span>
              <span>点按立即唤醒单轮巡检</span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {agents.map((ag) => (
                <button
                  key={ag.id}
                  type="button"
                  onClick={() => wakeAgentNow(ag.id)}
                  className="inline-flex items-center gap-1.5 rounded-[6px] border border-[#26262c] bg-[#17171b] px-2 py-1 text-[11px] hover:border-[#3e3e47]"
                >
                  <OpenBotAvatar
                    avatar={ag.avatar}
                    mark={ag.mark}
                    sleepState={ag.sleep_state}
                    size="sm"
                  />
                  <span className="text-[#d4d4d8]">{ag.name.split(' ')[0]}</span>
                  <SleepStateBadge state={ag.sleep_state} compact />
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="min-h-0 overflow-y-auto bg-[#151518] p-5 lg:col-span-7">
          {!activeItem ? (
            <div className="flex h-full items-center justify-center text-[12px] text-[#71717a]">
              选择左侧简报项查看挂起提案或执行回执
            </div>
          ) : (
            <div className="mx-auto max-w-[740px] space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#232329] pb-3.5">
                <div className="space-y-1">
                  <div className="flex items-center gap-2 font-mono text-[10px] text-[#8e8e93]">
                    <span>SOURCE: {activeItem.source.toUpperCase()}</span>
                    <span>·</span>
                    <span>ACTIVITY REV #{activeItem.activity_revision}</span>
                  </div>
                  <h2 className="text-[16px] font-semibold text-[#ececef]">{activeItem.title}</h2>
                </div>

                <div className="flex items-center gap-2">
                  {activeItem.target.session_id && (
                    <button
                      type="button"
                      onClick={() => {
                        selectSession(activeItem.target.session_id!);
                        setActiveSection('personal');
                      }}
                      className="inline-flex items-center gap-1 rounded-[6px] border border-[#303038] bg-[#1c1c21] px-2.5 py-1.5 text-[11px] text-[#d4d4d8] hover:border-[#494954] hover:text-white"
                    >
                      <ChatIcon decorative size={12} /> 打开关联会话 <ArrowUpRight size={12} />
                    </button>
                  )}
                  {archetype === 'agent-team' && activeItem.target.work_item_id && (
                    <button
                      type="button"
                      onClick={() => {
                        selectWorkItem(activeItem.target.work_item_id!);
                        setTeamsSubTab('board');
                        setActiveSection('teams');
                      }}
                      className="inline-flex items-center gap-1 rounded-[6px] bg-[#ececef] px-2.5 py-1.5 text-[11px] font-medium text-[#111112] hover:bg-white"
                    >
                      前往产物门禁签收 <ArrowUpRight size={12} />
                    </button>
                  )}
                </div>
              </div>

              {linkedTarget && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-[7px] border border-[#24242a] bg-[#19191d] px-3 py-2">
                  <div className="flex items-center gap-2 text-[11px] text-[#8e8e93]">
                    <span>绑定环境：</span>
                    <TargetContextBadge target={linkedTarget} />
                  </div>
                  <span className="font-mono text-[10px] text-[#71717a]">
                    Focus: {linkedTarget.selection.join(', ')}
                  </span>
                </div>
              )}

              {linkedProposal && (
                <>
                  <ActionProposalCard
                    proposal={linkedProposal}
                    onDecide={decideProposal}
                    onCallMcpTool={
                      endpointStatus.status === 'ok'
                        ? (appId, toolName, args) =>
                            callMcpAppTool(linkedProposal.session_id, appId, toolName, args)
                        : undefined
                    }
                  />
                  {supportsViewportCapture && <ViewportCompareStage target={linkedTarget} />}
                </>
              )}

              {linkedRun && (
                <div className="space-y-2.5 rounded-[8px] border border-[#25252b] bg-[#18181c] p-3.5">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2 text-[12px] font-semibold text-[#ececef]">
                      <CheckCircle2 size={14} className="text-[#22c55e]" />
                      <span>流水线执行回执 · {linkedRun.workflow_name}</span>
                    </div>
                    <span className="font-mono text-[10px] text-[#71717a]">
                      Run #{linkedRun.id} · {linkedRun.lease_owner}
                    </span>
                  </div>
                  <div className="divide-y divide-[#222228] rounded-[6px] border border-[#222228] bg-[#121215]">
                    {linkedRun.steps.map((st, idx) => (
                      <div
                        key={st.id}
                        className="flex items-center justify-between px-3 py-2 text-[11px]"
                      >
                        <div>
                          <span className="font-mono text-[10px] text-[#71717a]">{idx + 1}. </span>
                          <span className="font-medium text-[#e4e4e7]">{st.label}</span>
                          {st.receipt && (
                            <div className="mt-0.5 font-mono text-[10px] text-[#22c55e]">
                              {st.receipt}
                            </div>
                          )}
                        </div>
                        <span className="font-mono text-[10px] text-[#71717a] tabular-nums">
                          {st.duration_ms}ms
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {activeItem.kind === 'delivery_issue' && (
                <div className="flex items-center justify-between gap-3 rounded-[8px] border border-[#ef4444]/35 bg-[#1b1516] p-3.5">
                  <div className="flex items-start gap-2.5">
                    <AlertTriangle size={16} className="mt-0.5 shrink-0 text-[#ef4444]" />
                    <div className="space-y-1 text-[12px]">
                      <div className="font-medium text-[#ececef]">Outbox 通道投递异常</div>
                      <p className="text-[#b4b4bc]">{activeItem.preview}</p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => retryOutboxDelivery(activeItem.id)}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-[6px] bg-[#ececef] px-3 py-1.5 text-[11px] font-semibold text-[#111112] hover:bg-white"
                  >
                    <RotateCcw size={12} /> 立即重推
                  </button>
                </div>
              )}

              {activeItem.kind === 'conversation' && !linkedProposal && (
                <div className="rounded-[8px] border border-[#25252b] bg-[#18181c] p-4 text-[12px] leading-relaxed text-[#d4d4d8]">
                  <div className="mb-2 flex items-center gap-2 font-mono text-[10px] text-[#8e8e93]">
                    <Zap size={12} className="text-[#3b82f6]" />
                    <span>外部通道自动处理摘要</span>
                  </div>
                  <p>{activeItem.preview}</p>
                </div>
              )}

              <div className="flex items-center justify-between rounded-[7px] border border-[#222227] bg-[#121214] px-3 py-2 font-mono text-[10px] text-[#71717a]">
                <span className="flex items-center gap-1.5">
                  <PauseCircle size={11} />
                  Deferred 提案等待期间零进程驻留、零 Token 消耗
                </span>
                <span className="flex items-center gap-1">
                  <Clock size={11} /> SSE sync_cursor active
                </span>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
