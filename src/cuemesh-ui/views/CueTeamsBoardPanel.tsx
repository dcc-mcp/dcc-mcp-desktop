import { PlayStreamIcon } from '@auroraview/icons/ui';
import { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  ArrowUpRight,
  Bot,
  CalendarClock,
  Check,
  CheckCircle2,
  FileBox,
  GitCommitHorizontal,
  Kanban,
  KeyRound,
  Lock,
  Plus,
  Square,
  Trash2,
  Upload,
  Webhook,
  Workflow,
  X,
} from 'lucide-react';
import { WorkItemCreateModal } from '../components/CueModals';
import { OpenBotAvatar } from '../components/CuePrimitives';
import type { WorkItemStatus, WorkspaceGrantRole } from '../sdk/types';
import { useBuddyStore } from '../../stores/useBuddyStore';
import { BUDDY_ROLE_COLORS } from '../../types/buddy';
import { useCueKitStore, type TeamsSubTab } from '../store/useCueKitStore';

const BOARD_COLUMNS: Array<{ status: WorkItemStatus; label: string; sub: string }> = [
  { status: 'triage', label: 'Triage', sub: '收件分诊' },
  { status: 'ready', label: 'Ready', sub: '待派单' },
  { status: 'in_progress', label: 'In Progress', sub: '租约锁定运行' },
  { status: 'in_review', label: 'In Review', sub: '产物审核门禁' },
  { status: 'done', label: 'Done', sub: '签收归档' },
];

const NEXT_STATUS_MAP: Record<WorkItemStatus, WorkItemStatus | null> = {
  triage: 'ready',
  ready: 'in_progress',
  in_progress: 'in_review',
  in_review: 'done',
  done: null,
};

