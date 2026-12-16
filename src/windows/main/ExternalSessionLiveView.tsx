import { useEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  ArrowLeft,
  ArrowUp,
  Check,
  FolderOpen,
  GitBranch,
  GitFork,
  Loader2,
  Pencil,
  RefreshCw,
  Repeat2,
  Sparkles,
  Terminal,
  X,
} from 'lucide-react';
import { formatRelativeIso } from '../../api/assayClient';
import {
  resolveContinuePlanLocal,
  sourceDisplayName,
} from '../../api/externalSessionsClient';
import { pickProjectFolderNative } from '../../api/workbenchCommands';
import {
  ExternalSourceIcon,
  externalSourceLabel,
  normalizeExternalSourceId,
} from '../../components/ExternalSourceIcon';
import { useExternalSessionsStore } from '../../stores/useExternalSessionsStore';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import type { LiveExternalSource } from '../../types/externalSessions';

const TARGET_ENGINES: Array<{ id: string; label: string }> = [
  { id: 'codex', label: 'Codex' },
  { id: 'claude-code', label: 'Claude Code' },
  { id: 'codebuddy', label: 'CodeBuddy' },
  { id: 'workbuddy', label: 'WorkBuddy' },
  { id: 'cuemesh', label: 'CueMesh' },
];

export function SourceMiniBadge({
  source,
  showLiveDot = false,
  size = 15,
}: {
  source: LiveExternalSource;
  showLiveDot?: boolean;
  size?: number;
}) {
  return (
    <span
      data-external-source={normalizeExternalSourceId(source)}
      title={externalSourceLabel(source)}
      className="relative inline-flex shrink-0 items-center justify-center"
    >
      <ExternalSourceIcon source={source} size={size} />
      {showLiveDot && (
        <span className="absolute -bottom-0.5 -right-0.5 h-1.5 w-1.5 rounded-full bg-[var(--dcc-pr-ready)] ring-1 ring-[var(--dcc-sidebar)]" />
      )}
    </span>
  );
}

