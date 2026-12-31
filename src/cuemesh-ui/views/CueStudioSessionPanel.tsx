import React, { useMemo, useState } from 'react';
import { DockRightIcon, DocumentIcon, LayersIcon, PinIcon, RemoteDisplayIcon } from '@auroraview/icons/ui';
import {
  ArrowUpRight,
  AtSign,
  BookMarked,
  Clock,
  ImagePlus,
  Pencil,
  Plus,
  Send,
  Sparkles,
  Trash2,
  Zap,
} from 'lucide-react';
import { AgentStudioModal, SessionTranscriptModal } from '../components/CueModals';
import {
  ActionProposalCard,
  CueMarkdownBlock,
  McpAppSandboxHost,
  OpenBotAvatar,
  SleepStateBadge,
  TargetContextBadge,
  ToolReceiptCapsule,
  ViewportCompareStage,
} from '../components/CuePrimitives';
import type { AutonomyMode, MemoryScope } from '../sdk/types';
import { useCueKitStore } from '../store/useCueKitStore';

const AUTONOMY_MODES: Array<{ value: AutonomyMode; label: string; hint: string }> = [
  { value: 'inspect_only', label: '只读检视', hint: '仅允许只读检视与采样' },
  { value: 'sandbox_auto', label: '沙箱自动写', hint: '允许写入隔离沙箱或子层' },
  { value: 'supervised_write', label: '挂起审批', hint: '生产级写入自动挂起等待确认 (0 tok/hr)' },
];

