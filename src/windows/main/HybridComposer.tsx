import { ComposerSnow, SnowPreference } from './ComposerSnow';
import { buildVoiceControlContext, VoiceControlButton } from '../../components/VoiceControlButton';
import { FileAttachment, ImageAttachment } from '../../components/chat/ChatAttachments';
import { VideoReviewDialog } from '../../components/chat/VideoReviewDialog';
import { RunReviewNotice } from '../../components/chat/RunReviewNotice';
import { ConversationGallery } from '../../components/ConversationGallery';
import { attachmentCaption, attachmentName } from '../../lib/chatAttachments';
import { CompositionBoundary } from '@auroraview/agent-ui';
import { referenceImageDelivery } from './cuemesh/chatRequests';
import type { AgentRuntime } from './cuemesh/client';
import { AgentVoiceModalityPill } from '@auroraview/agent-ui/composer-controls';
import { lazy, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Blocks,
  Check,
  ChevronDown,
  ChevronRight,
  CircleDot,
  Compass,
  Cpu,
  FileCode2,
  FolderOpen,
  Gauge,
  HardDrive,
  ImagePlus,
  Infinity as InfinityIcon,
  ListPlus,
  LoaderCircle,
  MessageSquare,
  Mic,
  Minimize2,
  MoreHorizontal,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Search,
  Shield,
  Sparkles,
  Square,
  SquarePen,
  Target,
  Trash2,
  Type,
  X,
  Zap,
} from 'lucide-react';
import { useComposerDictation } from './useComposerDictation';
import {
  DCC_ECOSYSTEM_CATALOG,
  DccBrandLogo,
  normalizeDccKey,
  resolveDccReferenceMeta,
} from '../../components/DccBrandLogo';
import {
  resolveEffectiveLayoutConfig,
  resolvePersonalSessionId,
} from '../../config/workspaceModes';
import {
  captureDraftGuard,
  queuedForThread,
  currentRunReview,
  resolveAgentDisplayName,
  useWorkbenchStore,
} from '../../stores/useWorkbenchStore';
import type { ChatFontPreset as ChatFontPresetId, ChatSkinId } from '../../types/workbench';
import type { TFunction } from 'i18next';
import { liveCallControls, liveChatOptions } from './liveCallControls';
import { LiveCallBar, LiveCallSummaryCard } from './LiveCallBar';
import { ProjectContextBar } from './ProjectContextBar';
import { useComposerOverflow } from './useComposerOverflow';
import { ComposerHeight } from './composer/ComposerHeight';
import { AutoSpaceContextPill } from '../../components/chat/AutoSpaceContextPill';
import {
  ExternalSourceIcon,
  externalSourceLabel,
  normalizeExternalSourceId,
} from '../../components/ExternalSourceIcon';
import {
  resolveExternalRefDraftKey,
  useExternalSessionsStore,
} from '../../stores/useExternalSessionsStore';
import type { PendingExternalSessionRef } from '../../types/externalSessions';
import { resolveProjectContextBarMode } from '../../lib/workbenchNavigation';
import { ContextBudgetPopover } from '../../components/ContextBudgetPopover';
import { AnchoredPopover } from '../../components/ui/AnchoredPopover';
import { ComposerStatusTray } from '../../components/ComposerStatusTray';
import { compactSessionNow, formatCompactTokens } from '../../api/contextBudgetClient';
import {
  filterSlashCommands,
  matchExactSlashCommand,
  type ComposerSlashCommandDef,
  type ComposerSlashCommandId,
  type HighlightSegment,
} from '../../lib/slashCommands';
import { executeGuidanceAction } from '../../lib/guidanceActions';
import { useGuidanceStore } from '../../stores/useGuidanceStore';
import { useOverlayOcclusion } from '../../lib/useOverlayOcclusion';
import { submitAction, submitShortcut, type SubmitMode } from '../../platform/dockTheme';
import { liveCallUnavailableMessage, useLiveCallStore } from '../../stores/useLiveCallStore';
import { captureCallBinding } from '../../lib/liveCallBinding';
import { resolveCallShortcut } from '@dcc-mcp/live-call/shortcuts';
import { isLiveCallActive, isLiveCallVisible } from '@dcc-mcp/live-call/types';
import { userFacingGoals } from '../../lib/autonomy';
import { isDraftThreadId } from '../../lib/threadLifecycle';
import { AudioLines, Crosshair, GitPullRequest, Globe, History, PhoneCall } from 'lucide-react';
import { extractStandaloneComposerHyperlink } from '../../lib/markdownLinks';
import { readNativeClipboardFiles } from '../../api/clipboardClient';
import { currentRuntime } from './composer/modelChoices';
import { getBuiltInRuntimeOption } from '../../lib/runtimeCatalog';
import { useModelWarmup } from './composer/modelDirectory';
import { TemporaryEntry } from './composer/TemporaryEntry';
import { effortLabel, effortScale, effortTone } from '../../lib/effortScale';
import '../../components/chat/effortSlider.css';
import { attachmentBatch, hasAttachmentFiles, type AttachmentBatch } from '../../vendor/conversation/attachment-files.js';
import { FocusComposer, FocusToolbar } from '../../vendor/conversation/FocusComposer.js';
import '../../vendor/conversation/focus-composer.css';
import { ComposerBuddy } from './composer/ComposerBuddy';
import { usePermissionStatus } from './composer/PermissionStatus';
import { useSessionPolicyStore } from '../../stores/sessionPolicy';
import { sendForegroundPrompt } from '../../stores/foregroundPolicy';
import { currentLinkedDcc, linkedDcc } from '../../platform/linkedDcc';
import { cuemeshClient } from '../../api/cuemeshClient';
import { engineOwner, ownerKey, pendingFor, useEngineSelections } from '../../stores/engineSelection';

const TemporaryConversation = lazy(() => import('./composer/TemporaryConversation'));
const ExecutionPolicyMenu = lazy(() => import('./composer/ExecutionPolicyMenu')
  .then(module => ({ default: module.ExecutionPolicyMenu })));
const loadModelPicker = () => import('./composer/ComposerModelPicker');
const warmModelPicker = () => { void loadModelPicker().catch(() => undefined); };
const ComposerModelPicker = memo(lazy(() => loadModelPicker()
  .then(module => ({ default: module.ComposerModelPicker }))));

/**
 * Skin and font presets.
 *
 * Only ids and colours live here; every visible string comes from the locale
 * catalogs (`chatSkins.*`, `chatFonts.*`) so switching language re-labels the
 * presets without touching this file.
 */
export interface ChatSkinPreset {
  id: ChatSkinId;
  swatchBg: string;
  swatchAccent: string;
}

export const CHAT_SKIN_PRESETS: ReadonlyArray<ChatSkinPreset> = [
  { id: 'muse-calm', swatchBg: '#1c1c1e', swatchAccent: '#e4e4e7' },
  { id: 'antigravity-studio', swatchBg: '#1e2026', swatchAccent: '#3b82f6' },
  { id: 'codex-minimal', swatchBg: '#18181b', swatchAccent: '#f0f0f2' },
  { id: 'graphite-dcc', swatchBg: '#141517', swatchAccent: '#94a3b8' },
  { id: 'warm-editorial', swatchBg: '#242320', swatchAccent: '#d6d3cd' },
  { id: 'compact-td', swatchBg: '#191a1d', swatchAccent: '#a1a1aa' },
];

export interface ChatFontPreset {
  id: ChatFontPresetId;
  weightTag: string;
}

export const CHAT_FONT_PRESETS: ReadonlyArray<ChatFontPreset> = [
  { id: 'codex-sans', weightTag: '400' },
  { id: 'antigravity-sans', weightTag: '400' },
  { id: 'crisp-medium', weightTag: '500' },
];

export function skinLabel(t: TFunction, preset: ChatSkinPreset): string {
  return t(`chatSkins.${preset.id}.label`);
}

export function skinShortLabel(t: TFunction, preset: ChatSkinPreset): string {
  return t(`chatSkins.${preset.id}.shortLabel`);
}

export function skinDesc(t: TFunction, preset: ChatSkinPreset): string {
  return t(`chatSkins.${preset.id}.desc`);
}

export function fontLabel(t: TFunction, preset: ChatFontPreset): string {
  return t(`chatFonts.${preset.id}.label`);
}

export function fontShortLabel(t: TFunction, preset: ChatFontPreset): string {
  return t(`chatFonts.${preset.id}.shortLabel`);
}

export function fontDesc(t: TFunction, preset: ChatFontPreset): string {
  return t(`chatFonts.${preset.id}.desc`);
}

