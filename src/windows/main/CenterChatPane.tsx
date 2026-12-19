import { isBusyActivity } from '../../lib/assistantExecution';
import { AgentInputModalityBadge } from '@auroraview/agent-ui/composer-controls';
import { useConversationScroll } from '../../hooks/useConversationScroll';
import { useVirtualWindow } from '../../hooks/useVirtualWindow';
import { ActivityDots } from '../../vendor/conversation/ActivityDots';
import { ConversationGallery } from '../../components/ConversationGallery';
import { SessionImageGallery } from '../../components/SessionImageGallery';
import '../../vendor/conversation/conversation.css';
import '../../vendor/conversation/transcript.css';
import '../../vendor/conversation/dialog.css';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertCircle,
  ArrowLeft,
  BookOpen,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  CircleDot,
  Compass,
  Copy,
  CornerUpLeft,
  Eye,
  FileCode2,
  FileDiff,
  GitFork,
  Layers,
  Link2,
  MoreHorizontal,
  PanelLeft,
  PanelRight,
  PanelRightOpen,
  Phone,
  PhoneOff,
  Pin,
  PinOff,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { isLiveCallActive } from '@dcc-mcp/live-call/types';
import { useLiveCallStore } from '../../stores/useLiveCallStore';
import { useOverlayOcclusion } from '../../lib/useOverlayOcclusion';
import { isDraftThreadId } from '../../lib/threadLifecycle';
import { extractTurnEditedFiles } from '../../lib/workbenchNavigation';
import { playUiSound } from '../../lib/uiSounds';
import { AttachedFileCardList } from '../../components/AgUiWidgets';
import { BotGeometricAvatar } from '../../components/BotGeometricAvatar';
import { ActivityTraceDisclosure } from '../../components/chat/ActivityTraceDisclosure';
import { GeneratedImageCard } from '../../components/chat/GeneratedImageCard';
import { InlineApprovalCard } from '../../components/chat/InlineApprovalCard';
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
import { resolveMuseMicroStatus } from '../../components/VoxyMascot';
import { AssistantAvatar } from '../../components/AssistantAvatar';
import {
  FloatingAgentPill,
  SurfaceActionPill,
  SurfaceIconButton,
} from '../../components/ui/WorkspacePrimitives';
import { AnchoredPopover } from '../../components/ui/AnchoredPopover';
import { selectTurnAppearance, useWorkbenchAppearance } from '../../components/WorkbenchAvatar';
import { useShallow } from 'zustand/react/shallow';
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
import { ProactiveAgentCardStrip } from '../../components/guidance/ProactiveAgentCardStrip';
import { DurableHandoffList } from '../../components/handoffs/DurableHandoffList';
import { SubagentsHeaderControl } from '../../components/subagents/SubagentSessionSplitSurface';
import {
  ThreadIssueHeaderPill,
  ThreadOutputsHeaderControl,
} from '../../components/artifacts/ThreadOutputsAndIssueControls';
import type { SubmitMode } from '../../platform/dockTheme';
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

/**
 * Resolve a generated-image URL into the attachment shape consumed by `sendPrompt`.
 * The upload loop only forwards images with `base64Data`, so resolve the payload
 * (data URL or remote/local URL) before queueing the handoff; otherwise the
 * selected image appears in the composer but is omitted from the request.
 */