export function CueTeamsBoardPanel() {
  const {
    teamsSubTab,
    setTeamsSubTab,
    agents,
    targets,
    workItems,
    selectedWorkItemId,
    workGateWarning,
    workflows,
    teamRuns,
    scheduledBots,
    grants,
    triggers,
    selectWorkItem,
    createWorkItem,
    assignWorkItem,
    dispatchBotOnWorkItem,
    uploadArtifactVersion,
    reviewArtifact,
    moveWorkItem,
    clearWorkGateWarning,
    triggerWorkflowRun,
    cancelTeamRun,
    toggleScheduledBot,
    issueGrant,
    revokeGrant,
    createTrigger,
    selectSession,
    setActiveSection,
  } = useCueKitStore();

  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [newArtName, setNewArtName] = useState('');
  const [newArtSpec, setNewArtSpec] = useState('');
  const [selectedWorkflowId, setSelectedWorkflowId] = useState(workflows[0]?.id ?? '');
  const [targetId, setTargetId] = useState(targets[0]?.id ?? '');
  const [workflowInputs, setWorkflowInputs] = useState<Record<string, string>>({});

  // Grants & Triggers form state
  const [grantLabel, setGrantLabel] = useState('');
  const [grantRole, setGrantRole] = useState<WorkspaceGrantRole>('reviewer');
  const [grantKind, setGrantKind] = useState<'device' | 'plugin'>('device');
  const [trigName, setTrigName] = useState('');
  const [trigEvent, setTrigEvent] = useState('asset.updated');
  const [trigSecret, setTrigSecret] = useState('CUEMESH_WEBHOOK_CUSTOM');
  const buddySessions = useBuddyStore((state) => state.sessions);
  const buddySidecar = useBuddyStore((state) => state.sidecar);

  const activeWorkItem = useMemo(
    () => workItems.find((w) => w.id === selectedWorkItemId) ?? workItems[0] ?? null,
    [workItems, selectedWorkItemId],
  );

  const activeWorkflow = useMemo(
    () => workflows.find((w) => w.id === selectedWorkflowId) ?? workflows[0] ?? null,
    [workflows, selectedWorkflowId],
  );

  useEffect(() => {
    if (activeWorkflow) {
      setWorkflowInputs(activeWorkflow.example_input);
    }
  }, [activeWorkflow]);

  useEffect(() => {
    if (targets[0] && !targets.some((t) => t.id === targetId)) {
      setTargetId(targets[0].id);
    }
  }, [targets, targetId]);

  const agentById = useMemo(
    () => Object.fromEntries(agents.map((a) => [a.id, a])),
    [agents],
  );

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[var(--dcc-canvas)]">
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-[var(--dcc-divider)] bg-[#121214] px-5 py-3">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-[16px] font-semibold tracking-[-0.015em] text-[#ececef]">
              多智能体协同 · Agent Team Workspace
            </h1>
            <span className="rounded border border-[#2a2a31] bg-[#18181c] px-2 py-0.5 font-mono text-[10px] text-[#8e8e93]">
              /api/v1/workspaces
            </span>
            {buddySessions.slice(0, 3).map((session) => (
              <span
                key={session.session}
                className="inline-flex items-center gap-1.5 rounded border border-[#2b313a] bg-[#16191e] px-2 py-0.5 font-mono text-[10px] text-[#d4d4d8]"
                title={session.detail ?? session.label}
              >
                <span
                  className="h-1.5 w-1.5 rounded-full"
                  style={{ backgroundColor: BUDDY_ROLE_COLORS[session.role] }}
                />
                {session.label}: {session.status}
              </span>
            ))}
            {buddySessions.length === 0 && buddySidecar.state === 'running' && (
              <span className="rounded border border-[#28362e] bg-[#152019] px-2 py-0.5 font-mono text-[10px] text-[#86efac]">
                buddy {buddySidecar.mode}
              </span>
            )}
          </div>
          <p className="mt-0.5 text-[12px] text-[#8e8e93]">
            人机共享五态看板、Bot 自动领单跑批、SHA-256 版本化产物门禁、声明式流水线与授权/触发器
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {teamsSubTab === 'board' && (
            <button
              type="button"
              onClick={() => setCreateModalOpen(true)}
              className="inline-flex items-center gap-1 rounded-[6px] bg-[#ececef] px-3 py-1.5 text-[11px] font-semibold text-[#111112] hover:bg-white"
            >
              <Plus size={12} /> 新建工单
            </button>
          )}

          <div className="flex items-center rounded-[7px] border border-[#28282f] bg-[#161619] p-0.5">
            {(
              [
                ['board', '五态看板', Kanban],
                ['pipelines', '剧组流水线', Workflow],
                ['schedules', '定时排程', CalendarClock],
                ['access', '授权与触发器', KeyRound],
              ] as Array<[TeamsSubTab, string, typeof Kanban]>
            ).map(([tab, label, Icon]) => (
              <button
                key={tab}
                type="button"
                onClick={() => setTeamsSubTab(tab)}
                className={`inline-flex items-center gap-1.5 rounded-[5px] px-2.5 py-1.5 text-[11px] transition-colors ${
                  teamsSubTab === tab
                    ? 'bg-[#e4e4e7] font-medium text-[#111112]'
                    : 'text-[#8e8e93] hover:text-[#ececef]'
                }`}
              >
                <Icon size={12} />
                <span>{label}</span>
              </button>
            ))}
          </div>
        </div>
      </header>

      {/* 1. 5-State Kanban + Bot Dispatch + Artifact Version Gate */}
      {teamsSubTab === 'board' && (
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <div className="flex min-w-0 flex-1 gap-2.5 overflow-x-auto p-4">
            {BOARD_COLUMNS.map((col) => {
              const items = workItems.filter((w) => w.status === col.status);
              return (
                <div
                  key={col.status}
                  className="flex w-[224px] shrink-0 flex-col rounded-[8px] border border-[#222227] bg-[#121215]"
                >
                  <div className="flex items-center justify-between border-b border-[#1f1f24] px-3 py-2.5">
                    <div>
                      <div className="text-[12px] font-semibold text-[#ececef]">{col.label}</div>
                      <div className="font-mono text-[9px] text-[#5c5c62]">{col.sub}</div>
                    </div>
                    <span className="rounded bg-[#1e1e23] px-1.5 py-0.5 font-mono text-[10px] text-[#a1a1aa] tabular-nums">
                      {items.length}
                    </span>
                  </div>

                  <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-2">
                    {items.map((item) => {
                      const selected = activeWorkItem?.id === item.id;
                      const assignee = item.assignee_agent_id
                        ? agentById[item.assignee_agent_id]
                        : undefined;
                      const unapprovedCount = item.artifacts.filter(
                        (a) => a.versions[a.versions.length - 1]?.review_status !== 'approved',
                      ).length;

                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => selectWorkItem(item.id)}
                          className={`flex w-full flex-col gap-2 rounded-[7px] border p-2.5 text-left transition-colors ${
                            selected
                              ? 'border-[#52525e] bg-[#1d1d23]'
                              : 'border-[#25252b] bg-[#17171b] hover:border-[#383842]'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-1 font-mono text-[10px]">
                            <span className="text-[#a1a1aa]">{item.code}</span>
                            <span
                              className={`rounded px-1.5 py-0.2 text-[9px] ${
                                item.priority === 'urgent'
                                  ? 'bg-[#ef4444]/15 text-[#fca5a5]'
                                  : item.priority === 'high'
                                    ? 'bg-[#f59e0b]/15 text-[#fcd34d]'
                                    : 'bg-[#25252b] text-[#8e8e93]'
                              }`}
                            >
                              {item.priority}
                            </span>
                          </div>

                          <div className="text-[12px] font-medium leading-snug text-[#ececef]">
                            {item.title}
                          </div>

                          <div className="flex flex-wrap items-center gap-1">
                            <span className="rounded bg-[#222228] px-1.5 py-0.5 font-mono text-[9px] text-[#8e8e93]">
                              {item.module_tag}
                            </span>
                            {item.artifacts.length > 0 && (
                              <span
                                className={`rounded px-1.5 py-0.5 font-mono text-[9px] ${
                                  unapprovedCount > 0
                                    ? 'bg-[#f59e0b]/15 text-[#fbbf24]'
                                    : 'bg-[#22c55e]/15 text-[#86efac]'
                                }`}
                              >
                                {item.artifacts.length} 产物{' '}
                                {unapprovedCount > 0 ? `(${unapprovedCount} 待审)` : '✓'}
                              </span>
                            )}
                          </div>

                          {item.lease_owner && (
                            <div className="flex items-center gap-1 truncate rounded border border-[#2c2c34] bg-[#121215] px-1.5 py-0.5 font-mono text-[9px] text-[#93c5fd]">
                              <Lock size={9} />
                              <span className="truncate">{item.lease_owner}</span>
                            </div>
                          )}

                          <div className="flex items-center justify-between border-t border-[#222228] pt-1.5">
                            {assignee ? (
                              <div className="flex items-center gap-1.5">
                                <OpenBotAvatar
                                  avatar={assignee.avatar}
                                  mark={assignee.mark}
                                  sleepState={assignee.sleep_state}
                                  size="sm"
                                />
                                <span className="truncate text-[10px] text-[#b4b4bc]">
                                  {assignee.name.split(' ')[0]}
                                </span>
                              </div>
                            ) : (
                              <span className="font-mono text-[10px] text-[#5c5c62]">未指派</span>
                            )}
                            <span className="font-mono text-[9px] text-[#5c5c62] tabular-nums">
                              rev {item.revision}
                            </span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Right Work-Item & Artifact Gate Drawer */}
          {activeWorkItem && (
            <aside className="flex w-[400px] shrink-0 flex-col border-l border-[var(--dcc-divider)] bg-[#141417]">
              <div className="border-b border-[var(--dcc-divider)] p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono text-[11px] text-[#8e8e93]">
                    {activeWorkItem.code} · If-Match &quot;{activeWorkItem.revision}&quot;
                  </span>
                  <div className="flex items-center gap-1.5">
                    {activeWorkItem.status !== 'done' && (
                      <button
                        type="button"
                        onClick={() => dispatchBotOnWorkItem(activeWorkItem.id)}
                        className="inline-flex items-center gap-1 rounded-[6px] border border-[#353540] bg-[#1e1e24] px-2.5 py-1 text-[11px] text-[#e4e4e7] hover:border-[#525262]"
                        title="POST /workspaces/*/work-items/{id}/runs — 唤醒指派的 Agent 自动执行并上传交付物"
                      >
                        <Bot size={12} /> 派发 Bot 执行
                      </button>
                    )}
                    {NEXT_STATUS_MAP[activeWorkItem.status] && (
                      <button
                        type="button"
                        onClick={() =>
                          moveWorkItem(
                            activeWorkItem.id,
                            NEXT_STATUS_MAP[activeWorkItem.status]!,
                          )
                        }
                        className="inline-flex items-center gap-1 rounded-[6px] bg-[#ececef] px-2.5 py-1 text-[11px] font-semibold text-[#111112] hover:bg-white"
                      >
                        <span>流转 {NEXT_STATUS_MAP[activeWorkItem.status]}</span>
                        <ArrowRight size={12} />
                      </button>
                    )}
                  </div>
                </div>

                <h3 className="mt-2 text-[14px] font-semibold leading-snug text-[#ececef]">
                  {activeWorkItem.title}
                </h3>
                <p className="mt-1 text-[12px] leading-relaxed text-[#8e8e93]">
                  {activeWorkItem.description}
                </p>

                <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
                  <select
                    aria-label="指派 Agent"
                    value={activeWorkItem.assignee_agent_id ?? ''}
                    onChange={(e) =>
                      assignWorkItem(activeWorkItem.id, e.target.value || null)
                    }
                    className="rounded border border-[#2c2c34] bg-[#0e0e10] px-2 py-1 text-[11px] text-[#d4d4d8]"
                  >
                    <option value="">未指派队友</option>
                    {agents.map((ag) => (
                      <option key={ag.id} value={ag.id}>
                        队友: {ag.name}
                      </option>
                    ))}
                  </select>

                  {activeWorkItem.linked_session_id && (
                    <button
                      type="button"
                      onClick={() => {
                        selectSession(activeWorkItem.linked_session_id!);
                        setActiveSection('personal');
                      }}
                      className="inline-flex items-center gap-1 rounded border border-[#2e2e36] bg-[#1b1b20] px-2 py-1 font-mono text-[10px] text-[#d4d4d8] hover:border-[#494955]"
                    >
                      <span>查看关联会话</span>
                      <ArrowUpRight size={11} />
                    </button>
                  )}
                </div>

                {workGateWarning && (
                  <div className="mt-3 flex items-start justify-between gap-2 rounded-[7px] border border-[#ef4444]/40 bg-[#221517] p-2.5 text-[11px] text-[#fecaca]">
                    <div className="flex items-start gap-2">
                      <AlertCircle size={14} className="mt-0.5 shrink-0 text-[#ef4444]" />
                      <span>{workGateWarning}</span>
                    </div>
                    <button
                      type="button"
                      onClick={clearWorkGateWarning}
                      className="text-[#fca5a5] hover:text-white"
                    >
                      <X size={12} />
                    </button>
                  </div>
                )}
              </div>

              <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
                <section className="space-y-2.5">
                  <div className="flex items-center justify-between font-mono text-[10px] uppercase tracking-[0.12em] text-[#71717a]">
                    <span>版本化交付物门禁 (/artifacts)</span>
                    <span>SHA-256</span>
                  </div>

                  {activeWorkItem.artifacts.map((art) => (
                    <div
                      key={art.id}
                      className="space-y-2 rounded-[8px] border border-[#26262d] bg-[#18181c] p-3"
                    >
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[#ececef]">
                          <FileBox size={13} className="text-[#a1a1aa]" />
                          <span>{art.name}</span>
                        </div>
                        <span className="font-mono text-[10px] text-[#71717a]">
                          {art.producer_label}
                        </span>
                      </div>

                      <div className="space-y-1.5">
                        {art.versions.map((ver) => {
                          const isLatest =
                            ver.version === art.versions[art.versions.length - 1].version;
                          return (
                            <div
                              key={ver.version}
                              className={`rounded-[6px] border p-2.5 text-[11px] ${
                                isLatest
                                  ? 'border-[#32323c] bg-[#131316]'
                                  : 'border-[#202026] bg-[#111113] opacity-70'
                              }`}
                            >
                              <div className="flex items-center justify-between font-mono text-[10px]">
                                <span className="font-semibold text-[#e4e4e7]">
                                  v{ver.version} · {ver.size_label}
                                </span>
                                <span
                                  className={
                                    ver.review_status === 'approved'
                                      ? 'text-[#22c55e]'
                                      : ver.review_status === 'changes_requested'
                                        ? 'text-[#ef4444]'
                                        : 'text-[#fbbf24]'
                                  }
                                >
                                  {ver.review_status}
                                </span>
                              </div>
                              <div className="mt-1 text-[#b4b4bc]">{ver.spec_summary}</div>
                              <div className="mt-0.5 font-mono text-[9px] text-[#5c5c62]">
                                sha256:{ver.sha256}
                              </div>

                              {isLatest && (
                                <div className="mt-2 flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      reviewArtifact(
                                        activeWorkItem.id,
                                        art.id,
                                        ver.version,
                                        'approved',
                                      )
                                    }
                                    className={`inline-flex flex-1 items-center justify-center gap-1 rounded py-1 text-[10px] font-medium ${
                                      ver.review_status === 'approved'
                                        ? 'bg-[#22c55e]/20 text-[#86efac]'
                                        : 'bg-[#ececef] text-[#111112] hover:bg-white'
                                    }`}
                                  >
                                    <Check size={11} /> Approve
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      reviewArtifact(
                                        activeWorkItem.id,
                                        art.id,
                                        ver.version,
                                        'changes_requested',
                                      )
                                    }
                                    className="inline-flex flex-1 items-center justify-center gap-1 rounded border border-[#32323a] bg-[#1a1a20] py-1 text-[10px] text-[#b4b4bc] hover:text-white"
                                  >
                                    Changes Requested
                                  </button>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ))}

                  {/* Append / Upload New Artifact Version */}
                  <div className="space-y-2 rounded-[7px] border border-[#25252d] bg-[#16161a] p-2.5">
                    <div className="font-mono text-[10px] text-[#a1a1aa]">
                      上传新产物或追加新版本 (expected_version)
                    </div>
                    <div className="grid grid-cols-2 gap-1.5">
                      <input
                        type="text"
                        value={newArtName}
                        onChange={(e) => setNewArtName(e.target.value)}
                        placeholder={activeWorkItem.artifacts[0]?.name ?? 'asset_bundle.glb'}
                        className="rounded border border-[#2b2b33] bg-[#0e0e10] px-2 py-1 text-[11px] text-[#ececef]"
                      />
                      <input
                        type="text"
                        value={newArtSpec}
                        onChange={(e) => setNewArtSpec(e.target.value)}
                        placeholder="规格说明 (如 Fixed UV seam)"
                        className="rounded border border-[#2b2b33] bg-[#0e0e10] px-2 py-1 text-[11px] text-[#ececef]"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        const targetName =
                          newArtName.trim() ||
                          activeWorkItem.artifacts[0]?.name ||
                          'deliverable.bin';
                        uploadArtifactVersion(activeWorkItem.id, targetName, newArtSpec);
                        setNewArtName('');
                        setNewArtSpec('');
                      }}
                      className="inline-flex w-full items-center justify-center gap-1 rounded border border-[#34343e] bg-[#1e1e24] py-1 text-[10px] text-[#e4e4e7] hover:border-[#50505e]"
                    >
                      <Upload size={11} /> 上传新版本并开启新一轮审核
                    </button>
                  </div>
                </section>

                <section className="space-y-1.5">
                  <div className="font-mono text-[10px] uppercase tracking-[0.12em] text-[#71717a]">
                    有序活动账本 (/events?after=seq)
                  </div>
                  {activeWorkItem.events.map((ev) => (
                    <div
                      key={ev.seq}
                      className="flex items-start justify-between gap-2 rounded border border-[#202026] bg-[#17171b] px-2.5 py-2 text-[11px]"
                    >
                      <div>
                        <span className="font-medium text-[#d4d4d8]">{ev.actor}</span>
                        <span className="ml-1.5 text-[#8e8e93]">{ev.summary}</span>
                      </div>
                      <span className="shrink-0 font-mono text-[10px] text-[#5c5c62] tabular-nums">
                        {ev.timestamp}
                      </span>
                    </div>
                  ))}
                </section>
              </div>
            </aside>
          )}
        </div>
      )}

      {/* 2. Team Workflows with Editable Inputs & Run Cancellation */}
      {teamsSubTab === 'pipelines' && (
        <div className="grid min-h-0 flex-1 grid-cols-1 overflow-hidden lg:grid-cols-12">
          <div className="space-y-2 border-r border-[var(--dcc-divider)] overflow-y-auto p-4 lg:col-span-4">
            <div className="font-mono text-[10px] uppercase tracking-[0.14em] text-[#71717a]">
              Declared Workflows (/api/v1/team-workflows)
            </div>
            {workflows.map((wf) => (
              <button
                key={wf.id}
                type="button"
                onClick={() => setSelectedWorkflowId(wf.id)}
                className={`w-full rounded-[8px] border p-3 text-left transition-colors ${
                  activeWorkflow?.id === wf.id
                    ? 'border-[#52525e] bg-[#1d1d22]'
                    : 'border-[#24242a] bg-[#16161a] hover:border-[#383842]'
                }`}
              >
                <div className="flex items-center justify-between font-mono text-[10px] text-[#8e8e93]">
                  <span>{wf.app_scope}</span>
                  <span>{wf.steps.length} steps</span>
                </div>
                <div className="mt-1 text-[13px] font-semibold text-[#ececef]">{wf.name}</div>
                <p className="mt-1 text-[11px] leading-relaxed text-[#8e8e93]">
                  {wf.description}
                </p>
              </button>
            ))}
          </div>

          <div className="space-y-4 overflow-y-auto p-5 lg:col-span-8">
            {activeWorkflow && (
              <div className="rounded-[8px] border border-[#26262d] bg-[#17171b] p-4">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#23232a] pb-3">
                  <div>
                    <h2 className="text-[15px] font-semibold text-[#ececef]">
                      {activeWorkflow.name}
                    </h2>
                    <div className="mt-0.5 font-mono text-[10px] text-[#71717a]">
                      同目标环境通过原子租约锁自动排队 · 支持 JSON Pointer ($ref) 与 expect 断言
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <select
                      aria-label="选择目标环境"
                      value={targetId}
                      onChange={(e) => setTargetId(e.target.value)}
                      className="rounded-[6px] border border-[#2e2e36] bg-[#0e0e10] px-2.5 py-1.5 font-mono text-[11px] text-[#d4d4d8]"
                    >
                      {targets.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.display_id} ({t.resource_name})
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() =>
                        triggerWorkflowRun(activeWorkflow.id, targetId, workflowInputs)
                      }
                      className="inline-flex items-center gap-1.5 rounded-[6px] bg-[#ececef] px-3 py-1.5 text-[11px] font-semibold text-[#111112] hover:bg-white"
                    >
                      <PlayStreamIcon decorative size={12} /> 启动接力运行
                    </button>
                  </div>
                </div>

                {/* Editable example_input fields */}
                {Object.keys(workflowInputs).length > 0 && (
                  <div className="mt-3 grid grid-cols-1 gap-2 rounded-[6px] border border-[#222229] bg-[#121215] p-2.5 sm:grid-cols-3">
                    {Object.entries(workflowInputs).map(([k, val]) => (
                      <div key={k}>
                        <label className="block font-mono text-[9px] text-[#71717a]">
                          /input/{k}
                        </label>
                        <input
                          type="text"
                          value={val}
                          onChange={(e) =>
                            setWorkflowInputs((prev) => ({ ...prev, [k]: e.target.value }))
                          }
                          className="mt-0.5 w-full rounded border border-[#2b2b33] bg-[#0e0e10] px-2 py-1 font-mono text-[11px] text-[#ececef]"
                        />
                      </div>
                    ))}
                  </div>
                )}

                <div className="mt-3 space-y-2">
                  {activeWorkflow.steps.map((step, index) => (
                    <div
                      key={step.id}
                      className="flex items-start gap-3 rounded-[7px] border border-[#232329] bg-[#131316] p-3"
                    >
                      <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-[#34343d] bg-[#1b1b20] font-mono text-[10px] text-[#d4d4d8] tabular-nums">
                        {index + 1}
                      </div>
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="text-[12px] font-semibold text-[#ececef]">
                              {step.label}
                            </span>
                            <span className="rounded bg-[#222228] px-1.5 py-0.5 font-mono text-[9px] uppercase text-[#a1a1aa]">
                              {step.kind} · {step.agent_name}
                            </span>
                          </div>
                          {step.expect_summary && (
                            <span className="rounded border border-[#22c55e]/25 bg-[#22c55e]/10 px-1.5 py-0.5 font-mono text-[9px] text-[#86efac]">
                              {step.expect_summary}
                            </span>
                          )}
                        </div>
                        <div className="font-mono text-[10px] text-[#8e8e93]">
                          {step.tool_or_prompt}
                        </div>
                        {step.ref_input && (
                          <div className="flex items-center gap-1 font-mono text-[10px] text-[#93c5fd]">
                            <GitCommitHorizontal size={12} />
                            <span>{step.ref_input}</span>
                          </div>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="space-y-2">
              <div className="font-mono text-[10px] uppercase tracking-[0.14em] text-[#71717a]">
                Team Runs (/api/v1/team-runs)
              </div>
              {teamRuns.map((run) => (
                <div
                  key={run.id}
                  className="rounded-[8px] border border-[#24242b] bg-[#17171b] p-3.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <CheckCircle2
                        size={14}
                        className={
                          run.status === 'completed'
                            ? 'text-[#22c55e]'
                            : run.status === 'cancelled'
                              ? 'text-[#71717a]'
                              : 'dcc-pulse text-[#3b82f6]'
                        }
                      />
                      <span className="text-[13px] font-semibold text-[#ececef]">
                        {run.workflow_name}
                      </span>
                      <span className="rounded border border-[#2c2c34] bg-[#121215] px-2 py-0.5 font-mono text-[10px] text-[#b4b4bc]">
                        {run.target_label}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 font-mono text-[10px] text-[#71717a] tabular-nums">
                      <span>
                        #{run.id} · {run.lease_owner}
                      </span>
                      {run.status === 'running' && (
                        <button
                          type="button"
                          onClick={() => cancelTeamRun(run.id)}
                          className="inline-flex items-center gap-1 rounded border border-[#ef4444]/40 bg-[#ef4444]/10 px-2 py-0.5 text-[#fca5a5] hover:bg-[#ef4444]/20"
                        >
                          <Square size={9} /> 取消
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="mt-2.5 grid grid-cols-2 gap-1.5 sm:grid-cols-4">
                    {run.steps.map((s) => (
                      <div
                        key={s.id}
                        className={`rounded border px-2 py-1.5 text-[10px] ${
                          s.status === 'completed'
                            ? 'border-[#22c55e]/30 bg-[#131915] text-[#d4d4d8]'
                            : s.status === 'running'
                              ? 'border-[#3b82f6]/50 bg-[#141923] text-[#93c5fd]'
                              : 'border-[#232329] bg-[#121215] text-[#71717a]'
                        }`}
                      >
                        <div className="truncate font-medium">{s.label}</div>
                        <div className="mt-0.5 font-mono text-[9px] uppercase opacity-75">
                          {s.status}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* 3. Always-On Schedules */}
      {teamsSubTab === 'schedules' && (
        <div className="mx-auto w-full max-w-[960px] space-y-4 overflow-y-auto p-5">
          <div className="flex items-center justify-between font-mono text-[10px] uppercase tracking-[0.14em] text-[#71717a]">
            <span>Saved Bots & Calendar / Follow-up Schedules (/api/v1/bots/*/schedules)</span>
            <span>自动跳过夏令时盲区 · 合并离线错过周期</span>
          </div>
          <div className="divide-y divide-[#222228] rounded-[8px] border border-[#25252c] bg-[#17171b]">
            {scheduledBots.map((bot) => (
              <div
                key={bot.id}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5"
              >
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <span className="text-[13px] font-semibold text-[#ececef]">{bot.name}</span>
                    <span className="rounded border border-[#2f2f37] bg-[#121215] px-1.5 py-0.5 font-mono text-[9px] uppercase text-[#a1a1aa]">
                      {bot.schedule_kind}
                    </span>
                    <span className="rounded bg-[#222228] px-1.5 py-0.5 font-mono text-[10px] text-[#d4d4d8]">
                      {bot.target_label}
                    </span>
                  </div>
                  <div className="font-mono text-[11px] text-[#8e8e93] tabular-nums">
                    {bot.cadence_label} · TZ: {bot.timezone} · Next: {bot.next_run_at} · rev{' '}
                    {bot.revision}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => toggleScheduledBot(bot.id)}
                  className={`rounded-full border px-3 py-1 font-mono text-[10px] ${
                    bot.enabled
                      ? 'border-[#e4e4e7] bg-[#e4e4e7] font-semibold text-[#111112]'
                      : 'border-[#32323a] bg-[#1c1c21] text-[#71717a]'
                  }`}
                >
                  {bot.enabled ? 'ENABLED' : 'PAUSED'}
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 4. Workspace Access Grants & Signed Webhook Triggers */}
      {teamsSubTab === 'access' && (
        <div className="mx-auto grid w-full max-w-[1020px] grid-cols-1 gap-5 overflow-y-auto p-5 lg:grid-cols-2">
          <section className="space-y-3">
            <div className="font-mono text-[10px] uppercase tracking-[0.14em] text-[#71717a]">
              Device & Plugin Grants (/workspaces/*/grants · /work/pair)
            </div>
            <div className="space-y-2 rounded-[8px] border border-[#25252c] bg-[#17171b] p-3.5">
              <div className="grid grid-cols-3 gap-2">
                <input
                  type="text"
                  value={grantLabel}
                  onChange={(e) => setGrantLabel(e.target.value)}
                  placeholder="设备或插件名称…"
                  className="col-span-3 rounded border border-[#2c2c34] bg-[#0e0e10] px-2.5 py-1.5 text-[11px] text-[#ececef] sm:col-span-1"
                />
                <select
                  value={grantRole}
                  onChange={(e) => setGrantRole(e.target.value as WorkspaceGrantRole)}
                  className="rounded border border-[#2c2c34] bg-[#0e0e10] px-2 py-1.5 font-mono text-[11px] text-[#d4d4d8]"
                >
                  <option value="reviewer">reviewer (审核签收)</option>
                  <option value="operator">operator (派单上传)</option>
                  <option value="viewer">viewer (只读看板)</option>
                </select>
                <select
                  value={grantKind}
                  onChange={(e) => setGrantKind(e.target.value as 'device' | 'plugin')}
                  className="rounded border border-[#2c2c34] bg-[#0e0e10] px-2 py-1.5 font-mono text-[11px] text-[#d4d4d8]"
                >
                  <option value="device">device 配对码</option>
                  <option value="plugin">plugin 令牌</option>
                </select>
              </div>
              <button
                type="button"
                onClick={() => {
                  issueGrant(grantLabel, grantRole, grantKind);
                  setGrantLabel('');
                }}
                className="inline-flex w-full items-center justify-center gap-1 rounded bg-[#ececef] py-1.5 text-[11px] font-semibold text-[#111112] hover:bg-white"
              >
                <Plus size={12} /> 签发一次性配对邀请码
              </button>
            </div>

            <div className="divide-y divide-[#222228] rounded-[8px] border border-[#25252c] bg-[#17171b]">
              {grants.map((gr) => (
                <div key={gr.id} className="flex items-center justify-between gap-2 px-3.5 py-2.5">
                  <div>
                    <div className="text-[12px] font-medium text-[#ececef]">{gr.label}</div>
                    <div className="font-mono text-[10px] text-[#8e8e93]">
                      role={gr.role} · kind={gr.kind}
                      {gr.one_time_code && (
                        <span className="ml-2 text-[#4ade80]">Pair Code: {gr.one_time_code}</span>
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => revokeGrant(gr.id)}
                    className="text-[#71717a] hover:text-[#ef4444]"
                    title="吊销授权"
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              ))}
            </div>
          </section>

          <section className="space-y-3">
            <div className="font-mono text-[10px] uppercase tracking-[0.14em] text-[#71717a]">
              Signed Webhook Triggers (/work/ingress/* · HMAC-SHA256)
            </div>
            <div className="space-y-2 rounded-[8px] border border-[#25252c] bg-[#17171b] p-3.5">
              <div className="grid grid-cols-3 gap-2">
                <input
                  type="text"
                  value={trigName}
                  onChange={(e) => setTrigName(e.target.value)}
                  placeholder="触发器名称…"
                  className="rounded border border-[#2c2c34] bg-[#0e0e10] px-2 py-1.5 text-[11px] text-[#ececef]"
                />
                <input
                  type="text"
                  value={trigEvent}
                  onChange={(e) => setTrigEvent(e.target.value)}
                  placeholder="event_type"
                  className="rounded border border-[#2c2c34] bg-[#0e0e10] px-2 py-1.5 font-mono text-[11px] text-[#d4d4d8]"
                />
                <input
                  type="text"
                  value={trigSecret}
                  onChange={(e) => setTrigSecret(e.target.value)}
                  placeholder="CUEMESH_WEBHOOK_*"
                  className="rounded border border-[#2c2c34] bg-[#0e0e10] px-2 py-1.5 font-mono text-[10px] text-[#d4d4d8]"
                />
              </div>
              <button
                type="button"
                onClick={() => {
                  createTrigger(trigName, trigEvent, trigSecret, null);
                  setTrigName('');
                }}
                className="inline-flex w-full items-center justify-center gap-1 rounded bg-[#ececef] py-1.5 text-[11px] font-semibold text-[#111112] hover:bg-white"
              >
                <Webhook size={12} /> 注册签名触发器
              </button>
            </div>

            <div className="divide-y divide-[#222228] rounded-[8px] border border-[#25252c] bg-[#17171b]">
              {triggers.map((tr) => (
                <div key={tr.id} className="space-y-0.5 px-3.5 py-2.5">
                  <div className="flex items-center justify-between text-[12px] font-medium text-[#ececef]">
                    <span>{tr.name}</span>
                    <span className="font-mono text-[10px] text-[#8e8e93] tabular-nums">
                      {tr.deliveries_count} deliveries
                    </span>
                  </div>
                  <div className="font-mono text-[10px] text-[#71717a]">
                    POST {tr.ingress_path} · event={tr.event_type_filter} · env={tr.secret_env}
                  </div>
                </div>
              ))}
            </div>
          </section>
        </div>
      )}

      {createModalOpen && (
        <WorkItemCreateModal
          agents={agents}
          targets={targets}
          onClose={() => setCreateModalOpen(false)}
          onCreate={createWorkItem}
        />
      )}
    </div>
  );
}