export function ExternalSessionLiveView() {
  const {
    activeSession,
    activeMessages,
    detailLoading,
    localContinuations,
    customSpaces,
    refreshActiveSession,
    closeExternalSession,
    appendLocalContinuation,
    updateSessionSpace,
    attachExternalRef,
  } = useExternalSessionsStore();
  const {
    cuemeshOnline,
    setDraftProjectContext,
    setComposerText,
    showToast,
  } = useWorkbenchStore();

  const [replyDraft, setReplyDraft] = useState('');
  const [targetBackend, setTargetBackend] = useState<string>('native');
  const [spaceEditing, setSpaceEditing] = useState(false);
  const [spaceNameInput, setSpaceNameInput] = useState('');
  const [spaceDirInput, setSpaceDirInput] = useState('');
  const [copiedCmd, setCopiedCmd] = useState(false);
  const scrollEndRef = useRef<HTMLDivElement | null>(null);

  // Default target engine to the session's native source when switching sessions
  useEffect(() => {
    if (!activeSession) return;
    const norm = normalizeExternalSourceId(activeSession.source);
    setTargetBackend(
      TARGET_ENGINES.some((e) => e.id === norm) ? norm : 'cuemesh',
    );
  }, [activeSession?.id, activeSession?.source]);

  // Live read-only poll while viewing this external conversation
  useEffect(() => {
    if (!activeSession) return;
    const timer = window.setInterval(() => {
      void refreshActiveSession();
    }, 6000);
    return () => window.clearInterval(timer);
  }, [activeSession?.id, refreshActiveSession]);

  const effectiveSpace = useMemo(() => {
    if (!activeSession) return { spaceName: '', projectDir: '', gitBranch: '' };
    const override = customSpaces[activeSession.id];
    if (override) {
      return {
        spaceName: override.spaceName,
        projectDir: override.projectDir,
        gitBranch: override.gitBranch || activeSession.git_branch || '',
      };
    }
    return {
      spaceName: activeSession.space_name || '',
      projectDir: activeSession.project_dir || '',
      gitBranch: activeSession.git_branch || '',
    };
  }, [activeSession, customSpaces]);

  const continuations = activeSession ? (localContinuations[activeSession.id] ?? []) : [];

  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [continuations.length, activeSession?.id]);

  if (!activeSession) return null;

  const continuePlan = resolveContinuePlanLocal(
    activeSession.source,
    targetBackend,
    activeSession.can_native_resume,
  );
  const isNativeResume = continuePlan.mode === 'resume';

  const openSpaceEditor = () => {
    setSpaceNameInput(effectiveSpace.spaceName);
    setSpaceDirInput(effectiveSpace.projectDir);
    setSpaceEditing(true);
  };

  const saveSpaceEdit = (ev: React.FormEvent) => {
    ev.preventDefault();
    const cleanDir = spaceDirInput.trim();
    const inferredName =
      spaceNameInput.trim() ||
      cleanDir.replace(/[\\/]+$/, '').split(/[\\/]/).filter(Boolean).pop() ||
      '';
    updateSessionSpace(activeSession.id, {
      spaceName: inferredName,
      projectDir: cleanDir,
      gitBranch: effectiveSpace.gitBranch,
    });
    if (cleanDir) {
      setDraftProjectContext({ projectDir: cleanDir, gitBranch: effectiveSpace.gitBranch });
    }
    setSpaceEditing(false);
    showToast(inferredName ? `空间已更新为 ${inferredName}` : '已清除空间绑定');
  };

  const browseFolder = async () => {
    const picked = await pickProjectFolderNative();
    if (picked) {
      setSpaceDirInput(picked);
      if (!spaceNameInput.trim()) {
        setSpaceNameInput(picked.replace(/[\\/]+$/, '').split(/[\\/]/).filter(Boolean).pop() || '');
      }
    }
  };

  const copyResumeCommand = async () => {
    if (!activeSession.resume_command) return;
    try {
      await navigator.clipboard.writeText(activeSession.resume_command);
      setCopiedCmd(true);
      showToast(`已复制：${activeSession.resume_command}`);
      window.setTimeout(() => setCopiedCmd(false), 1800);
    } catch {
      showToast(activeSession.resume_command);
    }
  };

  const citeInMainChat = async () => {
    await attachExternalRef(activeSession);
    closeExternalSession();
    showToast(`已将「${activeSession.title}」压缩为 @ 引用胶囊`);
  };

  const handleContinueSubmit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    const text = replyDraft.trim();
    if (!text) return;

    const nowIso = new Date().toISOString();
    appendLocalContinuation(activeSession.id, {
      id: `u-${Date.now()}`,
      role: 'user',
      text,
      timestamp: nowIso,
      mode: continuePlan.mode,
      targetBackend: continuePlan.target_backend,
    });
    setReplyDraft('');

    if (effectiveSpace.projectDir) {
      setDraftProjectContext({
        projectDir: effectiveSpace.projectDir,
        gitBranch: effectiveSpace.gitBranch,
      });
    }

    const recentSnippet = activeMessages
      .slice(-4)
      .map((m) => `${m.role === 'user' ? '用户' : '助手'}: ${m.text.slice(0, 220)}`)
      .join('\n');
    const handoffPrompt = `[${isNativeResume ? '原线续聊' : '跨端分叉 Fork'} · 来源 ${sourceDisplayName(activeSession.source)} · ${activeSession.title}${
      effectiveSpace.spaceName ? ` · 空间 ${effectiveSpace.spaceName}` : ''
    }]\n${recentSnippet ? `近期上下文：\n${recentSnippet}\n\n` : ''}继续对话：${text}`;

    if (cuemeshOnline) {
      setComposerText(handoffPrompt);
    }

    const ackBody = isNativeResume
      ? `已按 **原线续聊（双向同步）** 模式对接 **${sourceDisplayName(activeSession.source)}**${
          activeSession.resume_command ? `（\`${activeSession.resume_command}\`）` : ''
        }。\n\n本轮完成后将同步回原客户端记录，切回原软件可无缝接着聊。`
      : `已以 **跨端分叉（Fork 新分支）** 承接来自 **${sourceDisplayName(activeSession.source)}** 的 ${activeMessages.length} 条上下文${
          effectiveSpace.spaceName ? `（空间 \`${effectiveSpace.spaceName}\`）` : ''
        }，切换至 **${externalSourceLabel(continuePlan.target_backend)}** 独立演进，不修改原端会话。`;

    window.setTimeout(() => {
      appendLocalContinuation(activeSession.id, {
        id: `a-${Date.now()}`,
        role: 'assistant',
        text: ackBody,
        timestamp: new Date().toISOString(),
        mode: continuePlan.mode,
        targetBackend: continuePlan.target_backend,
      });
    }, 240);
    showToast(
      isNativeResume
        ? `原线续聊 · 双向同步 (${sourceDisplayName(activeSession.source)})`
        : `已分叉 (Fork) 至 ${externalSourceLabel(continuePlan.target_backend)}`,
    );
  };

  return (
    <div
      data-testid="external-session-live-view"
      data-source={normalizeExternalSourceId(activeSession.source)}
      data-continue-mode={continuePlan.mode}
      className="flex h-full min-h-0 flex-1 flex-col bg-[var(--dcc-canvas)] text-[var(--dcc-text)]"
    >
      {/* Calm Minimal Header with Official Brand Icon */}
      <header className="flex h-[50px] shrink-0 items-center justify-between gap-3 border-b border-[var(--dcc-divider)] px-5">
        <div className="flex min-w-0 items-center gap-2.5">
          <button
            type="button"
            onClick={closeExternalSession}
            title="返回主对话"
            className="grid h-7 w-7 shrink-0 place-items-center rounded-[7px] text-[var(--dcc-muted)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
          >
            <ArrowLeft size={14} />
          </button>

          <SourceMiniBadge source={activeSession.source} showLiveDot size={18} />

          <h2 className="truncate text-[13.5px] font-semibold text-[var(--dcc-text)]">
            {activeSession.title}
          </h2>

          {/* Editable Space Pill */}
          <button
            type="button"
            data-testid="external-space-pill"
            onClick={openSpaceEditor}
            title={
              effectiveSpace.projectDir
                ? `空间路径：${effectiveSpace.projectDir}（点击可修改）`
                : '点击绑定或编辑空间与路径'
            }
            className="hidden max-w-[260px] shrink-0 items-center gap-1 rounded-full border border-[var(--dcc-divider)] bg-[var(--dcc-card)] px-2.5 py-[2px] text-[11px] text-[var(--dcc-secondary)] transition-colors hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)] sm:inline-flex"
          >
            <Sparkles size={10.5} className="shrink-0 text-[var(--dcc-pr-ready-fg)]" />
            <span className="truncate">
              {effectiveSpace.spaceName || '未关联空间'}
            </span>
            {effectiveSpace.gitBranch && (
              <span className="truncate font-mono-tabular text-[10px] text-[var(--dcc-muted)]">
                · {effectiveSpace.gitBranch}
              </span>
            )}
            <Pencil size={9.5} className="shrink-0 opacity-60" />
          </button>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            data-testid="external-cite-to-chat"
            onClick={() => void citeInMainChat()}
            title="压缩成 @ 引用胶囊并回到主对话"
            className="inline-flex h-[27px] items-center gap-1 rounded-[7px] border border-[var(--dcc-divider)] bg-[var(--dcc-card)] px-2 text-[11px] text-[var(--dcc-secondary)] hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
          >
            <span className="font-mono-tabular font-semibold">@</span>
            <span className="hidden md:inline">引用到主对话</span>
          </button>

          {activeSession.resume_command && (
            <button
              type="button"
              data-testid="external-copy-resume-cmd"
              onClick={() => void copyResumeCommand()}
              title={activeSession.resume_command}
              className="inline-flex h-[27px] items-center gap-1 rounded-[7px] border border-[var(--dcc-divider)] bg-[var(--dcc-card)] px-2 text-[11px] text-[var(--dcc-secondary)] hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
            >
              {copiedCmd ? <Check size={11.5} /> : <Terminal size={11.5} />}
              <span className="hidden sm:inline">{copiedCmd ? '已复制' : '原端命令'}</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => void refreshActiveSession()}
            title={`实时同步 · 更新于 ${formatRelativeIso(activeSession.updated_at)}`}
            className="grid h-7 w-7 place-items-center rounded-[7px] text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
          >
            <RefreshCw size={13} className={detailLoading ? 'animate-spin' : ''} />
          </button>
        </div>
      </header>

      {/* Inline Space & Path Editor */}
      {spaceEditing && (
        <form
          onSubmit={saveSpaceEdit}
          data-testid="external-space-editor"
          className="flex flex-wrap items-center gap-2 border-b border-[var(--dcc-divider)] bg-[var(--dcc-sidebar)] px-5 py-2.5 text-[12px]"
        >
          <span className="text-[11.5px] font-medium text-[var(--dcc-secondary)]">空间设置</span>
          <input
            value={spaceNameInput}
            onChange={(e) => setSpaceNameInput(e.target.value)}
            placeholder="空间名称（如 cuemesh）"
            className="h-[28px] w-[150px] rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2 text-[12px] text-[var(--dcc-text)]"
          />
          <input
            value={spaceDirInput}
            onChange={(e) => setSpaceDirInput(e.target.value)}
            placeholder="本地项目路径（留空则为纯对话）"
            className="h-[28px] min-w-[240px] flex-1 rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2 font-mono-tabular text-[11.5px] text-[var(--dcc-text)]"
          />
          <button
            type="button"
            onClick={() => void browseFolder()}
            className="inline-flex h-[28px] items-center gap-1 rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 text-[11.5px] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
          >
            <FolderOpen size={12} />
            <span>浏览</span>
          </button>
          <button
            type="submit"
            className="h-[28px] rounded-[7px] bg-[var(--dcc-ink-btn)] px-3 text-[11.5px] font-medium text-[var(--dcc-ink-btn-fg)]"
          >
            保存
          </button>
          <button
            type="button"
            onClick={() => setSpaceEditing(false)}
            className="grid h-7 w-7 place-items-center rounded-[7px] text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]"
          >
            <X size={13} />
          </button>
        </form>
      )}

      {/* Conversation History Stream */}
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-6 sm:px-10">
        <div className="mx-auto max-w-[760px] space-y-5">
          {detailLoading && activeMessages.length === 0 ? (
            <div className="flex items-center justify-center gap-2 py-16 text-[13px] text-[var(--dcc-muted)]">
              <Loader2 size={15} className="animate-spin" />
              <span>正在同步对话记录…</span>
            </div>
          ) : (
            <>
              {activeMessages.map((msg) => (
                <div
                  key={msg.id}
                  data-testid={`ext-msg-${msg.role}`}
                  className={msg.role === 'user' ? 'flex justify-end' : 'space-y-1'}
                >
                  {msg.role === 'user' ? (
                    <div className="max-w-[82%] rounded-[15px] border border-[var(--dcc-card-border)] bg-[var(--dcc-user)] px-4 py-2.5 text-[13px] leading-[1.6] text-[var(--dcc-text)] whitespace-pre-wrap">
                      {msg.text}
                    </div>
                  ) : (
                    <div className="space-y-1.5">
                      <div className="flex items-center gap-2 text-[11px] text-[var(--dcc-muted)]">
                        <ExternalSourceIcon source={activeSession.source} size={14} showTooltip />
                        {msg.model && <span className="font-mono-tabular">{msg.model}</span>}
                      </div>
                      <div className="text-[13.5px] leading-[1.7] text-[var(--dcc-secondary)] [&_code]:rounded [&_code]:bg-[var(--dcc-code-pill)] [&_code]:px-1.5 [&_code]:py-[1px] [&_code]:font-mono-tabular [&_code]:text-[11.5px] [&_code]:text-[var(--dcc-text)] [&_h1]:text-[16px] [&_h1]:font-semibold [&_h1]:text-[var(--dcc-text)] [&_h2]:mt-3 [&_h2]:text-[15px] [&_h2]:font-semibold [&_h2]:text-[var(--dcc-text)] [&_h3]:mt-2.5 [&_h3]:text-[13.5px] [&_h3]:font-semibold [&_h3]:text-[var(--dcc-text)] [&_li]:my-0.5 [&_pre]:overflow-x-auto [&_pre]:rounded-[10px] [&_pre]:border [&_pre]:border-[var(--dcc-divider)] [&_pre]:bg-[var(--dcc-code-block)] [&_pre]:p-3 [&_strong]:font-semibold [&_strong]:text-[var(--dcc-text)] [&_ul]:list-disc [&_ul]:pl-5">
                        <ReactMarkdown remarkPlugins={[remarkGfm]}>{msg.text}</ReactMarkdown>
                      </div>
                    </div>
                  )}
                </div>
              ))}

              {/* Seamless Local Continuation Turns */}
              {continuations.length > 0 && (
                <div className="space-y-4 border-t border-dashed border-[var(--dcc-divider)] pt-4">
                  <div className="flex items-center justify-center">
                    <span
                      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[10.5px] font-medium ${
                        continuations[continuations.length - 1]?.mode === 'resume'
                          ? 'border-[var(--dcc-pr-ready-border)] bg-[var(--dcc-pr-ready-bg)] text-[var(--dcc-pr-ready-fg)]'
                          : 'border-[var(--dcc-pr-merged-border)] bg-[var(--dcc-pr-merged-bg)] text-[var(--dcc-pr-merged-fg)]'
                      }`}
                    >
                      {continuations[continuations.length - 1]?.mode === 'resume' ? (
                        <>
                          <Repeat2 size={11} />
                          <span>原线续聊 · 双向同步</span>
                        </>
                      ) : (
                        <>
                          <GitFork size={11} />
                          <span>已跨端分叉（Fork 新分支）</span>
                        </>
                      )}
                    </span>
                  </div>
                  {continuations.map((c) => (
                    <div
                      key={c.id}
                      data-testid={`ext-continuation-${c.role}`}
                      className={c.role === 'user' ? 'flex justify-end' : 'space-y-1'}
                    >
                      {c.role === 'user' ? (
                        <div className="max-w-[82%] rounded-[15px] border border-[var(--dcc-card-border)] bg-[var(--dcc-user)] px-4 py-2.5 text-[13px] leading-[1.6] text-[var(--dcc-text)]">
                          {c.text}
                        </div>
                      ) : (
                        <div className="rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-4 py-3 text-[13px] leading-[1.65] text-[var(--dcc-secondary)] [&_code]:rounded [&_code]:bg-[var(--dcc-code-pill)] [&_code]:px-1 [&_code]:font-mono-tabular [&_strong]:text-[var(--dcc-text)]">
                          <ReactMarkdown remarkPlugins={[remarkGfm]}>{c.text}</ReactMarkdown>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
          <div ref={scrollEndRef} />
        </div>
      </div>

      {/* Dual-Semantic Auto Resume vs Fork Composer */}
      <div className="shrink-0 border-t border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] px-5 pb-4 pt-3 sm:px-9">
        <form
          onSubmit={(e) => void handleContinueSubmit(e)}
          className="mx-auto max-w-[760px] space-y-2"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-[11px]">
            {/* Icon-First Engine Switcher: auto-selects Resume vs Fork */}
            <div className="flex items-center gap-1.5">
              <div className="inline-flex items-center gap-0.5 rounded-[8px] border border-[var(--dcc-divider)] bg-[var(--dcc-card)] p-0.5">
                {TARGET_ENGINES.map((eng) => {
                  const active = targetBackend === eng.id;
                  return (
                    <button
                      key={eng.id}
                      type="button"
                      data-testid={`engine-pick-${eng.id}`}
                      onClick={() => setTargetBackend(eng.id)}
                      title={`使用 ${eng.label} 继续`}
                      className={`inline-flex h-[24px] items-center gap-1 rounded-[6px] px-1.5 transition-colors ${
                        active
                          ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                          : 'text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
                      }`}
                    >
                      <ExternalSourceIcon source={eng.id} size={13.5} />
                      {active && <span className="text-[10.5px]">{eng.label}</span>}
                    </button>
                  );
                })}
              </div>

              <span
                data-testid="continue-mode-badge"
                data-mode={continuePlan.mode}
                className={`inline-flex items-center gap-1 rounded-full border px-2 py-[2px] text-[10.5px] font-medium ${
                  isNativeResume
                    ? 'border-[var(--dcc-pr-ready-border)] bg-[var(--dcc-pr-ready-bg)] text-[var(--dcc-pr-ready-fg)]'
                    : 'border-[var(--dcc-pr-merged-border)] bg-[var(--dcc-pr-merged-bg)] text-[var(--dcc-pr-merged-fg)]'
                }`}
              >
                {isNativeResume ? <Repeat2 size={10.5} /> : <GitFork size={10.5} />}
                <span>{isNativeResume ? '原线续聊 · 双向同步' : '跨端分叉 (Fork)'}</span>
              </span>
            </div>

            {effectiveSpace.spaceName && (
              <button
                type="button"
                onClick={openSpaceEditor}
                className="inline-flex items-center gap-1 font-mono-tabular text-[10.5px] text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]"
              >
                <GitBranch size={10.5} />
                <span>{effectiveSpace.spaceName}</span>
                {effectiveSpace.gitBranch && <span>({effectiveSpace.gitBranch})</span>}
              </button>
            )}
          </div>

          <div className="flex items-end gap-2 rounded-[16px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] px-3.5 py-2.5">
            <textarea
              rows={2}
              value={replyDraft}
              onChange={(e) => setReplyDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void handleContinueSubmit(e);
                }
              }}
              data-testid="external-continue-input"
              placeholder={
                isNativeResume
                  ? `原线续聊（同步回 ${sourceDisplayName(activeSession.source)}）…`
                  : `分叉为新分支继续（不修改原 ${sourceDisplayName(activeSession.source)} 记录）…`
              }
              className="max-h-[120px] min-h-[38px] min-w-0 flex-1 resize-none bg-transparent text-[13px] leading-[1.5] text-[var(--dcc-text)] placeholder:text-[var(--dcc-muted)] focus:outline-none"
            />
            <button
              type="submit"
              data-testid="external-continue-send"
              disabled={!replyDraft.trim()}
              aria-label="继续对话"
              className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-[var(--dcc-ink-btn)] text-[var(--dcc-ink-btn-fg)] transition-opacity hover:opacity-90 disabled:opacity-35"
            >
              <ArrowUp size={15} />
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