async function resolveGeneratedImageAttachment(
  imageUrl: string,
): Promise<{ dataUrl: string; base64Data: string; mimeType: string } | null> {
  const trim = (value: string) => value.trim();
  if (/^data:image\/[^;]+;base64,/i.test(trim(imageUrl))) {
    const commaIdx = imageUrl.indexOf(',');
    return {
      dataUrl: imageUrl,
      base64Data: imageUrl.slice(commaIdx + 1),
      mimeType: imageUrl.slice(5, imageUrl.indexOf(';')),
    };
  }
  try {
    const resp = await fetch(imageUrl);
    if (!resp.ok) return null;
    const blob = await resp.blob();
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('Failed to read image blob'));
      reader.readAsDataURL(blob);
    });
    const commaIdx = dataUrl.indexOf(',');
    if (commaIdx < 0) return null;
    return {
      dataUrl,
      base64Data: dataUrl.slice(commaIdx + 1),
      mimeType: blob.type || 'image/jpeg',
    };
  } catch {
    return null;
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
  sessionId,
  showTimestamp,
  latestPortrait,
  outcome,
}: {
  latestPortrait: boolean;
  outcome?: 'success' | 'failed';
  turn: ChatTurn;
  sessionId: string;
  showTimestamp: boolean;
}) {
  const { t } = useTranslation();
  const appearance = useWorkbenchStore(useShallow((state) => selectTurnAppearance(state, turn, sessionId)));
  const phase = turn.errorText ? 'failed' : outcome ?? appearance.state;
  const busy = turn.streaming && isBusyActivity(phase);
  const livePortrait = latestPortrait && (turn.streaming || !!outcome);
  const agentName = useWorkbenchStore((state) => turn.agentId === state.leadAgentId
    ? resolveAgentDisplayName(state)
    : state.cuemeshAgents.find((agent) => agent.id === turn.agentId)?.name || turn.agentId);
  const {
    chatSkin,
    reasoningDisplayMode,
    instances,
    setComposerText,
    setQuotedSelection,
    openFileInRightPane,
    openCodeReviewDiffTab,
    dispatchCodingTaskFromPersonal,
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
  } = useWorkbenchStore(useShallow((state) => ({
    chatSkin: state.chatSkin,
    reasoningDisplayMode: state.reasoningDisplayMode,
    instances: state.instances,
    setComposerText: state.setComposerText,
    setQuotedSelection: state.setQuotedSelection,
    openFileInRightPane: state.openFileInRightPane,
    openCodeReviewDiffTab: state.openCodeReviewDiffTab,
    dispatchCodingTaskFromPersonal: state.dispatchCodingTaskFromPersonal,
    openMediaInRightPane: state.openMediaInRightPane,
    openBrowserTab: state.openBrowserTab,
    openReportTab: state.openReportTab,
    openDccSetupDrawer: state.openDccSetupDrawer,
    captureBrowserImageToChat: state.captureBrowserImageToChat,
    setLightboxImageUrl: state.setLightboxImageUrl,
    triggerDccDeepLink: state.triggerDccDeepLink,
    sendPrompt: state.sendPrompt,
    retryFailedTurn: state.retryFailedTurn,
    startFreshSession: state.startFreshSession,
    showToast: state.showToast,
  })));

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

  const inlinePictures = useMemo(() => turn.imageRefs.length
    ? turn.imageRefs.map((image) => ({ src: image.dataUrl, alt: image.name }))
    : turn.userPictures ?? [], [turn.imageRefs, turn.userPictures]);
  const referenceIds = turn.referenceImageIds ?? [];
  const [speakingReply, setSpeakingReply] = useState(false);
  // Identity of the currently active utterance. Superseded/cancelled utterances
  // must not flip `speakingReply` after a replacement has started speaking.
  const activeUtteranceRef = useRef<SpeechSynthesisUtterance | null>(null);
  const [speechRate, setSpeechRate] = useState<number>(() => {
    try {
      const saved = Number(window.localStorage.getItem('dcc.tts.rate'));
      return [0.85, 1, 1.25, 1.5, 2].includes(saved) ? saved : 1;
    } catch {
      return 1;
    }
  });
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const moreMenuBtnRef = useRef<HTMLButtonElement | null>(null);
  const [showAllEditedFiles, setShowAllEditedFiles] = useState(false);
  const editedFiles = useMemo(() => extractTurnEditedFiles(turn.steps), [turn.steps]);
  const editedTotals = useMemo(
    () =>
      editedFiles.reduce(
        (acc, item) => ({ added: acc.added + item.added, removed: acc.removed + item.removed }),
        { added: 0, removed: 0 },
      ),
    [editedFiles],
  );

  const speakAtRate = (rawText: string, rate: number) => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      showToast('Read aloud is unavailable in this runtime');
      return;
    }
    const clean = rawText
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/[#>*_`[\]()]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!clean) return;
    // Cancel any in-flight utterance first; its late onend/onerror callbacks
    // will be ignored once `activeUtteranceRef` points at the replacement.
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(clean.slice(0, 2400));
    utter.lang = /[\u4e00-\u9fff]/.test(clean) ? 'zh-CN' : 'en-US';
    utter.rate = rate;
    activeUtteranceRef.current = utter;
    const clearIfCurrent = () => {
      if (activeUtteranceRef.current === utter) {
        activeUtteranceRef.current = null;
        setSpeakingReply(false);
      }
    };
    utter.onend = clearIfCurrent;
    utter.onerror = clearIfCurrent;
    setSpeakingReply(true);
    window.speechSynthesis.speak(utter);
  };

  const toggleReadAloud = (rawText: string) => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      showToast('Read aloud is unavailable in this runtime');
      return;
    }
    if (speakingReply) {
      window.speechSynthesis.cancel();
      activeUtteranceRef.current = null;
      setSpeakingReply(false);
      playUiSound('speaker-off');
      return;
    }
    playUiSound('speaker-on');
    speakAtRate(rawText, speechRate);
  };

  const cycleSpeechRate = (rawText: string) => {
    const rates = [0.85, 1, 1.25, 1.5, 2];
    const next = rates[(rates.indexOf(speechRate) + 1) % rates.length] ?? 1;
    setSpeechRate(next);
    try {
      window.localStorage.setItem('dcc.tts.rate', String(next));
    } catch {}
    showToast(`朗读倍速已切换为 ${next}x`);
    if (speakingReply && rawText) {
      speakAtRate(rawText, next);
    }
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
    <article data-turn-anchor={turn.runId || turn.id} className={`group ${chatSkin === 'compact-td' ? 'space-y-2' : 'space-y-3'}`}>
      {showTimestamp && turn.timestamp && (
        <div className="py-1 text-center font-mono-tabular text-[11px] text-[var(--dcc-muted)] select-none">
          {turn.timestamp}
        </div>
      )}

      {/* 1. User Message Card (Skin-aware tail geometry + clean RichMarkdown + Antigravity side quick-actions) */}
      {(cleanUserText || inlinePictures.length > 0 || referenceIds.length > 0) && (
        <div className="group/user flex flex-col items-end gap-1.5">
          {(sourceBadge ||
            turn.inputModality === 'voice_dictation' ||
            turn.inputModality === 'voice_live_call') && (
            <div className="flex flex-wrap items-center justify-end gap-1.5">
              {sourceBadge && (
                <div className="inline-flex items-center gap-1.5 rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 py-0.5 font-mono-tabular text-[11px] font-medium text-[var(--dcc-secondary)]">
                  {sourceBadge.dccApp && <DccBrandLogo dccApp={sourceBadge.dccApp} size={13.5} />}
                  <span>{sourceBadge.label}</span>
                </div>
              )}
              {(turn.inputModality === 'voice_dictation' ||
                turn.inputModality === 'voice_live_call') && (
                <div data-testid="turn-voice-modality-badge" className="inline-flex">
                  <AgentInputModalityBadge
                    modality={{
                      source:
                        turn.inputModality === 'voice_live_call' ? 'voice_live' : 'voice_stt',
                      mayContainAsrTypos: true,
                    }}
                    labels={{
                      voiceStt: '语音听写',
                      voiceLive: '实时通话',
                      asrAware: '自动纠偏',
                    }}
                  />
                </div>
              )}
            </div>
          )}

          {turn.quotedText && (
            <div className="flex max-w-[82%] items-center gap-1.5 rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 py-1 text-[11.5px] text-[var(--dcc-muted)]">
              <span>↳</span>
              <span className="truncate">{turn.quotedText}</span>
            </div>
          )}

          {(inlinePictures.length > 0 || referenceIds.length > 0) && (
            <div className="dcc-user-images w-full min-w-0 max-w-[min(92%,40rem)]">
              {inlinePictures.length > 0
                ? <ConversationGallery pictures={inlinePictures}
                    actions={({ src, alt }) => <button type="button"
                      onClick={() => openMediaInRightPane(src, alt, 'image')}>{t('chat.compareImage')}</button>} />
                : <SessionImageGallery key={JSON.stringify([sessionId, referenceIds])} sessionId={sessionId}
                    ids={referenceIds} compare={(src, alt) => openMediaInRightPane(src, alt, 'image')} />}
            </div>
          )}

          {((turn.feedRefs && turn.feedRefs.length > 0) ||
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
                    className="inline-flex max-w-[260px] items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 py-0.5 text-[11.5px] font-medium text-[var(--dcc-text)] transition-colors hover:border-[var(--dcc-border-strong)]"
                  >
                    <DccBrandLogo dccApp={normalizeDccKey(meta.dccId)} size={12.5} />
                    <span className="min-w-0 truncate">@{meta.displayName}</span>
                  </button>
                );
              })}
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

          {cleanUserText && <div className="flex max-w-[92%] items-center justify-end gap-1.5 sm:max-w-[84%]">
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
              data-dcc-slot="message" className={`min-w-0 ${resolveUserBubbleClass(chatSkin)}`}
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
          </div>}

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

      {/* 2. Assistant Turn — Guarded so interrupted/superseded empty turns never render ghost avatar rows */}
      {(() => {
        const hasVisibleTrace =
          reasoningDisplayMode !== 'hidden' &&
          (Boolean(turn.thoughtText?.trim()) || turn.steps.length > 0);
        const hasFailedSteps = turn.steps.some((st) => st.status === 'failed');
        const hasGeneratedImages = turn.steps.some((st) => Boolean(st.generatedImage));
        const hasAssistantBody =
          latestPortrait ||
          turn.streaming ||
          Boolean(outcome) ||
          Boolean(turn.replyMarkdown?.trim()) ||
          Boolean(turn.replyPictures?.length) ||
          Boolean(turn.errorText) ||
          hasVisibleTrace ||
          hasFailedSteps ||
          hasGeneratedImages;

        if (!hasAssistantBody) {
          return null;
        }

        return (
      <div data-assistant-turn="true" className="min-w-0 space-y-1.5">
        <div className="flex min-w-0 items-center gap-1.5 text-[12px] leading-4 text-[var(--dcc-muted)]">
          <AssistantAvatar {...appearance} state={phase} size={latestPortrait ? 36 : 20} animate={livePortrait} history={!turn.streaming && !outcome} className="shrink-0 object-contain" />
          <span className="min-w-0 truncate text-[12px] font-medium text-[var(--dcc-secondary)]">{agentName}</span>
          {(turn.streaming || outcome) && phase !== 'idle' && (!busy || reasoningDisplayMode === 'hidden') && (
            <span
              role="status"
              data-turn-status={phase}
              className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-pane)] px-2 py-[1px] text-[11px] text-[var(--dcc-secondary)]"
            >
              {t(`personaStatus.${phase}`)}
            </span>
          )}
        </div>
        {reasoningDisplayMode === 'hidden' ? (
          busy && !turn.replyMarkdown && !turn.replyPictures?.length ? (
            <div
              aria-hidden="true"
              data-testid="muse-typing-indicator"
              className="inline-flex items-center rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-3.5 py-2.5 text-[var(--dcc-muted)] select-none"
            >
              <ActivityDots size="typing" />
            </div>
          ) : !turn.streaming &&
            !turn.replyMarkdown &&
            !turn.replyPictures?.length &&
            !turn.errorText &&
            (phase === 'failed' || hasFailedSteps) ? (
            <div
              role="alert"
              aria-live="polite"
              data-testid={!outcome ? 'muse-failed-indicator' : 'failed-turn-recovery-card'}
              className="mt-1.5 rounded-[11px] border border-[var(--dcc-border-strong)] border-l-[3px] border-l-[var(--dcc-failed)] bg-[var(--dcc-pane)] px-3.5 py-2.5 text-[12.5px] text-[var(--dcc-text)]"
            >
              <div className="flex items-start gap-2.5">
                <AlertCircle size={15} className="mt-0.5 shrink-0 text-[var(--dcc-failed)]" />
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="font-medium leading-snug text-[var(--dcc-text)]">
                    {t('chat.runFailedCompact', '执行失败，请重试')}
                  </div>
                  <div className="text-[11.5px] leading-relaxed text-[var(--dcc-secondary)]">
                    {turn.steps.find((st) => st.status === 'failed')?.text ||
                      turn.steps.find((st) => st.status === 'failed')?.toolName ||
                      '当前模型执行中断或未返回有效内容，可直接重试或切换其他模型后再试。'}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 pt-1">
                    <button
                      type="button"
                      onClick={() => void retryFailedTurn(turn.id)}
                      className="inline-flex h-[26px] shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-[var(--dcc-ink-btn)] px-2.5 text-[11.5px] font-medium text-[var(--dcc-ink-btn-fg)] transition-opacity hover:opacity-90"
                    >
                      <RotateCcw size={11.5} className="shrink-0" />
                      <span>{t('chat.failure.retryBtn', 'Retry')}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void startFreshSession()}
                      className="inline-flex h-[26px] shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 text-[11.5px] text-[var(--dcc-secondary)] transition-colors hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
                    >
                      <span>{t('chat.startFreshBtn', 'Start Fresh')}</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>
          ) : null
        ) : (
          <ActivityTraceDisclosure
            sessionId={sessionId}
            runKey={turn.runId || turn.id}
            thoughtText={turn.thoughtText}
            thoughtDurationSec={turn.thoughtDurationSec}
            steps={turn.steps}
            activity={phase}
            streaming={turn.streaming}
            hasReplyText={Boolean(turn.replyMarkdown || turn.replyPictures?.length)}
            displayMode={reasoningDisplayMode}
            onOpenFile={(fp, name) => void openFileInRightPane(fp, name)}
            onOpenWebLink={(url, label) => openBrowserTab(url, label)}
          />
        )}

        {(Boolean(turn.replyMarkdown) || Boolean(turn.replyPictures?.length) || Boolean(turn.errorText) || hasGeneratedImages) && (
          <div data-dcc-slot="reply" className="min-w-0 w-full py-0.5">
            {turn.steps
              .filter((st) => Boolean(st.generatedImage))
              .map((st) => (
                <GeneratedImageCard
                  key={`gen_img_${st.id}`}
                  meta={st.generatedImage!}
                  onZoom={(url) => setLightboxImageUrl(url)}
                  onOpenInRightPane={(url, title) => openMediaInRightPane(url, title, 'image')}
                  onSendToDcc={(url, prompt, targetDcc) => {
                    void (async () => {
                      // Capture the originating thread and its composer revision
                      // before the async resolve; a slow fetch must not write into
                      // a different thread's draft after the user switches.
                      const store = useWorkbenchStore.getState();
                      const threadId = store.activeThreadId ?? '';
                      const revision = store.composerRevision[threadId] ?? 0;
                      const resolved = await resolveGeneratedImageAttachment(url);
                      if (!resolved) {
                        showToast('概念设计稿读取失败，无法附加到请求');
                        return;
                      }
                      const image = {
                        id: `img_concept_${Date.now()}`,
                        name: `${targetDcc}_concept_ref.${resolved.mimeType === 'image/png' ? 'png' : 'jpg'}`,
                        mimeType: resolved.mimeType,
                        dataUrl: resolved.dataUrl,
                        base64Data: resolved.base64Data,
                        kind: 'upload' as const,
                      };
                      // Build the prompt from the selected image task and target DCC
                      // only; do not inject unrelated geometry or extra DCC targets.
                      const handoffPrompt = `参考这张概念设计稿，在 ${targetDcc.toUpperCase()} 中继续制作：${prompt.slice(0, 120)}`;
                      store.stageImageHandoff({ threadId, revision, image, prompt: handoffPrompt });
                      const outcome = useWorkbenchStore.getState().flushStagedImageHandoffs(threadId);
                      useWorkbenchStore.getState().openDccLiveViewportTab(targetDcc, `${targetDcc.toUpperCase()} 实时视口`);
                      const viewportLabel = `${targetDcc.toUpperCase()} 实时视口`;
                      if (outcome === 'applied') {
                        showToast(`已将概念设计稿注入输入框并开启 ${viewportLabel}`);
                      } else if (outcome === 'staged') {
                        showToast(`概念设计稿已暂存，切回该会话后注入；已开启 ${viewportLabel}`);
                      } else {
                        showToast(`草稿已被编辑，概念设计稿未注入；已开启 ${viewportLabel}`);
                      }
                    })();
                  }}
                />
              ))}

            {Boolean(turn.replyMarkdown || turn.replyPictures?.length) && (
              <RichMarkdown
                content={turn.replyMarkdown}
                pictures={turn.replyPictures}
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

            {editedFiles.length > 0 && (
              <div
                data-testid="turn-file-edits-card"
                className="mt-3 overflow-hidden rounded-[12px] border border-[var(--dcc-card-border)] bg-[var(--dcc-pane)]"
              >
                <div className="flex items-center justify-between gap-2 border-b border-[var(--dcc-divider)] px-3.5 py-2">
                  <div className="flex min-w-0 items-center gap-2 text-[12px]">
                    <FileCode2 size={14} strokeWidth={1.65} className="shrink-0 text-[var(--dcc-muted)]" />
                    <span className="font-medium text-[var(--dcc-text)]">
                      已编辑 {editedFiles.length} 个文件
                    </span>
                    {(editedTotals.added > 0 || editedTotals.removed > 0) && (
                      <span className="inline-flex items-center gap-1 font-mono-tabular text-[11px]">
                        <span className="text-[var(--dcc-connected)]">+{editedTotals.added}</span>
                        <span className="text-[var(--dcc-failed)]">-{editedTotals.removed}</span>
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    data-testid="turn-view-diff-btn"
                    onClick={() => openCodeReviewDiffTab()}
                    className="inline-flex h-[26px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 text-[11px] font-medium text-[var(--dcc-secondary)] transition-all hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)] active:scale-[0.97]"
                  >
                    <FileDiff size={12} strokeWidth={1.65} className="shrink-0" />
                    <span>查看变更</span>
                  </button>
                </div>
                <div className="divide-y divide-[var(--dcc-divider)]/60">
                  {(showAllEditedFiles ? editedFiles : editedFiles.slice(0, 4)).map((file) => (
                    <button
                      key={file.path}
                      type="button"
                      onClick={() => void openFileInRightPane(file.path, file.name)}
                      className="flex w-full items-center justify-between gap-2 px-3.5 py-2 text-left text-[12px] transition-colors hover:bg-[var(--dcc-hover)]"
                    >
                      <span className="flex min-w-0 flex-1 items-center gap-2">
                        <FileCode2 size={13} strokeWidth={1.6} className="shrink-0 text-[var(--dcc-muted)]" />
                        <span className="min-w-0 truncate font-mono-tabular text-[11.5px] text-[var(--dcc-secondary)]">
                          {file.path}
                        </span>
                      </span>
                      <span className="inline-flex shrink-0 items-center gap-1.5 font-mono-tabular text-[11px]">
                        <span className="text-[var(--dcc-connected)]">+{file.added}</span>
                        <span className="text-[var(--dcc-failed)]">-{file.removed}</span>
                      </span>
                    </button>
                  ))}
                </div>
                {editedFiles.length > 4 && (
                  <button
                    type="button"
                    onClick={() => setShowAllEditedFiles((v) => !v)}
                    className="flex w-full items-center gap-1 border-t border-[var(--dcc-divider)] px-3.5 py-1.5 text-[11px] text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
                  >
                    <span>
                      {showAllEditedFiles ? '收起文件列表' : `再显示 ${editedFiles.length - 4} 个文件`}
                    </span>
                    <ChevronDown
                      size={11}
                      className={`transition-transform ${showAllEditedFiles ? 'rotate-180' : ''}`}
                    />
                  </button>
                )}
              </div>
            )}

            {turn.errorText && classifiedFailure && (
              <div
                data-testid="failed-turn-recovery-card"
                role="alert"
                className="mt-2 rounded-[11px] border border-[var(--dcc-border-strong)] border-l-[3px] border-l-[var(--dcc-failed)] bg-[var(--dcc-pane)] px-3.5 py-2.5 text-[12.5px] text-[var(--dcc-text)]"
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
                data-testid="turn-dispatch-coding-btn"
                onClick={() => {
                  // Carry the user request AND the full assistant plan so requests
                  // like "Implement the plan we discussed" reach the new task with
                  // all steps intact (the new thread starts with no history). The
                  // source thread is also referenced so the full discussion stays
                  // searchable. Do not truncate the plan: later steps were lost
                  // when it was cut to 2400 characters.
                  const userRequest = cleanUserText.trim();
                  const plan = turn.replyMarkdown.trim();
                  const sourceRef = sessionId ? `sourceThread: ${sessionId}` : '';
                  const parts = [
                    userRequest ? `User request: ${userRequest}` : '',
                    plan ? `Assistant plan / reply:\n${plan}` : '',
                    sourceRef ? `Source conversation: ${sourceRef}` : '',
                  ].filter(Boolean);
                  const specification = parts.join('\n\n') || '基于与 DCC Buddy 的讨论继续推进研发实现';
                  void dispatchCodingTaskFromPersonal({
                    prompt: `基于与 DCC Buddy 的讨论继续推进研发实现：\n\n${specification}`,
                    title: (userRequest || 'DCC Buddy 派发任务').slice(0, 28),
                    // This is a historical-turn handoff: preserve the current
                    // composer draft and its pending attachments/references.
                    preserveDraft: true,
                  });
                }}
                title="派发为独立研发任务线程（带独立项目目录与代码变更视图）"
                className="inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-md px-2 hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
              >
                <FileCode2 size={12.5} />
                <span className="hidden sm:inline">转交研发任务</span>
              </button>
            )}

            {turn.replyMarkdown && (
              <>
                <button
                  type="button"
                  onClick={() => toggleReadAloud(turn.replyMarkdown)}
                  aria-pressed={speakingReply}
                  title={speakingReply ? '停止朗读' : `原文朗读 (${speechRate}x)`}
                  className={`inline-flex h-7 w-7 items-center justify-center rounded-md transition-colors ${
                    speakingReply
                      ? 'bg-[var(--dcc-active)] text-[var(--dcc-text)]'
                      : 'hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
                  }`}
                >
                  {speakingReply ? <VolumeX size={13} /> : <Volume2 size={13} />}
                </button>
                <button
                  type="button"
                  data-testid="turn-tts-rate-btn"
                  onClick={() => cycleSpeechRate(turn.replyMarkdown)}
                  title="切换原文朗读速度 (0.85x / 1x / 1.25x / 1.5x / 2x)"
                  className={`inline-flex h-6 items-center whitespace-nowrap rounded-md px-1.5 font-mono-tabular text-[10.5px] transition-colors ${
                    speakingReply || speechRate !== 1
                      ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                      : 'text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
                  }`}
                >
                  {speechRate}x
                </button>
              </>
            )}

            {(turn.runId || sessionId) && (
              <button
                type="button"
                data-testid="turn-copy-request-id"
                onClick={() => {
                  const idToCopy = turn.runId || sessionId;
                  void navigator.clipboard.writeText(idToCopy).catch(() => undefined);
                  showToast(`已复制 Request ID: ${idToCopy}`);
                }}
                title={`点击复制 Request ID (${turn.runId || sessionId}) 便于模型与链路排障`}
                className="inline-flex h-6 items-center gap-1 whitespace-nowrap rounded-md px-1.5 font-mono-tabular text-[10.5px] text-[var(--dcc-muted)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
              >
                <span>ID {(turn.runId || sessionId).slice(-8)}</span>
              </button>
            )}

            <div className="relative">
              <button
                ref={moreMenuBtnRef}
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

              <AnchoredPopover
                open={moreMenuOpen}
                onClose={() => setMoreMenuOpen(false)}
                anchorRef={moreMenuBtnRef}
                side="top"
                align="start"
                estimatedWidth={184}
                estimatedHeight={156}
                className="min-w-[168px] overflow-y-auto rounded-[12px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-popover)] p-1 text-[12px] text-[var(--dcc-text)]"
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
                      const payload = JSON.stringify(
                        {
                          request_id: turn.runId || turn.id,
                          session_id: sessionId || null,
                          agent_id: turn.agentId,
                          model: turn.modelUsed || null,
                          effort: turn.effortUsed || null,
                        },
                        null,
                        2,
                      );
                      void navigator.clipboard.writeText(payload).catch(() => undefined);
                      showToast('已复制会话 Request ID / Session ID 调试信息');
                    }}
                    className="flex w-full items-center gap-2 whitespace-nowrap rounded-[8px] px-2.5 py-1.5 text-left transition-colors hover:bg-[var(--dcc-hover)]"
                  >
                    <Copy size={13} className="shrink-0 text-[var(--dcc-secondary)]" />
                    <span>复制 Request / Session ID</span>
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
              </AnchoredPopover>
            </div>

            {turn.timestamp && (
              <span className="ml-1 font-mono-tabular text-[11px] text-[var(--dcc-muted)]">
                {turn.timestamp}
              </span>
            )}
          </div>
        )}
      </div>
        );
      })()}
    </article>
  );
});

