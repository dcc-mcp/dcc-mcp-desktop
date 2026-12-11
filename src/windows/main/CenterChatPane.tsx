import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertCircle,
  ArrowLeft,
  BookOpen,
  Check,
  ChevronDown,
  ChevronUp,
  CircleDot,
  Compass,
  Copy,
  CornerUpLeft,
  GitFork,
  Link2,
  MoreHorizontal,
  PanelLeft,
  PanelRight,
  PanelRightOpen,
  Pin,
  PinOff,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  Terminal,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { playUiSound } from '../../lib/uiSounds';
import { AttachedFileCardList } from '../../components/AgUiWidgets';
import { BotGeometricAvatar } from '../../components/BotGeometricAvatar';
import { ActivityTraceDisclosure } from '../../components/chat/ActivityTraceDisclosure';
import { InlineApprovalCard } from '../../components/chat/InlineApprovalCard';
import type { CueMeshPendingApproval } from '../../api/cuemeshClient';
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
import { AgentPresenceStatus } from '@auroraview/agent-ui';
import {
  resolveMuseMicroStatus,
  resolveMusePresencePhase,
  VoxyAvatar,
} from '../../components/VoxyMascot';
import {
  resolveBotEmblemStyle,
  resolveEffectiveLayoutConfig,
  resolvePersonalSessionId,
} from '../../config/workspaceModes';
import {
  resolveAgentDisplayName,
  resolveCurrentSurfaceSource,
  stripLeadingMetadataBlocks,
  useWorkbenchStore,
} from '../../stores/useWorkbenchStore';
import type { ChatSkinId, ChatTurn } from '../../types/workbench';
import { HybridComposer } from './HybridComposer';
import { isProactiveTurn } from '../../lib/autonomy';
import { classifyTurnFailure } from '../../lib/threadLifecycle';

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
    case 'muse-calm':
      return 'border-0 bg-transparent px-1 py-1.5';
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
    case 'muse-calm':
      return 'border border-[var(--dcc-card-border)] bg-[var(--dcc-user)] px-4 py-2.5';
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
    reasoningDisplayMode,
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
    retryFailedTurn,
    startFreshSession,
    showToast,
  } = useWorkbenchStore();

  const [copiedKind, setCopiedKind] = useState<'reply' | 'thought' | 'user' | null>(null);
  const classifiedFailure = useMemo(
    () => (turn.errorText ? classifyTurnFailure(turn.errorText) : null),
    [turn.errorText],
  );

  const currentSurface = useMemo(() => resolveCurrentSurfaceSource(), []);
  const sourceBadge = formatSourceBadge(turn.source, currentSurface);
  const cleanUserText = useMemo(
    () => stripLeadingMetadataBlocks(turn.userText || ''),
    [turn.userText],
  );

  const [speakingReply, setSpeakingReply] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);

  const toggleReadAloud = (rawText: string) => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      showToast('Read aloud is unavailable in this runtime');
      return;
    }
    if (speakingReply) {
      window.speechSynthesis.cancel();
      setSpeakingReply(false);
      playUiSound('speaker-off');
      return;
    }
    const clean = rawText
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/[#>*_`[\]()]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!clean) return;
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(clean.slice(0, 2400));
    utter.lang = /[\u4e00-\u9fff]/.test(clean) ? 'zh-CN' : 'en-US';
    utter.onend = () => setSpeakingReply(false);
    utter.onerror = () => setSpeakingReply(false);
    playUiSound('speaker-on');
    setSpeakingReply(true);
    window.speechSynthesis.speak(utter);
  };

  const copyText = async (text: string, kind: 'reply' | 'thought' | 'user') => {
    await navigator.clipboard.writeText(text).catch(() => undefined);
    setCopiedKind(kind);
    showToast(t('toast.copied'));
    window.setTimeout(() => setCopiedKind(null), 1400);
  };

  if (turn.kind === 'fresh-start') {
    return (
      <div
        role="separator"
        data-testid="fresh-start-divider"
        className="flex items-center gap-3 py-2 text-[11px] text-[var(--dcc-muted)] select-none"
      >
        <span className="h-[1px] flex-1 bg-[var(--dcc-divider)]" />
        <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 py-0.5 text-[10.5px] text-[var(--dcc-secondary)]">
          <RotateCcw size={11} className="shrink-0" />
          <span>{t('chat.startFreshDivider', 'Fresh context · earlier messages stay visible above')}</span>
        </span>
        <span className="h-[1px] flex-1 bg-[var(--dcc-divider)]" />
      </div>
    );
  }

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

          {reasoningDisplayMode === 'hidden' && (
            <div role="status" aria-live="polite" className="min-h-0">
              {(turn.streaming || Boolean(turn.replyMarkdown) || Boolean(turn.errorText)) && (
                <div
                  data-testid="chat-read-receipt"
                  className="pr-1 text-[10.5px] leading-none text-[var(--dcc-muted)] select-none"
                >
                  {t('chat.readReceipt', '已读')}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* 2. Assistant Turn — IM Typing Bubble (`hidden`) or Collapsible Activity Trace (`minimal`/`steps_only`/`expanded`) */}
      <div className="space-y-1.5">
        {reasoningDisplayMode === 'hidden' ? (
          turn.streaming && !turn.replyMarkdown && !turn.errorText ? (
            <div
              role="status"
              aria-live="polite"
              aria-label={t('chat.typingLabel', '对方正在输入…')}
              data-testid="muse-typing-indicator"
              className="inline-flex items-center gap-1.5 rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-3.5 py-2.5 select-none"
            >
              <span className="h-[6px] w-[6px] animate-pulse rounded-full bg-[var(--dcc-muted)]" />
              <span
                className="h-[6px] w-[6px] animate-pulse rounded-full bg-[var(--dcc-muted)]"
                style={{ animationDelay: '180ms' }}
              />
              <span
                className="h-[6px] w-[6px] animate-pulse rounded-full bg-[var(--dcc-muted)]"
                style={{ animationDelay: '360ms' }}
              />
            </div>
          ) : !turn.streaming &&
            !turn.replyMarkdown &&
            !turn.errorText &&
            turn.steps.some((st) => st.status === 'failed') ? (
            <div
              role="status"
              aria-live="polite"
              data-testid="muse-failed-indicator"
              className="inline-flex items-center gap-1.5 rounded-lg border border-red-500/25 bg-red-500/10 px-2.5 py-1.5 text-[11.5px] text-red-400"
            >
              <span>{t('chat.runFailedCompact', '执行失败，请重试')}</span>
            </div>
          ) : null
        ) : (
          <ActivityTraceDisclosure
            thoughtText={turn.thoughtText}
            thoughtDurationSec={turn.thoughtDurationSec}
            steps={turn.steps}
            streaming={turn.streaming}
            hasReplyText={Boolean(turn.replyMarkdown)}
            displayMode={reasoningDisplayMode}
            onOpenFile={(fp, name) => void openFileInRightPane(fp, name)}
            onOpenWebLink={(url, label) => openBrowserTab(url, label)}
          />
        )}

        {(Boolean(turn.replyMarkdown) || Boolean(turn.errorText)) && (
          <div className={`min-w-0 ${resolveAssistantSurfaceClass(chatSkin)}`}>
            {turn.replyMarkdown && (
              <RichMarkdown
                content={turn.replyMarkdown}
                streaming={turn.streaming}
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
                    const combined = `${turn.userText}\n${turn.replyMarkdown}`;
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

            {turn.errorText && classifiedFailure && (
              <div
                data-testid="failed-turn-recovery-card"
                role="alert"
                className="mt-2 rounded-[11px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-pane)] px-3.5 py-2.5 text-[12.5px] text-[var(--dcc-text)]"
              >
                <div className="flex items-start gap-2.5">
                  <AlertCircle size={15} className="mt-0.5 shrink-0 text-[#ef4444]" />
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="font-medium leading-snug text-[var(--dcc-text)]">
                      {t(classifiedFailure.titleKey, classifiedFailure.defaultTitle)}
                    </div>
                    <div className="text-[11.5px] leading-relaxed text-[var(--dcc-secondary)]">
                      {t(classifiedFailure.hintKey, classifiedFailure.defaultHint)}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 pt-1">
                      {classifiedFailure.canRetry && (
                        <button
                          type="button"
                          onClick={() => void retryFailedTurn(turn.id)}
                          className="inline-flex h-[26px] shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-[var(--dcc-ink-btn)] px-2.5 text-[11.5px] font-medium text-[var(--dcc-ink-btn-fg)] transition-opacity hover:opacity-90"
                        >
                          <RotateCcw size={11.5} className="shrink-0" />
                          <span>{t('chat.failure.retryBtn', 'Retry')}</span>
                        </button>
                      )}
                      {classifiedFailure.suggestFreshStart && (
                        <button
                          type="button"
                          onClick={() => void startFreshSession()}
                          className="inline-flex h-[26px] shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 text-[11.5px] text-[var(--dcc-secondary)] transition-colors hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
                        >
                          <span>{t('chat.startFreshBtn', 'Start Fresh')}</span>
                        </button>
                      )}
                    </div>
                    {classifiedFailure.rawDetail && (
                      <details className="pt-1 text-[11px] text-[var(--dcc-muted)]">
                        <summary className="cursor-pointer select-none hover:text-[var(--dcc-secondary)]">
                          {t('chat.failure.detailsToggle', 'Technical details')}
                        </summary>
                        <pre className="mt-1 max-h-[120px] overflow-auto whitespace-pre-wrap break-all rounded-[7px] border border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] px-2 py-1.5 font-mono-tabular text-[10.5px] text-[var(--dcc-secondary)]">
                          {classifiedFailure.rawDetail}
                        </pre>
                      </details>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Quiet Action Bar: Copy · Read Aloud · Overflow (Fork to New Chat / Quote / Expand) · Timestamp */}
        {!turn.streaming && (turn.replyMarkdown || turn.errorText) && (
          <div className="relative flex items-center gap-1 px-1 text-[11.5px] text-[var(--dcc-muted)] opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
            <button
              type="button"
              onClick={() => void copyText(turn.replyMarkdown, 'reply')}
              title={copiedKind === 'reply' ? t('chat.copied') : t('chat.copyReply')}
              className="inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-md px-2 hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
            >
              {copiedKind === 'reply' ? <Check size={12.5} /> : <Copy size={12.5} />}
              <span className="hidden sm:inline">
                {copiedKind === 'reply' ? t('chat.copied') : t('chat.copyReply')}
              </span>
            </button>

            {turn.replyMarkdown && (
              <button
                type="button"
                onClick={() => toggleReadAloud(turn.replyMarkdown)}
                aria-pressed={speakingReply}
                title={speakingReply ? '停止朗读' : '朗读回复'}
                className={`inline-flex h-7 w-7 items-center justify-center rounded-md transition-colors ${
                  speakingReply
                    ? 'bg-[var(--dcc-active)] text-[var(--dcc-text)]'
                    : 'hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
                }`}
              >
                {speakingReply ? <VolumeX size={13} /> : <Volume2 size={13} />}
              </button>
            )}

            <div className="relative">
              <button
                type="button"
                onClick={() => setMoreMenuOpen((v) => !v)}
                aria-expanded={moreMenuOpen}
                title="更多操作（分支到新聊天 / 引用）"
                className={`inline-flex h-7 w-7 items-center justify-center rounded-md transition-colors ${
                  moreMenuOpen
                    ? 'bg-[var(--dcc-active)] text-[var(--dcc-text)]'
                    : 'hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
                }`}
              >
                <MoreHorizontal size={13.5} />
              </button>

              {moreMenuOpen && (
                <div
                  className="absolute bottom-[32px] left-0 z-30 min-w-[168px] rounded-[12px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-popover)] p-1 text-[12px] text-[var(--dcc-text)]"
                  style={{ boxShadow: 'var(--dcc-shadow-pop)' }}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      void useWorkbenchStore.getState().forkTurnToThread(turn.id);
                    }}
                    className="flex w-full items-center gap-2 whitespace-nowrap rounded-[8px] px-2.5 py-1.5 text-left transition-colors hover:bg-[var(--dcc-hover)]"
                  >
                    <GitFork size={13} className="shrink-0 text-[var(--dcc-secondary)]" />
                    <span>分支到新聊天</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      setQuotedSelection((turn.replyMarkdown || turn.userText).slice(0, 140));
                    }}
                    className="flex w-full items-center gap-2 whitespace-nowrap rounded-[8px] px-2.5 py-1.5 text-left transition-colors hover:bg-[var(--dcc-hover)]"
                  >
                    <CornerUpLeft size={13} className="shrink-0 text-[var(--dcc-secondary)]" />
                    <span>{t('chat.quoteReply')}</span>
                  </button>
                  {turn.replyMarkdown.length > 120 && (
                    <button
                      type="button"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        const headingMatch = turn.replyMarkdown.match(/^#+\s+(.+)$/m);
                        const reportTitle =
                          headingMatch?.[1]?.trim() ||
                          turn.userText.slice(0, 26) ||
                          '分析报告';
                        openReportTab(reportTitle, turn.replyMarkdown);
                      }}
                      className="flex w-full items-center gap-2 whitespace-nowrap rounded-[8px] px-2.5 py-1.5 text-left transition-colors hover:bg-[var(--dcc-hover)]"
                    >
                      <PanelRightOpen size={13} className="shrink-0 text-[var(--dcc-secondary)]" />
                      <span>在右侧容器展开</span>
                    </button>
                  )}
                </div>
              )}
            </div>

            {turn.timestamp && (
              <span className="ml-1 font-mono-tabular text-[11px] text-[var(--dcc-muted)]">
                {turn.timestamp}
              </span>
            )}
          </div>
        )}
      </div>
    </article>
  );
});

export function CenterChatPane() {
  const { t } = useTranslation();
  const {
    workspaceMode,
    layoutOverrides,
    skin,
    chatSkin,
    oraPhase,
    threads,
    activeThreadId,
    instances,
    sidebarCollapsed,
    rightPaneCollapsed,
    runtimeConfig,
    personalMemory,
    cuemeshAgents,
    leadAgentId,
    activeAgentId,
    agentProfileOpen,
    personalHasMore,
    personalEpisodes,
    personalMemoryGauge,
    activeLanes,
    toggleSidebar,
    toggleRightPane,
    setRailView,
    setBotDrawerAgentId,
    setAgentProfileOpen,
    setGoalsPanelOpen,
    selectThread,
    createNewThread,
    togglePinThread,
    openArtifactTab,
    sendPrompt,
    startFreshSession,
    syncPersonalTimeline,
    loadOlderPersonalTurns,
    pendingApprovalsBySession,
    resolvingApprovalIds,
    refreshSessionApprovals,
    upsertPendingApproval,
    removePendingApproval,
    resolvePendingApproval,
  } = useWorkbenchStore();

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const effectiveLayout = useMemo(
    () => resolveEffectiveLayoutConfig(workspaceMode, layoutOverrides),
    [workspaceMode, layoutOverrides],
  );

  const personalSessionId = useMemo(
    () => resolvePersonalSessionId(threads, leadAgentId),
    [threads, leadAgentId],
  );
  const activeThread =
    threads.find((th) => th.id === activeThreadId) ??
    threads.find((th) => th.id === personalSessionId) ??
    null;
  const isSideChat = Boolean(activeThread && activeThread.id !== personalSessionId);
  const activeAgentObj = useMemo(
    () => cuemeshAgents.find((a) => a.id === activeAgentId) ?? null,
    [cuemeshAgents, activeAgentId],
  );
  const isSpecialistActive = Boolean(activeAgentObj && activeAgentObj.id !== leadAgentId);
  const turns = useMemo(
    () => (activeThread?.turns ?? []).filter((turn) => !isProactiveTurn(turn)),
    [activeThread?.turns],
  );
  const activeSessionId = activeThread?.cuemeshSessionId ?? '';
  const pendingApprovals = useMemo(
    () => (activeSessionId ? (pendingApprovalsBySession[activeSessionId] ?? []) : []),
    [activeSessionId, pendingApprovalsBySession],
  );
  const latestTurn = turns.length > 0 ? turns[turns.length - 1] ?? null : null;
  const isAgentActive = Boolean(
    activeThread?.running || latestTurn?.streaming || oraPhase !== 'idle' || activeLanes.length > 0,
  );
  const museStatus = useMemo(
    () =>
      resolveMuseMicroStatus({
        running: Boolean(activeThread?.running),
        oraPhase,
        latestTurn,
        activeLanes,
      }),
    [activeThread?.running, oraPhase, latestTurn, activeLanes],
  );
  const agentDisplayName = resolveAgentDisplayName({
    runtimeConfig,
    personalMemory,
    cuemeshAgents,
    leadAgentId,
  });
  const activeBotEmblem = useMemo(
    () => resolveBotEmblemStyle(activeAgentObj?.id || activeAgentId || leadAgentId),
    [activeAgentObj?.id, activeAgentId, leadAgentId],
  );
  const activeGoalsCount = (personalMemory?.autonomy_tasks ?? []).filter(
    (t) => t.status !== 'completed',
  ).length;

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void syncPersonalTimeline();
    }, 2500);
    return () => window.clearInterval(timer);
  }, [syncPersonalTimeline]);

  // Keep inline permission cards synchronized with real-time voice approval SSE events.
  useEffect(() => {
    const onApprovalRequested = (ev: Event) => {
      const detail = (
        ev as CustomEvent<{
          sessionId?: string | null;
          approval?: Record<string, unknown>;
        }>
      ).detail;
      const targetSession = (detail?.sessionId || activeSessionId || '').trim();
      const raw = detail?.approval;
      if (
        targetSession &&
        raw &&
        typeof raw.approval_id === 'string' &&
        typeof raw.run_id === 'string'
      ) {
        const parsed: CueMeshPendingApproval = {
          approval_id: raw.approval_id,
          session_id:
            typeof raw.session_id === 'string' && raw.session_id.trim()
              ? raw.session_id.trim()
              : targetSession,
          run_id: raw.run_id,
          title: typeof raw.title === 'string' ? raw.title : 'Permission required',
          detail: typeof raw.detail === 'string' ? raw.detail : '',
          expires_at: typeof raw.expires_at === 'string' ? raw.expires_at : undefined,
          options: Array.isArray(raw.options)
            ? raw.options.filter(
                (opt): opt is { id: string; label: string; kind?: string | null } =>
                  Boolean(
                    opt &&
                      typeof (opt as { id?: unknown }).id === 'string' &&
                      typeof (opt as { label?: unknown }).label === 'string',
                  ),
              )
            : [],
        };
        upsertPendingApproval(parsed);
      }
      if (targetSession) {
        void refreshSessionApprovals(targetSession);
      }
    };

    const onApprovalResolved = (ev: Event) => {
      const detail = (
        ev as CustomEvent<{ sessionId?: string | null; approvalId?: string }>
      ).detail;
      const targetSession = (detail?.sessionId || activeSessionId || '').trim();
      if (targetSession && detail?.approvalId) {
        removePendingApproval(targetSession, detail.approvalId);
      } else if (targetSession) {
        void refreshSessionApprovals(targetSession);
      }
    };

    window.addEventListener('dcc:live-approval-requested', onApprovalRequested);
    window.addEventListener('dcc:live-approval-resolved', onApprovalResolved);
    return () => {
      window.removeEventListener('dcc:live-approval-requested', onApprovalRequested);
      window.removeEventListener('dcc:live-approval-resolved', onApprovalResolved);
    };
  }, [activeSessionId, refreshSessionApprovals, removePendingApproval, upsertPendingApproval]);

  const lastTurnReplyLen = turns[turns.length - 1]?.replyMarkdown.length ?? 0;
  const prevTurnCountRef = useRef(turns.length);
  const prevThreadIdRef = useRef(activeThread?.id ?? null);
  const pinnedToBottomRef = useRef(true);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return undefined;
    const onScroll = () => {
      const distanceFromBottom = el.scrollHeight - el.clientHeight - el.scrollTop;
      pinnedToBottomRef.current = distanceFromBottom <= 88;
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, []);

  // Keep pinned scrolling synchronized with delayed smooth-reveal height growth.
  useEffect(() => {
    const contentEl = contentRef.current;
    if (!contentEl || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => {
      const scrollEl = scrollRef.current;
      if (scrollEl && pinnedToBottomRef.current) {
        scrollEl.scrollTop = scrollEl.scrollHeight;
      }
    });
    observer.observe(contentEl);
    return () => observer.disconnect();
  }, [activeThread?.id]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const currentThreadId = activeThread?.id ?? null;
    const switchedThread = currentThreadId !== prevThreadIdRef.current;
    const addedTurn = !switchedThread && turns.length > prevTurnCountRef.current;
    prevThreadIdRef.current = currentThreadId;
    prevTurnCountRef.current = turns.length;
    if (switchedThread || addedTurn || pendingApprovals.length > 0 || pinnedToBottomRef.current) {
      el.scrollTop = el.scrollHeight;
      pinnedToBottomRef.current = true;
    }
  }, [activeThread?.id, turns.length, lastTurnReplyLen, pendingApprovals.length]);

  const starters = useMemo(
    () =>
      workspaceMode === 'muse'
        ? [
            {
              title: '快速巡检当前在线 DCC 场景',
              desc: '并发采集网关内所有在线 DCC 场景状态，整理表格并附带 dcc:// 定位链接。',
              prompt: '帮我看看当前场景',
            },
            {
              title: '沉淀跨端互通记忆',
              desc: '记录项目规范、单位或导出路径，在桌面端与各 DCC 面板中持续生效。',
              prompt:
                '记住：当前项目资产统一使用厘米单位，提交前自动核对材质贴图路径与命名规范。',
            },
            {
              title: '创建交互 Space 看板',
              desc: '用 CueMesh Artifacts 生成可交互可视化微应用或资产核查表，固定在左侧 Spaces。',
              prompt:
                '请帮我创建一个交互式 DCC 资产自检清单 Space，支持勾选模型拓扑、UV、贴图路径与灯光检查项。',
            },
          ]
        : [
            {
              title: '快速巡检当前在线 DCC 场景',
              desc: '单次并发采集网关内所有在线 DCC 场景状态，以表格呈现并附带 dcc:// 模型定位链接。',
              prompt: '帮我看看当前场景',
            },
            {
              title: '写入跨桌面端与 DCC 互通记忆',
              desc: '记录项目单位、命名或导出规范，在各 DCC 面板与桌面端自动同步。',
              prompt:
                '记住：当前项目资产统一使用厘米单位，导出动画默认保留 1-48 帧关键帧并检查路径。',
            },
            {
              title: '在右侧内置容器对照阅读仓库或文档',
              desc: '输出带链接的技术摘要，左键点击即可在右侧内置容器中直接阅读，右键可在外部浏览器打开。',
              prompt:
                '请简要列出 dcc-mcp-core (https://github.com/loonghao/dcc-mcp-core) 与 qtpy-mcp (https://pypi.org/project/qtpy-mcp/) 的核心定位对比表格，方便我点击链接在右侧对比查看。',
            },
          ],
    [workspaceMode],
  );

  return (
    <main className="flex min-w-0 flex-1 flex-col overflow-hidden bg-[var(--dcc-canvas)]">
      {/* Mode-Aware Top Header: Muse Minimal | Grok Bots Identity | Codex + Dots Thread Bar */}
      {effectiveLayout.minimalPersonalHeader ? (
        <header className="grid h-[58px] shrink-0 grid-cols-[1fr_auto_1fr] items-center border-b border-[var(--dcc-divider)] px-3 select-none sm:px-4">
          {/* Left: Clean Sidebar Toggle + Back to Main Chat when inside a Side Chat */}
          <div className="flex min-w-0 items-center gap-1.5">
            {sidebarCollapsed && (
              <button
                type="button"
                onClick={toggleSidebar}
                title="展开侧边栏 (Ctrl+B)"
                aria-label="展开侧边栏"
                className="grid h-[30px] w-[30px] place-items-center rounded-[8px] text-[var(--dcc-muted)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
              >
                <PanelLeft size={15} />
              </button>
            )}
            {isSideChat && (
              <button
                type="button"
                onClick={() => void selectThread(personalSessionId)}
                className="inline-flex h-[28px] items-center gap-1 rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 text-[11.5px] text-[var(--dcc-secondary)] transition-colors hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
              >
                <ArrowLeft size={12} />
                <span>返回主对话</span>
              </button>
            )}
          </div>

          {/* Center: Muse-Faithful Calm Personal Agent Identity + Whisper Micro-Status */}
          <button
            type="button"
            onClick={() => setAgentProfileOpen(!agentProfileOpen)}
            title={`${agentDisplayName} · 点击展开个人档案、主动日程与记忆设置 (Ctrl+Shift+I)`}
            className="group flex items-center justify-center gap-2.5 rounded-full px-3 py-1 transition-colors hover:bg-[var(--dcc-hover)]"
          >
            <span className="relative">
              <span
                className={`grid h-[36px] w-[36px] place-items-center overflow-hidden rounded-full border bg-[var(--dcc-card)] transition-colors duration-200 ${
                  agentProfileOpen
                    ? 'border-[var(--dcc-focus-border)] ring-2 ring-[var(--dcc-active)]'
                    : isAgentActive
                      ? 'border-[var(--dcc-border-strong)]'
                      : 'border-[var(--dcc-card-border)] group-hover:border-[var(--dcc-border-strong)]'
                }`}
              >
                <VoxyAvatar skin={skin} size={26} animated active={isAgentActive} />
              </span>
              <span
                className={`absolute bottom-0 right-0 h-2 w-2 rounded-full border-[1.5px] border-[var(--dcc-canvas)] ${
                  museStatus ? 'dcc-pulse bg-[#3b82f6]' : 'bg-[#22c55e]'
                }`}
              />
            </span>

            <span className="flex flex-col items-start text-left">
              <span className="inline-flex items-center gap-1 text-[13px] font-semibold leading-tight tracking-[-0.015em] text-[var(--dcc-text)]">
                <span className="max-w-[180px] truncate">
                  {isSideChat ? activeThread?.title || '支线对话' : agentDisplayName}
                </span>
                <ChevronDown size={11} className="shrink-0 text-[var(--dcc-muted)]" />
              </span>
              {museStatus ? (
                <span data-testid="voxy-muse-micro-status" className="mt-0.5 inline-flex">
                  <AgentPresenceStatus
                    phase={resolveMusePresencePhase(museStatus)}
                    detail={museStatus.label}
                    className="!px-2 !py-[1px] !text-[10px]"
                  />
                </span>
              ) : (
                <span className="mt-0.5 text-[10.5px] leading-tight text-[var(--dcc-muted)]">
                  {isSideChat ? `与 ${agentDisplayName} 的支线讨论` : '在线待命'}
                </span>
              )}
            </span>
          </button>

          {/* Right: Quiet Side-Chat Fork + Start Fresh + Spaces/Container Toggle */}
          <div className="flex items-center justify-end gap-1">
            {activeThread && !activeThread.isDraft && turns.length > 0 && !activeThread.running && (
              <button
                type="button"
                onClick={() => void startFreshSession(activeThread.id)}
                title={t('chat.startFreshTooltip', 'Start Fresh — reset engine context while keeping history (Ctrl+Shift+K)')}
                className="hidden h-[28px] shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2.5 text-[11.5px] text-[var(--dcc-muted)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)] md:inline-flex"
              >
                <RotateCcw size={12} className="shrink-0" />
                <span>{t('chat.startFreshBtn', 'Start Fresh')}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => void createNewThread(leadAgentId)}
              title="新建独立支线对话 (Side Chat)"
              className="hidden h-[28px] items-center gap-1 rounded-full px-2.5 text-[11.5px] text-[var(--dcc-muted)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)] sm:inline-flex"
            >
              <Plus size={12.5} />
              <span>支线</span>
            </button>

            <button
              type="button"
              onClick={() => {
                if (rightPaneCollapsed) {
                  openArtifactTab();
                } else {
                  toggleRightPane();
                }
              }}
              title={rightPaneCollapsed ? '展开右侧 Spaces 与预览容器 (Ctrl+\\)' : '收起右侧容器 (Ctrl+\\)'}
              className={`inline-flex h-[28px] items-center gap-1.5 rounded-full border px-2.5 text-[11.5px] transition-colors ${
                !rightPaneCollapsed
                  ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                  : 'border-transparent text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
              }`}
            >
              {rightPaneCollapsed ? <Sparkles size={12.5} /> : <PanelRight size={12.5} />}
              <span className="hidden sm:inline">{rightPaneCollapsed ? 'Spaces' : '收起'}</span>
            </button>
          </div>
        </header>
      ) : workspaceMode === 'grok-bots' ? (
        <header className="flex h-[56px] shrink-0 items-center justify-between gap-2 border-b border-[var(--dcc-divider)] px-3 select-none sm:px-4">
          <div className="flex min-w-0 items-center gap-2">
            {sidebarCollapsed && (
              <button
                type="button"
                onClick={toggleSidebar}
                title="展开 Bots 名册侧栏 (Ctrl+B)"
                className="grid h-[30px] w-[30px] shrink-0 place-items-center rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
              >
                <PanelLeft size={14} />
              </button>
            )}

            <button
              type="button"
              onClick={() => setAgentProfileOpen(!agentProfileOpen)}
              title="点击展开/收起 Bot 详情与系统指令 (Ctrl+Shift+I)"
              className="group flex min-w-0 items-center gap-2.5 rounded-[10px] px-2 py-1 text-left transition-colors hover:bg-[var(--dcc-hover)]"
            >
              {!isSpecialistActive && !effectiveLayout.showBotGeometricAvatars ? (
                <span className="grid h-[32px] w-[32px] shrink-0 place-items-center rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)]">
                  <VoxyAvatar skin={skin} size={23} animated active={isAgentActive} />
                </span>
              ) : (
                <BotGeometricAvatar
                  agentId={activeAgentObj?.id || leadAgentId}
                  name={isSpecialistActive ? activeAgentObj?.name : agentDisplayName}
                  shape={activeBotEmblem.shape}
                  accent={activeBotEmblem.accent}
                  size={30}
                  active={agentProfileOpen}
                  running={isAgentActive}
                />
              )}

              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className="truncate text-[13.5px] font-semibold text-[var(--dcc-text)]">
                    {isSpecialistActive ? activeAgentObj?.name : agentDisplayName}
                  </span>
                  <ChevronDown size={12} className="shrink-0 text-[var(--dcc-muted)]" />
                </div>
                <div className="truncate text-[11px] text-[var(--dcc-muted)]">
                  {museStatus
                    ? museStatus.label
                    : isSpecialistActive
                      ? activeAgentObj?.description || 'CueMesh 专项 Bot'
                      : 'Personal Lead Bot · 共享互通记忆'}
                </div>
              </div>
            </button>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => setBotDrawerAgentId(activeAgentObj?.id || leadAgentId)}
              title="绑定飞书 / 钉钉 / 企微频道"
              className="hidden h-[28px] items-center gap-1 rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 text-[11.5px] text-[var(--dcc-secondary)] hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)] md:inline-flex"
            >
              <Link2 size={12} />
              <span>频道</span>
            </button>

            <button
              type="button"
              onClick={() => setAgentProfileOpen(!agentProfileOpen)}
              title="Bot 详情抽屉 (Ctrl+Shift+I)"
              className={`inline-flex h-[28px] items-center gap-1 rounded-full border px-2.5 text-[11.5px] transition-colors ${
                agentProfileOpen
                  ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                  : 'border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]'
              }`}
            >
              <SlidersHorizontal size={12} />
              <span className="hidden sm:inline">详情</span>
            </button>

            <button
              type="button"
              onClick={toggleRightPane}
              title={rightPaneCollapsed ? '展开右侧内置容器 (Ctrl+\\)' : '收起右侧内置容器 (Ctrl+\\)'}
              className={`inline-flex h-[28px] items-center gap-1 rounded-full border px-2.5 text-[11.5px] transition-colors ${
                !rightPaneCollapsed
                  ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                  : 'border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]'
              }`}
            >
              <PanelRight size={12.5} />
              <span className="hidden sm:inline">容器</span>
            </button>
          </div>
        </header>
      ) : workspaceMode === 'codex-dots' ? (
        <header className="flex h-[50px] shrink-0 items-center justify-between gap-2 border-b border-[var(--dcc-divider)] px-3 select-none sm:px-4">
          <div className="flex min-w-0 items-center gap-2">
            {sidebarCollapsed && (
              <button
                type="button"
                onClick={toggleSidebar}
                title="展开会话侧栏 (Ctrl+B)"
                className="grid h-[28px] w-[28px] shrink-0 place-items-center rounded-[8px] text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
              >
                <PanelLeft size={14.5} />
              </button>
            )}

            <button
              type="button"
              onClick={() => setAgentProfileOpen(!agentProfileOpen)}
              className="flex min-w-0 items-center gap-2 rounded-[8px] px-1.5 py-1 text-left transition-colors hover:bg-[var(--dcc-hover)]"
            >
              {isSideChat ? (
                <Terminal size={14} className="shrink-0 text-[var(--dcc-muted)]" />
              ) : (
                <span className="grid h-[22px] w-[22px] shrink-0 place-items-center rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)]">
                  <VoxyAvatar skin={skin} size={16} animated active={isAgentActive} />
                </span>
              )}
              <span className="truncate text-[13px] font-semibold text-[var(--dcc-text)]">
                {isSideChat ? activeThread?.title || '会话线程' : `${agentDisplayName} · Dots`}
              </span>
              {museStatus && (
                <span
                  data-testid="voxy-muse-micro-status"
                  className="hidden shrink-0 rounded-full bg-[var(--dcc-card)] px-2 py-0.5 text-[10.5px] text-[var(--dcc-secondary)] sm:inline"
                >
                  {museStatus.label}
                </span>
              )}
            </button>

            {isSideChat && activeThread && (
              <button
                type="button"
                onClick={() => togglePinThread(activeThread.id)}
                title={activeThread.pinned ? '移出优先事项' : '置顶为优先事项'}
                className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
              >
                {activeThread.pinned ? <PinOff size={12.5} /> : <Pin size={12.5} />}
              </button>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {activeThread && !activeThread.isDraft && turns.length > 0 && !activeThread.running && (
              <button
                type="button"
                onClick={() => void startFreshSession(activeThread.id)}
                title={t('chat.startFreshTooltip', 'Start Fresh — reset engine context while keeping history (Ctrl+Shift+K)')}
                className="hidden h-[27px] shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 text-[11px] text-[var(--dcc-secondary)] transition-colors hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)] lg:inline-flex"
              >
                <RotateCcw size={11.5} className="shrink-0" />
                <span>{t('chat.startFreshBtn', 'Start Fresh')}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setGoalsPanelOpen(true)}
              title="查看进行中的目标与自主推进任务"
              className="hidden h-[27px] items-center gap-1.5 rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 text-[11px] text-[var(--dcc-secondary)] hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)] sm:inline-flex"
            >
              <CircleDot size={11.5} />
              <span>目标</span>
              {activeGoalsCount > 0 && (
                <span className="font-mono-tabular text-[10px] text-[var(--dcc-muted)]">
                  {activeGoalsCount}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => setAgentProfileOpen(!agentProfileOpen)}
              title="打开 Dots 伴随体面板 (Ctrl+Shift+I)"
              className={`hidden h-[27px] items-center gap-1 rounded-full border px-2.5 text-[11px] transition-colors md:inline-flex ${
                agentProfileOpen
                  ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                  : 'border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]'
              }`}
            >
              <span>Dots</span>
            </button>

            <button
              type="button"
              onClick={toggleRightPane}
              title={rightPaneCollapsed ? '展开右侧 Diff/预览容器 (Ctrl+\\)' : '收起右侧容器 (Ctrl+\\)'}
              className={`inline-flex h-[27px] items-center gap-1.5 rounded-full border px-2.5 text-[11px] font-medium transition-colors ${
                !rightPaneCollapsed
                  ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] text-[var(--dcc-text)]'
                  : 'border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]'
              }`}
            >
              <PanelRight size={12.5} />
              <span className="hidden sm:inline">Diff / 容器</span>
            </button>
          </div>
        </header>
      ) : (
        <header className="grid h-[64px] shrink-0 grid-cols-[1fr_auto_1fr] items-center border-b border-[var(--dcc-divider)] px-3 select-none sm:h-[70px] sm:px-4">
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              onClick={toggleSidebar}
              title={sidebarCollapsed ? '展开侧栏 (Ctrl+B)' : '收起侧栏 (Ctrl+B)'}
              className={`inline-flex h-[30px] items-center gap-1.5 rounded-[9px] border px-2.5 text-[12px] font-medium transition-colors ${
                !sidebarCollapsed
                  ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] text-[var(--dcc-text)]'
                  : 'border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]'
              }`}
            >
              <PanelLeft size={13.5} />
              <span>对话</span>
              {instances.length > 0 && (
                <span className="ml-0.5 inline-flex items-center gap-1 border-l border-[var(--dcc-divider)] pl-1.5 font-mono-tabular text-[10.5px] text-[var(--dcc-muted)]">
                  <span className="h-1.5 w-1.5 rounded-full bg-[#22c55e]" />
                  <span>{instances.length}</span>
                </span>
              )}
            </button>
          </div>

          <button
            type="button"
            onClick={() => setAgentProfileOpen(!agentProfileOpen)}
            title={`${agentDisplayName} · 点击展开个人智能体面板`}
            className="group flex items-center justify-center gap-2.5 rounded-full px-3 py-1 transition-colors hover:bg-[var(--dcc-hover)]"
          >
            <span className="relative">
              <span
                className={`grid h-[42px] w-[42px] place-items-center overflow-hidden rounded-full border bg-[var(--dcc-card)] transition-colors duration-200 ${
                  agentProfileOpen
                    ? 'border-[var(--dcc-focus-border)] ring-2 ring-[var(--dcc-active)]'
                    : isAgentActive
                      ? 'border-[var(--dcc-border-strong)]'
                      : 'border-[var(--dcc-card-border)] group-hover:border-[var(--dcc-border-strong)]'
                }`}
              >
                <VoxyAvatar skin={skin} size={31} animated active={isAgentActive} />
              </span>
              <span
                className={`absolute bottom-0 right-0 h-2.5 w-2.5 rounded-full border-2 border-[var(--dcc-canvas)] ${
                  museStatus ? 'dcc-pulse bg-[#3b82f6]' : 'bg-[#22c55e]'
                }`}
              />
            </span>

            <span className="flex flex-col items-start text-left">
              <span className="inline-flex items-center gap-0.5 text-[12.5px] font-semibold leading-tight tracking-[-0.01em] text-[var(--dcc-text)]">
                <span>{agentDisplayName}</span>
                <ChevronDown size={11} className="text-[var(--dcc-muted)]" />
              </span>
              {museStatus ? (
                <span data-testid="voxy-muse-micro-status" className="mt-0.5 inline-flex">
                  <AgentPresenceStatus
                    phase={resolveMusePresencePhase(museStatus)}
                    detail={museStatus.label}
                    className="!px-2 !py-[1px] !text-[10.5px]"
                  />
                </span>
              ) : (
                <span className="mt-0.5 text-[10.5px] leading-tight text-[var(--dcc-muted)]">
                  在线待命
                </span>
              )}
            </span>
          </button>

          <div className="flex items-center justify-end gap-1.5">
            <button
              type="button"
              onClick={() => setRailView('memory')}
              title="跨端互通记忆 (MEMORY.md)"
              className="hidden h-[28px] items-center gap-1.5 rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 font-mono-tabular text-[11px] text-[var(--dcc-secondary)] transition-colors hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)] sm:inline-flex"
            >
              <BookOpen size={11.5} />
              <span>
                {personalMemoryGauge ? `${personalMemoryGauge.lines}/200` : '记忆'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setBotDrawerAgentId('voxy-lead')}
              title="飞书 / 钉钉机器人通道"
              className="hidden h-[28px] items-center gap-1 rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 text-[11.5px] text-[var(--dcc-secondary)] transition-colors hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)] md:inline-flex"
            >
              <Link2 size={12} />
              <span>频道</span>
            </button>

            <button
              type="button"
              onClick={toggleRightPane}
              title={rightPaneCollapsed ? '展开右侧内置容器' : '收起右侧内置容器'}
              className={`inline-flex h-[28px] items-center gap-1.5 rounded-full border px-2.5 text-[11.5px] font-medium transition-colors ${
                !rightPaneCollapsed
                  ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] text-[var(--dcc-text)]'
                  : 'border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]'
              }`}
            >
              <PanelRight size={13} />
              <span className="hidden sm:inline">容器</span>
            </button>
          </div>
        </header>
      )}

      {/* Single Infinite Personal Conversation Stream (Fluid Responsive Widths + ZERO Horizontal Scrollbar!) */}
      <div
        ref={scrollRef}
        className="flex-1 overflow-y-auto overflow-x-hidden px-3 py-4 sm:px-5 sm:py-5 lg:px-7"
      >
        <div
          ref={contentRef}
          className={`mx-auto w-full max-w-[min(880px,97%)] xl:max-w-[940px] 2xl:max-w-[1000px] ${
            chatSkin === 'compact-td' ? 'space-y-3.5' : 'space-y-5'
          }`}
        >
          {(personalHasMore || (personalEpisodes?.length ?? 0) > 0) && (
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

              {(() => {
                const latestSummary = [...(personalEpisodes ?? [])]
                  .reverse()
                  .map((ep) => (ep?.summary ?? '').trim())
                  .find(
                    (summary) =>
                      summary.length > 0 &&
                      !/^(?:assistant:\s*)?\[HEARTBEAT_OK\]$/i.test(summary) &&
                      !/\[Proactive Check-in\b/i.test(summary) &&
                      !/World Sensor Snapshot:/i.test(summary) &&
                      !/HEARTBEAT\.md/i.test(summary) &&
                      !/auto_heartbeat/i.test(summary),
                  );
                if (!latestSummary) return null;
                return (
                  <div className="w-full rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-pane)] px-3.5 py-2 text-[11.5px] text-[var(--dcc-muted)]">
                    <span className="font-medium text-[var(--dcc-secondary)]">
                      近期自动归档摘要：
                    </span>
                    <span>{latestSummary}</span>
                  </div>
                );
              })()}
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

          {pendingApprovals.length > 0 && activeSessionId && (
            <div id="pending-approvals-anchor" className="space-y-2.5 pt-1">
              {pendingApprovals.map((approval) => (
                <InlineApprovalCard
                  key={approval.approval_id}
                  approval={approval}
                  resolving={Boolean(resolvingApprovalIds[approval.approval_id])}
                  onDecide={(runId, approvalId, optionId) => {
                    void resolvePendingApproval(activeSessionId, runId, approvalId, optionId);
                  }}
                />
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Bottom Calm Composer */}
      <HybridComposer />
    </main>
  );
}
