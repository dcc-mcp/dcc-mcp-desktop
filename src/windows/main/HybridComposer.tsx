import { ComposerSnow, SnowPreference } from './ComposerSnow';
import { ConversationGallery } from '../../components/ConversationGallery';
import { AgentVoiceModalityPill } from '@auroraview/agent-ui/composer-controls';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
  Lightbulb,
  ListPlus,
  MessageSquare,
  Mic,
  Minimize2,
  MoreHorizontal,
  Palette,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Search,
  Shield,
  ShieldAlert,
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
  resolveAgentDisplayName,
  useWorkbenchStore,
} from '../../stores/useWorkbenchStore';
import type { ChatFontPreset as ChatFontPresetId, ChatSkinId } from '../../types/workbench';
import type { TFunction } from 'i18next';
import { LiveCallBar, LiveCallSummaryCard } from './LiveCallBar';
import { ProjectContextBar } from './ProjectContextBar';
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
import { ModelProviderLogo } from '../../components/ModelProviderLogo';
import { AssistantAvatar } from '../../components/AssistantAvatar';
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
import { useLiveCallStore } from '../../stores/useLiveCallStore';
import { resolveCallShortcut } from '@dcc-mcp/live-call/shortcuts';
import { isLiveCallActive } from '@dcc-mcp/live-call/types';
import { userFacingGoals } from '../../lib/autonomy';
import { isDraftThreadId } from '../../lib/threadLifecycle';
import { AudioLines, Crosshair, GitPullRequest, Globe, History, PhoneCall } from 'lucide-react';
import { extractStandaloneComposerHyperlink } from '../../lib/markdownLinks';
import { readNativeClipboardFiles } from '../../api/clipboardClient';
import {
  BUILT_IN_RUNTIME_OPTIONS,
  getBuiltInRuntimeOption,
  resolveRuntimeStatus,
  runtimeIdForAgent,
} from '../../lib/runtimeCatalog';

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

function getEffortMeta(value: string): { hint: string; level: number } {
  const v = value.toLowerCase();
  if (v === 'low' || v === 'minimal') return { hint: 'effortHint.low', level: 1 };
  if (v === 'medium') return { hint: 'effortHint.medium', level: 2 };
  if (v === 'high') return { hint: 'effortHint.high', level: 3 };
  if (v.includes('xhigh') || v.includes('extra')) return { hint: 'effortHint.xhigh', level: 4 };
  if (v === 'max') return { hint: 'effortHint.max', level: 5 };
  return { hint: 'effortHint.standard', level: 2 };
}

function EffortSignalBars({ level }: { level: number }) {
  const clamped = Math.max(1, Math.min(5, level));
  const barTone =
    clamped >= 5
      ? 'bg-[var(--dcc-deferred)]'
      : clamped >= 4
        ? 'bg-[var(--dcc-running)]'
        : clamped >= 3
          ? 'bg-[var(--dcc-brand-cyan)]'
          : 'bg-[var(--dcc-text)]';
  return (
    <span
      data-effort-level={clamped}
      className="inline-flex items-end gap-[2px]"
      aria-hidden="true"
    >
      {[1, 2, 3, 4, 5].map((bar) => {
        const active = clamped >= bar;
        const h =
          bar === 1
            ? 'h-[4px]'
            : bar === 2
              ? 'h-[6px]'
              : bar === 3
                ? 'h-[8px]'
                : bar === 4
                  ? 'h-[10px]'
                  : 'h-[12px]';
        return (
          <span
            key={bar}
            className={`w-[2.5px] rounded-full transition-all duration-200 ${h} ${
              active ? `${barTone} opacity-95` : 'bg-current opacity-20'
            }`}
          />
        );
      })}
    </span>
  );
}

