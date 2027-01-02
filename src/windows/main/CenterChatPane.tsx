import { DiffCodeIcon, DockLeftIcon, DockRightIcon, LayersIcon, MoreIcon, PinIcon } from '@auroraview/icons/ui';
import { cuemeshClient } from '../../api/cuemeshClient';
import { approvalKey, isDeciding } from '../../lib/approvalDecision';
import { requestDetails } from '../../lib/turnReceipt';
import { copyTextToClipboard } from '../../lib/copyTextToClipboard';
import { isBusyActivity } from '../../lib/assistantExecution';
import { AgentInputModalityBadge } from '@auroraview/agent-ui/composer-controls';
import { useConversationScroll } from '../../hooks/useConversationScroll';
import { useVirtualWindow } from '../../hooks/useVirtualWindow';
import { AgentActivityDots } from '@auroraview/agent-ui/streaming-cards';
import { ConversationGallery } from '../../components/ConversationGallery';
import { useLinkedReply } from '../../components/LinkedReplyLink';
import { ImageDownload } from '../../components/chat/ChatAttachments';
import { attachmentName, canPreviewChatPath, imageCard } from '../../lib/chatAttachments';
import { SessionImageGallery } from '../../components/SessionImageGallery';
import '../../vendor/conversation/conversation.css';
import '../../vendor/conversation/transcript.css';
import '../../vendor/conversation/dialog.css';
import '../../vendor/conversation/attachment-drop.css';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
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
  GitFork,
  Link2,
  PanelRightOpen,
  Phone,
  PhoneOff,
  PinOff,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  ShieldCheck,
  Sparkles,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { isLiveCallActive } from '@dcc-mcp/live-call/types';
