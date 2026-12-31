import React, { useMemo, useState } from 'react';
import { DockLeftIcon, DocumentIcon, FitViewIcon } from '@auroraview/icons/ui';
import {
  Archive,
  AtSign,
  ImagePlus,
  Minimize2,
  Plus,
  Search,
  Send,
  Sparkles,
  Zap,
} from 'lucide-react';
import { SessionTranscriptModal } from '../components/CueModals';
import {
  CueMarkdownBlock,
  McpAppSandboxHost,
  OpenBotAvatar,
  TargetContextBadge,
  ToolReceiptCapsule,
} from '../components/CuePrimitives';
import { useCueKitStore } from '../store/useCueKitStore';

/**
 * Turnkey Archetype 1: <CueChatbotShell />
 * Pure, multi-session conversational AI application shell powered by CueMesh (/sessions, /runs, /mcp-apps).
 * Suitable for Web Chat, customer/internal bots, or embedded floating chat widgets.
 */
export function CueChatbotShell() {
  const {
    endpointStatus,
    agents,
    selectedAgentId,
    sessions,
    activeSessionId,
    messagesBySession,
    targets,
    surfaceMode,
    sampleQuickPrompt,
    selectAgent,
    updateAgent,
    createNewSession,
    selectSession,
    archiveSession,
    bindSessionTarget,
    sendMessage,
    callMcpAppTool,
    exportSessionTranscript,
    importSessionTranscript,
    setSurfaceMode,
  } = useCueKitStore();

  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [draft, setDraft] = useState('');
  const [attachImage, setAttachImage] = useState(false);
  const [attachMcpApp, setAttachMcpApp] = useState(false);
  const [targetMenuOpen, setTargetMenuOpen] = useState(false);
  const [transcriptModalOpen, setTranscriptModalOpen] = useState(false);

  const isWidget = surfaceMode === 'widget';
  const activeAgent = useMemo(
    () => agents.find((a) => a.id === selectedAgentId) ?? agents[0],
    [agents, selectedAgentId],
  );
  const activeSession = useMemo(
    () => sessions.find((s) => s.id === activeSessionId) ?? sessions[0],
    [sessions, activeSessionId],
  );
  const boundTarget = useMemo(
    () => targets.find((t) => t.id === activeSession?.bound_target_id),
    [targets, activeSession],
  );

  const groupedSessions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return agents
      .map((ag) => {
        const list = sessions.filter(
          (s) =>
            !s.archived &&
            s.agent_id === ag.id &&
            (!q ||
              s.title.toLowerCase().includes(q) ||
              ag.name.toLowerCase().includes(q) ||
              (messagesBySession[s.id] ?? []).some((m) =>
                m.content.toLowerCase().includes(q),
              )),
        );
        return { agent: ag, sessions: list };
      })
      .filter((g) => g.sessions.length > 0 || !q);
  }, [agents, sessions, messagesBySession, searchQuery]);

  const messages = messagesBySession[activeSession?.id ?? ''] ?? [];

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft.trim()) return;
    sendMessage(draft, {
      attachmentLabel: attachImage ? 'reference_upload.webp (520 KB)' : undefined,
      attachInteractiveMcpApp: attachMcpApp,
    });
    setDraft('');
    setAttachImage(false);
    setAttachMcpApp(false);
  };

  return (
    <div className="flex h-full w-full items-center justify-center overflow-hidden bg-[var(--dcc-canvas)]">
      <div
        className={`flex h-full w-full overflow-hidden bg-[var(--dcc-canvas)] ${
          isWidget
            ? 'my-4 max-h-[640px] max-w-[430px] rounded-[12px] border border-[#2d2d36] shadow-2xl'
            : ''
        }`}
      >
        {/* Session History Sidebar Grouped by Agent */}
        {sidebarOpen && !isWidget && (
          <aside className="flex w-[250px] shrink-0 flex-col border-r border-[var(--dcc-divider)] bg-[var(--dcc-sidebar)] p-3">
            <div className="mb-2.5 flex items-center justify-between">
              <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-[#71717a]">
                CueChatbot · 会话历史
              </span>
              <button
                type="button"
                onClick={() => createNewSession(activeAgent?.id)}
                className="inline-flex items-center gap-1 rounded-[5px] bg-[#ececef] px-2 py-1 text-[10px] font-semibold text-[#111112] hover:bg-white"
              >
                <Plus size={11} /> 新对话
              </button>
            </div>

            <div className="mb-3 flex items-center gap-1.5 rounded-[6px] border border-[#25252c] bg-[var(--dcc-inset)] px-2.5 py-1.5">
              <Search size={12} className="text-[#71717a]" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="按标题或正文检索…"
                className="w-full bg-transparent text-[11px] text-[#ececef] placeholder-[#5c5c62] focus:outline-none"
              />
            </div>

            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto">
              {groupedSessions.map(({ agent, sessions: agentChats }) => (
                <div key={agent.id} className="space-y-1">
                  <button
                    type="button"
                    onClick={() => selectAgent(agent.id)}
                    className="flex w-full items-center gap-2 px-1.5 py-1 text-left text-[11px] font-semibold text-[#b4b4bc] hover:text-white"
                  >
                    <OpenBotAvatar avatar={agent.avatar} mark={agent.mark} size="sm" />
                    <span className="truncate">{agent.name}</span>
                  </button>
                  {agentChats.map((chat) => {
                    const active = chat.id === activeSession?.id;
                    return (
                      <div
                        key={chat.id}
                        className={`group flex items-center justify-between rounded-[6px] px-2.5 py-1.5 text-[11px] ${
                          active
                            ? 'bg-[#202026] font-medium text-[#ececef]'
                            : 'text-[#8e8e93] hover:bg-[#18181c] hover:text-[#d4d4d8]'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => selectSession(chat.id)}
                          className="min-w-0 flex-1 truncate text-left"
                        >
                          {chat.title}
                        </button>
                        <button
                          type="button"
                          onClick={() => archiveSession(chat.id)}
                          title="归档会话"
                          className="ml-1 hidden text-[#71717a] hover:text-[#ececef] group-hover:inline-flex"
                        >
                          <Archive size={11} />
                        </button>
                      </div>
                    );
                  })}
                </div>
              ))}
            </div>
          </aside>
        )}

        {/* Main Chat Surface */}
        <section className="flex min-w-0 flex-1 flex-col">
          <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--dcc-divider)] bg-[#121214] px-4 py-2.5">
            <div className="flex items-center gap-2">
              {!isWidget && (
                <button
                  type="button"
                  onClick={() => setSidebarOpen((v) => !v)}
                  className="rounded p-1 text-[#8e8e93] hover:bg-[#1e1e23] hover:text-white"
                  title="展开/收起会话栏"
                >
                  <DockLeftIcon decorative size={15} />
                </button>
              )}
              <select
                aria-label="切换对话角色"
                value={activeAgent?.id ?? ''}
                onChange={(e) => selectAgent(e.target.value)}
                className="rounded-[6px] border border-[#2a2a31] bg-[#18181c] px-2 py-1 text-[12px] font-medium text-[#ececef]"
              >
                {agents.map((ag) => (
                  <option key={ag.id} value={ag.id}>
                    {ag.name}
                  </option>
                ))}
              </select>

              {activeAgent && (
                <select
                  aria-label="选择模型"
                  value={activeAgent.model}
                  onChange={(e) => updateAgent(activeAgent.id, { model: e.target.value })}
                  className="rounded-[6px] border border-[#2a2a31] bg-[#161619] px-2 py-1 font-mono text-[11px] text-[#b4b4bc]"
                >
                  {activeAgent.available_models.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              )}
            </div>

            <div className="flex items-center gap-1.5">
              {activeAgent && !isWidget && (
                <>
                  <select
                    aria-label="推理强度"
                    value={activeAgent.effort}
                    onChange={(e) =>
                      updateAgent(activeAgent.id, {
                        effort: e.target.value as 'low' | 'medium' | 'high',
                      })
                    }
                    className="rounded-[6px] border border-[#28282f] bg-[#161619] px-2 py-1 font-mono text-[10px] text-[#a1a1aa]"
                  >
                    <option value="low">effort: low</option>
                    <option value="medium">effort: medium</option>
                    <option value="high">effort: high</option>
                  </select>
                  <button
                    type="button"
                    onClick={() =>
                      updateAgent(activeAgent.id, { fast_tier: !activeAgent.fast_tier })
                    }
                    className={`inline-flex items-center gap-1 rounded-[6px] border px-2 py-1 font-mono text-[10px] ${
                      activeAgent.fast_tier
                        ? 'border-[#fbbf24]/40 bg-[#fbbf24]/10 text-[#fbbf24]'
                        : 'border-[#28282f] bg-[#161619] text-[#71717a]'
                    }`}
                  >
                    <Zap size={10} /> Fast
                  </button>
                </>
              )}

              <button
                type="button"
                onClick={() => setTranscriptModalOpen(true)}
                className="inline-flex items-center gap-1 rounded-[6px] border border-[#2b2b32] bg-[#18181c] px-2 py-1 text-[11px] text-[#b4b4bc] hover:text-white"
              >
                <DocumentIcon decorative size={12} /> 导记录
              </button>

              <button
                type="button"
                onClick={() => setSurfaceMode(isWidget ? 'desktop' : 'widget')}
                className="inline-flex items-center gap-1 rounded-[6px] border border-[#2b2b32] bg-[#18181c] px-2 py-1 text-[11px] text-[#b4b4bc] hover:text-white"
                title="切换全屏对话 / 嵌入式悬浮挂件尺寸"
              >
                {isWidget ? <FitViewIcon decorative size={12} /> : <Minimize2 size={12} />}
                <span>{isWidget ? '展开全宽' : '挂件尺寸'}</span>
              </button>
            </div>
          </header>

          {/* Conversation Stream */}
          <div className="min-h-0 flex-1 space-y-3.5 overflow-y-auto px-5 py-4">
            {messages.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
                {activeAgent && (
                  <OpenBotAvatar avatar={activeAgent.avatar} mark={activeAgent.mark} />
                )}
                <div className="text-[14px] font-semibold text-[#ececef]">
                  与 {activeAgent?.name} 开始新对话
                </div>
                <p className="max-w-[360px] text-[12px] text-[#8e8e93]">
                  底层自动持久化至 CueMesh 会话库，支持游标断线续传、参考图上传与交互式 MCP Apps 卡片。
                </p>
              </div>
            ) : (
              messages.map((msg) => (
                <article
                  key={msg.id}
                  className={`mx-auto max-w-[760px] space-y-2 rounded-[8px] border p-3.5 ${
                    msg.role === 'user'
                      ? 'border-[#27272e] bg-[#19191e]'
                      : 'border-[#212126] bg-[#151518]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-semibold text-[#ececef]">{msg.author_name}</span>
                      {msg.context_badge && (
                        <span className="rounded border border-[#2c2c34] bg-[#111114] px-1.5 py-0.2 font-mono text-[10px] text-[#a1a1aa]">
                          @{msg.context_badge.display_id}
                        </span>
                      )}
                      {msg.attachment_label && (
                        <span className="rounded bg-[#3b82f6]/15 px-1.5 py-0.2 font-mono text-[10px] text-[#93c5fd]">
                          🖼 {msg.attachment_label}
                        </span>
                      )}
                    </div>
                    <span className="font-mono text-[10px] text-[#5c5c62] tabular-nums">
                      {msg.created_at}
                    </span>
                  </div>

                  {msg.tool_calls?.map((tc) => (
                    <ToolReceiptCapsule key={tc.id} item={tc} />
                  ))}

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
                </article>
              ))
            )}
          </div>

          {/* Composer */}
          <form
            onSubmit={handleSubmit}
            className="shrink-0 border-t border-[var(--dcc-divider)] bg-[#111113] p-3"
          >
            <div className="mx-auto max-w-[760px] space-y-2">
              <div className="relative flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setTargetMenuOpen((v) => !v)}
                  className="inline-flex items-center gap-1 rounded-[5px] border border-[#2c2c34] bg-[#18181c] px-2 py-1 font-mono text-[10px] text-[#d4d4d8]"
                >
                  <AtSign size={10} />
                  <span>{boundTarget ? boundTarget.display_id : '附加上下文'}</span>
                </button>

                {targetMenuOpen && activeSession && (
                  <div className="absolute bottom-8 left-0 z-20 w-[260px] rounded-[8px] border border-[#32323b] bg-[#1b1b20] p-1.5 shadow-xl">
                    <button
                      type="button"
                      onClick={() => {
                        bindSessionTarget(activeSession.id, null);
                        setTargetMenuOpen(false);
                      }}
                      className="block w-full rounded px-2 py-1 text-left text-[11px] text-[#8e8e93] hover:bg-[#26262d]"
                    >
                      无特定上下文
                    </button>
                    {targets.map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => {
                          bindSessionTarget(activeSession.id, t.id);
                          setTargetMenuOpen(false);
                        }}
                        className="flex w-full items-center justify-between rounded px-2 py-1.5 text-left text-[11px] text-[#ececef] hover:bg-[#26262d]"
                      >
                        <span>{t.display_id}</span>
                        <span className="font-mono text-[9px] text-[#71717a]">
                          {t.resource_name}
                        </span>
                      </button>
                    ))}
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => setAttachImage((v) => !v)}
                  className={`inline-flex items-center gap-1 rounded-[5px] border px-2 py-1 font-mono text-[10px] ${
                    attachImage
                      ? 'border-[#3b82f6]/40 bg-[#3b82f6]/15 text-[#93c5fd]'
                      : 'border-[#2c2c34] bg-[#18181c] text-[#8e8e93]'
                  }`}
                >
                  <ImagePlus size={11} /> 参考图
                </button>

                <button
                  type="button"
                  onClick={() => setAttachMcpApp((v) => !v)}
                  className={`inline-flex items-center gap-1 rounded-[5px] border px-2 py-1 font-mono text-[10px] ${
                    attachMcpApp
                      ? 'border-[#22c55e]/40 bg-[#22c55e]/15 text-[#86efac]'
                      : 'border-[#2c2c34] bg-[#18181c] text-[#8e8e93]'
                  }`}
                >
                  <Sparkles size={11} /> 附带 MCP App 探针
                </button>

                {boundTarget && !isWidget && <TargetContextBadge target={boundTarget} compact />}
              </div>

              <div className="flex items-center gap-2 rounded-[7px] border border-[#28282f] bg-[var(--dcc-inset)] px-3 py-2 focus-within:border-[#4b4b56]">
                <input
                  type="text"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  placeholder={`发送消息（例如：${sampleQuickPrompt}）…`}
                  className="min-w-0 flex-1 bg-transparent text-[13px] text-[#ececef] placeholder-[#5c5c62] focus:outline-none"
                />
                <button
                  type="submit"
                  className="inline-flex items-center gap-1 rounded-[5px] bg-[#ececef] px-3 py-1.5 text-[11px] font-semibold text-[#111112] hover:bg-white"
                >
                  <Send size={12} /> 发送
                </button>
              </div>
            </div>
          </form>
        </section>
      </div>

      {transcriptModalOpen && activeAgent && activeSession && (
        <SessionTranscriptModal
          agentId={activeAgent.id}
          exportedText={exportSessionTranscript(activeSession.id)}
          onClose={() => setTranscriptModalOpen(false)}
          onImport={importSessionTranscript}
        />
      )}
    </div>
  );
}