export function HybridComposer({ embedded = false, submitMode, bottomDock, dccPickerRequest }: {
  dccPickerRequest?: { anchor: React.RefObject<HTMLButtonElement | null> };
  embedded?: boolean;
  submitMode?: SubmitMode;
  bottomDock?: boolean;
} = {}) {
  const { t } = useTranslation();
  const {
    workspaceMode,
    layoutOverrides,
    chatSkin,
    chatFont,
    voiceListening,
    runtimeConfig,
    personalMemory,
    personalMemoryGauge,
    cuemeshAgents,
    cuemeshRuntimes,
    cuemeshRuntimeDiscovery,
    cuemeshRuntimeDiscoveryPending,
    detectedAgents,
    leadAgentId,
    modelCatalog,
    permissionMode,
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
    setCustomizeSection,
    switchAgentBackend,
    createNewThread,
    setGoalsPanelOpen,
    runAutonomyTask,
    deleteAutonomyTask,
    setChatSkin,
    setChatFont,
    setComposerText,
    setComposerVoiceMeta,
    setQuotedSelection,
    setFilePickerOpen,
    attachWorkspaceFile,
    attachNativeFileList,
    attachNativeFilePaths,
    removePendingFile,
    removePendingImage,
    removePendingFeedRef,
    attachThreadRef,
    removePendingThreadRef,
    togglePendingDccRef,
    togglePendingSkill,
    selectModelOption,
    selectAgent,
    selectEffortOption,
    selectTierOption,
    openBrowserTab,
    openMagpieTab,
    openDccLiveViewportTab,
    openDccSetupDrawer,
    setPermissionMode,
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
  } = useWorkbenchStore();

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
  const [effortPopoverOpen, setEffortPopoverOpen] = useState(false);
  const [skinPopoverOpen, setSkinPopoverOpen] = useState(false);
  const [workspaceBarExpanded, setWorkspaceBarExpanded] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const moreRef = useRef<HTMLButtonElement | null>(null);
  const [modelSearchQuery, setModelSearchQuery] = useState('');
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
    setEffortPopoverOpen(false);
    setSkinPopoverOpen(false);
  }, [dccPickerRequest]);
  const pickerAnchor = headerPicker && dccPickerRequest ? dccPickerRequest.anchor : plusBtnRef;
  const closePicker = () => {
    setHeaderPicker(false);
    setPlusMenuOpen(false);
    setPlusSubView('root');
    pickerAnchor.current?.focus({ preventScroll: true });
  };
  const modelBtnRef = useRef<HTMLButtonElement | null>(null);
  const effortBtnRef = useRef<HTMLButtonElement | null>(null);
  const skinBtnRef = useRef<HTMLButtonElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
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
    activeModelLabel: liveActiveModelLabel,
    heard: liveHeard,
    caption: liveCaption,
    progressLabel: liveProgressLabel,
    transcriptTurns: liveTranscriptTurns,
    audioStream: liveAudioStream,
    ringbackStyle,
    elapsedSec: liveElapsedSec,
    lastHangupSummary,
    toggleCall: toggleStoreLiveCall,
    syncRunOptions: syncLiveRunOptions,
    toggleMute: toggleLiveMute,
    toggleSpeakerMute: toggleLiveSpeakerMute,
    toggleExpanded: toggleLiveExpanded,
    cycleRingtone: cycleLiveRingtone,
    dismissHangupSummary,
  } = useLiveCallStore();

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
    effectiveLayout.showOngoingGoalBar && primaryOngoingGoal,
  );

  const agentDisplayName = resolveAgentDisplayName({
    runtimeConfig,
    personalMemory,
    cuemeshAgents,
    leadAgentId,
  });
  const dictation = useComposerDictation(agentDisplayName);
  const inputText = dictation.preview ?? composerText;
  const activeThread =
    threads.find((th) => th.id === activeThreadId) ??
    threads.find((th) => th.id === 'personal_voxy-lead') ??
    null;
  const visibleQueuedPrompts = useMemo(
    () =>
      queuedPrompts.filter(
        (qp) => !qp.threadId || !activeThread?.id || qp.threadId === activeThread.id,
      ),
    [queuedPrompts, activeThread?.id],
  );
  const isRunning = Boolean(activeThread?.running);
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
    if (!moreOpen) return;
    const onPointerDown = (ev: MouseEvent) => {
      if (!(ev.target as Element)?.closest('.dcc-composer-more, .dcc-composer-extra')) setMoreOpen(false);
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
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
  }, [moreOpen]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const nextScrollHeight = el.scrollHeight;
    const limit = bottomDock ? 96 : 180;
    el.style.overflowY = nextScrollHeight > limit ? 'auto' : 'hidden';
    el.style.height = `${Math.min(nextScrollHeight, limit)}px`;
  }, [inputText, bottomDock]);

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
    setPersistentMode(next);
    if (next) {
      setPermissionMode('auto');
    }
    showToast(
      next
        ? t('guidance.slash.persistentEnabledToast')
        : t('guidance.slash.persistentDisabledToast'),
    );
  }, [persistentMode, setPersistentMode, setPermissionMode, showToast, t]);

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
      effortPopoverOpen ||
      skinPopoverOpen ||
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
  const canSend =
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
    [clearExternalRefs, showToast],
  );

  const handleSubmitWithExternalRefs = useCallback(async () => {
    if (chatUnsupported) return;
    const draftKey = resolveExternalRefDraftKey(useWorkbenchStore.getState().activeThreadId);
    const prepared = preparePromptWithExternalRefs(draftKey);
    if (!prepared.ready) return;
    if (prepared.combinedText !== undefined) {
      setComposerText(prepared.combinedText);
    }
    await sendPrompt();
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
    const initiatingThreadId = storeState.activeThreadId;
    const initiatingThread = storeState.threads.find((th) => th.id === initiatingThreadId);
    const isPersonal = Boolean(initiatingThread?.cuemeshSessionId?.startsWith('personal_'));
    const draftKey = resolveExternalRefDraftKey(initiatingThreadId);
    const originalUserBody = storeState.composerText;
    const prepared = preparePromptWithExternalRefs(draftKey);
    if (!prepared.ready) return;
    if (prepared.combinedText !== undefined) {
      setComposerText(prepared.combinedText);
    }
    await steerActiveTurn(undefined, isPersonal ? 'steer' : 'preempt', {
      targetThreadId: initiatingThreadId ?? undefined,
      fallbackComposerText: originalUserBody,
      onAborted: () => {
        if (prepared.consumedRefs.length > 0) {
          restoreExternalRefs(prepared.consumedRefs, draftKey);
        }
      },
    });
  }, [
    chatUnsupported,
    preparePromptWithExternalRefs,
    setComposerText,
    steerActiveTurn,
    restoreExternalRefs,
  ]);

  useEffect(() => {
    if (pendingFeedRefs.length > 0) {
      window.setTimeout(() => {
        textareaRef.current?.focus();
      }, 40);
    }
  }, [pendingFeedRefs.length]);

  const handleKeyDown = (ev: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (ev.defaultPrevented || ev.nativeEvent.isComposing || ev.nativeEvent.keyCode === 229) return;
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
    if (!clipboard) return;
    const files = Array.from(clipboard.files ?? []);
    const itemFiles = Array.from(clipboard.items ?? [])
      .filter((item) => item.kind === 'file')
      .map((item) => item.getAsFile())
      .filter((file): file is File => Boolean(file));
    const fileList = [...files, ...itemFiles].filter(
      (file, index, all) =>
        all.findIndex(
          (candidate) =>
            candidate.name === file.name &&
            candidate.size === file.size &&
            candidate.type === file.type &&
            candidate.lastModified === file.lastModified,
        ) === index,
    );
    const clipboardText = clipboard.getData('text/plain');
    const insertText = (text: string) => {
      if (!text) return;
      dictation.cancel();
      const textarea = textareaRef.current;
      const current = useWorkbenchStore.getState().composerText;
      const start = textarea?.selectionStart ?? current.length;
      const end = textarea?.selectionEnd ?? start;
      const next = `${current.slice(0, start)}${text}${current.slice(end)}`;
      setComposerText(next);
      window.requestAnimationFrame(() => {
        const nextTextarea = textareaRef.current;
        if (!nextTextarea) return;
        const caret = start + text.length;
        nextTextarea.setSelectionRange(caret, caret);
        nextTextarea.focus({ preventScroll: true });
      });
    };

    if (fileList.length > 0) {
      ev.preventDefault();
      if (clipboardText) insertText(clipboardText);
      void attachNativeFileList(fileList);
      return;
    }

    // WebView2 can receive a real paste event while omitting CF_HDROP from the
    // DOM DataTransfer object. Query the native clipboard only during this
    // explicit paste, then manually insert text so ordinary paste semantics
    // remain intact while the native result is pending.
    if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
      ev.preventDefault();
      void readNativeClipboardFiles().then((nativeResult) => {
        if (nativeResult.files.length > 0) {
          if (clipboardText) insertText(clipboardText);
          void attachNativeFilePaths(nativeResult.files);
          if (nativeResult.rejected.length > 0) showToast(nativeResult.rejected.join('；'));
          return;
        }
        if (nativeResult.rejected.length > 0 && clipboardText.length === 0) {
          showToast(nativeResult.rejected.join('；'));
        }
        insertText(clipboardText);
      });
    }
  };

  const currentModelObj =
    modelCatalog.models.find((m) => m.value === modelCatalog.currentModel) ??
    modelCatalog.models[0];

  const liveCallBusyRef = useRef(false);
  const toggleLiveCall = useCallback(async () => {
    if (liveCallBusyRef.current) return;
    liveCallBusyRef.current = true;
    try {
      const liveDccSummary =
        instances.length > 0
          ? `Online DCC instances: ${instances
              .map((inst) => `${inst.dccApp}${inst.scene ? ` (${inst.scene})` : ''}`)
              .join(', ')}`
          : 'No DCC instances currently connected';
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
        sessionId,
        agentId: activeThread?.agentId ?? leadAgentId ?? null,
        context: `Workspace mode: ${workspaceMode}; ${liveDccSummary}`,
        model: modelCatalog.currentModel,
        modelLabel: currentModelObj?.label ?? modelCatalog.currentModel,
        effort: modelCatalog.currentEffort,
        permissionMode,
        channelNotOpenMessage: t('liveCall.channelNotOpen'),
      });
    } finally {
      liveCallBusyRef.current = false;
    }
  }, [
    activeThread,
    currentModelObj?.label,
    instances,
    leadAgentId,
    livePhase,
    modelCatalog.currentEffort,
    modelCatalog.currentModel,
    permissionMode,
    t,
    toggleStoreLiveCall,
    workspaceMode,
  ]);

  // Hot-swap execution brain model, effort, and permission mode during an active call
  // ONLY when the user explicitly changes them in the composer footer (never on phase
  // transitions alone, so saved Voice & Execution settings stay intact on call start).
  const prevComposerRunOptsRef = useRef({
    model: modelCatalog.currentModel,
    effort: modelCatalog.currentEffort,
    permissionMode,
  });
  useEffect(() => {
    const prev = prevComposerRunOptsRef.current;
    const changed =
      prev.model !== modelCatalog.currentModel ||
      prev.effort !== modelCatalog.currentEffort ||
      prev.permissionMode !== permissionMode;
    prevComposerRunOptsRef.current = {
      model: modelCatalog.currentModel,
      effort: modelCatalog.currentEffort,
      permissionMode,
    };
    if (!changed || !isLiveCallActive(livePhase)) return;
    void syncLiveRunOptions({
      model: modelCatalog.currentModel,
      modelLabel: currentModelObj?.label ?? modelCatalog.currentModel,
      effort: modelCatalog.currentEffort,
      permissionMode,
    });
  }, [
    currentModelObj?.label,
    livePhase,
    modelCatalog.currentEffort,
    modelCatalog.currentModel,
    permissionMode,
    syncLiveRunOptions,
  ]);

  // Ctrl/⌘+Shift+M mutes, Ctrl/⌘+Shift+H hangs up — the same bindings
  // OpenMausBot uses, so the gesture carries over between tools.
  useEffect(() => {
    if (embedded || !isLiveCallActive(livePhase)) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      const action = resolveCallShortcut(event);
      if (!action) return;
      event.preventDefault();
      if (action === 'mute') toggleLiveMute();
      else void toggleLiveCall();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [embedded, livePhase, toggleLiveCall, toggleLiveMute]);

  const activeBackend =
    runtimeIdForAgent(activeThread?.agentId || activeAgentId) ??
    runtimeConfig?.selectedRuntimeId ??
    runtimeConfig?.backend ??
    'claude-code';
  const resolvedCurrentModelLabel =
    modelCatalog.source === 'default' && modelCatalog.currentModel === 'default'
      ? activeBackend === 'codex'
        ? 'Auto (Codex)'
        : activeBackend === 'claude-code'
          ? 'Auto (Claude Code)'
          : 'Auto (Runtime unavailable)'
      : (currentModelObj?.label || modelCatalog.currentModel).replace(
          /\s*\(Default Alias\)/i,
          '',
        );
  const runtimeStatuses = useMemo(
    () =>
      new Map(
        BUILT_IN_RUNTIME_OPTIONS.map((option) => {
          const detection = cuemeshRuntimeDiscovery.find((runtime) =>
            option.detectionIds.includes(runtime.id),
          );
          const detected = detectedAgents.find((agent) => option.detectionIds.includes(agent.id));
          const agent = cuemeshAgents.find((candidate) => candidate.id === option.agentId);
          const runtime = cuemeshRuntimes.find((candidate) => candidate.agent_id === option.agentId);
          return [
            option.id,
            resolveRuntimeStatus(option, { agent, runtime, discovery: detection, detected }),
          ] as const;
        }),
      ),
    [cuemeshAgents, cuemeshRuntimes, cuemeshRuntimeDiscovery, detectedAgents],
  );
  const groupedModels = useMemo(() => {
    const q = modelSearchQuery.trim().toLowerCase();
    const base = !q
      ? modelCatalog.models
      : modelCatalog.models.filter(
          (m) =>
            String(m?.label ?? '').toLowerCase().includes(q) ||
            String(m?.value ?? '').toLowerCase().includes(q),
        );

    const isRoutingEntry = (m: { value: string; label: string }) =>
      String(m?.value ?? '').toLowerCase().startsWith('auto/') ||
      /routing\s*group/i.test(String(m?.label ?? ''));

    const scoreNativeModel = (m: { value: string; label: string }) => {
      const hay = `${m.value} ${m.label}`.toLowerCase();
      if (m.value === modelCatalog.currentModel) return -10;
      if (activeBackend === 'claude-code') {
        if (/sonnet|opus|claude/i.test(hay)) return 0;
        if (/haiku|default/i.test(hay)) return 1;
        return 2;
      }
      if (activeBackend === 'codex' && /codex|gpt-5|o3|o4/i.test(hay)) return 0;
      if (activeBackend !== 'codex' && /claude|sonnet|opus|gemini|workbuddy|cursor|default/i.test(hay)) return 0;
      if (/gpt-4|default/i.test(hay)) return 1;
      return 2;
    };

    const primary = base
      .filter((m) => !isRoutingEntry(m))
      .sort((a, b) => scoreNativeModel(a) - scoreNativeModel(b));
    const routing = base.filter((m) => isRoutingEntry(m));
    return { primary, routing, total: base.length };
  }, [modelCatalog.models, modelCatalog.currentModel, modelSearchQuery, activeBackend]);

  const modelPickerAgents = useMemo(() => {
    const seen = new Set<string>();
    return [leadAgentId, ...cuemeshAgents.map((agent) => agent.id)]
      .filter((id): id is string => {
        if (!id || seen.has(id)) return false;
        seen.add(id);
        return true;
      })
      .map((id) => {
        const agent = cuemeshAgents.find((item) => item.id === id);
        return {
          id,
          name: id === leadAgentId ? agentDisplayName : agent?.name || id,
          avatar: agent?.avatar,
        };
      })
      .slice(0, 8);
  }, [cuemeshAgents, leadAgentId, agentDisplayName]);

  const currentEffortObj =
    modelCatalog.efforts.find((ef) => ef.value === modelCatalog.currentEffort) ??
    modelCatalog.efforts[0];
  const shortEffort =
    currentEffortObj?.label ||
    modelCatalog.currentEffort.charAt(0).toUpperCase() + modelCatalog.currentEffort.slice(1);
  const activeEffortMeta = getEffortMeta(modelCatalog.currentEffort);
  const sendTitle = submitMode
    ? `${t(isRunning ? 'composer.parallel' : 'composer.send')} (${submitShortcut(submitMode)})`
    : isRunning ? t('composer.parallel') : t('composer.sendTooltip');
  const activeSkinPreset =
    CHAT_SKIN_PRESETS.find((s) => s.id === chatSkin) ?? CHAT_SKIN_PRESETS[0];

  return (
    <div ref={rootContainerRef} className="dcc-composer shrink-0 px-3 pb-4 pt-1 sm:px-5 lg:px-6">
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
                        onClick={() => {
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
                            isPersonal ? 'steer' : 'preempt',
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
                        title={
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
          const barMode = resolveProjectContextBarMode({
            workspaceMode,
            hasBoundProject,
            explicitlyExpanded: workspaceBarExpanded,
            isPersonalThread,
          });
          if (barMode === 'hidden' || (barMode === 'bound-pill' && !workspaceBarExpanded)) {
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
              onRequestExpand={() => setWorkspaceBarExpanded(true)}
              onDismiss={
                isPersonalThread || workspaceMode !== 'studio'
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
          brainModelLabel={
            liveActiveModelLabel ||
            (modelCatalog.currentModel !== 'default' ? currentModelObj?.label ?? modelCatalog.currentModel : null)
          }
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
          onHangUp={() => void toggleLiveCall()}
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

          <div
            style={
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
            data-dcc-slot="composer"
            className="dcc-composer-box relative flex flex-col border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-3.5 pb-2.5 pt-3 transition-colors focus-within:border-[var(--dcc-focus-border)] sm:px-4"
          >
          {!embedded && <ComposerSnow empty={!composerText} />}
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

              {pendingImages.map((img) => (
                <div
                  key={img.id}
                  className="relative h-[50px] w-[50px] shrink-0 rounded-[9px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-canvas)]"
                >
                  <ConversationGallery compact pictures={[{ src: img.dataUrl, alt: img.name }]} />
                  <button
                    type="button"
                    aria-label={'移除 ' + img.name}
                    onClick={() => removePendingImage(img.id)}
                    className="absolute -right-1.5 -top-1.5 grid h-[18px] w-[18px] place-items-center rounded-full border border-[var(--dcc-border-strong)] bg-[var(--dcc-card)] text-[var(--dcc-text)] hover:bg-[var(--dcc-failed)] hover:text-white"
                  >
                    <X size={10} />
                  </button>
                </div>
              ))}

              {pendingFiles.map((file) => (
                <div
                  key={file.id}
                  className="inline-flex h-[26px] max-w-[230px] items-center gap-1.5 rounded-[7px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-canvas)] pl-2 pr-1.5 text-[11.5px] text-[var(--dcc-text)]"
                >
                  <FileCode2 size={12} className="shrink-0 text-[var(--dcc-muted)]" />
                  <span className="truncate font-mono-tabular">{file.name}</span>
                  <button
                    type="button"
                    onClick={() => removePendingFile(file.id)}
                    className="rounded p-0.5 text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]"
                  >
                    <X size={11} />
                  </button>
                </div>
              ))}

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
            onBlur={() => {
              window.setTimeout(() => {
                if (document.activeElement !== textareaRef.current) setComposerFocused(false);
              }, 0);
            }}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            placeholder={chatUnsupported ? undefined : `发消息，输入 @ 引用文件或跨端会话…`}
            style={{ fontWeight: 'var(--dcc-chat-weight, 400)' }}
            className={`${showFriendlyComposerLink ? 'sr-only' : ''} max-h-[180px] min-h-[26px] w-full resize-none overflow-y-hidden border-0 bg-transparent px-0 py-0.5 text-[14px] leading-[1.6] text-[var(--dcc-text)] outline-none ring-0 placeholder:text-[var(--dcc-muted)] focus:border-0 focus:outline-none focus:ring-0`}
          />
          {dictation.error && !voiceListening && (
            <p role="status" className="mt-1 text-[11px] leading-[1.45] text-[var(--dcc-failed)]">
              {dictation.error}。可在设置 → 语音中选择 Web Speech 或配置本地语音运行时。
            </p>
          )}

          <input
            ref={imageInputRef}
            type="file"
            accept="image/*"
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

          <div data-dcc-slot="toolbar" className="dcc-composer-toolbar mt-2 flex min-w-0 items-center justify-between gap-1.5 select-none">
            <div className="flex min-w-0 flex-1 items-center gap-1 overflow-visible">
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
                    setEffortPopoverOpen(false);
                    setSkinPopoverOpen(false);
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

                        {workspaceMode !== 'studio' && (
                          <button
                            type="button"
                            onClick={() => {
                              setPlusMenuOpen(false);
                              setWorkspaceBarExpanded((v) => !v);
                            }}
                            className="flex w-full items-center gap-2.5 rounded-[8px] px-2.5 py-1.5 text-left text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
                          >
                            <FolderOpen size={14} className="shrink-0 text-[var(--dcc-link)]" />
                            <span className="min-w-0 flex-1 truncate">
                              {workspaceBarExpanded ? '隐藏代码项目工作区条' : '绑定代码项目目录 (Coding)…'}
                            </span>
                            <span className="shrink-0 text-[10.5px] text-[var(--dcc-muted)]">
                              Git
                            </span>
                          </button>
                        )}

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
                            {workspaceBarExpanded ? '收起项目目录栏' : '绑定项目目录 / Git 分支…'}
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

                        <button
                          type="button"
                          onClick={() => {
                            const nextMode = permissionMode === 'approval' ? 'auto' : 'approval';
                            setPermissionMode(nextMode);
                            setPlusMenuOpen(false);
                            showToast(
                              nextMode === 'approval'
                                ? t(
                                    'composer.planModeOnToast',
                                    'Plan & approval mode enabled (writes require confirmation)',
                                  )
                                : t('composer.planModeOffToast', 'Switched back to auto-execute mode'),
                            );
                          }}
                          className="flex w-full items-center justify-between gap-2 rounded-[8px] px-2.5 py-1.5 text-left text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
                        >
                          <span className="flex min-w-0 items-center gap-2.5">
                            <Lightbulb size={14} className="shrink-0" />
                            <span className="truncate">
                              {t('composer.plusPlanMode', 'Plan mode')}{' '}
                              <span className="ml-1 text-[11px] text-[var(--dcc-muted)]">
                                {t('composer.plusPlanModeHint', 'Plan first and approve steps')}
                              </span>
                            </span>
                          </span>
                          {permissionMode === 'approval' && (
                            <Check size={13} className="shrink-0 text-[var(--dcc-connected)]" />
                          )}
                        </button>

                        {/* Clean Scalable Entry for 40+ DCC Softwares */}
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

              {/* 1. Decoupled runtime and model pill. Runtime selection always creates a clean session draft. */}
              <div className="relative min-w-[44px] shrink overflow-hidden">
                <button
                  ref={modelBtnRef}
                  type="button"
                  onClick={() => {
                    setModelPopoverOpen((v) => !v);
                    setPlusMenuOpen(false);
                    setEffortPopoverOpen(false);
                    setSkinPopoverOpen(false);
                  }}
                  title="切换主对话运行时与模型"
                  className={`inline-flex h-[30px] max-w-full min-w-0 items-center gap-1.5 rounded-full border px-2.5 text-[12px] transition-all active:scale-[0.98] ${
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
                  <ModelProviderLogo
                    modelId={currentModelObj?.value || modelCatalog.currentModel || activeBackend}
                    size={13.5}
                  />
                  <span className="dcc-toolbar-model-label min-w-0 max-w-[136px] truncate font-medium">
                    {(() => {
                      const customActive = cuemeshAgents.find(
                        (a) =>
                          a.id === (activeThread?.agentId || activeAgentId) &&
                          (a.tags || []).includes('custom-runtime'),
                      );
                      return customActive?.name || customActive?.id || resolvedCurrentModelLabel;
                    })()}
                  </span>
                  <ChevronDown size={11.5} className="shrink-0 opacity-70" />
                </button>

                <AnchoredPopover
                  open={modelPopoverOpen}
                  onClose={() => setModelPopoverOpen(false)}
                  anchorRef={modelBtnRef}
                  side="top"
                  align="start"
                   estimatedWidth={500}
                  estimatedHeight={340}
                   className="dcc-composer-popover w-[min(500px,calc(100vw-16px))] overflow-y-auto rounded-[13px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-popover)] p-2 text-[12px]"
                >
                    {/* Built-in runtime directory. Every item is backed by a CueMesh agent and ACP route. */}
                    <div className="mb-1.5 space-y-1 rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] p-1.5">
                      <div className="flex items-center justify-between px-1 text-[10.5px] font-medium text-[var(--dcc-muted)]">
                        <span>主对话运行时</span>
                        <span className="font-mono-tabular">
                          {cuemeshRuntimeDiscoveryPending ? '正在探测' : `${BUILT_IN_RUNTIME_OPTIONS.length} 个预设`}
                        </span>
                      </div>
                      <div className="grid grid-cols-2 gap-1">
                        {BUILT_IN_RUNTIME_OPTIONS.map((option) => {
                          const active = activeBackend === option.id;
                          const runtimeStatus = runtimeStatuses.get(option.id);
                          const disabled = !runtimeStatus?.selectable;
                          return (
                            <button
                              key={option.id}
                              type="button"
                              disabled={disabled}
                              data-testid={`composer-runtime-${option.id}`}
                              title={disabled ? `${runtimeStatus?.label ?? '待验证'} · ${runtimeStatus?.detail ?? option.nextSteps}` : option.description}
                              onClick={() => {
                                setModelSearchQuery('');
                                void switchAgentBackend(option.id);
                              }}
                              className={`flex min-w-0 flex-col items-start gap-1 rounded-[8px] border px-2 py-1.5 text-left transition-colors ${
                                active
                                  ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] text-[var(--dcc-text)]'
                                  : disabled
                                    ? 'cursor-not-allowed border-transparent text-[var(--dcc-subtle)] opacity-70'
                                    : 'border-transparent text-[var(--dcc-secondary)] hover:border-[var(--dcc-border-strong)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
                              }`}
                            >
                              <span className="flex w-full min-w-0 items-center gap-1.5">
                                <ExternalSourceIcon source={option.id} size={13} />
                                <span className="min-w-0 flex-1 truncate text-[11px] font-medium">
                                  {option.shortLabel}
                                </span>
                                <span
                                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                                    runtimeStatus?.status === 'available'
                                      ? 'bg-[var(--dcc-connected)]'
                                      : runtimeStatus?.status === 'checking'
                                        ? 'bg-[var(--dcc-running)]'
                                        : 'bg-[var(--dcc-subtle)]'
                                  }`}
                                />
                              </span>
                              <span className="flex w-full min-w-0 items-center justify-between gap-1 text-[9.5px] text-[var(--dcc-muted)]">
                                <span className="min-w-0 truncate">{runtimeStatus?.label ?? '待验证'}</span>
                                {active && <Check size={11} className="shrink-0 text-[var(--dcc-connected)]" />}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                      {(() => {
                        const option = getBuiltInRuntimeOption(activeBackend);
                        const status = runtimeStatuses.get(activeBackend);
                        if (!option || !status) return null;
                        return (
                          <div className="rounded-[7px] border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] px-2 py-1.5 text-[10px] text-[var(--dcc-muted)]">
                            <div className="flex items-center justify-between gap-2">
                              <span className="min-w-0 truncate font-medium text-[var(--dcc-text)]">
                                {option.label} · {status.label}
                              </span>
                              <span className="shrink-0 font-mono-tabular">
                                {modelCatalog.currentModel || '模型待读取'}
                              </span>
                            </div>
                            <div className="mt-0.5 min-w-0 truncate">{status.detail}</div>
                          </div>
                        );
                      })()}
                    </div>

                    <button
                      type="button"
                      onClick={() => {
                        setModelPopoverOpen(false);
                        openMagpieTab();
                      }}
                      className="mb-1.5 flex w-full items-center justify-between rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] px-2.5 py-1.5 text-left text-[11.5px] text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]"
                    >
                      <span>打开 Magpie 工作页</span>
                      <span className="font-mono-tabular text-[10px] text-[var(--dcc-muted)]">内嵌 WebView2</span>
                    </button>

                    <div className="grid min-w-0 grid-cols-[58px_minmax(0,1fr)_150px] gap-2">
                    <div className="dcc-scroll-thin flex max-h-[300px] min-w-0 flex-col items-center gap-1 overflow-y-auto border-r border-[var(--dcc-divider)] pr-2">
                      <div className="px-1 pb-1 text-[10px] font-medium text-[var(--dcc-muted)]">Agent</div>
                      {modelPickerAgents.map((agent) => {
                        const selected = agent.id === (activeThread?.agentId || activeAgentId || leadAgentId);
                        return (
                          <button
                            key={agent.id}
                            type="button"
                            title={agent.name}
                            aria-label={`选择 Agent ${agent.name}`}
                            aria-pressed={selected}
                            onClick={() => { if (!selected) void selectAgent(agent.id); }}
                            className={`grid w-full place-items-center gap-0.5 rounded-[8px] px-1 py-1 transition-colors ${
                              selected
                                ? 'bg-[var(--dcc-active)] text-[var(--dcc-text)] ring-1 ring-[var(--dcc-border-strong)]'
                                : 'text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
                            }`}
                          >
                            <AssistantAvatar avatar={agent.avatar} size={24} history />
                            <span className="w-full truncate text-center text-[9px]">{agent.name}</span>
                          </button>
                        );
                      })}
                    </div>

                    <div className="min-w-0">
                    {/* Direct Main-Chat Custom Runtimes (Reuse Local CLI Subscriptions & Private Token Pools) */}
                    {(() => {
                      const customChatRuntimes = cuemeshAgents.filter(
                        (a) =>
                          a.can_chat !== false &&
                          ((a.tags || []).includes('custom-runtime') ||
                            a.provider === 'custom-model-api' ||
                            a.provider === 'codex-app-server' ||
                            a.provider === 'acp-cli'),
                      );
                      const currentChatAgentId = activeThread?.agentId || activeAgentId;
                      return (
                        <div
                          data-testid="composer-custom-runtimes-section"
                          className="mb-1.5 space-y-1 rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] p-1.5"
                        >
                          <div className="flex items-center justify-between px-1 text-[10px] font-medium text-[var(--dcc-muted)]">
                            <span>自定义 Runtime · 直聊 / 复用订阅</span>
                            <button
                              type="button"
                              onClick={() => {
                                setModelPopoverOpen(false);
                                setCustomizeSection('runtimes');
                                setRailView('settings');
                              }}
                              className="text-[var(--dcc-running)] hover:underline"
                            >
                              + 配置
                            </button>
                          </div>
                          {customChatRuntimes.length === 0 ? (
                            <div className="px-1 py-0.5 text-[10.5px] text-[var(--dcc-muted)]">
                              在设置中注册本地 CLI / 私有网关后可直接在此切换直聊
                            </div>
                          ) : (
                            <div className="max-h-[104px] space-y-0.5 overflow-y-auto">
                              {customChatRuntimes.map((rt) => {
                                const isCurrent = currentChatAgentId === rt.id;
                                const subTag = (rt.tags || []).find((tg) => tg.startsWith('sub:'));
                                const authTag = (rt.tags || []).find((tg) => tg.startsWith('auth:'));
                                const badge = subTag
                                  ? subTag.slice(4)
                                  : authTag === 'auth:inherit_session'
                                    ? '订阅复用'
                                    : authTag === 'auth:oauth_local'
                                      ? '本地 OAuth'
                                      : '私有 Runtime';
                                return (
                                  <button
                                    key={rt.id}
                                    type="button"
                                    data-testid={`composer-runtime-opt-${rt.id}`}
                                    onClick={() => {
                                      setModelPopoverOpen(false);
                                      void createNewThread(rt.id);
                                      showToast(`已切换主对话运行时：${rt.name || rt.id} (${badge})`);
                                    }}
                                    className={`flex w-full items-center justify-between gap-2 rounded-[7px] px-2 py-1 text-left transition-colors ${
                                      isCurrent
                                        ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                                        : 'text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
                                    }`}
                                  >
                                    <span className="flex min-w-0 items-center gap-1.5">
                                      <Cpu size={12} className="shrink-0 text-[var(--dcc-running)]" />
                                      <span className="truncate text-[11.5px]">
                                        {rt.name || rt.id}
                                      </span>
                                    </span>
                                    <span className="shrink-0 rounded bg-[var(--dcc-card)] px-1.5 py-0.5 font-mono-tabular text-[9.5px] text-[var(--dcc-connected)]">
                                      {badge}
                                    </span>
                                  </button>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      );
                    })()}

                    {/* Direct Main-Chat Custom Runtimes (Reuse Local CLI Subscriptions & Private Token Pools) */}
                    {(() => {
                      const customChatRuntimes = cuemeshAgents.filter(
                        (a) =>
                          a.can_chat !== false &&
                          ((a.tags || []).includes('custom-runtime') ||
                            a.provider === 'custom-model-api' ||
                            a.provider === 'codex-app-server' ||
                            a.provider === 'acp-cli'),
                      );
                      const currentChatAgentId = activeThread?.agentId || activeAgentId;
                      return (
                        <div
                          data-testid="composer-custom-runtimes-section"
                          className="mb-1.5 space-y-1 rounded-[9px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] p-1.5"
                        >
                          <div className="flex items-center justify-between px-1 text-[10px] font-medium text-[var(--dcc-muted)]">
                            <span>自定义 Runtime · 直聊 / 复用订阅</span>
                            <button
                              type="button"
                              onClick={() => {
                                setModelPopoverOpen(false);
                                setCustomizeSection('runtimes');
                                setRailView('settings');
                              }}
                              className="text-[var(--dcc-running)] hover:underline"
                            >
                              + 配置
                            </button>
                          </div>
                          {customChatRuntimes.length === 0 ? (
                            <div className="px-1 py-0.5 text-[10.5px] text-[var(--dcc-muted)]">
                              在设置中注册本地 CLI / 私有网关后可直接在此切换直聊
                            </div>
                          ) : (
                            <div className="max-h-[104px] space-y-0.5 overflow-y-auto">
                              {customChatRuntimes.map((rt) => {
                                const isCurrent = currentChatAgentId === rt.id;
                                const subTag = (rt.tags || []).find((tg) => tg.startsWith('sub:'));
                                const authTag = (rt.tags || []).find((tg) => tg.startsWith('auth:'));
                                const badge = subTag
                                  ? subTag.slice(4)
                                  : authTag === 'auth:inherit_session'
                                    ? '订阅复用'
                                    : authTag === 'auth:oauth_local'
                                      ? '本地 OAuth'
                                      : '私有 Runtime';
                                return (
                                  <button
                                    key={rt.id}
                                    type="button"
                                    data-testid={`composer-runtime-opt-${rt.id}`}
                                    onClick={() => {
                                      setModelPopoverOpen(false);
                                      void createNewThread(rt.id);
                                      showToast(`已切换主对话运行时：${rt.name || rt.id} (${badge})`);
                                    }}
                                    className={`flex w-full items-center justify-between gap-2 rounded-[7px] px-2 py-1 text-left transition-colors ${
                                      isCurrent
                                        ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                                        : 'text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
                                    }`}
                                  >
                                    <span className="flex min-w-0 items-center gap-1.5">
                                      <Cpu size={12} className="shrink-0 text-[var(--dcc-running)]" />
                                      <span className="truncate text-[11.5px]">
                                        {rt.name || rt.id}
                                      </span>
                                    </span>
                                    <span className="shrink-0 rounded bg-[var(--dcc-card)] px-1.5 py-0.5 font-mono-tabular text-[9.5px] text-[var(--dcc-connected)]">
                                      {badge}
                                    </span>
                                  </button>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      );
                    })()}

                    <div className="mb-1.5 px-0.5">
                      <div className="relative">
                        <Search
                          size={12}
                          className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--dcc-muted)]"
                        />
                        <input
                          autoFocus
                          value={modelSearchQuery}
                          onChange={(e) => setModelSearchQuery(e.target.value)}
                          placeholder={`搜索全部 ${modelCatalog.models.length} 个模型…`}
                          className="h-[28px] w-full rounded-[8px] border border-[var(--dcc-card-border)] bg-[var(--dcc-canvas)] pl-7 pr-2 text-[11.5px] text-[var(--dcc-text)]"
                        />
                      </div>
                    </div>

                    <div className="max-h-[300px] space-y-1.5 overflow-y-auto pr-0.5">
                      {groupedModels.primary.length > 0 && (
                        <div className="space-y-0.5">
                          <div className="flex items-center justify-between px-2 py-0.5 text-[10.5px] font-medium text-[var(--dcc-muted)]">
                            <span>
                              {getBuiltInRuntimeOption(activeBackend)?.label ?? '当前运行时'}
                            </span>
                            <span className="font-mono-tabular text-[10px]">
                              {groupedModels.primary.length}
                            </span>
                          </div>
                          {groupedModels.primary.map((m) => {
                            const selected = m.value === modelCatalog.currentModel;
                            return (
                              <button
                                key={m.value}
                                type="button"
                                onClick={() => {
                                  void selectModelOption(m.value);
                                  setModelPopoverOpen(false);
                                }}
                                className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left ${
                                  selected
                                    ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                                    : 'text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
                                }`}
                              >
                                <div className="flex min-w-0 items-center gap-2">
                                  <ModelProviderLogo modelId={m.value} size={14} />
                                  <div className="min-w-0">
                                    <div className="truncate">{m.label}</div>
                                    {m.label !== m.value && (
                                      <div className="truncate font-mono-tabular text-[10px] text-[var(--dcc-muted)]">
                                        {m.value}
                                      </div>
                                    )}
                                  </div>
                                </div>
                                {selected && <Check size={12.5} className="shrink-0 text-[var(--dcc-connected)]" />}
                              </button>
                            );
                          })}
                        </div>
                      )}

                      {groupedModels.routing.length > 0 && (
                        <div className="space-y-0.5 border-t border-[var(--dcc-divider)] pt-1.5">
                          <div className="flex items-center justify-between px-2 py-0.5 text-[10.5px] font-medium text-[var(--dcc-muted)]">
                            <span>网关路由组 (Routing Groups)</span>
                            <span className="font-mono-tabular text-[10px]">
                              {groupedModels.routing.length}
                            </span>
                          </div>
                          {groupedModels.routing.map((m) => {
                            const selected = m.value === modelCatalog.currentModel;
                            return (
                              <button
                                key={m.value}
                                type="button"
                                onClick={() => {
                                  void selectModelOption(m.value);
                                  setModelPopoverOpen(false);
                                }}
                                className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left ${
                                  selected
                                    ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                                    : 'text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
                                }`}
                              >
                                <div className="flex min-w-0 items-center gap-2">
                                  <ModelProviderLogo modelId={m.value} size={14} />
                                  <div className="min-w-0">
                                    <div className="truncate">{m.label}</div>
                                    {m.label !== m.value && (
                                      <div className="truncate font-mono-tabular text-[10px] text-[var(--dcc-muted)]">
                                        {m.value}
                                      </div>
                                    )}
                                  </div>
                                </div>
                                {selected && <Check size={12.5} className="shrink-0 text-[var(--dcc-connected)]" />}
                              </button>
                            );
                          })}
                        </div>
                      )}

                      {groupedModels.total === 0 && (
                        <div className="py-4 text-center text-[11.5px] text-[var(--dcc-muted)]">
                          未匹配到模型
                        </div>
                      )}
                    </div>
                    </div>

                    <div className="min-w-0 border-l border-[var(--dcc-divider)] pl-2">
                      <div className="flex items-center justify-between px-1 pb-1.5 text-[10.5px] font-medium text-[var(--dcc-muted)]">
                        <span>思考强度</span>
                        <span className="font-mono-tabular text-[var(--dcc-text)]">
                          {Math.min(100, activeEffortMeta.level * 20)}%
                        </span>
                      </div>
                      <div className="mb-2 grid grid-cols-5 gap-1 px-1">
                        {[1, 2, 3, 4, 5].map((seg) => {
                          const lit = activeEffortMeta.level >= seg;
                          const tone =
                            activeEffortMeta.level >= 5
                              ? 'bg-[var(--dcc-deferred)]'
                              : activeEffortMeta.level >= 4
                                ? 'bg-[var(--dcc-running)]'
                                : activeEffortMeta.level >= 3
                                  ? 'bg-[var(--dcc-brand-cyan)]'
                                  : 'bg-[var(--dcc-text)]';
                          return <span key={seg} className={`h-[5px] rounded-full ${lit ? tone : 'bg-[var(--dcc-divider)]'}`} />;
                        })}
                      </div>
                      <div className="space-y-0.5">
                        {modelCatalog.efforts.map((ef) => {
                          const selected = ef.value === modelCatalog.currentEffort;
                          const meta = getEffortMeta(ef.value);
                          return (
                            <button
                              key={ef.value}
                              type="button"
                              aria-pressed={selected}
                              onClick={() => void selectEffortOption(ef.value)}
                              className={`flex w-full items-center justify-between gap-1 rounded-[8px] px-2 py-1.5 text-left transition-colors ${
                                selected
                                  ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                                  : 'text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
                              }`}
                            >
                              <span className="flex min-w-0 items-center gap-1.5">
                                <EffortSignalBars level={meta.level} />
                                <span className="truncate">{ef.label}</span>
                              </span>
                              {selected && <Check size={12} className="shrink-0 text-[var(--dcc-connected)]" />}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                    </div>
                </AnchoredPopover>
              </div>

              {/* 2. Independent Reasoning Effort Energy Bar Pill */}
              <div className="relative shrink-0">
                <button
                  ref={effortBtnRef}
                  type="button"
                  data-testid="composer-effort-btn"
                  onClick={() => {
                    setEffortPopoverOpen((v) => !v);
                    setPlusMenuOpen(false);
                    setModelPopoverOpen(false);
                    setSkinPopoverOpen(false);
                  }}
                  title={`${t('composer.effortPopoverTitle')}: ${shortEffort} (${t(activeEffortMeta.hint)})`}
                  className={`inline-flex h-[30px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 text-[11.5px] transition-all active:scale-[0.98] ${
                    effortPopoverOpen
                      ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] text-[var(--dcc-text)]'
                      : 'border-transparent text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
                  }`}
                >
                  <EffortSignalBars level={activeEffortMeta.level} />
                  <span className="dcc-toolbar-secondary-label font-medium">{shortEffort}</span>
                  <ChevronDown size={11} className="shrink-0 opacity-70" />
                </button>

                <AnchoredPopover
                  open={effortPopoverOpen}
                  onClose={() => setEffortPopoverOpen(false)}
                  anchorRef={effortBtnRef}
                  side="top"
                  align="start"
                  estimatedWidth={240}
                  estimatedHeight={220}
                  dataTestId="effort-energy-popover"
                  className="dcc-composer-popover w-[min(240px,calc(100vw-16px))] overflow-y-auto rounded-[12px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-popover)] p-2 text-[12px]"
                >
                    <div className="flex items-center justify-between px-1.5 pb-1.5 pt-0.5 text-[10.5px] font-medium text-[var(--dcc-muted)]">
                      <span>{t('composer.effortPopoverTitle')}</span>
                      <span className="font-mono-tabular text-[var(--dcc-text)]">
                        {Math.min(100, activeEffortMeta.level * 20)}%
                      </span>
                    </div>
                    {/* Segmented Reasoning Energy Meter Track */}
                    <div className="mb-2 grid grid-cols-5 gap-1 px-1.5">
                      {[1, 2, 3, 4, 5].map((seg) => {
                        const lit = activeEffortMeta.level >= seg;
                        const tone =
                          activeEffortMeta.level >= 5
                            ? 'bg-[var(--dcc-deferred)]'
                            : activeEffortMeta.level >= 4
                              ? 'bg-[var(--dcc-running)]'
                              : activeEffortMeta.level >= 3
                                ? 'bg-[var(--dcc-brand-cyan)]'
                                : 'bg-[var(--dcc-text)]';
                        return (
                          <span
                            key={seg}
                            className={`h-[5px] rounded-full transition-all duration-200 ${
                              lit ? tone : 'bg-[var(--dcc-divider)]'
                            }`}
                          />
                        );
                      })}
                    </div>
                    <div className="space-y-0.5">
                      {modelCatalog.efforts.map((ef) => {
                        const selected = ef.value === modelCatalog.currentEffort;
                        const meta = getEffortMeta(ef.value);
                        return (
                          <button
                            key={ef.value}
                            type="button"
                            onClick={() => {
                              void selectEffortOption(ef.value);
                              setEffortPopoverOpen(false);
                            }}
                            className={`flex w-full items-center justify-between gap-2 rounded-[8px] px-2.5 py-1.5 text-left transition-colors ${
                              selected
                                ? 'bg-[var(--dcc-active)] font-medium text-[var(--dcc-text)]'
                                : 'text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
                            }`}
                          >
                            <div className="flex items-center gap-2">
                              <EffortSignalBars level={meta.level} />
                              <span>{ef.label}</span>
                            </div>
                            <span className="flex items-center gap-1.5 text-[10.5px] text-[var(--dcc-muted)]">
                              <span>{t(meta.hint)}</span>
                              {selected && <Check size={12} className="text-[var(--dcc-connected)]" />}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                </AnchoredPopover>
              </div>

              {/* 2b. Unified Cross-Runtime Execution Strategy Pill (auto -> plan -> persistent)
                  Unifies vendor-specific terminology (Claude Code Plan Mode, Codex Persistent / Continuous Run, CueMesh Autonomy) */}
              {(() => {
                const modeKey =
                  persistentMode
                    ? 'continuous'
                    : permissionMode === 'approval'
                      ? 'plan'
                      : 'auto';
                const cycleUnifiedExecutionMode = () => {
                  if (modeKey === 'auto') {
                    setPermissionMode('approval');
                    setPersistentMode(false);
                    showToast(
                      `执行策略：计划审批 · ${activeBackend === 'claude-code' ? 'Claude Plan Mode' : 'Codex Plan Gate'}`,
                    );
                  } else if (modeKey === 'plan') {
                    setPermissionMode('auto');
                    setPersistentMode(true);
                    showToast(t('guidance.slash.persistentEnabledToast'));
                  } else {
                    setPermissionMode('auto');
                    setPersistentMode(false);
                    showToast('执行策略：标准自动执行');
                  }
                };
                return (
                  <button
                    type="button"
                    data-testid="unified-execution-mode-toggle"
                    data-execution-mode={modeKey}
                    onClick={cycleUnifiedExecutionMode}
                    title={
                      modeKey === 'continuous'
                        ? 'Persistent 模式：持续处理长时间运行的任务（/persistent 可随时切换）'
                        : modeKey === 'plan'
                          ? '统一执行策略：计划审批（映射 Claude Plan Mode / 写入前确认 · 点击切换）'
                          : '统一执行策略：标准执行（点击切换 计划审批 / Persistent 模式）'
                    }
                    className={`inline-flex h-[30px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 text-[11px] transition-all active:scale-[0.98] ${
                      modeKey === 'continuous'
                        ? 'border-[var(--dcc-running)] bg-[var(--dcc-active)] font-medium text-[var(--dcc-running)]'
                        : modeKey === 'plan'
                          ? 'border-[var(--dcc-brand-cyan)] bg-[var(--dcc-active)] font-medium text-[var(--dcc-brand-cyan)]'
                          : 'border-transparent text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
                    }`}
                  >
                    {modeKey === 'continuous' ? (
                      <InfinityIcon size={13.5} strokeWidth={1.85} className="shrink-0" />
                    ) : (
                      <Lightbulb size={12.5} strokeWidth={1.7} className="shrink-0" />
                    )}
                    <span className="dcc-toolbar-secondary-label">
                      {modeKey === 'continuous' ? 'Persistent' : modeKey === 'plan' ? '计划审批' : '标准'}
                    </span>
                  </button>
                );
              })()}

              {/* 3. Quick Chat Skin & Font Weight Popover (Antigravity + Codex + DCC Presets) */}
              <div className="relative shrink-0">
                <button
                  ref={skinBtnRef}
                  type="button"
                  data-testid="composer-skin-btn"
                  onClick={() => {
                    setSkinPopoverOpen((v) => !v);
                    setPlusMenuOpen(false);
                    setModelPopoverOpen(false);
                    setEffortPopoverOpen(false);
                  }}
                  title={`${t('chatSkins.title')}: ${skinLabel(t, activeSkinPreset)}`}
                  className={`inline-flex h-[30px] items-center gap-1.5 rounded-full border px-2 text-[11.5px] transition-all active:scale-[0.96] ${
                    skinPopoverOpen
                      ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] text-[var(--dcc-text)]'
                      : 'border-transparent text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
                  }`}
                >
                  <Palette size={14} strokeWidth={1.65} />
                  <span className="hidden 2xl:inline">{skinShortLabel(t, activeSkinPreset)}</span>
                </button>

                <AnchoredPopover
                  open={skinPopoverOpen}
                  onClose={() => setSkinPopoverOpen(false)}
                  anchorRef={skinBtnRef}
                  side="top"
                  align="start"
                  estimatedWidth={296}
                  estimatedHeight={340}
                  className="dcc-composer-popover w-[min(296px,calc(100vw-16px))] overflow-y-auto rounded-[13px] border border-[var(--dcc-border-strong)] bg-[var(--dcc-popover)] p-2 text-[12px]"
                >
                    <div className="flex items-center justify-between px-2 py-1">
                      <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[var(--dcc-text)]">
                        <Sparkles size={12} className="text-[var(--dcc-link)]" />
                        <span>{t('chatSkins.title')}</span>
                      </span>
                      <span className="font-mono-tabular text-[10px] text-[var(--dcc-muted)]">
                        {t('chatSkins.presets', { count: CHAT_SKIN_PRESETS.length })}
                      </span>
                    </div>

                    <div className="space-y-0.5">
                      {CHAT_SKIN_PRESETS.map((preset) => {
                        const active = preset.id === chatSkin;
                        return (
                          <button
                            key={preset.id}
                            type="button"
                            onClick={() => setChatSkin(preset.id)}
                            className={`flex w-full items-start justify-between gap-2.5 rounded-[9px] px-2.5 py-1.5 text-left transition-colors ${
                              active
                                ? 'bg-[var(--dcc-active)] text-[var(--dcc-text)]'
                                : 'text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
                            }`}
                          >
                            <div className="flex min-w-0 items-start gap-2.5">
                              <span
                                className="mt-1 flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full border border-[var(--dcc-border-strong)]"
                                style={{ backgroundColor: preset.swatchBg }}
                              >
                                <span
                                  className="h-1.5 w-1.5 rounded-full"
                                  style={{ backgroundColor: preset.swatchAccent }}
                                />
                              </span>
                              <div className="min-w-0">
                                <div className="truncate text-[12px] font-medium text-[var(--dcc-text)]">
                                  {skinLabel(t, preset)}
                                </div>
                                <div className="line-clamp-1 text-[10.5px] text-[var(--dcc-muted)]">
                                  {skinDesc(t, preset)}
                                </div>
                              </div>
                            </div>
                            {active && <Check size={12.5} className="mt-1 shrink-0 text-[var(--dcc-connected)]" />}
                          </button>
                        );
                      })}
                    </div>

                    <div className="my-1.5 h-[1px] bg-[var(--dcc-divider)]" />

                    <div className="flex items-center justify-between px-2 py-1">
                      <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[var(--dcc-text)]">
                        <Type size={12} className="text-[var(--dcc-secondary)]" />
                        <span>{t('chatFonts.title')}</span>
                      </span>
                    </div>

                    <div className="grid grid-cols-3 gap-1 px-1 pb-0.5">
                      {CHAT_FONT_PRESETS.map((fp) => {
                        const active = fp.id === chatFont;
                        return (
                          <button
                            key={fp.id}
                            type="button"
                            onClick={() => setChatFont(fp.id)}
                            title={fontDesc(t, fp)}
                            className={`rounded-[8px] border px-2 py-1.5 text-center transition-colors ${
                              active
                                ? 'border-[var(--dcc-border-strong)] bg-[var(--dcc-active)] font-semibold text-[var(--dcc-text)]'
                                : 'border-[var(--dcc-divider)] bg-[var(--dcc-canvas)] text-[var(--dcc-muted)] hover:text-[var(--dcc-text)]'
                            }`}
                          >
                            <div className="truncate text-[11px]">{fontShortLabel(t, fp)}</div>
                            <div className="font-mono-tabular text-[9.5px] opacity-75">
                              W{fp.weightTag}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                </AnchoredPopover>
              </div>
            </div>

            <div className="dcc-composer-actions flex shrink-0 items-center gap-1">
              <button ref={moreRef} type="button" aria-expanded={moreOpen}
                aria-label={t('composer.moreActions')} title={t('composer.moreActions')}
                className="dcc-composer-more hidden h-7 w-7 shrink-0 place-items-center rounded-full text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)]"
                onClick={() => {
                  setPlusMenuOpen(false);
                  setModelPopoverOpen(false);
                  setEffortPopoverOpen(false);
                  setSkinPopoverOpen(false);
                  setMoreOpen((open) => !open);
                }}>
                <MoreHorizontal size={16} />
              </button>
              <div className="dcc-composer-extra flex items-center gap-1" data-open={moreOpen || undefined}>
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

                <button
                  type="button"
                  onClick={() =>
                    setPermissionMode(permissionMode === 'auto' ? 'approval' : 'auto')
                  }
                  className="grid h-[30px] w-[30px] place-items-center rounded-full text-[var(--dcc-muted)] transition-all hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)] active:scale-[0.95]"
                  title={
                    permissionMode === 'auto' ? t('composer.permAuto') : t('composer.permApproval')
                  }
                >
                  {permissionMode === 'auto' ? (
                    <Shield size={14.5} strokeWidth={1.65} />
                  ) : (
                    <ShieldAlert size={14.5} strokeWidth={1.65} className="text-[var(--dcc-warning)]" />
                  )}
                </button>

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

                {/* Live call: CueMesh owns the upstream realtime session and
                    delegates every spoken utterance into the active thread. */}
                <button
                  type="button"
                  onClick={() => void toggleLiveCall()}
                  className={`relative grid h-[30px] w-[30px] place-items-center rounded-full transition-all active:scale-[0.95] ${
                    livePhase === 'connecting'
                      ? 'bg-[color-mix(in_srgb,var(--dcc-warning)_12%,transparent)] text-[var(--dcc-warning)]'
                      : isLiveCallActive(livePhase)
                        ? 'bg-[color-mix(in_srgb,var(--dcc-connected)_12%,transparent)] text-[var(--dcc-connected)] hover:bg-[color-mix(in_srgb,var(--dcc-connected)_20%,transparent)]'
                        : 'text-[var(--dcc-muted)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]'
                  }`}
                  title={isLiveCallActive(livePhase) ? t('liveCall.hangUpHint') : t('liveCall.startHint')}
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

              {isRunning && canSend && (
                <button
                  type="button"
                  onClick={() => {
                    if (dictation.readyToSubmit(activeThreadId, composerText)) void handleSteerWithExternalRefs();
                  }}
                  aria-label={t('composer.steer')}
                  className="dcc-steer inline-flex h-[30px] shrink-0 items-center whitespace-nowrap gap-1 rounded-full border border-[var(--dcc-border-strong)] bg-[var(--dcc-canvas)] px-2.5 text-[11px] font-medium text-[var(--dcc-text)] transition-all hover:bg-[var(--dcc-active)] active:scale-[0.96]"
                  title={
                    activeThread?.cuemeshSessionId?.startsWith('personal_')
                      ? '立即发送给主助理调度（保持后台任务继续运行）'
                      : '实时打断当前任务并按最新输入调整方向'
                  }
                >
                  <Zap size={11.5} className="text-[var(--dcc-warning)]" />
                  <span>
                    {activeThread?.cuemeshSessionId?.startsWith('personal_')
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
            </div>
          </div>
          </div>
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