export function CueStudioSessionPanel() {
  const {
    archetype,
    surfaceMode,
    endpointStatus,
    operationError,
    clearOperationError,
    targetNoun,
    supportsViewportCapture,
    sampleQuickPrompt,
    templates,
    agents,
    selectedAgentId,
    sessions,
    activeSessionId,
    messagesBySession,
    proposalsById,
    targets,
    memoryNotes,
    embeddedTargetId,
    selectAgent,
    createAgentFromTemplate,
    updateAgent,
    createNewSession,
    selectSession,
    bindSessionTarget,
    sendMessage,
    callMcpAppTool,
    exportSessionTranscript,
    importSessionTranscript,
    decideProposal,
    scheduleFollowup,
    addMemoryNote,
    deleteMemoryNote,
    togglePinMemoryNote,
    promoteSessionToWorkItem,
    setSurfaceMode,
  } = useCueKitStore();

  const [draft, setDraft] = useState('');
  const [attachRef, setAttachRef] = useState(false);
  const [attachMcpApp, setAttachMcpApp] = useState(false);
  const [showTargetPicker, setShowTargetPicker] = useState(false);
  const [inspectorTab, setInspectorTab] = useState<'studio' | 'memory'>('studio');
  const [showInspector, setShowInspector] = useState(true);
  const [agentModal, setAgentModal] = useState<'create' | 'edit' | null>(null);
  const [transcriptModal, setTranscriptModal] = useState(false);
  const [memScope, setMemScope] = useState<MemoryScope>('context');
  const [memTitle, setMemTitle] = useState('');
  const [memContent, setMemContent] = useState('');

  const activeAgent = useMemo(
    () => agents.find((a) => a.id === selectedAgentId) ?? agents[0],
    [agents, selectedAgentId],
  );
  const activeSession = useMemo(
    () => sessions.find((s) => s.id === activeSessionId) ?? sessions[0],
    [sessions, activeSessionId],
  );
  const agentSessions = useMemo(
    () => sessions.filter((s) => !s.archived && s.agent_id === activeAgent?.id),
    [sessions, activeAgent],
  );

  const isEmbeddedDock = surfaceMode === 'embedded-dock';
  const effectiveTargetId = embeddedTargetId ?? activeSession?.bound_target_id ?? null;
  const boundTarget = useMemo(
    () => targets.find((t) => t.id === effectiveTargetId),
    [targets, effectiveTargetId],
  );

  const messages = messagesBySession[activeSession?.id ?? ''] ?? [];
  const agentMemories = useMemo(
    () =>
      memoryNotes
        .filter((n) => n.agent_id === activeAgent?.id)
        .sort((a, b) => Number(b.pinned) - Number(a.pinned)),
    [memoryNotes, activeAgent],
  );

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft.trim()) return;
    sendMessage(draft, {
      attachmentLabel: attachRef ? 'reference_board.webp (640 KB)' : undefined,
      attachInteractiveMcpApp: attachMcpApp,
    });
    setDraft('');
    setAttachRef(false);
    setAttachMcpApp(false);
  };

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[var(--dcc-canvas)]">
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--dcc-divider)] bg-[#121214] px-4 py-2.5">
        <div className="flex items-center gap-2.5">
          {activeAgent && (
            <OpenBotAvatar
              avatar={activeAgent.avatar}
              mark={activeAgent.mark}
              sleepState={activeAgent.sleep_state}
            />
          )}
          <div>
            <div className="flex items-center gap-2">
              <span className="text-[14px] font-semibold text-[#ececef]">{activeAgent?.name}</span>
              {activeAgent && <SleepStateBadge state={activeAgent.sleep_state} />}
              <button
                type="button"
                onClick={() => setAgentModal('edit')}
                className="rounded p-1 text-[#71717a] hover:bg-[#1f1f25] hover:text-[#ececef]"
                title="编辑 Agent 名称、头像与自定义指令"
              >
                <Pencil size={12} />
              </button>
            </div>
            <div className="font-mono text-[10px] text-[#71717a]">
              {isEmbeddedDock
                ? `Embedded Surface · bound to ${boundTarget?.display_id} (${boundTarget?.pid_or_ref})`
                : activeAgent?.description}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {activeAgent && (
            <select
              aria-label="选择模型"
              value={activeAgent.model}
              onChange={(e) => updateAgent(activeAgent.id, { model: e.target.value })}
              className="rounded-[6px] border border-[#2b2b32] bg-[#161619] px-2 py-1 font-mono text-[11px] text-[#d4d4d8]"
            >
              {activeAgent.available_models.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          )}

          {activeAgent && (
            <div className="flex items-center rounded-[6px] border border-[#28282e] bg-[#151518] p-0.5">
              {AUTONOMY_MODES.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  title={opt.hint}
                  onClick={() => updateAgent(activeAgent.id, { autonomy_mode: opt.value })}
                  className={`rounded-[4px] px-2 py-1 text-[10px] transition-colors ${
                    activeAgent.autonomy_mode === opt.value
                      ? 'bg-[#e4e4e7] font-medium text-[#111112]'
                      : 'text-[#8e8e93] hover:text-[#ececef]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          )}

          {supportsViewportCapture && (
            <button
              type="button"
              onClick={() =>
                setSurfaceMode(
                  isEmbeddedDock ? 'desktop' : 'embedded-dock',
                  boundTarget?.id ?? targets[0]?.id,
                )
              }
              className={`inline-flex items-center gap-1.5 rounded-[6px] border px-2.5 py-1 text-[11px] transition-colors ${
                isEmbeddedDock
                  ? 'border-[#38bdf8]/50 bg-[#162026] text-[#bae6fd]'
                  : 'border-[#2c2c33] bg-[#18181c] text-[#b4b4bc] hover:border-[#454550] hover:text-[#ececef]'
              }`}
            >
              <RemoteDisplayIcon decorative size={12} />
              <span>{isEmbeddedDock ? '退出 AuroraView 宿主模式' : 'AuroraView 内嵌预览'}</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setTranscriptModal(true)}
            className="rounded-[6px] border border-[#2b2b32] bg-[#18181c] p-1.5 text-[#a1a1aa] hover:text-[#ececef]"
            title="导入 / 导出会话记录"
          >
            <DocumentIcon decorative size={14} />
          </button>

          <button
            type="button"
            onClick={() => setShowInspector((v) => !v)}
            className="rounded-[6px] border border-[#2b2b32] bg-[#18181c] p-1.5 text-[#a1a1aa] hover:text-[#ececef]"
            title="切换右侧现场与记忆检视面板"
          >
            <DockRightIcon decorative size={14} />
          </button>
        </div>
      </header>

      <div
        className={`mx-auto flex min-h-0 w-full flex-1 overflow-hidden ${
          isEmbeddedDock ? 'max-w-[880px] border-x border-[#26262d] shadow-2xl' : ''
        }`}
      >
        {/* Roster & Threads Rail */}
        {!isEmbeddedDock && (
          <aside className="flex w-[240px] shrink-0 flex-col border-r border-[var(--dcc-divider)] bg-[#121214]">
            <div className="flex items-center justify-between border-b border-[var(--dcc-divider)] px-3 py-2.5">
              <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-[#5c5c62]">
                Agent Roster
              </span>
              <button
                type="button"
                onClick={() => setAgentModal('create')}
                className="inline-flex items-center gap-1 rounded border border-[#2f2f37] bg-[#1a1a20] px-1.5 py-0.5 font-mono text-[9px] text-[#d4d4d8] hover:border-[#4a4a56]"
              >
                <Plus size={10} /> 克隆角色
              </button>
            </div>

            <div className="min-h-0 flex-1 space-y-1 overflow-y-auto p-2">
              {agents.map((ag) => {
                const active = ag.id === activeAgent?.id;
                return (
                  <button
                    key={ag.id}
                    type="button"
                    onClick={() => selectAgent(ag.id)}
                    className={`flex w-full items-start gap-2.5 rounded-[7px] p-2.5 text-left transition-colors ${
                      active
                        ? 'bg-[#1e1e23] text-[#ececef]'
                        : 'text-[#a1a1aa] hover:bg-[#17171b] hover:text-[#ececef]'
                    }`}
                  >
                    <OpenBotAvatar
                      avatar={ag.avatar}
                      mark={ag.mark}
                      sleepState={ag.sleep_state}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[12px] font-medium text-[#ececef]">
                        {ag.name}
                      </div>
                      <div className="mt-0.5 truncate font-mono text-[10px] text-[#71717a]">
                        {ag.model}
                      </div>
                      {ag.next_wakeup_label && (
                        <div className="mt-1 truncate font-mono text-[9px] text-[#8e8e93]">
                          {ag.next_wakeup_label}
                        </div>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Session Switcher for Selected Agent */}
            <div className="border-t border-[var(--dcc-divider)] p-2.5">
              <div className="mb-1.5 flex items-center justify-between font-mono text-[9px] uppercase tracking-wider text-[#5c5c62]">
                <span>该角色会话 ({agentSessions.length})</span>
                <button
                  type="button"
                  onClick={() => createNewSession(activeAgent?.id)}
                  className="text-[#a1a1aa] hover:text-white"
                >
                  + 新建
                </button>
              </div>
              <div className="max-h-[104px] space-y-1 overflow-y-auto">
                {agentSessions.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => selectSession(s.id)}
                    className={`block w-full truncate rounded px-2 py-1 text-left text-[11px] ${
                      s.id === activeSession?.id
                        ? 'bg-[#222228] text-[#ececef]'
                        : 'text-[#8e8e93] hover:text-[#d4d4d8]'
                    }`}
                  >
                    {s.title}
                  </button>
                ))}
              </div>
            </div>
          </aside>
        )}

        {/* Center Stream */}
        <section className="flex min-w-0 flex-1 flex-col bg-[var(--dcc-canvas)]">
          <div className="flex items-center justify-between gap-2 border-b border-[#1f1f24] px-4 py-2">
            <div className="flex min-w-0 items-center gap-2">
              <span className="truncate text-[12px] font-medium text-[#d4d4d8]">
                {activeSession?.title}
              </span>
              {boundTarget && <TargetContextBadge target={boundTarget} compact />}
            </div>
            {archetype === 'agent-team' && activeSession && (
              <button
                type="button"
                onClick={() => promoteSessionToWorkItem(activeSession.id)}
                className="inline-flex shrink-0 items-center gap-1 rounded border border-[#2d2d35] bg-[#19191d] px-2 py-1 text-[10px] text-[#b4b4bc] hover:border-[#464652] hover:text-[#ececef]"
              >
                <span>升级为团队工单</span>
                <ArrowUpRight size={11} />
              </button>
            )}
          </div>

          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
            {messages.map((msg) => {
              const proposal = msg.proposal_id ? proposalsById[msg.proposal_id] : undefined;
              if (msg.role === 'system') {
                return (
                  <div
                    key={msg.id}
                    className="rounded-[6px] border border-[#242926] bg-[#131715] px-3 py-2 font-mono text-[11px] text-[#86efac]"
                  >
                    {msg.content}
                  </div>
                );
              }
              return (
                <article
                  key={msg.id}
                  className={`space-y-2 rounded-[8px] border p-3.5 ${
                    msg.role === 'user'
                      ? 'border-[#26262c] bg-[#18181c]'
                      : 'border-[#212126] bg-[#151518]'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="text-[12px] font-semibold text-[#ececef]">
                        {msg.author_name}
                      </span>
                      {msg.context_badge && (
                        <span className="rounded border border-[#2d2d35] bg-[#111114] px-1.5 py-0.5 font-mono text-[10px] text-[#a1a1aa]">
                          @{msg.context_badge.display_id} · {msg.context_badge.resource}
                        </span>
                      )}
                      {msg.attachment_label && (
                        <span className="rounded border border-[#3b82f6]/30 bg-[#3b82f6]/10 px-1.5 py-0.5 font-mono text-[10px] text-[#93c5fd]">
                          🖼 {msg.attachment_label}
                        </span>
                      )}
                    </div>
                    <span className="font-mono text-[10px] text-[#5c5c62] tabular-nums">
                      {msg.created_at}
                    </span>
                  </div>

                  {msg.tool_calls && msg.tool_calls.length > 0 && (
                    <div className="space-y-1">
                      {msg.tool_calls.map((tc) => (
                        <ToolReceiptCapsule key={tc.id} item={tc} />
                      ))}
                    </div>
                  )}

                  <CueMarkdownBlock content={msg.content} />

                  {msg.mcp_app && (
                    <McpAppSandboxHost
                      app={msg.mcp_app}
                      onCallTool={
                        endpointStatus.status === 'ok' && !msg.mcp_app.read_only
                          ? (toolName, args) =>
                              callMcpAppTool(
                                msg.session_id,
                                msg.mcp_app!.app_id,
                                toolName,
                                args,
                                msg.mcp_app,
                              )
                          : undefined
                      }
                    />
                  )}

                  {proposal && (
                    <ActionProposalCard
                      proposal={proposal}
                      onDecide={decideProposal}
                      onCallMcpTool={
                        endpointStatus.status === 'ok'
                          ? (appId, toolName, args) =>
                              callMcpAppTool(proposal.session_id, appId, toolName, args)
                          : undefined
                      }
                    />
                  )}

                  {msg.followup_scheduled && (
                    <div className="inline-flex items-center gap-1.5 rounded border border-[#2c2c34] bg-[#111113] px-2.5 py-1 font-mono text-[10px] text-[#a1a1aa]">
                      <Clock size={11} className="text-[#fbbf24]" />
                      <span>Self-Set Follow-up: {msg.followup_scheduled} (休眠期 0 tok)</span>
                    </div>
                  )}
                </article>
              );
            })}
          </div>

          <form
            onSubmit={handleSubmit}
            className="shrink-0 border-t border-[var(--dcc-divider)] bg-[#111113] p-3"
          >
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <div className="relative flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  disabled={isEmbeddedDock}
                  onClick={() => setShowTargetPicker((v) => !v)}
                  className="inline-flex items-center gap-1 rounded-[5px] border border-[#2c2c33] bg-[#18181c] px-2 py-1 font-mono text-[10px] text-[#d4d4d8] hover:border-[#454550] disabled:opacity-60"
                >
                  <AtSign size={11} className="text-[#8e8e93]" />
                  <span>{boundTarget ? boundTarget.display_id : `绑定${targetNoun}`}</span>
                </button>

                {showTargetPicker && activeSession && (
                  <div className="absolute bottom-8 left-0 z-20 w-[290px] rounded-[8px] border border-[#32323a] bg-[#1c1c21] p-1.5 shadow-xl">
                    <div className="px-2 py-1 font-mono text-[9px] uppercase tracking-wider text-[#71717a]">
                      选择目标{targetNoun}
                    </div>
                    {targets.map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => {
                          bindSessionTarget(activeSession.id, t.id);
                          setShowTargetPicker(false);
                        }}
                        className="flex w-full items-center justify-between rounded-[5px] px-2 py-1.5 text-left text-[11px] hover:bg-[#27272e]"
                      >
                        <span className="text-[#ececef]">{t.display_id}</span>
                        <span className="font-mono text-[10px] text-[#8e8e93]">
                          {t.resource_name}
                        </span>
                      </button>
                    ))}
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => setAttachRef((v) => !v)}
                  className={`inline-flex items-center gap-1 rounded-[5px] border px-2 py-1 font-mono text-[10px] ${
                    attachRef
                      ? 'border-[#3b82f6]/50 bg-[#3b82f6]/15 text-[#93c5fd]'
                      : 'border-[#2c2c33] bg-[#18181c] text-[#8e8e93] hover:text-[#d4d4d8]'
                  }`}
                >
                  <ImagePlus size={11} /> 参考图
                </button>

                <button
                  type="button"
                  onClick={() => setAttachMcpApp((v) => !v)}
                  className={`inline-flex items-center gap-1 rounded-[5px] border px-2 py-1 font-mono text-[10px] ${
                    attachMcpApp
                      ? 'border-[#22c55e]/50 bg-[#22c55e]/15 text-[#86efac]'
                      : 'border-[#2c2c33] bg-[#18181c] text-[#8e8e93] hover:text-[#d4d4d8]'
                  }`}
                >
                  <Sparkles size={11} /> MCP App
                </button>

                <button
                  type="button"
                  onClick={() => setDraft(sampleQuickPrompt)}
                  className="rounded-[5px] border border-[#25252b] bg-[#151518] px-2 py-1 text-[10px] text-[#8e8e93] hover:text-[#d4d4d8]"
                >
                  示例：触发挂起提案
                </button>
              </div>

              <span className="font-mono text-[10px] text-[#5c5c62]">
                单轮按需唤醒 · 完结即休眠
              </span>
            </div>

            <div className="flex items-center gap-2 rounded-[7px] border border-[#28282f] bg-[var(--dcc-inset)] px-3 py-2 focus-within:border-[#4b4b56]">
              <input
                type="text"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                placeholder={
                  boundTarget
                    ? `向 ${activeAgent?.name} 下达指令（已锁定 ${boundTarget.display_id}）…`
                    : '输入指令…'
                }
                className="min-w-0 flex-1 bg-transparent text-[13px] text-[#ececef] placeholder-[#5c5c62] focus:outline-none"
              />
              <button
                type="submit"
                className="inline-flex items-center gap-1.5 rounded-[5px] bg-[#ececef] px-3 py-1.5 text-[11px] font-semibold text-[#111112] transition-transform active:scale-[0.97] hover:bg-white"
              >
                <Send size={12} /> 发送
              </button>
            </div>
          </form>
        </section>

        {/* Right Inspector: Context Stage + Follow-up Timers + Scoped Memory */}
        {showInspector && (
          <aside className="flex w-[324px] shrink-0 flex-col border-l border-[var(--dcc-divider)] bg-[#131316]">
            <div className="grid grid-cols-2 gap-1 border-b border-[var(--dcc-divider)] p-2">
              <button
                type="button"
                onClick={() => setInspectorTab('studio')}
                className={`flex items-center justify-center gap-1.5 rounded-[5px] py-1.5 text-[11px] ${
                  inspectorTab === 'studio'
                    ? 'bg-[#222228] font-medium text-[#ececef]'
                    : 'text-[#8e8e93] hover:text-[#ececef]'
                }`}
              >
                <LayersIcon decorative size={12} /> 现场与回访闹钟
              </button>
              <button
                type="button"
                onClick={() => setInspectorTab('memory')}
                className={`flex items-center justify-center gap-1.5 rounded-[5px] py-1.5 text-[11px] ${
                  inspectorTab === 'memory'
                    ? 'bg-[#222228] font-medium text-[#ececef]'
                    : 'text-[#8e8e93] hover:text-[#ececef]'
                }`}
              >
                <BookMarked size={12} /> 分层记忆 ({agentMemories.length})
              </button>
            </div>

            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
              {inspectorTab === 'studio' ? (
                <>
                  {supportsViewportCapture ? (
                    <ViewportCompareStage target={boundTarget} />
                  ) : boundTarget ? (
                    <div className="space-y-1.5 rounded-[8px] border border-[#24242b] bg-[#17171b] p-3 text-[11px]">
                      <div className="font-mono text-[10px] uppercase tracking-wider text-[#71717a]">
                        Active Target Telemetry
                      </div>
                      <div className="font-semibold text-[#ececef]">{boundTarget.display_id}</div>
                      <div className="font-mono text-[10px] text-[#8e8e93]">
                        {boundTarget.protocol} · {boundTarget.resource_path}
                      </div>
                    </div>
                  ) : null}

                  {boundTarget && (
                    <div className="space-y-1.5 rounded-[8px] border border-[#232329] bg-[#17171b] p-3 text-[11px]">
                      <div className="font-mono text-[10px] uppercase tracking-wider text-[#71717a]">
                        Captured Focus / Selection
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {boundTarget.selection.map((node) => (
                          <span
                            key={node}
                            className="rounded border border-[#2e2e36] bg-[#111114] px-2 py-0.5 font-mono text-[10px] text-[#d4d4d8]"
                          >
                            {node}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}

                  {activeAgent && (
                    <div className="space-y-2 rounded-[8px] border border-[#232329] bg-[#17171b] p-3">
                      <div className="flex items-center justify-between">
                        <span className="font-mono text-[10px] uppercase tracking-wider text-[#71717a]">
                          Self-Scheduled Follow-up
                        </span>
                        <Zap size={12} className="text-[#fbbf24]" />
                      </div>
                      <p className="text-[11px] text-[#b4b4bc]">
                        {activeAgent.next_wakeup_label ?? '当前无待触发回访闹钟'}
                      </p>
                      <div className="flex gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            scheduleFollowup(activeAgent.id, 15, '回访核对异步任务进度')
                          }
                          className="flex-1 rounded border border-[#2e2e36] bg-[#1e1e23] py-1 font-mono text-[10px] text-[#d4d4d8] hover:border-[#484854]"
                        >
                          +15m 自唤醒
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            scheduleFollowup(activeAgent.id, 60, '回访检查交付物完整性')
                          }
                          className="flex-1 rounded border border-[#2e2e36] bg-[#1e1e23] py-1 font-mono text-[10px] text-[#d4d4d8] hover:border-[#484854]"
                        >
                          +60m 自唤醒
                        </button>
                      </div>
                    </div>
                  )}

                  {activeAgent && (
                    <div className="space-y-1.5 rounded-[8px] border border-[#232329] bg-[#17171b] p-3 text-[11px]">
                      <div className="font-mono text-[10px] uppercase tracking-wider text-[#71717a]">
                        Mounted Skills & MCP ({activeAgent.skills.length})
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {activeAgent.skills.map((sk) => (
                          <span
                            key={sk}
                            className="rounded bg-[#222228] px-1.5 py-0.5 font-mono text-[10px] text-[#b4b4bc]"
                          >
                            {sk}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              ) : (
                <>
                  <div className="rounded-[7px] border border-[#24242b] bg-[#17171b] p-2.5 text-[11px] text-[#8e8e93]">
                    跨休眠短会话共享的结构化记忆笔记；按作用域分层隔离，可随时置顶或剔除以防止 Memory Trap。
                  </div>

                  <div className="space-y-2">
                    {agentMemories.map((note) => (
                      <div
                        key={note.id}
                        className="rounded-[7px] border border-[#25252c] bg-[#18181c] p-2.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="rounded bg-[#24242b] px-1.5 py-0.5 font-mono text-[9px] uppercase text-[#d4d4d8]">
                            {note.scope} · {note.scope_target}
                          </span>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => togglePinMemoryNote(note.id)}
                              className={
                                note.pinned
                                  ? 'text-[#fbbf24]'
                                  : 'text-[#71717a] hover:text-[#ececef]'
                              }
                            >
                              <PinIcon decorative size={11} />
                            </button>
                            <button
                              type="button"
                              onClick={() => deleteMemoryNote(note.id)}
                              className="text-[#71717a] hover:text-[#ef4444]"
                            >
                              <Trash2 size={11} />
                            </button>
                          </div>
                        </div>
                        <div className="mt-1.5 text-[12px] font-medium text-[#ececef]">
                          {note.title}
                        </div>
                        <p className="mt-1 text-[11px] leading-relaxed text-[#8e8e93]">
                          {note.content}
                        </p>
                      </div>
                    ))}
                  </div>

                  <div className="space-y-2 rounded-[7px] border border-[#26262e] bg-[#16161a] p-2.5">
                    <div className="font-mono text-[10px] text-[#a1a1aa]">新增作用域记忆</div>
                    <select
                      aria-label="记忆作用域"
                      value={memScope}
                      onChange={(e) => setMemScope(e.target.value as MemoryScope)}
                      className="w-full rounded border border-[#2b2b33] bg-[#0e0e10] px-2 py-1 font-mono text-[10px] text-[#d4d4d8]"
                    >
                      <option value="context">context (仅当前文件/上下文生效)</option>
                      <option value="workspace">workspace (当前工作区生效)</option>
                      <option value="global">global (全局刚性规范)</option>
                    </select>
                    <input
                      type="text"
                      value={memTitle}
                      onChange={(e) => setMemTitle(e.target.value)}
                      placeholder="记忆标题"
                      className="w-full rounded border border-[#2b2b33] bg-[#0e0e10] px-2 py-1 text-[11px] text-[#ececef]"
                    />
                    <textarea
                      rows={2}
                      value={memContent}
                      onChange={(e) => setMemContent(e.target.value)}
                      placeholder="写入供下次唤醒复用的确定性约束…"
                      className="w-full rounded border border-[#2b2b33] bg-[#0e0e10] px-2 py-1 text-[11px] text-[#ececef]"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        addMemoryNote(
                          memScope,
                          boundTarget?.resource_name ?? 'Workspace',
                          memTitle,
                          memContent,
                        );
                        setMemTitle('');
                        setMemContent('');
                      }}
                      className="inline-flex w-full items-center justify-center gap-1 rounded bg-[#e4e4e7] py-1.5 text-[11px] font-medium text-[#111112] hover:bg-white"
                    >
                      <Plus size={12} /> 写入记忆库
                    </button>
                  </div>
                </>
              )}
            </div>
          </aside>
        )}
      </div>

      {agentModal && (
        <AgentStudioModal
          mode={agentModal}
          templates={templates}
          editingAgent={agentModal === 'edit' ? activeAgent : undefined}
          errorMessage={operationError}
          onClose={() => {
            clearOperationError();
            setAgentModal(null);
          }}
          onCreate={createAgentFromTemplate}
          onUpdate={updateAgent}
        />
      )}

      {transcriptModal && activeAgent && activeSession && (
        <SessionTranscriptModal
          agentId={activeAgent.id}
          exportedText={exportSessionTranscript(activeSession.id)}
          onClose={() => setTranscriptModal(false)}
          onImport={importSessionTranscript}
        />
      )}
    </div>
  );
}
