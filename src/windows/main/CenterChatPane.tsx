import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertCircle,
  BookOpen,
  Check,
  ChevronDown,
  ChevronUp,
  Compass,
  Copy,
  CornerUpLeft,
  PanelLeft,
  PanelRight,
  PanelRightOpen,
} from 'lucide-react';
import { AttachedFileCardList } from '../../components/AgUiWidgets';
import { ConversationModeSelect, ConversationProgress } from '../../components/chat/ConversationPresentation';
import { projectReply, publicFailure, publicRows } from '../../components/chat/conversationMode';
import {
  DCC_ECOSYSTEM_CATALOG,
  DCC_OFFICIAL_LOGO_MAP,
  DccBrandLogo,
  normalizeDccKey,
  resolveDccReferenceMeta,
} from '../../components/DccBrandLogo';
import {
  resolvePreviewableMediaUrl,
  RichMarkdown,
} from '../../components/RichMarkdown';
import { VoxyAvatar } from '../../components/VoxyMascot';
import {
  resolveAgentDisplayName,
  resolveCurrentSurfaceSource,
  stripLeadingMetadataBlocks,
  useWorkbenchStore,
} from '../../stores/useWorkbenchStore';
import type { ChatSkinId, ChatTurn } from '../../types/workbench';
import { HybridComposer } from './HybridComposer';

function formatSourceBadge(
  source?: string,
  currentSurface = 'desktop',
): { label: string; dccApp?: string } | null {
  if (!source) return null;
  const low = source.trim().toLowerCase();
  if (!low) return null;
  if (low === 'desktop') {
    return currentSurface !== 'desktop' ? { label: '桌面主控台同步' } : null;
  }
  if (low === 'feishu') return { label: '飞书同步' };
  if (low === 'dingtalk') return { label: '钉钉同步' };
  if (low === 'wecom') return { label: '企微同步' };
  if (low === 'schedule') return { label: '定时触发' };
  if (low === 'proactive') return { label: '主动巡检' };
  if (low === 'autonomy') return { label: '自主推进' };

  const dccKey = normalizeDccKey(low);
  const catalog = DCC_ECOSYSTEM_CATALOG.find((p) => p.id === dccKey);
  if (catalog || DCC_OFFICIAL_LOGO_MAP[dccKey]) {
    const shortName = catalog
      ? catalog.name.replace(/^(?:Autodesk|Adobe|SideFX|Foundry|Maxon)\s+/i, '')
      : dccKey.toUpperCase();
    return {
      label: dccKey === currentSurface ? `${shortName} 当前面板` : `${shortName} 面板同步`,
      dccApp: dccKey,
    };
  }
  return { label: source };
}

function resolveAssistantSurfaceClass(chatSkin: ChatSkinId): string {
  switch (chatSkin) {
    case 'codex-minimal':
      return 'border-0 bg-transparent px-1 py-1';
    case 'graphite-dcc':
      return 'rounded-[10px] border border-[var(--dcc-card-border)] border-l-2 border-l-[var(--dcc-border-strong)] bg-[var(--dcc-card)] px-4 py-3';
    case 'compact-td':
      return 'rounded-[11px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-3.5 py-2.5';
    case 'warm-editorial':
      return 'rounded-[16px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-4 py-3.5 sm:px-5';
    case 'antigravity-studio':
    default:
      return 'rounded-[16px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-4 py-3.5 sm:px-5 sm:py-4';
  }
}

function resolveUserBubbleClass(chatSkin: ChatSkinId): string {
  switch (chatSkin) {
    case 'codex-minimal':
      return 'border border-transparent bg-[var(--dcc-user)] px-4 py-2.5';
    case 'graphite-dcc':
      return 'border border-[var(--dcc-card-border)] bg-[var(--dcc-user)] px-3.5 py-2';
    case 'compact-td':
      return 'border border-[var(--dcc-card-border)] bg-[var(--dcc-user)] px-3 py-1.5';
    case 'warm-editorial':
    case 'antigravity-studio':
    default:
      return 'border border-[var(--dcc-card-border)] bg-[var(--dcc-user)] px-4 py-2.5';
  }
}