export function CenterChatPane({ embedded = false, mobile = false, submitMode, bottomDock }: {
  mobile?: boolean;
  embedded?: boolean;
  submitMode?: SubmitMode;
  bottomDock?: boolean;
} = {}) {
  const { t } = useTranslation();
  const {
    workspaceMode,
    layoutOverrides,
    chatSkin,
    reasoningDisplayMode,
    modelCatalog,
    navHistory,
    navHistoryIndex,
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
    lastResult,
    personalHasMore,
    personalHistoryLoading,
    personalEpisodes,
    personalMemoryGauge,
    activeLanes,
    toggleSidebar,
    toggleRightPane,
    setRailView,
    navigateBack,
    navigateForward,
    setReasoningDisplayMode,
    forkThread,
    showToast,
    setBotDrawerAgentId,
    setAgentProfileOpen,
    setGoalsPanelOpen,
    selectThread,
    createNewThread,
    togglePinThread,
    openArtifactTab,
    openSessionTab,
    sendPrompt,
    startFreshSession,
    syncPersonalTimeline,
    loadOlderPersonalTurns,
    pendingApprovalsBySession,
    resolvingApprovalIds,
    refreshSessionApprovals,
    resolvePendingApproval,
  } = useWorkbenchStore();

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
  const chatAgentId = activeAgentObj?.id || activeThread?.agentId || leadAgentId;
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
  const appearance = useWorkbenchAppearance(chatAgentId);
  const isAgentActive = isBusyActivity(appearance.state);
  const museStatus = resolveMuseMicroStatus(appearance.state, isSideChat ? 0 : activeLanes.length);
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
  const livePhase = useLiveCallStore((s) => s.phase);
  const toggleStoreLiveCall = useLiveCallStore((s) => s.toggleCall);
  const callActive = isLiveCallActive(livePhase);
  // Serialize header call starts: the store guard only checks `activeDial`,
  // which stays null while dialing, so two quick clicks could open two calls.
  const headerCallBusyRef = useRef(false);
  const [headerMoreOpen, setHeaderMoreOpen] = useState(false);
  const headerMoreAnchorRef = useRef<HTMLDivElement | null>(null);
  useOverlayOcclusion(headerMoreOpen);
  const canGoBack = navHistoryIndex > 0;
  const canGoForward = navHistoryIndex < navHistory.length - 1;
  const showFloatingAgentPill =
    !embedded && !mobile && workspaceMode === 'studio' && turns.length > 0 && rightPaneCollapsed;

  const handleHeaderToggleLiveCall = async () => {
    // Guard before the first await and release in `finally`, covering draft
    // materialization too. A second click during dialing is ignored.
    if (headerCallBusyRef.current || livePhase === 'connecting') return;
    headerCallBusyRef.current = true;
    try {
      const liveDccSummary =
        instances.length > 0
          ? `Online DCC instances: ${instances
              .map((inst) => `${inst.dccApp}${inst.scene ? ` (${inst.scene})` : ''}`)
              .join(', ')}`
          : 'No DCC instances currently connected';
      let sessionId = activeThread?.cuemeshSessionId ?? null;
      if (
        !callActive &&
        activeThread &&
        (activeThread.isDraft || isDraftThreadId(sessionId))
      ) {
        const materialized = await useWorkbenchStore
          .getState()
          .materializeDraftThread(activeThread.id);
        sessionId = materialized ?? null;
      }
      await toggleStoreLiveCall({
        agentId: activeThread?.agentId || leadAgentId || 'voxy-lead',
        sessionId,
        model: modelCatalog.currentModel || undefined,
        effort: modelCatalog.currentEffort || undefined,
        modelLabel:
          modelCatalog.models.find((m) => m.value === modelCatalog.currentModel)?.label ||
          modelCatalog.currentModel ||
          undefined,
        context: `Agent: ${agentDisplayName}. ${liveDccSummary}`,
      }).catch((err: unknown) => {
        showToast(err instanceof Error ? err.message : String(err));
      });
    } finally {
      headerCallBusyRef.current = false;
    }
  };

  const handleCopyFullTranscript = async () => {
    const md = turns
      .map((item) => {
        const parts: string[] = [];
        if (item.userText?.trim()) parts.push(`## User\n\n${item.userText.trim()}`);
        if (item.replyMarkdown?.trim()) parts.push(`## ${agentDisplayName}\n\n${item.replyMarkdown.trim()}`);
        return parts.join('\n\n');
      })
      .filter(Boolean)
      .join('\n\n---\n\n');
    if (!md) {
      showToast('当前会话暂无可复制内容');
      return;
    }
    await navigator.clipboard.writeText(md).catch(() => undefined);
    showToast(t('toast.copied'));
  };

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void syncPersonalTimeline();
    }, 2500);
    return () => window.clearInterval(timer);
  }, [syncPersonalTimeline]);

  // Hydrate pending approvals whenever chat mounts or switches to an active session.
  useEffect(() => {
    if (!activeSessionId) return;
    void refreshSessionApprovals(activeSessionId);
  }, [activeSessionId, refreshSessionApprovals]);

  const { scrollRef, contentRef, beforePrepend } = useConversationScroll(
    activeThread?.id, turns[0]?.id, turns.length, latestTurn?.replyMarkdown.length ?? 0,
    pendingApprovals.length, personalHistoryLoading,
  );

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

  const [highlightedTurnKey, setHighlightedTurnKey] = useState<string | null>(null);
  const highlightedTurnIdx = useMemo(() => {
    if (!highlightedTurnKey) return null;
    const found = turns.findIndex(
      (tr, idx) =>
        highlightedTurnKey === tr.id ||
        highlightedTurnKey === tr.runId ||
        highlightedTurnKey === String(idx),
    );
    return found >= 0 ? found : null;
  }, [highlightedTurnKey, turns]);
  const turnWindow = useVirtualWindow({
    scrollRef,
    itemCount: turns.length,
    estimatedItemHeight: 168,
    threshold: 24,
    overscan: 5,
    pinnedToEnd: true,
    resetKey: activeThread?.id ?? null,
    alwaysIncludeIndex: highlightedTurnIdx,
  });

  const handleJumpToTurn = (target: { turnAnchor?: string; turnIndex?: number }) => {
    let el: Element | null = null;
    if (target.turnAnchor) {
      el =
        document.querySelector(`[data-turn-anchor="${CSS.escape(target.turnAnchor)}"]`) ||
        document.querySelector(`[data-turn-id="${CSS.escape(target.turnAnchor)}"]`);
    }
    if (!el && typeof target.turnIndex === 'number') {
      el = document.querySelector(`[data-turn-index="${target.turnIndex}"]`);
    }
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      const key =
        el.getAttribute('data-turn-id') ||
        el.getAttribute('data-turn-anchor') ||
        (typeof target.turnIndex === 'number' ? String(target.turnIndex) : null);
      if (key) {
        setHighlightedTurnKey(key);
        window.setTimeout(() => {
          setHighlightedTurnKey((prev) => (prev === key ? null : prev));
        }, 2400);
      }
    }
  };

  useEffect(() => {
    const onJump = (ev: Event) => {
      const detail = (ev as CustomEvent<{ turnAnchor?: string; turnIndex?: number }>).detail;
      if (detail) handleJumpToTurn(detail);
    };
    window.addEventListener('dcc:jump-to-turn', onJump);
    return () => window.removeEventListener('dcc:jump-to-turn', onJump);
  }, []);

  return (
    <main className="dcc-chat-pane flex min-w-0 flex-1 flex-col overflow-hidden bg-[var(--dcc-canvas)]">
      {/* Mode-Aware Top Header: Muse Minimal | Grok Bots Identity | Engineering Thread Bar */}
      {embedded || mobile ? null : effectiveLayout.minimalPersonalHeader ? (
        <header className="grid h-[48px] shrink-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-1.5 border-b border-[var(--dcc-divider)] px-3 select-none sm:px-4">
          {/* Left: Clean Sidebar Toggle + Back to Main Chat when inside a Side Chat */}
          <div className="flex shrink-0 items-center gap-1">
            {sidebarCollapsed && (
              <button
                type="button"
                onClick={toggleSidebar}
                title="展开侧边栏 (Ctrl+B)"
                aria-label="展开侧边栏"
                className="grid h-[28px] w-[28px] shrink-0 place-items-center rounded-[7px] text-[var(--dcc-muted)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
              >
                <PanelLeft size={14.5} />
              </button>
            )}
            {isSideChat && (
              <button
                type="button"
                onClick={() => void selectThread(personalSessionId)}
                className="inline-flex h-[26px] shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 text-[12px] text-[var(--dcc-muted)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
              >
                <ArrowLeft size={12} className="shrink-0" />
                <span>返回</span>
              </button>
            )}
          </div>

          {/* Center: Quiet Codex/Antigravity-style Identity (no idle status noise) */}
          <button
            type="button"
            onClick={() => setAgentProfileOpen(!agentProfileOpen)}
            title={`${agentDisplayName} · 个人档案与记忆 (Ctrl+Shift+I)`}
            className="group inline-flex min-w-0 max-w-full justify-self-center items-center justify-center gap-1.5 rounded-full px-2 py-1 transition-colors hover:bg-[var(--dcc-hover)]"
          >
            <span className="grid h-[24px] w-[24px] shrink-0 place-items-center overflow-hidden rounded-full bg-[var(--dcc-card)]">
              <AssistantAvatar {...appearance} size={22} animate={chatAgentId === leadAgentId} />
            </span>

            <span className="inline-flex min-w-0 items-center gap-1 text-[13.5px] font-medium tracking-[-0.01em] text-[var(--dcc-text)]">
              <span className="max-w-[200px] truncate">
                {isSideChat ? activeThread?.title || '支线对话' : agentDisplayName}
              </span>
              {museStatus && (
                <span data-testid="voxy-muse-micro-status" className="inline-flex">
                  <AgentPresenceStatus
                    phase={museStatus.phase}
                    detail={museStatus.label}
                    className="!px-1.5 !py-0 !text-[11px]"
                  />
                </span>
              )}
              <ChevronDown size={11} className="shrink-0 text-[var(--dcc-muted)]" />
            </span>
          </button>

          {/* Right: Quiet Contextual Actions */}
          <div className="flex items-center justify-end gap-1">
            {activeThread && !activeThread.isDraft && turns.length > 0 && !activeThread.running && (
              <button
                type="button"
                onClick={() => void startFreshSession(activeThread.id)}
                title={t('chat.startFreshTooltip', 'Start Fresh — reset engine context while keeping history (Ctrl+Shift+K)')}
                className="hidden h-[28px] shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 text-[12px] text-[var(--dcc-muted)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)] md:inline-flex"
              >
                <RotateCcw size={12} className="shrink-0" />
                <span>{t('chat.startFreshBtn', 'Start Fresh')}</span>
              </button>
            )}
            <ThreadIssueHeaderPill
              sessionId={activeThread?.cuemeshSessionId}
              threadTitle={activeThread?.title}
              agentId={activeThread?.agentId}
            />
            <ThreadOutputsHeaderControl
              sessionId={activeThread?.cuemeshSessionId}
              turns={turns}
              onJumpToTurn={handleJumpToTurn}
            />
            <SubagentsHeaderControl parentSessionId={activeThread?.cuemeshSessionId} />
            <button
              type="button"
              onClick={() => void createNewThread(leadAgentId)}
              title="新建支线对话"
              aria-label="新建支线对话"
              className="hidden h-[28px] w-[28px] shrink-0 place-items-center rounded-[7px] text-[var(--dcc-muted)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)] sm:grid"
            >
              <Plus size={14} />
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
              title={rightPaneCollapsed ? '展开右侧面板 (Ctrl+\\)' : '收起右侧面板 (Ctrl+\\)'}
              aria-label={rightPaneCollapsed ? '展开右侧面板' : '收起右侧面板'}
              className={`grid h-[28px] w-[28px] shrink-0 place-items-center rounded-[7px] transition-colors ${
                !rightPaneCollapsed
                  ? 'bg-[var(--dcc-active)] text-[var(--dcc-text)]'
                  : 'text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
              }`}
            >
              <PanelRight size={14} />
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
              {!isSpecialistActive || activeAgentObj?.avatar || !effectiveLayout.showBotGeometricAvatars ? (
                <span className="grid h-[32px] w-[32px] shrink-0 place-items-center rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)]">
                  <AssistantAvatar {...appearance} size={30} />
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
            <SurfaceActionPill
              onClick={() => setBotDrawerAgentId(activeAgentObj?.id || leadAgentId)}
              title="绑定飞书 / 钉钉 / 企微频道"
              icon={<Link2 size={12} />}
              label="频道"
              className="hidden md:inline-flex"
            />
            <SurfaceActionPill
              active={agentProfileOpen}
              onClick={() => setAgentProfileOpen(!agentProfileOpen)}
              title="Bot 详情抽屉 (Ctrl+Shift+I)"
              icon={<SlidersHorizontal size={12} />}
              label={<span className="hidden sm:inline">详情</span>}
            />
            <SurfaceActionPill
              active={!rightPaneCollapsed}
              onClick={toggleRightPane}
              title={rightPaneCollapsed ? '展开右侧内置容器 (Ctrl+\\)' : '收起右侧内置容器 (Ctrl+\\)'}
              icon={<PanelRight size={12.5} />}
              label={<span className="hidden sm:inline">容器</span>}
            />
          </div>
        </header>
      ) : workspaceMode === 'studio' ? (
        <header className="relative flex h-[50px] shrink-0 items-center justify-between gap-2 border-b border-[var(--dcc-divider)] px-3 select-none sm:px-4">
          <div className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden">
            {sidebarCollapsed && (
              <SurfaceIconButton
                onClick={toggleSidebar}
                ariaLabel="展开会话侧栏"
                title="展开会话侧栏 (Ctrl+B)"
              >
                <PanelLeft size={14.5} />
              </SurfaceIconButton>
            )}

            <SurfaceIconButton
              onClick={() => void navigateBack()}
              disabled={!canGoBack}
              ariaLabel="返回上一视图"
              title="返回上一视图 (Alt+←)"
            >
              <ChevronLeft size={14.5} />
            </SurfaceIconButton>
            <SurfaceIconButton
              onClick={() => void navigateForward()}
              disabled={!canGoForward}
              ariaLabel="前进下一视图"
              title="前进下一视图 (Alt+→)"
            >
              <ChevronRight size={14.5} />
            </SurfaceIconButton>

            <button
              type="button"
              onClick={() => setAgentProfileOpen(!agentProfileOpen)}
              className="ml-0.5 flex min-w-0 items-center gap-2 rounded-[8px] px-1.5 py-1 text-left transition-colors hover:bg-[var(--dcc-hover)]"
            >
              {!showFloatingAgentPill && (isSideChat || turns.length > 0) && (
                <AssistantAvatar
                  {...appearance}
                  size={30}
                  animate={chatAgentId === leadAgentId && (sidebarCollapsed || isSideChat)}
                />
              )}
              <span className="flex min-w-0 flex-col">
                <span className="max-w-[260px] truncate text-[13.5px] font-semibold leading-5 text-[var(--dcc-text)]">
                  {isSideChat ? activeThread?.title || '会话线程' : agentDisplayName}
                </span>
                {!showFloatingAgentPill && (
                  <span
                    data-testid="voxy-muse-micro-status"
                    data-dcc-status={appearance.state}
                    className="truncate text-[11px] leading-4 text-[var(--dcc-secondary)]"
                  >
                    {museStatus?.label ?? t('personaStatus.idle')}
                  </span>
                )}
              </span>
            </button>

            {isSideChat && activeThread?.createdByPersonal && (
              <button
                type="button"
                data-testid="dispatched-back-to-personal-btn"
                onClick={() => void selectThread(personalSessionId)}
                title="此研发任务由 DCC Buddy 派发 · 点击返回个人主对话"
                className="inline-flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 text-[11px] text-[var(--dcc-secondary)] transition-colors hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
              >
                <Sparkles size={11} className="shrink-0 text-[var(--dcc-link)]" />
                <span>由 {agentDisplayName} 派发</span>
              </button>
            )}

            {isSideChat && activeThread && (
              <SurfaceIconButton
                onClick={() => togglePinThread(activeThread.id)}
                ariaLabel={activeThread.pinned ? '移出优先事项' : '置顶为优先事项'}
                title={activeThread.pinned ? '移出优先事项' : '置顶为优先事项'}
                active={Boolean(activeThread.pinned)}
              >
                {activeThread.pinned ? <PinOff size={12.5} /> : <Pin size={12.5} />}
              </SurfaceIconButton>
            )}
          </div>

          <div className="relative flex shrink-0 items-center gap-1">
            <ThreadIssueHeaderPill
              sessionId={activeThread?.cuemeshSessionId}
              threadTitle={activeThread?.title}
              agentId={activeThread?.agentId}
            />
            <ThreadOutputsHeaderControl
              sessionId={activeThread?.cuemeshSessionId}
              turns={turns}
              onJumpToTurn={handleJumpToTurn}
            />
            <SubagentsHeaderControl parentSessionId={activeThread?.cuemeshSessionId} />
            <SurfaceIconButton
              active={callActive}
              badgeDot={callActive ? 'connected' : null}
              disabled={livePhase === 'connecting'}
              onClick={() => void handleHeaderToggleLiveCall()}
              ariaLabel={callActive ? '结束实时语音通话' : '开启实时语音通话'}
              title={livePhase === 'connecting' ? '实时语音通话连接中…' : callActive ? '实时语音通话中 · 点击挂断' : '开启实时语音通话（支持通话中切换环境）'}
              className={callActive ? '!text-[var(--dcc-connected)]' : ''}
            >
              {callActive ? <PhoneOff size={13.5} /> : <Phone size={13.5} />}
            </SurfaceIconButton>
            {activeThread && !activeThread.isDraft && turns.length > 0 && !activeThread.running && (
              <SurfaceIconButton
                onClick={() => void startFreshSession(activeThread.id)}
                ariaLabel={t('chat.startFreshBtn', 'Start Fresh')}
                title={t('chat.startFreshTooltip', 'Start Fresh — reset engine context while keeping history (Ctrl+Shift+K)')}
              >
                <RotateCcw size={13.5} />
              </SurfaceIconButton>
            )}
            <SurfaceIconButton
              onClick={() => setGoalsPanelOpen(true)}
              ariaLabel="目标"
              title="查看进行中的目标与自主推进任务"
              badgeDot={activeGoalsCount > 0 ? 'running' : null}
            >
              <CircleDot size={14} />
            </SurfaceIconButton>
            <div ref={headerMoreAnchorRef} className="inline-flex">
              <SurfaceIconButton
                active={headerMoreOpen}
                onClick={() => setHeaderMoreOpen((v) => !v)}
                ariaLabel="更多线程操作"
                title="更多线程操作"
              >
                <MoreHorizontal size={14.5} />
              </SurfaceIconButton>
            </div>
            <AnchoredPopover
              open={headerMoreOpen}
              onClose={() => setHeaderMoreOpen(false)}
              anchorRef={headerMoreAnchorRef}
              side="bottom"
              align="end"
              estimatedWidth={216}
              estimatedHeight={220}
              dataTestId="chat-header-more-menu"
              className="w-[216px] overflow-y-auto rounded-[12px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-popover)] p-1.5 text-[12px] text-[var(--dcc-secondary)]"
            >
                <button
                  type="button"
                  onClick={() => {
                    setHeaderMoreOpen(false);
                    setAgentProfileOpen(!agentProfileOpen);
                  }}
                  className="flex w-full items-center gap-2 rounded-[7px] px-2.5 py-1.5 text-left hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
                >
                  <SlidersHorizontal size={12.5} className="shrink-0" />
                  <span className="truncate">个人助理档案与设置</span>
                </button>
                {activeThread && (
                  <button
                    type="button"
                    onClick={() => {
                      setHeaderMoreOpen(false);
                      void forkThread(activeThread.id);
                    }}
                    className="flex w-full items-center gap-2 rounded-[7px] px-2.5 py-1.5 text-left hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
                  >
                    <GitFork size={12.5} className="shrink-0" />
                    <span className="truncate">从当前线程分叉支线</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setHeaderMoreOpen(false);
                    void handleCopyFullTranscript();
                  }}
                  className="flex w-full items-center gap-2 rounded-[7px] px-2.5 py-1.5 text-left hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
                >
                  <Copy size={12.5} className="shrink-0" />
                  <span className="truncate">复制完整对话 Markdown</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setHeaderMoreOpen(false);
                    const nextMode =
                      reasoningDisplayMode === 'hidden'
                        ? 'minimal'
                        : reasoningDisplayMode === 'minimal'
                          ? 'expanded'
                          : 'hidden';
                    setReasoningDisplayMode(nextMode);
                    showToast(
                      nextMode === 'hidden'
                        ? '思考过程：隐藏'
                        : nextMode === 'minimal'
                          ? '思考过程：精简摘要'
                          : '思考过程：完整展开',
                    );
                  }}
                  className="flex w-full items-center justify-between gap-2 rounded-[7px] px-2.5 py-1.5 text-left hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <Eye size={12.5} className="shrink-0" />
                    <span className="truncate">思考过程显示</span>
                  </span>
                  <span className="shrink-0 font-mono-tabular text-[10.5px] text-[var(--dcc-muted)]">
                    {reasoningDisplayMode === 'hidden'
                      ? '隐藏'
                      : reasoningDisplayMode === 'minimal'
                        ? '精简'
                        : '完整'}
                  </span>
                </button>
                <div className="my-1 border-t border-[var(--dcc-divider)]" />
                <button
                  type="button"
                  onClick={() => {
                    setHeaderMoreOpen(false);
                    setRailView('files');
                  }}
                  className="flex w-full items-center gap-2 rounded-[7px] px-2.5 py-1.5 text-left hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
                >
                  <Layers size={12.5} className="shrink-0" />
                  <span className="truncate">打开 DCC 实时场景与文件</span>
                </button>
            </AnchoredPopover>
            <SurfaceIconButton
              active={!rightPaneCollapsed}
              onClick={toggleRightPane}
              ariaLabel={rightPaneCollapsed ? '展开右侧容器' : '收起右侧容器'}
              title={rightPaneCollapsed ? '展开右侧 Diff/预览容器 (Ctrl+\\)' : '收起右侧容器 (Ctrl+\\)'}
            >
              <PanelRight size={14.5} />
            </SurfaceIconButton>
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
                className={`grid h-[46px] w-[46px] place-items-center overflow-hidden rounded-full border bg-[var(--dcc-card)] transition-colors duration-200 ${
                  agentProfileOpen
                    ? 'border-[var(--dcc-focus-border)] ring-2 ring-[var(--dcc-active)]'
                    : isAgentActive
                      ? 'border-[var(--dcc-border-strong)]'
                      : 'border-[var(--dcc-card-border)] group-hover:border-[var(--dcc-border-strong)]'
                }`}
              >
                <AssistantAvatar {...appearance} size={42} animate={chatAgentId === leadAgentId} />
              </span>
              <span
                className={`absolute bottom-0 right-0 h-2.5 w-2.5 rounded-full border-2 border-[var(--dcc-canvas)] ${
                  isAgentActive ? 'dcc-pulse bg-[#3b82f6]' : 'bg-[#22c55e]'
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
                    phase={museStatus.phase}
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
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        {/* Floating Dynamic Agent Avatar Pill perched calmly above the thread */}
        {showFloatingAgentPill && (
          <FloatingAgentPill
            appearance={appearance}
            displayName={agentDisplayName}
            statusLabel={museStatus?.label ?? t('personaStatus.idle')}
            isActive={isAgentActive}
            animate={chatAgentId === leadAgentId}
            onClick={() => setAgentProfileOpen(!agentProfileOpen)}
          />
        )}

      <div
        ref={scrollRef}
        data-dcc-slot="thread"
        className={`dcc-chat-scroll flex-1 overflow-y-auto overflow-x-hidden ${
          !rightPaneCollapsed ? 'px-3 sm:px-4 lg:px-5' : 'px-3 sm:px-5 lg:px-7'
        } ${
          showFloatingAgentPill
            ? 'pb-5 pt-[92px] sm:pb-6 sm:pt-[92px]'
            : 'py-4 sm:py-5'
        }`}
      >
        <div
          ref={contentRef}
          className={`dcc-chat-turns mx-auto w-full max-w-[min(780px,96%)] xl:max-w-[820px] ${
            chatSkin === 'compact-td' ? 'space-y-4' : 'space-y-6'
          }`}
        >
          <DurableHandoffList
            sessionId={activeThread?.cuemeshSessionId ?? null}
            includeCrossHost
            onOpenSubagentResult={(rec) => {
              if (rec.resultRef?.sessionId) {
                openSessionTab({
                  sessionId: rec.resultRef.sessionId,
                  parentSessionId: rec.resultRef.parentSessionId || activeThread?.cuemeshSessionId || '',
                  agentId: rec.targetAgentId || 'subagent',
                  title: rec.targetLabel,
                  label: rec.targetLabel,
                });
              }
            }}
            onCopySnapshotDigest={(digest) => {
              void navigator.clipboard?.writeText(digest).catch(() => undefined);
              showToast(t('handoffs.digestCopied', 'Copied read-only snapshot digest'));
            }}
          />
          {activeThread?.cuemeshSessionId === 'personal_voxy-lead' && (personalHasMore || (personalEpisodes?.length ?? 0) > 0) && (
            <div className="flex flex-col items-center gap-2 pb-1">
              {personalHasMore && (
                <button
                  type="button"
                  disabled={personalHistoryLoading}
                  aria-busy={personalHistoryLoading}
                  onClick={() => { beforePrepend(); void loadOlderPersonalTurns(); }}
                  className="inline-flex items-center gap-1.5 rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-3.5 py-1 text-[11.5px] text-[var(--dcc-secondary)] transition-colors hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
                >
                  <ChevronUp size={13} />
                  <span>{personalHistoryLoading ? t('conversationNav.loading') : t('conversationNav.older')}</span>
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
            <div className="dcc-chat-welcome flex flex-col items-center justify-center pt-12 pb-6 text-center">
              <div className="mb-3 grid h-[52px] w-[52px] place-items-center rounded-full border border-[var(--dcc-divider)] bg-[var(--dcc-card)]">
                <AssistantAvatar {...appearance} state="idle" size={44} animate />
              </div>
              <h1 className="text-[18px] font-semibold tracking-[-0.02em] text-[var(--dcc-text)]">
                你好，今天想处理什么？
              </h1>

              <div className="dcc-chat-suggestions mt-5 flex flex-wrap items-center justify-center gap-2">
                {starters.map((item) => (
                  <button
                    key={item.title}
                    type="button"
                    title={item.desc}
                    onClick={() => void sendPrompt(item.prompt)}
                    className="rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-3.5 py-1.5 text-[13px] text-[var(--dcc-secondary)] transition-colors hover:border-[var(--dcc-border-strong)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
                  >
                    {item.title}
                  </button>
                ))}
              </div>
            </div>
          )}

          {turnWindow.virtualized && turnWindow.topSpacerPx > 0 && (
            <div style={{ height: turnWindow.topSpacerPx }} aria-hidden="true" />
          )}
          {turns.slice(turnWindow.startIndex, turnWindow.endIndex).map((turn, sliceIdx) => {
            const idx = turnWindow.startIndex + sliceIdx;
            const prevTs = idx > 0 ? turns[idx - 1]?.timestamp : '';
            const showTimestamp = idx === 0 || (Boolean(turn.timestamp) && turn.timestamp !== prevTs);
            const isHighlighted =
              highlightedTurnKey === turn.id ||
              highlightedTurnKey === turn.runId ||
              highlightedTurnKey === String(idx);
            return (
              <div
                key={turn.id}
                ref={
                  turnWindow.virtualized
                    ? (node) => turnWindow.measureRow(idx, node)
                    : undefined
                }
                data-turn-id={turn.id}
                data-turn-index={idx}
                className={
                  isHighlighted
                    ? 'rounded-[12px] p-1.5 ring-2 ring-[var(--dcc-running)] transition-all'
                    : 'transition-all'
                }
              >
                <TurnItem turn={turn} sessionId={activeSessionId} showTimestamp={showTimestamp}
                  latestPortrait={turn === latestTurn && turn.agentId === leadAgentId}
                  outcome={turn === latestTurn && turn.runId && lastResult?.runId === turn.runId &&
                    lastResult.sessionId === activeSessionId ? lastResult.state : undefined} />
              </div>
            );
          })}
          {turnWindow.virtualized && turnWindow.bottomSpacerPx > 0 && (
            <div style={{ height: turnWindow.bottomSpacerPx }} aria-hidden="true" />
          )}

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
      </div>

      {/* Proactive Personal Agent Nudge Strip (New DCC, Ecosystem Hot-Updates, Daily Reflection) */}
      <ProactiveAgentCardStrip />

      {/* Bottom Calm Composer */}
      <HybridComposer embedded={embedded} submitMode={submitMode} bottomDock={bottomDock} />
    </main>
  );
}