export function HybridComposer({ embedded = false, submitMode, bottomDock, dccPickerRequest, home, minimal }: {
  home?: boolean;
  minimal?: boolean;
  dccPickerRequest?: { anchor: React.RefObject<HTMLButtonElement | null> };
  embedded?: boolean;
  submitMode?: SubmitMode;
  bottomDock?: boolean;
} = {}) {
  const { t, i18n } = useTranslation();
  const workbench = useWorkbenchStore();
  const liveCall = useLiveCallStore();
  const liveControls = liveCallControls(workbench, liveCall);
  const {
    workspaceMode,
    layoutOverrides,
    chatSkin,
    voiceListening,
    runtimeConfig,
    personalMemory,
    personalMemoryGauge,
    cuemeshAgents,
    cuemeshRuntimes,
    leadAgentId,
    modelCatalog,
    skills,
    instances,
    workspaceFiles,
    threads,
    activeThreadId,
    rightTabs,
    composerText,
    composerVoiceMeta,
    composerFocusSeq,
    quotedSelection,
    pendingFiles,
    pendingImages,
    pendingFeedRefs,
    pendingThreadRefs,
    pendingDccRefs,
    pendingSkillIds,
    queuedPrompts,
    setRailView,
    createNewThread,
    setGoalsPanelOpen,
    runAutonomyTask,
    deleteAutonomyTask,
    setComposerText,
    setComposerVoiceMeta,
    setQuotedSelection,
    setFilePickerOpen,
    attachWorkspaceFile,
    attachNativeFileList,
    attachNativeFilePaths,
    retryPendingFile,
    retryPendingImage,
    openFileInRightPane,
    removePendingFile,
    removePendingImage,
    removePendingFeedRef,
    attachThreadRef,
    removePendingThreadRef,
    togglePendingDccRef,
    togglePendingSkill,
    selectModelOption,
    selectTierOption,
    openBrowserTab,
    openMagpieTab,
    openDccLiveViewportTab,
    openDccSetupDrawer,
    persistentMode,
    setPersistentMode,
    composerStatusOpen,
    setComposerStatusOpen,
    sendPrompt,
    cancelActiveRun,
    steerActiveTurn,
    enqueueComposerPrompt,
    editQueuedPrompt,
    removeQueuedPrompt,
    selectThread,
    refreshSessionsList,
    refreshSessionApprovals,
    pendingApprovalsBySession,
    activeAgentId,
    dispatchCodingTaskFromPersonal,
    showToast,
  } = workbench;

  const [temporary, setTemporary] = useState<(import('../../api/temporaryConversation').TemporaryTarget & { scope: string }) | null>(null);
  const dismissTemporary = useCallback(() => setTemporary(null), []);
  const [plusMenuOpen, setPlusMenuOpen] = useState(false);
  const [plusSubView, setPlusSubView] = useState<'root' | 'dcc'>('root');
  const [dccFilterQuery, setDccFilterQuery] = useState('');
  const [extMentionOpen, setExtMentionOpen] = useState(false);
  const [extMentionSource, setExtMentionSource] = useState<string>('all');
  const [extMentionQuery, setExtMentionQuery] = useState('');
  const externalRefDraftKey = resolveExternalRefDraftKey(activeThreadId);
  const extSessions = useExternalSessionsStore((s) => s.sessions);
  const pendingExternalRefsByDraft = useExternalSessionsStore((s) => s.pendingExternalRefsByDraft);
  const pendingExternalRefs = useMemo<PendingExternalSessionRef[]>(
    () => pendingExternalRefsByDraft[externalRefDraftKey] ?? [],
    [pendingExternalRefsByDraft, externalRefDraftKey],
  );
  const refreshExtSessions = useExternalSessionsStore((s) => s.refreshSessions);
  const attachExternalRef = useExternalSessionsStore((s) => s.attachExternalRef);
  const retryExternalRef = useExternalSessionsStore((s) => s.retryExternalRef);
  const removeExternalRef = useExternalSessionsStore((s) => s.removeExternalRef);
  const restoreExternalRefs = useExternalSessionsStore((s) => s.restoreExternalRefs);
  const clearExternalRefs = useExternalSessionsStore((s) => s.clearExternalRefs);
  const [modelPopoverOpen, setModelPopoverOpen] = useState(false);
  const closeModelPicker = useCallback(() => setModelPopoverOpen(false), []);
  const [policyOpen, setPolicyOpen] = useState(false);
  const policyBtnRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    setPolicyOpen(false);
    setModelPopoverOpen(false);
  }, [activeThreadId, activeAgentId]);
  const [workspaceBarExpanded, setWorkspaceBarExpanded] = useState(false);
  useEffect(() => {
    setWorkspaceBarExpanded(false);
  }, [activeThreadId, activeAgentId, workspaceMode, minimal]);
  const [moreOpen, setMoreOpen] = useState(false);
  const moreRef = useRef<HTMLButtonElement | null>(null);
  const overflow = useComposerOverflow();
  const [queueCollapsed, setQueueCollapsed] = useState(false);
  const [acIndex, setAcIndex] = useState(0);
  const [composerFocused, setComposerFocused] = useState(false);

  const rootContainerRef = useRef<HTMLDivElement | null>(null);
  const plusBtnRef = useRef<HTMLButtonElement | null>(null);
  const dccTriggerRef = useRef<HTMLButtonElement | null>(null);
  const [headerPicker, setHeaderPicker] = useState(false);
  useEffect(() => {
    if (!dccPickerRequest) return;
    setHeaderPicker(true);
    setDccFilterQuery('');
    setPlusMenuOpen(true);
    setPlusSubView('dcc');
    setModelPopoverOpen(false);
  }, [dccPickerRequest]);
  const pickerAnchor = headerPicker && dccPickerRequest ? dccPickerRequest.anchor : plusBtnRef;
  const closePicker = () => {
    setHeaderPicker(false);
    setPlusMenuOpen(false);
    setPlusSubView('root');
    pickerAnchor.current?.focus({ preventScroll: true });
  };
  const modelBtnRef = useRef<HTMLButtonElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [composition] = useState(() => new CompositionBoundary());
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const diskFileInputRef = useRef<HTMLInputElement | null>(null);
  const {
    phase: livePhase,
    interruptStatus: liveInterruptStatus,
    interruptTurn: interruptLiveTurn,
    playback,
    playbackReady,
    skipPlayback,
    muted: liveMuted,
    speakerMuted: liveSpeakerMuted,
    expanded: liveExpanded,
    provider: liveProvider,
    activeSessionId: liveActiveSessionId,
    activeEnvironmentLabel: liveEnvironmentLabel,
    voiceModel: liveVoiceModel,
    heard: liveHeard,
    caption: liveCaption,
    progressLabel: liveProgressLabel,
    transcriptTurns: liveTranscriptTurns,
    audioStream: liveAudioStream,
    ringbackStyle,
    elapsedSec: liveElapsedSec,
    lastHangupSummary,
    toggleCall: toggleStoreLiveCall,
    toggleMute: toggleLiveMute,
    toggleSpeakerMute: toggleLiveSpeakerMute,
    toggleExpanded: toggleLiveExpanded,
    cycleRingtone: cycleLiveRingtone,
    dismissHangupSummary,
  } = liveCall;

  const effectiveLayout = useMemo(
    () => resolveEffectiveLayoutConfig(workspaceMode, layoutOverrides),
    [workspaceMode, layoutOverrides],
  );
  const ongoingAutonomyTasks = useMemo(
    // System patrols stay in the Goals panel; they must not occupy the chat queue.
    () => userFacingGoals(personalMemory?.autonomy_tasks),
    [personalMemory?.autonomy_tasks],
  );
  const primaryOngoingGoal = ongoingAutonomyTasks[0] ?? null;
  const showDockedOngoingGoal = Boolean(
    !minimal && !home && effectiveLayout.showOngoingGoalBar && primaryOngoingGoal,
  );

  const activeThread =
    threads.find((th) => th.id === activeThreadId) ??
    threads.find((th) => th.id === 'personal_voxy-lead') ??
    null;
  const pickerAgent = activeThread?.agentId || activeAgentId || leadAgentId;
  const agentDisplayName = resolveAgentDisplayName({
    runtimeConfig, personalMemory, cuemeshAgents, leadAgentId,
  }, pickerAgent);
  const dictation = useComposerDictation(agentDisplayName);
  const inputText = dictation.preview ?? composerText;
  const reviewRequest = useSessionPolicyStore(state => state.reviewRequest);
  useEffect(() => {
    if (!reviewRequest || liveControls.ownsChat || activeThread?.cuemeshSessionId !== reviewRequest.sessionId ||
        activeThread.agentId !== reviewRequest.agentId || activeThread.running ||
        cuemeshClient.getConnectionRevision() !== reviewRequest.connectionRevision) return;
    useSessionPolicyStore.getState().dismissReview(reviewRequest);
    setModelPopoverOpen(false);
    setPlusMenuOpen(false);
    if (policyBtnRef.current?.closest?.('.dcc-composer-extra')) setMoreOpen(true);
    setPolicyOpen(true);
  }, [reviewRequest, liveControls.ownsChat, activeThread?.cuemeshSessionId, activeThread?.agentId, activeThread?.running]);
  const visibleQueuedPrompts = useMemo(
    () =>
      queuedPrompts.filter(qp => queuedForThread(qp, activeThread)),
    [queuedPrompts, activeThread],
  );
  const owner = engineOwner(threads.find(thread => thread.id === activeThreadId),
    activeAgentId || leadAgentId, cuemeshClient.getConnectionRevision());
  const selectedPlan = useEngineSelections(state => state.plans.get(ownerKey(owner)));
  const pendingChoice = pendingFor(workbench.pendingDestinationModel, owner);
  const isRunning = Boolean(activeThread?.running);
  const linkedFollowUp = linkedDcc() !== undefined;
  const parallelFollowUp = activeThread?.cuemeshSessionId === 'personal_voxy-lead';
  const followUpHint = i18n?.language?.startsWith('zh')
    ? (parallelFollowUp ? '在当前 DCC 单独发送，不打断运行中的任务。' : '排队发送。发送前会再次核对当前 DCC。')
    : (parallelFollowUp ? 'Send separately to this DCC without interrupting the running task.' :
        'Queue this message. The current DCC will be verified again before sending.');
  const standaloneComposerLink = useMemo(
    () => extractStandaloneComposerHyperlink(composerText),
    [composerText],
  );
  const showFriendlyComposerLink = Boolean(standaloneComposerLink && !composerFocused);

  // Keep the main chat timeline & sidebar synced whenever a live voice reply finishes.
  useEffect(() => {
    const onLiveReplyDone = (ev: Event) => {
      const detail = (ev as CustomEvent<{ sessionId?: string | null }>).detail;
      void refreshSessionsList();
      if (detail?.sessionId) {
        void refreshSessionApprovals(detail.sessionId);
      }
      if (detail?.sessionId && activeThreadId === detail.sessionId) {
        void selectThread(detail.sessionId);
      }
    };
    window.addEventListener('dcc:live-reply-done', onLiveReplyDone);
    return () => window.removeEventListener('dcc:live-reply-done', onLiveReplyDone);
  }, [activeThreadId, refreshSessionApprovals, refreshSessionsList, selectThread]);

  // Dismiss compact overflow menu on outside pointerdown or Escape key
  useEffect(() => {
    if (!moreOpen || modelPopoverOpen || policyOpen) return;
    const onPointerDown = (ev: MouseEvent) => {
      if (!(ev.target as Element)?.closest('.dcc-composer-more, .dcc-composer-extra')) setMoreOpen(false);
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && !ev.isComposing && ev.keyCode !== 229 && !ev.defaultPrevented) {
        moreRef.current?.focus();
        setMoreOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [moreOpen, modelPopoverOpen, policyOpen]);

  // Searchable 43-DCC Catalog + Live Running Instances list inside `+` -> DCC Environment
  const filteredDccPicker = useMemo(() => {
    const q = dccFilterQuery.trim().toLowerCase();
    const connected = instances.filter((instance) => instance.online);
    const live = connected.filter(
      (i) =>
        !q ||
        i.name.toLowerCase().includes(q) ||
        i.dccApp.toLowerCase().includes(q) ||
        i.scene.toLowerCase().includes(q),
    );
    const liveKeys = new Set(connected.map((i) => normalizeDccKey(i.dccApp)));
    const catalogRest = DCC_ECOSYSTEM_CATALOG.filter(
      (c) =>
        !liveKeys.has(c.id) &&
        (!q ||
          c.name.toLowerCase().includes(q) ||
          c.id.toLowerCase().includes(q) ||
          c.categoryLabel.toLowerCase().includes(q)),
    );
    return { live, catalogRest };
  }, [instances, dccFilterQuery]);

  const fastMode = modelCatalog.currentTier === 'fast';

  const toggleFastMode = useCallback(() => {
    const nextTier = fastMode ? 'standard' : 'fast';
    void selectTierOption(nextTier);
    showToast(
      nextTier === 'fast'
        ? t('guidance.slash.fastEnabledToast')
        : t('guidance.slash.fastDisabledToast'),
    );
  }, [fastMode, selectTierOption, showToast, t]);

  const togglePersistentMode = useCallback(() => {
    const next = !persistentMode;
    if (next && !workbench.runCapabilities?.persistent) {
      showToast(t('executionPolicy.continueUnsupported'));
      return;
    }
    setPersistentMode(next);
    showToast(
      next
        ? t('guidance.slash.persistentEnabledToast')
        : t('guidance.slash.persistentDisabledToast'),
    );
  }, [persistentMode, workbench.runCapabilities?.persistent, setPersistentMode, showToast, t]);

  const executeSlashCommand = useCallback(
    (cmdId: ComposerSlashCommandId) => {
      switch (cmdId) {
        case 'status':
          setComposerStatusOpen(!composerStatusOpen);
          return;
        case 'fast':
          toggleFastMode();
          return;
        case 'persistent':
          togglePersistentMode();
          return;
        case 'compact': {
          const sid = activeThread?.cuemeshSessionId;
          if (!sid || isDraftThreadId(sid)) {
            showToast(t('guidance.slash.compactDraftNotice'));
            return;
          }
          void compactSessionNow(sid, { mode: 'managed' })
            .then((res) => {
              showToast(
                t('contextBudget.compactedToast', {
                  saved: formatCompactTokens(res.compaction.savedTokens),
                  defaultValue: `Compacted · saved ${formatCompactTokens(res.compaction.savedTokens)} tokens`,
                }),
              );
            })
            .catch((err) => {
              showToast(err instanceof Error ? err.message : String(err));
            });
          return;
        }
        case 'new':
          void createNewThread(activeAgentId || leadAgentId);
          return;
        case 'tour':
          executeGuidanceAction({ type: 'start_micro_tour' });
          return;
        case 'whats-new':
          useGuidanceStore.getState().openWhatsNew();
          return;
      }
    },
    [
      activeAgentId,
      activeThread?.cuemeshSessionId,
      composerStatusOpen,
      createNewThread,
      leadAgentId,
      setComposerStatusOpen,
      showToast,
      t,
      toggleFastMode,
      togglePersistentMode,
    ],
  );

  const slashCommandDefs = useMemo<ComposerSlashCommandDef[]>(
    () => [
      {
        id: 'status',
        command: 'status',
        title: t('guidance.slash.statusTitle'),
        description: t('guidance.slash.statusDesc'),
        aliases: ['st', 'stat', 'usage', 'quota', 'limit', 'context', 'id', '状态', '用量', '限额'],
        active: composerStatusOpen,
      },
      {
        id: 'fast',
        command: 'fast',
        title: t('guidance.slash.fastTitle'),
        description: fastMode
          ? t('guidance.slash.fastDescDisable')
          : t('guidance.slash.fastDescEnable'),
        aliases: ['st', 'speed', 'turbo', 'tier', 'standard', '快速', '极速'],
        active: fastMode,
      },
      {
        id: 'persistent',
        command: 'persistent',
        title: t('guidance.slash.persistentTitle'),
        description: persistentMode
          ? t('guidance.slash.persistentDescDisable')
          : t('guidance.slash.persistentDescEnable'),
        aliases: ['st', 'goal', 'continuous', 'loop', 'long', '持续', '长任务'],
        active: persistentMode,
      },
      {
        id: 'compact',
        command: 'compact',
        title: t('guidance.slash.compactTitle'),
        description: t('guidance.slash.compactDesc'),
        aliases: ['compress', 'summarize', 'clear', '压缩', '上下文'],
      },
      {
        id: 'new',
        command: 'new',
        title: t('guidance.slash.newTitle'),
        description: t('guidance.slash.newDesc'),
        aliases: ['chat', 'thread', 'fresh', '新对话', '新建'],
      },
      {
        id: 'tour',
        command: 'tour',
        title: t('guidance.slash.tourTitle'),
        description: t('guidance.slash.tourDesc'),
        aliases: ['guide', 'help', 'onboarding', '导览', '引导'],
      },
      {
        id: 'whats-new',
        command: 'whats-new',
        title: t('guidance.slash.whatsNewTitle'),
        description: t('guidance.slash.whatsNewDesc'),
        aliases: ['changelog', 'release', 'features', '新功能', '更新'],
      },
    ],
    [composerStatusOpen, fastMode, persistentMode, t],
  );

  type InlineMenuItem = {
    key: string;
    group: string;
    label: string;
    sub: string;
    slashId?: ComposerSlashCommandId;
    titleSegments?: HighlightSegment[];
    active?: boolean;
    iconSource?: string;
    isExtRoot?: boolean;
    onSelect: () => void;
  };

  const [suggestionsDismissed, setSuggestionsDismissed] = useState(false);
  useEffect(() => {
    setSuggestionsDismissed(false);
  }, [activeThreadId, composerText]);

  const inlineMenu = useMemo<InlineMenuItem[] | null>(() => {
    if (suggestionsDismissed) return null;
    const match = composerText.match(/(?:^|\s)([@$/])([^\s@$/]*)$/);
    if (!match) return null;
    const trigger = match[1] as '@' | '$' | '/';
    const q = match[2].toLowerCase();

    if (trigger === '/') {
      const slashItems: InlineMenuItem[] = filterSlashCommands(q, slashCommandDefs).map(
        ({ item, titleSegments }) => ({
          key: `slash:${item.id}`,
          group: '',
          label: item.title,
          sub: item.description,
          slashId: item.id,
          titleSegments,
          active: item.active,
          onSelect: () => executeSlashCommand(item.id),
        }),
      );

      // Include DCC `/setup <dcc>` when user types `setup` or directly queries a DCC name
      const wantsSetup = q.startsWith('setup') || (q.length >= 2 && slashItems.length === 0);
      const setupItems: InlineMenuItem[] = wantsSetup
        ? DCC_ECOSYSTEM_CATALOG.filter((c) => {
            const stripped = q.replace(/^setup(?:-|:|\s)*/i, '');
            return (
              !stripped ||
              c.id.toLowerCase().includes(stripped) ||
              c.name.toLowerCase().includes(stripped)
            );
          })
            .slice(0, 4)
            .map((c) => ({
              key: `setup:${c.id}`,
              group: 'DCC Setup',
              label: `/setup ${c.id}`,
              sub: `${c.name} · 检查本机路径与官方 dccmcp 适配器安装`,
              onSelect: () => {
                if (!pendingDccRefs.includes(`dcc-target:${c.id}`)) {
                  togglePendingDccRef(`dcc-target:${c.id}`);
                }
                void openDccSetupDrawer(c.id);
              },
            }))
        : [];

      const combined = [...slashItems, ...setupItems];
      return combined.length > 0 ? combined : null;
    }

    if (trigger === '$') {
      const setupCommands: InlineMenuItem[] = DCC_ECOSYSTEM_CATALOG.filter((c) => {
        if (!q) return ['maya', 'blender', 'houdini', 'unreal', 'krita', '3dsmax'].includes(c.id);
        const stripped = q.replace(/^setup(?:-|:|\s)*/i, '');
        return (
          'setup'.includes(q) ||
          c.id.toLowerCase().includes(stripped) ||
          c.name.toLowerCase().includes(stripped)
        );
      })
        .slice(0, 5)
        .map((c) => ({
          key: `setup:${c.id}`,
          group: '官方 DCC 接入配置',
          label: `$setup ${c.id}`,
          sub: `${c.name} · 检查本机路径与官方 dccmcp 适配器安装`,
          onSelect: () => {
            if (!pendingDccRefs.includes(`dcc-target:${c.id}`)) {
              togglePendingDccRef(`dcc-target:${c.id}`);
            }
            void openDccSetupDrawer(c.id);
          },
        }));

      const matchedSkills: InlineMenuItem[] = skills
        .filter((s) => s.id.toLowerCase().includes(q) || s.description.toLowerCase().includes(q))
        .slice(0, 7)
        .map((s) => ({
          key: `skill:${s.id}`,
          group: t('composer.mentionHeaderSkills'),
          label: `$${s.id}`,
          sub: s.description,
          onSelect: () => {
            void togglePendingSkill(s.id);
          },
        }));
      const combinedSkills = [...setupCommands, ...matchedSkills];
      return combinedSkills.length > 0 ? combinedSkills : null;
    }

    const liveAppKeys = new Set(instances.map((i) => normalizeDccKey(i.dccApp)));
    const dccItems: InlineMenuItem[] = instances
      .filter((i) => i.name.toLowerCase().includes(q) || i.dccApp.toLowerCase().includes(q))
      .slice(0, 6)
      .map((i) => ({
        key: `dcc:${i.id}`,
        group: t('composer.mentionHeaderDccs'),
        label: `@${i.name}`,
        sub: `在线 · ${i.protocol} · ${i.scene}`,
        onSelect: () => togglePendingDccRef(i.id),
      }));

    const catalogDccItems: InlineMenuItem[] = DCC_ECOSYSTEM_CATALOG.filter(
      (c) =>
        !liveAppKeys.has(c.id) &&
        (c.name.toLowerCase().includes(q) ||
          c.id.toLowerCase().includes(q) ||
          c.categoryLabel.toLowerCase().includes(q)),
    )
      .slice(0, q ? 8 : 4)
      .map((c) => ({
        key: `dcc-cat:${c.id}`,
        group: 'DCC 软件目录',
        label: `@${c.name}`,
        sub: `${c.categoryLabel} · 未在线（自动注入官方 dccmcp 接入诊断）`,
        onSelect: () => togglePendingDccRef(`dcc-target:${c.id}`),
      }));

    const fileItems: InlineMenuItem[] = workspaceFiles
      .filter(
        (f) => f.name.toLowerCase().includes(q) || f.relativePath.toLowerCase().includes(q),
      )
      .slice(0, 5)
      .map((f) => ({
        key: `file:${f.path}`,
        group: t('composer.mentionHeaderFiles'),
        label: f.name,
        sub: f.relativePath,
        onSelect: () => {
          void attachWorkspaceFile(f);
        },
      }));

    const extShortcutItems = (() => {
      const items: Array<{
        key: string;
        group: string;
        label: string;
        sub: string;
        iconSource?: string;
        isExtRoot?: boolean;
        onSelect: () => void;
      }> = [];

      const wantsRoot =
        !q || '跨端会话'.includes(q) || 'external'.includes(q) || 'sessions'.includes(q);
      if (wantsRoot) {
        items.push({
          key: 'ext:root',
          group: '跨端会话 ▸',
          label: '跨端会话',
          sub: `按来源图标筛选 Codex / Claude / 反重力 / CodeBuddy / WorkBuddy (${extSessions.length})`,
          isExtRoot: true,
          onSelect: () => {
            if (extSessions.length === 0) void refreshExtSessions();
            setExtMentionSource('all');
            setExtMentionQuery('');
            setExtMentionOpen(true);
          },
        });
      }

      if (q) {
        const directMatches = extSessions
          .filter((s) => {
            const norm = normalizeExternalSourceId(s.source);
            const label = externalSourceLabel(norm).toLowerCase();
            return (
              norm.includes(q) ||
              label.includes(q) ||
              (q === 'agy' && norm === 'antigravity') ||
              (q === 'claude' && norm === 'claude-code') ||
              s.title.toLowerCase().includes(q) ||
              (s.space_name || '').toLowerCase().includes(q)
            );
          })
          .slice(0, 5);
        for (const sess of directMatches) {
          items.push({
            key: `ext-sess:${sess.source}:${sess.external_id}`,
            group: externalSourceLabel(sess.source),
            label: sess.title,
            sub: sess.space_name
              ? `${sess.space_name}${sess.git_branch ? ` · ${sess.git_branch}` : ''} · 压缩注入上下文`
              : `${sess.message_count} 条记录 · 压缩注入上下文`,
            iconSource: sess.source,
            onSelect: () => {
              const draftKey = resolveExternalRefDraftKey(useWorkbenchStore.getState().activeThreadId);
              void attachExternalRef(sess, draftKey);
              showToast(`已引用 ${externalSourceLabel(sess.source)}：${sess.title.slice(0, 24)}`);
            },
          });
        }
      }
      return items;
    })();

    const combined = [...extShortcutItems, ...dccItems, ...catalogDccItems, ...fileItems];
    return combined.length > 0 ? combined : null;
  }, [
    suggestionsDismissed,
    composerText,
    slashCommandDefs,
    executeSlashCommand,
    skills,
    instances,
    pendingDccRefs,
    workspaceFiles,
    extSessions,
    refreshExtSessions,
    attachExternalRef,
    showToast,
    t,
    togglePendingSkill,
    togglePendingDccRef,
    openDccSetupDrawer,
    attachWorkspaceFile,
  ]);

  const hasAtMentionDraft = /(?:^|\s)@[^\s]*$/.test(composerText);
  useEffect(() => {
    if (hasAtMentionDraft && extSessions.length === 0) {
      void refreshExtSessions();
    }
  }, [hasAtMentionDraft, extSessions.length, refreshExtSessions]);

  const extPickerSources = useMemo(() => {
    const order = ['codex', 'claude-code', 'antigravity', 'codebuddy', 'workbuddy', 'openmausbot'];
    const present = new Set(extSessions.map((s) => normalizeExternalSourceId(s.source)));
    const list = order.filter((id) => present.has(id));
    return list.length > 0 ? list : order.slice(0, 5);
  }, [extSessions]);

  const extPickerSessions = useMemo(() => {
    const q = extMentionQuery.trim().toLowerCase();
    return extSessions
      .filter((s) => {
        if (extMentionSource !== 'all' && normalizeExternalSourceId(s.source) !== extMentionSource) {
          return false;
        }
        if (!q) return true;
        return (
          s.title.toLowerCase().includes(q) ||
          (s.space_name || '').toLowerCase().includes(q) ||
          (s.git_branch || '').toLowerCase().includes(q) ||
          externalSourceLabel(s.source).toLowerCase().includes(q)
        );
      })
      .slice(0, 12);
  }, [extSessions, extMentionSource, extMentionQuery]);

  useOverlayOcclusion(
    plusMenuOpen ||
      modelPopoverOpen ||
      policyOpen ||
      moreOpen ||
      extMentionOpen ||
      Boolean(inlineMenu && inlineMenu.length > 0),
  );

  const applyInlineItem = (index: number) => {
    if (!inlineMenu || !inlineMenu[index]) return;
    const chosen = inlineMenu[index];
    const nextText = composerText.replace(/[@$/][^\s@$/]*$/, '');
    setComposerText(nextText);
    chosen.onSelect();
    setAcIndex(0);
  };

  const chatUnsupported = cuemeshAgents.find(agent => agent.id === (activeThread?.agentId || leadAgentId))?.can_chat === false;

  // Focus the real textarea when a draft becomes active or when an explicit
  // New Chat / session-selection action increments composerFocusSeq, so the
  // composer is immediately editable and exposed to native accessibility.
  // Track the last consumed sequence in the store so cross-view mounts (e.g.,
  // switching from Settings or ExternalSessionLiveView back to a Muse thread)
  // still honor a pre-mount increment without re-focusing on later unrelated
  // remounts.
  useEffect(() => {
    const consumedSeq = useWorkbenchStore.getState().composerFocusConsumedSeq;
    const focusRequested = composerFocusSeq > 0 && composerFocusSeq !== consumedSeq;
    if ((!activeThread?.isDraft && !focusRequested) || chatUnsupported) {
      if (focusRequested && chatUnsupported) {
        useWorkbenchStore.setState({ composerFocusConsumedSeq: composerFocusSeq });
      }
      return;
    }
    const focusTimer = setTimeout(() => {
      if (focusRequested) {
        useWorkbenchStore.setState({ composerFocusConsumedSeq: composerFocusSeq });
      }
      const el = textareaRef.current;
      if (!el) return;
      el.focus({ preventScroll: true });
      setComposerFocused(true);
    }, 0);
    return () => clearTimeout(focusTimer);
  }, [activeThread?.id, activeThread?.isDraft, chatUnsupported, composerFocusSeq]);
  const externalRefsLoading = pendingExternalRefs.some((r) => Boolean(r.loading));
  const externalRefsFailed = pendingExternalRefs.some((r) => Boolean(r.failed));
  const hasAttachments = pendingFiles.length > 0 || pendingImages.length > 0;
  const imageDelivery = referenceImageDelivery(
    cuemeshRuntimes.find(runtime => runtime.agent_id === (activeThread?.agentId ?? activeAgentId)) as AgentRuntime | undefined,
  );
  const review = currentRunReview(activeThread);
  const canSend =
    !pendingChoice &&
    !review && !pendingFiles.some(file => file.readState) && !pendingImages.some(image => image.uploadState === 'uploading') &&
    !chatUnsupported &&
    !externalRefsLoading &&
    !externalRefsFailed &&
    (inputText.trim().length > 0 ||
      pendingFiles.length > 0 ||
      pendingImages.length > 0 ||
      pendingFeedRefs.length > 0 ||
      pendingExternalRefs.length > 0);

  const preparePromptWithExternalRefs = useCallback(
    (
      draftKey: string,
    ): {
      ready: boolean;
      combinedText?: string;
      consumedRefs: PendingExternalSessionRef[];
    } => {
      const liveRefs = useExternalSessionsStore.getState().getExternalRefsForDraft(draftKey);
      if (selectedPlan && liveRefs.length) {
        showToast(t('runtimePicker.textOnly'));
        return { ready: false, consumedRefs: [] };
      }
      if (liveRefs.some((r) => Boolean(r.loading))) {
        showToast('正在压缩跨端会话引用，请稍候…');
        return { ready: false, consumedRefs: [] };
      }
      if (liveRefs.some((r) => Boolean(r.failed))) {
        showToast('存在压缩失败的跨端会话引用，请重试或移除后再发送');
        return { ready: false, consumedRefs: [] };
      }
      if (liveRefs.length === 0) {
        return { ready: true, consumedRefs: [] };
      }
      const digestPrefix = liveRefs.map((r) => r.promptContext).join('\n\n');
      const userBody = useWorkbenchStore.getState().composerText.trim();
      const combinedText = userBody ? `${digestPrefix}\n\n${userBody}` : digestPrefix;
      clearExternalRefs(draftKey);
      return { ready: true, combinedText, consumedRefs: liveRefs };
    },
    [clearExternalRefs, selectedPlan, showToast, t],
  );

  const handleSubmitWithExternalRefs = useCallback(async () => {
    if (chatUnsupported) return;
    const draftKey = resolveExternalRefDraftKey(useWorkbenchStore.getState().activeThreadId);
    const prepared = preparePromptWithExternalRefs(draftKey);
    if (!prepared.ready) return;
    if (prepared.combinedText !== undefined) {
      setComposerText(prepared.combinedText);
      await sendPrompt();
      return;
    }
    await sendForegroundPrompt();
  }, [chatUnsupported, preparePromptWithExternalRefs, setComposerText, sendPrompt]);

  const handleQueueWithExternalRefs = useCallback(() => {
    if (chatUnsupported) return;
    const draftKey = resolveExternalRefDraftKey(useWorkbenchStore.getState().activeThreadId);
    const prepared = preparePromptWithExternalRefs(draftKey);
    if (!prepared.ready) return;
    if (prepared.combinedText !== undefined) {
      setComposerText(prepared.combinedText);
    }
    enqueueComposerPrompt();
  }, [chatUnsupported, preparePromptWithExternalRefs, setComposerText, enqueueComposerPrompt]);

  const handleSteerWithExternalRefs = useCallback(async () => {
    if (chatUnsupported) return;
    const storeState = useWorkbenchStore.getState();
    const panel = linkedDcc();
    if (linkedFollowUp || panel !== undefined) {
      if (!panel || !currentLinkedDcc(panel, cuemeshClient.getBaseUrl()) ||
          storeState.activeThreadId !== activeThreadId) {
        showToast(t('chat.dccTargetUnavailable'));
        return;
      }
      // Keep citations on the normal bound send path, including its per-thread queue.
      await handleSubmitWithExternalRefs();
      return;
    }
    if (storeState.pendingImages.length || storeState.pendingFiles.length || storeState.quotedSelection ||
        storeState.pendingFeedRefs.length || storeState.pendingThreadRefs.length || storeState.pendingSkillIds.length ||
        storeState.pendingDccRefs.length) {
      await handleSubmitWithExternalRefs();
      return;
    }
    const initiatingThreadId = storeState.activeThreadId;
    const draftKey = resolveExternalRefDraftKey(initiatingThreadId);
    const originalUserBody = storeState.composerText;
    const prepared = preparePromptWithExternalRefs(draftKey);
    if (!prepared.ready) return;
    if (prepared.combinedText !== undefined) {
      setComposerText(prepared.combinedText);
    }
    await steerActiveTurn(undefined, 'steer', {
      targetThreadId: initiatingThreadId ?? undefined,
      fallbackComposerText: originalUserBody,
      onAborted: () => {
        if (prepared.consumedRefs.length > 0) {
          restoreExternalRefs(prepared.consumedRefs, draftKey);
        }
      },
    });
  }, [
    handleSubmitWithExternalRefs,
    chatUnsupported,
    preparePromptWithExternalRefs,
    setComposerText,
    steerActiveTurn,
    restoreExternalRefs,
    linkedFollowUp, activeThreadId, showToast, t,
  ]);

  useEffect(() => {
    if (pendingFeedRefs.length > 0) {
      window.setTimeout(() => {
        textareaRef.current?.focus();
      }, 40);
    }
  }, [pendingFeedRefs.length]);

  const handleKeyDown = (ev: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (ev.defaultPrevented) return;
    const boundary = composition.key(ev.nativeEvent);
    if (boundary === 'candidate') return;
    if (boundary === 'committed') {
      ev.preventDefault();
      ev.stopPropagation();
      return;
    }
    if (ev.key === 'Escape' && dictation.cancel()) {
      ev.preventDefault();
      return;
    }
    if (ev.key === 'Enter' && ev.repeat && composerVoiceMeta?.inputModality === 'voice_dictation') {
      ev.preventDefault();
      return;
    }
    if (ev.key === 'Enter' && (!ev.shiftKey || ev.altKey) && (!embedded || submitAction(ev.nativeEvent, submitMode) === 'send') &&
        !dictation.readyToSubmit(activeThreadId, composerText)) {
      ev.preventDefault();
      if (embedded) ev.stopPropagation();
      return;
    }
    if (inlineMenu && inlineMenu.length > 0) {
      if (ev.key === 'ArrowDown') {
        ev.preventDefault();
        setAcIndex((i) => (i + 1) % inlineMenu.length);
        return;
      }
      if (ev.key === 'ArrowUp') {
        ev.preventDefault();
        setAcIndex((i) => (i - 1 + inlineMenu.length) % inlineMenu.length);
        return;
      }
      if (ev.key === 'Enter' || ev.key === 'Tab') {
        ev.preventDefault();
        applyInlineItem(acIndex % inlineMenu.length);
        return;
      }
      if (ev.key === 'Escape') {
        ev.preventDefault();
        setSuggestionsDismissed(true);
        setAcIndex(0);
        return;
      }
    }

    if (!embedded && ev.key === 'Enter' && ev.altKey) {
      ev.preventDefault();
      if (canSend) {
        handleQueueWithExternalRefs();
      }
      return;
    }

    if (
      !embedded &&
      isRunning &&
      canSend &&
      submitMode !== 'ctrlEnter' &&
      ev.key === 'Enter' &&
      (ev.ctrlKey || ev.metaKey) &&
      !ev.shiftKey &&
      !ev.altKey
    ) {
      ev.preventDefault();
      void handleSteerWithExternalRefs();
      return;
    }

    const action = submitAction(ev.nativeEvent, submitMode);
    if (action) {
      ev.preventDefault();
      if (embedded) ev.stopPropagation();
      if (action === 'send' && canSend) {
        const directSlash = matchExactSlashCommand(composerText);
        if (directSlash) {
          setComposerText('');
          executeSlashCommand(directSlash);
          return;
        }
        void handleSubmitWithExternalRefs();
      }
    }
  };

  const handlePaste = (ev: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const clipboard = ev.clipboardData;
    // Text and native undo stay with the focused editor. A file transfer can
    // also carry absolute file paths as text, which must not enter a message.
    if (ev.defaultPrevented || !clipboard || !hasAttachmentFiles(clipboard)) return;
    ev.preventDefault();
    const transfer = attachmentBatch(clipboard);
    const owner = useWorkbenchStore.getState();
    const isCurrent = captureDraftGuard(owner);
    const input = textareaRef.current;
    const cursorStart = input?.selectionStart;
    const cursorEnd = input?.selectionEnd;
    const clipboardText = clipboard.getData('text/plain');
    const insertText = (text: string) => {
      if (!text || !isCurrent(useWorkbenchStore.getState()) ||
          owner.composerText !== useWorkbenchStore.getState().composerText ||
          input !== textareaRef.current || cursorStart !== input?.selectionStart ||
          cursorEnd !== input?.selectionEnd) return;
      dictation.cancel();
      const textarea = textareaRef.current;
      const current = useWorkbenchStore.getState().composerText;
      const start = textarea?.selectionStart ?? current.length;
      const end = textarea?.selectionEnd ?? start;
      const next = `${current.slice(0, start)}${text}${current.slice(end)}`;
      setComposerText(next);
      window.requestAnimationFrame(() => {
        const nextTextarea = textareaRef.current;
        if (!nextTextarea || nextTextarea !== input || !isCurrent(useWorkbenchStore.getState()) ||
            nextTextarea.ownerDocument?.activeElement !== nextTextarea ||
            useWorkbenchStore.getState().composerText !== next) return;
        const caret = start + text.length;
        nextTextarea.setSelectionRange(caret, caret);
        nextTextarea.focus({ preventScroll: true });
      });
    };

    const attach = ({ files, unavailable }: AttachmentBatch) => {
      if (textareaRef.current !== input || !isCurrent(useWorkbenchStore.getState())) return;
      if (clipboardText) insertText(attachmentCaption(clipboardText, files));
      if (files.length) void attachNativeFileList(files);
      if (unavailable) showToast(t('chat.attachments.transferUnavailable'));
    };
    if (transfer instanceof Promise) {
      // Do not consult the system clipboard after asynchronous work. Its
      // contents may already belong to a different copy operation.
      void transfer.then(attach);
      return;
    }
    if (transfer.files.length || typeof window === 'undefined' || !('__TAURI_INTERNALS__' in window) ||
        ev.nativeEvent?.isTrusted !== true) {
      attach(transfer);
      return;
    }

    // Tauri alone can supply CF_HDROP when WebView2 exposes no readable item.
    void readNativeClipboardFiles().then(({ files, rejected }) => {
      if (textareaRef.current !== input || !isCurrent(useWorkbenchStore.getState())) return;
      if (clipboardText) insertText(attachmentCaption(clipboardText, files));
      if (files.length) void attachNativeFilePaths(files);
      if (rejected.length || !files.length) showToast(t('chat.attachments.transferUnavailable'));
    });
  };

  const currentModelObj = modelCatalog.models.find(m => m.value === modelCatalog.currentModel);

  const liveCallBusyRef = useRef(false);
  const toggleLiveCall = useCallback(async () => {
    if (liveCallBusyRef.current) return;
    liveCallBusyRef.current = true;
    try {
      if (isLiveCallActive(livePhase)) {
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
        !isLiveCallActive(livePhase) &&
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
        ...liveChatOptions(sessionId),
        agentId: activeThread?.agentId ?? leadAgentId ?? null,
        context: `Workspace mode: ${workspaceMode}`,
        channelNotOpenMessage: t('liveCall.channelNotOpen'),
      });
    } catch (error) {
      showToast(error instanceof Error ? error.message : String(error));
    } finally {
      liveCallBusyRef.current = false;
    }
  }, [
    activeThread,
    showToast,
    leadAgentId,
    livePhase,
    t,
    toggleStoreLiveCall,
    workspaceMode,
  ]);

  const chooseModel = liveControls.ownsChat ? liveControls.props.onSelectModel : selectModelOption;
  const liveModels = liveControls.ownsChat ? liveControls.props.choices : null;
  const modelLocked = liveControls.ownsChat && (!!liveControls.props.modelUnavailable || !!liveCall.pendingModel);
  const modelDisabled = useCallback((value: string) => modelLocked ||
    !!liveModels?.find(choice => choice.value === value)?.disabled, [liveModels, modelLocked]);

  // Ctrl/⌘+Shift+M mutes, Ctrl/⌘+Shift+H hangs up — the same bindings
  // OpenMausBot uses, so the gesture carries over between tools.
  useEffect(() => {
    if (embedded || !isLiveCallActive(livePhase)) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      const action = resolveCallShortcut(event);
      if (!action) return;
      event.preventDefault();
      if (action === 'mute') toggleLiveMute();
      else void useLiveCallStore.getState().hangUp();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [embedded, livePhase, toggleLiveMute]);

  const activeBackend = currentRuntime(
    pickerAgent, cuemeshRuntimes,
    modelCatalog.preferenceScope?.agentId === pickerAgent ? modelCatalog.preferenceScope.backend : undefined,
    runtimeConfig?.backend,
  );
  const previewDefault = useModelWarmup(workbench, pickerAgent, activeBackend, liveControls.ownsChat);
  const runtimeLabel = getBuiltInRuntimeOption(selectedPlan?.engine ?? activeBackend)?.shortLabel || agentDisplayName;
  const declaredModel = cuemeshAgents.find(agent => agent.id === pickerAgent)?.model?.trim();
  const engineDefault = previewDefault || (declaredModel && declaredModel !== 'default' ? declaredModel : t('runtimePicker.defaultModel'));
  const unverifiedChoice = modelCatalog.unconfirmed && !!modelCatalog.models.length;
  const retainedChoice = unverifiedChoice && currentModelObj &&
    cuemeshClient.isCurrentModelCatalog(modelCatalog, pickerAgent, owner.sessionId);
  const resolvedCurrentModelLabel = unverifiedChoice && !retainedChoice
    ? t('runtimePicker.needs_verification')
    : modelCatalog.source === 'default' || (modelCatalog.unconfirmed && !retainedChoice)
      ? engineDefault : (currentModelObj?.label || modelCatalog.currentModel || engineDefault).replace(/\s*\(Default Alias\)/i, '');
  const displayedModel = liveControls.ownsChat && liveControls.props.brainModelLabel ||
    pendingChoice?.label || selectedPlan?.label || resolvedCurrentModelLabel;
  const synchronizingModel = liveControls.ownsChat ? !!liveCall.pendingModel :
    !!pendingChoice || workbench.pendingModelWrite === pickerAgent || !!modelCatalog.refreshing;
  const modelStatus = synchronizingModel
    ? t(!liveControls.ownsChat && pendingChoice ? 'composer.modelPending' : 'runtimePicker.syncing') :
    !liveControls.ownsChat && selectedPlan && selectedPlan.status !== 'confirmed'
    ? t('runtimePicker.' + (selectedPlan.status === 'admitted' ? 'waiting' :
      selectedPlan.status === 'selected' ? 'nextTurn' : 'unverified'))
    : unverifiedChoice && !liveControls.ownsChat ? t('runtimePicker.unverified') : '';
  const displayedEffort = !pendingChoice && !selectedPlan && !liveControls.ownsChat && !modelCatalog.unconfirmed && modelCatalog.source !== 'default'
    ? effortLabel(modelCatalog.efforts.find(item => item.value === modelCatalog.currentEffort))
    : undefined;
  const displayedTone = effortTone(effortScale(modelCatalog.efforts).levels, modelCatalog.currentEffort);
  const modelTriggerName = t('runtimePicker.open', { model: [runtimeLabel, displayedModel, displayedEffort].filter(Boolean).join(' · ') })
    + (modelStatus ? ' · ' + modelStatus : '');
  const sendTitle = submitMode
    ? `${t(isRunning ? 'composer.parallel' : 'composer.send')} (${submitShortcut(submitMode)})`
    : isRunning ? t('composer.parallel') : t('composer.sendTooltip');
  const policySession = activeThread?.isDraft || activeThread?.id !== activeThreadId
    ? null : activeThread?.cuemeshSessionId ?? null;
  const permission = usePermissionStatus(policySession, pickerAgent, liveControls.ownsChat || !!selectedPlan,
    liveControls.activePermission);
  const permissionTitle = [permission.title, permission.label].filter(Boolean).join(' · ');
  const layered = (!embedded || home) && !minimal && !bottomDock;
  const existingThread = Boolean(
    activeThread &&
      !activeThread.isDraft &&
      (activeThread.turns.length > 0 || activeThread.running || Boolean(activeThread.activeRunId)),
  );
  const showContext = layered && !workspaceBarExpanded && !existingThread;
  const privateScope = JSON.stringify([ownerKey(owner), pickerAgent, modelCatalog.currentModel, activeBackend]);
  const privateBlocked = voiceListening || isLiveCallActive(livePhase) || linkedFollowUp || !workbench.cuemeshOnline;
  const closeTemporary = privateBlocked || (!!temporary && temporary.scope !== privateScope);
  useEffect(() => {
    if (closeTemporary && temporary) dismissTemporary();
  }, [closeTemporary, temporary, dismissTemporary]);

  function temporaryCandidate() {
    const model = modelCatalog.currentModel;
    return !embedded && !!pickerAgent && !!model && activeBackend === 'codex' && !selectedPlan &&
      !privateBlocked && !synchronizingModel && !modelCatalog.unconfirmed &&
      modelCatalog.models.some(item => item.value === model && !item.disabled) &&
      cuemeshClient.isCurrentModelCatalog(modelCatalog, pickerAgent, policySession);
  }

  function beginTemporary() {
    closePicker();
    const model = modelCatalog.currentModel;
    if (!pickerAgent || !model || !temporaryCandidate()) {
      showToast(t('temporary.choose'));
      return;
    }
    setTemporary({
      scope: privateScope, agent: pickerAgent, model, label: displayedModel, origin: cuemeshClient.getBaseUrl(),
      connection: cuemeshClient.getConnectionRevision(),
    });
  }

  return (
    <div ref={rootContainerRef} className="dcc-composer shrink-0 px-3 pb-4 pt-1 sm:px-5 lg:px-6">
      {temporary && !closeTemporary && <Suspense fallback={null}>
        <TemporaryConversation target={temporary} dismiss={dismissTemporary} />
      </Suspense>}
      <div className="relative mx-auto w-full max-w-[min(840px,100%)]">
        {/* Queued Messages Card (strictly scoped to the active thread) */}
        {visibleQueuedPrompts.length > 0 && (
          <div className="mb-2.5 overflow-hidden rounded-[14px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] px-3.5 py-2.5 text-[12px]">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="font-semibold text-[var(--dcc-text)]">排队消息</span>
                <span className="grid h-[18px] min-w-[18px] place-items-center rounded-full bg-[var(--dcc-active)] px-1.5 font-mono-tabular text-[11px] font-medium text-[var(--dcc-text)]">
                  {visibleQueuedPrompts.length}
                </span>
                <span className="text-[11.5px] text-[var(--dcc-muted)]">
                  {isRunning ? '当前回复完成后自动顺序执行' : '待发送'}
                </span>
              </div>

              <button
                type="button"
                onClick={() => setQueueCollapsed((v) => !v)}
                className="rounded p-1 text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
              >
                <ChevronDown
                  size={14}
                  className={`transition-transform ${queueCollapsed ? '-rotate-90' : ''}`}
                />
              </button>
            </div>

            {!queueCollapsed && (
              <div className="mt-2 space-y-1.5">
                {visibleQueuedPrompts.map((qp) => (
                  <div
                    key={qp.id}
                    className="flex items-center justify-between gap-3 rounded-[10px] border border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] px-2.5 py-2"
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-2.5">
                      {qp.thumbnailUrl && (
                        <img
                          src={qp.thumbnailUrl}
                          alt="Queued attachment"
                          className="h-[34px] w-[34px] shrink-0 rounded-[6px] border border-[var(--dcc-divider)] object-cover"
                        />
                      )}
                      <p className="line-clamp-2 text-[12.5px] leading-[1.48] text-[var(--dcc-text)]">
                        {qp.text}
                      </p>
                    </div>

                    <div className="flex shrink-0 items-center gap-1 text-[var(--dcc-muted)]">
                      <button
                        type="button"
                        disabled={linkedFollowUp || Boolean(qp.imageRefs?.length || qp.fileRefs?.length || qp.threadRefs?.length ||
                          qp.feedRefs?.length || qp.quotedText || qp.skillChips?.length || qp.dccRun?.target)}
                        onClick={() => {
                          if (linkedDcc() !== undefined) return;
                          const queuedItem = qp;
                          const queuedIndex = queuedPrompts.findIndex(
                            (q) => q.id === queuedItem.id,
                          );
                          const targetThreadId = activeThread?.id;
                          const isPersonal = Boolean(
                            activeThread?.cuemeshSessionId?.startsWith('personal_'),
                          );
                          removeQueuedPrompt(queuedItem.id);
                          void steerActiveTurn(
                            queuedItem.text,
                            'steer',
                            {
                              targetThreadId,
                              onAborted: () => {
                                useWorkbenchStore.setState((s) => {
                                  if (s.queuedPrompts.some((q) => q.id === queuedItem.id)) return s;
                                  const next = [...s.queuedPrompts];
                                  const insertAt =
                                    queuedIndex >= 0 ? Math.min(queuedIndex, next.length) : 0;
                                  next.splice(insertAt, 0, queuedItem);
                                  return { queuedPrompts: next };
                                });
                              },
                            },
                          );
                        }}
                        title={linkedFollowUp ? t('composer.steer') :
                          activeThread?.cuemeshSessionId?.startsWith('personal_')
                            ? '优先发给主助理（后台运行中的任务不会被取消）'
                            : '立即插队打断当前回复并发送'
                        }
                        className="grid h-7 w-7 place-items-center rounded-lg hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
                      >
                        <ArrowRight size={13.5} />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          editQueuedPrompt(qp.id);
                          textareaRef.current?.focus();
                        }}
                        title="编辑排队消息"
                        className="grid h-7 w-7 place-items-center rounded-lg hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
                      >
                        <Pencil size={13} />
                      </button>
                      <button
                        type="button"
                        onClick={() => removeQueuedPrompt(qp.id)}
                        title="删除排队消息"
                        className="grid h-7 w-7 place-items-center rounded-lg hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-failed)]"
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Docked active goals bar attached above the composer */}
        {showDockedOngoingGoal && primaryOngoingGoal && (
          <div
            data-testid="codex-ongoing-goal-bar"
            className="flex items-center justify-between gap-2 rounded-t-[15px] border border-b-0 border-[var(--dcc-card-border)] bg-[var(--dcc-pane)] px-3.5 py-2 text-[12px]"
          >
            <button
              type="button"
              onClick={() => setGoalsPanelOpen(true)}
              className="flex min-w-0 flex-1 items-center gap-2 text-left"
              title="点击展开全部进行中的目标 (CueMesh Autonomy)"
            >
              <CircleDot
                size={13.5}
                className="shrink-0 text-[var(--dcc-secondary)]"
              />
              <span className="shrink-0 font-medium text-[var(--dcc-secondary)]">
                进行中的目标
              </span>
              <span className="truncate text-[var(--dcc-text)]">
                {primaryOngoingGoal.title}
              </span>
              {ongoingAutonomyTasks.length > 1 && (
                <span className="shrink-0 rounded-full bg-[var(--dcc-card)] px-1.5 py-0.5 font-mono-tabular text-[10px] text-[var(--dcc-muted)]">
                  +{ongoingAutonomyTasks.length - 1}
                </span>
              )}
            </button>

            <div className="flex shrink-0 items-center gap-1 text-[var(--dcc-muted)]">
              <button
                type="button"
                onClick={() => void runAutonomyTask(primaryOngoingGoal.id)}
                title="立即推进该目标"
                className="grid h-6 w-6 place-items-center rounded-md hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
              >
                <Play size={11.5} />
              </button>
              <button
                type="button"
                onClick={() => void deleteAutonomyTask(primaryOngoingGoal.id)}
                title="移除该目标"
                className="grid h-6 w-6 place-items-center rounded-md hover:bg-[color-mix(in_srgb,var(--dcc-failed)_10%,transparent)] hover:text-[var(--dcc-failed)]"
              >
                <Trash2 size={11.5} />
              </button>
            </div>
          </div>
        )}

        {(() => {
          const personalSessionId = resolvePersonalSessionId(threads, leadAgentId);
          const isPersonalThread =
            activeAgentId === leadAgentId &&
            (!activeThreadId || activeThreadId === personalSessionId);
          const storeState = useWorkbenchStore.getState();
          const boundDir = (activeThread?.projectDir || storeState.draftProjectDir || '').trim();
          const boundBranch = (activeThread?.gitBranch || storeState.draftGitBranch || '').trim();
          const hasBoundProject = Boolean(boundDir);
          const compactContext = isPersonalThread || home || minimal;
          const barMode = resolveProjectContextBarMode({
            workspaceMode,
            hasBoundProject,
            explicitlyExpanded: workspaceBarExpanded,
            isPersonalThread: compactContext,
          });
          if (existingThread && !workspaceBarExpanded && hasBoundProject) return null;
          if (showContext && hasBoundProject) return null;
          if (existingThread && !workspaceBarExpanded && !hasBoundProject) {
            return (
              <AutoSpaceContextPill
                key={`${activeThreadId ?? '__draft__'}::${activeAgentId ?? ''}`}
                composerText={composerText}
                boundProjectDir={boundDir}
                boundBranch={boundBranch}
              />
            );
          }
          if (showContext || barMode === 'hidden' || (barMode === 'bound-pill' && !workspaceBarExpanded)) {
            return (
              <AutoSpaceContextPill
                key={`${activeThreadId ?? '__draft__'}::${activeAgentId ?? ''}`}
                composerText={composerText}
                boundProjectDir={boundDir}
                boundBranch={boundBranch}
              />
            );
          }
          return (
            <ProjectContextBar
              mode={barMode}
              explicitlyExpanded={workspaceBarExpanded}
              onRequestExpand={() => setWorkspaceBarExpanded(true)}
              onDismiss={
                layered || compactContext || workspaceMode !== 'studio'
                  ? () => setWorkspaceBarExpanded(false)
                  : undefined
              }
            />
          );
        })()}

        {lastHangupSummary && <LiveCallSummaryCard summary={lastHangupSummary} onDismiss={dismissHangupSummary} />}
        <LiveCallBar
          phase={livePhase}
          interruptStatus={liveInterruptStatus}
          onInterrupt={interruptLiveTurn}
          playback={playbackReady ? playback : undefined}
          onSkipPlayback={skipPlayback}
          muted={liveMuted}
          speakerMuted={liveSpeakerMuted}
          expanded={liveExpanded}
          provider={liveProvider}
          voiceModelLabel={liveVoiceModel}
          voiceModelVerified={liveCall.voiceModelVerified}
          {...liveControls.props}
          environmentLabel={liveEnvironmentLabel}
          pendingApprovalCount={(() => {
            const targetSession = liveActiveSessionId || activeThread?.cuemeshSessionId || '';
            return targetSession ? (pendingApprovalsBySession[targetSession]?.length ?? 0) : 0;
          })()}
          onFocusApprovals={() => {
            const targetSession = liveActiveSessionId || activeThread?.cuemeshSessionId || '';
            const focusCard = () => {
              document
                .getElementById('pending-approvals-anchor')
                ?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            };
            if (targetSession && activeThread?.cuemeshSessionId !== targetSession) {
              void selectThread(targetSession).then(() => {
                window.requestAnimationFrame(focusCard);
              });
            } else {
              focusCard();
            }
          }}
          agentName={agentDisplayName}
          heard={liveHeard}
          caption={liveCaption}
          progressLabel={liveProgressLabel}
          transcriptTurns={liveTranscriptTurns}
          ringbackStyle={ringbackStyle}
          audioStream={liveAudioStream}
          elapsedSec={liveElapsedSec}
          onToggleMute={toggleLiveMute}
          onToggleSpeakerMute={toggleLiveSpeakerMute}
          onToggleExpanded={toggleLiveExpanded}
          onCycleRingtone={cycleLiveRingtone}
          onHangUp={() => void liveCall.hangUp()}
          onOpenWebLink={(url, label) => openBrowserTab(url, label)}
        />

        {/* Docked Inline Status Card (`/status` or Context Ring) */}
        <ComposerStatusTray
          open={composerStatusOpen}
          sessionId={activeThread?.cuemeshSessionId ?? null}
          memoryLines={personalMemoryGauge?.lines ?? 0}
          isRunning={isRunning}
          fastMode={fastMode}
          persistentMode={persistentMode}
          onClose={() => setComposerStatusOpen(false)}
          onToggleFast={toggleFastMode}
          onTogglePersistent={togglePersistentMode}
          persistentAvailable={!!workbench.runCapabilities?.persistent}
          onCompacted={(saved) =>
            showToast(
              t('contextBudget.compactedToast', {
                saved: formatCompactTokens(saved),
                defaultValue: `Compacted · saved ${formatCompactTokens(saved)} tokens`,
              }),
            )
          }
        />

        {/* Unified Single-Surface Composer Box + Tightly Anchored Slash / Mention Palette */}
        <div className="relative z-10">
          {/* Cascading @ Cross-App Session Picker (Icon-First Source Filter + Search) */}
          {extMentionOpen && (
            <div
              data-testid="mention-ext-picker"
              className="absolute bottom-full left-0 right-0 z-50 mb-2 rounded-[13px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-popover)] p-2.5"
              style={{ boxShadow: 'var(--dcc-shadow-pop)' }}
            >
              <div className="mb-2 flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setExtMentionOpen(false)}
                    className="grid h-6 w-6 place-items-center rounded-[6px] text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
                    title="关闭"
                  >
                    <ArrowLeft size={13} />
                  </button>
                  <span className="text-[12px] font-semibold text-[var(--dcc-text)]">
                    引用跨端会话
                  </span>
                </div>

                {/* Icon-Only Client Filter Bar */}
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    data-testid="mention-ext-filter-all"
                    onClick={() => setExtMentionSource('all')}
                    title="全部客户端"
                    className={`rounded-[6px] px-1.5 py-0.5 text-[10.5px] transition-colors ${
                      extMentionSource === 'all'
                        ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                        : 'text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
                    }`}
                  >
                    全部
                  </button>
                  {extPickerSources.map((srcId) => {
                    const active = extMentionSource === srcId;
                    return (
                      <button
                        key={srcId}
                        type="button"
                        data-testid={`mention-ext-filter-${srcId}`}
                        onClick={() => setExtMentionSource(active ? 'all' : srcId)}
                        title={externalSourceLabel(srcId)}
                        className={`grid h-[24px] w-[24px] place-items-center rounded-[6px] transition-colors ${
                          active
                            ? 'bg-[var(--dcc-active)] ring-1 ring-[var(--dcc-border-strong)]'
                            : 'opacity-75 hover:bg-[var(--dcc-hover)] hover:opacity-100'
                        }`}
                      >
                        <ExternalSourceIcon source={srcId} size={14} />
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="relative mb-2">
                <Search
                  size={12.5}
                  className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--dcc-muted)]"
                />
                <input
                  autoFocus
                  data-testid="mention-ext-search"
                  value={extMentionQuery}
                  onChange={(e) => setExtMentionQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      setExtMentionOpen(false);
                      textareaRef.current?.focus();
                    }
                  }}
                  placeholder="搜索跨端会话标题、仓库或分支…"
                  className="h-[30px] w-full rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] pl-7 pr-3 text-[12px] text-[var(--dcc-text)] placeholder:text-[var(--dcc-muted)] focus:outline-none"
                />
              </div>

              <div className="max-h-[210px] space-y-0.5 overflow-y-auto">
                {extPickerSessions.length === 0 ? (
                  <div className="px-2.5 py-4 text-center text-[11.5px] text-[var(--dcc-muted)]">
                    未找到匹配的跨端会话
                  </div>
                ) : (
                  extPickerSessions.map((sess, idx) => (
                    <button
                      key={`${sess.source}:${sess.external_id}`}
                      type="button"
                      data-testid={`mention-ext-row-${idx}`}
                      onClick={() => {
                        void attachExternalRef(sess, externalRefDraftKey);
                        setExtMentionOpen(false);
                        showToast(`已压缩引用 ${externalSourceLabel(sess.source)} 会话`);
                        window.setTimeout(() => textareaRef.current?.focus(), 30);
                      }}
                      className="flex w-full items-center justify-between gap-2.5 rounded-[8px] px-2.5 py-1.5 text-left transition-colors hover:bg-[var(--dcc-hover)]"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <ExternalSourceIcon source={sess.source} size={15} showTooltip />
                        <div className="min-w-0">
                          <div className="truncate text-[12px] font-medium text-[var(--dcc-text)]">
                            {sess.title}
                          </div>
                          {sess.space_name && (
                            <div className="truncate font-mono-tabular text-[10px] text-[var(--dcc-muted)]">
                              {sess.space_name}
                              {sess.git_branch ? ` · ${sess.git_branch}` : ''}
                            </div>
                          )}
                        </div>
                      </div>
                      <span className="shrink-0 font-mono-tabular text-[10px] text-[var(--dcc-muted)]">
                        {sess.message_count} 条
                      </span>
                    </button>
                  ))
                )}
              </div>
            </div>
          )}

          {!extMentionOpen && inlineMenu && inlineMenu.length > 0 && (
            <div
              data-testid="composer-inline-menu"
              className="dcc-scroll-thin absolute bottom-full left-0 right-0 z-40 mb-2 max-h-[264px] overflow-y-auto rounded-[13px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-popover)] p-1.5"
              style={{ boxShadow: 'var(--dcc-shadow-pop)' }}
            >
              {inlineMenu.map((item, idx) => {
                const active = idx === acIndex % inlineMenu.length;
                if (item.slashId) {
                  const SlashIcon =
                    item.slashId === 'status'
                      ? Gauge
                      : item.slashId === 'fast'
                        ? Zap
                        : item.slashId === 'persistent'
                          ? InfinityIcon
                          : item.slashId === 'compact'
                            ? Minimize2
                            : item.slashId === 'new'
                              ? SquarePen
                              : item.slashId === 'tour'
                                ? Compass
                                : Sparkles;
                  return (
                    <button
                      key={item.key}
                      type="button"
                      data-testid={`slash-cmd-${item.slashId}`}
                      onMouseEnter={() => setAcIndex(idx)}
                      onClick={() => applyInlineItem(idx)}
                      className={`flex w-full items-center justify-between gap-3 rounded-[9px] px-3 py-2 text-left transition-colors ${
                        active ? 'bg-[var(--dcc-active)]' : 'hover:bg-[var(--dcc-hover)]'
                      }`}
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-2.5">
                        <SlashIcon
                          size={14.5}
                          strokeWidth={1.75}
                          className={`shrink-0 ${
                            active || item.active
                              ? 'text-[var(--dcc-text)]'
                              : 'text-[var(--dcc-muted)]'
                          }`}
                        />
                        <span className="shrink-0 whitespace-nowrap text-[13px] font-medium text-[var(--dcc-secondary)]">
                          {item.titleSegments ? (
                            item.titleSegments.map((seg, sIdx) => (
                              <span
                                key={sIdx}
                                className={
                                  seg.matched
                                    ? 'font-semibold text-[var(--dcc-text)]'
                                    : active
                                      ? 'text-[var(--dcc-text)]'
                                      : ''
                                }
                              >
                                {seg.text}
                              </span>
                            ))
                          ) : (
                            <span className={active ? 'text-[var(--dcc-text)]' : ''}>
                              {item.label}
                            </span>
                          )}
                        </span>
                        <span className="min-w-0 truncate text-[12.5px] text-[var(--dcc-muted)]">
                          {item.sub}
                        </span>
                      </div>
                      {item.active && (
                        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--dcc-connected)]" />
                      )}
                    </button>
                  );
                }
                return (
                  <button
                    key={item.key}
                    type="button"
                    data-testid={item.isExtRoot ? 'mention-ext-root' : undefined}
                    onMouseEnter={() => setAcIndex(idx)}
                    onClick={() => applyInlineItem(idx)}
                    className={`flex w-full items-center justify-between gap-3 rounded-[8px] px-3 py-1.5 text-left transition-colors ${
                      active ? 'bg-[var(--dcc-active)]' : 'hover:bg-[var(--dcc-hover)]'
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      {item.isExtRoot ? (
                        <span className="inline-flex shrink-0 items-center -space-x-1">
                          {extPickerSources.slice(0, 4).map((sid) => (
                            <span
                              key={sid}
                              className="inline-flex rounded-full bg-[var(--dcc-card)] p-[1px] ring-1 ring-[var(--dcc-divider)]"
                            >
                              <ExternalSourceIcon source={sid} size={12} />
                            </span>
                          ))}
                        </span>
                      ) : item.iconSource ? (
                        <ExternalSourceIcon source={item.iconSource} size={14.5} />
                      ) : null}
                      <div className="min-w-0">
                        <div className="truncate font-mono-tabular text-[12px] font-medium text-[var(--dcc-text)]">
                          {item.label}
                        </div>
                        <div className="truncate text-[11px] text-[var(--dcc-muted)]">{item.sub}</div>
                      </div>
                    </div>
                    {item.group && (
                      <span className="shrink-0 rounded bg-[var(--dcc-hover)] px-1.5 py-0.5 text-[10px] text-[var(--dcc-muted)]">
                        {item.group}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}

          <FocusComposer
            layered={layered}
            disabled={chatUnsupported}
            mascot={home && showContext && !visibleQueuedPrompts.length && !isRunning && !isLiveCallVisible(livePhase) &&
              !composerStatusOpen && !showDockedOngoingGoal && !lastHangupSummary && <ComposerBuddy />}
            context={showContext && <ProjectContextBar compactRow mode="full"
              onRequestExpand={() => setWorkspaceBarExpanded(true)} />}
            boxStyle={
              showDockedOngoingGoal && !composerStatusOpen
                ? {
                    borderTopLeftRadius: '0px',
                    borderTopRightRadius: '0px',
                    borderBottomLeftRadius: 'var(--dcc-composer-radius, 20px)',
                    borderBottomRightRadius: 'var(--dcc-composer-radius, 20px)',
                  }
                : workspaceMode === 'studio' &&
                    !inputText.includes('\n') &&
                    pendingFiles.length === 0 &&
                    pendingImages.length === 0 &&
                    pendingFeedRefs.length === 0 &&
                    pendingThreadRefs.length === 0 &&
                    pendingDccRefs.length === 0 &&
                    pendingSkillIds.length === 0 &&
                    !quotedSelection
                  ? { borderRadius: '24px' }
                  : { borderRadius: 'var(--dcc-composer-radius, 20px)' }
            }
          >
          <ComposerHeight field={textareaRef} text={inputText} compact={!!bottomDock}
            adjustable={!embedded && !home && !bottomDock && !showFriendlyComposerLink} />
          {!embedded && !home && !minimal && (
            <ComposerSnow empty={!inputText && !isRunning && !isLiveCallActive(livePhase)} />
          )}
          {quotedSelection && (() => {
            const urlMatch = quotedSelection.match(/\((https?:\/\/[^\s)]+)\)/);
            const urlStr = urlMatch?.[1] || '';
            let hostLabel = '';
            if (urlStr) {
              try {
                hostLabel = new URL(urlStr).host;
              } catch {
                hostLabel = urlStr;
              }
            }
            const cleanSnippet = urlMatch
              ? quotedSelection.replace(urlMatch[0], '').trim()
              : quotedSelection.trim();
            const isElementQuote = /^<[a-z0-9_-]+>/i.test(cleanSnippet) || Boolean(urlStr);
            return (
              <div className="mb-2 flex items-center gap-1.5">
                <div className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-[8px] border border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] px-2 py-1 text-[11.5px] text-[var(--dcc-secondary)]">
                  {isElementQuote ? (
                    <Crosshair size={11.5} className="shrink-0 text-[var(--dcc-muted)]" />
                  ) : (
                    <Globe size={11.5} className="shrink-0 text-[var(--dcc-muted)]" />
                  )}
                  <span className="min-w-0 truncate font-medium text-[var(--dcc-text)]">
                    {cleanSnippet || hostLabel}
                  </span>
                  {hostLabel && (
                    <button
                      type="button"
                      onClick={() => openBrowserTab(urlStr, hostLabel)}
                      title={urlStr}
                      className="shrink-0 rounded bg-[var(--dcc-hover)] px-1.5 py-0.5 font-mono-tabular text-[10px] text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]"
                    >
                      {hostLabel}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setQuotedSelection(null)}
                    className="ml-0.5 shrink-0 rounded p-0.5 text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
                  >
                    <X size={11.5} />
                  </button>
                </div>
              </div>
            );
          })()}

          {(Boolean(composerVoiceMeta) ||
            showFriendlyComposerLink ||
            pendingImages.length > 0 ||
            pendingFeedRefs.length > 0 ||
            pendingThreadRefs.length > 0 ||
            pendingExternalRefs.length > 0 ||
            pendingFiles.length > 0 ||
            pendingDccRefs.length > 0 ||
            pendingSkillIds.length > 0) && (
            <div className="mb-2 flex flex-wrap items-center gap-2">
              {composerVoiceMeta && (
                <div data-testid="voice-modality-pill" className="inline-flex">
                  <AgentVoiceModalityPill
                    modality={{
                      source:
                        composerVoiceMeta.inputModality === 'voice_live_call'
                          ? 'voice_live'
                          : 'voice_stt',
                      sttEngine: composerVoiceMeta.provider,
                      locale: composerVoiceMeta.locale,
                      mayContainAsrTypos: composerVoiceMeta.possibleHomophones,
                    }}
                    onToggleAsrAware={(enabled) =>
                      setComposerVoiceMeta({
                        ...composerVoiceMeta,
                        possibleHomophones: enabled,
                      })
                    }
                    onClear={() => setComposerVoiceMeta(null)}
                    labels={{
                      voiceStt: '语音转文字',
                      voiceLive: '实时通话',
                      asrAware: '自动纠偏',
                      clear: '移除语音元数据标记',
                    }}
                  />
                </div>
              )}
              {pendingExternalRefs.map((eref) => (
                <div
                  key={`${eref.key}:${eref.requestId}`}
                  data-testid="pending-ext-ref-pill"
                  data-ref-status={eref.failed ? 'failed' : eref.loading ? 'loading' : 'ready'}
                  title={
                    eref.failed
                      ? `${externalSourceLabel(eref.source)} · 压缩失败：${eref.error || '未知错误'}`
                      : `${externalSourceLabel(eref.source)} · ${eref.summary}`
                  }
                  className={`inline-flex h-[28px] max-w-[360px] items-center gap-1.5 rounded-[8px] border pl-2 pr-1.5 text-[11.5px] ${
                    eref.failed
                      ? 'border-[var(--dcc-pr-error-border)] bg-[var(--dcc-pr-error-bg)] text-[var(--dcc-pr-error-fg)]'
                      : 'border-[var(--dcc-pr-ready-border)] bg-[var(--dcc-pr-ready-bg)] text-[var(--dcc-text)]'
                  }`}
                >
                  <ExternalSourceIcon source={eref.source} size={13.5} />
                  <span className="truncate font-medium">{eref.title}</span>
                  <span
                    className={`shrink-0 font-mono-tabular text-[10px] ${
                      eref.failed ? 'text-[var(--dcc-pr-error-fg)]' : 'text-[var(--dcc-muted)]'
                    }`}
                  >
                    {eref.failed ? '压缩失败' : eref.loading ? '压缩中…' : `~${eref.estimatedTokens}t`}
                  </span>
                  {eref.failed && (
                    <button
                      type="button"
                      data-testid="retry-ext-ref-btn"
                      onClick={() => void retryExternalRef(eref.key, externalRefDraftKey)}
                      title="重试压缩跨端会话引用"
                      className="rounded p-0.5 text-[var(--dcc-pr-error-fg)] hover:opacity-80"
                    >
                      <RotateCcw size={11} />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => removeExternalRef(eref.key, externalRefDraftKey)}
                    title="移除跨端会话引用"
                    className="rounded p-0.5 text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]"
                  >
                    <X size={11} />
                  </button>
                </div>
              ))}
              {pendingThreadRefs.map((tref) => (
                <div
                  key={tref.sessionId}
                  className="inline-flex h-[28px] max-w-[340px] items-center gap-1.5 rounded-[8px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-canvas)] pl-2 pr-1.5 text-[11.5px] text-[var(--dcc-text)]"
                >
                  <History size={12.5} className="shrink-0 text-[var(--dcc-link)]" />
                  <button
                    type="button"
                    onClick={() => void selectThread(tref.sessionId)}
                    title={`${tref.title} (${tref.messageCount} messages)`}
                    className="flex min-w-0 items-center gap-1.5 text-left hover:underline"
                  >
                    <span className="shrink-0 rounded bg-[var(--dcc-hover)] px-1.5 py-0.5 font-mono-tabular text-[10px] text-[var(--dcc-secondary)]">
                      {t('threadMenu.refBadge', 'Thread')}
                    </span>
                    <span className="truncate font-medium">{tref.title}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => removePendingThreadRef(tref.sessionId)}
                    title={t('threadMenu.removeRef', 'Remove thread reference')}
                    className="rounded p-0.5 text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]"
                  >
                    <X size={11} />
                  </button>
                </div>
              ))}
              {pendingFeedRefs.map((feed) => (
                <div
                  key={feed.id}
                  className="inline-flex h-[28px] max-w-[340px] items-center gap-1.5 rounded-[8px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-canvas)] pl-2 pr-1.5 text-[11.5px] text-[var(--dcc-text)]"
                >
                  <Compass size={12.5} className="shrink-0 text-[var(--dcc-link)]" />
                  <button
                    type="button"
                    onClick={() => {
                      if (feed.linkUrl) {
                        openBrowserTab(feed.linkUrl, feed.title.slice(0, 28));
                      }
                    }}
                    title={`${feed.title}\n点击在右侧内置容器中预览原文`}
                    className="flex min-w-0 items-center gap-1.5 text-left hover:underline"
                  >
                    <span className="shrink-0 rounded bg-[var(--dcc-hover)] px-1.5 py-0.5 font-mono-tabular text-[10px] text-[var(--dcc-secondary)]">
                      {feed.topicTag || '动态'}
                    </span>
                    <span className="truncate font-medium">{feed.title}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => removePendingFeedRef(feed.id)}
                    title="移除动态引用"
                    className="rounded p-0.5 text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]"
                  >
                    <X size={11} />
                  </button>
                </div>
              ))}

              {hasAttachments && <div data-attachment-tray className="dcc-scroll-thin flex max-h-40 w-full min-w-0 flex-wrap gap-2 overflow-x-hidden overflow-y-auto p-1">
                {pendingImages.length > 0 && (imageDelivery !== 'model' || pendingImages.length > 1) &&
                  <p className="w-full text-xs text-[var(--dcc-secondary)]">
                    {t(imageDelivery === 'session' ? 'chat.attachments.sessionOnly'
                      : imageDelivery === 'adapter' ? 'chat.attachments.adapterReference' : 'chat.attachments.reference')}
                  </p>}
                {pendingImages.map(image => <ImageAttachment key={image.id} image={image}
                  preview={<ConversationGallery compact pictures={[{
                    id: image.id, src: image.dataUrl, alt: attachmentName(image.name),
                  }]} />}
                  onRemove={removePendingImage} onRetry={retryPendingImage} />)}
                {pendingFiles.map(file => <FileAttachment key={file.id} file={file} reviewDialog={VideoReviewDialog}
                  onOpenFile={openFileInRightPane} onRemove={removePendingFile} onRetry={retryPendingFile} />)}
              </div>}

              {pendingDccRefs.map((dccId) => {
                const meta = resolveDccReferenceMeta(dccId, instances);
                return (
                  <div
                    key={dccId}
                    className="inline-flex h-[26px] items-center gap-1.5 rounded-full border border-[var(--dcc-border-strong)] bg-[var(--dcc-canvas)] pl-2 pr-1.5 text-[11px] text-[var(--dcc-text)]"
                  >
                    <DccBrandLogo dccApp={meta.dccId} size={12.5} />
                    <button
                      type="button"
                      onClick={() => {
                        if (meta.online) {
                          openDccLiveViewportTab(meta.dccId, `${meta.displayName} 实时视口`);
                        } else {
                          void openDccSetupDrawer(meta.dccId);
                        }
                      }}
                      title={
                        meta.online
                          ? `${meta.displayName} 在线 (${meta.scene || 'untitled'}) · 点击在右侧边栏打开实时视口与磁吸分屏`
                          : `${meta.displayName} 未在线 · 点击查看官方 dccmcp 适配器安装与路径配置`
                      }
                      className="inline-flex items-center gap-1 text-left"
                    >
                      <span>@{meta.displayName}</span>
                      {!meta.online && (
                        <span className="rounded bg-[var(--dcc-hover)] px-1 py-0.2 text-[9.5px] text-[var(--dcc-muted)]">
                          待接入
                        </span>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => togglePendingDccRef(dccId)}
                      className="rounded p-0.5 text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]"
                    >
                      <X size={11} />
                    </button>
                  </div>
                );
              })}

              {pendingSkillIds.map((sk) => (
                <div
                  key={sk}
                  className="inline-flex h-[26px] items-center gap-1 rounded-full border border-[var(--dcc-border-strong)] bg-[var(--dcc-canvas)] pl-2.5 pr-1.5 font-mono-tabular text-[11px] text-[var(--dcc-secondary)]"
                >
                  <span>${sk}</span>
                  <button
                    type="button"
                    onClick={() => void togglePendingSkill(sk)}
                    className="rounded p-0.5 text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]"
                  >
                    <X size={11} />
                  </button>
                </div>
              ))}

              {showFriendlyComposerLink && standaloneComposerLink && (
                <div
                  data-testid="composer-detected-link"
                  className="inline-flex h-[28px] max-w-[360px] items-center gap-1.5 rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] pl-2 pr-1.5 text-[11.5px] text-[var(--dcc-text)]"
                >
                  <button
                    type="button"
                    onClick={() => openBrowserTab(standaloneComposerLink.url, standaloneComposerLink.label)}
                    title={`${standaloneComposerLink.url}\n点击在右侧内置容器中打开`}
                    className="flex min-w-0 items-center gap-1.5 text-left text-[var(--dcc-link)] hover:underline"
                  >
                    {standaloneComposerLink.kind === 'github-pr' || standaloneComposerLink.kind === 'github-issue' ? (
                      <GitPullRequest size={11.5} className="shrink-0 text-[var(--dcc-pr-ready-fg)]" />
                    ) : (
                      <Globe size={11.5} className="shrink-0 text-[var(--dcc-muted)]" />
                    )}
                    <span className="min-w-0 truncate font-medium">{standaloneComposerLink.label}</span>
                  </button>
                  <button
                    type="button"
                    aria-label="编辑链接"
                    title="编辑链接"
                    onClick={() => {
                      setComposerFocused(true);
                      window.requestAnimationFrame(() => textareaRef.current?.focus({ preventScroll: true }));
                    }}
                    className="shrink-0 rounded p-1 text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
                  >
                    <Pencil size={11} />
                  </button>
                  <button
                    type="button"
                    aria-label="移除链接"
                    title="移除链接"
                    onClick={() => setComposerText('')}
                    className="shrink-0 rounded p-1 text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
                  >
                    <X size={11} />
                  </button>
                </div>
              )}
            </div>
          )}

          {activeThread && review && <RunReviewNotice key={activeThread.id} threadId={activeThread.id} owner={review} />}
          {chatUnsupported && (
            <p role="status" className="text-xs text-[var(--dcc-secondary)]">{t('composer.chatUnsupported')}</p>
          )}
          <textarea
            data-testid="composer-input"
            data-session-id={activeThread?.cuemeshSessionId || undefined}
            data-session-draft={activeThread?.isDraft ? 'true' : 'false'}
            readOnly={chatUnsupported}
            ref={textareaRef}
            aria-label={t('composer.messageTo', { agent: agentDisplayName })}
            enterKeyHint={submitMode === 'ctrlEnter' ? 'enter' : 'send'}
            rows={submitMode && !bottomDock ? 2 : 1}
            value={inputText}
            onChange={(ev) => {
              dictation.cancel();
              setComposerText(ev.target.value);
            }}
            onFocus={() => setComposerFocused(true)}
            onCompositionStart={() => composition.start()}
            onCompositionEnd={event => composition.finish(event.timeStamp)}
            onKeyUp={() => composition.release()}
            onBlur={() => {
              composition.reset();
              window.setTimeout(() => {
                if (document.activeElement !== textareaRef.current) setComposerFocused(false);
              }, 0);
            }}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            placeholder={chatUnsupported ? undefined : `发消息，输入 @ 引用文件或跨端会话…`}
            style={{ fontWeight: 'var(--dcc-chat-weight, 400)' }}
            className={`${showFriendlyComposerLink ? 'sr-only' : ''} min-h-[26px] w-full resize-none overflow-y-hidden border-0 bg-transparent px-0 py-0.5 text-[14px] leading-[1.6] text-[var(--dcc-text)] outline-none ring-0 placeholder:text-[var(--dcc-muted)] focus:border-0 focus:outline-none focus:ring-0`}
          />
          {voiceListening && (
            <div role="status" data-testid="composer-dictation-listening"
              className="flex min-w-0 items-center gap-2 px-3 py-1 text-xs leading-4 text-[var(--dcc-text)]">
              <Mic aria-hidden="true" size={14} className="shrink-0 text-[var(--dcc-connected)]" />
              <span className="min-w-0 truncate">{t('liveCall.phaseLive')}</span>
            </div>
          )}
          {dictation.error && !voiceListening && (
            <p role="status" className="mt-1 text-[11px] leading-[1.45] text-[var(--dcc-failed)]">
              {dictation.error}。可在设置 → 语音中选择 Web Speech 或配置本地语音运行时。
            </p>
          )}

          <input
            ref={imageInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            multiple
            className="hidden"
            onChange={(e) => {
              if (e.target.files && e.target.files.length > 0) {
                void attachNativeFileList(e.target.files);
              }
              e.target.value = '';
            }}
          />
          <input
            ref={diskFileInputRef}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => {
              if (e.target.files && e.target.files.length > 0) {
                void attachNativeFileList(e.target.files);
              }
              e.target.value = '';
            }}
          />

          <FocusToolbar leading={
            <>
              <div className="relative shrink-0">
                <button
                  ref={plusBtnRef}
                  aria-label={t('chatMenu.add')}
                  aria-haspopup="dialog"
                  aria-expanded={plusMenuOpen}
                  type="button"
                  onClick={() => {
                    setHeaderPicker(false);
                    setPlusMenuOpen((v) => !v);
                    setPlusSubView('root');
                    setDccFilterQuery('');
                    setModelPopoverOpen(false);
                  }}
                  className={`grid h-[30px] w-[30px] place-items-center rounded-full transition-all active:scale-[0.95] ${
                    plusMenuOpen
                      ? 'bg-[var(--dcc-active)] text-[var(--dcc-text)]'
                      : 'text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
                  }`}
                  title={t('composer.plusFiles')}
                >
                  <Plus size={15} strokeWidth={1.75} />
                </button>

                <AnchoredPopover
                  open={plusMenuOpen}
                  role="dialog"
                  ariaLabel={t(plusSubView === 'dcc' ? 'chatMenu.dcc' : 'chatMenu.add')}
                  margin={16}
                  onClose={closePicker}
                  anchorRef={pickerAnchor}
                  fitAvailable
                  side={headerPicker ? 'bottom' : 'top'}
                  align="start"
                  estimatedWidth={320}
                  estimatedHeight={340}
                  className="dcc-composer-popover dcc-picker-panel dcc-scroll-thin w-[min(320px,calc(100vw-32px))] overflow-y-auto rounded-[12px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-popover)] p-1.5 text-[12.5px]"
                >
                    {plusSubView === 'root' ? (
                      <>
                        <div className="px-2.5 pb-1 pt-1 text-[10.5px] font-medium text-[var(--dcc-muted)]">
                          {t('composer.plusAddSection', 'Add')}
                        </div>

                        <button
                          type="button"
                          onClick={() => {
                            setPlusMenuOpen(false);
                            setFilePickerOpen(true);
                          }}
                          className="flex w-full items-center gap-2.5 rounded-[8px] px-2.5 py-1.5 text-left text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
                        >
                          <FolderOpen size={14} className="shrink-0" />
                          <span className="min-w-0 flex-1 truncate">
                            {t('composer.plusFilesAndFolders', 'Files and folders')}
                          </span>
                          <span className="shrink-0 text-[10.5px] text-[var(--dcc-muted)]">
                            {t('composer.plusWorkspaceBadge', 'Workspace')}
                          </span>
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            setPlusMenuOpen(false);
                            diskFileInputRef.current?.click();
                          }}
                          className="flex w-full items-center gap-2.5 rounded-[8px] px-2.5 py-1.5 text-left text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
                        >
                          <HardDrive size={14} className="shrink-0" />
                          <span className="min-w-0 flex-1 truncate">
                            {t('composer.plusLocalFiles', 'Add files from local disk...')}
                          </span>
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            setPlusMenuOpen(false);
                            imageInputRef.current?.click();
                          }}
                          className="flex w-full items-center gap-2.5 rounded-[8px] px-2.5 py-1.5 text-left text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
                        >
                          <ImagePlus size={14} className="shrink-0" />
                          <span className="min-w-0 flex-1 truncate">
                            {t('composer.plusUploadImage', 'Upload reference screenshot / image...')}
                          </span>
                        </button>

                        <button
                          type="button"
                          data-testid="composer-dispatch-coding-task"
                          onClick={() => {
                            if (!dictation.readyToSubmit(activeThreadId, composerText)) return;
                            setPlusMenuOpen(false);
                            void dispatchCodingTaskFromPersonal({
                              prompt: composerText.trim() || undefined,
                            });
                          }}
                          className="flex w-full items-center gap-2.5 rounded-[8px] px-2.5 py-1.5 text-left text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
                        >
                          <FileCode2 size={14} className="shrink-0" />
                          <span className="min-w-0 flex-1 truncate">
                            派发为研发任务{' '}
                            <span className="ml-1 text-[11px] text-[var(--dcc-muted)]">
                              独立项目目录、代码 Diff 与日志
                            </span>
                          </span>
                        </button>

                        <button
                          type="button"
                          data-testid="composer-bind-workspace-btn"
                          onClick={() => {
                            setPlusMenuOpen(false);
                            setWorkspaceBarExpanded((v) => !v);
                          }}
                          className="flex w-full items-center gap-2.5 rounded-[8px] px-2.5 py-1.5 text-left text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
                        >
                          <FolderOpen size={14} className="shrink-0" />
                          <span className="min-w-0 flex-1 truncate">
                            {t(workspaceBarExpanded ? 'composerPanel.hideProject' : 'composerPanel.editProject')}
                          </span>
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            setPlusMenuOpen(false);
                            setGoalsPanelOpen(true);
                          }}
                          className="flex w-full items-center gap-2.5 rounded-[8px] px-2.5 py-1.5 text-left text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
                        >
                          <Target size={14} className="shrink-0" />
                          <span className="min-w-0 flex-1 truncate">
                            {t('composer.plusGoals', 'Goals')}{' '}
                            <span className="ml-1 text-[11px] text-[var(--dcc-muted)]">
                              {t('composer.plusGoalsHint', 'Set ongoing goals to pursue')}
                            </span>
                          </span>
                        </button>
                        {plusMenuOpen && pickerAgent && temporaryCandidate() && (
                          <TemporaryEntry agent={pickerAgent} scope={privateScope}
                            origin={cuemeshClient.getBaseUrl()} connection={cuemeshClient.getConnectionRevision()}
                            onOpen={beginTemporary} />
                        )}

                        <button
                          type="button"
                          data-testid="composer-open-magpie"
                          onClick={() => { closePicker(); openMagpieTab(); }}
                          className="flex w-full min-w-0 shrink-0 items-center gap-2.5 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-left text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
                        >
                          <Blocks size={14} className="shrink-0" aria-hidden />
                          <span className="min-w-0 flex-1 truncate">{t('guidance.tips.magpie')}</span>
                        </button>

                        {/* Available DCC applications and workspace connections. */}
                        <button
                          type="button"
                          ref={dccTriggerRef}
                          onClick={() => setPlusSubView('dcc')}
                          className="flex w-full items-center justify-between gap-2 rounded-[8px] px-2.5 py-1.5 text-left text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
                        >
                          <span className="flex items-center gap-2.5">
                            <Cpu size={14} className="shrink-0" />
                            <span className="min-w-0 truncate">{t('chatMenu.dcc')}</span>
                          </span>
                          <span className="inline-flex items-center gap-1 font-mono-tabular text-[11px] text-[var(--dcc-muted)]">
                            <span>{t('chatMenu.count', { count: instances.filter((item) => item.online).length })}</span>
                            <ChevronRight size={12.5} />
                          </span>
                        </button>

                        {/* Recent Threads Section */}
                        {threads.some((t) => t.id !== activeThreadId) && (
                          <>
                            <div className="my-1.5 h-[1px] bg-[var(--dcc-divider)]" />
                            <div className="px-2.5 pb-1 text-[10.5px] font-medium text-[var(--dcc-muted)]">
                              {t('composer.plusThreadsSection', 'Reference past threads')}
                            </div>
                            {threads
                              .filter((t) => t.id !== activeThreadId)
                              .slice(0, 5)
                              .map((th) => {
                                const attached = pendingThreadRefs.some(
                                  (r) => r.sessionId === th.id,
                                );
                                return (
                                  <button
                                    key={th.id}
                                    type="button"
                                    onClick={() => {
                                      void attachThreadRef(th.id, th.title);
                                      setPlusMenuOpen(false);
                                      showToast(
                                        t('composer.attachedThreadToast', 'Referenced thread "{{title}}"', {
                                          title: th.title || th.id,
                                        }),
                                      );
                                    }}
                                    className="flex w-full items-center justify-between gap-2 rounded-[8px] px-2.5 py-1.5 text-left text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
                                  >
                                    <span className="flex min-w-0 items-center gap-2">
                                      <MessageSquare size={13} className="shrink-0 text-[var(--dcc-muted)]" />
                                      <span className="truncate">
                                        {th.title || t('composer.untitledThread', 'Untitled thread')}
                                      </span>
                                    </span>
                                    <span className="shrink-0 text-[10.5px] text-[var(--dcc-muted)]">
                                      {attached
                                        ? t('composer.threadAttachedBadge', 'Attached')
                                        : t('composer.threadBadge', 'Thread')}
                                    </span>
                                  </button>
                                );
                              })}
                          </>
                        )}

                        {/* Open Browser Tabs Section */}
                        {rightTabs.some((t) => t.kind === 'browser' && Boolean(t.url)) && (
                          <>
                            <div className="my-1.5 h-[1px] bg-[var(--dcc-divider)]" />
                            <div className="px-2.5 pb-1 text-[10.5px] font-medium text-[var(--dcc-muted)]">
                              {t('composer.plusTabsSection', 'Browser tabs')}
                            </div>
                            {rightTabs
                              .filter((t) => t.kind === 'browser' && Boolean(t.url))
                              .slice(0, 5)
                              .map((bt) => {
                                const host = (bt.url || '')
                                  .replace(/^https?:\/\//i, '')
                                  .split('/')[0];
                                return (
                                  <button
                                    key={bt.id}
                                    type="button"
                                    onClick={() => {
                                      setQuotedSelection(
                                        `[Web context: ${bt.title || host} (${bt.url})]`,
                                      );
                                      setPlusMenuOpen(false);
                                      showToast(
                                        t('composer.attachedTabToast', 'Referenced tab "{{title}}"', {
                                          title: bt.title || host,
                                        }),
                                      );
                                    }}
                                    className="flex w-full items-center justify-between gap-2 rounded-[8px] px-2.5 py-1.5 text-left text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
                                  >
                                    <span className="flex min-w-0 items-center gap-2">
                                      <Globe size={13} className="shrink-0 text-[var(--dcc-muted)]" />
                                      <span className="truncate">{bt.title || host}</span>
                                    </span>
                                    <span className="shrink-0 font-mono text-[10px] text-[var(--dcc-muted)]">
                                      {host}
                                    </span>
                                  </button>
                                );
                              })}
                          </>
                        )}

                        {/* Skills & Plugins Section */}
                        <div className="my-1.5 h-[1px] bg-[var(--dcc-divider)]" />
                        <div className="px-2.5 pb-1 text-[10.5px] font-medium text-[var(--dcc-muted)]">
                          {t('composer.plusSkillsSection', 'Plugins & skills')}
                        </div>
                        {skills.slice(0, 4).map((sk) => {
                          const selected = pendingSkillIds.includes(sk.id);
                          return (
                            <button
                              key={sk.id}
                              type="button"
                              onClick={() => {
                                togglePendingSkill(sk.id);
                                setPlusMenuOpen(false);
                                showToast(
                                  t('composer.boundSkillToast', 'Bound skill ${{id}}', { id: sk.id }),
                                );
                              }}
                              className="flex w-full items-center justify-between gap-2 rounded-[8px] px-2.5 py-1.5 text-left text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
                            >
                              <span className="flex min-w-0 items-center gap-2">
                                <Zap size={13} className="shrink-0 text-[var(--dcc-muted)]" />
                                <span className="truncate font-mono text-[11.5px]">${sk.id}</span>
                              </span>
                              {selected ? (
                                <Check size={12.5} className="shrink-0 text-[var(--dcc-connected)]" />
                              ) : (
                                <span className="max-w-[110px] shrink-0 truncate text-[10.5px] text-[var(--dcc-muted)]">
                                  {sk.description || 'Skill'}
                                </span>
                              )}
                            </button>
                          );
                        })}

                        <button
                          type="button"
                          onClick={() => {
                            setPlusMenuOpen(false);
                            setRailView('plugins');
                          }}
                          className="flex w-full items-center gap-2.5 rounded-[8px] px-2.5 py-1.5 text-left text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
                        >
                          <Blocks size={14} className="shrink-0" />
                          <span>{t('composer.openPluginsCenter', 'Open Plugins & Skills Center...')}</span>
                        </button>
                        {!embedded && <SnowPreference />}
                      </>
                    ) : (
                      /* Searchable 43-DCC Selector Sub-Panel */
                      <div className="space-y-1.5" onKeyDown={(event) => {
                        if (event.nativeEvent.isComposing || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
                        const options = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('input,button[aria-pressed]'));
                        if (!options.length) return;
                        event.preventDefault();
                        event.stopPropagation();
                        const index = options.indexOf(event.target as HTMLElement);
                        options[(index + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length]?.focus();
                      }}>
                        <div className="flex items-center gap-2 border-b border-[var(--dcc-divider)] pb-1.5">
                          <button
                            type="button"
                            aria-label={headerPicker ? t('proactive.common.dismiss') : t('chatMenu.back')}
                            onClick={() => {
                              if (headerPicker) {
                                closePicker();
                                return;
                              }
                              setPlusSubView('root');
                              requestAnimationFrame(() => dccTriggerRef.current?.focus());
                            }}
                            className="grid h-6 w-6 place-items-center rounded hover:bg-[var(--dcc-hover)]"
                          >
                            {headerPicker ? <X size={14} /> : <ArrowLeft size={14} />}
                          </button>
                          <div className="relative min-w-0 flex-1">
                            <Search
                              size={12}
                              className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-[var(--dcc-muted)]"
                            />
                            <input
                              autoFocus
                              value={dccFilterQuery}
                              onChange={(e) => setDccFilterQuery(e.target.value)}
                              aria-label={t('chatMenu.search')}
                              placeholder={t('chatMenu.search')}
                              className="h-[26px] w-full rounded-[6px] bg-[var(--dcc-canvas)] pl-6 pr-2 text-[11.5px] text-[var(--dcc-text)]"
                            />
                          </div>
                        </div>

                        <div className="dcc-scroll-thin max-h-[min(288px,calc(100vh-104px))] space-y-2 overflow-y-auto pr-0.5">
                          {!filteredDccPicker.live.length && !filteredDccPicker.catalogRest.length &&
                            <p role="status" className="p-2 text-xs text-[var(--dcc-muted)]">{t('chatMenu.empty')}</p>}
                          {filteredDccPicker.live.length > 0 && (
                            <div className="space-y-0.5">
                              <div className="px-2 py-0.5 text-[10.5px] font-medium text-[var(--dcc-muted)]">
                                {t('chatMenu.online')} · {filteredDccPicker.live.length}
                              </div>
                              {filteredDccPicker.live.map((inst) => {
                                const selected = pendingDccRefs.includes(inst.id);
                                return (
                                  <button
                                    key={inst.id}
                                    type="button"
                                    aria-pressed={selected}
                                    title={inst.name}
                                    onClick={() => {
                                      togglePendingDccRef(inst.id);
                                      closePicker();
                                    }}
                                    className="flex w-full items-center justify-between gap-2 rounded-[7px] px-2 py-1.5 text-left text-[12px] hover:bg-[var(--dcc-hover)]"
                                  >
                                    <span className="flex min-w-0 items-center gap-2">
                                      <DccBrandLogo dccApp={inst.dccApp} size={14} />
                                      <span className="truncate text-[var(--dcc-text)]">
                                        {inst.name}
                                      </span>
                                    </span>
                                    <span className="flex shrink-0 items-center gap-1.5">
                                      <span className="h-1.5 w-1.5 rounded-full bg-[var(--dcc-connected)]" />
                                      {selected && <Check size={12} />}
                                    </span>
                                  </button>
                                );
                              })}
                            </div>
                          )}

                          <div className="space-y-0.5">
                            <div className="px-2 py-0.5 text-[10.5px] font-medium text-[var(--dcc-muted)]">
                              {t('chatMenu.catalog')} · {filteredDccPicker.catalogRest.length}
                            </div>
                            {filteredDccPicker.catalogRest.map((prod) => {
                              const selected = pendingDccRefs.includes(prod.id);
                              return (
                                <button
                                  key={prod.id}
                                  type="button"
                                  title={prod.name}
                                  aria-pressed={selected}
                                  onClick={() => {
                                    togglePendingDccRef(prod.id);
                                    closePicker();
                                  }}
                                  className="flex w-full items-center justify-between gap-2 rounded-[7px] px-2 py-1.5 text-left text-[12px] text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
                                >
                                  <span className="flex min-w-0 items-center gap-2">
                                    <DccBrandLogo dccApp={prod.id} size={14} />
                                    <span className="truncate">{prod.name}</span>
                                  </span>
                                  {selected ? (
                                    <Check size={12} />
                                  ) : (
                                    <span className="max-w-20 truncate text-[11px] text-[var(--dcc-muted)]">
                                      {prod.categoryLabel}
                                    </span>
                                  )}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      </div>
                    )}
                </AnchoredPopover>
              </div>

              {overflow.place('model', <>
              {/* A model selection belongs to the current agent and conversation. */}
              <div className="dcc-model-trigger relative min-w-0 shrink">
                <button
                  aria-label={modelTriggerName}
                  data-model-status={selectedPlan?.status}
                  ref={modelBtnRef}
                  onPointerEnter={warmModelPicker}
                  onFocus={warmModelPicker}
                  data-tour-anchor="model"
                  aria-expanded={modelPopoverOpen}
                  aria-haspopup="dialog"
                  type="button"
                  onClick={() => {
                    setPolicyOpen(false);
                    setModelPopoverOpen((v) => !v);
                    setPlusMenuOpen(false);
                  }}
                  aria-busy={synchronizingModel}
                  title={liveControls.ownsChat && liveCall.pendingModelLabel
                    ? t('liveCall.model.pending', { model: liveCall.pendingModelLabel }) : modelTriggerName}
                  className={`inline-flex h-[30px] max-w-full min-w-0 items-center gap-2 whitespace-nowrap rounded-full border px-2 text-[12px] transition-colors active:scale-[0.98] ${
                    modelPopoverOpen
                      ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] text-[var(--dcc-text)]'
                      : 'border-transparent text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
                  }`}
                >
                  {fastMode && (
                    <Zap
                      size={12.5}
                      strokeWidth={2}
                      fill="currentColor"
                      data-testid="composer-fast-bolt"
                      className="shrink-0 text-[var(--dcc-text)]"
                    />
                  )}
                  <ExternalSourceIcon source={selectedPlan?.engine ?? activeBackend} size={16} />
                  <span className="dcc-toolbar-engine-label dcc-toolbar-secondary-label min-w-0 max-w-[100px] shrink-0 truncate"
                    data-testid="composer-runtime-label">{runtimeLabel}</span>
                  <span className="dcc-toolbar-model-label min-w-0 max-w-[172px] flex-1 truncate font-medium">
                    {displayedModel}
                  </span>
                  {displayedEffort && <span aria-hidden className="dcc-model-effort dcc-toolbar-secondary-label"
                    data-motion="system" data-tone={displayedTone} data-peak={displayedTone === 'peak' || undefined}>
                    {displayedEffort}
                  </span>}
                  {modelStatus && !synchronizingModel && <span aria-hidden="true" className="dcc-model-pending" />}
                  {synchronizingModel
                    ? <LoaderCircle size={12} data-model-syncing aria-hidden className="shrink-0 motion-safe:animate-spin" />
                    : <ChevronDown size={11.5} className="shrink-0 opacity-70" />}
                </button>

                <AnchoredPopover
                  open={modelPopoverOpen}
                  onClose={closeModelPicker}
                  anchorRef={modelBtnRef}
                  side={home ? 'bottom' : 'top'}
                  fitAvailable
                  align="start"
                  estimatedWidth={444}
                  estimatedHeight={340}
                  margin={16}
                  role="dialog"
                  ariaLabel={t('runtimePicker.models')}
                  dataTestId="composer-model-picker"
                  className="dcc-model-sheet"
                >
                  <Suspense fallback={<span className="p-3 text-xs text-[var(--dcc-muted)]">{t('chat.loadingModels')}</span>}>
                    <ComposerModelPicker
                      key={JSON.stringify([activeThreadId, pickerAgent, activeBackend, liveControls.ownsChat, workbench.liveRosterRevision])}
                      engine={activeBackend}
                      agentId={pickerAgent}
                      agentName={agentDisplayName}
                      selected={liveControls.ownsChat ? liveControls.props.modelValue : modelCatalog.currentModel}
                      live={liveControls.ownsChat}
                      disabled={modelDisabled}
                      onSelect={chooseModel}
                      onClose={closeModelPicker}
                    />
                  </Suspense>
                </AnchoredPopover>
              </div>

              </>)}
            </>
          }>
              {overflow.place('preferences', <>
              <div className="dcc-policy-trigger relative shrink-0">
                <button
                  type="button"
                  ref={policyBtnRef}
                  data-testid="unified-execution-mode-toggle"
                  aria-haspopup="dialog"
                  aria-expanded={policyOpen}
                  title={permissionTitle}
                  aria-label={permissionTitle}
                  data-elevated={permission.elevated || undefined}
                  onClick={() => {
                    setPolicyOpen(open => !open);
                    setPlusMenuOpen(false);
                    setModelPopoverOpen(false);
                  }}
                  className="inline-flex h-[30px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2 text-[12px] text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] aria-expanded:bg-[var(--dcc-active)]"
                >
                  <Shield size={15} className="shrink-0" />
                  {permission.label && <span className="dcc-toolbar-secondary-label min-w-0 max-w-[9em] truncate">
                    {permission.label}
                  </span>}
                  <ChevronDown size={12} className="shrink-0 opacity-70" aria-hidden />
                </button>
                <AnchoredPopover open={policyOpen} onClose={() => setPolicyOpen(false)}
                  role="dialog" ariaLabel={t('executionPolicy.title')} anchorRef={policyBtnRef}
                  margin={16} side={home ? 'bottom' : 'top'} fitAvailable align="center" estimatedWidth={336} estimatedHeight={284}
                  className="overflow-hidden rounded-[10px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-popover)]">
                  <Suspense fallback={<p className="p-3 text-xs">{t('executionPolicy.status.loading')}</p>}>
                    <ExecutionPolicyMenu
                      key={`${policySession ?? 'draft'}:${activeThread?.agentId || activeAgentId || leadAgentId}:${workbench.liveRosterRevision}`}
                      sessionId={policySession}
                      agentId={activeThread?.agentId || activeAgentId || leadAgentId}
                      busy={isRunning || workbench.runtimeChangePending || !!workbench.pendingModelWrite || !!selectedPlan}
                      live={liveControls.ownsChat}
                      liveMode={liveControls.activePermission}
                      onClose={() => setPolicyOpen(false)} />
                  </Suspense>
                </AnchoredPopover>
              </div>

              </>)}
              <button ref={moreRef} type="button" data-tour-anchor="tools" aria-expanded={moreOpen}
                aria-label={t('composer.moreActions')} title={t('composer.moreActions')}
                className="dcc-composer-more hidden h-7 w-7 shrink-0 place-items-center rounded-full text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)]"
                onClick={() => {
                  setPlusMenuOpen(false);
                  setModelPopoverOpen(false);
                  setMoreOpen((open) => !open);
                }}>
                <MoreHorizontal size={16} />
              </button>
              <div ref={overflow.extra} className="dcc-composer-extra flex items-center gap-1" data-open={moreOpen || undefined}>
                {effectiveLayout.showComposerContextGauge && (
                  <ContextBudgetPopover
                    sessionId={activeThread?.cuemeshSessionId ?? null}
                    memoryLines={personalMemoryGauge?.lines ?? 0}
                    memoryPct={personalMemoryGauge?.pct ?? 8}
                    isRunning={isRunning}
                    statusTrayOpen={composerStatusOpen}
                    onToggleStatusTray={() => setComposerStatusOpen(!composerStatusOpen)}
                    onOpenMemory={() => setRailView('memory')}
                    onCompacted={(saved) =>
                      showToast(
                        t('contextBudget.compactedToast', {
                          saved: formatCompactTokens(saved),
                          defaultValue: `Compacted · saved ${formatCompactTokens(saved)} tokens`,
                        }),
                      )
                    }
                  />
                )}

                {canSend && (
                  <button
                    type="button"
                    onClick={() => {
                      if (dictation.readyToSubmit(activeThreadId, composerText)) handleQueueWithExternalRefs();
                    }}
                    className="grid h-[30px] w-[30px] place-items-center rounded-full text-[var(--dcc-muted)] transition-all hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)] active:scale-[0.95]"
                    title="加入排队消息 (Alt+Enter)"
                  >
                    <ListPlus size={14.5} strokeWidth={1.65} />
                  </button>
                )}

                <button
                  type="button"
                  aria-pressed={voiceListening}
                  aria-label={t('composer.micTooltip')}
                  disabled={isLiveCallActive(livePhase)}
                  onClick={() => void dictation.toggle()}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape' && dictation.cancel()) event.preventDefault();
                  }}
                  className={`grid h-[30px] w-[30px] place-items-center rounded-full transition-all active:scale-[0.95] ${
                    voiceListening
                      ? 'bg-[color-mix(in_srgb,var(--dcc-failed)_15%,transparent)] text-[var(--dcc-failed)]'
                      : 'text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
                  }`}
                  title={t('composer.micTooltip')}
                >
                  <Mic size={14.5} strokeWidth={1.65} />
                </button>

                <VoiceControlButton
                  disabled={voiceListening || isLiveCallActive(livePhase)}
                  onError={showToast}
                  context={() => buildVoiceControlContext(activeThread, useWorkbenchStore.getState)}
                />

                {/* Live call: CueMesh owns the upstream realtime session and
                    delegates every spoken utterance into the active thread. */}
                <button
                  type="button"
                  disabled={voiceListening && !isLiveCallActive(livePhase)}
                  onClick={() => void toggleLiveCall()}
                  aria-label={isLiveCallActive(livePhase) ? t('liveCall.hangUpHint') : t('liveCall.startHint')}
                  aria-disabled={!isLiveCallActive(livePhase) && !!liveCallUnavailableMessage() || undefined}
                  data-call-trigger
                  className={`relative grid h-[30px] w-[30px] place-items-center rounded-full transition-all active:scale-[0.95] ${
                    livePhase === 'connecting'
                      ? 'bg-[color-mix(in_srgb,var(--dcc-warning)_12%,transparent)] text-[var(--dcc-warning)]'
                      : isLiveCallActive(livePhase)
                        ? 'bg-[color-mix(in_srgb,var(--dcc-connected)_12%,transparent)] text-[var(--dcc-connected)] hover:bg-[color-mix(in_srgb,var(--dcc-connected)_20%,transparent)]'
                        : 'text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
                  }`}
                  title={isLiveCallActive(livePhase) ? t('liveCall.hangUpHint')
                    : (!voiceListening && liveCallUnavailableMessage()) || t('liveCall.startHint')}
                >
                  {livePhase === 'connecting' && (
                    <span className="pointer-events-none absolute inset-0 animate-ping rounded-full border border-[color-mix(in_srgb,var(--dcc-warning)_40%,transparent)]" />
                  )}
                  {isLiveCallActive(livePhase) ? (
                    <AudioLines size={14.5} strokeWidth={1.65} />
                  ) : (
                    <PhoneCall size={14.5} strokeWidth={1.65} />
                  )}
                </button>
              </div>

              <span
                className="mx-0.5 h-[16px] w-[1px] shrink-0 bg-[var(--dcc-divider)]"
                aria-hidden="true"
              />

              {isRunning && canSend && !hasAttachments && (
                <button
                  type="button"
                  onClick={() => {
                    if (dictation.readyToSubmit(activeThreadId, composerText)) void handleSteerWithExternalRefs();
                  }}
                  aria-label={linkedFollowUp ? followUpHint : t('composer.steer')}
                  className="dcc-steer inline-flex h-[30px] shrink-0 items-center whitespace-nowrap gap-1 rounded-full border border-[var(--dcc-border-strong)] bg-[var(--dcc-canvas)] px-2.5 text-[11px] font-medium text-[var(--dcc-text)] transition-all hover:bg-[var(--dcc-active)] active:scale-[0.96]"
                  title={linkedFollowUp ? followUpHint :
                    activeThread?.cuemeshSessionId?.startsWith('personal_')
                      ? '立即发送给主助理调度（保持后台任务继续运行）'
                      : '当前回合结束后自动发送（不会打断运行中的任务）'
                  }
                >
                  <Zap size={11.5} className="text-[var(--dcc-warning)]" />
                  <span>
                    {linkedFollowUp ? t(parallelFollowUp ? 'composer.send' : 'composer.steer')
                      : activeThread?.cuemeshSessionId?.startsWith('personal_')
                      ? t('composer.steerPersonal')
                      : t('composer.steer')}
                  </span>
                </button>
              )}

              {isRunning && !canSend ? (
                <button
                  type="button"
                  onClick={() => void cancelActiveRun()}
                  data-dcc-slot="stop"
                  aria-label={t('composer.stopTooltip')}
                  className="dcc-stop grid h-[30px] w-[30px] place-items-center rounded-full bg-[var(--dcc-ink-btn)] text-[var(--dcc-ink-btn-fg)] transition-all hover:opacity-85 active:scale-[0.94]"
                  title={t('composer.stopTooltip')}
                >
                  <Square size={10.5} fill="currentColor" />
                </button>
              ) : (
                <button
                  type="button"
                  disabled={!canSend}
                  onClick={() => {
                    if (!dictation.readyToSubmit(activeThreadId, composerText)) return;
                    const directSlash = matchExactSlashCommand(composerText);
                    if (directSlash) {
                      setComposerText('');
                      executeSlashCommand(directSlash);
                      return;
                    }
                    void handleSubmitWithExternalRefs();
                  }}
                  data-dcc-slot="send"
                  aria-label={sendTitle}
                  className={`dcc-send inline-flex h-[30px] shrink-0 items-center whitespace-nowrap justify-center rounded-full transition-all active:scale-[0.94] ${
                    chatSkin === 'antigravity-studio' || (isRunning && canSend)
                      ? 'gap-1 px-3'
                      : 'w-[30px]'
                  } ${
                    canSend
                      ? 'bg-[var(--dcc-send-bg)] text-[var(--dcc-send-fg)] hover:opacity-90'
                      : 'bg-[var(--dcc-hover)] text-[var(--dcc-subtle)]'
                  }`}
                  title={sendTitle}
                >
                  {isRunning && canSend ? (
                    <>
                      <span className="text-[11px] font-semibold">{t('composer.parallel')}</span>
                      <ArrowUp size={13.5} strokeWidth={2.3} />
                    </>
                  ) : chatSkin === 'antigravity-studio' ? (
                    <>
                      <span className="hidden text-[11.5px] font-semibold sm:inline">{t('composer.send')}</span>
                      <ArrowRight size={14.5} strokeWidth={2.3} />
                    </>
                  ) : (
                    <ArrowUp size={15.5} strokeWidth={2.2} />
                  )}
                </button>
              )}
          </FocusToolbar>
          </FocusComposer>
        </div>
        {submitMode && (
          <div className="dc-host-hint mt-1">
            <span><kbd>{submitShortcut(submitMode)}</kbd> {t('composer.send')}</span>
            <span className="dc-host-newline">
              <kbd>{submitMode === 'ctrlEnter' ? 'Enter' : 'Shift + Enter'}</kbd> {t('composer.newline')}
            </span>
          </div>
        )}
      </div>
    </div>
  );
}