const TurnItem = memo(function TurnItem({
  turn,
  showTimestamp,
}: {
  turn: ChatTurn;
  showTimestamp: boolean;
}) {
  const { t } = useTranslation();
  const {
    chatSkin,
    conversationMode,
    instances,
    setComposerText,
    setQuotedSelection,
    openFileInRightPane,
    openMediaInRightPane,
    openBrowserTab,
    openReportTab,
    openDccSetupDrawer,
    captureBrowserImageToChat,
    setLightboxImageUrl,
    triggerDccDeepLink,
    sendPrompt,
    showToast,
  } = useWorkbenchStore();

  const [copiedKind, setCopiedKind] = useState<'reply' | 'user' | null>(null);

  const currentSurface = useMemo(() => resolveCurrentSurfaceSource(), []);
  const {text: reply, activity: cards} = useMemo(() => projectReply(turn.replyMarkdown), [turn.replyMarkdown]);
  const rows = useMemo(() => {
    const records = new Map(publicRows(turn.publicActivity).map(row => [row.key, row]));
    for (const card of cards) records.set(card.key, card);
    return [...records.values()].slice(-32).map(row => !turn.streaming && (row.status === 'pending' || row.status === 'running')
      ? {...row, status: 'unconfirmed' as const} : row);
  }, [turn.publicActivity, turn.streaming, cards]);
  const sourceBadge = formatSourceBadge(turn.source, currentSurface);
  const cleanUserText = useMemo(
    () => stripLeadingMetadataBlocks(turn.userText || ''),
    [turn.userText],
  );

  const copyText = async (text: string, kind: 'reply' | 'user') => {
    await navigator.clipboard.writeText(text).catch(() => undefined);
    setCopiedKind(kind);
    showToast(t('toast.copied'));
    window.setTimeout(() => setCopiedKind(null), 1400);
  };

  return (
    <article className={`group ${chatSkin === 'compact-td' ? 'space-y-2' : 'space-y-3'}`}>
      {showTimestamp && turn.timestamp && (
        <div className="py-1 text-center font-mono-tabular text-[11px] text-[var(--dcc-muted)] select-none">
          {turn.timestamp}
        </div>
      )}

      {/* 1. User Message Card (Skin-aware tail geometry + clean RichMarkdown + Antigravity side quick-actions) */}
      {cleanUserText && (
        <div className="group/user flex flex-col items-end gap-1.5">
          {sourceBadge && (
            <div className="inline-flex items-center gap-1.5 rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 py-0.5 font-mono-tabular text-[11px] font-medium text-[var(--dcc-secondary)]">
              {sourceBadge.dccApp && <DccBrandLogo dccApp={sourceBadge.dccApp} size={13.5} />}
              <span>{sourceBadge.label}</span>
            </div>
          )}

          {turn.quotedText && (
            <div className="flex max-w-[82%] items-center gap-1.5 rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 py-1 text-[11.5px] text-[var(--dcc-muted)]">
              <span>↳</span>
              <span className="truncate">{turn.quotedText}</span>
            </div>
          )}

          {(turn.imageRefs.length > 0 ||
            (turn.feedRefs && turn.feedRefs.length > 0) ||
            turn.dccRefs.length > 0 ||
            turn.fileRefs.length > 0 ||
            turn.skillChips.length > 0) && (
            <div className="flex max-w-[86%] flex-wrap justify-end gap-1.5">
              {(turn.feedRefs ?? []).map((feed) => (
                <button
                  key={feed.id}
                  type="button"
                  onClick={() => {
                    if (feed.linkUrl) {
                      openBrowserTab(feed.linkUrl, feed.title.slice(0, 28));
                    }
                  }}
                  title={`${feed.title}\n点击在右侧内置容器中打开原文`}
                  className="inline-flex max-w-[320px] items-center gap-1.5 rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 py-1 text-[11.5px] text-[var(--dcc-text)] transition-colors hover:border-[var(--dcc-border-strong)]"
                >
                  <Compass size={12} className="shrink-0 text-[var(--dcc-link)]" />
                  <span className="shrink-0 rounded bg-[var(--dcc-hover)] px-1.5 py-0.5 font-mono-tabular text-[10px] text-[var(--dcc-secondary)]">
                    {feed.topicTag || '动态引用'}
                  </span>
                  <span className="truncate font-medium">{feed.title}</span>
                </button>
              ))}
              {turn.dccRefs.map((dccLabel) => {
                const meta = resolveDccReferenceMeta(dccLabel, instances);
                return (
                  <button
                    key={dccLabel}
                    type="button"
                    onClick={() => void openDccSetupDrawer(meta.dccId)}
                    title={
                      meta.online
                        ? `${meta.displayName} 在线 · 点击查看实例与网关状态`
                        : `${meta.displayName} · 点击打开官方 dccmcp 安装与接入配置`
                    }
                    className="inline-flex items-center gap-1.5 rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 py-0.5 text-[11.5px] font-medium text-[var(--dcc-text)] transition-colors hover:border-[var(--dcc-border-strong)]"
                  >
                    <DccBrandLogo dccApp={normalizeDccKey(meta.dccId)} size={12.5} />
                    <span>@{meta.displayName}</span>
                  </button>
                );
              })}
              {turn.imageRefs.map((img) => (
                <button
                  key={img.id}
                  type="button"
                  onClick={() => openMediaInRightPane(img.dataUrl, img.name, 'image')}
                  className="h-[56px] w-[56px] overflow-hidden rounded-[10px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)]"
                  title={`${img.name}（点击在右侧容器查看）`}
                >
                  <img src={img.dataUrl} alt={img.name} className="h-full w-full object-cover" />
                </button>
              ))}
              {turn.skillChips.map((sk) => (
                <span
                  key={sk}
                  className="rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 py-0.5 font-mono-tabular text-[11px] text-[var(--dcc-secondary)]"
                >
                  ${sk}
                </span>
              ))}
            </div>
          )}

          {turn.fileRefs.length > 0 && (
            <AttachedFileCardList
              files={turn.fileRefs}
              alignRight
              onOpenFile={(fp, name) => void openFileInRightPane(fp, name)}
            />
          )}

          <div className="flex max-w-[92%] items-center justify-end gap-1.5 sm:max-w-[84%]">
            <div className="hidden shrink-0 items-center gap-0.5 text-[var(--dcc-muted)] opacity-0 transition-opacity group-hover/user:opacity-100 sm:flex">
              <button
                type="button"
                onClick={() => void copyText(cleanUserText, 'user')}
                title={t('chat.copyReply')}
                className="grid h-6 w-6 place-items-center rounded-md hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
              >
                {copiedKind === 'user' ? <Check size={11.5} /> : <Copy size={11.5} />}
              </button>
              <button
                type="button"
                onClick={() => setQuotedSelection(cleanUserText.slice(0, 140))}
                title={t('chat.quoteReply')}
                className="grid h-6 w-6 place-items-center rounded-md hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
              >
                <CornerUpLeft size={11.5} />
              </button>
            </div>

            <div
              style={{ borderRadius: 'var(--dcc-user-radius, 16px)' }}
              className={`min-w-0 ${resolveUserBubbleClass(chatSkin)}`}
            >
              <RichMarkdown
                content={cleanUserText}
                variant="user"
                onOpenFile={(fp) => void openFileInRightPane(fp)}
                onOpenWebLink={(url, label) => {
                  const media = resolvePreviewableMediaUrl(url);
                  if (media) {
                    openMediaInRightPane(media.url, label || url.split('/').pop(), media.kind);
                    return;
                  }
                  openBrowserTab(url, (label || url).replace(/^https?:\/\//i, '').slice(0, 32));
                }}
                onDccDeepLink={(uri) => void triggerDccDeepLink(uri)}
              />
            </div>
          </div>
        </div>
      )}

      {/* Both modes render the same answer and action bar; only public progress changes. */}
      <div className="space-y-1.5">
        <ConversationProgress mode={conversationMode} active={turn.streaming} hasAnswer={Boolean(reply.trim())} rows={rows} />

        {(Boolean(reply) || Boolean(turn.errorText)) && (
          <div className={`min-w-0 ${resolveAssistantSurfaceClass(chatSkin)}`}>
            {reply && (
              <RichMarkdown
                content={reply}
                onOpenFile={async (filePath) => {
                  const media = resolvePreviewableMediaUrl(filePath);
                  if (media) {
                    openMediaInRightPane(
                      media.url,
                      filePath.split(/[/\\]/).pop() || 'Media',
                      media.kind,
                    );
                    return;
                  }
                  const prevToast = useWorkbenchStore.getState().toastMessage;
                  await openFileInRightPane(filePath);
                  const afterToast = useWorkbenchStore.getState().toastMessage;
                  if (
                    afterToast &&
                    afterToast !== prevToast &&
                    /HTTP 404/i.test(afterToast) &&
                    !/[/\\:]/.test(filePath)
                  ) {
                    const combined = `${turn.userText}\n${reply}`;
                    const ghMatch =
                      combined.match(/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)/i) ||
                      combined.match(/\b([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\b/);
                    if (ghMatch?.[1] && !ghMatch[1].startsWith('P:')) {
                      openBrowserTab(
                        `https://github.com/${ghMatch[1]}/search?q=${encodeURIComponent(filePath)}`,
                        `${ghMatch[1]} · ${filePath}`,
                      );
                    }
                  }
                }}
                onOpenWebLink={(url, label) => {
                  const media = resolvePreviewableMediaUrl(url);
                  if (media) {
                    openMediaInRightPane(media.url, label || url.split('/').pop(), media.kind);
                    return;
                  }
                  const title = (label || url)
                    .replace(/^https?:\/\//i, '')
                    .slice(0, 32);
                  openBrowserTab(url, title);
                }}
                onDccDeepLink={(uri) => void triggerDccDeepLink(uri)}
                onZoomImage={(url) => setLightboxImageUrl(url)}
                onPinImageToBrowser={(url, title) => {
                  const media = resolvePreviewableMediaUrl(url);
                  openMediaInRightPane(url, title, media?.kind || 'image');
                }}
                onQuoteImageToChat={(url, label) => void captureBrowserImageToChat(url, label)}
                onSelectAgUiChoice={(choiceText, mode) => {
                  if (mode === 'send') {
                    void sendPrompt(choiceText);
                  } else {
                    setComposerText(choiceText);
                    showToast('已将选项填入对话框，可补充说明后发送');
                  }
                }}
              />
            )}

            {turn.errorText && (
              <div role="alert" className="mt-2 flex items-start gap-2 rounded-[10px] border border-[#ef4444]/30 bg-[#ef4444]/10 px-3 py-2 text-[12.5px] text-[#ef4444]">
                <AlertCircle size={14} className="mt-0.5 shrink-0" />
                <span>{t(`conversation.${publicFailure(turn.errorText)}`)}</span>
              </div>
            )}
          </div>
        )}

        {/* Quiet Action Bar */}
        {!turn.streaming && reply && (
          <div className="flex items-center gap-1 px-1 text-[11.5px] text-[var(--dcc-muted)] opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
            <button
              type="button"
              onClick={() => void copyText(reply, 'reply')}
              className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
            >
              {copiedKind === 'reply' ? <Check size={11.5} /> : <Copy size={11.5} />}
              <span>{copiedKind === 'reply' ? t('chat.copied') : t('chat.copyReply')}</span>
            </button>

            <button
              type="button"
              onClick={() =>
                setQuotedSelection((reply || turn.userText).slice(0, 140))
              }
              className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
            >
              <CornerUpLeft size={11.5} />
              <span>{t('chat.quoteReply')}</span>
            </button>

            {reply.length > 120 && (
              <button
                type="button"
                onClick={() => {
                  const headingMatch = reply.match(/^#+\s+(.+)$/m);
                  const reportTitle =
                    headingMatch?.[1]?.trim() ||
                    turn.userText.slice(0, 26) ||
                    '分析报告';
                  openReportTab(reportTitle, reply);
                }}
                className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
              >
                <PanelRightOpen size={11.5} />
                <span>在右侧容器展开</span>
              </button>
            )}
          </div>
        )}
      </div>
    </article>
  );
});

export function CenterChatPane({navigation = 'desktop'}: {navigation?: 'desktop' | 'mobile' | 'dock'} = {}) {
  const {t} = useTranslation();
  const {
    skin,
    chatSkin,
    conversationMode,
    setConversationMode,
    threads,
    activeThreadId,
    instances,
    sidebarCollapsed,
    rightPaneCollapsed,
    runtimeConfig,
    personalMemory,
    cuemeshAgents,
    leadAgentId,
    agentProfileOpen,
    personalHasMore,
    personalEpisodes,
    personalMemoryGauge,
    toggleSidebar,
    toggleRightPane,
    setAgentProfileOpen,
    sendPrompt,
    syncPersonalTimeline,
    loadOlderPersonalTurns,
  } = useWorkbenchStore();

  const scrollRef = useRef<HTMLDivElement | null>(null);

  const activeThread =
    threads.find((th) => th.id === activeThreadId) ??
    threads.find((th) => th.id === 'personal_voxy-lead') ??
    null;
  const turns = activeThread?.turns ?? [];
  const isAgentActive = Boolean(activeThread?.running || turns.some(turn => turn.streaming));
  const agentDisplayName = resolveAgentDisplayName({
    runtimeConfig,
    personalMemory,
    cuemeshAgents,
    leadAgentId,
  });

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void syncPersonalTimeline();
    }, 2500);
    return () => window.clearInterval(timer);
  }, [syncPersonalTimeline]);

  const lastTurnReplyLen = turns[turns.length - 1]?.replyMarkdown.length ?? 0;
  useEffect(() => {
    const el = scrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [turns.length, lastTurnReplyLen]);

  const starters = useMemo(
    () => [
      {
        title: '快速巡检当前在线 DCC 场景',
        desc: '单次并发采集网关内所有在线 DCC 场景状态，以表格呈现并附带 dcc:// 模型定位链接。',
        prompt: '帮我看看当前场景',
      },
      {
        title: '写入跨桌面端与 DCC 互通记忆',
        desc: '记录项目单位、命名或导出规范，在 Maya / Houdini 面板与桌面端自动同步。',
        prompt:
          '记住：当前项目资产统一使用厘米单位，Maya 烘焙动画默认导出至 P:/tmp/dcc_buddy_e2e 并保留 1-48 帧关键帧。',
      },
      {
        title: '在右侧内置容器对照阅读仓库或文档',
        desc: '输出带链接的技术摘要，左键点击即可在右侧内置容器中直接阅读，右键可在外部浏览器打开。',
        prompt:
          '请简要列出 dcc-mcp-core (https://github.com/loonghao/dcc-mcp-core) 与 qtpy-mcp (https://pypi.org/project/qtpy-mcp/) 的核心定位对比表格，方便我点击链接在右侧对比查看。',
      },
    ],
    [],
  );

  return (
    <main className="flex min-w-0 flex-1 flex-col overflow-hidden bg-[var(--dcc-canvas)]">
      <header className="flex min-h-[52px] shrink-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 border-b border-[var(--dcc-divider)] px-3 py-1.5 sm:min-h-[64px] sm:px-4">
        {navigation === 'desktop' && sidebarCollapsed && (
          <button type="button" onClick={toggleSidebar} aria-controls="workbench-workstation" aria-label={t('conversation.openStation')} aria-expanded={false}
            className="inline-flex h-8 items-center gap-1.5 rounded-[8px] px-2 text-[12px] text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)]">
            <PanelLeft size={14} aria-hidden="true"/><span className="hidden sm:inline">{t('conversation.station')}</span>
            {instances.length > 0 && <span className="font-mono-tabular">{instances.length}</span>}
          </button>
        )}
        {navigation !== 'mobile' && (
          <button type="button" onClick={() => setAgentProfileOpen(!agentProfileOpen)} aria-expanded={agentProfileOpen}
            aria-label={t('conversation.profile',{name:agentDisplayName})}
            className="inline-flex min-w-0 items-center gap-2 rounded-full px-2 py-1 text-[12.5px] font-semibold hover:bg-[var(--dcc-hover)]">
            <VoxyAvatar skin={skin} size={30} animated={isAgentActive} active={isAgentActive} />
            <span className="truncate">{agentDisplayName}</span><ChevronDown size={11} aria-hidden="true"/>
          </button>
        )}
        <div className="ml-auto flex items-center gap-1.5">
          {personalMemoryGauge && <span className="hidden items-center gap-1 font-mono-tabular text-[11px] text-[var(--dcc-muted)] sm:inline-flex"
            title={t('conversation.memoryUsage')}><BookOpen size={12} aria-hidden="true"/>{personalMemoryGauge.lines}/200</span>}
          <ConversationModeSelect mode={conversationMode} onChange={setConversationMode}/>
          {navigation === 'desktop' && rightPaneCollapsed && <button type="button" onClick={toggleRightPane} aria-controls="workbench-right-pane" aria-expanded={false}
            aria-label={t('conversation.openContainer')} className="grid h-8 w-8 place-items-center rounded-[8px] text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)]">
            <PanelRight size={14} aria-hidden="true"/>
          </button>}
        </div>
      </header>

      {/* Single Infinite Personal Conversation Stream (Fluid Responsive Widths + ZERO Horizontal Scrollbar!) */}
      <div
        ref={scrollRef}
        className="flex-1 overflow-y-auto overflow-x-hidden px-3 py-4 sm:px-5 sm:py-5 lg:px-7"
      >
        <div
          className={`mx-auto w-full max-w-[min(880px,97%)] xl:max-w-[940px] 2xl:max-w-[1000px] ${
            chatSkin === 'compact-td' ? 'space-y-3.5' : 'space-y-5'
          }`}
        >
          {(personalHasMore || personalEpisodes.length > 0) && (
            <div className="flex flex-col items-center gap-2 pb-1">
              {personalHasMore && (
                <button
                  type="button"
                  onClick={() => void loadOlderPersonalTurns()}
                  className="inline-flex items-center gap-1.5 rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-3.5 py-1 text-[11.5px] text-[var(--dcc-secondary)] transition-colors hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
                >
                  <ChevronUp size={13} />
                  <span>加载更早历史消息</span>
                </button>
              )}

              {personalEpisodes.length > 0 && (
                <div className="w-full rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-pane)] px-3.5 py-2 text-[11.5px] text-[var(--dcc-muted)]">
                  <span className="font-medium text-[var(--dcc-secondary)]">
                    近期自动归档摘要：
                  </span>
                  <span>{personalEpisodes[personalEpisodes.length - 1]?.summary}</span>
                </div>
              )}
            </div>
          )}

          {turns.length === 0 && (
            <div className="flex flex-col items-center justify-center pt-10 pb-6 text-center">
              <div className="mb-3 grid h-[52px] w-[52px] place-items-center rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)]">
                <VoxyAvatar skin={skin} size={32} />
              </div>
              <h1 className="text-[19px] font-semibold tracking-[-0.02em] text-[var(--dcc-text)]">
                你好，我是 {agentDisplayName}
              </h1>
              <p className="mt-1.5 max-w-[460px] text-[13.5px] leading-[1.6] text-[var(--dcc-secondary)]">
                你的跨端个人 AI 助手。由 DCC-MCP 网关动态识别本机与局域网的 40+ 款创作软件，点击消息中的链接或报告将优先在右侧内置容器中对照展示。
              </p>

              <div className="mt-6 grid w-full max-w-[660px] gap-2.5 sm:grid-cols-3">
                {starters.map((item) => (
                  <button
                    key={item.title}
                    type="button"
                    onClick={() => void sendPrompt(item.prompt)}
                    className="flex flex-col justify-between rounded-[13px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] p-3.5 text-left transition-colors hover:border-[var(--dcc-border-strong)] hover:bg-[var(--dcc-hover)]"
                  >
                    <div className="text-[13px] font-semibold text-[var(--dcc-text)]">
                      {item.title}
                    </div>
                    <div className="mt-1.5 text-[11.5px] leading-[1.52] text-[var(--dcc-muted)]">
                      {item.desc}
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {turns.map((turn, idx) => {
            const prevTs = idx > 0 ? turns[idx - 1]?.timestamp : '';
            const showTimestamp = idx === 0 || (Boolean(turn.timestamp) && turn.timestamp !== prevTs);
            return <TurnItem key={turn.id} turn={turn} showTimestamp={showTimestamp} />;
          })}
        </div>
      </div>

      {/* Bottom Calm Composer */}
      <HybridComposer />
    </main>
  );
}