import { liveCallUnavailableMessage, useLiveCallStore } from '../../stores/useLiveCallStore';
import { liveChatOptions } from './liveCallControls';
import { captureCallBinding } from '../../lib/liveCallBinding';
import { useOverlayOcclusion } from '../../lib/useOverlayOcclusion';
import { isDraftThreadId } from '../../lib/threadLifecycle';
import { WORKSPACE_ROOT_DENIED_CODE } from '../../lib/turnDiagnostic';
import { actionableFailedStepTexts, canAdoptScopedRootDenial, effectiveFailedTurnError, runtimeFailureCard, runtimeFailurePayload, selectEffectiveRuntimeError } from '../../lib/runtimeTurnDiagnostics';
import { sameSessionPolicyScope, sessionPolicyScope, useSessionPolicyStore } from '../../stores/sessionPolicy';
import { extractTurnEditedFiles } from '../../lib/workbenchNavigation';
import { playUiSound } from '../../lib/uiSounds';
import { AttachedFileCardList } from '../../components/AgUiWidgets';
import { BotGeometricAvatar } from '../../components/BotGeometricAvatar';
import { ActivityTraceDisclosure } from '../../components/chat/ActivityTraceDisclosure';
import { useThreadActivity } from './useThreadActivity';
import { TurnOutputAction, TurnOutputScope } from '../../components/chat/TurnOutputScope';
import { resolveAssistantTurnPresentation } from '../../lib/assistantTurnPresentation';
import { GeneratedImageCard } from '../../components/chat/GeneratedImageCard';
import { InlineApprovalCard } from '../../components/chat/InlineApprovalCard';
import {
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
import { FloatingAgentPill } from '../../components/ui/WorkspacePrimitives';
import { AgentSurfaceActionPill, AgentIconButton } from '@auroraview/agent-ui/surface-controls';
import { AnchoredPopover } from '../../components/ui/AnchoredPopover';
import { selectTurnAppearance, useWorkbenchAppearance } from '../../components/WorkbenchAvatar';
import { useShallow } from 'zustand/react/shallow';
import {
  resolveBotEmblemStyle,
  resolveEffectiveLayoutConfig,
  resolvePersonalSessionId,
} from '../../config/workspaceModes';
import {
  currentRunReview,
  resolveAgentDisplayName,
  resolveCurrentSurfaceSource,
  stripLeadingMetadataBlocks,
  useWorkbenchStore,
  type WorkbenchState,
} from '../../stores/useWorkbenchStore';
import type { ChatSkinId, ChatTurn, WorkbenchThread } from '../../types/workbench';
import { AttachmentDropHint, useAttachmentDropZone } from '../../vendor/conversation/AttachmentDropZone.js';
import { FocusChat } from '../../vendor/conversation/FocusChat.js';
import { AssistantMenu } from './AssistantMenu';
import './chatLayout.css';
import { HomeQuestions } from './HomeQuestions';
import { observeChatSize } from './chatScale';
import { HomeActions } from './HomeActions';
import { ComposerSnow } from './ComposerSnow';
import type { ChatLayout } from './useChatLayout';
import { formatSourceBadge } from '../../vendor/conversation/sourceBadge';
import { HybridComposer } from './HybridComposer';
import { ContextualDccQuestion, ProactiveAgentCardStrip } from '../../components/guidance/ProactiveAgentCardStrip';
import { DurableHandoffList } from '../../components/handoffs/DurableHandoffList';
import { SubagentsHeaderControl } from '../../components/subagents/SubagentSessionSplitSurface';
import {
  ThreadIssueHeaderPill,
  ThreadOutputsHeaderControl,
} from '../../components/artifacts/ThreadOutputsAndIssueControls';
import type { SubmitMode } from '../../platform/dockTheme';
import { isProactiveTurn } from '../../lib/autonomy';
import { modelChangesByTurn } from '../../stores/modelChanges';
import { ModelChangeAnnouncer, ModelChangeDivider } from '../../components/chat/ModelChangeDivider';
import { classifyTurnFailure, type TimeoutStageContext } from '../../lib/threadLifecycle';
import { panelSendFailure } from '../../stores/panelSendFailure';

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

// Tracks the single turn that currently owns browser speechSynthesis so a
// superseded turn unmounting before its async cancellation callback cannot
// stop the replacement turn's read-aloud.
let activeReadAloud: { utterance: SpeechSynthesisUtterance; release: () => void } | null = null;

const TurnItem = memo(function TurnItem({
  turn,
  portrait,
  sessionId,
  outcome,
  isLatestTurn = true,
  hasUnresolvedReview = false,
}: {
  outcome?: 'success' | 'failed';
  portrait?: boolean;
  turn: ChatTurn;
  sessionId: string;
  isLatestTurn?: boolean;
  hasUnresolvedReview?: boolean;
}) {
  const { t } = useTranslation();
  const appearance = useWorkbenchStore(useShallow((state) => selectTurnAppearance(state, turn, sessionId)));
  const linkedReply = useLinkedReply(turn, sessionId);
  const copyReceipt = async () => {
    const owner = useWorkbenchStore.getState().activeThreadId;
    try {
      const payload = await requestDetails(cuemeshClient, turn, sessionId);
      const state = useWorkbenchStore.getState();
      if (state.activeThreadId !== owner ||
          !state.threads.some(thread => thread.id === owner && thread.cuemeshSessionId === sessionId &&
            thread.turns.some(row => row.id === turn.id && row.runId === turn.runId))) return;
      await copyTextToClipboard(payload);
      state.showToast(t('chat.receiptCopied'));
    } catch {
      useWorkbenchStore.getState().showToast(t('chat.receiptFailed'));
    }
  };
  const showIdentity = useWorkbenchStore(state => turn.agentId !== state.leadAgentId);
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
    reviewRun,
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
    reviewRun: state.reviewRun,
    startFreshSession: state.startFreshSession,
    showToast: state.showToast,
  })));

  const editedFiles = useMemo(() => extractTurnEditedFiles(turn.steps), [turn.steps]);
  const presentation = resolveAssistantTurnPresentation({
    turn,
    editedFiles,
    appearanceState: appearance.state,
    outcome,
    reasoningDisplayMode,
  });
  const phase = presentation.phase;
  const sendFailure = panelSendFailure(turn);
  const [copiedKind, setCopiedKind] = useState<'reply' | 'thought' | 'user' | null>(null);
  const copyResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (copyResetTimerRef.current !== null) {
        clearTimeout(copyResetTimerRef.current);
        copyResetTimerRef.current = null;
      }
    },
    [],
  );
  const failureStageContext = useMemo<TimeoutStageContext>(() => ({
    startedAtMs: turn.startedAtMs,
    lastProgressAtMs: turn.lastProgressAtMs,
    approvalRequestedAtMs: turn.approvalRequestedAtMs,
    approvalExpiresAtMs: turn.approvalExpiresAtMs,
    nowMs: turn.failedAtMs ?? turn.lastProgressAtMs,
    cancelled: (turn.errorText || '').toLowerCase().includes('cancelled')
      || (turn.errorText || '').toLowerCase().includes('canceled'),
  }), [
    turn.errorText,
    turn.startedAtMs,
    turn.lastProgressAtMs,
    turn.failedAtMs,
    turn.approvalRequestedAtMs,
    turn.approvalExpiresAtMs,
  ]);
  const failedStepTexts = useMemo(
    () => actionableFailedStepTexts(turn),
    [turn.steps],
  );
  // Failure presence comes from confirmed terminal-failure evidence, never the
  // payload's fallback reason; a completed, streaming or content-bearing turn
  // with a recovered tool failure stays a normal reply. The card classifies the
  // selected raw error so timeout and reconciliation keep their stages.
  const failedTurnError = useMemo(() => effectiveFailedTurnError({
    errorText: turn.errorText,
    failedStepTexts,
    runStatus: outcome === 'failed' ? 'failed' : outcome || turn.runStatus,
    streaming: turn.streaming,
    hasAssistantContent: Boolean(turn.replyMarkdown?.trim() || turn.replyPictures?.length ||
      turn.steps.some(step => Boolean(step.generatedImage))),
  }), [turn.errorText, failedStepTexts, outcome, turn.runStatus, turn.streaming, turn.replyMarkdown, turn.replyPictures, turn.steps]);
  // Native extra-root rejections carry no root phrase in the run/timeline row;
  // only the bound session policy readback records the closed denial code.
  // Preserve reconciliation, uncertain outcomes, and specific classified errors.
  const genericRootFallbackEligible = useMemo(() => Boolean(
    isLatestTurn &&
    failedTurnError &&
    !sendFailure &&
    canAdoptScopedRootDenial({
      errorText: turn.errorText,
      failedStepTexts,
      hasUnresolvedReview,
    }),
  ), [isLatestTurn, failedTurnError, sendFailure, turn.errorText, failedStepTexts, hasUnresolvedReview]);
  const sessionRootDenied = useSessionPolicyStore((state) => {
    if (!genericRootFallbackEligible) return false;
    const scope = sessionPolicyScope(sessionId, turn.agentId);
    return Boolean(
      scope &&
      sameSessionPolicyScope(scope, state.state.scope) &&
      state.state.policy?.session_id === sessionId &&
      state.state.policy.sync_state === 'rejected' &&
      state.state.policy.rejection_reason === WORKSPACE_ROOT_DENIED_CODE,
    );
  });
  const cardErrorText = sessionRootDenied ? WORKSPACE_ROOT_DENIED_CODE : turn.errorText;
  const classifiedFailure = useMemo(
    () => (cardErrorText
      ? classifyTurnFailure(cardErrorText, failureStageContext)
      : null),
    [cardErrorText, failureStageContext],
  );
  const failureDiagnostics = useMemo(() => runtimeFailurePayload({
    agentId: turn.agentId,
    requestId: turn.runId || turn.id,
    errorText: cardErrorText,
    failedStepTexts,
  }), [turn.agentId, turn.runId, turn.id, cardErrorText, failedStepTexts]);
  const effectiveRuntimeError = useMemo(
    () => (sessionRootDenied
      ? WORKSPACE_ROOT_DENIED_CODE
      : selectEffectiveRuntimeError({ errorText: turn.errorText, failedStepTexts })),
    [sessionRootDenied, turn.errorText, failedStepTexts],
  );
  const runtimeFailure = useMemo(
    () => (failedTurnError
      ? runtimeFailureCard(effectiveRuntimeError, failureStageContext)
      : null),
    [failedTurnError, effectiveRuntimeError, failureStageContext],
  );
  const copyFailureDiagnostics = useCallback(() => {
    void copyTextToClipboard(JSON.stringify(failureDiagnostics, null, 2))
      .then(() => useWorkbenchStore.getState().showToast(t('chat.receiptCopied')))
      .catch(() => useWorkbenchStore.getState().showToast(t('chat.receiptFailed')));
  }, [failureDiagnostics, t]);
  const requiresRunReview = Boolean(
    failedTurnError &&
      !turn.runReviewResolved &&
      (runtimeFailure?.kind === 'reconciliation' ||
        /needs_reconciliation|unconfirmed prompt outcome/i.test(failedTurnError)),
  );
  const isWorkspaceRootDenied = !requiresRunReview && (
    sessionRootDenied ||
    runtimeFailure?.kind === 'workspace_root_denied' ||
    classifiedFailure?.kind === 'workspace_root_denied'
  );
  const failureTitle = !classifiedFailure ? '' : sendFailure?.unconfirmed
    ? [t('chat.failure.panelUnconfirmedTitle'), classifiedFailure.rawDetail].filter(Boolean).join(' · ')
    : sendFailure ? t('chat.failure.inputRejectedTitle')
      : t(classifiedFailure.titleKey, classifiedFailure.defaultTitle);
  const failureHint = !classifiedFailure ? '' : sendFailure?.unconfirmed
    ? t('chat.failure.panelUnconfirmedHint')
    : sendFailure ? sendFailure.notice || t('chat.failure.inputRejectedHint')
      : t(classifiedFailure.hintKey, classifiedFailure.defaultHint);
  const failureDetail = !isWorkspaceRootDenied && (!sendFailure || classifiedFailure?.kind === 'input_rejected')
    ? (!sendFailure && runtimeFailure?.stage
      ? runtimeFailure?.rawDetail || classifiedFailure?.rawDetail
      : classifiedFailure?.rawDetail) : undefined;

  const currentSurface = useMemo(() => resolveCurrentSurfaceSource(), []);
  const sourceBadge = formatSourceBadge(turn.source, currentSurface);
  const cleanUserText = useMemo(
    () => (turn.rawUserText ? turn.userText : stripLeadingMetadataBlocks(turn.userText || '')),
    [turn.rawUserText, turn.userText],
  );

  const inlinePictures = useMemo(() => turn.imageRefs.length
    ? turn.imageRefs.map(image => ({ id: image.id, src: image.dataUrl, alt: attachmentName(image.name) }))
    : turn.userPictures ?? [], [turn.imageRefs, turn.userPictures]);
  const referenceIds = (turn.referenceImageIds ?? []).filter(id =>
    !inlinePictures.some(picture => picture.id === id) && !turn.imageRefs.some(image => image.uploadedImageId === id));
  const [speakingReply, setSpeakingReply] = useState(false);
  // Identity of the currently active utterance. Superseded/cancelled utterances
  // must not flip `speakingReply` after a replacement has started speaking.
  const activeUtteranceRef = useRef<SpeechSynthesisUtterance | null>(null);
  useEffect(() => () => {
    const utter = activeUtteranceRef.current;
    if (!utter) return;
    activeUtteranceRef.current = null;
    if (activeReadAloud?.utterance === utter) {
      activeReadAloud = null;
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }
    }
  }, []);
  const [speechRate, setSpeechRate] = useState<number>(() => {
    try {
      const saved = Number(window.localStorage.getItem('dcc.tts.rate'));
      return [0.85, 1, 1.25, 1.5, 2].includes(saved) ? saved : 1;
    } catch {
      return 1;
    }
  });
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  useOverlayOcclusion(moreMenuOpen);
  const moreMenuBtnRef = useRef<HTMLButtonElement | null>(null);
  const [showAllEditedFiles, setShowAllEditedFiles] = useState(false);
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
    // Release any superseded turn's ownership synchronously before cancelling,
    // so its unmount cleanup cannot cancel this replacement utterance.
    const previous = activeReadAloud;
    activeReadAloud = null;
    previous?.release();
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(clean.slice(0, 2400));
    utter.lang = /[\u4e00-\u9fff]/.test(clean) ? 'zh-CN' : 'en-US';
    utter.rate = rate;
    const release = () => {
      if (activeUtteranceRef.current === utter) {
        activeUtteranceRef.current = null;
        setSpeakingReply(false);
      }
    };
    activeUtteranceRef.current = utter;
    activeReadAloud = { utterance: utter, release };
    const clearIfCurrent = () => {
      if (activeReadAloud?.utterance === utter) activeReadAloud = null;
      release();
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
      const utter = activeUtteranceRef.current;
      activeUtteranceRef.current = null;
      if (utter && activeReadAloud?.utterance === utter) {
        activeReadAloud = null;
        window.speechSynthesis.cancel();
      }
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
    try {
      await copyTextToClipboard(text);
      if (copyResetTimerRef.current !== null) {
        clearTimeout(copyResetTimerRef.current);
        copyResetTimerRef.current = null;
      }
      setCopiedKind(kind);
      showToast(t('toast.copied'));
      copyResetTimerRef.current = setTimeout(() => {
        copyResetTimerRef.current = null;
        setCopiedKind(null);
      }, 1400);
    } catch {
      if (copyResetTimerRef.current !== null) {
        clearTimeout(copyResetTimerRef.current);
        copyResetTimerRef.current = null;
      }
      setCopiedKind(null);
      showToast(t('toast.copyFailed', 'Failed to copy to clipboard'));
    }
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
    <article data-turn-anchor={turn.runId || turn.id} className={`dcc-chat-turn group ${chatSkin === 'compact-td' ? 'space-y-2' : 'space-y-3'}`}>
      {/* 1. User Message Card (Skin-aware tail geometry + clean RichMarkdown + Antigravity side quick-actions) */}
      {(cleanUserText || turn.fileRefs.length > 0 || inlinePictures.length > 0 || referenceIds.length > 0) && (
        <div className="group/user flex flex-col items-end gap-1.5">
          {turn.localUnsent && <span role="status" className="text-[11px] text-[var(--dcc-muted)]">
            {t('accessReview.notSent')}
          </span>}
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
              {inlinePictures.length > 0 && <ConversationGallery pictures={inlinePictures}
                    actions={({ src, alt, id }) => {
                      const image = turn.imageRefs.find(item => item.id === id);
                      return <>
                        {image && <span role="status" className="min-w-0 truncate text-xs">
                          {image.mimeType} · {Math.ceil(imageCard(image).sizeBytes! / 1024)} KB
                          {image.uploadState && ' · ' + t(image.uploadState === 'failed'
                            ? 'chat.attachments.uploadFailed' : `chat.attachments.${image.uploadState}`)}
                        </span>}
                        <ImageDownload src={src} name={alt} />
                        <button type="button" className="shrink-0 whitespace-nowrap"
                          onClick={() => openMediaInRightPane(src, alt, 'image')}>{t('chat.compareImage')}</button>
                      </>;
                    }} />}
              {referenceIds.length > 0 && <SessionImageGallery key={JSON.stringify([turn.inputOwner?.connection, sessionId, referenceIds])} sessionId={sessionId}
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

          {cleanUserText && (
            <div className="flex max-w-[92%] justify-end sm:max-w-[84%]">
              <div
                style={{ borderRadius: 'var(--dcc-user-radius, 16px)' }}
                data-dcc-slot="message"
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
          )}

          {(cleanUserText ||
            (reasoningDisplayMode === 'hidden' &&
              !turn.errorText &&
              Boolean(turn.replyMarkdown?.trim() || turn.replyPictures?.length))) && (
            <div
              data-testid={cleanUserText ? 'user-message-actions' : undefined}
              className="flex items-center justify-end gap-1 pr-0.5 text-[var(--dcc-muted)]"
            >
              {cleanUserText && (
                <>
                  <TurnOutputAction />
                  <button
                    type="button"
                    onClick={() => setQuotedSelection(cleanUserText.slice(0, 140))}
                    title={t('chat.quoteReply')}
                    aria-label={t('chat.quoteReply')}
                    data-testid="user-message-quote"
                    className="grid h-6 w-6 shrink-0 place-items-center rounded-md whitespace-nowrap transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--dcc-border-strong)]"
                  >
                    <CornerUpLeft size={11.5} />
                  </button>
                  <button
                    type="button"
                    onMouseDown={event => event.preventDefault()}
                    onClick={() => copyText(cleanUserText, 'user')}
                    title={copiedKind === 'user' ? t('chat.copied') : t('chat.copyMessage', 'Copy')}
                    aria-label={copiedKind === 'user' ? t('chat.copied') : t('chat.copyMessage', 'Copy')}
                    data-testid="user-message-copy"
                    className="grid h-6 w-6 shrink-0 place-items-center rounded-md whitespace-nowrap transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--dcc-border-strong)]"
                  >
                    {copiedKind === 'user' ? <Check size={11.5} /> : <Copy size={11.5} />}
                  </button>
                </>
              )}
              {reasoningDisplayMode === 'hidden' && (
                <div role="status" aria-live="polite" className="min-h-0">
                  {!turn.errorText && Boolean(turn.replyMarkdown?.trim() || turn.replyPictures?.length) && (
                    <div
                      data-testid="chat-read-receipt"
                      className="pl-0.5 text-[10.5px] leading-none text-[var(--dcc-muted)] select-none whitespace-nowrap"
                    >
                      {t('chat.readReceipt', '已读')}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* 2. Assistant Turn — Guarded so interrupted/superseded empty turns never render ghost avatar rows */}
      {(() => {
        if (turn.localUnsent) return null;
        if (!presentation.hasAssistantBody) {
          return null;
        }

        const hasRunningTool = turn.steps.some((st) => st.status === 'running' && !st.id.startsWith('step_cuemesh_'));
        const preDeltaLabel = turn.streaming && !turn.reconnecting && !turn.replyMarkdown && !hasRunningTool
          ? turn.runStage === 'queued'
            ? t('chat.activity.queued')
            : turn.runStage === 'connecting'
              ? t('chat.activity.connecting')
              : turn.runStage === 'awaiting_output'
                ? t('chat.activity.awaitingOutput')
                : undefined
          : undefined;

        return (
      <div data-assistant-turn="true" aria-label={agentName} className="min-w-0 space-y-1.5">
        {!cleanUserText && <TurnOutputAction />}
        {(portrait || showIdentity) && <div className="dcc-speaker">
          <AssistantAvatar {...appearance} state={phase} size={portrait ? 36 : 18}
            animate={portrait && (turn.streaming || !!outcome)} history={!portrait || (!turn.streaming && !outcome)}
            className="shrink-0 object-contain" />
          <span className="min-w-0 truncate">{agentName}</span>
        </div>}
        {presentation.showStatusPill && (
            <span
              role="status"
              data-turn-status={turn.reconnecting ? 'reconnecting' : turn.interrupted ? 'cancelled' : (preDeltaLabel ? turn.runStage : phase)}
              className={turn.reconnecting || turn.interrupted || phase === 'waiting' || phase === 'failed'
                ? 'dcc-reply-state' : 'sr-only'}
            >
              {turn.reconnecting ? t('chat.activity.reconnecting') : turn.interrupted
                ? t('chat.activity.cancelled') : (preDeltaLabel ?? t(`personaStatus.${phase}`))}
            </span>
          )}
        {reasoningDisplayMode === 'hidden' ? (
          presentation.showTypingIndicator ? (
            <div
              aria-hidden="true"
              data-testid="muse-typing-indicator"
              className="inline-flex items-center rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-3.5 py-2.5 text-[var(--dcc-muted)] select-none"
            >
              <AgentActivityDots variant="typing" />
            </div>
          ) : presentation.showFailureCard && !sendFailure ? (
            <div
              role="alert"
              aria-live="polite"
              data-testid={!outcome && !failedTurnError ? 'muse-failed-indicator' : 'failed-turn-recovery-card'}
              className="mt-1.5 rounded-[11px] border border-[var(--dcc-border-strong)] border-l-[3px] border-l-[var(--dcc-failed)] bg-[var(--dcc-pane)] px-3.5 py-2.5 text-[12.5px] text-[var(--dcc-text)]"
            >
              <div className="flex items-start gap-2.5">
                <AlertCircle size={15} className="mt-0.5 shrink-0 text-[var(--dcc-failed)]" />
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="font-medium leading-snug text-[var(--dcc-text)]">
                    {isWorkspaceRootDenied
                      ? t('chat.failure.workspaceRootDeniedTitle', 'Extra writable root is not allowed')
                      : t('chat.failure.runtimeTitle', t('chat.runFailedCompact', '执行失败，请重试'))}
                  </div>
                  <div className="text-[11.5px] leading-relaxed text-[var(--dcc-secondary)]">
                    {t(
                      isWorkspaceRootDenied
                        ? 'chat.failure.workspaceRootDeniedHint'
                        : (runtimeFailure?.hintKey ?? 'chat.failure.runtimeHiddenHint'),
                      t('chat.failure.genericHint'),
                    )}
                  </div>
                  {!isWorkspaceRootDenied && (
                    <div className="flex flex-wrap items-center gap-1.5 pt-1">
                      {requiresRunReview ? (
                        <button
                          type="button"
                          data-testid="review-run-status"
                          onClick={() => void reviewRun(turn.id)}
                          className="inline-flex h-[26px] shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-[var(--dcc-ink-btn)] px-2.5 text-[11.5px] font-medium text-[var(--dcc-ink-btn-fg)] transition-opacity hover:opacity-90"
                        >
                          <ShieldCheck size={11.5} className="shrink-0" />
                          <span>{t('chat.failure.reviewBtn', 'Review task status')}</span>
                        </button>
                      ) : (
                        Boolean(failedTurnError) && (runtimeFailure?.canRetry !== false || Boolean(turn.errorText)) && (
                          <button
                            type="button"
                            onClick={() => void retryFailedTurn(turn.id)}
                            className="inline-flex h-[26px] shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-[var(--dcc-ink-btn)] px-2.5 text-[11.5px] font-medium text-[var(--dcc-ink-btn-fg)] transition-opacity hover:opacity-90"
                          >
                            <RotateCcw size={11.5} className="shrink-0" />
                            <span>{t('chat.failure.retryBtn', 'Retry')}</span>
                          </button>
                        )
                      )}
                      {Boolean(failedTurnError) && !requiresRunReview && (
                        <button
                          type="button"
                          data-testid="copy-failure-diagnostics"
                          onClick={copyFailureDiagnostics}
                          className="inline-flex h-[26px] shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 text-[11.5px] text-[var(--dcc-secondary)] transition-colors hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
                        >
                          <Copy size={11.5} className="shrink-0" />
                          <span>{t('chat.failure.copyDiagnostics', 'Copy diagnostics')}</span>
                        </button>
                      )}
                      {Boolean(failedTurnError) && !turn.errorText && runtimeFailure?.suggestFreshStart !== false && (
                        <button
                          type="button"
                          onClick={() => void startFreshSession()}
                          className="inline-flex h-[26px] shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 text-[11.5px] text-[var(--dcc-secondary)] transition-colors hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
                        >
                          <span>{t('chat.startFreshBtn', 'Start Fresh')}</span>
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </div>
          ) : null
        ) : presentation.showTrace ? (
          <ActivityTraceDisclosure
            sessionId={sessionId}
            runKey={turn.runId || turn.id}
            interrupted={turn.interrupted}
            thoughtDurationSec={turn.streaming ? undefined : turn.thoughtDurationSec}
            steps={turn.steps}
            activity={phase}
            streaming={turn.streaming}
            pendingLabel={preDeltaLabel}
            lastProgressSummary={!turn.replyMarkdown ? turn.lastProgressSummary : undefined}
            displayMode={reasoningDisplayMode}
            requiresApproval={phase === 'waiting' && !turn.interrupted}
            onOpenWebLink={(url, label) => openBrowserTab(url, label)}
          />
        ) : null}

        {presentation.showReply && (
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
                linkedReply={linkedReply}
                actionScope={sessionId + ':' + turn.id}
                pictures={turn.replyPictures}
                streaming={turn.streaming}
                onOpenFile={async (filePath, options) => {
                  const isDecodedPath = options?.isDecodedPath ?? true;
                  const media = resolvePreviewableMediaUrl(filePath, { isDecodedPath });
                  if (media) {
                    openMediaInRightPane(
                      media.url,
                      filePath.split(/[/\\]/).pop() || 'Media',
                      media.kind,
                      filePath,
                    );
                    return;
                  }
                  await openFileInRightPane(filePath, undefined, { isDecodedPath });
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
                    void sendPrompt(choiceText, undefined, { preservePendingInputs: true });
                  } else {
                    setComposerText(choiceText);
                    showToast('已将选项填入对话框，可补充说明后发送');
                  }
                }}
              />
            )}

            {(presentation.showReply || presentation.showTrace) && failedTurnError && (classifiedFailure || runtimeFailure) && (
              <div
                data-testid="failed-turn-recovery-card"
                role="alert"
                className="mt-2 rounded-[11px] border border-[var(--dcc-border-strong)] border-l-[3px] border-l-[var(--dcc-failed)] bg-[var(--dcc-pane)] px-3.5 py-2.5 text-[12.5px] text-[var(--dcc-text)]"
              >
                <div className="flex items-start gap-2.5">
                  <AlertCircle size={15} className="mt-0.5 shrink-0 text-[#ef4444]" />
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="font-medium leading-snug text-[var(--dcc-text)]">
                      {!sendFailure && runtimeFailure
                        ? t(runtimeFailure.titleKey, runtimeFailure.defaultTitle)
                        : failureTitle}
                    </div>
                    <div className="text-[11.5px] leading-relaxed text-[var(--dcc-secondary)]">
                      {!sendFailure && runtimeFailure
                        ? t(runtimeFailure.hintKey, runtimeFailure.defaultHint)
                        : failureHint}
                    </div>
                    {(!isWorkspaceRootDenied || Boolean(sendFailure)) && (
                      <div className="flex flex-wrap items-center gap-1.5 pt-1">
                        {sendFailure ? (
                          <button
                            type="button"
                            onClick={() => useWorkbenchStore.getState().dismissPanelSendFailure(turn.id)}
                            className="inline-flex h-[26px] shrink-0 items-center whitespace-nowrap rounded-full border border-[var(--dcc-border-strong)] px-2.5 text-[11.5px] hover:bg-[var(--dcc-active)]"
                          >
                            {t(sendFailure.unconfirmed ? 'chat.runReview.confirm' : 'chat.failure.dismissSendFailure')}
                          </button>
                        ) : requiresRunReview ? (
                          <button
                            type="button"
                            data-testid="review-run-status"
                            onClick={() => void reviewRun(turn.id)}
                            className="inline-flex h-[26px] shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-[var(--dcc-ink-btn)] px-2.5 text-[11.5px] font-medium text-[var(--dcc-ink-btn-fg)] transition-opacity hover:opacity-90"
                          >
                            <ShieldCheck size={11.5} className="shrink-0" />
                            <span>{t('chat.failure.reviewBtn', '核对任务状态')}</span>
                          </button>
                        ) : runtimeFailure?.canRetry && !requiresRunReview && Boolean(failedTurnError) && (
                          <button
                            type="button"
                            onClick={() => void retryFailedTurn(turn.id)}
                            className="inline-flex h-[26px] shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-[var(--dcc-ink-btn)] px-2.5 text-[11.5px] font-medium text-[var(--dcc-ink-btn-fg)] transition-opacity hover:opacity-90"
                          >
                            <RotateCcw size={11.5} className="shrink-0" />
                            <span>{t('chat.failure.retryBtn', 'Retry')}</span>
                          </button>
                        )}
                        {!sendFailure && !isWorkspaceRootDenied && failedTurnError && Boolean(effectiveRuntimeError) &&
                          (runtimeFailure?.stage || !classifiedFailure) && (
                          <button
                            type="button"
                            data-testid="copy-failure-diagnostics"
                            onClick={copyFailureDiagnostics}
                            className="inline-flex h-[26px] shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 text-[11.5px] text-[var(--dcc-secondary)] transition-colors hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
                          >
                            <Copy size={11.5} className="shrink-0" />
                            <span>{t('chat.failure.copyDiagnostics', 'Copy diagnostics')}</span>
                          </button>
                        )}
                        {!sendFailure && runtimeFailure?.suggestFreshStart && (
                          <button
                            type="button"
                            onClick={() => void startFreshSession()}
                            className="inline-flex h-[26px] shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 text-[11.5px] text-[var(--dcc-secondary)] transition-colors hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)]"
                          >
                            <span>{t('chat.startFreshBtn', 'Start Fresh')}</span>
                          </button>
                        )}
                      </div>
                    )}
                    {failureDetail && (
                      <details className="pt-1 text-[11px] text-[var(--dcc-muted)]">
                        <summary className="cursor-pointer select-none hover:text-[var(--dcc-secondary)]">
                          {t('chat.failure.detailsToggle', 'Technical details')}
                        </summary>
                        <pre className="mt-1 max-h-[120px] overflow-auto whitespace-pre-wrap break-all rounded-[7px] border border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] px-2 py-1.5 font-mono-tabular text-[10.5px] text-[var(--dcc-secondary)]">
                          {failureDetail}
                        </pre>
                      </details>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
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
                <DiffCodeIcon decorative size={12} strokeWidth={1.65} className="shrink-0" />
                <span>查看变更</span>
              </button>
            </div>
            <div className="divide-y divide-[var(--dcc-divider)]/60">
              {(showAllEditedFiles ? editedFiles : editedFiles.slice(0, 4)).map((file) => (
                <button
                  key={file.path}
                  type="button"
                  disabled={!canPreviewChatPath(file.path)}
                  onClick={() => void openFileInRightPane(file.path, attachmentName(file.name || file.path))}
                  className="flex w-full items-center justify-between gap-2 px-3.5 py-2 text-left text-[12px] transition-colors hover:bg-[var(--dcc-hover)]"
                >
                  <span className="flex min-w-0 flex-1 items-center gap-2">
                    <FileCode2 size={13} strokeWidth={1.6} className="shrink-0 text-[var(--dcc-muted)]" />
                    <span className="min-w-0 truncate font-mono-tabular text-[11.5px] text-[var(--dcc-secondary)]">
                      {attachmentName(file.name || file.path)}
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

        {!turn.streaming && (turn.replyMarkdown || turn.errorText) && (
          <div className="dcc-reply-actions" role="group" aria-label={t('replyActions.title')}
            data-active={moreMenuOpen || speakingReply || !!copiedKind || undefined}>
            <button
              type="button"
              onMouseDown={event => event.preventDefault()}
              onClick={() => copyText(
                turn.replyMarkdown || [failureTitle, failureHint, failureDetail].filter(Boolean).join('\n'),
                'reply',
              )}
              aria-label={copiedKind === 'reply' ? t('chat.copied') : t('chat.copyReply')}
              title={copiedKind === 'reply' ? t('chat.copied') : t('chat.copyReply')}
            >
              {copiedKind === 'reply' ? <Check size={16} /> : <Copy size={16} />}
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
                aria-label={t('replyActions.handoff')} title={t('replyActions.handoff')}
              >
                <FileCode2 size={16} />
              </button>
            )}

            {turn.replyMarkdown && (
              <>
                <button
                  type="button"
                  onClick={() => toggleReadAloud(turn.replyMarkdown)}
                  aria-pressed={speakingReply}
                  aria-label={t(speakingReply ? 'replyActions.stop' : 'replyActions.read')}
                  title={t(speakingReply ? 'replyActions.stop' : 'replyActions.read')}
                  className={`inline-flex h-7 w-7 items-center justify-center rounded-md transition-colors ${
                    speakingReply
                      ? 'bg-[var(--dcc-active)] text-[var(--dcc-text)]'
                      : 'hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
                  }`}
                >
                  {speakingReply ? <VolumeX size={16} /> : <Volume2 size={16} />}
                </button>
                {(speakingReply || speechRate !== 1) && <button
                  type="button"
                  data-testid="turn-tts-rate-btn"
                  onClick={() => cycleSpeechRate(turn.replyMarkdown)}
                  title={t('replyActions.rate')} aria-label={t('replyActions.rate') + ' ' + speechRate + '×'}
                  className={`inline-flex h-6 items-center whitespace-nowrap rounded-md px-1.5 font-mono-tabular text-[10.5px] transition-colors ${
                    speakingReply || speechRate !== 1
                      ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                      : 'text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
                  }`}
                >
                  {speechRate}×
                </button>}
              </>
            )}

            <div className="relative">
              <button
                ref={moreMenuBtnRef}
                type="button"
                onClick={() => setMoreMenuOpen((v) => !v)}
                aria-expanded={moreMenuOpen}
                aria-haspopup="dialog"
                aria-label={t('replyActions.more')} title={t('replyActions.more')}
                className={`inline-flex h-7 w-7 items-center justify-center rounded-md transition-colors ${
                  moreMenuOpen
                    ? 'bg-[var(--dcc-active)] text-[var(--dcc-text)]'
                    : 'hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
                }`}
              >
                <MoreIcon decorative size={16} />
              </button>

              <AnchoredPopover
                open={moreMenuOpen} role="dialog" ariaLabel={t('replyActions.more')}
                onClose={() => setMoreMenuOpen(false)}
                anchorRef={moreMenuBtnRef}
                side="top"
                align="start"
                estimatedWidth={206}
                estimatedHeight={214}
                fitAvailable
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
                    <span>{t('replyActions.fork')}</span>
                  </button>
                  <button
                    type="button"
                    data-testid="turn-copy-request-id"
                    onMouseDown={event => event.preventDefault()}
                    onClick={() => {
                      setMoreMenuOpen(false);
                      void copyReceipt();
                    }}
                    className="flex w-full items-center gap-2 whitespace-nowrap rounded-[8px] px-2.5 py-1.5 text-left transition-colors hover:bg-[var(--dcc-hover)]"
                  >
                    <Copy size={13} className="shrink-0 text-[var(--dcc-secondary)]" />
                    <span>{t('chat.copyReceipt')}</span>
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
                      <span>{t('replyActions.expand')}</span>
                    </button>
                  )}
                  {turn.replyMarkdown && !speakingReply && speechRate === 1 && (
                    <button type="button" data-testid="turn-tts-rate-btn"
                      onClick={() => { cycleSpeechRate(turn.replyMarkdown); setMoreMenuOpen(false); }}
                      className="flex w-full items-center gap-2 whitespace-nowrap rounded-[8px] px-2.5 py-1.5 text-left hover:bg-[var(--dcc-hover)]">
                      <Volume2 size={13} /><span>{t('replyActions.rate')}</span><span className="ml-auto">1×</span>
                    </button>
                  )}
                  {(turn.timestamp || turn.runId) && (
                    <div className="dcc-reply-meta">
                      {turn.timestamp && <time>{turn.timestamp}</time>}
                      {turn.runId && <code>{turn.runId.slice(-8)}</code>}
                    </div>
                  )}
              </AnchoredPopover>
            </div>
          </div>
        )}
      </div>
        );
      })()}
    </article>
  );
});

function acceptsAttachmentDrop(state: WorkbenchState, thread: WorkbenchThread | null) {
  if (state.bootstrapPhase !== 'ready' || !state.cuemeshOnline ||
      state.liveRosterRevision !== cuemeshClient.getConnectionRevision()) return false;
  // An empty welcome pane can start a draft. A stale selection cannot target the fallback thread.
  if (state.activeThreadId && state.activeThreadId !== thread?.id) return false;
  if (thread && (thread.running || currentRunReview(thread) ||
      state.pendingApprovalsBySession[thread.cuemeshSessionId]?.length)) return false;
  const recipient = thread?.agentId || state.activeAgentId || state.leadAgentId;
  if (!recipient || state.runtimeChangePending || state.pendingModelWrite === recipient ||
      state.cuemeshAgents.find(agent => agent.id === recipient)?.can_chat === false) return false;
  return !state.pendingFiles.some(file => file.readState === 'reading') &&
    !state.pendingImages.some(image => image.uploadState === 'uploading');
}

export function CenterChatPane({ embedded = false, mobile = false, submitMode, bottomDock, chat, compactHeader: requestedCompact }: {
  chat?: ChatLayout;
  compactHeader?: boolean;
  mobile?: boolean;
  embedded?: boolean;
  submitMode?: SubmitMode;
  bottomDock?: boolean;
} = {}) {
  const { t } = useTranslation();
  const workbench = useWorkbenchStore();
  const {
    workspaceMode,
    layoutOverrides,
    chatSkin,
    chatTextSize,
    reasoningDisplayMode,
    voiceListening,
    navHistory,
    navHistoryIndex,
    threads,
    activeThreadId,
    instances,
    sidebarCollapsed: storedSidebarCollapsed,
    rightPaneCollapsed: storedRightCollapsed,
    composerText,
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
    toggleSidebar: toggleStoredSidebar,
    toggleRightPane: toggleStoredRight,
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
    openSessionTab,
    sendPrompt,
    startFreshSession,
    syncPersonalTimeline,
    loadOlderPersonalTurns,
    pendingApprovalsBySession,
    resolvingApprovalIds,
    refreshSessionApprovals,
    resolvePendingApproval,
  } = workbench;
  const sidebarCollapsed = chat ? !chat.expanded : storedSidebarCollapsed;
  const showSidebarOpener = sidebarCollapsed && !chat?.compactRail && !chat?.restoreInTitlebar;
  const rightPaneCollapsed = chat ? !chat.rightOpen : storedRightCollapsed;
  const toggleSidebar = chat?.toggleSidebar ?? toggleStoredSidebar;
  const toggleRightPane = chat?.toggleRightPane ?? toggleStoredRight;
  const headerVisible = (!embedded || !!chat) && !mobile && (chat?.headerOpen ?? true);

  const effectiveLayout = useMemo(
    () => resolveEffectiveLayoutConfig(workspaceMode, layoutOverrides),
    [workspaceMode, layoutOverrides],
  );

  const paneRef = useRef<HTMLElement>(null);
  const [narrowPane, setNarrowPane] = useState(false);
  const adaptiveMuseHeader =
    requestedCompact === undefined && !embedded && !mobile && workspaceMode === 'muse' && !effectiveLayout.minimalPersonalHeader;
  const compactHeader = requestedCompact ?? (adaptiveMuseHeader && narrowPane);
  const trackChatSize = adaptiveMuseHeader || !!chat;
  useLayoutEffect(() => {
    const pane = paneRef.current;
    if (!pane || !trackChatSize) return;
    // The preview splitter can change the chat width without resizing the window.
    const measure = observeChatSize(pane, setNarrowPane);
    measure();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(pane);
    return () => observer.disconnect();
  }, [trackChatSize]);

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
  const visibleTurns = useMemo(
    () => (activeThread?.turns ?? []).filter((turn) => !isProactiveTurn(turn)),
    [activeThread?.turns],
  );
  const { turns, status: activityHistory } = useThreadActivity(activeThread, visibleTurns, workbench.liveRosterRevision,
    workbench.cuemeshOnline && reasoningDisplayMode !== 'hidden');
  const activeSessionId = activeThread?.cuemeshSessionId ?? '';
  const connection = cuemeshClient.getConnectionRevision();
  const lastChange = workbench.modelChanges?.at(-1);
  const announcement = lastChange && lastChange.connection === connection &&
    lastChange.session === activeSessionId && lastChange.agent === activeThread?.agentId ? lastChange : undefined;
  const changesByTurn = useMemo(
    () => modelChangesByTurn(workbench.modelChanges, activeThread, connection),
    [workbench.modelChanges, activeThread, connection],
  );
  const pendingApprovals = useMemo(
    () => (activeSessionId ? (pendingApprovalsBySession[activeSessionId] ?? []) : []),
    [activeSessionId, pendingApprovalsBySession],
  );
  const showWelcome = !turns.length && !pendingApprovals.length && !activeThread?.running;
  const latestTurn = turns.length > 0 ? turns[turns.length - 1] ?? null : null;
  const appearance = useWorkbenchAppearance(chatAgentId);
  const isAgentActive = isBusyActivity(appearance.state);
  const dropActive = useAttachmentDropZone(paneRef, {
    enabled: acceptsAttachmentDrop(workbench, activeThread),
    owner: JSON.stringify([activeThread?.id, chatAgentId, workbench.draftGeneration]),
    onFiles: workbench.attachNativeFileList,
    onUnavailable: () => showToast(t('chat.attachments.transferUnavailable')),
  });
  const museStatus = resolveMuseMicroStatus(appearance.state, isSideChat ? 0 : activeLanes.length);
  const agentDisplayName = resolveAgentDisplayName({
    runtimeConfig, personalMemory, cuemeshAgents, leadAgentId,
  }, chatAgentId);
  const activeBotEmblem = useMemo(
    () => resolveBotEmblemStyle(activeAgentObj?.id || activeAgentId || leadAgentId),
    [activeAgentObj?.id, activeAgentId, leadAgentId],
  );
  const activeGoalsCount = (personalMemory?.autonomy_tasks ?? []).filter(
    (t) => t.status !== 'completed',
  ).length;
  const memoryLabel = t('conversationNav.memory');
  const memoryLines = personalMemoryGauge?.lines;
  const memoryLimit = personalMemoryGauge?.max_lines;
  const memoryCount = Number.isSafeInteger(memoryLines) && memoryLines >= 0
    ? `${memoryLines}/${Number.isSafeInteger(memoryLimit) && memoryLimit > 0 ? memoryLimit : 200}`
    : null;
  const livePhase = useLiveCallStore((s) => s.phase);
  const toggleStoreLiveCall = useLiveCallStore((s) => s.toggleCall);
  const callActive = isLiveCallActive(livePhase);
  const landing = showWelcome && chat?.fresh && !callActive;
  // Serialize header call starts: the store guard only checks `activeDial`,
  // which stays null while dialing, so two quick clicks could open two calls.
  const headerCallBusyRef = useRef(false);
  const [dccPickerRequest, setDccPickerRequest] = useState<{ anchor: React.RefObject<HTMLButtonElement | null> }>();
  const [headerMoreOpen, setHeaderMoreOpen] = useState(false);
  const headerMoreAnchorRef = useRef<HTMLDivElement | null>(null);
  useOverlayOcclusion(headerMoreOpen);
  const canGoBack = navHistoryIndex > 0;
  const canGoForward = navHistoryIndex < navHistory.length - 1;
  const showFloatingAgentPill =
    headerVisible && !compactHeader && !chat?.minimal && workspaceMode === 'studio' && turns.length > 0 && rightPaneCollapsed;

  const handleHeaderToggleLiveCall = async () => {
    // Guard before the first await and release in `finally`, covering draft
    // materialization too. A second click during dialing is ignored.
    if (headerCallBusyRef.current || livePhase === 'connecting') return;
    headerCallBusyRef.current = true;
    try {
      if (callActive) {
        await useLiveCallStore.getState().hangUp();
        return;
      }
      const unavailable = liveCallUnavailableMessage();
      if (unavailable) {
        showToast(unavailable);
        return;
      }
      const binding = captureCallBinding(useWorkbenchStore.getState);
      if (!binding) {
        showToast(t('chat.dccTargetUnavailable'));
        return;
      }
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
        binding,
        agentId: activeThread?.agentId || leadAgentId || 'voxy-lead',
        ...liveChatOptions(sessionId),
        context: `Agent: ${agentDisplayName}`,
      }).catch((err: unknown) => {
        showToast(err instanceof Error ? err.message : String(err));
      });
    } finally {
      headerCallBusyRef.current = false;
    }
  };

  const copyConversationText = async (text: string, successKey: 'toast.copied' | 'handoffs.digestCopied') => {
    try {
      await copyTextToClipboard(text);
    } catch {
      showToast(t('toast.copyFailed'));
      return;
    }
    showToast(t(successKey));
  };

  const handleCopyFullTranscript = async () => {
    const md = turns
      .map((item) => {
        const parts: string[] = [];
        const userText = item.rawUserText
          ? item.userText
          : stripLeadingMetadataBlocks(item.userText || '');
        if (userText.trim()) parts.push(`## User\n\n${userText}`);
        if (item.replyMarkdown?.trim()) parts.push(`## ${agentDisplayName}\n\n${item.replyMarkdown}`);
        return parts.join('\n\n');
      })
      .filter(Boolean)
      .join('\n\n---\n\n');
    if (!md) {
      showToast('当前会话暂无可复制内容');
      return;
    }
    await copyConversationText(md, 'toast.copied');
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

  useEffect(() => {
    if (highlightedTurnIdx === null || highlightedTurnIdx < 0 || !highlightedTurnKey) return;
    const timer = window.setTimeout(() => setHighlightedTurnKey(null), 2400);
    const row = contentRef.current?.querySelector('[data-turn-index="' + highlightedTurnIdx + '"]');
    row?.scrollIntoView({ block: 'center', behavior: 'instant' });
    return () => window.clearTimeout(timer);
  }, [highlightedTurnIdx, highlightedTurnKey]);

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
    if (!el && target.turnAnchor) {
      setHighlightedTurnKey(target.turnAnchor);
      return;
    }
    if (el) {
      const key =
        el.getAttribute('data-turn-id') ||
        el.getAttribute('data-turn-anchor') ||
        (typeof target.turnIndex === 'number' ? String(target.turnIndex) : null);
      if (key) setHighlightedTurnKey(key);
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
    <main ref={paneRef} data-conversation-start={showWelcome && !embedded && !bottomDock ? true : undefined}
      data-creative-home={landing || undefined}
      data-session-id={activeSessionId || undefined}
      data-conversation-display={reasoningDisplayMode}
      data-activity-history={activityHistory}
      data-session-draft={activeThread?.isDraft ? 'true' : 'false'}
      className="dcc-chat-pane relative flex min-w-0 flex-1 flex-col overflow-hidden bg-[var(--dcc-canvas)]">
      <AttachmentDropHint active={dropActive} />
      {/* Mode-Aware Top Header: Muse Minimal | Grok Bots Identity | Engineering Thread Bar */}
      {!headerVisible ? null : effectiveLayout.minimalPersonalHeader || compactHeader ? (
        <header className="dcc-chat-header grid h-[48px] shrink-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-1.5 border-b border-[var(--dcc-divider)] px-3 select-none sm:px-4">
          {/* Left: Clean Sidebar Toggle + Back to Main Chat when inside a Side Chat */}
          <div className="flex shrink-0 items-center gap-1">
            {showSidebarOpener && (
              <button
                type="button"
                data-sidebar-toggle
                onClick={toggleSidebar}
                onMouseDown={event => event.preventDefault()}
                title={t('conversationNav.open') + ' (Ctrl+B)'}
                aria-label={t('conversationNav.open')}
                className="grid h-[28px] w-[28px] shrink-0 place-items-center rounded-[7px] text-[var(--dcc-muted)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
              >
                <DockLeftIcon decorative size={14.5} />
              </button>
            )}
            {isSideChat && !landing && (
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

          <AssistantMenu title={isSideChat ? activeThread?.title || agentDisplayName : agentDisplayName}
            onProfile={() => setAgentProfileOpen(!agentProfileOpen)}
            onDcc={(anchor) => setDccPickerRequest({ anchor })}>
            <AssistantAvatar {...appearance} size={24} animate={chatAgentId === leadAgentId} />
            {museStatus && (
              <span data-testid="voxy-muse-micro-status" className="inline-flex min-w-0 truncate">
                <AgentPresenceStatus phase={museStatus.phase} detail={museStatus.label} className="!px-1.5 !py-0 !text-[11px]" />
              </span>
            )}
          </AssistantMenu>

          {/* Right: Quiet Contextual Actions */}
          <div className="dcc-chat-header-tools flex items-center justify-end gap-1">
            {activeThread && !activeThread.isDraft && turns.length > 0 && !activeThread.running && (
              <button
                type="button"
                onClick={() => void startFreshSession(activeThread.id)}
                aria-label={t('chat.startFreshBtn', 'Start Fresh')}
                title={t('chat.startFreshTooltip', 'Start Fresh — reset engine context while keeping history (Ctrl+Shift+K)')}
                className="hidden h-[28px] shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 text-[12px] text-[var(--dcc-muted)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)] md:inline-flex"
              >
                <RotateCcw size={15} className="shrink-0" />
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
              data-tour-anchor="new"
              title="新建支线对话"
              aria-label="新建支线对话"
              className="hidden h-[28px] w-[28px] shrink-0 place-items-center rounded-[7px] text-[var(--dcc-muted)] transition-colors hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)] sm:grid"
            >
              <Plus size={14} />
            </button>

            <button
              type="button"
              onClick={toggleRightPane}
              data-tour-anchor="split"
              title={rightPaneCollapsed ? '展开右侧面板 (Ctrl+\\)' : '收起右侧面板 (Ctrl+\\)'}
              aria-label={rightPaneCollapsed ? '展开右侧面板' : '收起右侧面板'}
              className={`grid h-[28px] w-[28px] shrink-0 place-items-center rounded-[7px] transition-colors ${
                !rightPaneCollapsed
                  ? 'bg-[var(--dcc-active)] text-[var(--dcc-text)]'
                  : 'text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
              }`}
            >
              <DockRightIcon decorative size={14} />
            </button>
          </div>
        </header>
      ) : workspaceMode === 'grok-bots' ? (
        <header className="flex h-[56px] shrink-0 items-center justify-between gap-2 border-b border-[var(--dcc-divider)] px-3 select-none sm:px-4">
          <div className="flex min-w-0 items-center gap-2">
            {showSidebarOpener && (
              <button
                type="button"
                data-sidebar-toggle
                onClick={toggleSidebar}
                title="展开 Bots 名册侧栏 (Ctrl+B)"
                className="grid h-[30px] w-[30px] shrink-0 place-items-center rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]"
              >
                <DockLeftIcon decorative size={14} />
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
            <AgentSurfaceActionPill
              onClick={() => setBotDrawerAgentId(activeAgentObj?.id || leadAgentId)}
              title="绑定飞书 / 钉钉 / 企微频道"
              icon={<Link2 size={12} />}
              label="频道"
              className="hidden md:inline-flex"
            />
            <AgentSurfaceActionPill
              active={agentProfileOpen}
              onClick={() => setAgentProfileOpen(!agentProfileOpen)}
              title="Bot 详情抽屉 (Ctrl+Shift+I)"
              icon={<SlidersHorizontal size={12} />}
              label={<span className="hidden sm:inline">详情</span>}
            />
            <AgentSurfaceActionPill
              active={!rightPaneCollapsed}
              onClick={toggleRightPane}
              title={rightPaneCollapsed ? '展开右侧内置容器 (Ctrl+\\)' : '收起右侧内置容器 (Ctrl+\\)'}
              icon={<DockRightIcon decorative size={12.5} />}
              label={<span className="hidden sm:inline">容器</span>}
            />
          </div>
        </header>
      ) : workspaceMode === 'studio' ? (
        <header className="relative flex h-[50px] shrink-0 items-center justify-between gap-2 border-b border-[var(--dcc-divider)] px-3 select-none sm:px-4">
          <div className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden">
            {showSidebarOpener && (
              <AgentIconButton
                onClick={toggleSidebar}
                label="展开会话侧栏"
                title="展开会话侧栏 (Ctrl+B)"
              >
                <DockLeftIcon decorative size={14.5} />
              </AgentIconButton>
            )}

            <AgentIconButton
              onClick={() => void navigateBack()}
              disabled={!canGoBack}
              label="返回上一视图"
              title="返回上一视图 (Alt+←)"
            >
              <ChevronLeft size={14.5} />
            </AgentIconButton>
            <AgentIconButton
              onClick={() => void navigateForward()}
              disabled={!canGoForward}
              label="前进下一视图"
              title="前进下一视图 (Alt+→)"
            >
              <ChevronRight size={14.5} />
            </AgentIconButton>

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
              <AgentIconButton
                onClick={() => togglePinThread(activeThread.id)}
                label={activeThread.pinned ? '移出优先事项' : '置顶为优先事项'}
                title={activeThread.pinned ? '移出优先事项' : '置顶为优先事项'}
                active={Boolean(activeThread.pinned)} aria-pressed={Boolean(activeThread.pinned)}
              >
                {activeThread.pinned ? <PinOff size={12.5} /> : <PinIcon decorative size={12.5} />}
              </AgentIconButton>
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
            <AgentIconButton
              active={callActive} aria-pressed={callActive}
              dotTone={callActive ? 'success' : undefined}
              disabled={livePhase === 'connecting' || (voiceListening && !callActive)}
              onClick={() => void handleHeaderToggleLiveCall()}
              label={callActive ? '结束实时语音通话' : '开启实时语音通话'}
              title={livePhase === 'connecting' ? '实时语音通话连接中…' : callActive ? '实时语音通话中 · 点击挂断' : liveCallUnavailableMessage() || t('liveCall.startHint')}
              className={callActive ? '!text-[var(--dcc-connected)]' : ''}
            >
              {callActive ? <PhoneOff size={13.5} /> : <Phone size={13.5} />}
            </AgentIconButton>
            {activeThread && !activeThread.isDraft && turns.length > 0 && !activeThread.running && (
              <AgentIconButton
                onClick={() => void startFreshSession(activeThread.id)}
                label={t('chat.startFreshBtn', 'Start Fresh')}
                title={t('chat.startFreshTooltip', 'Start Fresh — reset engine context while keeping history (Ctrl+Shift+K)')}
              >
                <RotateCcw size={13.5} />
              </AgentIconButton>
            )}
            <AgentIconButton
              onClick={() => setGoalsPanelOpen(true)}
              label="目标"
              title="查看进行中的目标与自主推进任务"
              dotTone={activeGoalsCount > 0 ? 'info' : undefined}
            >
              <CircleDot size={14} />
            </AgentIconButton>
            <div ref={headerMoreAnchorRef} className="inline-flex">
              <AgentIconButton
                active={headerMoreOpen} aria-pressed={headerMoreOpen}
                onClick={() => setHeaderMoreOpen((v) => !v)}
                label="更多线程操作"
                title="更多线程操作"
              >
                <MoreIcon decorative size={14.5} />
              </AgentIconButton>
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
                  onMouseDown={event => event.preventDefault()}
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
                  <LayersIcon decorative size={12.5} className="shrink-0" />
                  <span className="truncate">打开 DCC 实时场景与文件</span>
                </button>
            </AnchoredPopover>
            <AgentIconButton
              active={!rightPaneCollapsed} aria-pressed={!rightPaneCollapsed}
              onClick={toggleRightPane}
              label={rightPaneCollapsed ? '展开右侧容器' : '收起右侧容器'}
              title={rightPaneCollapsed ? '展开右侧 Diff/预览容器 (Ctrl+\\)' : '收起右侧容器 (Ctrl+\\)'}
            >
              <DockRightIcon decorative size={14.5} />
            </AgentIconButton>
          </div>
        </header>
      ) : (
        <header className="grid h-[64px] shrink-0 grid-cols-[1fr_minmax(0,auto)_1fr] items-center gap-2 border-b border-[var(--dcc-divider)] px-3 select-none sm:h-[70px] sm:px-4">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={toggleSidebar}
              aria-label={sidebarCollapsed ? '展开对话侧栏' : '收起对话侧栏'}
              title={sidebarCollapsed ? '展开侧栏 (Ctrl+B)' : '收起侧栏 (Ctrl+B)'}
              className={`inline-flex h-[30px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[9px] border px-2.5 text-[12px] font-medium transition-colors ${
                !sidebarCollapsed
                  ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] text-[var(--dcc-text)]'
                  : 'border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]'
              }`}
            >
              <DockLeftIcon decorative size={13.5} />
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
            aria-label={`${t('chatMenu.profile')} · ${agentDisplayName}`}
            aria-expanded={agentProfileOpen}
            title={`${agentDisplayName} · 点击展开个人智能体面板`}
            className="group flex min-w-0 items-center justify-center gap-2.5 whitespace-nowrap rounded-full px-3 py-1 transition-colors hover:bg-[var(--dcc-hover)]"
          >
            <span className="relative shrink-0">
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

            <span className="flex min-w-0 flex-col items-start text-left">
              <span className="inline-flex min-w-0 max-w-full items-center gap-2 text-[12.5px] font-semibold leading-tight tracking-[-0.01em] text-[var(--dcc-text)]">
                <span className="min-w-0 flex-1 truncate">{agentDisplayName}</span>
                <ChevronDown size={11} className="shrink-0 text-[var(--dcc-muted)]" />
              </span>
              {museStatus ? (
                <span data-testid="voxy-muse-micro-status" className="mt-0.5 inline-flex min-w-0 max-w-full truncate">
                  <AgentPresenceStatus
                    phase={museStatus.phase}
                    detail={museStatus.label}
                    className="!px-2 !py-[1px] !text-[10.5px]"
                  />
                </span>
              ) : (
                <span className="mt-0.5 min-w-0 max-w-full truncate text-[10.5px] leading-tight text-[var(--dcc-muted)]">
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
              aria-label={memoryCount ? `${memoryLabel} · ${memoryCount}` : memoryLabel}
              className="hidden h-[28px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 font-mono-tabular text-[11px] text-[var(--dcc-secondary)] transition-colors hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)] sm:inline-flex"
            >
              <BookOpen size={11.5} />
              <span>{memoryCount ?? memoryLabel}</span>
            </button>

            <button
              type="button"
              onClick={() => setBotDrawerAgentId(activeAgentObj?.id || leadAgentId)}
              title={t('bots.im.title')} aria-label={t('bots.im.title')}
              className="hidden h-[28px] shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2.5 text-[11.5px] text-[var(--dcc-secondary)] transition-colors hover:border-[var(--dcc-border-strong)] hover:text-[var(--dcc-text)] md:inline-flex"
            >
              <Link2 size={15} />
            </button>

            <button
              type="button"
              onClick={toggleRightPane}
              aria-label={rightPaneCollapsed ? '展开右侧内置容器' : '收起右侧内置容器'}
              title={rightPaneCollapsed ? '展开右侧内置容器' : '收起右侧内置容器'}
              className={`inline-flex h-[28px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 text-[11.5px] font-medium transition-colors ${
                !rightPaneCollapsed
                  ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] text-[var(--dcc-text)]'
                  : 'border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-[var(--dcc-secondary)] hover:text-[var(--dcc-text)]'
              }`}
            >
              <DockRightIcon decorative size={13} />
              <span className="hidden sm:inline">容器</span>
            </button>
          </div>
        </header>
      )}

      <ModelChangeAnnouncer key={JSON.stringify([connection, activeSessionId, activeThread?.agentId])}
        latest={announcement} />
      {/* Keep the same transcript, composer and input nodes through all layout changes. */}
      <FocusChat chatTextSize={!embedded && !mobile ? chatTextSize : undefined}
        backdrop={landing && !chat.minimal &&
          <ComposerSnow background empty={!composerText && !callActive && !isAgentActive} />}
        afterThread={turns.length > 0 && !chat?.minimal && <ProactiveAgentCardStrip />}
        composer={<HybridComposer dccPickerRequest={dccPickerRequest} embedded={embedded} submitMode={submitMode}
          bottomDock={bottomDock} home={landing} minimal={chat?.minimal} />}
        shortcuts={landing && !chat.minimal && <HomeActions />}>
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
        className={`dcc-chat-scroll flex-1 overflow-y-auto overflow-x-hidden px-3 sm:px-5 lg:px-6 ${
          showFloatingAgentPill
            ? 'pb-5 pt-[92px] sm:pb-6 sm:pt-[92px]'
            : 'py-4 sm:py-5'
        }`}
      >
        <div
          ref={contentRef}
          className={`dcc-chat-turns mx-auto w-full max-w-[min(840px,100%)] ${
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
            onCopySnapshotDigest={digest => copyConversationText(digest, 'handoffs.digestCopied')}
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

          {showWelcome && (
            <div className="dcc-chat-welcome">
              <HomeQuestions landing={landing ? (chat.minimal ? 'minimal' : 'standard') : undefined}
                portrait={<AssistantAvatar {...appearance} state="idle" size={32} animate={!landing} />} />
            </div>
          )}

          {turnWindow.virtualized && turnWindow.topSpacerPx > 0 && (
            <div style={{ height: turnWindow.topSpacerPx }} aria-hidden="true" />
          )}
          {turns.slice(turnWindow.startIndex, turnWindow.endIndex).map((turn, sliceIdx) => {
            const idx = turnWindow.startIndex + sliceIdx;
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
                <TurnOutputScope key={JSON.stringify([activeSessionId, turn.runId || turn.id, reasoningDisplayMode])}>
                  <TurnItem turn={turn} sessionId={activeSessionId}
                    isLatestTurn={turn === latestTurn}
                    hasUnresolvedReview={Boolean(currentRunReview(activeThread))}
                    portrait={(mobile || embedded) && turn === latestTurn && turn.agentId === leadAgentId}
                    outcome={turn === latestTurn && turn.runId && lastResult?.runId === turn.runId &&
                      lastResult.sessionId === activeSessionId ? lastResult.state : undefined} />
                </TurnOutputScope>
                {changesByTurn.get(turn.id)?.map(change =>
                  <ModelChangeDivider key={change.sequence} from={change.from} to={change.to} />)}
              </div>
            );
          })}
          {turnWindow.virtualized && turnWindow.bottomSpacerPx > 0 && (
            <div style={{ height: turnWindow.bottomSpacerPx }} aria-hidden="true" />
          )}

          {!chat?.minimal && activeThread?.id === activeThreadId && <ContextualDccQuestion thread={activeThread}
            busy={Boolean(composerText || voiceListening || callActive || isAgentActive || pendingApprovals.length ||
              workbench.composerVoiceMeta || workbench.pendingFiles?.length || workbench.pendingImages?.length ||
              workbench.pendingDccRefs?.length || workbench.pendingSkillIds?.length ||
              workbench.pendingFeedRefs?.length || workbench.queuedPrompts?.some(item => item.threadId === activeThreadId))} />}

          {pendingApprovals.length > 0 && activeSessionId && (
            <div id="pending-approvals-anchor" className="space-y-2.5 pt-1">
              {pendingApprovals.map((approval) => (
                <InlineApprovalCard
                  key={approvalKey(approval)}
                  approval={approval}
                  resolving={isDeciding(resolvingApprovalIds, approval)}
                  onDecide={(runId, approvalId, optionId) => {
                    void resolvePendingApproval(activeSessionId, runId, approvalId, optionId);
                  }}
                />
              ))}
            </div>
          )}
        </div>
      </div>
      </FocusChat>
    </main>
  );
}
