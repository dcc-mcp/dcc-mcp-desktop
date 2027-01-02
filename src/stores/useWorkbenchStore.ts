import { acceptedAgentRequest, applyRunReceiptsToTurns, parseTerminalTimestampMs } from '../lib/turnReceipt';
import { isWorkspaceDocument, previewDocumentForPane } from './workspaceDocument';
import { RunAdmissionDenied, RunInputError } from '../api/runAdmission';
import { RunInputUnsupportedError } from '../api/cuemeshClient';
import { mergePublicProgressSteps } from '../lib/publicProgress';
import { actionableFailedStepTexts, canAdoptScopedRootDenial, confirmedTurnFailure, selectEffectiveRuntimeError } from '../lib/runtimeTurnDiagnostics';
import { RunReviewRequired } from '../api/runReview';
import { turnDiagnostic } from '../lib/turnDiagnostic';
import { failedPanelTurn, panelSendFailure } from './panelSendFailure';
import { startupAgents, type AssistantInventory } from '../lib/assistantReadiness';
import {
  appendReply, hasPersistedReply, mergeTimelinePages, recordPrompt, retainTimelinePrefix,
  sameTimelineOwner, sameTimelinePrompt, timelineInputs, timelineReply, updateLiveHistory,
} from '../lib/personalTimeline';
import { assistantPictures, chatPictures, sessionImageIds, sessionPictures } from '../lib/conversationMedia';
import { belongsToRun } from '../lib/assistantExecution';
import { advanceReply, currentReplyEvents, finalReply, isAssistantSnapshot, sessionMessages } from '../lib/chatTranscript';
import { commandSummary, publicActivityText, settledSteps } from '../lib/chatActivity';
import {
  attachmentLimit, attachmentName, canPreviewChatPath, fileMetadata, isPreviewText, localSelection, readSelection, restoredFiles,
} from '../lib/chatAttachments';
import { checkImageCount, imageReferenceAttributes, runtimeAttachmentCount, runtimeAttachmentRoom } from '../lib/runtimeAttachments';
import { matchesBlenderObject, sceneHosts, sceneReadback, sceneSource } from '../lib/sceneOutliner';
import { blenderObjectLink } from '../lib/blenderObjectLink.mjs';
import { hostPolicy } from '../vendor/conversation/HostTheme';
import { agentSkin, BUDDY_NAME, buddyName, buddyWindowTitle } from '../lib/buddyIdentity';
import type { PersonaState } from '../vendor/conversation/Persona';
import { readCompanionSkin, WORKBENCH_PREFS } from '../lib/companionPreferences';
import { isVoxySkin } from '../types/workbench';
import { create } from 'zustand';
import { shallow } from 'zustand/vanilla/shallow';
import { resolveAgentHostSurface } from '@auroraview/agent-ui';
import {
  cuemeshClient,
  isUnsupportedSessionApiError,
  type CueMeshPendingApproval,
  type CueMeshPromptEvent,
  type CueMeshRawMessage,
  type CueMeshRawSession,
  type CueMeshRunRecord,
} from '../api/cuemeshClient';
import { listMagpieArtifacts } from '../api/artifactsClient';
import { getNeedsYouInbox } from '../api/cuemeshNextClient';
import { acpEventTimeMs } from '../lib/acpTurnTiming';
import {
  DEFAULT_WORKSPACE_MODE,
  chatChrome,
  normalizeWorkspaceModeId,
  resolveEffectiveLayoutConfig,
  resolvePersonalSessionId,
  resolveWorkspaceModePreset,
  type BotSectionGroup,
  type WorkspaceLayoutOverrides,
  type WorkspaceModeId,
} from '../config/workspaceModes';
import type { MagpieArtifactSummary } from '../types/artifacts';
import { normalizeDccKey, resolveDccReferenceMeta } from '../components/DccBrandLogo';
import {
  captureDccBinding, captureDccRun, liveDccInstances, matchesLinkedContext, matchesLinkedReceipt, matchesLinkedRun,
  resolveDccRun, sameDccTarget,
} from '../lib/dccRunTarget';
import { currentLinkedDcc, linkedDcc, queryLinkedInstances } from '../platform/linkedDcc';
import { loadEmulatorPrefs } from '../lib/emulatorPrefs';
import { loadOrchestrationPolicy } from '../lib/orchestrationPolicy';
import {
  isIncompatibleModelBackendPair,
  isWrapperAgentId,
  pickCompatibleModel,
  resolveExecutionBackend,
} from '../lib/modelCompatibility';
import {
  describeRunPolicy,
  resolveRunCapabilities,
  type CueMeshRunCapabilities,
} from '../api/runAdmission';
import { buildRunOptions, localPermissionMode, resolveDispatchCatalog } from '../lib/runOptions';
import { unavailableSessionModels, usesSessionModels } from '../lib/sessionModels';
import { confirmsSessionChoice, sessionChoiceId } from '../api/sessionModelChoice';
import { watchChoiceBoundary } from './nextSessionChoice';
import { bindModelChangeRun, confirmedModelChange, type ModelChange } from './modelChanges';
import type { SessionSwitch } from '../api/sessionSwitchQueue';
import { captureSkill, resolveSkills, type ScopedSkill } from '../lib/skillSelection';
import { homeSkillApi } from '../api/homeSkillPreferences';
import { nativePolicyIssue, policyMatchesRootDenialRun, SessionPolicyError, type SessionPolicy } from '../api/sessionPolicy';
import { isWorkspaceRootDenial, WORKSPACE_ROOT_DENIED_CODE } from '../lib/turnDiagnostic';
import { EngineSelectionError } from '../api/engineOptions';
import { beginEngineDraftHandoff, engineOwner, ownerKey, pendingFor, type EngineSelection, type PendingModel } from './engineSelection';
import { engineBlocker, EngineTurn, selectedEngine } from './engineTurn';
import { captureSessionPolicyGuard, invalidateSessionPolicy, resolveSessionPolicyForDispatch, sameSessionPolicyScope, sessionPolicyScope, useSessionPolicyStore } from './sessionPolicy';
import {
  blockedFullAccessMessage, displayedFullAccess, includesFullAccess, invalidateForegroundPolicy,
  takeForegroundSend, withBoundedPersonalPolicy,
} from './foregroundPolicy';
import {
  flattenPermissionOptionValues,
  selectNativePermissionMode,
  type ApprovalPermissionMode,
  type PermissionAcpOption,
} from '../windows/main/cuemesh/permissionModes';
import { boundedWorkBuddyMode, confirmWorkBuddyMode, isLocalWorkBuddy, policyProviderForRuntime, type Agent, type AgentRuntime } from '../windows/main/cuemesh/client';
import { resolveRuntimeProvider } from '../windows/main/cuemesh/runtimeContract';
import { permissionModeSyncBlocksDispatch, syncPermissionMode } from '../windows/main/cuemesh/permissionModeSync';
import { notifyWorkbenchPermissionMode, readPermissionPreference } from './workbenchPermissionMode';
import { loadContinuousExecution } from '../lib/continuousExecutionPrefs';
import { approvalKey, confirmApprovalReceipt, isDeciding, pendingDecision } from '../lib/approvalDecision';

/**
 * The legacy Workspace choice can select bounded native edits, never ACP Auto.
 * Existing explicit permission requests still go through the approval UI.
 */
async function syncWorkbenchPermissionMode(params: {
  sessionId: string;
  agentId: string;
  desired: ApprovalPermissionMode;
  isCurrent: () => boolean;
  state: {
    cuemeshAgents: CueMeshAgentProfile[];
    cuemeshRuntimes: CueMeshRuntimeEntry[];
  };
}): Promise<boolean> {
  const agent = params.state.cuemeshAgents.find((item) => item.id === params.agentId) as Agent | undefined;
  const runtime = params.state.cuemeshRuntimes.find(
    (item) => item.agent_id === params.agentId,
  ) as AgentRuntime | undefined;
  if (!isLocalWorkBuddy(agent, runtime) || policyProviderForRuntime(agent, runtime) === 'workbuddy-code') return true;
  const baseUrl = cuemeshClient.getBaseUrl();
  const { configOptions } = await cuemeshClient.requestAcpOptions<{ configOptions: PermissionAcpOption[] }>(
    { kind: 'session_acp_options', session_id: params.sessionId }, baseUrl,
  );
  if (!params.isCurrent()) return false;
  const bounded = boundedWorkBuddyMode(configOptions, params.desired);
  if (!bounded) return false;
  const result = await syncPermissionMode({
    connection: { baseUrl, token: '' },
    sessionId: params.sessionId,
    desired: params.desired,
    options: [bounded],
    readOptions: async <T>(connection: { baseUrl: string }, operation: Parameters<typeof cuemeshClient.requestAcpOptions>[0]) => {
      if (!params.isCurrent()) throw new SessionPolicyError('stale');
      const reply = await cuemeshClient.requestAcpOptions<T>(operation, connection.baseUrl);
      if (operation.kind === 'set_session_acp_option') confirmWorkBuddyMode(reply, operation.value);
      return reply;
    },
  });
  if (result.negotiation.fallback) {
    useWorkbenchStore.getState().showToast(result.negotiation.notice ?? '当前权限模式无法确认，权限请求仍会进入审批流程。');
  }
  const actual = result.negotiation.effectiveMode;
  if (result.failed || !actual || permissionModeSyncBlocksDispatch(result, params.desired)) return false;
  return actual === selectNativePermissionMode(bounded, params.desired) && flattenPermissionOptionValues(bounded).includes(actual);
}

import {
  createApprovalToolContext,
  isNativeCommandApprovalTitle,
  mergeApprovalSnapshotDescriptions,
  parseCommandExecutionIdentity,
  resolveApprovalDescription,
} from '../lib/approvalDescription';
import { deferToIdle, runStages } from '../lib/stagedRefresh';
import { endSpan, logTelemetry, startSpan } from '../lib/telemetryLogger';
import { RunLatencyTracker, resolveRunStageFromEvents } from '../lib/runLatencyTracker';
import { normalizeWorkspaceFileRequest } from '../lib/fileUri';
import { detectMediaKind, isRelativeMediaPath, resolveRelativeMediaPath } from '../lib/mediaPreview';
import {
  classifyBuddyToolDispatch,
  emitBuddyToolEnd,
  emitBuddyToolStart,
  type ActiveBuddyDispatch,
} from '../lib/buddyDispatchBridge';
import {
  createNavHistory,
  pushNavHistory,
  stepNavHistory,
  type NavHistoryEntry,
} from '../lib/workbenchNavigation';
import {
  classifyTurnFailure,
  createDraftThreadId,
  isDraftThreadId,
  isRawSessionIdTitle,
  shouldSuppressRepeatStop,
  storedTurnFailure,
  updateThreadTurns,
} from '../lib/threadLifecycle';
import { planPostRunRefresh } from '../lib/eventInvalidation';
import {
  selectEvictableThreadIds,
  touchRecentThreadOrder,
} from '../lib/threadDetailRetention';
import { ThreadPrefetchManager } from '../lib/threadPrefetch';
import { useExternalSessionsStore } from './useExternalSessionsStore';
import { consumeDirectText } from './directText';
import { SessionChoice } from './sessionChoice';
import {
  captureRegistration, materializeRegistration, registerFinishedTurn, registrationScope,
} from './libraryRegistration';
import {
  captureThreadOwners, isLocalDraft, personalProjectSession, preserveReassignedDrafts, projectCreationObserver, projectMetadata,
  availableDraftId, confirmedThreadActions, preserveAnonymousComposer, sidebarSessions, validSessionIndex,
} from './projectThread';
import { notifyProjectRegistryChanged } from '../api/projectRegistry';
import {
  resolveCueMeshOrigin,
  resolveLocalStudioBridgeOrigin,
  usesManagedCueMeshOrigin,
  normalizeWorkspaceMediaUrl,
  resolveWorkspaceStreamUrl,
} from '../platform/platformAdapter';

/**
 * Parameterized surface identity resolver:
 * - Default desktop control plane -> `'desktop'`
 * - Embedded DCC Copilot (`?surface=auroraview&dcc=<app>`, `?surface=dcc-dock&dcc=<app>`, or `?dccHost=<app>`)
 *   -> normalized DCC key (or neutral `'dcc'` when unspecified; zero hardcoded Maya assumptions).
 */
export function resolveWorkbenchHost(search = typeof window === 'undefined' ? '' : window.location?.search ?? '') {
  const surface = resolveAgentHostSurface(search);
  return {
    ...surface,
    // The Studio policy accepts only declared aliases. The gateway also
    // understands legacy catalog labels and uses its own routing key.
    hostId: surface.isEmbeddedDcc ? surface.dccApp ?? undefined : undefined,
    dccApp: surface.dccApp ? normalizeDccKey(surface.dccApp) : null,
  };
}

export function resolveCurrentSurfaceSource(): string {
  const surface = resolveWorkbenchHost();
  if (surface.isEmbeddedDcc) {
    return surface.dccApp || 'dcc';
  }
  return 'desktop';
}
import {
  discoverLiveDccs,
  deregisterGatewayDccEndpoint,
  emitBuddyEvent,
  getEcosystemStatus,
  activateLegacyBlenderScope,
  activateNativeBlenderObject,
  hasNativeBlenderTarget,
  isTauriRuntime,
  hydrateSkill,
  invokeNativeDeleteBotBinding,
  invokeNativeDispatchFeedToChannels,
  invokeNativeGetFeed,
  invokeNativeListBotBindings,
  invokeNativeRefreshFeed,
  invokeNativeSaveBotBinding,
  invokeNativeToggleFeedLike,
  invokeNativeUpdateFeedPreferences,
  listProgressiveSkills,
  listRunningDccWindows,
  provisionAgent,
  registerGatewayDccEndpoint,
  scanLocalAgents,
  startEcosystemService,
  togglePetWindow,
  triggerP0CaptureGate,
  ensureMagpieWeb,
} from '../api/workbenchCommands';
import {
  DEFAULT_FEED_TOPIC_TAGS,
  mergeFeedItemsWithCache,
  normalizeFeedPreferences,
} from '../utils/feedManager';
import { isFeedFetchStale, nativeFeedSnapshot, withFeedDeadline } from '../api/feedGuard';
import { speakCompanionReply } from '../api/voiceClient';
import i18n, { getLocaleMeta, normalizeLocaleCode, setAppLocale } from '../i18n';
import type { DetectedAgent, IngressMode } from '../types/agent';
import type { ReasoningDisplayMode } from '../types/ecosystem';
import { isConversationDisplay } from '../lib/conversationDisplay';
import {
  getBuiltInRuntimeOption,
  planRuntimeSwitch,
  runtimeAgentId,
  runtimeIdForAgent,
} from '../lib/runtimeCatalog';
import type {
  ActivePersonalLane,
  AgentDccAffinity,
  AttachedFeedRef,
  AttachedFileRef,
  AttachedImageRef,
  NativeClipboardFileRef,
  AttachedThreadRef,
  BotChannelBinding,
  BuddyInstance,
  ChatFontPreset,
  ChatTextSize,
  ChatInputOwner,
  ChatSkinId,
  ChatTurn,
  ComposerVoiceMeta,
  CueMeshAgentProfile,
  CueMeshBotJob,
  CueMeshRuntimeEntry,
  RuntimeDiscoveryEntry,
  DccAdapterInstallResult,
  DccInstanceBinding,
  DccRunIntent,
  DccDeepLinkResult,
  DccSceneObjectItem,
  DccSetupStatus,
  EcosystemStatus,
  ExecutionStep,
  ExternalAgentMemoryItem,
  FeedCuratedItem,
  FeedDispatchReport,
  FeedLayoutMode,
  FeedPreferences,
  FeedResponse,
  FeedSubscriptionConfig,
  FeedTopicTag,
  HydratedSkill,
  ImBotPlatform,
  InputModality,
  LoadedWorkspaceFile,
  OraPhase,
  PersonalAgentBackend,
  PersonalEpisodeSummary,
  PersonalMemoryGauge,
  PersonalMemoryOverview,
  ProactiveRuntimeConfig,
  QueuedPrompt,
  QuickPromptPhrase,
  RailViewId,
  RemoteMcpRegistryEntry,
  ReplyLanguageMode,
  RightTab,
  RunningDccWindow,
  SessionModelCatalog,
  SkillStub,
  SnapshotGateCheck,
  StudioAutomationJob,
  StudioPluginEntry,
  StudioRuntimeConfig,
  TraceLogEntry,
  UiLocale,
  VoiceEngineId,
  VoxySkin,
  WorkbenchThread,
  WorkspaceFileItem,
  WorkspaceGitDiff,
} from '../types/workbench';

const RUN_TRACE_CACHE_KEY = 'dcc_buddy_run_traces_v1';

function terminalRunStatus(status: string): ChatTurn['runStatus'] {
  return status === 'completed' || status === 'failed' || status === 'cancelled' ? status : undefined;
}

interface CachedRunTrace {
  agentRequestId?: string;
  sessionId?: string;
  thoughtDurationSec: string;
  steps: ExecutionStep[];
  modelUsed?: string;
  effortUsed?: string;
  errorText?: string;
  failedAtMs?: number;
  runStatus?: 'completed' | 'failed' | 'cancelled';
}

function loadRunTraceMap(): Record<string, CachedRunTrace> {
  try {
    const raw = localStorage.getItem(RUN_TRACE_CACHE_KEY);
    if (!raw) return {};
    return JSON.parse(raw) as Record<string, CachedRunTrace>;
  } catch {
    return {};
  }
}

/** Cache public summaries and workspace-relative receipts, never image bytes or machine paths. */
function cachedStep(step: ExecutionStep): ExecutionStep {
  const file = step.file;
  const relative = file && !/^(?:[a-z]:|[\\/])/i.test(file.path) && canPreviewChatPath(file.path);
  return {
    id: step.id, status: step.status, text: publicActivityText(step.text),
    ...(step.kind ? { kind: step.kind } : {}),
    toolKind: step.toolKind, cancelled: step.cancelled, durationMs: step.durationMs,
    command: step.command && { exitCode: step.command.exitCode, output: publicActivityText(step.command.output ?? '') },
    file: relative ? { ...file, id: file.path, name: attachmentName(file.name) } : undefined,
  };
}

function persistRunTrace(runId: string | undefined, trace: CachedRunTrace): void {
  if (!runId) return;
  try {
    const current = loadRunTraceMap();
    const keys = Object.keys(current);
    if (keys.length >= 60) {
      for (const oldKey of keys.slice(0, keys.length - 59)) {
        delete current[oldKey];
      }
    }
    const sanitizedError = trace.errorText ? storedTurnFailure(trace.errorText) : undefined;
    const validFailedAtMs =
      typeof trace.failedAtMs === 'number' && Number.isFinite(trace.failedAtMs) && trace.failedAtMs > 0
        ? trace.failedAtMs
        : undefined;
    current[runId] = {
      thoughtDurationSec: trace.thoughtDurationSec,
      steps: trace.steps.slice(-32).map(cachedStep),
      agentRequestId: trace.agentRequestId,
      sessionId: trace.sessionId,
      modelUsed: trace.modelUsed,
      effortUsed: trace.effortUsed,
      ...(sanitizedError ? { errorText: sanitizedError } : {}),
      ...(validFailedAtMs !== undefined ? { failedAtMs: validFailedAtMs } : {}),
      ...(trace.runStatus ? { runStatus: trace.runStatus } : {}),
    };
    localStorage.setItem(RUN_TRACE_CACHE_KEY, JSON.stringify(current));
  } catch {
    // Ignore storage quota errors
  }
}

function clearCachedRunFailure(runId: string | undefined, sessionId: string): void {
  if (!runId || !sessionId) return;
  try {
    const current = loadRunTraceMap();
    const entry = current[runId];
    if (!entry || entry.sessionId !== sessionId) return;
    if (entry.errorText === undefined && entry.failedAtMs === undefined && entry.runStatus === undefined) return;
    const { errorText: _error, failedAtMs: _failedAt, runStatus: _runStatus, ...rest } = entry;
    current[runId] = rest;
    localStorage.setItem(RUN_TRACE_CACHE_KEY, JSON.stringify(current));
  } catch {
    // Ignore storage errors
  }
}

export type EffectiveTheme = 'dark' | 'light';
export type ThemePreference = EffectiveTheme | 'system';

export function resolveSystemPrefersLight(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return Boolean(window.matchMedia('(prefers-color-scheme: light)')?.matches);
}

export function resolveEffectiveTheme(
  preference: ThemePreference,
  prefersLight = resolveSystemPrefersLight(),
): EffectiveTheme {
  if (preference === 'system') {
    return prefersLight ? 'light' : 'dark';
  }
  return preference;
}

export function isThemePreference(value: unknown): value is ThemePreference {
  return value === 'dark' || value === 'light' || value === 'system';
}

interface PersistedPrefs {
  workspaceMode?: WorkspaceModeId;
  layoutOverrides?: WorkspaceLayoutOverrides;
  pinnedBotIds?: string[];
  hiddenBotIds?: string[];
  botSections?: BotSectionGroup[];
  skin?: VoxySkin;
  theme?: 'dark' | 'light';
  themePreference?: ThemePreference;
  brightness?: number;
  chatSkin?: ChatSkinId;
  chatFont?: ChatFontPreset;
  chatTextSize?: ChatTextSize;
  reasoningDisplayMode?: ReasoningDisplayMode;
  reasoningDisplayModeExplicit?: boolean;
  locale?: UiLocale;
  voiceEngine?: VoiceEngineId;
  openAiApiKey?: string;
  leadAgentId?: string;
  activeAgentId?: string;
  permissionMode?: 'auto' | 'approval' | 'inherit';
  agentAffinities?: Record<string, AgentDccAffinity>;
  topBannerCustomText?: string;
  topBannerVisible?: boolean;
  customQuickPrompts?: QuickPromptPhrase[];
}

function loadPrefs(): PersistedPrefs {
  try {
    const raw = localStorage.getItem(WORKBENCH_PREFS);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as PersistedPrefs;
    if (!isVoxySkin(parsed.skin)) {
      delete parsed.skin;
    }
    return parsed;
  } catch {
    return {};
  }
}

export function readSavedConversationDisplay(): ReasoningDisplayMode | null {
  const { reasoningDisplayMode, reasoningDisplayModeExplicit } = loadPrefs();
  return reasoningDisplayModeExplicit === true && isConversationDisplay(reasoningDisplayMode)
    ? reasoningDisplayMode : null;
}

export function readSavedTheme(): ThemePreference | null {
  const prefs = loadPrefs();
  const value = prefs.themePreference ?? prefs.theme;
  return isThemePreference(value) ? value : null;
}

function savePrefs(prefs: PersistedPrefs): boolean {
  try {
    const current = loadPrefs();
    localStorage.setItem(WORKBENCH_PREFS, JSON.stringify({ ...current, ...prefs }));
    return true;
  } catch {
    // Report storage failure to callers that verify durable persistence.
    return false;
  }
}

let pendingThemeRafId: number | null = null;
let themeMutationSeq = 0;

function cancelPendingThemeUpdate(): number {
  themeMutationSeq += 1;
  if (
    pendingThemeRafId !== null &&
    typeof window !== 'undefined' &&
    typeof window.cancelAnimationFrame === 'function'
  ) {
    window.cancelAnimationFrame(pendingThemeRafId);
  }
  pendingThemeRafId = null;
  return themeMutationSeq;
}

const rememberedBrowsedUrls = new Set<string>();

function recordBrowsedPageInAgentMemory(
  url: string,
  title: string,
  agentId: string,
): void {
  const trimmed = url.trim();
  if (
    !trimmed ||
    !/^https?:\/\//i.test(trimmed) ||
    /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?\/api\/v1\/runtime/i.test(trimmed)
  ) {
    return;
  }
  if (rememberedBrowsedUrls.has(trimmed)) {
    return;
  }
  rememberedBrowsedUrls.add(trimmed);
  if (rememberedBrowsedUrls.size > 200) {
    const first = rememberedBrowsedUrls.values().next().value;
    if (first) rememberedBrowsedUrls.delete(first);
  }
  const cleanTitle = (title || trimmed).trim().slice(0, 120);
  void cuemeshClient
    .updatePersonalMemory({
      agentId: agentId || 'voxy-lead',
      action: 'remember',
      topic: 'browsed-web',
      source: 'embedded-browser',
      content: `Browsed page: ${cleanTitle} (${trimmed})`,
    })
    .catch(() => {
      // Best-effort Muse-style browsing memory; never block navigation.
    });
}

export function applyDocumentAppearance(
  theme: 'dark' | 'light',
  brightness: number,
  chatSkin: ChatSkinId = 'muse-calm',
  chatFont: ChatFontPreset = 'codex-sans',
  workspaceMode: WorkspaceModeId = DEFAULT_WORKSPACE_MODE,
): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const themeChanged =
    root.getAttribute('data-theme') !== theme ||
    root.getAttribute('data-chat-skin') !== chatSkin ||
    root.getAttribute('data-workspace-mode') !== workspaceMode;

  if (themeChanged) {
    root.classList.add('dcc-theme-switching');
  }

  if (root.getAttribute('data-theme') !== theme) {
    root.setAttribute('data-theme', theme);
  }
  if (root.getAttribute('data-chat-skin') !== chatSkin) {
    root.setAttribute('data-chat-skin', chatSkin);
  }
  if (root.getAttribute('data-chat-font') !== chatFont) {
    root.setAttribute('data-chat-font', chatFont);
  }
  if (root.getAttribute('data-workspace-mode') !== workspaceMode) {
    root.setAttribute('data-workspace-mode', workspaceMode);
  }
  const nextBright = brightness.toFixed(2);
  if (root.style.getPropertyValue('--dcc-bright') !== nextBright) {
    root.style.setProperty('--dcc-bright', nextBright);
  }

  if (themeChanged) {
    // Force a single synchronous style flush while transitions are disabled so
    // the entire palette flips in one frame (<16ms) without repaint storms.
    void root.offsetHeight;
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(() => {
        root.classList.remove('dcc-theme-switching');
      });
    } else {
      root.classList.remove('dcc-theme-switching');
    }
  }
}

function formatClock(iso?: string): string {
  if (!iso) {
    return new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

const METADATA_HEADER_RE =
  /^\[(?:Enabled Plugins|Target Live DCC Instances|DCC-MCP Live Online Instances|Explicitly Mentioned DCC Targets|STRICT DCC TARGET ROUTING|STRICT SKILL ROUTING|STRICT THREAD REFERENCE ROUTING|Official DCC-MCP Provisioning & Setup Diagnosis|Referenced Feed Item|Referenced Past Conversation|Requested Skills|Attached Workspace File|Uploaded Reference Image|Pinned DCC Target|Scheduled Automation|Target DCC|Proactive Check-In)[^\]]*\]/i;

function stripLeadingSeparatorNewlines(value: string): string {
  // Drop blank separator lines after a stripped metadata block while preserving
  // leading indentation on the first remaining content line (e.g. code blocks).
  return value.replace(/^(?:[ \t]*\r?\n)+/, '');
}

function extractPersistedTurnAttachments(raw: string): {
  cleanText: string;
  dccRefs: string[];
  feedRefs: AttachedFeedRef[];
} {
  let s = raw;
  const dccRefs: string[] = [];
  const feedRefs: AttachedFeedRef[] = [];

  for (let guard = 0; guard < 16; guard += 1) {
    const view = s.trimStart();
    if (!view) break;
    if (view.startsWith('> Quoted context:')) {
      const nextDouble = view.indexOf('\n\n');
      if (nextDouble < 0) break;
      s = stripLeadingSeparatorNewlines(view.slice(nextDouble + 2));
      continue;
    }
    if (!METADATA_HEADER_RE.test(view)) break;
    const closeIdx = view.indexOf(']');
    if (closeIdx < 0) break;
    const header = view.slice(1, closeIdx);
    if (/^Explicitly Mentioned DCC Targets:/i.test(header)) {
      const payload = header.replace(/^Explicitly Mentioned DCC Targets:\s*/i, '');
      for (const item of payload.split(';')) {
        const label = item.split('(')[0]?.trim();
        if (label) dccRefs.push(label);
      }
    } else if (/^Referenced Feed Item:/i.test(header)) {
      const payload = header.replace(/^Referenced Feed Item:\s*/i, '');
      const parts = Object.fromEntries(
        payload
          .split('|')
          .map((seg) => {
            const eq = seg.indexOf('=');
            if (eq < 0) return null;
            return [
              seg.slice(0, eq).trim(),
              seg.slice(eq + 1).trim().replace(/^"|"$/g, ''),
            ];
          })
          .filter((pair): pair is [string, string] => Boolean(pair)),
      );
      feedRefs.push({
        id: parts.id || `feed_${feedRefs.length}`,
        title: parts.title || 'Feed Item',
        linkText: parts.source || parts.title || 'Source',
        linkUrl: parts.url || '',
        topicTag: parts.topic || 'Feed',
        sourceKind: parts.kind || 'github',
        summary: parts.summary || '',
      });
    }
    s = stripLeadingSeparatorNewlines(view.slice(closeIdx + 1));
    if (/^Official DCC-MCP Provisioning & Setup Diagnosis/i.test(header)) {
      const nextDouble = s.indexOf('\n\n');
      if (nextDouble >= 0) {
        s = stripLeadingSeparatorNewlines(s.slice(nextDouble + 2));
      } else {
        s = stripLeadingSeparatorNewlines(s.replace(/^(?:-\s+[^\n]+\n?)+/, ''));
      }
    }
    if (s.startsWith('```')) {
      const endFence = s.indexOf('```', 3);
      if (endFence >= 0) {
        s = stripLeadingSeparatorNewlines(s.slice(endFence + 3));
      }
    }
  }

  return {
    cleanText: s.trim().length > 0 ? s : raw.trim(),
    dccRefs,
    feedRefs,
  };
}

export function stripLeadingMetadataBlocks(raw: string): string {
  return extractPersistedTurnAttachments(raw).cleanText;
}

function extractRunIdFromMsg(msg: CueMeshRawMessage): string | undefined {
  if (msg.run_id) return msg.run_id;
  const m = String(msg.id || '').match(/^msg_(run_[A-Za-z0-9_-]+)_(?:user|assistant)$/);
  return m?.[1];
}

export function parsePersistedMessagesToTurns(
  messages: CueMeshRawMessage[],
  agentId: string,
): ChatTurn[] {
  const turns: ChatTurn[] = [];
  const turnIdxByRunId = new Map<string, number>();
  let fallbackUnpairedIdx: number | null = null;
  const traceMap = loadRunTraceMap();

  for (const msg of sessionMessages(messages)) {
    const resolvedRunId = extractRunIdFromMsg(msg);
    if (msg.role === 'user') {
      const parsed = extractPersistedTurnAttachments(msg.content);
      let displayUserText = parsed.cleanText;
      const proactiveMatch = displayUserText.match(/^\[Proactive Check-in\s*·\s*([^\]]+)\]/);
      const autonomyMatch = displayUserText.match(
        /^\[Self-Directed Autonomous Execution\s*·\s*([^\]]+)\]/,
      );
      const scheduleMatch = displayUserText.match(/^\[Scheduled Task\s*·\s*([^\]]+)\]/);
      const steerMatch = displayUserText.match(
        /^\[(?:实时插话纠偏|并行实时沟通)\s*·\s*[^\]]+\][\s\S]*?(?:用户最新实时调整指令|用户实时插话)：([\s\S]*?)(?:\n\n请|$)/,
      );
      if (proactiveMatch) {
        const reason = proactiveMatch[1].trim();
        displayUserText = reason.startsWith('world_delta:')
          ? `⚡ 环境变化主动感知 (${reason.replace(/^world_delta:/, '').slice(0, 48)})`
          : reason.includes('manual')
            ? '⚡ 手动触发主动巡检'
            : '⚡ 后台定时主动巡检';
      } else if (autonomyMatch) {
        displayUserText = `✦ 自主推进待办：${autonomyMatch[1].trim()}`;
      } else if (scheduleMatch) {
        displayUserText = `⏰ 定时任务：${scheduleMatch[1].trim()}`;
      } else if (steerMatch) {
        displayUserText = `⚡ ${steerMatch[1].trim()}`;
      }
      const attrDccRefs = Array.isArray(msg.context?.attrs?.dcc_refs)
        ? (msg.context!.attrs!.dcc_refs as unknown[]).map((x) => String(x)).filter(Boolean)
        : [];
      const attrFeedRefs = Array.isArray(msg.context?.attrs?.feed_refs)
        ? (msg.context!.attrs!.feed_refs as AttachedFeedRef[])
        : [];
      const attrSkillChips = Array.isArray(msg.context?.attrs?.skill_chips)
        ? (msg.context!.attrs!.skill_chips as unknown[]).map((x) => String(x)).filter(Boolean)
        : [];
      const rawModality = msg.context?.attrs?.input_modality;
      const hydratedModality: InputModality | undefined =
        rawModality === 'voice_dictation' ||
        rawModality === 'voice_live_call' ||
        rawModality === 'text'
          ? rawModality
          : msg.context?.kind === 'voice'
            ? 'voice_dictation'
            : undefined;
      const cached = resolvedRunId && msg.session_id && traceMap[resolvedRunId]?.sessionId === msg.session_id
        ? traceMap[resolvedRunId] : undefined;
      const newTurn: ChatTurn = {
        id: msg.id,
        runId: resolvedRunId,
        seq: msg.seq,
        agentId,
        source: msg.context?.origin_source || msg.context?.app,
        inputModality: hydratedModality,
        userText: displayUserText,
        rawUserText: true,
        inputOwner: msg.session_id ? {
          sessionId: msg.session_id, agentId, connection: cuemeshClient.getConnectionRevision(),
        } : undefined,
        fileRefs: restoredFiles(msg.context?.attrs),
        imageRefs: [],
        referenceImageIds: sessionImageIds(msg.context?.attrs),
        userPictures: chatPictures(msg.images),
        feedRefs: attrFeedRefs.length > 0 ? attrFeedRefs : parsed.feedRefs,
        dccRefs: attrDccRefs.length > 0 ? attrDccRefs : parsed.dccRefs,
        skillChips: attrSkillChips,
        ...(msg.context?.attrs?.scoped_skill_selection === true && { requiresSkillReselection: true }),
        agentRequestId: msg.session_id && cached?.sessionId === msg.session_id ? cached.agentRequestId : undefined,
        modelUsed: cached?.modelUsed,
        effortUsed: cached?.effortUsed,
        ...(cached?.errorText ? { errorText: storedTurnFailure(cached.errorText) } : {}),
        ...(cached?.runStatus ? { runStatus: cached.runStatus } : {}),
        ...(typeof cached?.failedAtMs === 'number' && Number.isFinite(cached.failedAtMs) && cached.failedAtMs > 0
          ? { failedAtMs: cached.failedAtMs }
          : {}),
        thoughtText: '',
        thoughtDurationSec: cached?.thoughtDurationSec || '0.0',
        steps: cached?.steps || [],
        steeredNotes: [],
        replyMarkdown: '',
        streaming: false,
        timestamp: formatClock(msg.created_at),
      };
      const idx = turns.length;
      recordPrompt(newTurn);
      turns.push(newTurn);
      if (resolvedRunId) {
        turnIdxByRunId.set(resolvedRunId, idx);
      }
      fallbackUnpairedIdx = idx;
    } else if (msg.role === 'assistant') {
      const cached = resolvedRunId && msg.session_id && traceMap[resolvedRunId]?.sessionId === msg.session_id
        ? traceMap[resolvedRunId] : undefined;
      const fallback = fallbackUnpairedIdx === null ? undefined : turns[fallbackUnpairedIdx];
      const targetIdx = resolvedRunId
        ? turnIdxByRunId.get(resolvedRunId) ?? (fallback?.runId ? null : fallbackUnpairedIdx)
        : fallbackUnpairedIdx;

      const reply = {
        id: msg.id, seq: msg.seq, content: msg.content, pictures: assistantPictures(msg),
      };
      if (targetIdx === null || targetIdx === undefined || !turns[targetIdx]) {
        if (resolvedRunId) turnIdxByRunId.set(resolvedRunId, turns.length);
        turns.push({
          id: msg.id,
          runId: resolvedRunId,
          seq: msg.seq,
          agentId,
          userText: '',
          fileRefs: [],
          imageRefs: [],
          dccRefs: [],
          skillChips: [],
          agentRequestId: msg.session_id && cached?.sessionId === msg.session_id ? cached.agentRequestId : undefined,
          modelUsed: cached?.modelUsed,
          effortUsed: cached?.effortUsed,
          ...(cached?.errorText ? { errorText: storedTurnFailure(cached.errorText) } : {}),
          ...(cached?.runStatus ? { runStatus: cached.runStatus } : {}),
          ...(typeof cached?.failedAtMs === 'number' && Number.isFinite(cached.failedAtMs) && cached.failedAtMs > 0
            ? { failedAtMs: cached.failedAtMs }
            : {}),
          thoughtText: '',
          thoughtDurationSec: cached?.thoughtDurationSec || '0.0',
          steps: cached?.steps || [],
          steeredNotes: [],
          replyMarkdown: '',
          streaming: false,
          timestamp: formatClock(msg.created_at),
        });
        appendReply(turns[turns.length - 1], reply);
      } else {
        const matchedTurn = turns[targetIdx];
        appendReply(matchedTurn, reply);
        if (!matchedTurn.runId && resolvedRunId) {
          turnIdxByRunId.set(resolvedRunId, targetIdx);
          matchedTurn.runId = resolvedRunId;
        }
        if (cached) {
          if (matchedTurn.thoughtDurationSec === '0.0' && cached.thoughtDurationSec) {
            matchedTurn.thoughtDurationSec = cached.thoughtDurationSec;
          }
          if (matchedTurn.steps.length === 0 && cached.steps.length > 0) {
            matchedTurn.steps = cached.steps;
          }
          if (msg.session_id && cached.sessionId === msg.session_id) matchedTurn.agentRequestId = cached.agentRequestId;
          matchedTurn.modelUsed = matchedTurn.modelUsed || cached.modelUsed;
          matchedTurn.effortUsed = matchedTurn.effortUsed || cached.effortUsed;
          if (!matchedTurn.errorText && cached.errorText) {
            matchedTurn.errorText = storedTurnFailure(cached.errorText);
          }
          if (
            matchedTurn.failedAtMs === undefined &&
            typeof cached.failedAtMs === 'number' &&
            Number.isFinite(cached.failedAtMs) &&
            cached.failedAtMs > 0
          ) {
            matchedTurn.failedAtMs = cached.failedAtMs;
          }
        }
      }
    }
  }
  return turns;
}

function deriveSessionTitle(raw: CueMeshRawSession, turns: ChatTurn[], fallbackTitle: string): string {
  if (raw.title && raw.title.trim()) {
    const cleanRaw = stripLeadingMetadataBlocks(raw.title).trim();
    if (cleanRaw) return cleanRaw.length > 38 ? `${cleanRaw.slice(0, 38)}…` : cleanRaw;
  }
  const firstUser = turns.find((t) => t.userText.trim().length > 0)?.userText.trim();
  if (firstUser) {
    const stripped = stripLeadingMetadataBlocks(firstUser).replace(/^\[[^\]]+\]\s*/, '').trim();
    if (stripped) {
      return stripped.length > 38 ? `${stripped.slice(0, 38)}…` : stripped;
    }
  }
  return `${fallbackTitle} · ${raw.id.slice(-6)}`;
}

export function resolveAgentDisplayName(state: {
  runtimeConfig?: StudioRuntimeConfig | null;
  personalMemory?: PersonalMemoryOverview | null;
  cuemeshAgents?: CueMeshAgentProfile[];
  leadAgentId?: string;
}, agentId?: string): string {
  const leadId = state.leadAgentId || 'voxy-lead';
  const id = agentId || leadId;
  const catalog = state.cuemeshAgents?.find(agent => agent.id === id);
  if (id !== leadId) return catalog?.name?.trim() || id;
  for (const value of [state.runtimeConfig?.agentName, state.personalMemory?.identity_name, catalog?.name]) {
    const name = buddyName(value);
    if (name !== BUDDY_NAME) return name;
  }
  return BUDDY_NAME;
}

const activeRunControllers = new Map<string, AbortController>();
const pendingStops = new Set<string>();
const activeRetries = new Set<string>();
// A rapid double-click before the first retry reaches its policy refresh must
// not queue two identical sends for the same failed turn.
const startingRetries = new Set<string>();
// The composer can show Stop before CueMesh assigns a run ID. Keep each
// request separate, including two personal turns started in the same tick.
let nextLocalTurn = 0;
type PendingTurn = {
  threadId: string;
  sessionId: string;
  submitted: boolean;
  stopped: boolean;
};
const admitting = new Map<string, PendingTurn>();

/** Recover only an unaccepted submission, without overwriting a subsequent edit. */
function recoverRejectedInput(
  current: WorkbenchState,
  submitted: WorkbenchState,
  owner: WorkbenchThread,
  revision: number,
): Partial<WorkbenchState> {
  const id = owner.id;
  if (!current.threads.some(thread => thread.id === id && thread.agentId === owner.agentId &&
      thread.cuemeshSessionId === owner.cuemeshSessionId) || (current.composerRevision[id] ?? 0) !== revision) return {};
  const text = submitted.composerText;
  const stored = current.draftsByThreadId[id];
  if (stored && stored !== text) return {};
  const draftsByThreadId = text ? { ...current.draftsByThreadId, [id]: text } : current.draftsByThreadId;
  if (current.activeThreadId !== id) {
    if (current.attachmentDrafts[id]) return {};
    if (!hasDraftInputs(submitted)) return { draftsByThreadId };
    return {
      draftsByThreadId,
      attachmentDrafts: {
        ...current.attachmentDrafts,
        [id]: {
          owner: inputOwner(owner), references: composerReferences(submitted),
          files: submitted.pendingFiles, images: submitted.pendingImages,
        },
      },
    };
  }
  if (current.composerText || hasDraftInputs(current)) return {};
  return {
    draftsByThreadId,
    composerText: text,
    composerVoiceMeta: submitted.composerVoiceMeta,
    ...composerReferences(submitted),
    pendingFiles: submitted.pendingFiles,
    pendingImages: submitted.pendingImages,
  };
}

async function uploadImage(image: AttachedImageRef, sessionId: string, connection: number): Promise<AttachedImageRef> {
  if (image.uploadedSessionId === sessionId && image.uploadedConnection === connection &&
      sessionImageIds({ desktop_image_ids: [image.uploadedImageId] }).length) return image;
  if (image.base64Data) {
    try {
      const result = await cuemeshClient.uploadSessionImage({
        sessionId, name: attachmentName(image.name), mimeType: image.mimeType, base64Data: image.base64Data,
      });
      const uploadedImageId = sessionImageIds({ desktop_image_ids: [result?.id] })[0];
      if (uploadedImageId && connection === cuemeshClient.getConnectionRevision()) return {
        ...image, uploadedImageId, uploadedSessionId: sessionId, uploadedConnection: connection, uploadState: 'ready',
      };
    } catch {
      // Never include transport errors or private paths in an attachment card.
    }
  }
  return { ...image, uploadState: 'failed' };
}

function withdrawTurn(threadId: string, turnId: string) {
  useWorkbenchStore.setState(state => ({
    threads: state.threads.map(thread => thread.id !== threadId ? thread :
      updateThreadTurns(thread, thread.turns.map(turn => turn.id === turnId
        ? { ...turn, streaming: false } : turn))),
  }));
  settleOraPhase();
}

const readError = Symbol('watcher read error');
type ProjectedTurn = ChatTurn & { [readError]?: boolean };
const hasReadError = (turn: ProjectedTurn) => Boolean(turn[readError]);
// A delayed lanes snapshot must not reattach an already stopped/settled watcher.
const retiredPersonalRuns = new Set<string>();
function isSuppressed(runId: string) {
  return pendingStops.has(runId) || retiredPersonalRuns.has(runId);
}

function retirePersonalRun(runId: string) {
  retiredPersonalRuns.add(runId);
  if (retiredPersonalRuns.size > 256) retiredPersonalRuns.delete(retiredPersonalRuns.values().next().value!);
}

// The pet window also displays the last ORAV phase when its avatar is idle.
// Publish the transition once, including when an aborted watcher no longer owns it.
function settleOraPhase() {
  const state = useWorkbenchStore.getState();
  if (activeRunControllers.size || state.oraPhase === 'idle' ||
      state.threads.some(thread => thread.turns.some(turn => turn.streaming && !turn.runId))) return;
  useWorkbenchStore.setState({ oraPhase: 'idle' });
  void emitBuddyEvent({ type: 'orav', phase: 'idle' });
}

// Cancel and preempt share the same immediate, run-scoped local cleanup.
// An aborted watcher returns a synthetic cancellation, never a server receipt.
function suspendRun(runId: string, sessionId: string) {
  pendingStops.add(runId);
  bumpApprovalSessionEpoch(sessionId);
  const controller = activeRunControllers.get(runId);
  activeRunControllers.delete(runId);
  controller?.abort();
  useWorkbenchStore.setState(s => ({
    activeLanes: s.activeLanes.filter(lane => lane.run_id !== runId),
    runActivity: new Map([...s.runActivity].filter(([key]) => key !== runId)),
    lastResult: s.lastResult?.runId === runId ? undefined : s.lastResult,
    pendingApprovalsBySession: clearApprovalsForRun(s.pendingApprovalsBySession, sessionId, runId),
    threads: s.threads.map(thread => thread.cuemeshSessionId !== sessionId ? thread :
      updateThreadTurns(thread, thread.turns.map(turn => turn.runId === runId
        ? { ...turn, interrupted: true, reconnecting: false, streaming: false, steps: settledSteps(turn.steps, 'cancelled') } : turn))),
  }));
  settleOraPhase();
}

async function confirmPersonalStop(runId: string) {
  // A successful POST only acknowledges the request. If confirmation is
  // unavailable, let the next authoritative poll reattach a still-live lane.
  const run = await cuemeshClient.getRun(runId).catch(() => null);
  if (run?.id === runId && run.session_id === 'personal_voxy-lead' &&
      ['completed', 'failed', 'cancelled'].includes(run.status)) {
    retirePersonalRun(runId);
  }
}

// All local, steered, remote, and scheduled runs share one owner and cleanup path.
// The live projection is deliberately separate from persisted steps and messages.
async function watchWorkbenchRun(
  params: Omit<Parameters<typeof cuemeshClient.watchSessionRun>[0], 'signal' | 'onActivity'>,
) {
  const { runId, sessionId } = params;
  activeRunControllers.get(runId)?.abort();
  const projectRevision = cuemeshClient.getConnectionRevision();
  const projectCreation = projectCreationObserver(useWorkbenchStore.getState(), projectRevision, sessionId, runId);
  const controller = new AbortController();
  activeRunControllers.set(runId, controller);
  const ownsRun = () => activeRunControllers.get(runId) === controller;
  const finish = (status: string) => {
    if (!ownsRun() || controller.signal.aborted) return;
    bumpApprovalSessionEpoch(sessionId);
    if (sessionId === 'personal_voxy-lead' && ['completed', 'failed', 'cancelled'].includes(status)) {
      retirePersonalRun(runId);
    }
    if (status !== 'completed' && status !== 'failed') return;
    const store = useWorkbenchStore.getState();
    const active = store.threads.find((thread) => thread.id === store.activeThreadId);
    if (active?.cuemeshSessionId !== sessionId || active.turns.at(-1)?.runId !== runId) return;
    const state = status === 'completed' ? 'success' : 'failed';
    const lastResult = { sessionId, runId, state } as const;
    useWorkbenchStore.setState({ lastResult });
    setTimeout(() => {
      if (useWorkbenchStore.getState().lastResult === lastResult) {
        useWorkbenchStore.setState({ lastResult: undefined });
      }
    }, state === 'success' ? 2400 : 5000);
  };
  const ownedBuddyToolIds = new Map<string, { sessionKey: string; dccApp: string | null }>();
  const clearOwnedBuddyDispatches = (outcome: 'done' | 'failed' | 'cancelled') => {
    if (ownedBuddyToolIds.size === 0) return;
    const keysToDrop = Array.from(ownedBuddyToolIds.keys());
    for (const [toolId, info] of ownedBuddyToolIds.entries()) {
      emitBuddyToolEnd(info.sessionKey, outcome, undefined, info.dccApp);
      ownedBuddyToolIds.delete(toolId);
    }
    useWorkbenchStore.setState((current) => {
      const next = { ...current.activeBuddyDispatches };
      let changed = false;
      for (const toolId of keysToDrop) {
        if (next[toolId] && next[toolId].status === 'running') {
          delete next[toolId];
          changed = true;
        }
      }
      return changed ? { activeBuddyDispatches: next } : current;
    });
  };
  const syncBuddyFromEvents = (events: readonly CueMeshPromptEvent[]) => {
    for (const ev of events) {
      const raw = (ev.data || {}) as Record<string, unknown>;
      const toolId = typeof raw.tool_id === 'string' && raw.tool_id.trim() ? raw.tool_id.trim() : '';
      if (!toolId) continue;
      if (ev.event_type === 'prompt.tool.started' || ev.event_type === 'prompt.tool.updated') {
        const descriptor = classifyBuddyToolDispatch({
          tool_id: toolId,
          tool_name: typeof raw.tool_name === 'string' ? raw.tool_name : undefined,
          title: typeof raw.title === 'string' ? raw.title : undefined,
          tool_transport: typeof raw.tool_transport === 'string' ? raw.tool_transport : undefined,
          kind: typeof raw.kind === 'string' ? raw.kind : undefined,
          status: typeof raw.status === 'string' ? raw.status : undefined,
          dcc_app: typeof raw.dcc_app === 'string' ? raw.dcc_app : undefined,
        });
        if (!descriptor) continue;
        const progressVal = typeof raw.progress === 'number' && Number.isFinite(raw.progress)
          ? Math.max(0, Math.min(1, raw.progress))
          : undefined;
        const focusXVal = typeof raw.focus_x === 'number' && Number.isFinite(raw.focus_x)
          ? Math.max(0.08, Math.min(0.92, raw.focus_x))
          : undefined;
        const focusYVal = typeof raw.focus_y === 'number' && Number.isFinite(raw.focus_y)
          ? Math.max(0.12, Math.min(0.88, raw.focus_y))
          : undefined;
        const lookAtXVal = typeof raw.look_at_x === 'number' && Number.isFinite(raw.look_at_x)
          ? Math.max(0.05, Math.min(0.95, raw.look_at_x))
          : undefined;
        const lookAtYVal = typeof raw.look_at_y === 'number' && Number.isFinite(raw.look_at_y)
          ? Math.max(0.05, Math.min(0.95, raw.look_at_y))
          : undefined;
        const impressionVal = typeof raw.impression === 'string' && raw.impression.trim() ? raw.impression.trim() : undefined;
        const modifierVal = typeof raw.modifier === 'string' && raw.modifier.trim() ? raw.modifier.trim() : undefined;
        const subdLevelVal = typeof raw.subd_level === 'number' && Number.isFinite(raw.subd_level) ? raw.subd_level : undefined;
        const wireframeVal = typeof raw.wireframe === 'boolean' ? raw.wireframe : undefined;
        const clickRayVal = typeof raw.click_ray === 'boolean' ? raw.click_ray : undefined;
        const sessionKey = `desktop:${sessionId}:${toolId}`;
        ownedBuddyToolIds.set(toolId, { sessionKey, dccApp: descriptor.dccApp });
        emitBuddyToolStart(sessionKey, descriptor, `desktop:${sessionId}`, progressVal);
        const now = Date.now();
        useWorkbenchStore.setState((current) => {
          const prev = current.activeBuddyDispatches[toolId];
          return {
            activeBuddyDispatches: {
              ...current.activeBuddyDispatches,
              [toolId]: {
                sessionId,
                toolId,
                toolName: typeof raw.tool_name === 'string' ? raw.tool_name : descriptor.label,
                toolKind: descriptor.toolKind,
                role: descriptor.role,
                dccApp: descriptor.dccApp,
                skin: descriptor.skin,
                gesture: descriptor.gesture,
                label: descriptor.label,
                status: 'running',
                progress: progressVal ?? prev?.progress,
                focusX: focusXVal ?? prev?.focusX,
                focusY: focusYVal ?? prev?.focusY,
                lookAtX: lookAtXVal ?? prev?.lookAtX,
                lookAtY: lookAtYVal ?? prev?.lookAtY,
                impression: impressionVal ?? prev?.impression,
                modifier: modifierVal ?? prev?.modifier,
                subdLevel: subdLevelVal ?? prev?.subdLevel,
                wireframe: wireframeVal ?? prev?.wireframe,
                clickRay: clickRayVal ?? prev?.clickRay,
                startedAt: prev?.startedAt ?? now,
                updatedAt: now,
              },
            },
          };
        });
      } else if (
        ev.event_type === 'prompt.tool.completed' ||
        ev.event_type === 'prompt.tool.failed' ||
        ev.event_type === 'prompt.tool.cancelled'
      ) {
        const info = ownedBuddyToolIds.get(toolId);
        if (!info) continue;
        ownedBuddyToolIds.delete(toolId);
        const cancelled = ev.event_type === 'prompt.tool.cancelled';
        // A tool failure is an intermediate event. The run-level receipt is
        // the source of truth for whether the user-facing task failed.
        const outcome: 'done' | 'failed' | 'cancelled' = cancelled ? 'cancelled' : 'done';
        const detail = typeof raw.title === 'string' ? raw.title : undefined;
        emitBuddyToolEnd(info.sessionKey, outcome, detail, info.dccApp);
        if (cancelled) {
          useWorkbenchStore.setState((current) => {
            if (!current.activeBuddyDispatches[toolId]) return current;
            const next = { ...current.activeBuddyDispatches };
            delete next[toolId];
            return { activeBuddyDispatches: next };
          });
        } else {
          const settledAt = Date.now();
          useWorkbenchStore.setState((current) => {
            const existing = current.activeBuddyDispatches[toolId];
            if (!existing) return current;
            return {
              activeBuddyDispatches: {
                ...current.activeBuddyDispatches,
                [toolId]: {
                  ...existing,
                  label: detail || existing.label,
                  status: 'done',
                  progress: 1,
                  updatedAt: settledAt,
                },
              },
            };
          });
          setTimeout(() => {
            useWorkbenchStore.setState((current) => {
              const curr = current.activeBuddyDispatches[toolId];
              if (!curr || curr.updatedAt !== settledAt) return current;
              const next = { ...current.activeBuddyDispatches };
              delete next[toolId];
              return { activeBuddyDispatches: next };
            });
          }, 2400);
        }
      }
    }
  };
  try {
    const result = await cuemeshClient.watchSessionRun({
      ...params,
      onReconnecting: reconnecting => {
        if (!ownsRun() || controller.signal.aborted) return;
        useWorkbenchStore.setState(state => ({
          threads: state.threads.map(thread => thread.cuemeshSessionId !== sessionId ? thread : {
            ...thread, turns: thread.turns.map(turn => turn.runId === runId ? { ...turn, reconnecting } : turn),
          }),
        }));
      },
      onEvents: (events, cursor, snapshots) => {
        if (ownsRun() && !controller.signal.aborted) {
          const owner = useWorkbenchStore.getState().threads.find(thread => thread.cuemeshSessionId === sessionId);
          const source = owner?.turns.find(turn => turn.runId === runId)?.replySource;
          const accepted = currentReplyEvents(events.filter(event => belongsToRun(event, runId, sessionId)), source);
          if (!accepted.length) return;
          let attempt = source?.attempt;
          let start = 0;
          for (const [index, event] of accepted.entries()) {
            const next = event.data.attempt ?? attempt;
            if (event.event_type === 'prompt.started' || (attempt != null && next > attempt)) {
              start = index;
              clearOwnedBuddyDispatches('cancelled');
              useWorkbenchStore.setState(state => ({
                pendingApprovalsBySession: clearApprovalsForRun(state.pendingApprovalsBySession, sessionId, runId),
              }));
            }
            attempt = next;
          }
          const current = start ? accepted.slice(start) : accepted;
          projectCreation?.events(current);
          syncBuddyFromEvents(current);
          params.onEvents(current, cursor, snapshots);
        }
      },
      signal: controller.signal,
      onActivity: (state) => {
        if (!ownsRun() || controller.signal.aborted) return;
        useWorkbenchStore.setState((current) => {
          const runActivity = new Map(current.runActivity);
          // An explicit idle while draining terminal pages suppresses the optimistic
          // thinking fallback. Remove the entry only when the watcher relinquishes it.
          runActivity.set(runId, { sessionId, state });
          return { runActivity };
        });
      },
    });
    if (!ownsRun() || controller.signal.aborted) return;
    if (projectCreation?.finish(result, useWorkbenchStore.getState(), cuemeshClient.getConnectionRevision())) {
      notifyProjectRegistryChanged(projectRevision);
    }
    finish(result.status);
    return result;
  } catch (error) {
    if (!ownsRun() || controller.signal.aborted) return;
    // A failed read ends the local projection, not necessarily the server run.
    bumpApprovalSessionEpoch(sessionId);
    useWorkbenchStore.setState((state) => ({
      pendingApprovalsBySession: clearApprovalsForRun(state.pendingApprovalsBySession, sessionId, runId),
      threads: state.threads.map((thread) => thread.cuemeshSessionId !== sessionId ? thread
        : updateThreadTurns(thread, thread.turns.map((turn) => turn.runId !== runId ? turn : {
          ...turn, [readError]: true, streaming: false, reconnecting: false,
          errorText: storedTurnFailure(error instanceof Error ? error.message : error, 'Run status unavailable'),
        }))),
    }));
    throw error;
  } finally {
    clearOwnedBuddyDispatches(controller.signal.aborted ? 'cancelled' : 'done');
    if (ownsRun()) {
      activeRunControllers.delete(runId);
      useWorkbenchStore.setState(current => {
        if (!current.runActivity.has(runId)) return current;
        const runActivity = new Map(current.runActivity);
        runActivity.delete(runId);
        return { runActivity };
      });
      settleOraPhase();
    }
  }
}

const inflightDraftMaterializations = new Map<string, Promise<string | null>>();
const pendingDraftSubmissions = new Set<string>();
const sessionFreshDividers = new Map<string, ChatTurn[]>();
let recentThreadVisitOrder: string[] = [];
const sessionPrefetcher = new ThreadPrefetchManager(async (sessionId, signal) => {
  const connection = cuemeshClient.getConnectionRevision();
  const hist = await cuemeshClient.getSessionMessages(sessionId, signal).catch(() => null);
  return signal.aborted || !hist ? null : { connection, hist };
});

function mergeFreshDividers(sessionId: string, turns: ChatTurn[]): ChatTurn[] {
  const dividers = sessionFreshDividers.get(sessionId);
  if (!dividers || dividers.length === 0) return turns;
  const existingIds = new Set(turns.map((t) => t.id));
  const missing = dividers.filter((d) => !existingIds.has(d.id));
  return missing.length > 0 ? [...turns, ...missing] : turns;
}

export interface WorkbenchState {
  // Navigation & layout
  railView: RailViewId;
  navHistory: NavHistoryEntry[];
  navHistoryIndex: number;
  sidebarCollapsed: boolean;
  rightPaneCollapsed: boolean;

  // Local companion appearance never changes the agent's protocol role.
  skin: VoxySkin;
  theme: 'dark' | 'light';
  themePreference: ThemePreference;
  brightness: number;
  chatSkin: ChatSkinId;
  // Workspace Interaction Mode (`muse` default | `grok-bots` | `studio`) & Mode-Specific Sidebar State
  workspaceMode: WorkspaceModeId;
  layoutOverrides: WorkspaceLayoutOverrides;
  pinnedBotIds: string[];
  hiddenBotIds: string[];
  botSections: BotSectionGroup[];
  spacesArtifacts: MagpieArtifactSummary[];
  spacesLoading: boolean;
  goalsPanelOpen: boolean;

  // Appearance & Personalization
  chatFont: ChatFontPreset;
  chatTextSize: ChatTextSize;
  reasoningDisplayMode: ReasoningDisplayMode;
  reasoningDisplayModeExplicit: boolean;
  locale: UiLocale;
  oraPhase: OraPhase;
  runActivity: ReadonlyMap<string, { sessionId: string; state: PersonaState }>;
  lastResult?: { sessionId: string; runId: string; state: 'success' | 'failed' };
  petWindowOpen: boolean;

  // Voice & TTS
  voiceEngine: VoiceEngineId;
  openAiApiKey: string;
  autoSpeakReplies: boolean;
  voiceListening: boolean;

  // Real CueMesh Multi-Agent Hierarchy & Runtimes
  cuemeshOnline: boolean;
  liveRosterRevision?: number;
  cuemeshError: string | null;
  cuemeshAgents: CueMeshAgentProfile[];
  cuemeshRuntimes: CueMeshRuntimeEntry[];
  assistantInventory?: AssistantInventory;
  preferredAssistantId?: string;
  cuemeshRuntimeDiscovery: RuntimeDiscoveryEntry[];
  cuemeshRuntimeDiscoveryPending: boolean;
  leadAgentId: string;
  activeAgentId: string;
  modelCatalog: SessionModelCatalog;
  modelChanges: ModelChange[];
  pendingModelWrite: string | null;
  pendingDestinationModel?: PendingModel;
  runtimeChangePending: boolean;
  modelCatalogRequestId: number;
  permissionMode: 'auto' | 'approval';
  implicitPermissionMode: boolean;
  persistentMode: boolean;
  composerStatusOpen: boolean;
  runCapabilities: CueMeshRunCapabilities;

  // Specialist Agent Creator & IM Bot Bindings (Feishu / DingTalk / WeCom)
  specialistModalOpen: boolean;
  botDrawerAgentId: string | null;
  botBindings: BotChannelBinding[];
  cuemeshBots: CueMeshBotJob[];

  // Real Ecosystem, Plugins, Skills, DCC Instances
  ecosystem: EcosystemStatus | null;
  detectedAgents: DetectedAgent[];
  plugins: StudioPluginEntry[];
  remoteRegistryPlugins: RemoteMcpRegistryEntry[];
  activePluginDetailId: string | null;
  skills: SkillStub[];
  hydratedSkills: Record<string, HydratedSkill>;
  instances: BuddyInstance[];
  runningDccWindows: RunningDccWindow[];
  activeBoundDccId: string | null;
  activeDccBinding?: DccInstanceBinding;

  // Real CueMesh Sessions & Streaming Turns (ZERO mock seed threads!)
  threads: WorkbenchThread[];
  activeThreadId: string | null;
  /** A blank New Chat can already have a server ID before the first send. */
  newChatThreadId: string | null;
  sidebarQuery: string;
  pendingApprovalsBySession: Record<string, CueMeshPendingApproval[]>;
  resolvingApprovalIds: Record<string, boolean>;

  // Composer State & Real File/Context Pickers
  composerText: string;
  composerVoiceMeta: ComposerVoiceMeta | null;
  composerFocusSeq: number;
  composerFocusConsumedSeq: number;
  draftsByThreadId: Record<string, string>;
  voiceDraftsByThreadId: Record<string, ComposerVoiceMeta>;
  // Images resolved asynchronously by a turn action (e.g. generated-image handoff)
  // are staged against their originating thread/revision and only committed to
  // the active composer when that draft is still current. This prevents a slow
  // resolution from polluting a different thread's draft after a switch.
  //
  // `composerRevision` records USER EDITS ONLY (advanced by setComposerText).
  // Applying a staged handoff is not a user edit and MUST NOT advance it,
  // otherwise a second pending handoff staged against the same revision is
  // mistaken for a stale draft and silently dropped. Handoff application and
  // user-edit invalidation are therefore tracked separately.
  stagedImageHandoffs: Array<{ threadId: string; revision: number; image: AttachedImageRef; prompt: string }>;
  composerRevision: Record<string, number>;
  /** Changes when a draft is switched, submitted or queued, independently of typing. */
  draftGeneration: number;
  quotedSelection: string | null;
  pendingFiles: AttachedFileRef[];
  pendingImages: AttachedImageRef[];
  attachmentDrafts: Record<string, {
    owner?: ChatInputOwner;
    files: AttachedFileRef[];
    images: AttachedImageRef[];
    references: ComposerReferences;
  }>;
  pendingFeedRefs: AttachedFeedRef[];
  pendingThreadRefs: AttachedThreadRef[];
  pendingDccRefs: string[];
  pendingDccBindings: Record<string, DccInstanceBinding>;
  pendingSkillIds: string[];
  pendingScopedSkills: ScopedSkill[];
  queuedPrompts: QueuedPrompt[];
  filePickerOpen: boolean;
  workspaceFiles: WorkspaceFileItem[];
  loadedFiles: Record<string, LoadedWorkspaceFile>;
  gitDiff: WorkspaceGitDiff;

  // Right Multi-Tab Pane (Real Diff, Real Code, Built-in Native Browser, Live DCC Stage, Render Slides)
  rightTabs: RightTab[];
  activeRightTabId: string;
  /** Distinguish the preselected starter tab from an explicit Changes request. */
  diffTabRequested: boolean;
  autoFollowDccViewport: boolean;
  browserAddressInput: string;
  lightboxImageUrl: string | null;

  // Agent DCC + Version Affinity (Auto Software-Agnostic vs Pinned App+Version)
  agentAffinities: Record<string, AgentDccAffinity>;

  // Live DCC Scene Outliner & Deep-Links (dcc://<app>/select/<target>)
  sceneOutlinerDcc: string;
  sceneOutlinerObjects: DccSceneObjectItem[];
  sceneOutlinerRequestId: number;
  sceneOutlinerLoading: boolean;
  activeSelectedSceneUri: string | null;
  selectingSceneUri: string | null;

  // Official DCC-MCP Provisioning & Setup Drawer
  dccSetupTargetId: string | null;
  dccSetupStatuses: Record<string, DccSetupStatus>;
  dccSetupLoading: boolean;
  dccSetupInstalling: boolean;
  dccSetupLastResult: DccAdapterInstallResult | null;

  // Real Persistent Cron / Interval Automations
  automations: StudioAutomationJob[];

  // Gemini-style Top Festival / Milestone Banner & Custom Quick Prompts
  topBannerCustomText: string;
  topBannerVisible: boolean;
  customQuickPrompts: QuickPromptPhrase[];
  pluginsCategoryFilter: string;
  customizeSection: 'plugins' | 'skills' | 'mcp' | 'runtimes';
  needsYouCount: number;
  runtimeConfig: StudioRuntimeConfig | null;

  // Personal Agent Infinite Timeline, Shared Memory & Prompt-Curated Feed
  personalHasMore: boolean;
  personalHistoryLoading: boolean;
  personalEarliestSeq: number | null;
  personalTotalMessages: number;
  personalEpisodes: PersonalEpisodeSummary[];
  personalMemoryGauge: PersonalMemoryGauge | null;
  personalMemory: PersonalMemoryOverview | null;
  externalMemories: ExternalAgentMemoryItem[];
  feedItems: FeedCuratedItem[];
  feedPreferences: FeedPreferences;
  feedFetchedAt: string | null;
  feedLoading: boolean;
  feedFromCache: boolean;
  feedInheritedFromLegacy: boolean;
  feedFreshCount: number;
  feedRevision: number;
  feedError: string | null;
  feedUnavailable: boolean;
  feedDispatching: boolean;
  feedLastDispatchReport: FeedDispatchReport | null;

  // Personal Agent Floating Profile Card & Unified Audit Trace Logs
  agentProfileOpen: boolean;
  agentProfileTab: 'activity' | 'backend' | 'identity' | 'logs';
  activeLanes: ActivePersonalLane[];
  traceLogs: TraceLogEntry[];
  traceLogFile: string;
  traceLogCategory: string;

  // Active explicit MCP/CUA buddy dispatches (dispatch-only; cleared on idle/cancel)
  activeBuddyDispatches: Record<string, ActiveBuddyDispatch>;

  // Toast & P0 Gate Telemetry
  toastMessage: string | null;
  lastCaptureAckMs: number | null;
  snapshotGates: SnapshotGateCheck[];

  // Actions
  setRailView: (view: RailViewId) => void;
  navigateBack: () => Promise<void>;
  navigateForward: () => Promise<void>;
  setWorkspaceMode: (mode: WorkspaceModeId, options?: { applyDefaults?: boolean }) => void;
  updateLayoutOverride: (patch: WorkspaceLayoutOverrides) => void;
  resetLayoutOverrides: () => void;
  refreshSpacesArtifacts: () => Promise<void>;
  setGoalsPanelOpen: (open: boolean) => void;
  togglePinBot: (agentId: string) => void;
  toggleHideBot: (agentId: string) => void;
  createBotSection: (name: string, initialBotId?: string) => void;
  moveBotToSection: (agentId: string, sectionId: string | null) => void;
  toggleBotSectionCollapsed: (sectionId: string) => void;
  deleteBotSection: (sectionId: string) => void;
  updateAgentProfileDetails: (
    agentId: string,
    profile: { name: string; avatar: string; description: string; instructions: string },
  ) => Promise<void>;
  toggleSidebar: () => void;
  toggleRightPane: () => void;
  setSidebarCollapsed: (collapsed: boolean) => void;
  setRightPaneCollapsed: (collapsed: boolean) => void;
  setSkin: (skin: VoxySkin) => void;
  setTheme: (theme: 'dark' | 'light') => void;
  setThemePreference: (preference: ThemePreference) => {
    preference: ThemePreference;
    effectiveTheme: EffectiveTheme;
    source: 'user' | 'system';
    saved: boolean;
  };
  syncSystemTheme: (prefersLight: boolean) => EffectiveTheme;
  getAppearanceState: () => {
    preference: ThemePreference;
    effectiveTheme: EffectiveTheme;
    source: 'user' | 'system';
  };
  setBrightness: (value: number) => void;
  setChatSkin: (chatSkin: ChatSkinId) => void;
  setChatFont: (chatFont: ChatFontPreset) => void;
  setChatTextSize: (chatTextSize: ChatTextSize) => void;
  setReasoningDisplayMode: (mode: ReasoningDisplayMode, options?: { requirePersistence?: boolean }) => void;
  setLocale: (locale: UiLocale) => void;
  setVoiceEngine: (engine: VoiceEngineId) => void;
  setOpenAiApiKey: (key: string) => void;
  setAutoSpeakReplies: (enabled: boolean) => void;
  setVoiceListening: (listening: boolean) => void;
  setPermissionMode: (mode: 'auto' | 'approval' | 'inherit') => void;
  setPersistentMode: (enabled: boolean) => void;
  setComposerStatusOpen: (open: boolean) => void;
  showToast: (msg: string) => void;

  // Multi-Agent & CueMesh Session Actions
  bootstrapEcosystem: () => Promise<void>;
  refreshLiveDccs: () => Promise<void>;
  refreshLiveDccsAndFiles: () => Promise<void>;
  selectAgent: (agentId: string) => Promise<void>;
  setLeadAgent: (agentId: string) => Promise<void>;
  selectRuntime: (runtimeId: PersonalAgentBackend) => Promise<void>;
  reloadActiveModels: (refresh?: boolean) => Promise<void>;
  selectModelOption: (modelValue: string) => Promise<void>;
  selectEffortOption: (effortValue: string) => Promise<void>;
  selectTierOption: (tierValue: 'standard' | 'fast') => Promise<void>;
  createNewThread: (agentId?: string) => Promise<string | null>;
  createProjectThread: (agentId: string, projectDir: string, connectionRevision: number) => Promise<string | null>;
  createRuntimeThread: (agentId: string, connectionRevision: number, current: () => boolean,
    options?: { keepDraft: boolean; model?: PendingModel['model'] }) => Promise<string | null>;
  dispatchCodingTaskFromPersonal: (opts?: {
    prompt?: string;
    title?: string;
    projectDir?: string;
    // When a historical turn is dispatched, keep the current composer draft and
    // its pending attachments untouched. Composer-origin dispatch sends `prompt`
    // and its own attachments and omits this flag.
    preserveDraft?: boolean;
  }) => Promise<string | null>;
  openCodeReviewDiffTab: () => void;
  materializeDraftThread: (draftThreadId?: string, model?: PendingModel['model']) => Promise<string | null>;
  startFreshSession: (threadId?: string) => Promise<void>;
  retryFailedTurn: (turnId: string) => Promise<void>;
  reviewRun: (turnId: string) => Promise<void>;
  dismissPanelSendFailure: (turnId: string) => void;
  selectThread: (threadId: string, options?: { focusComposer?: boolean; pendingModel?: PendingModel['model'] }) => Promise<void>;
  prefetchThread: (threadId: string) => void;
  cancelPrefetchThread: (threadId: string) => void;
  setSidebarQuery: (q: string) => void;
  togglePinThread: (threadId: string) => void;
  renameThread: (threadId: string, title: string) => Promise<void>;
  deleteThread: (threadId: string) => Promise<void>;
  archiveThread: (threadId: string) => Promise<void>;
  forkThread: (threadId: string) => Promise<void>;
  cleanupEmptyThreads: () => Promise<number>;
  attachThreadRef: (sessionId: string, title?: string) => Promise<void>;
  removePendingThreadRef: (sessionId: string) => void;
  refreshSessionApprovals: (sessionId: string) => Promise<void>;
  upsertPendingApproval: (approval: CueMeshPendingApproval) => void;
  removePendingApproval: (sessionId: string, runId: string, approvalId: string) => void;
  resolvePendingApproval: (
    sessionId: string,
    runId: string,
    approvalId: string,
    optionId: string,
  ) => Promise<void>;

  // Specialist Agent Creation & Feishu/DingTalk Bot Actions
  bootstrapPhase: 'starting' | 'syncing' | 'ready';
  overlayOcclusionCount: number;
  pushOverlayOcclusion: () => void;
  popOverlayOcclusion: () => void;
  importModalOpen: boolean;
  draftProjectDir: string;
  draftGitBranch: string;
  draftWorktreePath: string;
  setImportModalOpen: (open: boolean) => void;
  setDraftProjectContext: (patch: {
    projectDir?: string;
    gitBranch?: string;
    worktreePath?: string;
  }) => void;
  updateActiveThreadProject: (patch: {
    projectDir?: string;
    gitBranch?: string;
    worktreePath?: string;
  }) => Promise<void>;
  refreshSessionsList: () => Promise<void>;
  setSpecialistModalOpen: (open: boolean) => void;
  setBotDrawerAgentId: (agentId: string | null) => void;
  createSpecialistAgent: (input: {
    templateId: string;
    name: string;
    avatar: VoxySkin;
    description: string;
    instructions: string;
    model?: string;
    bindPlatform?: ImBotPlatform | 'none';
    botName?: string;
    webhookUrl?: string;
    appId?: string;
    secretSign?: string;
  }) => Promise<CueMeshAgentProfile | null>;
  saveBotBinding: (
    binding: Partial<BotChannelBinding> & { agentId: string; platform: ImBotPlatform; botName: string },
  ) => Promise<boolean>;
  deleteBotBinding: (bindingId: string) => Promise<void>;
  testBotChannelMessage: (bindingId: string, text: string, sender?: string) => Promise<void>;
  delegateToSpecialist: (specialistAgentId: string, promptText: string) => Promise<void>;

  // Composer, File Picker & Streaming Run Actions
  setComposerText: (text: string, voice?: ComposerVoiceMeta) => void;
  setComposerVoiceMeta: (meta: ComposerVoiceMeta | null) => void;
  stageImageHandoff: (entry: { threadId: string; revision: number; image: AttachedImageRef; prompt: string }) => void;
  // Returns how the handoff resolved so callers can report accurately:
  // 'applied' when images/prompt were committed to the active draft,
  // 'staged' when the originating thread is not currently active (it will be
  // applied on switching back), 'discarded' when the draft was edited after
  // staging or nothing was pending for this thread.
  flushStagedImageHandoffs: (threadId: string) => 'applied' | 'staged' | 'discarded';
  setQuotedSelection: (text: string | null) => void;
  setFilePickerOpen: (open: boolean) => void;
  searchFiles: (query: string, signal?: AbortSignal) => Promise<WorkspaceFileItem[]>;
  attachWorkspaceFile: (item: WorkspaceFileItem, signal?: AbortSignal) => Promise<void>;
  attachNativeFileList: (files: FileList | readonly File[]) => Promise<void>;
  attachNativeFilePaths: (files: NativeClipboardFileRef[]) => Promise<void>;
  retryPendingFile: (id: string) => Promise<void>;
  retryPendingImage: (id: string) => Promise<void>;
  removePendingFile: (id: string) => void;
  removePendingImage: (id: string) => void;
  removePendingFeedRef: (id: string) => void;
  togglePendingDccRef: (dccId: string) => void;
  setActiveBoundDccId: (dccId: string | null) => void;
  togglePendingSkill: (skillId: string, kind?: ScopedSkill['kind']) => Promise<void>;
  sendPrompt: (
    overrideText?: string,
    retryPayload?: {
      quotedText?: string;
      fileRefs?: AttachedFileRef[];
      imageRefs?: AttachedImageRef[];
      feedRefs?: AttachedFeedRef[];
      threadRefs?: AttachedThreadRef[];
      dccRefs?: string[];
      dccRun?: DccRunIntent;
      skillChips?: string[];
      scopedSkills?: ScopedSkill[];
    },
    // History dispatch sends an explicit prompt but must not consume the current
    // draft's pending files/images/references that the user did not attach.
    opts?: { preservePendingInputs?: boolean; queuedDccRun?: DccRunIntent },
  ) => Promise<void>;
  cancelActiveRun: () => Promise<void>;
  cancelLaneRun: (runId: string) => Promise<void>;
  refreshActiveLanes: () => Promise<void>;
  steerActiveTurn: (
    note?: string,
    mode?: 'preempt' | 'steer',
    opts?: {
      targetThreadId?: string;
      fallbackComposerText?: string;
      onAborted?: () => void;
    },
  ) => Promise<void>;
  enqueueComposerPrompt: () => void;
  editQueuedPrompt: (id: string) => void;
  removeQueuedPrompt: (id: string) => void;
  forkTurnToThread: (turnId: string, targetAgentId?: string) => Promise<void>;
  toggleTurnReaction: (turnId: string, emoji: string) => void;

  // Right Pane & Companion Actions
  selectRightTab: (tabId: string) => void;
  closeRightTab: (tabId: string) => void;
  openFileInRightPane: (
    filePath: string,
    title?: string,
    options?: { isDecodedPath?: boolean },
  ) => Promise<void>;
  openMarkdownEditorTab: (params: {
    path: string;
    title?: string;
    scope: 'personal-memory' | 'workspace';
  }) => Promise<void>;
  openMediaInRightPane: (
    url: string,
    title?: string,
    mediaKind?: 'image' | 'video',
    filePath?: string,
  ) => void;
  openPresentationInRightPane: (url: string, title?: string) => void;
  openDccLiveViewportTab: (
    dccApp: string,
    title?: string,
    pid?: number,
    options?: { autoFollow?: boolean },
  ) => void;
  openPrivateDisplayTab: () => void;
  setAutoFollowDccViewport: (enabled: boolean) => void;
  snapLocalDccWindow: (
    dccApp: string,
    mode?: 'snap-side-by-side' | 'focus-dcc',
  ) => Promise<void>;
  openBrowserTab: (url?: string, title?: string) => void;
  openMagpieTab: () => void;
  openReportTab: (title: string, markdown: string) => void;
  openNewLauncherTab: () => void;
  openSlideshowTab: () => void;
  captureBrowserImageToChat: (imageUrl: string, label?: string) => Promise<void>;
  setLightboxImageUrl: (url: string | null) => void;
  navigateActiveBrowserTab: (url: string) => void;
  setBrowserAddressInput: (val: string) => void;
  openStandalonePet: () => Promise<void>;
  runP0CaptureVerification: () => Promise<void>;
  toggleAgentProvision: (agentId: string, mode: IngressMode, enabled: boolean) => Promise<void>;
  startService: (serviceId: string) => Promise<void>;

  // Agent Affinity, Live Scene Outliner, dcc:// Deep-Link & Automations Actions
  setAgentDccAffinity: (agentId: string, affinity: AgentDccAffinity) => void;
  refreshSceneOutliner: (dcc?: string, forceRefresh?: boolean, instanceId?: string) => Promise<void>;
  triggerDccDeepLink: (uriOrParams: string | { uri?: string; dcc?: string; target?: string }) => Promise<DccDeepLinkResult | null>;
  openDccSetupDrawer: (dccId: string | null) => Promise<void>;
  refreshDccSetupStatus: (dccId: string) => Promise<DccSetupStatus | null>;
  configureDccHostApp: (params: {
    dcc: string;
    executablePath?: string;
    customEndpointUrl?: string;
    transport?: 'mcp' | 'ue_http';
  }) => Promise<void>;
  runOfficialDccAdapterInstall: (params: {
    dcc: string;
    dccPath?: string;
    execute?: boolean;
  }) => Promise<DccAdapterInstallResult | null>;
  setReplyLanguage: (lang: ReplyLanguageMode) => Promise<void>;
  refreshAutomations: () => Promise<void>;
  saveAutomationJob: (params: {
    id?: string;
    name: string;
    agentId: string;
    targetDcc?: string | null;
    scheduleExpr: string;
    scheduleLabel?: string;
    prompt: string;
    notifyBotBindingId?: string | null;
    enabled?: boolean;
  }) => Promise<boolean>;
  toggleAutomationJob: (id: string, enabled: boolean) => Promise<void>;
  runAutomationJobNow: (id: string) => Promise<void>;
  deleteAutomationJob: (id: string) => Promise<void>;
  setTopBannerCustomText: (text: string) => void;
  setTopBannerVisible: (visible: boolean) => void;
  addCustomQuickPrompt: (label: string, prompt: string) => void;
  removeCustomQuickPrompt: (id: string) => void;
  setPluginsCategoryFilter: (cat: string) => void;
  setCustomizeSection: (sec: 'plugins' | 'skills' | 'mcp' | 'runtimes') => void;
  refreshNeedsYouCount: () => Promise<void>;
  refreshRuntimeConfig: () => Promise<void>;
  saveRuntimeConfig: (patch: Partial<StudioRuntimeConfig>) => Promise<void>;

  // Plugins Marketplace & Built-in DCC-MCP Plugin Actions
  setActivePluginDetailId: (pluginId: string | null) => void;
  searchRemoteMcpPlugins: (query: string) => Promise<void>;
  installPlugin: (pluginId: string) => Promise<void>;
  installRemoteMcpPlugin: (entry: RemoteMcpRegistryEntry) => Promise<void>;
  uninstallPlugin: (pluginId: string) => Promise<void>;
  togglePluginEnabled: (pluginId: string, enabled: boolean, boundAgentIds?: string[]) => Promise<void>;
  savePluginConfiguration: (
    pluginId: string,
    params: { endpoint?: string; secretValue?: string; boundAgentIds?: string[] },
  ) => Promise<boolean>;

  // Personal Agent Infinite Timeline, Shared Memory & Feed Actions
  syncPersonalTimeline: () => Promise<void>;
  loadOlderPersonalTurns: () => Promise<void>;
  refreshPersonalMemory: () => Promise<void>;
  compactNowPersonalTimeline: () => Promise<void>;
  importExternalMemory: (item: ExternalAgentMemoryItem) => Promise<void>;
  loadFeed: (force?: boolean) => Promise<void>;
  refreshFeedWithPrompt: (prompt: string, topics?: string[]) => Promise<void>;
  setFeedLayout: (layout: FeedLayoutMode) => Promise<void>;
  saveFeedTopicTags: (
    topicTags: FeedTopicTag[],
    options?: { refresh?: boolean },
  ) => Promise<void>;
  resetFeedTopicTags: () => Promise<void>;
  updateFeedSubscriptions: (patch: Partial<FeedSubscriptionConfig>) => Promise<void>;
  dispatchFeedToChannels: (options?: {
    channelIds?: string[];
    topicFilter?: string;
    limit?: number;
  }) => Promise<FeedDispatchReport | null>;
  refreshBotBindings: () => Promise<void | 'unavailable'>;
  toggleLikeFeedItem: (item: FeedCuratedItem) => Promise<void>;
  discussFeedItemInChat: (item: FeedCuratedItem) => Promise<void>;
  setAgentProfileOpen: (
    open: boolean,
    tab?: 'activity' | 'backend' | 'identity' | 'logs',
  ) => void;
  setAgentProfileTab: (tab: 'activity' | 'backend' | 'identity' | 'logs') => void;
  switchAgentBackend: (backend: PersonalAgentBackend) => Promise<void>;
  updateProactiveSettings: (patch: Partial<ProactiveRuntimeConfig>) => Promise<void>;
  triggerProactiveCheckIn: (reason?: string) => Promise<void>;
  createAutonomyTask: (params: {
    title: string;
    goal: string;
    trigger_kind?: string;
  }) => Promise<void>;
  runAutonomyTask: (taskId: string) => Promise<void>;
  deleteAutonomyTask: (taskId: string) => Promise<void>;
  updateFederationConfig: (params: {
    node_label?: string;
    node_role?: string;
    cloud_upstream_url?: string;
    auto_sync_enabled?: boolean;
    auto_sync_interval_sec?: number;
    join_pairing_token?: string;
    rotate_secret?: boolean;
  }) => Promise<void>;
  syncWithCloudNow: () => Promise<void>;
  refreshTraceLogs: (category?: string, q?: string) => Promise<void>;
  clearAllTraceLogs: () => Promise<void>;
  openArtifactTab: (options?: {
    artifactId?: string;
    gatewayReviewId?: string;
    title?: string;
  }) => void;
  openSessionTab: (options: {
    sessionId: string;
    parentSessionId?: string;
    agentId?: string;
    label?: string;
    role?: string;
    model?: string;
    effort?: string;
    title?: string;
  }) => void;
}

const initialPrefs = loadPrefs();

/** Prefer the server EventRecord.created_at, then legacy ts, then client receipt time. */
function cueMeshEventTimeMs(ev: CueMeshPromptEvent): number {
  return acpEventTimeMs(ev);
}

function applyLiveCueMeshEventsToTurn(
  tr: ChatTurn,
  events: CueMeshPromptEvent[],
  elapsedSec?: string,
  snapshots?: CueMeshRawMessage[],
): ChatTurn {
  const reply = advanceReply({ text: tr.replyMarkdown, source: tr.replySource }, events, snapshots);
  let modelUsed = tr.modelUsed;
  let agentRequestId = tr.agentRequestId;
  let effortUsed = tr.effortUsed;
  let steps = tr.steps;
  let pictures = reply.source?.assistantMessageId === tr.replySource?.assistantMessageId
    ? tr.replyPictures : undefined;
  let startedAtMs = tr.startedAtMs;
  let lastProgressAtMs = tr.lastProgressAtMs;
  let approvalRequestedAtMs = tr.approvalRequestedAtMs;
  let approvalExpiresAtMs = tr.approvalExpiresAtMs;
  const progressSessionId = tr.inputOwner?.sessionId ||
    events.find(event => typeof event.session_id === 'string')?.session_id;
  const progressRunId = tr.runId;
  const progressAttempt = tr.replySource?.attempt ??
    events.find(event => Number.isSafeInteger(event.data.attempt))?.data.attempt;
  const progressContext = progressSessionId && progressRunId && Number.isSafeInteger(progressAttempt)
    ? { sessionId: progressSessionId, runId: progressRunId, attempt: progressAttempt as number }
    : undefined;
  let runStage = resolveRunStageFromEvents(tr.runStage, events);
  let lastProgressSummary = tr.lastProgressSummary;
  let pendingPublicSummary = tr.replyMarkdown;

  let attempt = tr.replySource?.attempt;
  const scopedReplyEvents = new Set(currentReplyEvents(events, tr.replySource));
  let draftText = tr.replyMarkdown;
  let draftAttempt = tr.replySource?.attempt ?? 0;
  for (const ev of events) {
    const retried = attempt != null && ev.data.attempt != null && ev.data.attempt > attempt;
    attempt = ev.data.attempt ?? attempt;
    if (ev.event_type === 'prompt.delta' && typeof ev.data.delta === 'string') {
      pendingPublicSummary += ev.data.delta;
    }
    if (ev.event_type === 'prompt.reply.promote_to_thought') {
      pictures = undefined;
      const promoted = pendingPublicSummary.trim();
      if (promoted) {
        lastProgressSummary = promoted.length > 280 ? `${promoted.slice(0, 279)}…` : promoted;
      }
      pendingPublicSummary = '';
    }
    if (ev.event_type === 'prompt.progress' && progressContext) {
      steps = mergePublicProgressSteps(steps, [ev], progressContext);
    }
    const progressAtMs = cueMeshEventTimeMs(ev);
    if (ev.event_type === 'prompt.started' || retried) {
      agentRequestId = undefined;
      pictures = undefined;
      lastProgressSummary = undefined;
      pendingPublicSummary = '';
      steps = steps.filter(step => step.id.startsWith('step_cuemesh_'));
      startedAtMs = progressAtMs;
      lastProgressAtMs = progressAtMs;
      approvalRequestedAtMs = undefined;
      approvalExpiresAtMs = undefined;
    }
    if (scopedReplyEvents.has(ev)) {
      const resetDraft = ev.event_type === 'prompt.started' ||
        (ev.data.attempt != null && ev.data.attempt > draftAttempt);
      draftAttempt = ev.data.attempt ?? draftAttempt;
      if (resetDraft) draftText = '';
      if (ev.event_type === 'prompt.delta' && typeof ev.data.delta === 'string') {
        draftText += ev.data.delta;
      } else if (isAssistantSnapshot(ev) && snapshots) {
        const owner = ev.session_id ?? ev.data.session_id;
        let snapshot: CueMeshRawMessage | undefined;
        for (let i = snapshots.length - 1; i >= 0; i--) {
          const row = snapshots[i];
          if (row?.id === ev.data.message_id && (!owner || !row.session_id || row.session_id === owner)) {
            snapshot = row;
            break;
          }
        }
        if (snapshot?.role === 'assistant' && typeof snapshot.content === 'string' &&
            (!snapshot.run_id || snapshot.run_id === ev.data.run_id)) {
          draftText = snapshot.content;
        }
      } else if (ev.event_type === 'prompt.reply.promote_to_thought') {
        const summary = publicActivityText(draftText);
        const summaryId = `summary_${ev.id || ev.seq}`;
        if (summary && !steps.some(st => st.id === summaryId)) {
          if (steps === tr.steps) steps = [...steps];
          steps.push({ id: summaryId, kind: 'summary', status: 'done', text: summary });
        }
        draftText = '';
      }
    }
    if (
      ev.event_type === 'prompt.delta' ||
      ev.event_type === 'prompt.thought.delta' ||
      ev.event_type === 'prompt.tool.started' ||
      ev.event_type === 'prompt.tool.updated' ||
      ev.event_type === 'prompt.tool.completed' ||
      ev.event_type === 'prompt.approval.requested' ||
      ev.event_type === 'prompt.progress'
    ) {
      lastProgressAtMs = progressAtMs;
    }
    if (ev.event_type === 'prompt.approval.requested') {
      approvalRequestedAtMs = progressAtMs;
      approvalExpiresAtMs = ev.data.expires_at ? Date.parse(ev.data.expires_at) || undefined : undefined;
    } else if (ev.event_type === 'prompt.approval.resolved') {
      approvalRequestedAtMs = undefined;
      approvalExpiresAtMs = undefined;
      lastProgressAtMs = progressAtMs;
    }
    if (ev.event_type.startsWith('prompt.tool.') && steps === tr.steps) steps = [...steps];
    const terminalToolUpdate = ev.event_type === 'prompt.tool.updated' &&
      ['completed', 'done', 'failed', 'cancelled'].includes(ev.data.status ?? '');
    if (ev.event_type === 'prompt.tool.started' || (ev.event_type === 'prompt.tool.updated' && !terminalToolUpdate)) {
      const extractStepFile = (
        raw: Record<string, unknown>,
        tool?: string,
      ): ExecutionStep['file'] | undefined => {
        const direct = raw.file as Record<string, unknown> | undefined;
        const locations = Array.isArray(raw.locations) ? (raw.locations as Array<Record<string, unknown>>) : [];
        const isEditTool = Boolean(tool && /write|edit|patch|replace|create_file|save/i.test(tool));
        const candidatePath =
          (typeof direct?.path === 'string' && direct.path.trim()) ||
          (isEditTool && typeof raw.file_path === 'string' && raw.file_path.trim()) ||
          (isEditTool && typeof raw.path === 'string' && raw.path.trim()) ||
          (isEditTool && typeof locations[0]?.path === 'string' && String(locations[0].path).trim()) ||
          '';
        if (!candidatePath) return undefined;
        const fileName =
          (typeof direct?.name === 'string' && direct.name.trim()) ||
          candidatePath.split(/[\\/]/).pop() ||
          candidatePath;
        const addedRaw = direct?.added ?? raw.added;
        const removedRaw = direct?.removed ?? raw.removed;
        const added = typeof addedRaw === 'number' && Number.isFinite(addedRaw) ? Math.max(0, addedRaw) : undefined;
        const removed = typeof removedRaw === 'number' && Number.isFinite(removedRaw) ? Math.max(0, removedRaw) : undefined;
        return {
          id: (typeof direct?.id === 'string' && direct.id) || candidatePath,
          name: fileName,
          path: candidatePath,
          tag: direct?.tag === 'M+' ? 'M+' : '</>',
          added,
          removed,
        };
      };
      const extractGeneratedImage = (
        raw: Record<string, unknown>,
        tool?: string,
        fallbackLabel?: string,
        defaultStatus: 'generating' | 'done' | 'failed' = 'generating',
      ): ExecutionStep['generatedImage'] | undefined => {
        const direct = raw.generated_image as Record<string, unknown> | undefined;
        const isImgTool = Boolean(
          direct ||
            (tool && /generate_image|text_to_image|nano_banana|image_gen|create_concept_art/i.test(tool)),
        );
        if (!isImgTool) return undefined;
        const statusRaw = String(direct?.status || raw.status || defaultStatus).toLowerCase();
        const status: 'generating' | 'done' | 'failed' =
          statusRaw === 'failed'
            ? 'failed'
            : statusRaw === 'done' || statusRaw === 'completed' || typeof (direct?.imageUrl ?? direct?.image_url ?? raw.image_url) === 'string'
              ? 'done'
              : 'generating';
        const imageUrlRaw = direct?.imageUrl ?? direct?.image_url ?? raw.image_url;
        return {
          prompt:
            (typeof direct?.prompt === 'string' && direct.prompt.trim()) ||
            (typeof raw.prompt === 'string' && raw.prompt.trim()) ||
            fallbackLabel ||
            'Concept design sheet',
          status,
          model:
            (typeof direct?.model === 'string' && direct.model) ||
            (typeof raw.model === 'string' && raw.model) ||
            undefined,
          aspectRatio:
            (typeof direct?.aspectRatio === 'string' && direct.aspectRatio) ||
            (typeof direct?.aspect_ratio === 'string' && direct.aspect_ratio) ||
            undefined,
          progressPct:
            typeof direct?.progressPct === 'number'
              ? direct.progressPct
              : typeof direct?.progress_pct === 'number'
                ? direct.progress_pct
                : typeof raw.progress_pct === 'number'
                  ? raw.progress_pct
                  : undefined,
          stageLabel:
            (typeof direct?.stageLabel === 'string' && direct.stageLabel) ||
            (typeof direct?.stage_label === 'string' && direct.stage_label) ||
            fallbackLabel,
          imageUrl: typeof imageUrlRaw === 'string' && imageUrlRaw.trim() ? imageUrlRaw.trim() : undefined,
          width: typeof direct?.width === 'number' ? direct.width : undefined,
          height: typeof direct?.height === 'number' ? direct.height : undefined,
          targetDcc:
            (typeof direct?.targetDcc === 'string' && direct.targetDcc) ||
            (typeof direct?.target_dcc === 'string' && direct.target_dcc) ||
            (typeof raw.dcc_app === 'string' && raw.dcc_app) ||
            undefined,
        };
      };
      const stepId = `tool_${ev.data.tool_id || ev.seq}`;
      const label = ev.data.title || ev.data.tool_name || 'Tool call';
      const canonicalToolName =
        typeof ev.data.tool_name === 'string' && ev.data.tool_name.trim()
          ? ev.data.tool_name.trim()
          : undefined;
      const rawEv = ev.data as Record<string, unknown>;
      const stepFile = extractStepFile(rawEv, canonicalToolName);
      const stepImage = extractGeneratedImage(rawEv, canonicalToolName, label, 'generating');
      const buddyInfo = classifyBuddyToolDispatch({
        tool_id: ev.data.tool_id,
        tool_name: canonicalToolName,
        title: label,
        tool_transport: typeof rawEv.tool_transport === 'string' ? rawEv.tool_transport : undefined,
        kind: typeof rawEv.kind === 'string' ? rawEv.kind : undefined,
        dcc_app: typeof rawEv.dcc_app === 'string' ? rawEv.dcc_app : undefined,
      });
      const stepToolKind: ExecutionStep['toolKind'] = stepImage
        ? 'image_gen'
        : buddyInfo
          ? buddyInfo.toolKind
          : 'native';
      const idx = steps.findIndex((st) => st.id === stepId);
      if (idx >= 0) {
        if (steps[idx].status !== 'running' && ev.event_type !== 'prompt.tool.started') continue;
        steps[idx] = {
          ...steps[idx],
          text: ev.data.title || steps[idx].text,
          command: commandSummary(ev) ?? steps[idx].command,
          toolName: canonicalToolName ?? steps[idx].toolName,
          toolKind: stepToolKind ?? steps[idx].toolKind,
          dccApp: buddyInfo?.dccApp ?? steps[idx].dccApp,
          file: stepFile ?? steps[idx].file,
          generatedImage: stepImage ?? steps[idx].generatedImage,
          status: 'running',
        };
      } else {
        steps.push({
          id: stepId,
          status: 'running',
          text: label,
          command: commandSummary(ev),
          toolName: canonicalToolName,
          toolKind: stepToolKind,
          dccApp: buddyInfo?.dccApp ?? undefined,
          file: stepFile,
          generatedImage: stepImage,
        });
      }
    } else if (terminalToolUpdate || ev.event_type === 'prompt.tool.completed' ||
      ev.event_type === 'prompt.tool.failed' || ev.event_type === 'prompt.tool.cancelled') {
      if (!ev.data.tool_id) continue;
      const stepId = `tool_${ev.data.tool_id}`;
      let index = steps.findIndex(step => step.id === stepId);
      if (index < 0) {
        if (!ev.data.title && !ev.data.tool_name && !ev.data.command_receipt) continue;
        index = steps.push({
          id: stepId, text: ev.data.title || ev.data.tool_name || 'Tool call',
          toolName: ev.data.tool_name, status: 'running',
        }) - 1;
      }
      const step = steps[index];
      const rawData = ev.data as Record<string, unknown>;
      const directFile = rawData.file as Record<string, unknown> | undefined;
      const completedFile =
        directFile && typeof directFile.path === 'string' && directFile.path.trim()
          ? {
              id: (typeof directFile.id === 'string' && directFile.id) || directFile.path,
              name:
                (typeof directFile.name === 'string' && directFile.name) ||
                directFile.path.split(/[\\/]/).pop() ||
                directFile.path,
              tag: (directFile.tag === 'M+' ? 'M+' : '</>') as '</>' | 'M+',
              path: directFile.path,
              added: typeof directFile.added === 'number' ? Math.max(0, directFile.added) : undefined,
              removed: typeof directFile.removed === 'number' ? Math.max(0, directFile.removed) : undefined,
            }
          : step.file;
      const directImg = rawData.generated_image as Record<string, unknown> | undefined;
      const cancelled = ev.event_type === 'prompt.tool.cancelled' || ev.data.status === 'cancelled';
      const failedStep = cancelled || ev.data.status === 'failed' || ev.event_type === 'prompt.tool.failed';
      const completedImage =
        directImg || step.generatedImage
          ? {
              ...(step.generatedImage ?? {
                prompt: step.text,
                status: 'done' as const,
              }),
              ...(typeof directImg?.prompt === 'string' ? { prompt: directImg.prompt } : {}),
              ...(typeof directImg?.model === 'string' ? { model: directImg.model } : {}),
              ...(typeof directImg?.stageLabel === 'string'
                ? { stageLabel: directImg.stageLabel }
                : typeof directImg?.stage_label === 'string'
                  ? { stageLabel: directImg.stage_label }
                  : {}),
              ...(typeof (directImg?.imageUrl ?? directImg?.image_url ?? rawData.image_url) === 'string'
                ? { imageUrl: String(directImg?.imageUrl ?? directImg?.image_url ?? rawData.image_url) }
                : {}),
              ...(typeof directImg?.width === 'number' ? { width: directImg.width } : {}),
              ...(typeof directImg?.height === 'number' ? { height: directImg.height } : {}),
              ...(typeof (directImg?.targetDcc ?? directImg?.target_dcc) === 'string'
                ? { targetDcc: String(directImg?.targetDcc ?? directImg?.target_dcc) }
                : {}),
              progressPct: failedStep ? step.generatedImage?.progressPct : 100,
              status: (failedStep ? 'failed' : 'done') as 'failed' | 'done',
            }
          : undefined;
      steps[index] = {
        ...step,
        file: completedFile,
        generatedImage: completedImage,
        command: commandSummary(ev) ?? step.command,
        cancelled,
        status: failedStep ? 'failed' : 'done',
      };
    } else if (ev.event_type === 'prompt.options.accepted') {
      if (ev.data.run_id === tr.runId && tr.runId) agentRequestId = acceptedAgentRequest(ev);
      modelUsed = ev.data.model || modelUsed;
      effortUsed = ev.data.effort || effortUsed;
    }
  }

  return {
    ...tr,
    replyMarkdown: reply.text,
    replySource: reply.source,
    replyPictures: assistantPictures(reply) ?? pictures,
    agentRequestId,
    modelUsed,
    effortUsed,
    thoughtText: '',
    steps,
    thoughtDurationSec: elapsedSec ?? tr.thoughtDurationSec,
    runStage,
    lastProgressSummary: reply.text ? undefined : lastProgressSummary,
    startedAtMs,
    lastProgressAtMs,
    approvalRequestedAtMs,
    approvalExpiresAtMs,
  };
}
const approvalSessionEpochs = new Map<string, number>();
const approvalToolContexts = new Map<string, ReturnType<typeof createApprovalToolContext>>();
const resolvedApprovalIds = new Set<string>();
const MAX_APPROVAL_TOOL_CONTEXTS = 16;
const MAX_RESOLVED_APPROVAL_IDS = 256;

function isApprovalResolved(approvalId: string): boolean {
  return resolvedApprovalIds.has(approvalId);
}

function rememberResolvedApproval(approvalId: string): void {
  if (!approvalId) return;
  resolvedApprovalIds.delete(approvalId);
  resolvedApprovalIds.add(approvalId);
  while (resolvedApprovalIds.size > MAX_RESOLVED_APPROVAL_IDS) {
    const oldest = resolvedApprovalIds.values().next().value;
    if (typeof oldest !== 'string') break;
    resolvedApprovalIds.delete(oldest);
  }
}

function getApprovalSessionEpoch(sessionId: string): number {
  return approvalSessionEpochs.get(sessionId) ?? 0;
}

function bumpApprovalSessionEpoch(sessionId: string): number {
  const next = getApprovalSessionEpoch(sessionId) + 1;
  approvalSessionEpochs.set(sessionId, next);
  return next;
}

function getApprovalToolContext(sessionId: string) {
  let context = approvalToolContexts.get(sessionId);
  if (!context) {
    if (approvalToolContexts.size >= MAX_APPROVAL_TOOL_CONTEXTS) {
      const oldest = approvalToolContexts.keys().next().value;
      if (oldest !== undefined) approvalToolContexts.delete(oldest);
    }
    context = createApprovalToolContext();
    approvalToolContexts.set(sessionId, context);
  }
  return context;
}

function applyApprovalEventsToMap(
  current: Record<string, CueMeshPendingApproval[]>,
  sessionId: string,
  events: CueMeshPromptEvent[],
): Record<string, CueMeshPendingApproval[]> {
  let nextMap: Record<string, CueMeshPendingApproval[]> | null = null;
  const toolContext = getApprovalToolContext(sessionId);
  const ensureList = () => {
    if (!nextMap) {
      nextMap = { ...current };
    }
    return [...(nextMap[sessionId] ?? [])];
  };

  for (const ev of events) {
    if ((ev.session_id && ev.session_id !== sessionId) ||
        (ev.data.session_id && ev.data.session_id !== sessionId)) continue;
    toolContext.remember(ev);
    if (ev.event_type === 'prompt.approval.requested') {
      const approvalId = ev.data.approval_id?.trim();
      const runId = ev.data.run_id?.trim();
      if (!approvalId || !runId || isSuppressed(runId) ||
          isApprovalResolved(approvalKey({ session_id: sessionId, run_id: runId, approval_id: approvalId }))) continue;
      const options = Array.isArray(ev.data.options)
        ? ev.data.options.filter(
            (opt): opt is { id: string; label: string; kind?: string | null } =>
              Boolean(opt && typeof opt.id === 'string' && typeof opt.label === 'string'),
          )
        : [];
      const approvalKind = typeof ev.data.approval_kind === 'string' && ev.data.approval_kind.trim()
        ? ev.data.approval_kind.trim()
        : undefined;
      const commandExecution = parseCommandExecutionIdentity(ev.data.command_execution);
      const description = resolveApprovalDescription({
        title: ev.data.title,
        detail: ev.data.detail,
        sessionId,
        callId: ev.data.call_id ?? ev.data.tool_call_id,
        approvalKind,
        commandExecution,
        events: toolContext.snapshot(),
        runId,
        t: (key, fallback) => i18n.t(key, fallback),
      }, options);
      const item: CueMeshPendingApproval = {
        approval_id: approvalId,
        requested_seq: ev.seq,
        session_id: ev.data.session_id?.trim() || sessionId,
        run_id: runId,
        title: description.title,
        detail: description.detail,
        expires_at: ev.data.expires_at,
        options,
        ...(ev.data.call_id ?? ev.data.tool_call_id ? { call_id: ev.data.call_id ?? ev.data.tool_call_id } : {}),
        ...(approvalKind ? { approval_kind: approvalKind } : {}),
        ...(commandExecution ? { command_execution: commandExecution } : {}),
        ...(isNativeCommandApprovalTitle(description.title) && description.identified
          ? { native_command_identified: true }
          : {}),
      };
      const list = ensureList().filter((a) => a.run_id !== runId || a.approval_id !== approvalId);
      list.push(item);
      nextMap![sessionId] = list;
    } else if (ev.event_type === 'prompt.approval.resolved') {
      const approvalId = ev.data.approval_id?.trim();
      if (!approvalId || !ev.data.run_id) continue;
      rememberResolvedApproval(approvalKey({ session_id: sessionId, run_id: ev.data.run_id, approval_id: approvalId }));
      const existing = nextMap ? nextMap[sessionId] : current[sessionId];
      const resolved = (a: CueMeshPendingApproval) => a.approval_id === approvalId && a.run_id === ev.data.run_id;
      if (existing?.some(resolved)) {
        const filtered = ensureList().filter((a) => !resolved(a));
        nextMap![sessionId] = filtered;
      }
    }
  }

  if (nextMap) {
    bumpApprovalSessionEpoch(sessionId);
  }
  return nextMap ?? current;
}

function clearApprovalsForRun(
  current: Record<string, CueMeshPendingApproval[]>,
  sessionId: string,
  runId: string,
): Record<string, CueMeshPendingApproval[]> {
  getApprovalToolContext(sessionId).forgetRun(runId);
  const existing = current[sessionId];
  if (!existing || !existing.some((a) => a.run_id === runId)) {
    return current;
  }
  bumpApprovalSessionEpoch(sessionId);
  return {
    ...current,
    [sessionId]: existing.filter((a) => a.run_id !== runId),
  };
}

const initialWorkspaceMode: WorkspaceModeId =
  normalizeWorkspaceModeId(initialPrefs.workspaceMode) ?? DEFAULT_WORKSPACE_MODE;
const initialLayoutOverrides: WorkspaceLayoutOverrides = initialPrefs.layoutOverrides ?? {};
const initialEffectiveLayout = resolveEffectiveLayoutConfig(
  initialWorkspaceMode,
  initialLayoutOverrides,
);
const initialThemePreference: ThemePreference = isThemePreference(initialPrefs.themePreference)
  ? initialPrefs.themePreference
  : initialPrefs.theme === 'light' || initialPrefs.theme === 'dark'
    ? initialPrefs.theme
    : 'dark';
const initialTheme: EffectiveTheme = resolveEffectiveTheme(initialThemePreference);
const initialBrightness = initialPrefs.brightness ?? 1;
const initialChatSkin: ChatSkinId =
  initialPrefs.chatSkin ?? initialEffectiveLayout.recommendedChatSkin;
const initialChatFont: ChatFontPreset = initialPrefs.chatFont ?? 'codex-sans';
const initialChatTextSize: ChatTextSize =
  initialPrefs.chatTextSize === 'compact' || initialPrefs.chatTextSize === 'comfortable'
    ? initialPrefs.chatTextSize
    : 'standard';
const initialReasoningDisplayMode: ReasoningDisplayMode =
  isConversationDisplay(initialPrefs.reasoningDisplayMode)
    ? initialPrefs.reasoningDisplayMode
    : initialEffectiveLayout.recommendedReasoningMode;
const initialLocale = normalizeLocaleCode(initialPrefs.locale ?? i18n.language ?? 'zh-CN');
applyDocumentAppearance(
  initialTheme,
  initialBrightness,
  initialChatSkin,
  initialChatFont,
  initialWorkspaceMode,
);
if (i18n.language !== initialLocale) {
  void setAppLocale(initialLocale);
}

const initialChrome = chatChrome(initialEffectiveLayout, initialLayoutOverrides);
function feedSnapshot() {
  const cached = cuemeshClient.readLocalFeedCache();
  return {
    feedRevision: cuemeshClient.getFeedRevision(),
    feedItems: cached.items,
    feedPreferences: cuemeshClient.readLocalFeedPrefs(),
    feedFetchedAt: cached.fetchedAt,
    feedLoading: false,
    feedFromCache: cached.items.length > 0,
    feedInheritedFromLegacy: false,
    feedFreshCount: 0,
    feedError: null,
    feedUnavailable: false,
    feedDispatching: false,
    feedLastDispatchReport: null,
  };
}

async function readFeed(
  revision: number,
  native: () => Promise<FeedResponse | null>,
  http: () => Promise<FeedResponse>,
) {
  const local = cuemeshClient.hasLocalFeedOwner() ? await withFeedDeadline(native, 30_000) : null;
  if (revision !== cuemeshClient.getFeedRevision()) return null;
  return local ? nativeFeedSnapshot(local) : http();
}

const initialLocalBindings = isTauriRuntime() ? [] : cuemeshClient.readLocalBotBindings();
let bindingRevision = 0;
let changingBinding = false;

async function readChannelBindings() {
  const connection = cuemeshClient.getConnectionRevision();
  const revision = bindingRevision;
  if (!isTauriRuntime()) return cuemeshClient.listBotBindings();
  if (!usesManagedCueMeshOrigin(cuemeshClient.getBaseUrl())) return [];
  const rows = await invokeNativeListBotBindings();
  if (!Array.isArray(rows) || revision !== bindingRevision || changingBinding ||
      connection !== cuemeshClient.getConnectionRevision()) throw new Error('Channel list unavailable');
  return cuemeshClient.listBotBindings(rows);
}

const BOOTSTRAP_CACHE_KEY = 'dcc_buddy_bootstrap_cache_v1';
let sessionRefreshEpoch = 0;
let bootstrapEpoch = 0;

interface BootstrapCacheSnapshot {
  leadAgentId?: string;
  activeAgentId?: string;
  agents?: CueMeshAgentProfile[];
  threads?: Array<Omit<WorkbenchThread, 'turns' | 'running'>>;
}

function readBootstrapCache(): BootstrapCacheSnapshot {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(BOOTSTRAP_CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as BootstrapCacheSnapshot;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeBootstrapCache(data: BootstrapCacheSnapshot): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(BOOTSTRAP_CACHE_KEY, JSON.stringify(data));
  } catch {
    // Ignore quota errors.
  }
}

function isScreenTabId(id: string): boolean {
  return id === 'tab-screen' || id === 'tab-private-display' || id.startsWith('tab-dcc-viewport-');
}

function canonicalizeScreenTabs(tabs: RightTab[], next: RightTab): RightTab[] {
  const existing = tabs.find((tab) => isScreenTabId(tab.id));
  const canonical = { ...(existing ?? {}), ...next, id: 'tab-screen' } as RightTab;
  if (next.monitorSource === 'virtual') {
    delete canonical.dccApp;
    delete canonical.dccPid;
  }
  return [...tabs.filter((tab) => !isScreenTabId(tab.id)), canonical];
}

const initialBootstrapCache = readBootstrapCache();
const initialLeadId = initialPrefs.leadAgentId ?? initialBootstrapCache.leadAgentId ?? 'voxy-lead';
const initialLead = Array.isArray(initialBootstrapCache.agents)
  ? initialBootstrapCache.agents.find((agent) => agent.id === initialLeadId) : undefined;
const hostProfile = hostPolicy(resolveWorkbenchHost().hostId)?.defaultProfile ?? 'fold';
const initialCachedThreads: WorkbenchThread[] = Array.isArray(initialBootstrapCache.threads)
  ? initialBootstrapCache.threads.slice(0, 20).map((t) => ({
      ...t,
      running: false,
      turns: [],
    }))
  : [];

const initialNav = createNavHistory({
  railView: 'home',
  threadId: initialCachedThreads[0]?.id ?? null,
});

type ComposerReferences = Pick<WorkbenchState, 'quotedSelection' | 'pendingThreadRefs' | 'pendingFeedRefs' |
  'pendingSkillIds' | 'pendingScopedSkills' | 'pendingDccRefs' | 'pendingDccBindings'>;

function composerReferences(state?: WorkbenchState): ComposerReferences {
  return {
    quotedSelection: state?.quotedSelection ?? null,
    pendingThreadRefs: state?.pendingThreadRefs ?? [],
    pendingFeedRefs: state?.pendingFeedRefs ?? [],
    pendingSkillIds: state?.pendingSkillIds ?? [],
    pendingScopedSkills: state?.pendingScopedSkills ?? [],
    pendingDccRefs: state?.pendingDccRefs ?? [],
    pendingDccBindings: state?.pendingDccBindings ?? {},
  };
}

function hasDraftInputs(s: WorkbenchState) {
  return Boolean(s.pendingFiles.length || s.pendingImages.length || s.pendingThreadRefs.length ||
    s.pendingFeedRefs.length || s.pendingSkillIds.length || s.pendingDccRefs.length || s.quotedSelection);
}

/** A bounded history index must not hide locally edited conversations. */
function savedDraftThreadIds(state: WorkbenchState) {
  return new Set([...Object.keys(state.draftsByThreadId), ...Object.keys(state.attachmentDrafts),
    ...Object.keys(state.voiceDraftsByThreadId)]);
}

function withSourceDraft(state: WorkbenchState) {
  return preserveAnonymousComposer(state, { hasInputs: hasDraftInputs, newTitle: () => i18n.t('sidebar.newConversation') });
}

function chatNavigation(state: WorkbenchState, threadId: string | null) {
  const nav = pushNavHistory({ entries: state.navHistory, index: state.navHistoryIndex }, { railView: 'home', threadId });
  return { navHistory: nav.entries, navHistoryIndex: nav.index };
}

function inputOwner(thread?: WorkbenchThread): ChatInputOwner | undefined {
  if (!thread) return;
  return {
    sessionId: thread.cuemeshSessionId, agentId: thread.agentId, connection: cuemeshClient.getConnectionRevision(),
  };
}

function queueFollowUp(
  state: WorkbenchState,
  thread: WorkbenchThread,
  text: string,
  sourceRunId?: string,
): QueuedPrompt {
  return {
    id: crypto.randomUUID(),
    threadId: thread.id,
    inputOwner: inputOwner(thread),
    text,
    createdAt: formatClock(),
    sourceRunId,
    sourceAttempt: thread.turns.find(turn => turn.runId === sourceRunId)?.replySource?.attempt,
    deliveryState: 'queued',
  };
}

function matchesInputOwner(owner: ChatInputOwner | undefined, thread?: WorkbenchThread) {
  return !owner || (owner.sessionId === thread?.cuemeshSessionId && owner.agentId === thread.agentId &&
    owner.connection === cuemeshClient.getConnectionRevision());
}

function ownedPanelFailure(turn: ChatTurn, thread: WorkbenchThread) {
  const failure = panelSendFailure(turn);
  if (failure && failure.threadId === thread.id && turn.agentId === thread.agentId &&
      turn.inputOwner && matchesInputOwner(turn.inputOwner, thread) &&
      currentLinkedDcc(failure.panel, cuemeshClient.getBaseUrl())) return failure;
}

function restoredPanelFailure(thread: WorkbenchThread, revision: number) {
  return thread.turns.find(turn => ownedPanelFailure(turn, thread)?.draftRevision === revision);
}

/** History cannot acknowledge a submission for which we never received a run ID.
 * Read the current turns at commit time so a late load cannot erase or revive a card. */
function retainLocalTurns(thread: WorkbenchThread, history: ChatTurn[], previous = thread.turns) {
  const failures = previous.filter(turn => ownedPanelFailure(turn, thread) ||
    (turn.localUnsent && !turn.runId && !!turn.inputOwner && matchesInputOwner(turn.inputOwner, thread)));
  if (!failures.length) return history;
  const seen = new Set(history.map(turn => turn.id));
  const result = [...history];
  for (const turn of failures) {
    if (!seen.has(turn.id)) result.push(turn);
    seen.add(turn.id);
  }
  return result;
}

// Polling recreates metadata records. Local File handles and uploaded image
// receipts must still match, in the same order, before a retry can use them.
function sameRetryItems<T>(before: T[] = [], after: T[] = []) {
  return before.length === after.length && before.every((item, index) => shallow(item, after[index]));
}

function sameFailedTurn(before: ChatTurn, after: ChatTurn) {
  return !after.streaming && before.id === after.id && sameTimelinePrompt(before, after) &&
    shallow(before.inputOwner, after.inputOwner) &&
    before.agentId === after.agentId && before.replySource?.attempt === after.replySource?.attempt &&
    before.errorText === after.errorText && before.failedAtMs === after.failedAtMs &&
    before.runStatus === after.runStatus && before.runReviewResolved === after.runReviewResolved &&
    hasReadError(before) === hasReadError(after) && before.userText === after.userText &&
    before.quotedText === after.quotedText && before.dccRun === after.dccRun &&
    sameRetryItems(before.referenceImageIds, after.referenceImageIds) &&
    sameRetryItems(before.userPictures, after.userPictures) &&
    sameRetryItems(before.fileRefs, after.fileRefs) && sameRetryItems(before.imageRefs, after.imageRefs) &&
    sameRetryItems(before.feedRefs, after.feedRefs) && sameRetryItems(before.threadRefs, after.threadRefs) &&
    sameRetryItems(before.dccRefs, after.dccRefs) && sameRetryItems(before.skillChips, after.skillChips) &&
    sameRetryItems(before.scopedSkills, after.scopedSkills) &&
    before.requiresSkillReselection === after.requiresSkillReselection;
}

export function currentRunReview(thread?: WorkbenchThread) {
  return thread?.runReview && matchesInputOwner(thread.runReview, thread) ? thread.runReview : undefined;
}

export function queuedForThread(item: QueuedPrompt, thread?: WorkbenchThread) {
  return !!thread && item.threadId === thread.id && matchesInputOwner(item.inputOwner, thread);
}

// Both refresh paths and both mandatory send reads share one order per connection and frame.
interface DccInventoryScope {
  connection: number;
  origin: string;
  panel: ReturnType<typeof linkedDcc>;
  requested: number;
  settled?: { sequence: number; instances: BuddyInstance[] | null };
}
let activeInventory: DccInventoryScope | undefined;

async function readDccInventory(rt: StudioRuntimeConfig | null) {
  const connection = cuemeshClient.getConnectionRevision();
  const origin = cuemeshClient.getBaseUrl();
  // linkedDcc returns the same frozen object only while the full UUID, PID, app and origin match.
  const panel = linkedDcc();
  if (!activeInventory || activeInventory.connection !== connection || activeInventory.origin !== origin ||
      activeInventory.panel !== panel) {
    activeInventory = { connection, origin, panel, requested: 0 };
  }
  const scope = activeInventory;
  const sequence = ++scope.requested;
  const owns = () => activeInventory === scope && connection === cuemeshClient.getConnectionRevision() &&
    origin === cuemeshClient.getBaseUrl() && panel === linkedDcc() &&
    (panel === undefined || panel?.origin === origin);

  const endpoints = !owns() ? null : panel ? await queryLinkedInstances(panel) :
    await discoverLiveDccs({
      gatewayUrl: rt?.dccMcpGatewayUrl,
      customEndpoints: rt?.customDccEndpoints,
    }).catch(() => null);
  const current = owns();
  const instances = current && endpoints !== null ? liveDccInstances(endpoints) : null;
  const observation = { sequence, instances };
  // A pending poll is not evidence. A newer completed failure does fence older replies.
  if (current && sequence > (scope.settled?.sequence ?? 0)) scope.settled = observation;
  return {
    owns: () => current && owns(),
    latest: () => owns() && scope.settled === observation ? instances : null,
    forSend(intent: DccRunIntent) {
      if (!current || !owns()) throw new Error(i18n.t('chat.dccTargetUnavailable'));
      // Keep a last-known display on transport errors, never use it to authorize.
      const newest = scope.settled?.instances;
      if (!instances || !newest) {
        throw new Error(dccInventoryFailedMessage());
      }
      if (scope.settled !== observation &&
          !sameDccTarget(resolveDccRun(intent, instances), resolveDccRun(intent, newest))) {
        throw new Error(i18n.t('chat.dccTargetUnavailable'));
      }
      // Both live reads agree. Publish the newer data even if the poll still awaits files or windows.
      return newest;
    },
  };
}

function currentPanelRun(panel: ReturnType<typeof linkedDcc>, intent?: DccRunIntent) {
  if (panel === undefined) return linkedDcc() === undefined;
  return matchesLinkedRun(panel, intent) && currentLinkedDcc(panel, cuemeshClient.getBaseUrl());
}

/** Discard asynchronous work if the destination has changed, even when its local ID was reused. */
export function captureDraftGuard(state: WorkbenchState) {
  const id = state.activeThreadId;
  const owner = inputOwner(state.threads.find(thread => thread.id === id));
  const generation = state.draftGeneration;
  return (current: WorkbenchState) => current.activeThreadId === id && current.draftGeneration === generation &&
    matchesInputOwner(owner, current.threads.find(thread => thread.id === id));
}

function migrateDraftValue<T>(values: Record<string, T>, from: string, to: string) {
  if (!Object.hasOwn(values, from)) return values;
  const next = { ...values, [to]: values[from] };
  delete next[from];
  return next;
}

function keepThreadWithInput(state: WorkbenchState, thread: WorkbenchThread): boolean {
  if (!thread.isDraft) return true;
  if (thread.id === state.activeThreadId) {
    return Boolean(state.composerText || state.composerVoiceMeta || hasDraftInputs(state));
  }
  return Boolean(state.draftsByThreadId[thread.id] || state.attachmentDrafts[thread.id] || state.voiceDraftsByThreadId[thread.id]);
}

/** Keep local File handles in memory and scoped to their originating draft. */
function composerForThread(
  s: WorkbenchState, next: string | null, mode: 'voice' | 'select' | 'discard' = 'voice',
): Partial<Pick<WorkbenchState, keyof ComposerReferences | 'composerText' | 'composerVoiceMeta' | 'draftsByThreadId' |
  'voiceDraftsByThreadId' | 'attachmentDrafts' | 'pendingFiles' | 'pendingImages' | 'draftGeneration'>> {
  const previous = s.activeThreadId;
  if (previous === next) return {};
  const draftGeneration = s.draftGeneration + 1;
  if (
    mode !== 'select' && !hasDraftInputs(s) &&
    !(next && s.attachmentDrafts[next]) &&
    !s.composerText &&
    !s.composerVoiceMeta &&
    !(next && s.draftsByThreadId[next]) &&
    !(next && s.voiceDraftsByThreadId[next])
  ) {
    return { draftGeneration };
  }
  const draftsByThreadId = { ...s.draftsByThreadId };
  const voiceDraftsByThreadId = { ...s.voiceDraftsByThreadId };
  if (previous) {
    const keep = mode !== 'discard' && s.composerText;
    if (keep) draftsByThreadId[previous] = s.composerText;
    else delete draftsByThreadId[previous];
    if (keep && s.composerVoiceMeta) voiceDraftsByThreadId[previous] = s.composerVoiceMeta;
    else delete voiceDraftsByThreadId[previous];
  }
  const composerText = next ? draftsByThreadId[next] ?? '' : '';
  const composerVoiceMeta = next && composerText ? voiceDraftsByThreadId[next] ?? null : null;
  if (next) delete voiceDraftsByThreadId[next];
  const attachmentDrafts = { ...s.attachmentDrafts };
  if (previous) {
    if (mode !== 'discard' && hasDraftInputs(s)) {
      attachmentDrafts[previous] = {
        owner: inputOwner(s.threads.find(thread => thread.id === previous)),
        references: composerReferences(s),
        files: s.pendingFiles.map(file => file.readState === 'reading' ? { ...file, readState: 'failed' } : file),
        images: s.pendingImages.map(image => image.uploadState === 'uploading' ? { ...image, uploadState: 'failed' } : image),
      };
    } else delete attachmentDrafts[previous];
  }
  const draft = next ? attachmentDrafts[next] : undefined;
  const attachments = draft && matchesInputOwner(draft.owner, s.threads.find(thread => thread.id === next))
    ? draft : undefined;
  if (next) delete attachmentDrafts[next];
  return {
    composerText, composerVoiceMeta, draftsByThreadId, voiceDraftsByThreadId, attachmentDrafts, draftGeneration,
    ...(attachments?.references ?? composerReferences()),
    pendingFiles: attachments?.files ?? [], pendingImages: attachments?.images ?? [],
  };
}

function closeThreadDraft(state: WorkbenchState, target: WorkbenchThread, deleted: boolean) {
  const threads = state.threads.filter(thread => thread.id !== target.id);
  const activeThreadId = state.activeThreadId === target.id ? threads[0]?.id ?? null : state.activeThreadId;
  const draft = composerForThread(state, activeThreadId, 'discard');
  const attachmentDrafts = { ...(draft.attachmentDrafts ?? state.attachmentDrafts) };
  delete attachmentDrafts[target.id];
  const keep = (ref: AttachedThreadRef) => !deleted || ref.sessionId !== target.cuemeshSessionId;
  for (const [id, saved] of Object.entries(attachmentDrafts)) {
    const refs = saved.references.pendingThreadRefs;
    if (refs.some(ref => !keep(ref))) {
      attachmentDrafts[id] = { ...saved, references: { ...saved.references, pendingThreadRefs: refs.filter(keep) } };
    }
  }
  return {
    ...draft, threads, activeThreadId, attachmentDrafts,
    pendingThreadRefs: (draft.pendingThreadRefs ?? state.pendingThreadRefs).filter(keep),
    stagedImageHandoffs: state.stagedImageHandoffs.filter(entry => entry.threadId !== target.id),
    queuedPrompts: state.queuedPrompts.filter(item => item.threadId !== target.id)
      .map(item => item.threadRefs?.some(ref => !keep(ref)) ? { ...item, threadRefs: item.threadRefs.filter(keep) } : item),
  };
}

/** A new draft must not inherit a session-scoped option or a different agent's model. */
function wrapperBackendOverride(
  state: Pick<WorkbenchState, 'cuemeshRuntimes' | 'runtimeConfig'>,
  agentId: string,
): PersonalAgentBackend | undefined {
  if (!isWrapperAgentId(agentId)) return undefined;
  const resolved = resolveExecutionBackend({
    agentId,
    runtimes: state.cuemeshRuntimes,
    runtimeConfigBackend: state.runtimeConfig?.backend,
  });
  return resolved === 'codex' || resolved === 'claude-code' ? resolved : undefined;
}

function clearStaleWrapperProtocols(
  runtimes: CueMeshRuntimeEntry[],
  agentId: string,
): CueMeshRuntimeEntry[] {
  return runtimes.map((row) => {
    if (row.agent_id !== agentId || !row.entrypoints) return row;
    const entrypoints = { ...row.entrypoints };
    let changed = false;
    for (const key of ['acp', 'model'] as const) {
      const entry = entrypoints[key];
      if (entry?.protocol) {
        const { protocol: _stale, ...rest } = entry;
        entrypoints[key] = rest;
        changed = true;
      }
    }
    return changed ? { ...row, entrypoints } : row;
  });
}

function isThreadModelBackendIncompatible(
  state: WorkbenchState,
  thread?: WorkbenchThread,
): boolean {
  const recipient = thread?.agentId || state.activeAgentId || state.leadAgentId;
  const profile = state.cuemeshAgents.find((agent) => agent.id === recipient);
  const effectiveCatalog = resolveDispatchCatalog(state.modelCatalog, profile?.model);
  const model = effectiveCatalog?.currentModel ?? state.modelCatalog.currentModel;
  const backend = resolveExecutionBackend({
    agentId: recipient,
    runtimes: state.cuemeshRuntimes,
    catalogBackend: state.modelCatalog.preferenceScope?.backend,
    runtimeConfigBackend: state.runtimeConfig?.backend,
  });
  return isIncompatibleModelBackendPair(model, backend);
}

async function refreshDraftModels(draft: WorkbenchThread, previousAgentId: string): Promise<void> {
  const { getState: read, setState: write } = useWorkbenchStore;
  // A materialization or dispatch may still be in flight while the user switches
  // threads. Never reset the active thread's pending model catalog for a draft
  // that is no longer selected — doing so would strand the new thread unsendable.
  if (read().activeThreadId !== draft.id) return;
  const state = read();
  const { modelCatalog, modelCatalogRequestId } = state;
  if (draft.agentId === previousAgentId && modelCatalog.models.length && modelCatalog.source !== 'acp_options' &&
      cuemeshClient.isCurrentModelCatalog(modelCatalog, draft.agentId)) return;
  const requestId = modelCatalogRequestId + 1;
  write({ modelCatalogRequestId: requestId, modelCatalog: pendingCatalog() });
  const catalog = await cuemeshClient
    .discoverModelCatalog(draft.agentId, undefined, wrapperBackendOverride(state, draft.agentId),
      draft.agentId !== previousAgentId)
    .catch(() => null);
  if (catalog && read().activeThreadId === draft.id && read().modelCatalogRequestId === requestId) {
    write({ modelCatalog: catalog });
  }
}

function withAgentModel(agents: CueMeshAgentProfile[], agentId: string, model: string) {
  const profile = agents.find(agent => agent.id === agentId);
  if (!profile || profile.model === model) return agents;
  return agents.map(agent => agent === profile ? { ...agent, model } : agent);
}

const refreshingModels = new WeakSet<SessionModelCatalog>();

/** Desktop and linked frames have separate storage. Their shared choice lives on the agent. */
async function refreshChatModel() {
  const initial = useWorkbenchStore.getState();
  const { modelCatalog: catalog, activeThreadId, modelCatalogRequestId } = initial;
  if (!initial.cuemeshOnline || catalog.source !== 'run_options' ||
      !catalog.preferenceScope || refreshingModels.has(catalog)) return;
  const thread = initial.threads.find(item => item.id === activeThreadId);
  const owner = inputOwner(thread);
  const agentId = thread?.agentId || initial.activeAgentId || initial.leadAgentId;
  const connection = cuemeshClient.getConnectionRevision();
  const panel = linkedDcc();
  const current = (state: WorkbenchState) => {
    const active = state.threads.find(item => item.id === state.activeThreadId);
    return state.cuemeshOnline && state.liveRosterRevision === connection &&
      connection === cuemeshClient.getConnectionRevision() && state.activeThreadId === activeThreadId &&
      state.modelCatalog === catalog && state.modelCatalogRequestId === modelCatalogRequestId &&
      !state.pendingModelWrite && !state.runtimeChangePending && !active?.running &&
      state.activeAgentId === initial.activeAgentId && matchesInputOwner(owner, active) &&
      cuemeshClient.isCurrentModelCatalog(catalog, agentId, active?.cuemeshSessionId) &&
      !selectedEngine(state, connection) && panel === linkedDcc() &&
      (panel === undefined || (!!panel && currentLinkedDcc(panel, cuemeshClient.getBaseUrl())));
  };
  if (!agentId || !current(initial)) return;
  refreshingModels.add(catalog);
  try {
    const model = await cuemeshClient.refreshAgentModel(agentId);
    const state = useWorkbenchStore.getState();
    if (!model || !current(state) || !catalog.models.some(option => option.value === model)) return;
    const backend = resolveExecutionBackend({
      agentId, runtimes: state.cuemeshRuntimes, catalogBackend: catalog.preferenceScope.backend,
      runtimeConfigBackend: state.runtimeConfig?.backend,
    });
    if (isIncompatibleModelBackendPair(model, backend)) return;
    const agents = withAgentModel(state.cuemeshAgents, agentId, model);
    if (agents === state.cuemeshAgents && catalog.currentModel === model) return;
    // A new options array identifies discovery to subscribers. A picker click retains the array.
    const next = { ...catalog, models: [...catalog.models], currentModel: model };
    useWorkbenchStore.setState({ cuemeshAgents: agents, modelCatalog: next,
      ...confirmedModelChange(state, connection, catalog, next) });
  } catch {
    // A failed refresh cannot change the last confirmed selection.
  } finally {
    refreshingModels.delete(catalog);
  }
}

let changingSessionChoice: SessionChoice | undefined;

/** Session changes are acknowledged by the owning CueMesh adapter, including any dependent options. */
async function changeManagedChoice(kind: 'model' | 'effort', value: string, queued?: SessionSwitch) {
  const { getState: read, setState: write } = useWorkbenchStore;
  const state = read();
  const catalog = state.modelCatalog;
  const thread = state.threads.find(row => row.id === state.activeThreadId);
  const session = thread?.cuemeshSessionId;
  const config = sessionChoiceId(catalog, kind, value);
  if (!thread || !session || !config || thread.isDraft || thread.running || thread.activeRunId || thread.runReview ||
      catalog.unconfirmed || value === (kind === 'model' ? catalog.currentModel : catalog.currentEffort) ||
      !state.cuemeshOnline || state.pendingApprovalsBySession[session]?.length ||
      state.pendingModelWrite || state.runtimeChangePending ||
      !cuemeshClient.isCurrentModelCatalog(catalog, thread.agentId, session)) {
    if (queued && value !== (kind === 'model' ? catalog.currentModel : catalog.currentEffort)) {
      logTelemetry({ category: 'thread', level: 'warn', action: 'agent.models', ok: false });
      read().showToast(i18n.t(kind === 'model' ? 'composer.modelChangeFailed' : 'composerPanel.effortFailed'));
    }
    return;
  }
  const revision = cuemeshClient.getConnectionRevision();
  const request = state.modelCatalogRequestId + 1;
  const owner = inputOwner(thread);
  const sameSession = () => {
    const now = read();
    return now.cuemeshOnline && now.activeThreadId === thread.id &&
      now.activeAgentId === state.activeAgentId &&
      revision === cuemeshClient.getConnectionRevision() &&
      matchesInputOwner(owner, now.threads.find(row => row.id === thread.id));
  };
  const current = () => sameSession() && read().modelCatalogRequestId === request && read().modelCatalog === catalog;
  let superseded = false;
  const fail = () => {
    logTelemetry({ category: 'thread', level: 'warn', action: 'agent.models', ok: false });
    read().showToast(i18n.t(kind === 'model' ? 'composer.modelChangeFailed' : 'composerPanel.effortFailed'));
  };
  const pending = new SessionChoice(request, thread.id, session, thread.agentId);
  changingSessionChoice = pending;
  let confirmed: SessionModelCatalog | undefined;
  const started = performance.now();
  write({ pendingModelWrite: thread.agentId, modelCatalogRequestId: request });
  try {
    if (queued) {
      const fresh = await cuemeshClient.discoverModelCatalog(thread.agentId, session);
      if (!current()) { superseded = true; return; }
      if (queued.expectedModel !== fresh.currentModel || queued.expectedEffort !== (fresh.currentEffort || null) ||
          sessionChoiceId(fresh, kind, value) !== config || !cuemeshClient.isCurrentModelCatalog(fresh, thread.agentId, session) ||
          read().pendingApprovalsBySession[session]?.length || read().runtimeChangePending ||
          read().threads.some(row => row.id === thread.id && (row.running || row.runReview || row.activeRunId))) {
        write({ modelCatalog: fresh });
        fail();
        return;
      }
    }
    const { catalog: receipt, resolvedDefault } = await cuemeshClient.changeSessionChoice(
      thread.agentId, session, config, value,
    );
    if (!current()) {
      superseded = true;
      return;
    }
    const updated = { ...receipt, preferenceScope: catalog.preferenceScope };
    const matched = confirmsSessionChoice(catalog, updated, kind, config, value, resolvedDefault);
    write(s => ({
      modelCatalog: updated,
      ...(matched && kind === 'model' && confirmedModelChange(s, revision, catalog, updated)),
    }));
    if (!matched) { fail(); return; }
    cuemeshClient.rememberModelSelection(updated, thread.agentId, session);
    confirmed = updated;
  } catch {
    if (current()) {
      write({ modelCatalog: { ...catalog, unconfirmed: true } });
      fail();
    } else {
      superseded = true;
    }
  } finally {
    if (changingSessionChoice === pending) {
      changingSessionChoice = undefined;
      if (read().pendingModelWrite === thread.agentId) write({ pendingModelWrite: null });
    }
    pending.finish(confirmed);
    logTelemetry({ category: 'thread', action: 'agent.models.write', ok: !!confirmed || superseded,
      durationMs: performance.now() - started, meta: { kind, superseded } });
    // A return visit can have read the session before the write committed.
    // Refresh only that session, without repeating the original mutation.
    if (superseded && sameSession()) await read().reloadActiveModels();
  }
  return confirmed;
}

function pendingCatalog(): SessionModelCatalog {
  return { source: 'run_options', models: [], currentModel: '', efforts: [], currentEffort: '',
    tiers: [], currentTier: 'standard' };
}

function dispatchCatalog(
  state: WorkbenchState, thread?: WorkbenchThread, plan?: EngineSelection,
): SessionModelCatalog | null {
  const recipient = thread?.agentId || state.activeAgentId || state.leadAgentId;
  const profile = state.cuemeshAgents.find(agent => agent.id === recipient);
  if (profile?.can_chat === false) {
    state.showToast(i18n.t('composer.chatUnsupported'));
    return null;
  }
  if (state.runtimeChangePending || state.pendingModelWrite === recipient || state.modelCatalog.refreshing ||
      pendingFor(state.pendingDestinationModel, engineOwner(thread, recipient, cuemeshClient.getConnectionRevision()))) {
    state.showToast(i18n.t('composer.modelPending'));
    return null;
  }
  if (plan) {
    if (plan.owner.agentId !== recipient || !['selected', 'confirmed'].includes(plan.status)) {
      state.showToast(i18n.t('runtimePicker.unverified'));
      return null;
    }
    // Use the confirmed engine catalog for this turn, never overwrite the source agent's settings.
    return { ...pendingCatalog(), currentModel: plan.model };
  }
  const catalog = resolveDispatchCatalog(state.modelCatalog, profile?.model);
  if (!catalog || !cuemeshClient.isCurrentModelCatalog(state.modelCatalog, recipient, thread?.cuemeshSessionId)) {
    state.showToast(i18n.t('composer.modelUnavailable'));
    return null;
  }
  const selectedBackend = resolveExecutionBackend({
    agentId: recipient,
    runtimes: state.cuemeshRuntimes,
    catalogBackend: catalog.preferenceScope?.backend,
    runtimeConfigBackend: state.runtimeConfig?.backend,
  });
  if (isIncompatibleModelBackendPair(catalog.currentModel, selectedBackend)) {
    state.showToast(i18n.t('composer.modelBackendMismatch'));
    return null;
  }
  return catalog;
}

export function canInheritEnginePermissions() {
  return resolveCurrentSurfaceSource() === 'desktop' &&
    usesManagedCueMeshOrigin(cuemeshClient.getBaseUrl());
}

/** This is a draft preference. Only a fresh, capable local session may apply it. */
export function draftPermissionChoice(state: Pick<WorkbenchState, 'permissionMode' | 'implicitPermissionMode'>) {
  if (state.implicitPermissionMode && canInheritEnginePermissions()) return 'inherit';
  return state.permissionMode === 'auto' ? 'workspace-write' : 'approval';
}

function localChatProvider(state: WorkbenchState, agentId: string, connection: number) {
  if (state.liveRosterRevision !== connection || !state.cuemeshOnline || state.runtimeChangePending ||
      resolveCurrentSurfaceSource() !== 'desktop' || !usesManagedCueMeshOrigin(cuemeshClient.getBaseUrl())) return;
  const entries = state.cuemeshRuntimes.filter(runtime => runtime.agent_id === agentId);
  if (entries.length !== 1) return;
  const runtime = entries[0] as AgentRuntime;
  const contract = resolveRuntimeProvider(runtime);
  const entry = runtime.entrypoints?.acp;
  if (contract?.execution === 'remote' || contract?.registered === false || entries[0].available === false ||
      !entry?.available || entry.configured === false || !['command', 'stdio'].includes(entry.transport ?? '')) return;
  return policyProviderForRuntime(state.cuemeshAgents.find(agent => agent.id === agentId) as Agent | undefined, runtime);
}

/** True when an empty personal timeline on a local managed provider can run
 * first-send policy initialization even while the shield's initial read is in flight. */
export function canInitializeEmptyPersonalTimeline(
  state: Pick<WorkbenchState, 'leadAgentId' | 'cuemeshAgents' | 'cuemeshRuntimes' | 'liveRosterRevision' | 'cuemeshOnline' | 'runtimeChangePending'>,
  thread: Pick<WorkbenchThread, 'isDraft' | 'agentId' | 'cuemeshSessionId' | 'turns' | 'running' | 'activeRunId'> | null | undefined,
  connection: number,
): boolean {
  if (!thread || thread.isDraft || thread.turns.length > 0 || thread.running || thread.activeRunId) return false;
  const { agentId, cuemeshSessionId: sessionId } = thread;
  return Boolean(
    sessionId &&
    agentId &&
    sessionId === personalProjectSession(agentId) &&
    agentId === state.leadAgentId &&
    localChatProvider(state as WorkbenchState, agentId, connection),
  );
}

async function initializeLocalChatPolicy(
  get: () => WorkbenchState, sessionId: string, agentId: string, connection: number, ownerCurrent = () => true,
) {
  const provider = localChatProvider(get(), agentId, connection);
  if (!provider) return;
  const selected = draftPermissionChoice(get());
  const current = () => ownerCurrent() && get().activeThreadId === sessionId && get().activeAgentId === agentId &&
    localChatProvider(get(), agentId, connection) === provider && draftPermissionChoice(get()) === selected;
  if (!current()) return;
  const policy = await useSessionPolicyStore.getState().initialize(
    { sessionId, agentId, connectionRevision: connection }, provider, selected, current,
  );
  if (current() && policy.error && policy.status !== 'unsupported') {
    get().showToast(policyFailureMessage(new SessionPolicyError(policy.error, policy.policy?.rejection_reason)));
  }
}

/** CueMesh creates the main timeline before the local draft lifecycle starts.
 * Only an explicit first send can initialize it. Opening history, replaying a
 * queue or receiving an incomplete timeline never changes its permissions. */
async function prepareEmptyTimeline(
  get: () => WorkbenchState, state: WorkbenchState, thread: WorkbenchThread, connection: number,
): Promise<boolean> {
  const { agentId, cuemeshSessionId: sessionId } = thread;
  const prior = useSessionPolicyStore.getState().state;
  if (prior.scope?.sessionId === sessionId && prior.scope.agentId === agentId &&
      prior.scope.connectionRevision === connection && prior.policy?.revision) return true;
  if (pendingDraftSubmissions.has(sessionId) || (prior.scope?.sessionId === sessionId && prior.status === 'saving')) return false;
  const owns = captureDraftGuard(state);
  const current = () => {
    const now = get();
    const active = now.threads.find(t => t.id === thread.id);
    return owns(now) && connection === cuemeshClient.getConnectionRevision() &&
      now.activeAgentId === agentId && now.leadAgentId === agentId && now.composerText === state.composerText &&
      now.composerRevision[thread.id] === state.composerRevision[thread.id] &&
      now.composerVoiceMeta === state.composerVoiceMeta && now.quotedSelection === state.quotedSelection &&
      now.pendingThreadRefs === state.pendingThreadRefs && now.pendingFeedRefs === state.pendingFeedRefs &&
      now.pendingDccRefs === state.pendingDccRefs && now.pendingSkillIds === state.pendingSkillIds &&
      now.pendingImages === state.pendingImages && now.pendingFiles === state.pendingFiles &&
      now.modelCatalog === state.modelCatalog && !now.pendingModelWrite && !now.runtimeChangePending &&
      !selectedEngine(now, connection) && !!active && !active.running && !active.activeRunId &&
      !active.runReview && !active.turns.length && !now.pendingApprovalsBySession[sessionId]?.length;
  };
  pendingDraftSubmissions.add(sessionId);
  try {
    const timeline = await cuemeshClient.getPersonalTimeline(agentId, { limit: 1 }).catch(() => null);
    // The shield's cold-start policy read (idle/loading -> ready at revision 0,
    // or idle/loading -> verified legacy 404) can replace the store snapshot
    // while this timeline request is in flight. Never relax transitions from
    // unavailable, revoked, conflict, or other error states.
    const scope = { sessionId, agentId, connectionRevision: connection };
    const priorCold = prior.status === 'idle' ||
      (prior.status === 'loading' && sameSessionPolicyScope(scope, prior.scope));
    const policy = useSessionPolicyStore.getState().state;
    const coldShieldRead = priorCold && sameSessionPolicyScope(scope, policy.scope) && (
      (policy.status === 'ready' && policy.policy?.revision === 0 &&
        policy.policy.session_id === sessionId &&
        (policy.policy.sync_state === 'declared' || policy.policy.sync_state === 'effective') &&
        !policy.policy.configured && !policy.policy.desired) ||
      (policy.status === 'unsupported' && policy.error === 'legacy' && !policy.policy)
    );
    if (!current() || (policy !== prior && !coldShieldRead)) return false;
    if (!timeline || timeline.session?.id !== sessionId || timeline.session.agent_id !== agentId ||
        timeline.session.status !== 'open' || timeline.total_messages !== 0 || timeline.has_more !== false ||
        !Array.isArray(timeline.messages) || timeline.messages.length) return true;
    if (policy.status === 'unsupported' && policy.error === 'legacy' && !policy.policy) return current();
    await initializeLocalChatPolicy(get, sessionId, agentId, connection, current);
    const initialized = useSessionPolicyStore.getState().state;
    return current() && initialized.scope?.sessionId === sessionId && initialized.scope.agentId === agentId &&
      initialized.scope.connectionRevision === connection && ['ready', 'unsupported'].includes(initialized.status);
  } finally {
    pendingDraftSubmissions.delete(sessionId);
  }
}

function captureDispatchPolicy(
  state: WorkbenchState, thread: WorkbenchThread, connection: number, draft = false,
  foreground?: { verify(current: () => boolean): Promise<void> },
) {
  const { id, agentId, cuemeshSessionId: sessionId } = thread;
  const runtime = (s: WorkbenchState) => s.cuemeshRuntimes.find(r => r.agent_id === agentId) as AgentRuntime | undefined;
  const providerOf = (s: WorkbenchState) => policyProviderForRuntime(
    s.cuemeshAgents.find(a => a.id === agentId) as Agent | undefined, runtime(s),
  );
  const entry = runtime(state)?.entrypoints?.acp;
  const provider = providerOf(state);
  const selected = useSessionPolicyStore.getState().state;
  const scoped = selected.scope?.sessionId === sessionId;
  const scopeGuard = scoped && selected.scope ? captureSessionPolicyGuard(selected.scope) : null;
  let observed = scoped ? selected.policy : null;
  const isCurrent = () => {
    const now = useWorkbenchStore.getState();
    const policy = useSessionPolicyStore.getState().state;
    const active = runtime(now)?.entrypoints?.acp;
    const policyCurrent = foreground
      ? policy === selected
      : scoped
        ? Boolean(scopeGuard?.())
        : policy === selected || policy.scope?.sessionId !== sessionId;
    // An admitted send can finish on its original thread while the operator browses elsewhere.
    return connection === cuemeshClient.getConnectionRevision() &&
      now.permissionMode === state.permissionMode && !now.runtimeChangePending && providerOf(now) === provider &&
      active?.protocol === entry?.protocol && active?.transport === entry?.transport &&
      now.threads.some(t => t.id === id && t.agentId === agentId && t.cuemeshSessionId === sessionId) &&
      (!scoped || (selected.scope.agentId === agentId && selected.scope.connectionRevision === connection)) &&
      policyCurrent;
  };
  return {
    isCurrent,
    async refreshAfterTurn(forceForFailure = false) {
      // Native readback advances the revision even when the saved choice is unchanged.
      if (scoped && selected.status === 'ready' && useWorkbenchStore.getState().activeThreadId === id && isCurrent()) {
        await useSessionPolicyStore.getState().load(selected.scope);
        return;
      }
      // A newly materialized draft or cold-start turn can fail asynchronously
      // after native readback rejects an extra writable root. Read the bound
      // policy once on failure so the card can classify the closed denial code.
      if (forceForFailure) {
        const scope = sessionPolicyScope(sessionId, agentId);
        const now = useWorkbenchStore.getState();
        const active = now.threads.find(t => t.id === id);
        const nowPolicy = useSessionPolicyStore.getState().state;
        const alreadyScopedReady = Boolean(
          scope && sameSessionPolicyScope(nowPolicy.scope, scope) && nowPolicy.status === 'ready',
        );
        if (scope && scope.connectionRevision === connection && now.activeThreadId === id &&
            active?.agentId === agentId && active.cuemeshSessionId === sessionId &&
            (alreadyScopedReady || localChatProvider(now, agentId, connection))) {
          await useSessionPolicyStore.getState().load(scope);
        }
      }
    },
    async resolve(engineChange = false) {
      if (!isCurrent()) throw new SessionPolicyError('stale');
      if (foreground) {
        if (draft || !scoped || !observed || observed.provider !== provider) throw new SessionPolicyError('stale');
        await foreground.verify(isCurrent);
        // The saved native policy is authoritative. Never send a legacy mode or an elevated run option.
        return undefined;
      }
      const result = await resolveSessionPolicyForDispatch({
        client: cuemeshClient, sessionId, agentId, provider, permissionMode: state.permissionMode, observed, isCurrent,
      });
      if (includesFullAccess(result.policy) || (engineChange && result.source === 'legacy')) {
        throw new SessionPolicyError('unsafe');
      }
      observed = result.policy;
      // A newly materialized draft can carry its local choice only before any session grant exists.
      if (draft && !scoped && result.policy?.revision === 0 && result.policy.sync_state === 'declared' &&
          !result.policy.configured && !result.policy.desired && !result.policy.effective) {
        return localPermissionMode(state.permissionMode);
      }
      return result.permission_mode;
    },
  };
}

function applyScopedRootDenialToFailedTurn(
  set: (fn: (s: WorkbenchState) => Partial<WorkbenchState>) => void,
  threadId: string,
  sessionId: string,
  agentId: string,
  turnId: string,
  runId: string,
  connection: number,
) {
  const refreshed = useSessionPolicyStore.getState().state;
  const scope = { sessionId, agentId, connectionRevision: connection };
  if (
    !sameSessionPolicyScope(refreshed.scope, scope) ||
    !policyMatchesRootDenialRun(refreshed.policy, sessionId, runId)
  ) return;
  set((s) => ({
    threads: s.threads.map((t) => {
      if (t.id !== threadId || t.cuemeshSessionId !== sessionId || t.agentId !== agentId) return t;
      if (currentRunReview(t)) return t;
      let changed = false;
      const turns = t.turns.map((tr) => {
        if (
          tr.id !== turnId ||
          tr.runId !== runId ||
          tr.streaming ||
          tr.runStatus !== 'failed' ||
          tr.errorText === WORKSPACE_ROOT_DENIED_CODE ||
          !canAdoptScopedRootDenial({
            errorText: tr.errorText,
            failedStepTexts: actionableFailedStepTexts(tr),
          })
        ) {
          return tr;
        }
        changed = true;
        persistRunTrace(tr.runId, {
          agentRequestId: tr.agentRequestId,
          sessionId: t.cuemeshSessionId,
          thoughtDurationSec: tr.thoughtDurationSec,
          steps: tr.steps,
          modelUsed: tr.modelUsed,
          effortUsed: tr.effortUsed,
          errorText: WORKSPACE_ROOT_DENIED_CODE,
          failedAtMs: tr.failedAtMs,
          runStatus: tr.runStatus,
        });
        return { ...tr, errorText: WORKSPACE_ROOT_DENIED_CODE };
      });
      return changed ? { ...t, turns } : t;
    }),
  }));
}

function dccInventoryFailedMessage() {
  return i18n.t('chat.dccInventoryFailed', {
    defaultValue: i18n.language?.startsWith('zh') ? '无法查询 DCC 实例，请检查连接后重试。' :
      'Could not check DCC instances. Check the connection and try again.',
  });
}

function localSendNotice(error: unknown): string | undefined {
  if (error instanceof SessionPolicyError) return policyFailureMessage(error);
  if (error instanceof EngineSelectionError) {
    return i18n.t('runtimePicker.' + (error.code === 'not-confirmed' ? 'uncertain' : error.code));
  }
  if (!(error instanceof Error)) return;
  return [
    dccInventoryFailedMessage(), i18n.t('chat.dccTargetUnavailable'), i18n.t('chat.attachments.uploadFailed'),
    i18n.t('conversationNav.connectionChanged'), i18n.t('runtimePicker.uncertain'),
  ].find(notice => notice === error.message);
}

function policyFailureMessage(error: SessionPolicyError) {
  if (error.code === 'unsafe') return blockedFullAccessMessage();
  if (error.reason === WORKSPACE_ROOT_DENIED_CODE) return i18n.t('chat.failure.workspaceRootDeniedHint');
  return i18n.t('executionPolicy.status.' + error.code, 'Could not confirm session permissions.');
}

export const PRESENTATION_EXT_RE = /\.(?:pptx?|potx|odp)$/i;
const LOCAL_API_MEDIA_RE = /^(?:https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?)?\/api\/(?:media|image-preview)(?:[/?#]|$)/i;
const RELATIVE_DIRECT_RESOURCE_RE = /^\/(?:api\/(?:media|image-preview)(?:[/?#]|$)|artifacts\/)/i;
const VIDEO_EXT_RE = /\.(?:mp4|webm|mov|m4v)(?:$|[?#])/i;

function resolveDirectResourcePathTarget(url: string): string {
  if (/^data:/i.test(url)) return '';
  try {
    const parsed = new URL(url, 'http://127.0.0.1');
    const queryPath = parsed.searchParams.get('path');
    if (queryPath) return queryPath.replace(/\\/g, '/');
    try {
      return decodeURIComponent(parsed.pathname).replace(/\\/g, '/');
    } catch {
      return parsed.pathname.replace(/\\/g, '/');
    }
  } catch {
    return url.split(/[?#]/)[0].replace(/\\/g, '/');
  }
}

function resolveDirectResourceUrl(rawUrl: string): {
  isRemoteOrData: boolean;
  isRelativeDirect: boolean;
  cleanUrl: string;
  targetPath: string;
  resolvedUrl: string;
} {
  const isRemoteOrData = /^https?:\/\//i.test(rawUrl) || rawUrl.startsWith('data:');
  const isRelativeDirect = RELATIVE_DIRECT_RESOURCE_RE.test(rawUrl);
  const cleanUrl =
    isRemoteOrData || isRelativeDirect
      ? rawUrl
      : normalizeWorkspaceFileRequest(rawUrl).path || rawUrl;
  const targetPath =
    isRemoteOrData || isRelativeDirect
      ? resolveDirectResourcePathTarget(cleanUrl)
      : cleanUrl.replace(/\\/g, '/');
  const bridgeOrigin = !isRemoteOrData ? resolveLocalStudioBridgeOrigin() : null;
  const resolvedUrl = isRemoteOrData
    ? cleanUrl
    : isRelativeDirect
      ? `${bridgeOrigin || ''}${cleanUrl}`
      : bridgeOrigin
        ? `${bridgeOrigin}/api/media?path=${encodeURIComponent(cleanUrl)}`
        : resolveWorkspaceStreamUrl(cleanUrl);
  return { isRemoteOrData, isRelativeDirect, cleanUrl, targetPath, resolvedUrl };
}

function resolveDirectResourceTitle(targetPath: string, fallback: string): string {
  const name = targetPath.split(/[?#]/)[0].split('/').filter(Boolean).pop();
  return name || fallback;
}

/**
 * Classify explicit direct media/presentation URLs without intercepting local
 * relative, ellipsis-truncated, or filesystem workspace paths.
 */
export function classifyDirectResourceUrl(rawInput: string): 'presentation' | 'media' | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;
  if (/^data:image\//i.test(trimmed)) return 'media';
  if (LOCAL_API_MEDIA_RE.test(trimmed)) {
    try {
      const parsed = new URL(trimmed, 'http://127.0.0.1');
      const targetPath = (parsed.searchParams.get('path') || parsed.pathname).replace(/\\/g, '/');
      if (PRESENTATION_EXT_RE.test(targetPath)) return 'presentation';
    } catch {
      return 'media';
    }
    return 'media';
  }
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      if (PRESENTATION_EXT_RE.test(parsed.pathname)) return 'presentation';
    } catch {
      return null;
    }
  }
  return null;
}

let htmlOpenGeneration = 0;

function htmlPaneOwner(state: WorkbenchState) {
  const thread = state.threads.find(item => item.id === state.activeThreadId);
  return JSON.stringify([
    state.activeThreadId, state.activeAgentId, thread?.cuemeshSessionId, thread?.agentId,
    thread ? thread.worktreePath : state.draftWorktreePath,
    thread ? thread.projectDir : state.draftProjectDir,
  ]);
}

// After publication, only this exact file in the active pane can refresh its static preview.
function htmlPaneScope(get: () => WorkbenchState, path: string) {
  const ticket = ++htmlOpenGeneration;
  const owner = htmlPaneOwner(get());
  const { activeRightTabId, railView } = get();
  let issued: LoadedWorkspaceFile | undefined;
  return {
    current() {
      const state = get();
      if (htmlPaneOwner(state) !== owner) return false;
      if (!issued) return ticket === htmlOpenGeneration && state.activeRightTabId === activeRightTabId &&
        state.railView === railView;
      return state.loadedFiles[path] === issued && state.rightTabs.some(tab =>
        tab.id === state.activeRightTabId && tab.kind === 'asset' && tab.filePath === path);
    },
    bind(file: LoadedWorkspaceFile) { issued = file; },
  };
}

// The canonical lazy launcher tab. Kept as a factory so a closed Magpie tab
// can be rebuilt with the exact same shape on reopen.
function magpieLauncherTab(): RightTab {
  return {
    id: 'tab-magpie',
    fav: '✦',
    favBg: '#27231e',
    title: 'Magpie',
    kind: 'newtab',
  };
}

let nextMediaRequestToken = 0;
const latestMediaRequestByPath = new Map<string, number>();

export const useWorkbenchStore = create<WorkbenchState>((set, get) => ({
  railView: 'home',
  navHistory: initialNav.entries,
  navHistoryIndex: initialNav.index,
  sidebarCollapsed: !initialChrome.sidebarOpen,
  rightPaneCollapsed: !initialChrome.rightPaneOpen,

  workspaceMode: initialWorkspaceMode,
  layoutOverrides: initialLayoutOverrides,
  pinnedBotIds: Array.isArray(initialPrefs.pinnedBotIds)
    ? initialPrefs.pinnedBotIds
    : ['voxy-lead'],
  hiddenBotIds: Array.isArray(initialPrefs.hiddenBotIds) ? initialPrefs.hiddenBotIds : [],
  botSections: Array.isArray(initialPrefs.botSections) ? initialPrefs.botSections : [],
  spacesArtifacts: [],
  spacesLoading: false,
  goalsPanelOpen: false,

  skin: initialPrefs.skin ?? readCompanionSkin(true, agentSkin(initialLead, hostProfile)),
  theme: initialTheme,
  themePreference: initialThemePreference,
  brightness: initialBrightness,
  chatSkin: initialChatSkin,
  chatFont: initialChatFont,
  chatTextSize: initialChatTextSize,
  reasoningDisplayMode: initialReasoningDisplayMode,
  reasoningDisplayModeExplicit: isConversationDisplay(initialPrefs.reasoningDisplayMode) &&
    (initialPrefs.reasoningDisplayModeExplicit === true || (initialPrefs.reasoningDisplayModeExplicit == null &&
      initialReasoningDisplayMode !== initialEffectiveLayout.recommendedReasoningMode)),
  locale: initialLocale,
  oraPhase: 'idle',
  runActivity: new Map(),
  petWindowOpen: false,

  voiceEngine: initialPrefs.voiceEngine ?? 'codex-openai',
  openAiApiKey: initialPrefs.openAiApiKey ?? '',
  autoSpeakReplies: false,
  voiceListening: false,

  cuemeshOnline: false,
  cuemeshError: null,
  cuemeshAgents: Array.isArray(initialBootstrapCache.agents)
    ? initialBootstrapCache.agents.map((agent) =>
        agent.id === 'voxy-lead' ? { ...agent, name: buddyName(agent.name) } : agent)
    : [],
  cuemeshRuntimes: [],
  preferredAssistantId: initialPrefs.activeAgentId ?? initialPrefs.leadAgentId,
  cuemeshRuntimeDiscovery: [],
  cuemeshRuntimeDiscoveryPending: false,
  leadAgentId: initialLeadId,
  activeAgentId: initialPrefs.activeAgentId ?? initialBootstrapCache.activeAgentId ?? 'voxy-lead',
  modelCatalog: { ...pendingCatalog(), source: 'default' },
  modelChanges: [],
  modelCatalogRequestId: 0,
  pendingModelWrite: null,
  runtimeChangePending: false,
  permissionMode: initialPrefs.permissionMode === 'auto' ? 'auto' : 'approval',
  implicitPermissionMode: readPermissionPreference() === undefined,
  persistentMode: loadContinuousExecution(),
  composerStatusOpen: false,
  runCapabilities: { persistent: false },

  specialistModalOpen: false,
  botDrawerAgentId: null,
  botBindings: initialLocalBindings,
  cuemeshBots: [],

  ecosystem: null,
  detectedAgents: [],
  plugins: [],
  remoteRegistryPlugins: [],
  activePluginDetailId: null,
  skills: [],
  hydratedSkills: {},
  instances: [],
  runningDccWindows: [],
  activeBoundDccId: null,

  threads: initialCachedThreads,
  activeThreadId: initialCachedThreads[0]?.id ?? null,
  newChatThreadId: null,
  sidebarQuery: '',
  pendingApprovalsBySession: {},
  resolvingApprovalIds: {},

  composerText: '',
  composerVoiceMeta: null,
  composerFocusSeq: 0,
  composerFocusConsumedSeq: 0,
  draftsByThreadId: {},
  voiceDraftsByThreadId: {},
  stagedImageHandoffs: [],
  composerRevision: {},
  draftGeneration: 0,
  quotedSelection: null,
  pendingFiles: [],
  pendingImages: [],
  attachmentDrafts: {},
  pendingFeedRefs: [],
  pendingThreadRefs: [],
  pendingDccRefs: [],
  pendingDccBindings: {},
  pendingSkillIds: [],
  pendingScopedSkills: [],
  queuedPrompts: [],
  filePickerOpen: false,
  workspaceFiles: [],
  loadedFiles: {},
  gitDiff: {
    branch: 'main',
    totalAdded: 0,
    totalRemoved: 0,
    files: [],
    patchPreview: '',
  },

  rightTabs: [
    {
      id: 'tab-diff',
      fav: '±',
      favBg: '#1c2c24',
      title: 'Changes',
      kind: 'diff',
    },
    magpieLauncherTab(),
    {
      id: 'tab-newtab',
      fav: '+',
      favBg: '#23252d',
      title: '新标签页',
      kind: 'newtab',
    },
  ],
  activeRightTabId: 'tab-diff',
  diffTabRequested: false,
  autoFollowDccViewport: true,
  browserAddressInput: resolveCueMeshOrigin(),
  lightboxImageUrl: null,

  agentAffinities: initialPrefs.agentAffinities ?? {
    'voxy-lead': { mode: 'auto' },
    'codex-lead': { mode: 'auto' },
    'maya-cloth-rig': { mode: 'pinned', dccApp: 'maya', version: '2027' },
    'houdini-fx-fracture': { mode: 'pinned', dccApp: 'houdini', version: '21.0' },
    'unreal-assembly-light': { mode: 'pinned', dccApp: 'unreal', version: '5.7.4' },
  },

  sceneOutlinerDcc: 'maya',
  sceneOutlinerObjects: [],
  sceneOutlinerRequestId: 0,
  sceneOutlinerLoading: false,
  activeSelectedSceneUri: null,
  selectingSceneUri: null,

  dccSetupTargetId: null,
  dccSetupStatuses: {},
  dccSetupLoading: false,
  dccSetupInstalling: false,
  dccSetupLastResult: null,

  automations: [],

  topBannerCustomText: initialPrefs.topBannerCustomText ?? '',
  bootstrapPhase: 'starting',
  overlayOcclusionCount: 0,
  activeBuddyDispatches: {},
  importModalOpen: false,
  draftProjectDir: '',
  draftGitBranch: '',
  draftWorktreePath: '',
  topBannerVisible: false,
  customQuickPrompts: initialPrefs.customQuickPrompts ?? [],
  pluginsCategoryFilter: 'all',
  customizeSection: 'plugins',
  needsYouCount: 0,
  runtimeConfig: null,

  personalHasMore: false,
  personalHistoryLoading: false,
  personalEarliestSeq: null,
  personalTotalMessages: 0,
  personalEpisodes: [],
  personalMemoryGauge: null,
  personalMemory: null,
  externalMemories: [],
  ...feedSnapshot(),

  agentProfileOpen: false,
  agentProfileTab: 'activity',
  activeLanes: [],
  traceLogs: [],
  traceLogFile: '',
  traceLogCategory: 'all',

  toastMessage: null,
  lastCaptureAckMs: null,
  snapshotGates: [],

  setRailView: (railView) =>
    set((s) => {
      const nextNav = pushNavHistory(
        { entries: s.navHistory, index: s.navHistoryIndex },
        { railView, threadId: s.activeThreadId || null },
      );
      return {
        railView,
        navHistory: nextNav.entries,
        navHistoryIndex: nextNav.index,
      };
    }),

  navigateBack: async () => {
    const s = get();
    const stepped = stepNavHistory({ entries: s.navHistory, index: s.navHistoryIndex }, -1);
    if (!stepped) return;
    set({
      navHistory: stepped.state.entries,
      navHistoryIndex: stepped.state.index,
      railView: stepped.entry.railView,
    });
    if (
      stepped.entry.railView === 'home' &&
      stepped.entry.threadId &&
      stepped.entry.threadId !== get().activeThreadId &&
      get().threads.some((t) => t.id === stepped.entry.threadId)
    ) {
      // Do not restore the pre-load snapshot: selectThread's own nav push is a
      // no-op here, and an older completion must not overwrite newer navigation.
      await get().selectThread(stepped.entry.threadId);
    }
  },

  navigateForward: async () => {
    const s = get();
    const stepped = stepNavHistory({ entries: s.navHistory, index: s.navHistoryIndex }, 1);
    if (!stepped) return;
    set({
      navHistory: stepped.state.entries,
      navHistoryIndex: stepped.state.index,
      railView: stepped.entry.railView,
    });
    if (
      stepped.entry.railView === 'home' &&
      stepped.entry.threadId &&
      stepped.entry.threadId !== get().activeThreadId &&
      get().threads.some((t) => t.id === stepped.entry.threadId)
    ) {
      // Do not restore the pre-load snapshot: selectThread's own nav push is a
      // no-op here, and an older completion must not overwrite newer navigation.
      await get().selectThread(stepped.entry.threadId);
    }
  },

  setWorkspaceMode: (workspaceMode, options) => {
    const applyDefaults = options?.applyDefaults !== false;
    const preset = resolveWorkspaceModePreset(workspaceMode);
    const canonicalMode = preset.id;
    const nextOverrides: WorkspaceLayoutOverrides = applyDefaults ? {} : get().layoutOverrides;
    const effective = resolveEffectiveLayoutConfig(canonicalMode, nextOverrides);
    const nextChatSkin = applyDefaults ? effective.recommendedChatSkin : get().chatSkin;
    const nextReasoning = applyDefaults && !get().reasoningDisplayModeExplicit
      ? effective.recommendedReasoningMode
      : get().reasoningDisplayMode;

    savePrefs({
      workspaceMode: canonicalMode,
      layoutOverrides: nextOverrides,
      chatSkin: nextChatSkin,
      reasoningDisplayMode: nextReasoning,
      reasoningDisplayModeExplicit: get().reasoningDisplayModeExplicit,
    });
    applyDocumentAppearance(
      get().theme,
      get().brightness,
      nextChatSkin,
      get().chatFont,
      canonicalMode,
    );

    const chrome = chatChrome(effective, nextOverrides);
    set({
      workspaceMode: canonicalMode,
      layoutOverrides: nextOverrides,
      chatSkin: nextChatSkin,
      reasoningDisplayMode: nextReasoning,
      sidebarCollapsed: !chrome.sidebarOpen,
      rightPaneCollapsed: !chrome.rightPaneOpen,
    });
    get().showToast(`已切换至「${preset.name}」交互模式`);
  },

  updateLayoutOverride: (patch) => {
    const nextOverrides: WorkspaceLayoutOverrides = {
      ...get().layoutOverrides,
      ...patch,
    };
    savePrefs({ layoutOverrides: nextOverrides });
    const effective = resolveEffectiveLayoutConfig(get().workspaceMode, nextOverrides);
    const chrome = chatChrome(effective, nextOverrides);
    const nextState: Partial<WorkbenchState> = { layoutOverrides: nextOverrides };
    if ('chatLayout' in patch || (chrome.minimal ? 'minimalSidebarOpen' in patch : 'defaultSidebarOpen' in patch)) {
      nextState.sidebarCollapsed = !chrome.sidebarOpen;
    }
    if ('chatLayout' in patch || (chrome.minimal ? 'minimalRightPaneOpen' in patch : 'defaultRightPaneOpen' in patch)) {
      nextState.rightPaneCollapsed = !chrome.rightPaneOpen;
      nextState.diffTabRequested = false;
    }
    if (patch.recommendedChatSkin) {
      nextState.chatSkin = patch.recommendedChatSkin;
      savePrefs({ chatSkin: patch.recommendedChatSkin });
      applyDocumentAppearance(
        get().theme,
        get().brightness,
        patch.recommendedChatSkin,
        get().chatFont,
        get().workspaceMode,
      );
    }
    set(nextState);
  },

  resetLayoutOverrides: () => {
    const mode = get().workspaceMode;
    get().setWorkspaceMode(mode, { applyDefaults: true });
  },

  refreshSpacesArtifacts: async () => {
    set({ spacesLoading: true });
    try {
      const list = await listMagpieArtifacts({ limit: 24 });
      set({ spacesArtifacts: list, spacesLoading: false });
    } catch {
      set({ spacesLoading: false });
    }
  },

  setGoalsPanelOpen: (goalsPanelOpen) => set({ goalsPanelOpen }),

  togglePinBot: (agentId) => {
    const current = get().pinnedBotIds;
    const exists = current.includes(agentId);
    const pinnedBotIds = exists
      ? current.filter((id) => id !== agentId)
      : [...current, agentId];
    savePrefs({ pinnedBotIds });
    set({ pinnedBotIds });
  },

  toggleHideBot: (agentId) => {
    if (agentId === get().leadAgentId) {
      get().showToast('主个人智能体不可隐藏');
      return;
    }
    const current = get().hiddenBotIds;
    const exists = current.includes(agentId);
    const hiddenBotIds = exists
      ? current.filter((id) => id !== agentId)
      : [...current, agentId];
    savePrefs({ hiddenBotIds });
    set({ hiddenBotIds });
    get().showToast(exists ? '已在侧边栏恢复显示该 Bot' : '已从侧边栏隐藏（历史与定时任务保留）');
  },

  createBotSection: (rawName, initialBotId) => {
    const name = rawName.trim();
    if (!name) return;
    const id = `sec_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const existing = get().botSections.map((sec) =>
      initialBotId
        ? { ...sec, botIds: sec.botIds.filter((bid) => bid !== initialBotId) }
        : sec,
    );
    const botSections: BotSectionGroup[] = [
      ...existing,
      { id, name, botIds: initialBotId ? [initialBotId] : [], collapsed: false },
    ];
    savePrefs({ botSections });
    set({ botSections });
    get().showToast(`已创建分组「${name}」`);
  },

  moveBotToSection: (agentId, sectionId) => {
    const botSections = get().botSections.map((sec) => {
      const cleaned = sec.botIds.filter((id) => id !== agentId);
      if (sectionId && sec.id === sectionId) {
        return { ...sec, botIds: [...cleaned, agentId] };
      }
      return { ...sec, botIds: cleaned };
    });
    savePrefs({ botSections });
    set({ botSections });
  },

  toggleBotSectionCollapsed: (sectionId) => {
    const botSections = get().botSections.map((sec) =>
      sec.id === sectionId ? { ...sec, collapsed: !sec.collapsed } : sec,
    );
    savePrefs({ botSections });
    set({ botSections });
  },

  deleteBotSection: (sectionId) => {
    const botSections = get().botSections.filter((sec) => sec.id !== sectionId);
    savePrefs({ botSections });
    set({ botSections });
  },

  updateAgentProfileDetails: async (agentId, profile) => {
    try {
      await cuemeshClient.updateAgentProfile(agentId, profile);
      const agents = await cuemeshClient.listAgents().catch(() => get().cuemeshAgents);
      set({ cuemeshAgents: agents });
      if (agentId === get().leadAgentId && profile.name.trim()) {
        await get().saveRuntimeConfig({ agentName: profile.name.trim() });
      }
      get().showToast(`已保存 ${profile.name || agentId} 角色配置`);
    } catch (err) {
      get().showToast(err instanceof Error ? err.message : String(err));
    }
  },

  toggleSidebar: () => set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),
  toggleRightPane: () => set((s) => ({ rightPaneCollapsed: !s.rightPaneCollapsed })),
  setSidebarCollapsed: (collapsed) => set({ sidebarCollapsed: Boolean(collapsed) }),
  setRightPaneCollapsed: (collapsed) => set({ rightPaneCollapsed: Boolean(collapsed) }),

  setSkin: (skin) => {
    savePrefs({ skin });
    set({ skin });
    void emitBuddyEvent({ type: 'skin_changed', skin });
  },

  setTheme: (theme) => {
    const mutationSeq = cancelPendingThemeUpdate();
    savePrefs({ theme, themePreference: theme });
    applyDocumentAppearance(
      theme,
      get().brightness,
      get().chatSkin,
      get().chatFont,
      get().workspaceMode,
    );
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      pendingThemeRafId = window.requestAnimationFrame(() => {
        pendingThemeRafId = null;
        if (mutationSeq !== themeMutationSeq) return;
        set({ theme, themePreference: theme });
      });
    } else {
      set({ theme, themePreference: theme });
    }
  },

  setThemePreference: (preference) => {
    cancelPendingThemeUpdate();
    const effectiveTheme = resolveEffectiveTheme(preference);
    const saved = savePrefs({ themePreference: preference, theme: effectiveTheme });
    applyDocumentAppearance(
      effectiveTheme,
      get().brightness,
      get().chatSkin,
      get().chatFont,
      get().workspaceMode,
    );
    set({ themePreference: preference, theme: effectiveTheme });
    return {
      preference,
      effectiveTheme,
      source: preference === 'system' ? 'system' : 'user',
      saved,
    };
  },

  syncSystemTheme: (prefersLight) => {
    const current = get();
    if (current.themePreference !== 'system') {
      return current.theme;
    }
    cancelPendingThemeUpdate();
    const effectiveTheme = resolveEffectiveTheme('system', prefersLight);
    savePrefs({ themePreference: 'system', theme: effectiveTheme });
    applyDocumentAppearance(
      effectiveTheme,
      current.brightness,
      current.chatSkin,
      current.chatFont,
      current.workspaceMode,
    );
    set({ theme: effectiveTheme });
    return effectiveTheme;
  },

  getAppearanceState: () => {
    const current = get();
    return {
      preference: current.themePreference,
      effectiveTheme: current.theme,
      source: current.themePreference === 'system' ? 'system' : 'user',
    };
  },

  setBrightness: (brightness) => {
    const clamped = Math.max(0.85, Math.min(1.15, brightness));
    savePrefs({ brightness: clamped });
    applyDocumentAppearance(
      get().theme,
      clamped,
      get().chatSkin,
      get().chatFont,
      get().workspaceMode,
    );
    set({ brightness: clamped });
  },

  setChatSkin: (chatSkin) => {
    savePrefs({ chatSkin });
    applyDocumentAppearance(
      get().theme,
      get().brightness,
      chatSkin,
      get().chatFont,
      get().workspaceMode,
    );
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(() => set({ chatSkin }));
    } else {
      set({ chatSkin });
    }
  },

  setChatFont: (chatFont) => {
    savePrefs({ chatFont });
    applyDocumentAppearance(
      get().theme,
      get().brightness,
      get().chatSkin,
      chatFont,
      get().workspaceMode,
    );
    set({ chatFont });
  },

  setChatTextSize: (chatTextSize) => {
    savePrefs({ chatTextSize });
    set({ chatTextSize });
  },

  setReasoningDisplayMode: (reasoningDisplayMode, options) => {
    if (!isConversationDisplay(reasoningDisplayMode)) return;
    const saved = savePrefs({ reasoningDisplayMode, reasoningDisplayModeExplicit: true });
    if (options?.requirePersistence && (!saved || readSavedConversationDisplay() !== reasoningDisplayMode)) return;
    set({ reasoningDisplayMode, reasoningDisplayModeExplicit: true });
  },

  setLocale: (rawLocale) => {
    const locale = normalizeLocaleCode(rawLocale);
    savePrefs({ locale });
    void setAppLocale(locale);
    set({ locale });
    void emitBuddyEvent({ type: 'locale_changed', locale });
    const meta = getLocaleMeta(locale);
    get().showToast(i18n.t('toast.switchedLanguage', { name: meta.nativeName }));
  },

  setVoiceEngine: (voiceEngine) => {
    savePrefs({ voiceEngine });
    set({ voiceEngine });
  },

  setOpenAiApiKey: (openAiApiKey) => {
    savePrefs({ openAiApiKey });
    set({ openAiApiKey });
  },

  setAutoSpeakReplies: (autoSpeakReplies) => set({ autoSpeakReplies }),
  setVoiceListening: (voiceListening) => set({ voiceListening }),

  setPermissionMode: (preference) => {
    const permissionMode = preference === 'auto' ? 'auto' : 'approval';
    savePrefs({ permissionMode: preference });
    set({ permissionMode, implicitPermissionMode: preference === 'inherit' });
    notifyWorkbenchPermissionMode(permissionMode);
  },

  setPersistentMode: (persistentMode) => {
    try {
      if (typeof window !== 'undefined') {
        window.localStorage.setItem('dcc.execution.continuous', persistentMode ? '1' : '0');
      }
    } catch {
      // Ignore storage quota errors.
    }
    set({ persistentMode });
    const policy = describeRunPolicy(persistentMode, get().runCapabilities);
    if (policy === 'unsupported') {
      get().showToast(i18n.t('chat.persistentUnsupportedHint'));
    }
  },

  setComposerStatusOpen: (composerStatusOpen) => set({ composerStatusOpen }),
  showToast: (msg) => {
    set({ toastMessage: msg });
    if (typeof window !== 'undefined') {
      window.setTimeout(() => {
        if (get().toastMessage === msg) {
          set({ toastMessage: null });
        }
      }, 3200);
    }
  },

  bootstrapEcosystem: async () => {
    const epoch = ++bootstrapEpoch;
    ++sessionRefreshEpoch;
    const previousRoster = get().liveRosterRevision;
    set({ liveRosterRevision: undefined, bootstrapPhase: get().threads.length > 0 ? 'syncing' : 'starting' });
    let eco = await getEcosystemStatus().catch(() => null);
    if (eco) set({ ecosystem: eco });

    // Inventory is best-effort and never gates the conversation.
    void scanLocalAgents()
      .then((localAgents) => set({ detectedAgents: localAgents }))
      .catch(() => {});

    // Wait briefly on Tauri cold start if embedded in-process CueMesh is finishing SQLite migration
    if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window && !eco?.cuemesh?.online) {
      for (let attempt = 0; attempt < 16 && !eco?.cuemesh?.online; attempt += 1) {
        await new Promise<void>((resolve) => window.setTimeout(resolve, 250));
        eco = await getEcosystemStatus().catch(() => null);
        if (eco) set({ ecosystem: eco });
      }
    }

    // 1. Connect to REAL CueMesh server (http://127.0.0.1:7474)
    let rosterRevision: number | null = null;
    try {
      rosterRevision = cuemeshClient.getConnectionRevision();
      const runtime = await cuemeshClient.getRuntime();
      if (cuemeshClient.getConnectionRevision() !== rosterRevision) return;
      set({ runCapabilities: resolveRunCapabilities(runtime) });
      const [agents, runtimeData, rawSessions, botBindings, bots] = await Promise.all([
        cuemeshClient.listAgents(),
        cuemeshClient.listRuntimes().catch(() => ({
          inventory: undefined,
          runtimes: [],
          installedCommands: [],
          runtimeDiscovery: [],
          discoveryPending: false,
        })),
        cuemeshClient.listSessions().catch(() => []),
        readChannelBindings().catch(() => []),
        cuemeshClient.listBots().catch(() => []),
      ]);

      if (epoch !== bootstrapEpoch || cuemeshClient.getConnectionRevision() !== rosterRevision) return;
      if (!await validSessionIndex(rawSessions, cuemeshClient, rosterRevision)) throw new Error(i18n.t('chat.failure.notReady'));
      const { lead: preferredLead, active: preferredActive } = startupAgents(agents, loadPrefs());

      // 1a. Hydrate canonical Personal Agent Infinite Timeline (`personal_<lead>`)
      const [timeline, runRecords] = await Promise.all([
        cuemeshClient.getPersonalTimeline(preferredLead, { limit: 60 }).catch(() => null),
        cuemeshClient.listRuns().catch(() => null),
      ]);
      const personalSessionId = personalProjectSession(preferredLead);
      const personalTl = timeline?.session?.id === personalSessionId && timeline.session.agent_id === preferredLead &&
        await validSessionIndex([timeline.session], cuemeshClient, rosterRevision) ? timeline : null;
      const personalTurns = personalTl
        ? applyRunReceiptsToTurns(
            parsePersistedMessagesToTurns(personalTl.messages, preferredLead),
            runRecords,
            personalSessionId,
          )
        : [];
      const personalRow = rawSessions.find(row => row.id === personalSessionId && row.agent_id === preferredLead);
      const personalMeta = { ...personalTl?.session, ...personalRow };
      const personalProject = projectMetadata(personalMeta);
      const personalThread: WorkbenchThread = {
        id: personalSessionId,
        cuemeshSessionId: personalSessionId,
        agentId: preferredLead,
        ...(!personalTl && !personalRow && { personalPlaceholder: true }),
        title:
          personalTl?.identity_name ||
          agents.find((a) => a.id === preferredLead)?.name ||
          resolveAgentDisplayName(get()),
        running: false,
        eventCursor: personalTl?.event_cursor ?? -1,
        historyLoaded: !!personalTl,
        ...personalProject,
        updatedAt: personalMeta.updated_at || new Date().toISOString(),
        turns: personalTurns,
      };

      // Keep any extra sessions accessible behind the scenes without cluttering default Personal view
      // Filter out background `personal_*` sessions for other agents (e.g. proactive heartbeat lanes).
      const preserveDrafts = previousRoster === undefined || previousRoster === rosterRevision;
      const extraThreads: WorkbenchThread[] = sidebarSessions(rawSessions, 24, undefined,
        preserveDrafts ? get().activeThreadId : undefined, preserveDrafts ? savedDraftThreadIds(get()) : undefined).map((sess) => {
        const rawWasSessionId = isRawSessionIdTitle(sess.title);
        const cleanTitle =
          sess.title && !rawWasSessionId
            ? sess.title
            : sess.project_dir
              ? sess.project_dir.split(/[\\/]/).filter(Boolean).pop() || i18n.t('sidebar.newConversation')
              : i18n.t('sidebar.newConversation');
        return {
          id: sess.id,
          cuemeshSessionId: sess.id,
          rawTitleWasSessionId: rawWasSessionId && !sess.project_dir,
          historyLoaded: false,
          agentId: sess.agent_id,
          title: cleanTitle,
          ...projectMetadata(sess),
          importSource: sess.source || undefined,
          threadKind: sess.thread_kind === 'voice' ? 'voice' : undefined,
          hasVoice: Boolean(sess.has_voice),
          running: false,
          eventCursor: -1,
          updatedAt: sess.updated_at,
          turns: [],
        };
      });

      const hydratedThreads = personalProject.archived ? extraThreads : [personalThread, ...extraThreads];
      const selectedDraft = () => preserveDrafts
        ? get().threads.find(t => t.id === get().activeThreadId && isLocalDraft(t)) : undefined;
      const selectedSession = extraThreads.find(thread => thread.agentId === preferredActive) ??
        (preferredActive === preferredLead && !personalProject.archived ? personalThread : undefined);
      if (epoch !== bootstrapEpoch || cuemeshClient.getConnectionRevision() !== rosterRevision) return;
      if (!selectedDraft() && selectedSession && selectedSession !== personalThread) {
        const history = await cuemeshClient
          .getSessionMessages(selectedSession.cuemeshSessionId)
          .catch(() => null);
        if (history) {
          selectedSession.turns = applyRunReceiptsToTurns(
            parsePersistedMessagesToTurns(history.messages, preferredActive),
            runRecords,
            selectedSession.cuemeshSessionId,
          );
          selectedSession.eventCursor = history.event_cursor;
          selectedSession.historyLoaded = true;
        }
      }
      if (epoch !== bootstrapEpoch || cuemeshClient.getConnectionRevision() !== rosterRevision) return;
      const prior = get();
      const source = preserveDrafts && (selectedSession || preferredActive !== prior.activeAgentId)
        ? withSourceDraft(prior) : prior;
      const drafts = preserveDrafts ? source.threads.filter(isLocalDraft) : [];
      if (preserveDrafts) {
        const previous = new Map(get().threads.map(thread => [thread.id, thread.turns]));
        for (const thread of hydratedThreads) {
          thread.turns = retainLocalTurns(thread, thread.turns, previous.get(thread.id) ?? []);
        }
      }
      const activeDraft = selectedDraft();
      const activeAgent = activeDraft ? activeDraft.agentId : preferredActive;
      const nextId = activeDraft ? activeDraft.id : selectedSession?.id ?? null;
      const restored = preserveDrafts
        ? preserveReassignedDrafts(source, [...drafts, ...hydratedThreads], composerForThread)
        : { threads: hydratedThreads };
      set({
        liveRosterRevision: rosterRevision,
        cuemeshOnline: true,
        cuemeshError: null,
        cuemeshAgents: agents,
        skin: loadPrefs().skin ?? agentSkin(agents.find((agent) => agent.id === preferredLead), hostProfile),
        cuemeshRuntimes: runtimeData.runtimes,
        assistantInventory: runtimeData.inventory,
        cuemeshRuntimeDiscovery: runtimeData.runtimeDiscovery ?? [],
        cuemeshRuntimeDiscoveryPending: runtimeData.discoveryPending ?? false,
        leadAgentId: preferredLead,
        activeAgentId: activeAgent,
        ...restored,
        ...(source !== prior && chatNavigation(source, nextId)),
        // A new account may reuse a session ID. Never attach the previous account's input.
        ...(preserveDrafts ? composerForThread({ ...source, ...restored }, nextId, 'select') : {
          ...composerReferences(), composerText: '', composerVoiceMeta: null, pendingImages: [], pendingFiles: [],
          draftsByThreadId: {}, voiceDraftsByThreadId: {}, attachmentDrafts: {}, stagedImageHandoffs: [],
          draftGeneration: get().draftGeneration + 1, newChatThreadId: null,
        }),
        activeThreadId: nextId,
        personalHasMore: Boolean(personalTl?.has_more),
        personalEarliestSeq: personalTl?.earliest_seq ?? null,
        personalTotalMessages: personalTl?.total_messages ?? personalTurns.length,
        personalEpisodes: personalTl?.episodes ?? [],
        personalMemoryGauge: personalTl?.memory_gauge ?? null,
        botBindings,
        cuemeshBots: bots,
      });
      writeBootstrapCache({
        leadAgentId: preferredLead,
        activeAgentId: preferredActive,
        agents: agents.slice(0, 12),
        threads: hydratedThreads.slice(0, 16).map(({ turns: _turns, running: _running, ...rest }) => rest),
      });

      const bootstrapCatalogRequestId = get().modelCatalogRequestId + 1;
      set({modelCatalogRequestId: bootstrapCatalogRequestId});
      const catalog = await cuemeshClient.discoverModelCatalog(activeAgent, activeDraft ? undefined : selectedSession?.cuemeshSessionId);
      if (epoch !== bootstrapEpoch || cuemeshClient.getConnectionRevision() !== rosterRevision) return;
      if (catalog && get().modelCatalogRequestId === bootstrapCatalogRequestId) set({ modelCatalog: catalog });
      set({ bootstrapPhase: 'ready' });
      if (!activeDraft && selectedSession) void get().refreshSessionApprovals(selectedSession.cuemeshSessionId);
    } catch (err) {
      if (epoch !== bootstrapEpoch || (rosterRevision !== null && cuemeshClient.getConnectionRevision() !== rosterRevision)) return;
      set({
        cuemeshOnline: false,
        cuemeshError: err instanceof Error ? err.message : String(err),
        runCapabilities: { persistent: false },
        bootstrapPhase: 'ready',
      });
    }

    const bootThreadId = get().activeThreadId;
    const bootCatalogRevision = get().modelCatalogRequestId;
    // Staged so the chat can paint before background bookkeeping starts:
    // 1) what the conversation needs, 2) secondary panels, 3) deferred work.
    await runStages([
      {
        name: 'conversation',
        run: () =>
          Promise.all([
            get().refreshRuntimeConfig().catch(() => undefined),
            get().refreshPersonalMemory().catch(() => undefined),
          ]),
      },
      {
        name: 'panels',
        run: () =>
          Promise.all([
            get().refreshSpacesArtifacts().catch(() => undefined),
            get().refreshTraceLogs('all').catch(() => undefined),
          ]),
      },
    ]);

    const bootThread = get().threads.find(thread => thread.id === bootThreadId);
    const bootBackend = bootThread ? wrapperBackendOverride(get(), bootThread.agentId) : undefined;
    if (bootBackend && bootThread?.agentId === 'voxy-lead' && !bootThread.isDraft &&
        get().activeThreadId === bootThreadId && get().modelCatalogRequestId === bootCatalogRevision) {
      const backendCatalogRequestId = get().modelCatalogRequestId + 1;
      set({ modelCatalogRequestId: backendCatalogRequestId });
      const refreshedCatalog = await cuemeshClient
        .discoverModelCatalog(bootThread.agentId, bootThread.cuemeshSessionId, bootBackend)
        .catch(() => null);
      if (refreshedCatalog && get().activeThreadId === bootThreadId &&
          get().modelCatalogRequestId === backendCatalogRequestId) {
        set({ modelCatalog: refreshedCatalog });
      }
    }

    const selectedRuntimeId = get().runtimeConfig?.selectedRuntimeId;
    if (selectedRuntimeId) {
      const selectedAgentId = runtimeAgentId(selectedRuntimeId);
      const selectedAgent = get().cuemeshAgents.find((agent) => agent.id === selectedAgentId);
      if (
        selectedAgent &&
        selectedAgentId !== get().activeAgentId &&
        selectedAgent.can_chat !== false &&
        selectedAgent.available !== false
      ) {
        await get().createNewThread(selectedAgentId);
      }
    }

    // Workspace scanning and the feed are expensive and never block reading.
    deferToIdle(() => {
      void get().refreshLiveDccsAndFiles().catch(() => undefined);
      if (!get().feedError && (isFeedFetchStale(get().feedFetchedAt) || get().feedFromCache)) {
        void get().loadFeed(false).catch(() => undefined);
      }
    });
  },

  refreshLiveDccs: async () => {
    const rt = get().runtimeConfig;
    const [inventory, runningWins] = await Promise.all([
      readDccInventory(rt),
      listRunningDccWindows().catch(() => []),
    ]);

    const realInstances = inventory.latest();
    if (!realInstances) return;

    const prev = get();
    const instancesUnchanged =
      prev.instances.length === realInstances.length &&
      prev.instances.every((item, idx) => {
        const next = realInstances[idx];
        return (
          next &&
          item.id === next.id &&
          item.name === next.name &&
          item.dccApp === next.dccApp &&
          item.port === next.port &&
          item.pid === next.pid &&
          item.hostPid === next.hostPid &&
          item.launchId === next.launchId &&
          item.parentPid === next.parentPid &&
          item.instanceType === next.instanceType &&
          item.scene === next.scene &&
          item.protocol === next.protocol &&
          item.online === next.online
        );
      });
    const windowsUnchanged =
      prev.runningDccWindows.length === runningWins.length &&
      prev.runningDccWindows.every((win, idx) => {
        const next = runningWins[idx];
        return (
          next &&
          win.dccApp === next.dccApp &&
          win.pid === next.pid &&
          win.title === next.title &&
          win.iconic === next.iconic
        );
      });
    if (instancesUnchanged && windowsUnchanged) return;

    // Refreshing inventory is not a selection. Keep the original binding for revalidation.
    set({ instances: realInstances, runningDccWindows: runningWins });
  },

  refreshLiveDccsAndFiles: async () => {
    const scopedAgentId = get().activeAgentId || get().leadAgentId || 'voxy-lead';
    const rt = get().runtimeConfig;
    const [
      inventory,
      runningWins,
      wsFiles,
      gitDiff,
      bridgeSkills,
      fallbackSkills,
      pluginItems,
      autoItems,
    ] = await Promise.all([
      readDccInventory(rt),
      listRunningDccWindows().catch(() => []),
      cuemeshClient.searchWorkspaceFiles('').catch(() => []),
      cuemeshClient
        .getWorkspaceGitDiff()
        .catch(() => ({ branch: 'main', totalAdded: 0, totalRemoved: 0, files: [], patchPreview: '' })),
      cuemeshClient.listInstalledSkills().catch(() => []),
      listProgressiveSkills().catch(() => []),
      cuemeshClient.listPlugins().catch(() => []),
      cuemeshClient.listAutomations(scopedAgentId).catch(() => []),
    ]);

    if (!inventory.owns()) return;
    const realInstances = inventory.latest();
    const realSkills = bridgeSkills.length > 0 ? bridgeSkills : fallbackSkills;

    set({
      ...(realInstances && { instances: realInstances, runningDccWindows: runningWins }),
      workspaceFiles: wsFiles,
      gitDiff,
      skills: realSkills,
      plugins: pluginItems,
      automations: autoItems,
    });

    if (!realInstances || !inventory.latest()) return;
    const online = realInstances.filter((instance) => instance.online);
    const current = get().sceneOutlinerDcc;
    const target = online.find((item) => item.dccApp === current)
      ?? online.find((item) => item.id === get().activeBoundDccId);
    if (target) {
      void get().refreshSceneOutliner(target.dccApp);
    } else {
      set((s) => ({
        sceneOutlinerRequestId: s.sceneOutlinerRequestId + 1,
        sceneOutlinerLoading: false,
        sceneOutlinerObjects: [],
        activeSelectedSceneUri: null,
        selectingSceneUri: null,
      }));
    }
  },

  selectAgent: async (agentId) => {
    savePrefs({ activeAgentId: agentId });
    const state = get();
    const candidates = state.threads.filter(thread => thread.agentId === agentId &&
      !('archived' in thread && thread.archived));
    const existing = candidates.find(thread => thread.id === state.activeThreadId && !thread.personalPlaceholder)
      ?? candidates.find(thread => !thread.personalPlaceholder) ?? candidates[0];
    set({ preferredAssistantId: agentId });
    // Reuse the exact thread transition, including draft ownership, parallel
    // history and model reads, and rejection of results after a reconnect.
    if (existing) await get().selectThread(existing.id);
    else await get().createNewThread(agentId);
    void get().refreshAutomations();
  },

  setLeadAgent: async (agentId) => {
    savePrefs({ leadAgentId: agentId, activeAgentId: agentId });
    set({ leadAgentId: agentId });
    await get().selectAgent(agentId);
  },

  reloadActiveModels: async (refresh = false) => {
    const before = get();
    const active = before.threads.find(row => row.id === before.activeThreadId);
    // Refresh is read-only. A draft can already have an agent catalog without
    // owning a server session. Only an explicit choice or send may need one.
    const catalogOwner = (state: WorkbenchState, thread?: WorkbenchThread) =>
      engineOwner(thread, state.activeAgentId || state.leadAgentId, cuemeshClient.getConnectionRevision());
    const owner = catalogOwner(before, active);
    const { agentId, sessionId } = owner;
    if (!agentId || (!active && before.activeThreadId) || !before.cuemeshOnline ||
        active?.running || active?.activeRunId || active?.runReview || before.pendingModelWrite ||
        before.runtimeChangePending || (sessionId && before.pendingApprovalsBySession[sessionId]?.length)) return;
    const request = before.modelCatalogRequestId + 1;
    const current = () => {
      const state = get();
      const thread = state.threads.find(row => row.id === state.activeThreadId);
      return state.cuemeshOnline && state.modelCatalogRequestId === request &&
        state.activeThreadId === before.activeThreadId && state.activeAgentId === before.activeAgentId &&
        ownerKey(catalogOwner(state, thread)) === ownerKey(owner);
    };
    const previous = before.modelCatalog;
    const retain = (refresh || (previous.sessionManaged && !previous.unconfirmed)) && previous.models.length > 0 &&
      cuemeshClient.isCurrentModelCatalog(previous, agentId, sessionId);
    const failed = () => retain ? { ...previous, refreshing: false, unconfirmed: true } : previous.sessionManaged
      ? unavailableSessionModels() : { ...pendingCatalog(), unconfirmed: true };
    set({ modelCatalogRequestId: request, modelCatalog: retain
      ? { ...previous, refreshing: true, modelReadOnly: true, effortReadOnly: true }
      : pendingCatalog() });
    try {
      const modelCatalog = await cuemeshClient.discoverModelCatalog(agentId, sessionId ?? undefined,
        wrapperBackendOverride(before, agentId) ?? runtimeIdForAgent(agentId), refresh);
      if (current()) set(s => refresh && (!modelCatalog.models.length || modelCatalog.unconfirmed)
        ? { modelCatalog: failed() }
        : { modelCatalog, ...(retain && confirmedModelChange(s, owner.connection, previous, modelCatalog)) });
    } catch {
      if (current()) set({ modelCatalog: failed() });
    }
  },

  selectModelOption: async (modelValue) => {
    const { modelCatalog, activeThreadId, activeAgentId, threads } = get();
    if (modelCatalog.sessionManaged) { await changeManagedChoice('model', modelValue); return; }
    const activeThread = threads.find((t) => t.id === activeThreadId);
    const agentId = activeThread?.agentId || get().activeAgentId || get().leadAgentId;
    if (modelCatalog.preferenceScope && (!agentId ||
        !cuemeshClient.isCurrentModelCatalog(modelCatalog, agentId, activeThread?.cuemeshSessionId))) return;
    if (!agentId || modelCatalog.unconfirmed || modelCatalog.modelReadOnly || modelCatalog.refreshing ||
        modelCatalog.currentModel === modelValue ||
        !modelCatalog.models.some(entry => entry.value === modelValue && !entry.disabled)) return;
    if (get().runtimeChangePending || get().pendingModelWrite) {
      get().showToast(i18n.t('composer.modelPending'));
      return;
    }
    const sessionId = activeThread?.cuemeshSessionId;
    const connection = cuemeshClient.getConnectionRevision();
    const owner = inputOwner(activeThread);
    const requestId = get().modelCatalogRequestId + 1;
    set({ pendingModelWrite: agentId, modelCatalogRequestId: requestId });
    const current = () => get().modelCatalogRequestId === requestId &&
      connection === cuemeshClient.getConnectionRevision() && get().modelCatalog === modelCatalog &&
      get().activeThreadId === activeThreadId && get().activeAgentId === activeAgentId &&
      matchesInputOwner(owner, get().threads.find(item => item.id === activeThreadId)) &&
      cuemeshClient.isCurrentModelCatalog(modelCatalog, agentId, sessionId);
    let sessionChanged = false;
    try {
      if (modelCatalog.source === 'acp_options') {
        // A live ACP option belongs to its own session. Never promote it to an agent default.
        if (!sessionId || activeThread?.isDraft || !modelCatalog.modelConfigId) throw new Error('Missing session option');
        await cuemeshClient.setSessionAcpOption(sessionId, modelCatalog.modelConfigId, modelValue);
        if (!current()) return;
        sessionChanged = true;
      } else {
        await cuemeshClient.setAgentModel(agentId, modelValue);
      }
      if (!current()) return;
      const updated = { ...modelCatalog, currentModel: modelValue };
      cuemeshClient.rememberModelSelection(updated, agentId, sessionId);
      set(state => ({
        modelCatalog: updated,
        ...confirmedModelChange(state, connection, modelCatalog, updated),
        ...(modelCatalog.source !== 'acp_options' && {
          cuemeshAgents: withAgentModel(state.cuemeshAgents, agentId, modelValue),
        }),
      }));
    } catch {
      if (current() && sessionChanged && sessionId && modelCatalog.modelConfigId) {
        // The session write succeeded but local persistence failed. If the
        // previous value cannot be restored, never send under an assumed model.
        try {
          await cuemeshClient.setSessionAcpOption(sessionId, modelCatalog.modelConfigId, modelCatalog.currentModel);
        } catch {
          if (current()) set({ modelCatalog: { ...modelCatalog, currentModel: '', models: [] } });
        }
      }
      if (current()) get().showToast(i18n.t('composer.modelChangeFailed'));
    } finally {
      set({ pendingModelWrite: null });
    }
  },

  selectEffortOption: async (effortValue) => {
    const { modelCatalog, activeThreadId, threads } = get();
    if (modelCatalog.sessionManaged) { await changeManagedChoice('effort', effortValue); return; }
    const activeThread = threads.find((t) => t.id === activeThreadId);
    const agentId = activeThread?.agentId || get().activeAgentId || get().leadAgentId;
    if (modelCatalog.preferenceScope && (!agentId ||
        !cuemeshClient.isCurrentModelCatalog(modelCatalog, agentId, activeThread?.cuemeshSessionId))) return;
    if (!agentId || !effortValue || effortValue === modelCatalog.currentEffort ||
        !modelCatalog.efforts.some(item => item.value === effortValue) ||
        get().runtimeChangePending || get().pendingModelWrite || activeThread?.running) return;
    const sessionId = activeThread?.cuemeshSessionId;
    const requestId = get().modelCatalogRequestId + 1;
    const connection = cuemeshClient.getConnectionRevision();
    const stillCurrent = () => get().modelCatalogRequestId === requestId &&
      get().activeThreadId === activeThreadId && get().modelCatalog === modelCatalog &&
      connection === cuemeshClient.getConnectionRevision();
    set({ pendingModelWrite: agentId, modelCatalogRequestId: requestId });
    try {
      if (modelCatalog.source === 'acp_options') {
        if (!sessionId || !modelCatalog.effortConfigId) return;
        await cuemeshClient.setSessionAcpOption(sessionId, modelCatalog.effortConfigId, effortValue);
      }
      if (!stillCurrent()) return;
      const updated = { ...modelCatalog, currentEffort: effortValue };
      set({ modelCatalog: updated });
      cuemeshClient.rememberModelSelection(updated, agentId, sessionId);
    } catch {
      if (stillCurrent()) get().showToast(i18n.t('composerPanel.effortFailed'));
    } finally {
      set({ pendingModelWrite: null });
    }
  },

  selectTierOption: async (tierValue) => {
    const { modelCatalog, activeThreadId, threads } = get();
    const activeThread = threads.find((t) => t.id === activeThreadId);
    const agentId = activeThread?.agentId || get().activeAgentId || get().leadAgentId;
    if (
      modelCatalog.preferenceScope &&
      (!agentId ||
        !cuemeshClient.isCurrentModelCatalog(
          modelCatalog,
          agentId,
          activeThread?.cuemeshSessionId,
        ))
    ) {
      return;
    }
    const nextTiers = modelCatalog.tiers.includes(tierValue)
      ? modelCatalog.tiers
      : [...modelCatalog.tiers, tierValue];
    const updated = { ...modelCatalog, tiers: nextTiers, currentTier: tierValue };
    set({ modelCatalog: updated, modelCatalogRequestId: get().modelCatalogRequestId + 1 });
    if (agentId) {
      cuemeshClient.rememberModelSelection(updated, agentId, activeThread?.cuemeshSessionId);
    }
  },


  pushOverlayOcclusion: () =>
    set((s) => ({ overlayOcclusionCount: s.overlayOcclusionCount + 1 })),

  popOverlayOcclusion: () =>
    set((s) => ({ overlayOcclusionCount: Math.max(0, s.overlayOcclusionCount - 1) })),

  setImportModalOpen: (open) => set({ importModalOpen: open }),

  setDraftProjectContext: (patch) =>
    set((s) => ({
      draftProjectDir: patch.projectDir !== undefined ? patch.projectDir : s.draftProjectDir,
      draftGitBranch: patch.gitBranch !== undefined ? patch.gitBranch : s.draftGitBranch,
      draftWorktreePath:
        patch.worktreePath !== undefined ? patch.worktreePath : s.draftWorktreePath,
    })),

  updateActiveThreadProject: async (patch) => {
    const activeId = get().activeThreadId;
    const nextDir = patch.projectDir !== undefined ? patch.projectDir.trim() : undefined;
    const nextBranch = patch.gitBranch !== undefined ? patch.gitBranch.trim() : undefined;
    const nextWorktree =
      patch.worktreePath !== undefined ? patch.worktreePath.trim() : undefined;
    set((s) => ({
      draftProjectDir: nextDir !== undefined ? nextDir : s.draftProjectDir,
      draftGitBranch: nextBranch !== undefined ? nextBranch : s.draftGitBranch,
      draftWorktreePath: nextWorktree !== undefined ? nextWorktree : s.draftWorktreePath,
      threads: s.threads.map((t) =>
        t.id === activeId
          ? {
              ...t,
              projectDir: nextDir !== undefined ? nextDir || undefined : t.projectDir,
              gitBranch: nextBranch !== undefined ? nextBranch || undefined : t.gitBranch,
              worktreePath:
                nextWorktree !== undefined ? nextWorktree || undefined : t.worktreePath,
            }
          : t,
      ),
    }));
    const active = get().threads.find((t) => t.id === activeId);
    if (active && !active.isDraft) {
      await cuemeshClient
        .updateSessionMeta(active.cuemeshSessionId, {
          projectDir: nextDir,
          gitBranch: nextBranch,
          worktreePath: nextWorktree,
        })
        .catch(() => undefined);
    }
  },

  refreshSessionsList: async () => {
    const revision = cuemeshClient.getConnectionRevision();
    const before = get();
    if (before.liveRosterRevision !== revision) return;
    const request = ++sessionRefreshEpoch;
    const sameThreads = captureThreadOwners(before.threads);
    try {
      const rawSessions = await cuemeshClient.listSessions();
      if (revision !== cuemeshClient.getConnectionRevision() || !await validSessionIndex(rawSessions, cuemeshClient, revision)) return;
      const leadPersonalId = personalProjectSession(before.leadAgentId || 'voxy-lead');
      set((s) => {
        if (request !== sessionRefreshEpoch || revision !== cuemeshClient.getConnectionRevision() ||
            s.liveRosterRevision !== revision || s.leadAgentId !== before.leadAgentId || !sameThreads(s.threads)) return s;
        const existingById = new Map(s.threads.map((t) => [t.id, t]));
        const merged: WorkbenchThread[] = sidebarSessions(rawSessions, 32, leadPersonalId, s.activeThreadId, savedDraftThreadIds(s)).map((sess) => {
          const prior = existingById.get(sess.id);
          const prev = prior?.agentId === sess.agent_id && prior.cuemeshSessionId === sess.id ? prior : undefined;
          const serverRawWasId = isRawSessionIdTitle(sess.title);
          const candidateTitle = sess.title || prev?.title;
          const safeTitle =
            candidateTitle && !isRawSessionIdTitle(candidateTitle)
              ? candidateTitle
              : sess.id === leadPersonalId
                ? resolveAgentDisplayName(s)
                : i18n.t('sidebar.newConversation');
          return {
            id: sess.id,
            cuemeshSessionId: sess.id,
            rawTitleWasSessionId:
              sess.id !== leadPersonalId &&
              serverRawWasId &&
              !sess.project_dir &&
              (prev ? Boolean(prev.rawTitleWasSessionId) : true),
            historyLoaded: prev?.historyLoaded ?? false,
            runReview: prev?.agentId === sess.agent_id ? currentRunReview(prev) : undefined,
            agentId: sess.agent_id,
            title: safeTitle,
            ...projectMetadata(sess, prev),
            importSource: sess.source || prev?.importSource,
            threadKind:
              sess.thread_kind === 'voice'
                ? 'voice'
                : prev?.threadKind,
            hasVoice: Boolean(sess.has_voice || prev?.hasVoice),
            running: prev?.running ?? false,
            activeRunId: prev?.activeRunId,
            eventCursor: prev?.eventCursor ?? -1,
            updatedAt: sess.updated_at,
            turns: prev?.turns ?? [],
          };
        });
        // Never revive an explicitly archived row or drop a local composer draft.
        if (s.activeThreadId && !rawSessions.some(row => row.id === s.activeThreadId)) {
          const active = existingById.get(s.activeThreadId);
          if (active && !isLocalDraft(active)) merged.unshift(active);
        }
        const restored = preserveReassignedDrafts(s, [...s.threads.filter(isLocalDraft), ...merged], composerForThread);
        const active = s.activeThreadId && existingById.get(s.activeThreadId);
        if (active && !restored.threads.some(t => t.id === active.id && t.agentId === active.agentId &&
            t.cuemeshSessionId === active.cuemeshSessionId)) {
          // Detach the unsent composer instead of transferring it to a reused or archived ID.
          return { ...restored, activeThreadId: null, newChatThreadId: null, draftGeneration: s.draftGeneration + 1 };
        }
        return restored;
      });
    } catch {
      // Ignore transient refresh failures.
    }
  },

  ...confirmedThreadActions({
    client: cuemeshClient, read: get, update: set, capture: captureDraftGuard,
    composer: composerForThread, hasInputs: hasDraftInputs, emptyCatalog: pendingCatalog,
    external: () => useExternalSessionsStore.getState().activeSession,
    closeExternal: () => useExternalSessionsStore.getState().closeExternalSession(),
    newTitle: () => i18n.t('sidebar.newConversation'),
    initializePermissions: (agent, session, revision) => initializeLocalChatPolicy(get, session, agent, revision),
    models: (agent, session, refresh) => cuemeshClient.discoverModelCatalog(
      agent, session, isWrapperAgentId(agent) ? wrapperBackendOverride(get(), agent) : runtimeIdForAgent(agent), refresh,
    ),
  }),

  /**
   * Open a blank New Chat. Online drafts can acquire a session ID immediately.
   */
  createNewThread: async (targetAgentId) => {
    const agentId = targetAgentId || get().activeAgentId || get().leadAgentId;
    const { draftProjectDir, draftGitBranch, draftWorktreePath, threads, activeThreadId, activeAgentId } = get();
    const existingActive = threads.find((t) => t.id === activeThreadId);
    if (existingActive?.isDraft && existingActive.agentId === agentId && existingActive.turns.length === 0) {
      set((s) => ({ railView: 'home', newChatThreadId: existingActive.id, composerFocusSeq: s.composerFocusSeq + 1 }));
      if (get().bootstrapPhase === 'ready' && get().cuemeshOnline) {
        const materializedId = await get().materializeDraftThread(existingActive.id);
        if (materializedId) return materializedId;
      }
      return existingActive.id;
    }
    const source = withSourceDraft(get());
    const draftId = availableDraftId(source, agentId);
    const draft: WorkbenchThread = {
      id: draftId,
      cuemeshSessionId: draftId,
      isDraft: true,
      agentId,
      title: i18n.t('sidebar.newConversation'),
      projectDir: draftProjectDir || undefined,
      gitBranch: draftGitBranch || undefined,
      worktreePath: draftWorktreePath || undefined,
      running: false,
      eventCursor: -1,
      updatedAt: new Date().toISOString(),
      turns: [],
    };
    set({
      activeAgentId: agentId,
      threads: [draft, ...source.threads.filter(thread => keepThreadWithInput(source, thread))],
      ...composerForThread(source, draftId),
      ...chatNavigation(source, draftId),
      ...(agentId !== source.activeAgentId || source.modelCatalog.sessionManaged
        ? { modelCatalog: pendingCatalog(), modelCatalogRequestId: source.modelCatalogRequestId + 1 } : {}),
      activeThreadId: draftId,
      newChatThreadId: draftId,
      railView: 'home',
      composerFocusSeq: source.composerFocusSeq + 1,
    });
    if (get().bootstrapPhase === 'ready' && get().cuemeshOnline) {
      const materializedId = await get().materializeDraftThread(draftId);
      if (materializedId) return materializedId;
    }
    await refreshDraftModels(draft, activeAgentId);
    return draftId;
  },

  dispatchCodingTaskFromPersonal: async (opts) => {
    const state = get();
    const agentId = state.leadAgentId || 'voxy-lead';
    const personalId = resolvePersonalSessionId(state.threads, agentId);
    const trimmedPrompt = (opts?.prompt ?? '').trim();
    const inferredProject =
      (opts?.projectDir ?? '').trim() ||
      (state.draftProjectDir || '').trim() ||
      state.threads.find((t) => t.id !== personalId && t.projectDir)?.projectDir ||
      undefined;
    const inferredBranch =
      (state.draftGitBranch || '').trim() ||
      state.threads.find((t) => t.projectDir === inferredProject && t.gitBranch)?.gitBranch ||
      undefined;
    const taskTitle =
      (opts?.title ?? '').trim() ||
      (trimmedPrompt
        ? trimmedPrompt.replace(/\s+/g, ' ').slice(0, 32)
        : 'DCC Buddy 派发研发任务');

    const newId = createDraftThreadId(agentId);
    const dispatchedThread: WorkbenchThread = {
      id: newId,
      cuemeshSessionId: newId,
      isDraft: true,
      agentId,
      title: taskTitle,
      projectDir: inferredProject,
      gitBranch: inferredBranch,
      createdByPersonal: true,
      dispatchedFromThreadId: personalId,
      running: false,
      eventCursor: -1,
      updatedAt: new Date().toISOString(),
      turns: [],
    };

    // Capture the current draft before switching threads. History dispatch must
    // preserve it (and its pending attachments); composer-origin dispatch has
    // already submitted its own prompt through `opts.prompt`.
    const previousThreadId = state.activeThreadId;
    const previousComposerText = previousThreadId
      ? state.draftsByThreadId[previousThreadId] ?? state.composerText
      : '';
    const preserveDraft = Boolean(opts?.preserveDraft);

    set((s) => ({
      activeAgentId: agentId,
      threads: [dispatchedThread, ...s.threads.filter((t) => !t.isDraft || (preserveDraft && t.id === previousThreadId))],
      activeThreadId: newId,
      railView: 'home',
      composerText: '',
      ...(preserveDraft && previousThreadId
        ? { draftsByThreadId: { ...s.draftsByThreadId, [previousThreadId]: previousComposerText } }
        : {}),
      ...composerForThread(s, newId, preserveDraft ? 'voice' : 'discard'),
      ...(!preserveDraft ? {
        ...composerReferences(s), pendingFiles: s.pendingFiles, pendingImages: s.pendingImages,
      } : {}),
    }));

    const destination = get();
    const connection = cuemeshClient.getConnectionRevision();
    const stillHere = (id: string) => {
      const now = get();
      return now.activeThreadId === id && now.activeAgentId === agentId &&
        now.draftGeneration === destination.draftGeneration && now.railView === destination.railView &&
        now.pendingImages === destination.pendingImages && now.pendingFiles === destination.pendingFiles &&
        now.pendingThreadRefs === destination.pendingThreadRefs && now.pendingFeedRefs === destination.pendingFeedRefs &&
        now.pendingSkillIds === destination.pendingSkillIds && now.pendingDccRefs === destination.pendingDccRefs &&
        now.quotedSelection === destination.quotedSelection && connection === cuemeshClient.getConnectionRevision();
    };
    await refreshDraftModels(dispatchedThread, state.activeAgentId);
    if (trimmedPrompt && stillHere(newId)) {
      if (get().composerText !== destination.composerText) return newId;
      let id = newId;
      if (get().modelCatalog.sessionManaged) {
        // Keep the prompt recoverable while CueMesh creates its own destination.
        get().setComposerText(trimmedPrompt);
        if (!get().cuemeshOnline || get().pendingModelWrite || get().runtimeChangePending ||
            get().cuemeshAgents.some(agent => agent.id === agentId && agent.can_chat === false)) return newId;
        const session = await get().materializeDraftThread(newId);
        if (!session) return newId;
        id = session;
        if (!stillHere(id) || get().composerText !== trimmedPrompt) return id;
      }
      const next = get().threads.find(thread => thread.id === id && thread.agentId === agentId);
      if (!next || !next.createdByPersonal || !dispatchCatalog(get(), next)) {
        if (!get().composerText) get().setComposerText(trimmedPrompt);
        return id;
      }
      if (preserveDraft && get().composerText === trimmedPrompt) get().setComposerText('');
      get().showToast('✓ 已派发至独立研发任务线程，详细代码变更与日志将在此保留');
      await get().sendPrompt(trimmedPrompt, undefined, { preservePendingInputs: preserveDraft });
      return id;
    }
    if (!trimmedPrompt) {
      get().showToast('✓ 已派发至独立研发任务线程，详细代码变更与日志将在此保留');
    }
    return newId;
  },

  openCodeReviewDiffTab: () => {
    set((s) => {
      const existing = s.rightTabs.find((t) => t.kind === 'diff');
      if (existing) {
        return {
          activeRightTabId: existing.id,
          diffTabRequested: true,
          rightPaneCollapsed: false,
        };
      }
      const diffTab: RightTab = {
        id: 'tab-diff',
        fav: '±',
        favBg: 'var(--dcc-card)',
        title: '代码变更',
        kind: 'diff',
      };
      return {
        rightTabs: [diffTab, ...s.rightTabs],
        activeRightTabId: diffTab.id,
        diffTabRequested: true,
        rightPaneCollapsed: false,
      };
    });
    void get().refreshLiveDccsAndFiles();
  },

  materializeDraftThread: async (draftThreadId, model) => {
    const targetId = draftThreadId || get().activeThreadId;
    const target = get().threads.find((t) => t.id === targetId);
    const agentId = target?.agentId || get().activeAgentId || get().leadAgentId;
    if (target && !target.isDraft && !isDraftThreadId(target.cuemeshSessionId)) {
      return target.id;
    }
    const connection = cuemeshClient.getConnectionRevision();
    const owner = engineOwner(target, agentId, connection);
    // A click can join an earlier New Chat request, but the original
    // choice must not be revived after a different selection or navigation.
    const preview = () => pendingFor(get().pendingDestinationModel, owner);
    if (model && preview() !== model) return null;
    const dedupeKey = ownerKey(owner);
    const existingFlight = inflightDraftMaterializations.get(dedupeKey);
    if (existingFlight) {
      return existingFlight;
    }
    const projectDir = target?.projectDir || get().draftProjectDir || undefined;
    const gitBranch = target?.gitBranch || get().draftGitBranch || undefined;
    const worktreePath = target?.worktreePath || get().draftWorktreePath || undefined;
    // A new conversation can still be showing a pending catalog. Decide who
    // owns its choices from the destination runtime, not a previous selection.
    const state = get();
    const runtime = state.cuemeshRuntimes.find(item => item.agent_id === agentId);
    const managed = usesSessionModels(agentId, runtime) ||
      (!runtime && state.activeThreadId === targetId && state.activeAgentId === agentId &&
        !!state.modelCatalog.sessionManaged);
    const work = (async (): Promise<string | null> => {
      const handoff = beginEngineDraftHandoff(owner);
      try {
        const sess = await cuemeshClient.createSession(agentId, {
          projectDir,
          gitBranch,
          worktreePath,
        });
        if (cuemeshClient.getConnectionRevision() !== connection) return null;
        if (!sess || typeof sess.id !== 'string' || !sess.id.trim()) {
          throw new Error('Invalid session response: missing session id');
        }
        // Only bind local input to a new receipt for the original agent. Legacy
        // transports can omit status, but never accept a closed or reused ID.
        if (sess.agent_id !== agentId || ((managed || sess.status !== undefined) && sess.status !== 'open') ||
            sess.archived || sess.id.startsWith('personal_') || sess.external_id || sess.source ||
            !(await validSessionIndex([sess], cuemeshClient, connection)) ||
            cuemeshClient.getConnectionRevision() !== connection ||
            get().threads.some(row => row.id === sess.id || row.cuemeshSessionId === sess.id ||
              (row.id === targetId && (row.agentId !== agentId || row.cuemeshSessionId !== target?.cuemeshSessionId)))) {
          throw new Error(i18n.t('chat.failure.notReady'));
        }
        const newLocalChat = !handoff && !target?.createdByPersonal && !target?.scheduledJobId &&
          !target?.dispatchedFromThreadId && !target?.sourceChannel && !target?.turns.length &&
          !sess.id.startsWith('personal_') && !sess.external_id && !sess.has_voice &&
          (!sess.thread_kind || sess.thread_kind === 'chat') &&
          !get().threads.some(item => item.cuemeshSessionId === sess.id);
        const requested = preview();
        if (model && requested !== model) return null;
        if (requested) {
          const now = get();
          const active = now.threads.find(item => item.id === now.activeThreadId);
          if (!newLocalChat || sess.status !== 'open' || now.activeThreadId !== targetId ||
              ownerKey(engineOwner(active, now.activeAgentId || now.leadAgentId, connection)) !== dedupeKey) return null;
        }
        if (handoff) {
          const now = get();
          const draft = now.threads.find(item => item.id === targetId);
          if (now.activeThreadId !== targetId || (draft?.agentId || now.activeAgentId || now.leadAgentId) !== agentId ||
              (target && (!draft || (!draft.isDraft && !isDraftThreadId(draft.cuemeshSessionId)))) ||
              now.threads.some(item => item.id === sess.id || item.cuemeshSessionId === sess.id) ||
              !handoff(sess, cuemeshClient.getConnectionRevision())) {
            throw new EngineSelectionError('stale');
          }
        }
        const materialized: WorkbenchThread = {
          id: sess.id,
          cuemeshSessionId: sess.id,
          isDraft: false,
          rawTitleWasSessionId: false,
          historyLoaded: true,
          agentId,
          title: target?.title || i18n.t('sidebar.newConversation'),
          projectDir: sess.project_dir || projectDir,
          gitBranch: sess.git_branch || gitBranch,
          worktreePath: sess.worktree_path || worktreePath,
          createdByPersonal: target?.createdByPersonal,
          dispatchedFromThreadId: target?.dispatchedFromThreadId,
          scheduledJobId: target?.scheduledJobId,
          running: false,
          eventCursor: -1,
          updatedAt: sess.updated_at,
          turns: target?.turns ?? [],
        };
        set((s) => {
          const isStillSelected = s.activeThreadId === targetId || (!managed && !s.activeThreadId);
          const attachmentDrafts = { ...s.attachmentDrafts };
          if (targetId && attachmentDrafts[targetId]) {
            if (matchesInputOwner(attachmentDrafts[targetId].owner, target)) {
              attachmentDrafts[sess.id] = { ...attachmentDrafts[targetId], owner: inputOwner(materialized) };
            }
            delete attachmentDrafts[targetId];
          }
          return {
            activeAgentId: isStillSelected ? agentId : s.activeAgentId,
            ...(requested && { modelCatalog: pendingCatalog(),
              pendingDestinationModel: { model: requested, owner: ownerKey(engineOwner(materialized, agentId, connection)) } }),
            // Replace ONLY this draft (`targetId`) so any newer draft opened while awaiting stays intact.
            threads: [
              materialized,
              ...s.threads.filter((t) => t.id !== targetId && t.id !== sess.id),
            ],
            attachmentDrafts,
            ...(targetId && {
              draftsByThreadId: migrateDraftValue(s.draftsByThreadId, targetId, sess.id),
              voiceDraftsByThreadId: migrateDraftValue(s.voiceDraftsByThreadId, targetId, sess.id),
              composerRevision: migrateDraftValue(s.composerRevision, targetId, sess.id),
              navHistory: s.navHistory.map(entry => entry.threadId === targetId ? { ...entry, threadId: sess.id } : entry),
            }),
            queuedPrompts: s.queuedPrompts.map(item => queuedForThread(item, target)
              ? { ...item, threadId: sess.id, inputOwner: inputOwner(materialized) } : item),
            activeThreadId: isStillSelected ? sess.id : s.activeThreadId,
            newChatThreadId: isStillSelected && s.newChatThreadId === targetId ? sess.id : s.newChatThreadId,
            railView: isStillSelected ? 'home' : s.railView,
            ...(isStillSelected ? { composerFocusSeq: s.composerFocusSeq + 1 } : {}),
          };
        });
        // Cross-end session refs were attached against the draft key. When the
        // draft materializes into a real session id, follow the key so pending
        // digests and the next submit still find them.
        if (targetId) {
          useExternalSessionsStore.getState().migrateExternalRefDraftKey(targetId, sess.id);
        }
        if (get().activeThreadId !== sess.id) return sess.id;
        if (newLocalChat) {
          await initializeLocalChatPolicy(get, sess.id, agentId, connection);
          if (get().activeThreadId !== sess.id || connection !== cuemeshClient.getConnectionRevision()) return sess.id;
        }
        const draftCatalogRequestId = get().modelCatalogRequestId + 1;
        set({ modelCatalogRequestId: draftCatalogRequestId });
        const loading = cuemeshClient
          .discoverModelCatalog(
            agentId,
            sess.id,
            isWrapperAgentId(agentId) ? wrapperBackendOverride(get(), agentId) : runtimeIdForAgent(agentId),
          )
          .then((catalog) => {
            if (connection === cuemeshClient.getConnectionRevision() && get().activeThreadId === sess.id &&
                get().modelCatalogRequestId === draftCatalogRequestId) {
              set({ modelCatalog: catalog });
            }
          })
          .catch(() => undefined);
        if (managed || requested) await loading;
        return sess.id;
      } catch (err) {
        // The picker reports one failed choice. A missing session endpoint
        // must not redirect the choice or unsent input into a previous chat.
        if (model || preview()) return null;
        if (handoff) {
          get().showToast(i18n.t('runtimePicker.stale'));
          return null;
        }
        if (isUnsupportedSessionApiError(err)) {
          const leadAgentId = get().leadAgentId || 'voxy-lead';
          const personalId = `personal_${leadAgentId}`;
          const personalThread = get().threads.find(
            (candidate) => candidate.cuemeshSessionId === personalId,
          );
          if (!managed && agentId === leadAgentId && personalThread) {
            // Only drag the user back to the main assistant when the draft that
            // triggered this request is still selected (or nothing is selected).
            // Otherwise an in-flight fallback would hijack a thread the user
            // deliberately switched to while the request was pending.
            const isStillSelected = get().activeThreadId === targetId || !get().activeThreadId;
            if (isStillSelected) {
              set((s) => ({
                activeAgentId: leadAgentId,
                activeThreadId: personalThread.id,
                railView: 'home',
                ...composerForThread(s, personalThread.id),
              }));
              get().showToast('当前 CueMesh 不支持独立会话，已切换到主助理运行时');
              return personalThread.id;
            }
          }
          get().showToast('当前 CueMesh 不支持独立会话 API，请升级 CueMesh 或切换到主助理运行时');
        } else {
          get().showToast(err instanceof Error ? err.message : String(err));
        }
        return null;
      } finally {
        inflightDraftMaterializations.delete(dedupeKey);
      }
    })();
    inflightDraftMaterializations.set(dedupeKey, work);
    return work;
  },

  startFreshSession: async (threadId) => {
    const targetId = threadId || get().activeThreadId;
    const thread = get().threads.find((t) => t.id === targetId);
    if (!thread) return;
    sessionPrefetcher.invalidate(thread.cuemeshSessionId);
    if (thread.running) {
      get().showToast(
        i18n.t('chat.startFreshBusy', 'Please wait for or stop the current run before starting fresh'),
      );
      return;
    }
    // Only treat as already-clean if it's an unsent draft OR its history was loaded and confirmed empty.
    if (thread.isDraft || (thread.historyLoaded && thread.turns.length === 0)) {
      get().showToast(i18n.t('chat.startFreshAlreadyClean', 'This conversation already has a fresh context'));
      return;
    }
    if (thread.turns[thread.turns.length - 1]?.kind === 'fresh-start') {
      get().showToast(i18n.t('chat.startFreshAlreadyClean', 'This conversation already has a fresh context'));
      return;
    }
    try {
      if (thread.cuemeshSessionId) {
        invalidateSessionPolicy(thread.cuemeshSessionId);
      }
      if (useSessionPolicyStore.getState().state.scope?.sessionId === thread.cuemeshSessionId) {
        invalidateForegroundPolicy();
      }
      const res = await cuemeshClient.resetSession(
        thread.cuemeshSessionId,
        'Start fresh: operator reset session context from desktop workbench',
      );
      if (!res.ok) {
        throw new Error('CueMesh failed to reset session context');
      }
      const dividerTurn: ChatTurn = {
        id: `fresh_${Date.now()}`,
        kind: 'fresh-start',
        agentId: thread.agentId,
        userText: '',
        fileRefs: [],
        imageRefs: [],
        dccRefs: [],
        skillChips: [],
        thoughtText: '',
        thoughtDurationSec: '0.0',
        steps: [],
        steeredNotes: [],
        replyMarkdown: '',
        streaming: false,
        timestamp: formatClock(),
      };
      const prevDividers = sessionFreshDividers.get(thread.cuemeshSessionId) ?? [];
      sessionFreshDividers.set(thread.cuemeshSessionId, [...prevDividers, dividerTurn]);
      set((s) => ({
        threads: s.threads.map((t) =>
          t.id === thread.id
            ? {
                ...t,
                turns: [...t.turns, dividerTurn],
                updatedAt: new Date().toISOString(),
              }
            : t,
        ),
      }));
      get().showToast(
        i18n.t(
          'chat.startFreshDone',
          'Started fresh engine context — earlier messages stay visible above',
        ),
      );
    } catch (err) {
      get().showToast(err instanceof Error ? err.message : String(err));
    }
  },

  reviewRun: async (turnId) => {
    const activeId = get().activeThreadId;
    const thread = get().threads.find((t) => t.id === activeId);
    if (!thread || thread.running || thread.isDraft) return;
    const failedTurn = thread.turns.find((turn) => turn.id === turnId);
    if (!failedTurn || failedTurn.streaming || failedTurn.agentId !== thread.agentId ||
        !matchesInputOwner(failedTurn.inputOwner, thread)) return;
    const failureEvidence = confirmedTurnFailure({
      errorText: failedTurn.errorText,
      failedStepTexts: actionableFailedStepTexts(failedTurn),
      runStatus: failedTurn.runStatus,
      streaming: failedTurn.streaming,
      hasAssistantContent: Boolean(failedTurn.replyMarkdown?.trim() || failedTurn.replyPictures?.length ||
        failedTurn.steps.some(step => Boolean(step.generatedImage))),
    });
    if (!failureEvidence) return;
    const requiresReview = turnDiagnostic(failureEvidence).kind === 'reconciliation';
    const runId = failedTurn.runId;
    const connection = cuemeshClient.getConnectionRevision();
    const current = () => {
      const state = get();
      const owner = state.threads.find((t) => t.id === activeId);
      return state.activeThreadId === activeId && !!owner && !owner.running &&
        owner.cuemeshSessionId === thread.cuemeshSessionId && owner.agentId === thread.agentId &&
        cuemeshClient.getConnectionRevision() === connection;
    };
    try {
      const pending = await cuemeshClient.getUnresolvedRuns(thread.cuemeshSessionId, thread.agentId);
      if (!current()) return;
      if (pending.length > 1) {
        set((s) => ({ threads: s.threads.map((t) => t.id !== activeId ? t : { ...t, runReview: inputOwner(t) }) }));
        get().showToast(
          i18n.t(
            'chat.runReview.multiplePending',
            'Multiple tasks still need individual review. Retry is blocked for now.',
          ),
        );
        return;
      }
      // An empty session review alone cannot prove that this prompt was not executed.
      if (requiresReview && (!runId || (pending.length === 1 && pending[0] !== runId))) {
        get().showToast(i18n.t('chat.runReview.unavailable'));
        return;
      }
      if (pending.length === 1) {
        const remaining = await cuemeshClient.confirmRunReview(thread.cuemeshSessionId, thread.agentId, pending[0], current);
        if (!current()) return;
        if (remaining.length > 0) {
          set((s) => ({ threads: s.threads.map((t) => t.id !== activeId ? t : { ...t, runReview: inputOwner(t) }) }));
          get().showToast(
            i18n.t(
              'chat.runReview.remainingPending',
              'Unresolved tasks still need review. Retry is blocked for now.',
            ),
          );
          return;
        }
      }
      if (requiresReview && runId) {
        const run = await cuemeshClient.getRun(runId, AbortSignal.timeout(10_000));
        if (!current()) return;
        if (!run || run.id !== runId || run.session_id !== thread.cuemeshSessionId ||
            (run.status !== 'failed' && run.status !== 'cancelled')) {
          get().showToast(i18n.t('chat.runReview.unavailable'));
          return;
        }
      }
      set((s) => ({
        threads: s.threads.map((t) => t.id !== activeId ? t : {
          ...t,
          runReview: undefined,
          turns: t.turns.map((turn) => turn.id === turnId ? { ...turn, runReviewResolved: true } : turn),
        }),
      }));
      get().showToast(
        pending.length === 0
          ? i18n.t('chat.runReview.statusConfirmed', 'Task status confirmed. You can retry manually.')
          : i18n.t('chat.runReview.previousConfirmed', 'Previous task status reviewed. You can retry manually.'),
      );
    } catch (error) {
      if (current()) {
        get().showToast(
          error instanceof Error
            ? error.message
            : i18n.t('chat.runReview.reviewFailed', 'Failed to review task status. Please try again later.'),
        );
      }
    }
  },

  dismissPanelSendFailure: (turnId) => set(state => ({
    threads: state.threads.map(thread => {
      if (thread.id !== state.activeThreadId) return thread;
      const turns = thread.turns.filter(turn => turn.id !== turnId || !ownedPanelFailure(turn, thread));
      return turns.length === thread.turns.length ? thread : { ...thread, turns };
    }),
  })),

  retryFailedTurn: async (turnId) => {
    const connection = cuemeshClient.getConnectionRevision();
    const activeId = get().activeThreadId;
    const thread = get().threads.find((t) => t.id === activeId);
    if (!thread || thread.running) return;
    const [failedTurn, duplicate] = thread.turns.filter(turn => turn.id === turnId);
    if (duplicate || !failedTurn || panelSendFailure(failedTurn) || failedTurn.streaming ||
        failedTurn.agentId !== thread.agentId ||
        !matchesInputOwner(failedTurn.inputOwner, thread)) return;
    // A stored turn error is sufficient for the manual retry guard (it may be
    // a legacy display label without a terminal runStatus). Step-only failures
    // additionally require confirmed terminal failure evidence.
    const failedStepTexts = actionableFailedStepTexts(failedTurn);
    const effectiveFailure = failedTurn.errorText
      ? selectEffectiveRuntimeError({ errorText: failedTurn.errorText, failedStepTexts })
      : confirmedTurnFailure({
        failedStepTexts,
        runStatus: failedTurn.runStatus,
        streaming: failedTurn.streaming,
        hasAssistantContent: Boolean(failedTurn.replyMarkdown?.trim() || failedTurn.replyPictures?.length ||
          failedTurn.steps.some(step => Boolean(step.generatedImage))),
      });
    if (!effectiveFailure) return;
    const retryKey = JSON.stringify([connection, activeId,
      thread.cuemeshSessionId, thread.agentId, turnId]);
    if (startingRetries.has(retryKey) || activeRetries.has(retryKey)) return;
    startingRetries.add(retryKey);
    try {
      // Retry must never create an optimistic turn while this session's policy
      // is rejected, revoked, unverified, or elevated. Read the bound policy
      // once (cold start included) before clearing the original failure card.
      const scope = sessionPolicyScope(thread.cuemeshSessionId, thread.agentId);
      let policy: SessionPolicy | null = null;
      if (scope) {
        const sessionPolicy = useSessionPolicyStore.getState();
        const sameScope = sameSessionPolicyScope(scope, sessionPolicy.state.scope);
        const storeBacked = sameScope && (
          sessionPolicy.state.status === 'ready' ||
          sessionPolicy.state.status === 'loading' ||
          (sessionPolicy.state.status === 'unavailable' && sessionPolicy.state.error === 'unavailable')
        );
        if (storeBacked) {
          const loaded = await sessionPolicy.load(scope);
          if (connection !== cuemeshClient.getConnectionRevision() ||
              get().threads.find(t => t.id === activeId)?.cuemeshSessionId !== thread.cuemeshSessionId ||
              loaded.status === 'stale') return;
          if (loaded.status === 'revoked') {
            get().showToast(policyFailureMessage(new SessionPolicyError('revoked')));
            return;
          }
          if (loaded.status !== 'unsupported') {
            if (loaded.status !== 'ready' || !loaded.policy || !sameSessionPolicyScope(scope, loaded.scope)) {
              get().showToast(policyFailureMessage(new SessionPolicyError(
                loaded.error ?? 'unavailable',
                loaded.policy?.rejection_reason,
              )));
              return;
            }
            policy = loaded.policy;
          }
        } else if (sameScope && sessionPolicy.state.status !== 'unsupported') {
          if (sessionPolicy.state.status !== 'stale') {
            get().showToast(policyFailureMessage(new SessionPolicyError(
              sessionPolicy.state.error ?? 'unverified',
              sessionPolicy.state.policy?.rejection_reason,
            )));
          }
          return;
        } else {
          policy = await cuemeshClient.getSessionPolicy(scope);
          if (connection !== cuemeshClient.getConnectionRevision() ||
              get().threads.find(t => t.id === activeId)?.cuemeshSessionId !== thread.cuemeshSessionId) return;
        }
      }
      if (policy) {
        if (policy.sync_state === 'rejected' || policy.sync_state === 'revoked' ||
            policy.revoked || (policy.revision > 0 && nativePolicyIssue(policy) === 'unverified')) {
          get().showToast(policy.rejection_reason
            ? i18n.t('chat.failure.workspaceRootDeniedHint')
            : i18n.t('executionPolicy.status.unverified', 'Could not confirm session permissions.'));
          return;
        }
        if (includesFullAccess(policy)) {
          get().showToast(blockedFullAccessMessage());
          return;
        }
      }
    } catch (err) {
      // Legacy sessions without a policy route fall back to the dispatch check;
      // a read failure on a policy-enabled session must still fail closed.
      if (!(err instanceof SessionPolicyError && err.code === 'legacy')) {
        get().showToast(policyFailureMessage(err instanceof SessionPolicyError
          ? err : new SessionPolicyError('unavailable')));
        return;
      }
    } finally {
      startingRetries.delete(retryKey);
    }
    const latestThread = get().threads.find(t => t.id === activeId);
    if (!latestThread || latestThread.running ||
        latestThread.cuemeshSessionId !== thread.cuemeshSessionId ||
        latestThread.agentId !== thread.agentId ||
        connection !== cuemeshClient.getConnectionRevision() ||
        currentRunReview(latestThread) || !dispatchCatalog(get(), latestThread)) return;
    const panel = linkedDcc();
    if (!currentPanelRun(panel, failedTurn.dccRun)) {
      get().showToast(i18n.t('chat.dccTargetUnavailable'));
      return;
    }
    if (activeRetries.has(retryKey)) return;
    const currentFailure = () => {
      const current = get();
      const owner = current.threads.find(t => t.id === activeId);
      if (current.activeThreadId !== activeId || !owner || owner.running ||
          cuemeshClient.getConnectionRevision() !== connection || owner.agentId !== thread.agentId ||
          owner.cuemeshSessionId !== thread.cuemeshSessionId) return;
      const matches = owner.turns.filter(turn => turn.id === turnId);
      if (matches.length === 1 && matchesInputOwner(matches[0].inputOwner, owner) &&
          sameFailedTurn(failedTurn, matches[0])) return owner;
    };
    activeRetries.add(retryKey);
    try {
      let images = failedTurn.imageRefs ?? [];
      const idsMatch = images.length === failedTurn.referenceImageIds?.length && images.every((image, index) =>
        image.uploadedImageId === failedTurn.referenceImageIds[index] &&
        image.uploadedSessionId === thread.cuemeshSessionId && image.uploadedConnection === connection);
      if (failedTurn.referenceImageIds?.length && !idsMatch) {
        const ids = sessionImageIds({ desktop_image_ids: failedTurn.referenceImageIds });
        try {
          const signal = AbortSignal.timeout(10_000);
          const restored = await Promise.all(ids.map(id =>
            cuemeshClient.getSessionImage(thread.cuemeshSessionId, id, signal)));
          const pictures = sessionPictures(restored);
          if (pictures.length !== failedTurn.referenceImageIds.length ||
              pictures.some((picture, index) => picture.id !== ids[index])) throw new Error('Incomplete image set');
          images = restored.map(({ id, name, mime_type, data }, index) => ({
            id, name: attachmentName(name), mimeType: mime_type, base64Data: data,
            dataUrl: pictures[index].src, kind: 'upload', uploadedImageId: id,
            uploadedSessionId: thread.cuemeshSessionId, uploadedConnection: connection, uploadState: 'ready',
          }));
        } catch {
          if (currentFailure()) get().showToast(i18n.t('chat.attachments.unavailable'));
          return;
        }
      }
      if (images.some(image => (image.uploadedSessionId && image.uploadedSessionId !== thread.cuemeshSessionId) ||
          (image.uploadedConnection != null && image.uploadedConnection !== connection)) ||
          (!images.length && failedTurn.userPictures?.length)) {
        get().showToast(i18n.t('chat.attachments.unavailable'));
        return;
      }
      if (failedTurn.requiresSkillReselection) {
        get().showToast(i18n.t('chat.reselectSkill', {
          defaultValue: i18n.language?.startsWith('zh') ? '请在新草稿中重新选择原来的技能。' :
            'Select the original skill again in a new draft.',
        }));
        return;
      }
      const promptText = failedTurn.userText?.trim() || images.map(image => attachmentName(image.name)).join(', ') ||
        failedTurn.fileRefs?.map(file => attachmentName(file.name)).join(', ');
      if (!promptText || !currentFailure()) return;
      if (thread.isDraft && turnDiagnostic(effectiveFailure).kind === 'reconciliation') return;
      if (!thread.isDraft) {
        try {
          const pending = await cuemeshClient.getUnresolvedRuns(thread.cuemeshSessionId, thread.agentId);
          if (pending.length) {
            const owner = currentFailure();
            if (owner) set(s => ({ threads: s.threads.map(t => t === owner ? { ...t, runReview: inputOwner(t) } : t) }));
            return;
          }
        } catch {
          if (currentFailure()) get().showToast(i18n.t('chat.runReview.unavailable'));
          return;
        }
        if (turnDiagnostic(effectiveFailure).kind === 'reconciliation' &&
            (!failedTurn.runId || !failedTurn.runReviewResolved)) {
          if (currentFailure()) get().showToast(i18n.t('chat.runReview.unavailable'));
          return;
        }
        if (failedTurn.runId) {
          try {
            const run = await cuemeshClient.getRun(failedTurn.runId, AbortSignal.timeout(10_000));
            if (!run || run.id !== failedTurn.runId || run.session_id !== thread.cuemeshSessionId) {
              if (currentFailure()) get().showToast(i18n.t('chat.runReview.unavailable'));
              return;
            }
            if (run.status === 'completed') {
              clearCachedRunFailure(failedTurn.runId, thread.cuemeshSessionId);
              const owner = currentFailure();
              if (owner) set((s) => ({
                threads: s.threads.map((t) =>
                  t.id === owner.id
                    ? {
                        ...t,
                        turns: t.turns.map((tr) =>
                          tr.id === turnId
                            ? {
                                ...tr,
                                errorText: undefined,
                                failedAtMs: undefined,
                                interrupted: false,
                                runStatus: 'completed',
                                runReviewResolved: undefined,
                              }
                            : tr,
                        ),
                      }
                    : t,
                ),
              }));
              return;
            }
            if (run.status !== 'failed' && run.status !== 'cancelled') {
              return;
            }
          } catch {
            if (currentFailure()) get().showToast(i18n.t('chat.runReview.unavailable'));
            return;
          }
        }
      }
      // Reconciliation can overlap navigation, edits or a timeline refresh.
      const owner = currentFailure();
      if (!owner || !dispatchCatalog(get(), owner)) return;
      if (!currentPanelRun(panel, failedTurn.dccRun)) {
        get().showToast(i18n.t('chat.dccTargetUnavailable'));
        return;
      }
      // A refused or unconfirmed linked retry must not erase the original failure.
      if (!panel) set((s) => ({
        threads: s.threads.map((t) =>
          t.id === thread.id
            ? {
                ...t,
                turns: t.turns.map((tr) =>
                  tr.id === turnId
                    ? { ...tr, errorText: undefined, runStatus: undefined, runReviewResolved: undefined }
                    : tr,
                ),
              }
            : t,
        ),
      }));
      await get().sendPrompt(promptText, {
        quotedText: failedTurn.quotedText,
        fileRefs: [...(failedTurn.fileRefs ?? [])],
        imageRefs: images,
        feedRefs: [...(failedTurn.feedRefs ?? [])],
        threadRefs: [...(failedTurn.threadRefs ?? [])],
        dccRefs: [...(failedTurn.dccRefs ?? [])],
        dccRun: failedTurn.dccRun,
        skillChips: [...(failedTurn.skillChips ?? [])],
        scopedSkills: failedTurn.scopedSkills,
      });
    } finally {
      activeRetries.delete(retryKey);
    }
  },

  selectThread: async (threadId, options) => {
    const prevState = get();
    const thread = prevState.threads.find(
      (t) => t.id === threadId || t.cuemeshSessionId === threadId,
    );
    if (!thread) return;
    const resolvedId = thread.id;
    logTelemetry({
      category: 'thread',
      action: 'thread.select',
      meta: {
        fromThreadId: prevState.activeThreadId,
        toThreadId: resolvedId,
        agentId: thread.agentId,
        isDraft: Boolean(thread.isDraft),
      },
    });
    const connection = cuemeshClient.getConnectionRevision();
    const threadCatalogRequestId = prevState.modelCatalogRequestId + 1;
    recentThreadVisitOrder = touchRecentThreadOrder(recentThreadVisitOrder, resolvedId);
    sessionPrefetcher.cancel(thread.cuemeshSessionId);
    set((current) => {
      const s = withSourceDraft(current);
      const kept = thread.isDraft ? s.threads : s.threads.filter(t => keepThreadWithInput(s, t));
      const evictIds = selectEvictableThreadIds(kept, {
        activeThreadId: resolvedId,
        recentOrder: recentThreadVisitOrder,
      });
      return {
        activeThreadId: resolvedId,
        newChatThreadId: thread.isDraft ? resolvedId : null,
        activeAgentId: thread.agentId,
        modelCatalogRequestId: threadCatalogRequestId,
        ...(options?.pendingModel && { pendingDestinationModel: {
          model: options.pendingModel, owner: ownerKey(engineOwner(thread, thread.agentId, connection)),
        } }),
        ...(!thread.isDraft && prevState.activeThreadId !== resolvedId ? { modelCatalog: pendingCatalog() } : {}),
        railView: 'home',
        ...chatNavigation(s, resolvedId),
        ...(options?.focusComposer ? { composerFocusSeq: s.composerFocusSeq + 1 } : {}),
        ...composerForThread(s, resolvedId, 'select'),
        // Discard abandoned blank New Chat drafts and release cached turns on stale inactive threads.
        threads:
          evictIds.size === 0
            ? kept
            : kept.map((t) => (evictIds.has(t.id) ? { ...t, turns: retainLocalTurns(t, []) } : t)),
      };
    });
    // Apply any image handoffs that finished while this thread was in the
    // background. They were staged against this exact thread id, so a switch
    // to a different thread cannot consume them.
    get().flushStagedImageHandoffs(resolvedId);
    if (thread.isDraft) {
      await refreshDraftModels(thread, prevState.activeAgentId);
      return;
    }
    const prefetched = sessionPrefetcher.consume(thread.cuemeshSessionId);
    const personal = resolvedId === 'personal_voxy-lead' && get().personalEarliestSeq != null;
    const runtime = get().cuemeshRuntimes.find(row => row.agent_id === thread.agentId);
    const managed = !personal && usesSessionModels(thread.agentId, runtime);
    const modelOwner = inputOwner(thread);
    const selected = () => get().activeThreadId === resolvedId && get().activeAgentId === thread.agentId &&
      connection === cuemeshClient.getConnectionRevision() && get().modelCatalogRequestId === threadCatalogRequestId &&
      matchesInputOwner(modelOwner, get().threads.find(row => row.id === resolvedId));
    const readModels = () => cuemeshClient.discoverModelCatalog(thread.agentId, thread.cuemeshSessionId,
      isWrapperAgentId(thread.agentId) ? wrapperBackendOverride(get(), thread.agentId) : runtimeIdForAgent(thread.agentId),
      prevState.activeAgentId !== thread.agentId);
    // Start the destination's process while its history is loading. Only the
    // selected session may publish the result, even on an away-and-back visit.
    const opening = managed && selected() ? readModels().catch(() => unavailableSessionModels()) : null;
    if (personal) await get().syncPersonalTimeline();
    const [hist, runRecords] = personal
      ? [null, null]
      : await Promise.all([
          (prefetched?.connection === connection ? Promise.resolve(prefetched.hist) : null) ??
            cuemeshClient.getSessionMessages(thread.cuemeshSessionId).catch((err) => {
              const message = err instanceof Error ? err.message : String(err);
              get().showToast(`会话历史加载失败 (${thread.cuemeshSessionId}): ${message}`);
              return null;
            }),
          cuemeshClient.listRuns().catch(() => null),
        ]);
    if (connection !== cuemeshClient.getConnectionRevision()) return;
    if (hist) {
      const turns = applyRunReceiptsToTurns(
        parsePersistedMessagesToTurns(sessionMessages(hist.messages, thread.cuemeshSessionId), thread.agentId),
        runRecords,
        thread.cuemeshSessionId,
      );
      const agentObj = get().cuemeshAgents.find((a) => a.id === thread.agentId);
      set((s) => ({
        threads: s.threads.map((t) =>
          t.id === resolvedId && t.cuemeshSessionId === thread.cuemeshSessionId &&
            t.agentId === thread.agentId && (t.running || hist.event_cursor >= t.eventCursor)
            ? {
                ...t,
                historyLoaded: true,
                rawTitleWasSessionId: turns.length > 0 ? false : t.rawTitleWasSessionId,
                turns: t.running ? t.turns : mergeFreshDividers(t.cuemeshSessionId, retainLocalTurns(t, turns)),
                eventCursor: Math.max(t.eventCursor, hist.event_cursor),
                title:
                  turns.length > 0
                    ? deriveSessionTitle(
                        { id: t.cuemeshSessionId, agent_id: t.agentId, updated_at: t.updatedAt },
                        turns,
                        agentObj?.name || t.agentId,
                      )
                    : t.title,
              }
            : t,
        ),
      }));
    }
    if (!selected()) return;
    void get().refreshSessionApprovals(thread.cuemeshSessionId);
    const catalog = await (opening ?? readModels());
    if (selected()) set({ modelCatalog: catalog });
  },

  refreshSessionApprovals: async (sessionId) => {
    const clean = sessionId.trim();
    if (!clean || isDraftThreadId(clean)) return;
    // Track per-session epoch so stale GET snapshots never overwrite newer live events or decisions.
    const connection = cuemeshClient.getConnectionRevision();
    const requestEpoch = bumpApprovalSessionEpoch(clean);
    try {
      const approvals = await cuemeshClient.listSessionApprovals(clean, getApprovalToolContext(clean));
      if (getApprovalSessionEpoch(clean) !== requestEpoch || connection !== cuemeshClient.getConnectionRevision()) return;
      set((s) => {
        const current = (s.pendingApprovalsBySession[clean] ?? []).filter(
          (approval) => approval.session_id === clean && !isSuppressed(approval.run_id) && !isApprovalResolved(approvalKey(approval)),
        );
        // Preserve locally correlated descriptions unless the snapshot provides a resolved replacement.
        const merged = mergeApprovalSnapshotDescriptions(
          approvals.filter((approval) => approval.session_id === clean && !isSuppressed(approval.run_id) &&
            !isApprovalResolved(approvalKey(approval))),
          current,
          (key, fallback) => i18n.t(key, fallback),
        );
        return {
          pendingApprovalsBySession: {
            ...s.pendingApprovalsBySession,
            [clean]: merged,
          },
        };
      });
    } catch {
      // Non-fatal: server might be offline or an older CueMesh build without /approvals.
    }
  },

  upsertPendingApproval: (approval) => {
    const sessionId = approval.session_id?.trim();
    const approvalId = approval.approval_id?.trim();
    if (!sessionId || !approvalId || isSuppressed(approval.run_id)) return;
    // A new server request with a reused identifier is a fresh approval.
    resolvedApprovalIds.delete(approvalKey(approval));
    bumpApprovalSessionEpoch(sessionId);
    set((s) => {
      const existing = s.pendingApprovalsBySession[sessionId] ?? [];
      const filtered = existing.filter((a) => approvalKey(a) !== approvalKey(approval));
      return {
        pendingApprovalsBySession: {
          ...s.pendingApprovalsBySession,
          [sessionId]: [...filtered, approval],
        },
      };
    });
  },

  removePendingApproval: (sessionId, runId, approvalId) => {
    if (!sessionId || !runId || !approvalId) return;
    const key = approvalKey({ session_id: sessionId, run_id: runId, approval_id: approvalId });
    rememberResolvedApproval(key);
    bumpApprovalSessionEpoch(sessionId);
    set((s) => {
      const existing = s.pendingApprovalsBySession[sessionId];
      if (!existing?.some(a => approvalKey(a) === key)) return s;
      return {
        pendingApprovalsBySession: {
          ...s.pendingApprovalsBySession,
          [sessionId]: existing.filter(a => approvalKey(a) !== key),
        },
      };
    });
  },

  resolvePendingApproval: async (sessionId, runId, approvalId, optionId) => {
    const decision = { session_id: sessionId, run_id: runId, approval_id: approvalId, option_id: optionId };
    const key = approvalKey(decision);
    if (isDeciding(get().resolvingApprovalIds, decision)) return;
    const requests = get().pendingApprovalsBySession[sessionId] ?? [];
    if (!pendingDecision(requests, decision)) {
      get().showToast(i18n.t('approval.unconfirmed'));
      await get().refreshSessionApprovals(sessionId);
      return;
    }
    const connection = cuemeshClient.getConnectionRevision();
    bumpApprovalSessionEpoch(sessionId);
    set((s) => ({
      resolvingApprovalIds: { ...s.resolvingApprovalIds, [key]: true },
    }));
    try {
      const receipt = await cuemeshClient.decideRunApproval(runId, approvalId, optionId, sessionId);
      const after = requests.find(item => approvalKey(item) === key)?.requested_seq ?? -1;
      const confirmed = await confirmApprovalReceipt(receipt, decision, after,
        () => connection === cuemeshClient.getConnectionRevision(),
        (cursor, signal) => cuemeshClient.getSessionEvents(sessionId, cursor, signal));
      if (connection !== cuemeshClient.getConnectionRevision()) return;
      if (!confirmed) throw new Error('Approval receipt mismatch');
      get().removePendingApproval(sessionId, runId, approvalId);
    } catch {
      if (connection !== cuemeshClient.getConnectionRevision()) return;
      get().showToast(i18n.t('approval.unconfirmed'));
      await get().refreshSessionApprovals(sessionId);
    } finally {
      set((s) => {
        const nextResolving = { ...s.resolvingApprovalIds };
        delete nextResolving[key];
        return { resolvingApprovalIds: nextResolving };
      });
    }
  },

  prefetchThread: (threadId) => {
    const state = get();
    if (!threadId || threadId === state.activeThreadId) return;
    const thread = state.threads.find((t) => t.id === threadId);
    if (!thread || thread.isDraft || !thread.cuemeshSessionId) return;
    if (thread.turns.length > 0) return;
    sessionPrefetcher.schedule(thread.cuemeshSessionId);
  },

  cancelPrefetchThread: (threadId) => {
    const thread = get().threads.find((t) => t.id === threadId);
    if (!thread?.cuemeshSessionId) return;
    sessionPrefetcher.cancel(thread.cuemeshSessionId);
  },

  setSidebarQuery: (sidebarQuery) => set({ sidebarQuery }),

  togglePinThread: (threadId) => {
    const target = get().threads.find((t) => t.id === threadId);
    const nextPinned = !target?.pinned;
    set((s) => ({
      threads: s.threads.map((t) => (t.id === threadId ? { ...t, pinned: nextPinned } : t)),
    }));
    if (target?.cuemeshSessionId && !target.cuemeshSessionId.startsWith('personal_')) {
      void cuemeshClient
        .updateSessionMeta(target.cuemeshSessionId, { pinned: nextPinned })
        .catch(() => undefined);
    }
  },

  renameThread: async (threadId, rawTitle) => {
    const title = rawTitle.trim();
    if (!title) return;
    const target = get().threads.find((t) => t.id === threadId);
    set((s) => ({
      threads: s.threads.map((t) => (t.id === threadId ? { ...t, title } : t)),
    }));
    if (target?.cuemeshSessionId) {
      await cuemeshClient
        .updateSessionMeta(target.cuemeshSessionId, { title })
        .catch(() => undefined);
    }
  },

  deleteThread: async (threadId) => {
    const target = get().threads.find((t) => t.id === threadId);
    if (!target || target.cuemeshSessionId?.startsWith('personal_')) {
      get().showToast(i18n.t('threadMenu.cannotDeleteInbox', 'Primary inbox cannot be deleted'));
      return;
    }
    const owner = inputOwner(target);
    sessionPrefetcher.invalidate(target.cuemeshSessionId);
    try {
      await cuemeshClient.deleteSession(target.cuemeshSessionId);
    } catch {
      // Remove locally even if already deleted remotely.
    }
    if (!matchesInputOwner(owner, get().threads.find(t => t.id === threadId))) return;
    set(s => closeThreadDraft(s, target, true));
    get().showToast(i18n.t('threadMenu.deleted', 'Thread deleted'));
  },

  archiveThread: async (threadId) => {
    const target = get().threads.find((t) => t.id === threadId);
    if (!target || target.cuemeshSessionId?.startsWith('personal_')) return;
    const owner = inputOwner(target);
    await cuemeshClient
      .updateSessionMeta(target.cuemeshSessionId, { archived: true })
      .catch(() => undefined);
    if (!matchesInputOwner(owner, get().threads.find(t => t.id === threadId))) return;
    set(s => closeThreadDraft(s, target, false));
    get().showToast(i18n.t('threadMenu.archived', 'Thread archived'));
  },

  forkThread: async (threadId) => {
    const source = get().threads.find((t) => t.id === threadId);
    if (!source) return;
    try {
      const forkedSess = await cuemeshClient.forkSession({
        sourceSessionId: source.cuemeshSessionId,
        targetAgentId: source.agentId,
      });
      if (!forkedSess || typeof forkedSess.id !== 'string' || !forkedSess.id.trim()) {
        throw new Error('Invalid fork response: missing session id');
      }
      const hist = await cuemeshClient
        .getSessionMessages(forkedSess.id)
        .catch(() => ({ messages: [], event_cursor: -1 }));
      const turns = parsePersistedMessagesToTurns(hist.messages, source.agentId);
      const newThread: WorkbenchThread = {
        id: forkedSess.id,
        cuemeshSessionId: forkedSess.id,
        agentId: source.agentId,
        title: `⑂ ${source.title}`,
        forkedFrom: source.id,
        projectDir: source.projectDir,
        gitBranch: source.gitBranch,
        worktreePath: source.worktreePath,
        running: false,
        eventCursor: hist.event_cursor,
        updatedAt: forkedSess.updated_at,
        turns,
      };
      set((s) => ({
        threads: [newThread, ...s.threads],
        ...composerForThread(s, newThread.id),
        activeThreadId: newThread.id,
        activeAgentId: source.agentId,
        railView: 'home',
      }));
      get().showToast(i18n.t('toast.forkedSession', { title: newThread.title }));
    } catch {
      get().showToast(i18n.t('threadMenu.forkFailed', 'Failed to fork thread'));
    }
  },

  cleanupEmptyThreads: async () => {
    const state = get();
    const { threads, activeThreadId } = state;
    const savedDrafts = savedDraftThreadIds(state);
    const activeDraft = Boolean(state.composerText || state.composerVoiceMeta || hasDraftInputs(state));
    const candidates = threads.filter(
      (t) =>
        !t.pinned &&
        !t.running &&
        t.id !== activeThreadId &&
        !savedDrafts.has(t.id) &&
        !t.cuemeshSessionId?.startsWith('personal_') &&
        (t.turns.length === 0 &&
          (/^ses_[0-9a-f]{8,}/i.test(t.title.trim()) ||
            t.title.trim() === '新聊天' ||
            t.title.trim() === 'New Conversation' ||
            t.title.trim() === 'New chat')),
    );
    const ids = candidates.map((t) => t.cuemeshSessionId);
    const { deletedCount, deletedIds } = await cuemeshClient.cleanupEmptySessions(ids, !savedDrafts.size && !activeDraft);
    if (deletedCount > 0) {
      if (deletedIds?.length) {
        const removedSet = new Set(deletedIds.filter(id => ids.includes(id)));
        set((s) => ({
          threads: s.threads.filter((t) => !removedSet.has(t.cuemeshSessionId)),
        }));
      }
      await get().refreshSessionsList();
    }
    const count = deletedCount;
    get().showToast(
      count > 0
        ? i18n.t('threadMenu.cleanedCount', {
            count,
            defaultValue: `Cleaned ${count} empty threads`,
          })
        : i18n.t('threadMenu.nothingToClean', 'No empty threads to clean'),
    );
    return count;
  },

  attachThreadRef: async (sessionId, fallbackTitle) => {
    if (!sessionId) return;
    if (get().pendingThreadRefs.some((r) => r.sessionId === sessionId)) return;
    const isCurrent = captureDraftGuard(get());
    const threadObj = get().threads.find(
      (t) => t.cuemeshSessionId === sessionId || t.id === sessionId,
    );
    const digestRes = await cuemeshClient
      .getSessionContextDigest(sessionId, { limit: 16, maxChars: 3600 })
      .catch(() => ({
        session_id: sessionId,
        title: fallbackTitle || threadObj?.title || sessionId,
        agent_id: undefined as string | undefined,
        message_count: 0,
        formatted_digest: '',
      }));
    if (!isCurrent(get()) || digestRes.session_id !== sessionId) return;
    const ref: AttachedThreadRef = {
      sessionId,
      title: fallbackTitle || threadObj?.title || digestRes.title || sessionId,
      agentId: threadObj?.agentId || digestRes.agent_id,
      threadKind: threadObj?.threadKind,
      digest: digestRes.formatted_digest,
      messageCount: digestRes.message_count,
    };
    set((s) => ({
      pendingThreadRefs: s.pendingThreadRefs.some((r) => r.sessionId === sessionId)
        ? s.pendingThreadRefs
        : [...s.pendingThreadRefs, ref],
    }));
    get().showToast(
      i18n.t('threadMenu.referencedToast', {
        title: ref.title,
        defaultValue: `Referenced thread "${ref.title}"`,
      }),
    );
  },

  removePendingThreadRef: (sessionId) =>
    set((s) => ({
      pendingThreadRefs: s.pendingThreadRefs.filter((r) => r.sessionId !== sessionId),
    })),

  setSpecialistModalOpen: (specialistModalOpen) => set({ specialistModalOpen }),
  setBotDrawerAgentId: (botDrawerAgentId) => set({ botDrawerAgentId }),

  createSpecialistAgent: async (input) => {
    const connection = cuemeshClient.getConnectionRevision();
    const current = () => connection === cuemeshClient.getConnectionRevision();
    const before = get();
    let created: CueMeshAgentProfile;
    try {
      created = await cuemeshClient.createSpecialistAgent({
        templateId: input.templateId,
        name: input.name,
        avatar: input.avatar,
        description: input.description,
        instructions: input.instructions,
      });
      if (!current() || !created.id || before.cuemeshAgents.some(row => row.id === created.id)) {
        throw new Error('Unverified agent receipt');
      }
    } catch {
      if (current()) get().showToast(i18n.t('channelSetup.createFailed'));
      return null;
    }

    // POST has committed. A later failure must never invite a duplicate creation.
    set(state => ({
      cuemeshAgents: [...state.cuemeshAgents.filter(row => row.id !== created.id), created],
      specialistModalOpen: false,
    }));
    let incomplete = false;
    if (input.model && input.model !== created.model) {
      try {
        await cuemeshClient.setAgentModel(created.id, input.model);
        if (!current()) return created;
        created = { ...created, model: input.model };
        set(state => ({ cuemeshAgents: state.cuemeshAgents.map(row => row.id === created.id ? created : row) }));
      } catch {
        incomplete = true;
      }
    }
    if (!current()) return created;
    if (input.bindPlatform && input.bindPlatform !== 'none') {
      const confirmed = await get().saveBotBinding({
        agentId: created.id, platform: input.bindPlatform,
        botName: input.botName?.trim() || created.name,
        webhookUrl: input.webhookUrl?.trim(),
        appId: input.appId, secretSign: input.secretSign, enabled: true, autoReply: false,
      });
      if (!confirmed) incomplete = true;
    }
    if (!current()) return created;
    try {
      const rows = await cuemeshClient.listAgents();
      if (!current()) return created;
      if (rows.some(row => row.id === created.id)) set({ cuemeshAgents: rows });
      else incomplete = true;
      if (get().activeThreadId === before.activeThreadId && get().activeAgentId === before.activeAgentId) {
        await get().createNewThread(created.id);
      }
    } catch {
      incomplete = true;
    }
    if (current()) get().showToast(i18n.t(incomplete ? 'channelSetup.createdPartial' : 'agents.toastCreated', { name: created.name }));
    return created;
  },

  saveBotBinding: async binding => {
    if (changingBinding) return false;
    changingBinding = true;
    ++bindingRevision;
    const previous = get().botBindings;
    const connection = cuemeshClient.getConnectionRevision();
    try {
      const owner = binding.agentId;
      const native = isTauriRuntime();
      if (!owner || !binding.botName.trim() || (native && !usesManagedCueMeshOrigin(cuemeshClient.getBaseUrl())) ||
          get().cuemeshAgents.filter(row => row.id === owner).length !== 1 ||
          (binding.id && previous.filter(row => row.id === binding.id && row.agentId === owner &&
            row.platform === binding.platform && !row.cuemeshChannelId).length !== 1)) {
        throw new Error('Unverified binding owner');
      }
      const receipt = native ? await invokeNativeSaveBotBinding(binding) : await cuemeshClient.saveBotBinding(binding);
      if (connection !== cuemeshClient.getConnectionRevision()) return false;
      if (!Array.isArray(receipt)) throw new Error('Missing binding receipt');
      const matches = receipt.filter(row => row?.id?.trim() && row.id === row.id.trim() &&
        row.agentId === owner && row.platform === binding.platform && row.botName === binding.botName &&
        (binding.enabled == null || binding.enabled === row.enabled) &&
        (binding.autoReply == null || binding.autoReply === row.autoReply) &&
        (binding.id ? binding.id === row.id : !previous.some(old => old.id === row.id)));
      if (matches.length !== 1 || receipt.filter(row => row.id === matches[0]?.id).length !== 1) {
        throw new Error('Unverified binding receipt');
      }
      const bindings = native ? await cuemeshClient.listBotBindings(receipt) : receipt;
      if (connection !== cuemeshClient.getConnectionRevision()) return false;
      set({ botBindings: bindings });
      get().showToast(i18n.t('bots.toastSaved', { name: binding.botName }));
      return true;
    } catch {
      if (connection === cuemeshClient.getConnectionRevision()) get().showToast(i18n.t('channelSetup.saveFailed'));
      return false;
    } finally {
      ++bindingRevision;
      changingBinding = false;
    }
  },

  deleteBotBinding: async bindingId => {
    if (changingBinding) return;
    changingBinding = true;
    ++bindingRevision;
    const connection = cuemeshClient.getConnectionRevision();
    try {
      const native = isTauriRuntime();
      const rows = get().botBindings.filter(row => row.id === bindingId);
      if (!bindingId || rows.length !== 1 || rows[0].cuemeshChannelId ||
          (native && !usesManagedCueMeshOrigin(cuemeshClient.getBaseUrl()))) {
        throw new Error('Unverified channel');
      }
      const receipt = native ? await invokeNativeDeleteBotBinding(bindingId) : await cuemeshClient.deleteBotBinding(bindingId);
      if (!Array.isArray(receipt) || receipt.some(row => row.id === bindingId)) throw new Error('Unverified removal');
      if (connection !== cuemeshClient.getConnectionRevision()) return;
      const bindings = native ? await cuemeshClient.listBotBindings(receipt) : receipt;
      if (connection !== cuemeshClient.getConnectionRevision()) return;
      set((s) => {
        const nextSubs = s.feedPreferences.subscriptions
          ? {
              ...s.feedPreferences.subscriptions,
              channelIds: s.feedPreferences.subscriptions.channelIds.filter(
                (id) => id !== bindingId,
              ),
            }
          : undefined;
        return {
          botBindings: bindings,
          feedPreferences: nextSubs
            ? { ...s.feedPreferences, subscriptions: nextSubs }
            : s.feedPreferences,
        };
      });
    } catch {
      if (connection === cuemeshClient.getConnectionRevision()) get().showToast(i18n.t('channelSetup.removeFailed'));
    } finally {
      ++bindingRevision;
      changingBinding = false;
    }
  },

  refreshBotBindings: async () => {
    if (changingBinding) return 'unavailable' as const;
    const revision = ++bindingRevision;
    const connection = cuemeshClient.getConnectionRevision();
    try {
      const bindings = await readChannelBindings();
      if (revision === bindingRevision && connection === cuemeshClient.getConnectionRevision()) {
        set({ botBindings: bindings });
      }
    } catch {
      if (revision === bindingRevision && connection === cuemeshClient.getConnectionRevision()) set({ botBindings: [] });
      return 'unavailable' as const;
    }
  },

  testBotChannelMessage: async (bindingId, text, sender) => {
    try {
      const dispatched = await cuemeshClient.testBotBindingDispatch({
        bindingId,
        text,
        sender,
      });
      const bindings = await cuemeshClient.listBotBindings();
      set({ botBindings: bindings, botDrawerAgentId: null });

      // Refresh sessions from CueMesh so the real bot session & active run appear immediately!
      const rawSessions = await cuemeshClient.listSessions();
      const existingIds = new Set(get().threads.map((t) => t.id));
      const targetRaw = rawSessions.find((s) => s.id === dispatched.sessionId);

      const optimisticTurn: ChatTurn = {
        id: `turn_${dispatched.runId}`,
        runId: dispatched.runId,
        agentId: dispatched.agentId,
        source: dispatched.platform.toUpperCase(),
        userText: `[${dispatched.platform.toUpperCase()} Bot] ${text}`,
        fileRefs: [],
        imageRefs: [],
        dccRefs: [],
        skillChips: [],
        thoughtText: `Inbound ${dispatched.platform.toUpperCase()} webhook routed via CueMesh to agent ${dispatched.agentId} (run ${dispatched.runId})`,
        thoughtDurationSec: '0.4',
        steps: [
          {
            id: `step_ing_${dispatched.runId}`,
            status: 'done',
            text: `${dispatched.platform.toUpperCase()} Channel Ingress -> ${dispatched.agentId}`,
          },
          {
            id: `step_run_${dispatched.runId}`,
            status: 'running',
            text: `CueMesh ACP Run (${dispatched.runId.slice(0, 12)})`,
          },
        ],
        steeredNotes: [],
        replyMarkdown: '',
        streaming: true,
        timestamp: formatClock(),
      };

      if (!existingIds.has(dispatched.sessionId)) {
        const newThread: WorkbenchThread = {
          id: dispatched.sessionId,
          cuemeshSessionId: dispatched.sessionId,
          agentId: dispatched.agentId,
          title: `[${dispatched.platform.toUpperCase()}] ${text.slice(0, 28)}`,
          sourceChannel: dispatched.platform,
          running: true,
          activeRunId: dispatched.runId,
          eventCursor: -1,
          updatedAt: targetRaw?.updated_at || new Date().toISOString(),
          turns: [optimisticTurn],
        };
        set((s) => ({
          threads: [newThread, ...s.threads],
          ...composerForThread(s, newThread.id),
          activeThreadId: newThread.id,
          activeAgentId: dispatched.agentId,
          railView: 'home',
        }));
      } else {
        set((s) => ({
          threads: s.threads.map((t) =>
            t.id === dispatched.sessionId
              ? {
                  ...t,
                  running: true,
                  activeRunId: dispatched.runId,
                  sourceChannel: dispatched.platform,
                  turns: [...t.turns, optimisticTurn],
                }
              : t,
          ),
          ...composerForThread(s, dispatched.sessionId),
          activeThreadId: dispatched.sessionId,
          activeAgentId: dispatched.agentId,
          railView: 'home',
        }));
      }

      get().showToast(
        i18n.t('bots.toastDispatched', {
          platform: dispatched.platform.toUpperCase(),
          runId: dispatched.runId.slice(0, 10),
        }),
      );

      // Stream the live bot run to completion!
      const finalRun = await watchWorkbenchRun({
        sessionId: dispatched.sessionId,
        runId: dispatched.runId,
        initialCursor: -1,
        onEvents: (events, nextCursor, snapshots) => {
          set((s) => ({
            pendingApprovalsBySession: applyApprovalEventsToMap(
              s.pendingApprovalsBySession,
              dispatched.sessionId,
              events,
            ),
            threads: s.threads.map((t) => {
              if (t.id !== dispatched.sessionId) return t;
              return {
                ...t,
                eventCursor: Math.max(t.eventCursor, nextCursor),
                turns: t.turns.map((turn) =>
                  turn.runId === dispatched.runId
                    ? applyLiveCueMeshEventsToTurn(turn, events, undefined, snapshots)
                    : turn,
                ),
              };
            }),
          }));
        },
      });
      if (!finalRun) return;

      set((s) => ({
        pendingApprovalsBySession: clearApprovalsForRun(
          s.pendingApprovalsBySession,
          dispatched.sessionId,
          dispatched.runId,
        ),
        threads: s.threads.map((t) =>
          t.id === dispatched.sessionId
            ? updateThreadTurns(t, t.turns.map((turn) =>
              turn.runId === dispatched.runId
                ? {
                    ...turn,
                    streaming: false,
                    replyMarkdown: finalReply(finalRun, turn.replyMarkdown, turn.replySource),
                    interrupted: finalRun.status === 'cancelled',
                    errorText: finalRun.status === 'failed' ? storedTurnFailure(finalRun.error) : undefined,
                    runStatus: terminalRunStatus(finalRun.status),
                    failedAtMs: finalRun.status === 'failed' || finalRun.status === 'cancelled'
                      ? Date.now()
                      : undefined,
                    steps: settledSteps(turn.steps, finalRun.status),
                  }
                : turn,
              ))
            : t,
        ),
      }));
    } catch (err) {
      get().showToast(err instanceof Error ? err.message : String(err));
    }
  },

  delegateToSpecialist: async (specialistAgentId, promptText) => {
    const newThreadId = await get().createNewThread(specialistAgentId);
    if (!newThreadId || get().activeThreadId !== newThreadId) return;
    await get().sendPrompt(promptText);
  },

  setComposerText: (composerText, voice) =>
    set((s) => {
      const nextVoiceMeta = composerText.trim() ? voice ?? s.composerVoiceMeta : null;
      if (!s.activeThreadId) return { composerText, composerVoiceMeta: nextVoiceMeta };
      const nextDrafts = { ...s.draftsByThreadId };
      if (composerText) {
        nextDrafts[s.activeThreadId] = composerText;
      } else {
        delete nextDrafts[s.activeThreadId];
      }
      return {
        composerText,
        composerVoiceMeta: nextVoiceMeta,
        draftsByThreadId: nextDrafts,
        composerRevision: { ...s.composerRevision, [s.activeThreadId]: (s.composerRevision[s.activeThreadId] ?? 0) + 1 },
      };
    }),
  setComposerVoiceMeta: (composerVoiceMeta) => set({ composerVoiceMeta }),
  stageImageHandoff: (entry) =>
    set((s) => ({ stagedImageHandoffs: [...s.stagedImageHandoffs, entry] })),
  flushStagedImageHandoffs: (threadId) => {
    let outcome: 'applied' | 'staged' | 'discarded' = 'discarded';
    set((s) => {
      // Only apply when the originating thread is active, so a resolution that
      // finished after a thread switch can never touch a different draft.
      if (s.activeThreadId !== threadId) {
        outcome = s.stagedImageHandoffs.some((e) => e.threadId === threadId) ? 'staged' : 'discarded';
        return {};
      }
      const matching = s.stagedImageHandoffs.filter((entry) => entry.threadId === threadId);
      if (matching.length === 0) return {};
      const currentRevision = s.composerRevision[threadId] ?? 0;
      // Drop handoffs whose draft was edited after they were staged; applying
      // them would overwrite a newer user edit.
      const applicable = matching.filter((entry) => entry.revision === currentRevision);
      outcome = applicable.length > 0 ? 'applied' : 'discarded';
      const images = applicable.map((e) => e.image);
      // Retain the instruction for every applied image, in staging order,
      // instead of dropping all but the final entry's prompt.
      const prompt = applicable.map((e) => e.prompt).filter(Boolean).join('\n');
      const baseText = s.composerText;
      const mergedText = baseText && prompt ? `${baseText}\n${prompt}` : baseText || prompt;
      const nextDrafts = { ...s.draftsByThreadId };
      if (mergedText) nextDrafts[threadId] = mergedText;
      else delete nextDrafts[threadId];
      return {
        stagedImageHandoffs: s.stagedImageHandoffs.filter((e) => e.threadId !== threadId),
        composerText: mergedText,
        draftsByThreadId: nextDrafts,
        pendingImages: images.length > 0 ? [...s.pendingImages, ...images] : s.pendingImages,
        // Do NOT advance composerRevision here. It is the user-edit watermark
        // used for stale detection; advancing it on handoff made a second
        // handoff staged at the same revision look stale and get dropped.
      };
    });
    return outcome;
  },
  setQuotedSelection: (quotedSelection) => set({ quotedSelection }),
  setFilePickerOpen: (filePickerOpen) => set({ filePickerOpen }),
  // Search results belong to the picker. Other surfaces share the unfiltered inventory.
  searchFiles: (query, signal) => cuemeshClient.searchWorkspaceFiles(query, signal),

  attachWorkspaceFile: async (item, signal) => {
    const isCurrent = captureDraftGuard(get());
    const isStale = () => signal?.aborted || !isCurrent(get()) ||
      get().pendingFiles.some((f) => f.path === item.path) ||
      get().pendingFiles.length + get().pendingImages.length >= attachmentLimit;
    if (isStale()) return;
    let previewContent = '';
    let readState: AttachedFileRef['readState'];
    if (isPreviewText(item) && canPreviewChatPath(item.path)) {
      try {
        const loaded = await cuemeshClient.readWorkspaceFile(item.path, signal, 'document-preview');
        if (isStale()) return;
        previewContent = loaded.content.slice(0, 3000);
        set((s) => ({ loadedFiles: { ...s.loadedFiles, [item.path]: loaded } }));
      } catch {
        readState = 'failed';
      }
    }
    if (isStale()) return;
    const ref: AttachedFileRef = {
      id: `file_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name: attachmentName(item.name),
      readState,
      path: item.path,
      relativePath: item.relativePath,
      ext: item.ext,
      sizeBytes: item.sizeBytes,
      language: item.language,
      previewContent,
    };
    set((s) => ({
      pendingFiles: [...s.pendingFiles, ref],
    }));
  },

  attachNativeFileList: async (files) => {
    const { pendingFiles, pendingImages, activeThreadId, activeAgentId, cuemeshRuntimes } = get();
    const limit = runtimeAttachmentCount(cuemeshRuntimes.find(item => item.agent_id === activeAgentId) as AgentRuntime | undefined);
    const room = Math.max(0, limit - pendingFiles.length - pendingImages.length);
    if (files.length > room) get().showToast(i18n.t('chat.attachments.limit', { count: limit }));
    const selections = Array.from(files).slice(0, room).map(file => localSelection(file, crypto.randomUUID()));
    if (!selections.length) return;
    set(s => ({ pendingFiles: [...s.pendingFiles, ...selections] }));
    // Keep selection order, even when a large screenshot precedes a small one.
    for (const file of selections) {
      if (get().activeThreadId !== activeThreadId) return;
      await get().retryPendingFile(file.id);
    }
  },

  retryPendingImage: async (id) => {
    const { pendingImages, activeThreadId, threads } = get();
    const isCurrent = captureDraftGuard(get());
    const image = pendingImages.find(item => item.id === id && item.uploadState === 'failed');
    const sessionId = threads.find(thread => thread.id === activeThreadId && !thread.isDraft)?.cuemeshSessionId;
    if (!sessionId || !image) return;
    const uploading: AttachedImageRef = { ...image, uploadState: 'uploading' };
    set(s => ({ pendingImages: s.pendingImages.map(item => item === image ? uploading : item) }));
    const result = await uploadImage(image, sessionId, cuemeshClient.getConnectionRevision());
    set(s => {
      if (!s.pendingImages.includes(uploading)) return s;
      const owner = s.threads.find(t => t.id === s.activeThreadId);
      if (owner?.id !== activeThreadId || owner.cuemeshSessionId !== sessionId) {
        return { pendingImages: s.pendingImages.filter(item => item !== uploading) };
      }
      const replacement = isCurrent(s) ? result : image;
      return { pendingImages: s.pendingImages.map(item => item === uploading ? replacement : item) };
    });
  },

  retryPendingFile: async (id) => {
    const isCurrent = captureDraftGuard(get());
    const file = get().pendingFiles.find(item => item.id === id);
    if (!file || file.metadataOnly || (!file.localFile && (!canPreviewChatPath(file.path) || !isPreviewText(file)))) return;
    const reading: AttachedFileRef = { ...file, readState: 'reading' };
    set(s => ({ pendingFiles: s.pendingFiles.map(item => item === file ? reading : item) }));
    let result: AttachedFileRef | AttachedImageRef;
    try {
      if (file.localFile) result = await readSelection(file);
      else {
        const loaded = await cuemeshClient.readWorkspaceFile(file.path, undefined, 'document-preview');
        result = { ...file, readState: undefined, previewContent: loaded.content.slice(0, 3000) };
      }
    } catch {
      result = { ...file, readState: 'failed' };
    }
    set(s => {
      if (!s.pendingFiles.includes(reading)) return s;
      if (!isCurrent(s)) return { pendingFiles: s.pendingFiles.filter(item => item !== reading) };
      if ('dataUrl' in result) return {
        pendingFiles: s.pendingFiles.filter(item => item !== reading),
        pendingImages: [...s.pendingImages, result],
      };
      return { pendingFiles: s.pendingFiles.map(item => item === reading ? result : item) };
    });
  },

  attachNativeFilePaths: async (files) => {
    const threadId = get().activeThreadId;
    const runtime = get().cuemeshRuntimes.find(item => item.agent_id === get().activeAgentId) as AgentRuntime | undefined;
    const limit = runtimeAttachmentCount(runtime);
    for (const file of files) {
      if (get().activeThreadId !== threadId) return;
      if (!runtimeAttachmentRoom(get().pendingFiles.length + get().pendingImages.length, runtime)) {
        get().showToast(i18n.t('chat.attachments.limit', { count: limit }));
        return;
      }
      const name = attachmentName(file.name || file.path);
      const ext = name.includes('.') ? `.${name.split('.').pop()}` : '';
      const ref: AttachedFileRef = {
        id: `file_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        name,
        path: file.path,
        relativePath: name,
        ext,
        sizeBytes: Math.max(0, Number(file.sizeBytes) || 0),
        language: ext.replace('.', '') || 'plaintext',
      };
      set((s) => {
        if (s.activeThreadId !== threadId) return s;
        const duplicate = s.pendingFiles.some((pending) => pending.path === ref.path);
        return duplicate ? s : { pendingFiles: [...s.pendingFiles, ref] };
      });
    }
  },

  removePendingFile: (id) =>
    set((s) => ({ pendingFiles: s.pendingFiles.filter((f) => f.id !== id) })),

  removePendingImage: (id) =>
    set((s) => ({ pendingImages: s.pendingImages.filter((img) => img.id !== id) })),

  removePendingFeedRef: (id) =>
    set((s) => ({ pendingFeedRefs: s.pendingFeedRefs.filter((item) => item.id !== id) })),

  togglePendingDccRef: (dccId) =>
    set((s) => {
      const removing = s.pendingDccRefs.includes(dccId);
      const pendingDccBindings = { ...s.pendingDccBindings };
      const binding = captureDccBinding(s.instances, dccId);
      if (removing) delete pendingDccBindings[dccId];
      else if (binding) pendingDccBindings[dccId] = binding;
      return {
        pendingDccBindings,
        pendingDccRefs: removing
          ? s.pendingDccRefs.filter((x) => x !== dccId)
          : [...s.pendingDccRefs, dccId],
      };
    }),

  setActiveBoundDccId: (activeBoundDccId) => set((s) => ({
    activeBoundDccId,
    activeDccBinding: activeBoundDccId ? captureDccBinding(s.instances, activeBoundDccId) : undefined,
  })),

  togglePendingSkill: async (skillId, kind) => {
    const state = get();
    const exists = state.pendingSkillIds.includes(skillId);
    if (exists) {
      set((s) => ({
        pendingSkillIds: s.pendingSkillIds.filter((id) => id !== skillId),
        pendingScopedSkills: s.pendingScopedSkills.filter(item => item.id !== skillId),
      }));
      return;
    }
    if (kind) {
      const selected = captureSkill(skillId, kind, state.activeAgentId, cuemeshClient.getConnectionRevision(),
        state, resolveCurrentSurfaceSource());
      if (!selected) {
        state.showToast(i18n.t('chat.dccTargetUnavailable'));
        return;
      }
      set({ pendingSkillIds: [...state.pendingSkillIds, skillId], pendingScopedSkills: [...state.pendingScopedSkills, selected] });
      return;
    }
    set((s) => ({ pendingSkillIds: [...s.pendingSkillIds, skillId] }));
    if (!get().hydratedSkills[skillId]) {
      const hydrated = await hydrateSkill(skillId).catch(() => null);
      if (hydrated) {
        set((s) => ({ hydratedSkills: { ...s.hydratedSkills, [skillId]: hydrated } }));
      }
    }
  },

  sendPrompt: async (overrideText, retryPayload, opts) => {
    let state = get();
    const foreground = takeForegroundSend(opts);
    const direct = consumeDirectText(opts);
    const connection = cuemeshClient.getConnectionRevision();
    if (direct && !foreground && changingSessionChoice && state.pendingModelWrite === state.activeAgentId &&
        linkedDcc() === undefined && !state.activeBoundDccId && !state.pendingDccRefs.length &&
        !state.composerVoiceMeta && !selectedEngine(state, connection) && !overrideText && !retryPayload &&
        !opts?.queuedDccRun && !opts?.preservePendingInputs) {
      const draft = captureDraftGuard(state);
      const policy = useSessionPolicyStore.getState().state;
      const owns = () => connection === cuemeshClient.getConnectionRevision() && draft(get()) &&
        useSessionPolicyStore.getState().state === policy && linkedDcc() === undefined &&
        !selectedEngine(get(), connection);
      if (!(await changingSessionChoice.wait(state, get, owns)) || !owns()) return;
      state = get();
    }
    const isExplicitRetry = Boolean(retryPayload);
    const useOwnInputs = isExplicitRetry || Boolean(opts?.preservePendingInputs);
    const panel = linkedDcc();
    const recordedRun = opts?.queuedDccRun ?? retryPayload?.dccRun;
    const replay = isExplicitRetry || (opts && 'queuedDccRun' in opts);
    if (panel !== undefined && (!panel || !currentLinkedDcc(panel, cuemeshClient.getBaseUrl()) ||
        (replay && !matchesLinkedRun(panel, recordedRun)) ||
        (retryPayload?.dccRun && !matchesLinkedRun(panel, retryPayload.dccRun)))) {
      state.showToast(i18n.t('chat.dccTargetUnavailable'));
      return;
    }
    const rawText = (overrideText ?? state.composerText).trim();
    if (!useOwnInputs && (state.pendingFiles.some(file => file.readState) ||
        state.pendingImages.some(image => image.uploadState === 'uploading'))) {
      state.showToast(i18n.t('chat.attachments.resolve'));
      return;
    }
    if (
      !rawText &&
      !isExplicitRetry &&
      state.pendingFiles.length === 0 &&
      state.pendingImages.length === 0 &&
      state.pendingFeedRefs.length === 0 &&
      state.pendingThreadRefs.length === 0
    ) {
      return;
    }

    let thread = state.threads.find((t) => t.id === state.activeThreadId);
    if (currentRunReview(thread)) return;
    const plan = selectedEngine(state, connection);
    if (foreground ? (overrideText !== undefined || retryPayload || opts?.preservePendingInputs || opts?.queuedDccRun ||
        plan || !foreground.current()) : (thread && displayedFullAccess(thread.cuemeshSessionId))) {
      if (thread && !foreground && !useOwnInputs && overrideText === undefined && !panel && !plan) {
        useSessionPolicyStore.getState().requestReview({
          sessionId: thread.cuemeshSessionId, agentId: thread.agentId, connectionRevision: connection,
        });
        return;
      }
      state.showToast(blockedFullAccessMessage());
      return;
    }
    if (plan) {
      const blocked = engineBlocker(state, overrideText !== undefined || isExplicitRetry || !!opts?.preservePendingInputs || !!opts?.queuedDccRun);
      if (blocked) {
        state.showToast(i18n.t(blocked));
        return;
      }
    }
    const draft = !thread || thread.isDraft || isDraftThreadId(thread.cuemeshSessionId);
    if (foreground && (hasDraftInputs(state) || state.pendingScopedSkills.length || state.activeBoundDccId ||
        state.agentAffinities[thread?.agentId || state.activeAgentId]?.mode === 'pinned')) {
      state.showToast(i18n.t('accessReview.textOnly'));
      return;
    }
    if (draft && pendingFor(state.pendingDestinationModel,
      engineOwner(thread, state.activeAgentId || state.leadAgentId, connection))) return;
    const needsSession = draft && !plan && state.modelCatalog.sessionManaged;
    if (needsSession && (!state.cuemeshOnline || state.pendingModelWrite || state.runtimeChangePending ||
        state.cuemeshAgents.some(agent => agent.id === (thread?.agentId || state.activeAgentId) && agent.can_chat === false))) return;
    let currentCatalog = needsSession ? null : dispatchCatalog(state, thread, plan);
    if (!currentCatalog && !needsSession) return;
    let registration = captureRegistration(registrationScope(thread, connection,
      state.activeAgentId || state.leadAgentId, state.draftWorktreePath || state.draftProjectDir || ''));
    if (draft) {
      const submissionKey = thread?.id || `draft:${state.activeAgentId || state.leadAgentId}`;
      if (pendingDraftSubmissions.has(submissionKey)) {
        return;
      }
      pendingDraftSubmissions.add(submissionKey);
      try {
        const materializedId = await get().materializeDraftThread(thread?.id);
        if (!materializedId || connection !== cuemeshClient.getConnectionRevision() || get().activeThreadId !== materializedId) return;
        const current = get();
        if (!useOwnInputs && (state.pendingFiles !== current.pendingFiles || state.pendingImages !== current.pendingImages ||
            state.pendingThreadRefs !== current.pendingThreadRefs || state.pendingFeedRefs !== current.pendingFeedRefs ||
            state.quotedSelection !== current.quotedSelection || state.pendingSkillIds !== current.pendingSkillIds ||
            state.pendingDccRefs !== current.pendingDccRefs || state.composerText !== current.composerText)) return;
        thread = current.threads.find((t) => t.id === materializedId);
        if (!thread || pendingFor(current.pendingDestinationModel, engineOwner(thread, thread.agentId, connection))) return;
        if (needsSession) {
          if (current.draftGeneration !== state.draftGeneration || current.activeAgentId !== state.activeAgentId ||
              !current.modelCatalog.sessionManaged || currentRunReview(thread)) return;
          currentCatalog = dispatchCatalog(current, thread);
        }
        registration = materializeRegistration(registration, thread, connection);
      } finally {
        pendingDraftSubmissions.delete(submissionKey);
      }
    }

    if (!currentCatalog) return;
    if (!thread.cuemeshSessionId?.trim() || !thread.agentId?.trim()) {
      get().showToast(i18n.t('chat.failure.notReady'));
      return;
    }
    const inputRevision = get().composerRevision[thread.id] ?? 0;
    // A restored draft has one send path. A lost receipt is not permission to
    // submit the same operation again, even if the latest history is empty.
    const restoredFailure = panel && !useOwnInputs && overrideText === undefined
      ? restoredPanelFailure(thread, inputRevision) : undefined;
    if (restoredFailure && panelSendFailure(restoredFailure)?.unconfirmed) {
      get().showToast(i18n.t('chat.failure.panelUnconfirmedHint'));
      return;
    }
    const surfaceSource = resolveCurrentSurfaceSource();
    // Persisted dccRefs are display labels, not an instance grant.
    const dccRun: DccRunIntent = recordedRun ?? (
      retryPayload?.dccRefs?.length
        ? { refs: [], target: { kind: 'unavailable' } }
        : captureDccRun(useOwnInputs ? {
            instances: state.instances, activeBoundDccId: null, pendingDccRefs: [], pendingDccBindings: {},
          } : state, surfaceSource)
    );
    if (!currentPanelRun(panel, dccRun) || (panel && panel.app !== surfaceSource)) {
      get().showToast(i18n.t('chat.dccTargetUnavailable'));
      return;
    }
    if (foreground && (surfaceSource !== 'desktop' || dccRun.target || dccRun.refs.length)) {
      state.showToast(i18n.t('accessReview.textOnly'));
      return;
    }
    if (plan && (surfaceSource !== 'desktop' || dccRun.target || dccRun.refs.length ||
      get().activeThreadId !== thread.id || thread.agentId !== plan.owner.agentId)) {
      get().showToast(i18n.t('runtimePicker.textOnly'));
      return;
    }
    const engineTurn = plan ? new EngineTurn(plan, engineOwner(thread, thread.agentId, connection)) : null;
    const preserveDccRefs = useOwnInputs || Boolean(opts?.queuedDccRun);

    // History, retries and queue drains must only carry their own inputs.
    const feedRefs = useOwnInputs ? [...(retryPayload?.feedRefs ?? [])] : [...state.pendingFeedRefs];
    const threadRefs = useOwnInputs ? [...(retryPayload?.threadRefs ?? [])] : [...state.pendingThreadRefs];
    const skillIds = useOwnInputs ? [...(retryPayload?.skillChips ?? [])] : [...state.pendingSkillIds];
    const scopedSkills = useOwnInputs ? retryPayload?.scopedSkills : state.pendingScopedSkills;
    const quoted = useOwnInputs ? retryPayload?.quotedText ?? null : state.quotedSelection;
    const files = useOwnInputs ? [...(retryPayload?.fileRefs ?? [])] : [...state.pendingFiles];
    const images = useOwnInputs ? [...(retryPayload?.imageRefs ?? [])] : [...state.pendingImages];
    if (files.length + images.length > attachmentLimit || files.some(file => file.readState)) {
      state.showToast(i18n.t('chat.attachments.resolve'));
      return;
    }
    // Full-Duplex Multi-Lane Streaming for Personal Agent (`personal_voxy-lead`):
    // Do NOT block in `queuedPrompts` when a background/parallel lane is already running — dispatch immediately on a parallel lane!
    const isPersonalSharedBrain = thread.cuemeshSessionId === 'personal_voxy-lead';
    const wasAlreadyRunning = thread.running;
    if (thread.running && !isPersonalSharedBrain) {
      const queued: QueuedPrompt = {
        id: crypto.randomUUID(),
        threadId: thread.id, inputOwner: inputOwner(thread),
        feedRefs, threadRefs, skillChips: skillIds, scopedSkills, quotedText: quoted ?? undefined,
        text: rawText,
        dccRun,
        createdAt: formatClock(),
        fileRefs: files, imageRefs: images, thumbnailUrl: images[0]?.dataUrl,
      };
      logTelemetry({
        category: 'thread',
        action: 'thread.queue.auto_enqueue',
        meta: { threadId: thread.id, queueLength: state.queuedPrompts.length + 1 },
      });
      set((s) => {
        const nextDrafts = { ...s.draftsByThreadId };
        if (!overrideText && !useOwnInputs && s.activeThreadId) delete nextDrafts[s.activeThreadId];
        return {
          queuedPrompts: [...s.queuedPrompts, queued],
          draftGeneration: useOwnInputs ? s.draftGeneration : s.draftGeneration + 1,
          pendingFiles: useOwnInputs ? s.pendingFiles : [],
          pendingImages: useOwnInputs ? s.pendingImages : [],
          ...(useOwnInputs ? {} : composerReferences()),
          pendingDccRefs: preserveDccRefs ? s.pendingDccRefs : [],
          pendingDccBindings: preserveDccRefs ? s.pendingDccBindings : {},
          composerText: overrideText || useOwnInputs ? s.composerText : '',
          composerVoiceMeta: overrideText || useOwnInputs ? s.composerVoiceMeta : null,
          draftsByThreadId: nextDrafts,
        };
      });
      const threadQueueCount = get().queuedPrompts.filter(
        (q) => queuedForThread(q, thread),
      ).length;
      get().showToast(i18n.t('chat.queuedCount', { count: threadQueueCount }));
      return;
    }

    const dccRefs = dccRun.refs;
    let retryDccRun = dccRun;
    const selectedId = dccRun.target?.kind === 'instance' ? dccRun.target.binding.id : undefined;
    const sessionId = thread.cuemeshSessionId;
    const agentId = thread.agentId;

    // A permission choice is preflight, not a conversation turn. Preserve
    // every pending input and the original title until the operator decides.
    const reviewScope = { sessionId, agentId, connectionRevision: connection };
    const shouldPrepareEmptyTimeline = direct && !foreground && !draft && !panel && !plan && !useOwnInputs &&
      overrideText === undefined && !state.composerVoiceMeta && !dccRun.target && !dccRefs.length &&
      canInitializeEmptyPersonalTimeline(state, thread, connection);
    if (shouldPrepareEmptyTimeline && !(await prepareEmptyTimeline(get, state, thread, connection))) return;
    // Block direct sends while a session's cold-start policy read is still in
    // flight (including when empty-timeline probing exited early): retain the
    // draft, emit no local failure row, and do not auto-replay once it settles.
    const cachedPolicy = useSessionPolicyStore.getState().state;
    if (!draft && cachedPolicy.status === 'loading' &&
        sameSessionPolicyScope(cachedPolicy.scope, reviewScope)) {
      return;
    }
    // Recover a transient cold-start read outage on explicit Send before
    // capturing the dispatch policy; keep revoked, rejected, and forbidden states blocked.
    if (!draft && cachedPolicy.status === 'unavailable' && cachedPolicy.error === 'unavailable' &&
        sameSessionPolicyScope(cachedPolicy.scope, reviewScope)) {
      const beforeRefresh = get();
      const draftGuard = captureDraftGuard(beforeRefresh);
      const refreshed = await useSessionPolicyStore.getState().load(reviewScope);
      const current = get();
      const latestThread = current.threads.find(t => t.id === thread.id);
      const sameDraftInputs = (overrideText !== undefined || (
        current.composerText === beforeRefresh.composerText &&
        current.composerRevision[thread.id] === beforeRefresh.composerRevision[thread.id] &&
        current.composerVoiceMeta === beforeRefresh.composerVoiceMeta
      )) && (useOwnInputs || (
        current.quotedSelection === beforeRefresh.quotedSelection &&
        current.pendingFiles === beforeRefresh.pendingFiles &&
        current.pendingImages === beforeRefresh.pendingImages &&
        current.pendingFeedRefs === beforeRefresh.pendingFeedRefs &&
        current.pendingThreadRefs === beforeRefresh.pendingThreadRefs &&
        current.pendingSkillIds === beforeRefresh.pendingSkillIds &&
        current.pendingScopedSkills === beforeRefresh.pendingScopedSkills
      )) && (preserveDccRefs || (
        current.pendingDccRefs === beforeRefresh.pendingDccRefs &&
        current.pendingDccBindings === beforeRefresh.pendingDccBindings &&
        current.activeBoundDccId === beforeRefresh.activeBoundDccId
      ));
      if (connection !== cuemeshClient.getConnectionRevision() ||
          !draftGuard(current) ||
          current.activeThreadId !== thread.id ||
          current.activeAgentId !== beforeRefresh.activeAgentId ||
          current.permissionMode !== beforeRefresh.permissionMode ||
          current.runtimeChangePending ||
          !sameDraftInputs ||
          !latestThread || latestThread.cuemeshSessionId !== sessionId ||
          latestThread.agentId !== agentId || latestThread.running ||
          currentRunReview(latestThread)) return;
      if (refreshed.status === 'stale' ||
          !sameSessionPolicyScope(refreshed.scope, reviewScope) ||
          useSessionPolicyStore.getState().state !== refreshed) return;
      if (!((refreshed.status === 'ready' && Boolean(refreshed.policy)) || refreshed.status === 'unsupported')) {
        get().showToast(policyFailureMessage(new SessionPolicyError(
          refreshed.error ?? 'unavailable',
          refreshed.policy?.rejection_reason,
        )));
        return;
      }
      thread = latestThread;
    }
    const policySnapshot = useSessionPolicyStore.getState().state;
    const policyRecord = policySnapshot.policy;
    const needsChoice = policyRecord && policyRecord.session_id === sessionId &&
      policySnapshot.scope?.agentId === agentId && policySnapshot.scope.connectionRevision === connection &&
      (includesFullAccess(policyRecord) || (policyRecord.revision === 0 && policyRecord.sync_state === 'declared' &&
        (policyRecord.native_default === 'full' || policyRecord.native_default === 'unavailable')));
    if (needsChoice && !foreground && !useOwnInputs && overrideText === undefined && !panel && !plan) {
      useSessionPolicyStore.getState().requestReview(reviewScope);
      return;
    }

    const turnStartedAtMs = Date.now();
    const turnId = `turn_${Date.now()}_${++nextLocalTurn}`;
    const admission: PendingTurn = { threadId: thread.id, sessionId, submitted: false, stopped: false };
    let endChoice: ReturnType<typeof watchChoiceBoundary> | undefined;
    const policy = captureDispatchPolicy(state, thread, connection, draft, foreground && {
      verify: current => foreground.verify(turnId, () => !admission.stopped && current()),
    });
    const startedAtMs = performance.now();
    const turnSpan = startSpan({
      category: 'thread',
      name: 'conversation.turn',
      threadId: thread.id,
      meta: {
        turnId,
        sessionId,
        agentId,
        model: currentCatalog.currentModel,
        effort: currentCatalog.currentEffort || undefined,
      },
    });
    let firstTokenMs: number | undefined;
    const isFollowUp = thread.turns.some((tr) => tr.kind !== 'fresh-start');
    const latency = new RunLatencyTracker({
      turnId,
      sessionId,
      isFollowUp,
      gestureEpochMs: turnStartedAtMs,
      gesturePerfMs: startedAtMs,
    });

    const voiceMeta = useOwnInputs ? null : state.composerVoiceMeta;
    // Only attribute speech to the actual draft, never to a supplied prompt.
    const inputModality = overrideText === undefined ? voiceMeta?.inputModality : undefined;

    const optimisticTurn: ChatTurn = {
      id: turnId,
      agentId,
      source: surfaceSource,
      inputModality,
      userText:
        rawText ||
        feedRefs.map((f) => f.title).join(', ') ||
        files.map((f) => attachmentName(f.name)).join(', ') ||
        images.map((image) => attachmentName(image.name)).join(', '),
      rawUserText: true,
      quotedText: quoted ?? undefined,
      inputOwner: inputOwner(thread),
      threadRefs,
      fileRefs: files,
      imageRefs: [...images],
      feedRefs,
      dccRun,
      dccRefs: dccRefs.map((id) => resolveDccReferenceMeta(selectedId ?? id, state.instances).displayName),
      skillChips: skillIds,
      scopedSkills,
      modelUsed: engineTurn ? undefined : currentCatalog.currentModel,
      effortUsed: engineTurn ? undefined : currentCatalog.currentEffort,
      thoughtText: '',
      thoughtDurationSec: '0.0',
      steps: [],
      steeredNotes: [],
      replyMarkdown: '',
      streaming: true,
      runStage: 'queued',
      startedAtMs: turnStartedAtMs,
      lastProgressAtMs: turnStartedAtMs,
      timestamp: formatClock(),
    };

    admitting.set(turnId, admission);
    set((s) => ({
      newChatThreadId: s.newChatThreadId === thread!.id ? null : s.newChatThreadId,
      ...(panel && !useOwnInputs && overrideText === undefined && {
        draftsByThreadId: Object.fromEntries(Object.entries(s.draftsByThreadId).filter(([id]) => id !== thread!.id)),
      }),
      composerText: overrideText || useOwnInputs ? s.composerText : '',
      composerVoiceMeta: overrideText || useOwnInputs ? s.composerVoiceMeta : null,
      draftGeneration: useOwnInputs ? s.draftGeneration : s.draftGeneration + 1,
      quotedSelection: useOwnInputs ? s.quotedSelection : null,
      pendingFiles: useOwnInputs ? s.pendingFiles : [],
      pendingImages: useOwnInputs ? s.pendingImages : [],
      pendingFeedRefs: useOwnInputs ? s.pendingFeedRefs : [],
      pendingThreadRefs: useOwnInputs ? s.pendingThreadRefs : [],
      pendingDccRefs: preserveDccRefs ? s.pendingDccRefs : [],
      pendingDccBindings: preserveDccRefs ? s.pendingDccBindings : {},
      pendingSkillIds: useOwnInputs ? s.pendingSkillIds : [],
      pendingScopedSkills: useOwnInputs ? s.pendingScopedSkills : [],
      oraPhase: 'observe',
      threads: s.threads.map((t) =>
        t.id === thread!.id
          ? {
              ...t,
              running: true,
              title:
                !t.cuemeshSessionId?.startsWith('personal_') && t.turns.length === 0 && rawText
                  ? rawText.slice(0, 36)
                  : t.title,
              turns: [...(restoredFailure ? t.turns.filter(turn => turn !== restoredFailure) : t.turns), optimisticTurn],
            }
          : t,
      ),
    }));
    void emitBuddyEvent({ type: 'orav', phase: 'observe' });

    try {
      if (foreground || engineTurn || images.length) await policy.resolve(!!engineTurn);
      if (admission.stopped) return;
      // Never substitute cached rows for a failed or empty live probe.
      let verifiedInstances = get().instances;
      if (!engineTurn && (verifiedInstances.length === 0 || dccRun.target)) {
        const inventory = await readDccInventory(get().runtimeConfig);
        if (admission.stopped) return;
        const live = dccRun.target ? inventory.forSend(dccRun) : inventory.latest();
        verifiedInstances = live ?? [];
        if (live && live !== get().instances) set({ instances: live });
      }
      const route = resolveDccRun(dccRun, verifiedInstances);
      if (route.kind === 'unavailable') throw new Error(i18n.t('chat.dccTargetUnavailable'));
      const skills = resolveSkills(skillIds, scopedSkills, agentId, connection, route);
      const unavailableSkill = () => new Error(i18n.t('chat.skillScopeChanged', {
        defaultValue: i18n.language?.startsWith('zh') ? '技能或使用环境已变化，请重新选择技能。' :
          'The selected skill or its context changed. Select the skill again.',
      }));
      if (!skills || (scopedSkills?.length && engineTurn)) throw unavailableSkill();
      if (skills.instance.length) {
        if (route.kind !== 'online') throw unavailableSkill();
        const inventory = homeSkillApi(cuemeshClient, connection, new AbortController().signal);
        const current = () => !admission.stopped && connection === cuemeshClient.getConnectionRevision();
        const verified = await inventory.account().then(owner => inventory.skills(owner, {
          id: route.binding.id, app: route.binding.app, pid: route.pid,
        }, current)).catch(() => undefined);
        if (admission.stopped) return;
        if (skills.instance.some(id => verified?.get(id) !== 'available')) throw unavailableSkill();
      }
      if (route.kind === 'online') {
        // A host first discovered during this send must also stay pinned on retry.
        retryDccRun = { refs: dccRefs, target: { kind: 'instance', binding: route.binding } };
      }
      const primaryMentionedDcc = route.kind === 'online' ? route.instance : undefined;
      const targetPid = route.kind === 'online' ? route.pid : undefined;

      if (admission.stopped) return;
      // Session image receipts belong to one connection and session. A failed
      // upload must never dispatch a turn that silently omits its references.
      const uploadedImages: { id: string; name: string }[] = [];
      const runtime = state.cuemeshRuntimes.find(item => item.agent_id === agentId) as AgentRuntime | undefined;
      checkImageCount(images.length, runtime);
      const updateImage = (index: number, image: AttachedImageRef) => {
        images[index] = image;
        set(s => ({
          threads: s.threads.map(t => t.id !== admission.threadId || t.cuemeshSessionId !== sessionId ? t : {
            ...t, turns: t.turns.map(tr => tr.id === turnId ? { ...tr, imageRefs: [...images] } : tr),
          }),
        }));
      };
      for (const [index, img] of images.entries()) {
        if (admission.stopped) return;
        if (cuemeshClient.getConnectionRevision() !== connection) throw new Error(i18n.t('conversationNav.connectionChanged'));
        if (!img.uploadedImageId) updateImage(index, { ...img, uploadState: 'uploading' });
        const ready = await uploadImage(img, sessionId, connection);
        if (admission.stopped) return;
        updateImage(index, ready);
        if (ready.uploadState === 'failed') throw new Error(i18n.t('chat.attachments.uploadFailed'));
        uploadedImages.push({ id: ready.uploadedImageId!, name: attachmentName(ready.name) });
      }

      // 2. Build contextual prompt with dcc-mcp-desktop live DCC control-plane inventory + explicit attachments
      const contextBlocks: string[] = [];
      if (surfaceSource !== 'desktop') {
        contextBlocks.push(
          `[Active Embedded DCC Copilot Surface: ${surfaceSource} (shared Personal Agent brain personal_voxy-lead)]`,
        );
      }
      const contextInstances = primaryMentionedDcc ? [primaryMentionedDcc] : dccRun.target ? [] : verifiedInstances;
      if (!foreground && contextInstances.length > 0) {
        const liveInventory = contextInstances
          .map(
            (inst) =>
              `${inst.name} (app=${inst.dccApp}, endpoint=${inst.endpointUrl || inst.protocol}, scene=${inst.scene || 'untitled'})`,
          )
          .join('; ');
        contextBlocks.push(`[DCC-MCP Live Online Instances: ${liveInventory}]`);
      }
      const affinity = state.agentAffinities[agentId];
      if (!dccRun.target && affinity?.mode === 'pinned' && affinity.dccApp) {
        contextBlocks.push(
          `[Pinned DCC Target: ${affinity.dccApp}${affinity.version ? ` ${affinity.version}` : ''}]`,
        );
      }
      if (quoted) {
        contextBlocks.push(`> Quoted context:\n> ${quoted.replace(/\n/g, '\n> ')}`);
      }
      let primaryExplicitDccMeta: ReturnType<typeof resolveDccReferenceMeta> | undefined;
      if (dccRefs.length > 0) {
        const mentionSummaries: string[] = [];
        const offlineSetupBlocks: string[] = [];
        const onlineTargets: string[] = [];
        const offlineTargets: string[] = [];
        for (const rawRef of dccRefs) {
          const meta = resolveDccReferenceMeta(primaryMentionedDcc?.id ?? rawRef, contextInstances);
          if (!primaryExplicitDccMeta) {
            primaryExplicitDccMeta = meta;
          }
          if (meta.online) {
            onlineTargets.push(`${meta.displayName} (app=${meta.dccId})`);
            mentionSummaries.push(
              `${meta.displayName} (ONLINE, app=${meta.dccId}, endpoint=${meta.endpointUrl}, scene=${meta.scene || 'untitled'})`,
            );
          } else {
            offlineTargets.push(`${meta.displayName} (app=${meta.dccId})`);
            mentionSummaries.push(`${meta.displayName} (NOT CURRENTLY ONLINE, app=${meta.dccId})`);
            const setupInfo = await cuemeshClient.getDccSetupStatus(meta.dccId).catch(() => null);
            if (admission.stopped) return;
            if (setupInfo) {
              set((s) => ({
                dccSetupStatuses: { ...s.dccSetupStatuses, [meta.dccId]: setupInfo },
              }));
              offlineSetupBlocks.push(
                [
                  `[Official DCC-MCP Provisioning & Setup Diagnosis for @${meta.displayName} (${meta.dccId})]`,
                  `- canonical_dcc_type: ${setupInfo.canonicalDccType}`,
                  `- live_online: false (0 active registered rows)`,
                  `- host_software_installed: ${setupInfo.hostInstalled}${
                    setupInfo.detectedHostPaths.length > 0
                      ? ` (detected: ${setupInfo.detectedHostPaths.join(', ')})`
                      : setupInfo.officialDownloadUrl
                        ? ` (official host download: ${setupInfo.officialDownloadUrl})`
                        : ''
                  }`,
                  `- official_dccmcp_cli: ${setupInfo.dccmcpVersion || 'available'}`,
                  `- official_adapter_available: ${setupInfo.officialAdapter.available}${
                    setupInfo.officialAdapter.name
                      ? ` (${setupInfo.officialAdapter.name} v${setupInfo.officialAdapter.version || 'latest'} · ${setupInfo.officialAdapter.repoUrl || ''})`
                      : ''
                  }`,
                  `- control_route: ${setupInfo.controlRoute}`,
                  setupInfo.planCommand ? `- official_plan_command: ${setupInfo.planCommand}` : '',
                  setupInfo.executeCommand
                    ? `- official_consent_gated_install_command: ${setupInfo.executeCommand}`
                    : '',
                  setupInfo.officialAdapter.instructionsUrl
                    ? `- official_install_runbook: ${setupInfo.officialAdapter.instructionsUrl}`
                    : '',
                  `- STRICT CLIENT RULE: NEVER invent custom bridge scripts, NEVER use hardcoded ports, NEVER borrow another DCC's Python interpreter to probe the OS, and NEVER modify desktop client source code. Use inspect_dcc_setup / prepare_dcc_adapter_plan / official dccmcp CLI commands (or dcc-cua when control_route=dcc-cua), and ask user consent via an a2ui choices block before running --execute.`,
                ]
                  .filter(Boolean)
                  .join('\n'),
              );
            }
          }
        }
        if (mentionSummaries.length > 0) {
          const strictRoutingRule =
            offlineTargets.length > 0 && onlineTargets.length === 0
              ? `[STRICT DCC TARGET ROUTING: The user explicitly targeted ${offlineTargets.join(', ')} for THIS turn, and it is NOT CURRENTLY ONLINE. DO NOT silently fall back to, inspect, or answer using any other online DCC instance or any previous turn's DCC app. Tell the user clearly that the targeted DCC is offline and help connect or launch it.]`
              : `[STRICT DCC TARGET ROUTING: The user explicitly locked THIS turn to ${mentionSummaries.join('; ')}. ONLY execute tools and inspect scenes against the explicitly targeted DCC app(s); DO NOT silently switch to a different DCC app from conversation history.]`;
          contextBlocks.unshift(strictRoutingRule);
          contextBlocks.push(`[Explicitly Mentioned DCC Targets: ${mentionSummaries.join('; ')}]`);
        }
        for (const blk of offlineSetupBlocks) {
          contextBlocks.push(blk);
        }
      }
      for (const feed of feedRefs) {
        const cleanTitle = feed.title.replace(/["\]|]/g, ' ').trim();
        const cleanSummary = feed.summary.replace(/["\]|\r\n]/g, ' ').slice(0, 280).trim();
        contextBlocks.push(
          `[Referenced Feed Item: id="${feed.id}" | title="${cleanTitle}" | source="${feed.linkText}" | topic="${feed.topicTag}" | kind="${feed.sourceKind}" | url="${feed.linkUrl}" | summary="${cleanSummary}"]`,
        );
      }
      if (threadRefs.length > 0) {
        contextBlocks.push(
          `[STRICT THREAD REFERENCE ROUTING: The user explicitly referenced ${threadRefs.length} past conversation(s) below using @. Ground this turn's response in the referenced thread context first before generic assumptions.]`,
        );
      }
      for (const tref of threadRefs) {
        const cleanTitle = tref.title.replace(/["\]|]/g, ' ').trim();
        const body = tref.digest
          ? `\n${tref.digest.slice(0, 2800)}`
          : '\n(No recent messages persisted yet)';
        contextBlocks.push(
          `[Referenced Past Conversation: session_id="${tref.sessionId}" | title="${cleanTitle}" | messages=${tref.messageCount}]${body}`,
        );
      }
      if (skills.local.length > 0) {
        contextBlocks.push(
          `[STRICT SKILL ROUTING: The user explicitly invoked ${skills.local.map((s) => `$${s}`).join(', ')} for THIS turn. Load and apply the requested skill(s) via load_dcc_skill / skill instructions before answering.]`,
        );
        contextBlocks.push(`[Requested Skills: ${skills.local.map((s) => `$${s}`).join(', ')}]`);
      }
      if (skills.instance.length) {
        contextBlocks.push(`[Requested DCC skills already loaded on this instance: ${skills.instance.join(', ')}]`);
      }
      for (const f of files) {
        contextBlocks.push(
          `[Attached Workspace File: ${attachmentName(f.name)} (${(f.sizeBytes / 1024).toFixed(1)} KB)]` +
            (f.previewContent ? `\n\`\`\`${f.language.replace(/[^a-z0-9+-]/gi, '')}\n${f.previewContent.slice(0, 1800)}\n\`\`\`` : ''),
        );
      }
      for (const image of uploadedImages) {
        contextBlocks.push(`[Uploaded Reference Image: ${image.name} (id=${image.id})]`);
      }

      const cleanUserPrompt =
        rawText ||
        feedRefs.map((f) => f.title).join(', ') ||
        files.map(file => attachmentName(file.name)).join(', ') ||
        images.map(image => attachmentName(image.name)).join(', ');
      const turnContextBlock = contextBlocks.join('\n\n');

      const { persistentMode, runCapabilities } = state;
      const runOptions = buildRunOptions({
        modelCatalog: currentCatalog,
        ...(!foreground && {
          persistentMode: persistentMode && runCapabilities.persistent,
          orchestrationPolicy: loadOrchestrationPolicy(),
          emulatorPrefs: loadEmulatorPrefs(),
        }),
      });
      // CueMesh applies the exact agent's declared prompt guidance, never a same-named local file.
      if (skills.guidance.length) runOptions.skill_ids = skills.guidance;
      if (describeRunPolicy(persistentMode, runCapabilities) === 'unsupported') {
        get().showToast(i18n.t('chat.persistentUnsupportedHint'));
      }

      // A newer inventory may have arrived during discovery, upload or setup.
      const latestInstances = get().instances;
      if (dccRun.target && latestInstances !== verifiedInstances
          && !sameDccTarget(route, resolveDccRun(dccRun, latestInstances))) {
        throw new Error(i18n.t('chat.dccTargetUnavailable'));
      }
      const dccLabels = primaryMentionedDcc && dccRefs.length ? [primaryMentionedDcc.name] : optimisticTurn.dccRefs;
      if (!engineTurn && get().autoFollowDccViewport && primaryMentionedDcc && surfaceSource === 'desktop') {
        get().openDccLiveViewportTab(
          primaryMentionedDcc.dccApp,
          `${primaryMentionedDcc.name} 实时视口`,
          targetPid,
          { autoFollow: true },
        );
      }

      if (!engineTurn) void cuemeshClient.postTraceLog({
        category: 'chat',
        action: 'chat.turn_submitted',
        summary: `Turn submitted (${surfaceSource} · ${get().runtimeConfig?.backend || 'claude-code'} · ${currentCatalog.currentModel})`,
        sessionId,
        agentId,
        data: {
          surface: surfaceSource,
          backend: get().runtimeConfig?.backend || 'claude-code',
          model: currentCatalog.currentModel,
          effort: currentCatalog.currentEffort || undefined,
          dccRefs: dccLabels,
          feedRefs: feedRefs.map(f => f.id),
          fileRefs: files.map((f) => f.id),
          onlineDccs: verifiedInstances.map((i) => `${i.name}@${i.port}`),
        },
      });

      const sharedAttrs: Record<string, unknown> = {
        ...imageReferenceAttributes(uploadedImages.map(image => image.id), runtime),
        ...(files.length ? { desktop_file_refs: fileMetadata(files) } : {}),
        ...(turnContextBlock ? { turn_context: turnContextBlock } : {}),
        ...(dccLabels.length > 0
          ? { dcc_refs: dccLabels, strict_dcc_routing: true }
          : {}),
        ...(feedRefs.length > 0 ? { feed_refs: feedRefs } : {}),
        ...(threadRefs.length > 0
          ? {
              thread_refs: threadRefs.map((tr) => ({
                session_id: tr.sessionId,
                title: tr.title,
              })),
            }
          : {}),
        ...(skillIds.length > 0 ? { skill_chips: skillIds } : {}),
        ...(scopedSkills?.length ? { scoped_skill_selection: true } : {}),
        ...(skills.local.length > 0 ? { strict_skills: skills.local } : {}),
        ...(inputModality && voiceMeta
          ? {
              input_modality: inputModality,
              speech: {
                source: 'client_stt',
                ...(voiceMeta.provider ? { provider: voiceMeta.provider } : {}),
                ...(voiceMeta.locale ? { locale: voiceMeta.locale } : {}),
                possible_homophones: voiceMeta.possibleHomophones,
              },
            }
          : {}),
      };

      const runContextPayload = primaryMentionedDcc
        ? {
            kind: 'dcc',
            app: primaryMentionedDcc.dccApp,
            host: primaryMentionedDcc.name,
            origin_source: surfaceSource,
            attrs: {
              gateway_session: primaryMentionedDcc.id,
              instance_id: primaryMentionedDcc.id,
              dcc_lock: primaryMentionedDcc.id,
              pid: targetPid,
              version: primaryMentionedDcc.version,
              scene: primaryMentionedDcc.scene,
              endpoint_url: primaryMentionedDcc.endpointUrl || '',
              target_online: true,
              ...sharedAttrs,
            },
          }
        : primaryExplicitDccMeta
          ? {
              kind: 'dcc',
              app: primaryExplicitDccMeta.dccId,
              host: primaryExplicitDccMeta.displayName,
              origin_source: surfaceSource,
              attrs: {
                target_online: false,
                ...sharedAttrs,
              },
            }
          : surfaceSource !== 'desktop'
            ? {
                kind: 'dcc',
                app: surfaceSource,
                origin_source: surfaceSource,
                attrs: sharedAttrs,
              }
            : voiceMeta
              ? {
                  kind: 'voice',
                  app: voiceMeta.inputModality,
                  origin_source: 'desktop',
                  attrs: sharedAttrs,
                }
              : {
                  kind: 'other',
                  app: 'desktop',
                  origin_source: 'desktop',
                  attrs: sharedAttrs,
                };

      if (admission.stopped) return;
      if (cuemeshClient.getConnectionRevision() !== connection) {
        throw new Error(i18n.t('conversationNav.connectionChanged'));
      }
      const selected = engineTurn ? await engineTurn.options(() =>
        !admission.stopped && policy.isCurrent() && get().activeThreadId === thread!.id) : null;
      // Engine selections also need a fresh source-session check after catalog discovery.
      const permission = await policy.resolve(!!engineTurn);
      if (admission.stopped) return;
      if (!policy.isCurrent()) throw new SessionPolicyError('stale');
      if (permission && !selected) runOptions.permission_mode = permission;
      const permissionAllowed = !!foreground || !!selected || await syncWorkbenchPermissionMode({
        sessionId, agentId, desired: state.permissionMode, state, isCurrent: policy.isCurrent,
      }).catch(() => {
        get().showToast('当前权限模式无法确认，权限请求仍会进入审批流程。');
        return false;
      });
      if (admission.stopped) return;
      if (cuemeshClient.getConnectionRevision() !== connection) {
        throw new Error(i18n.t('conversationNav.connectionChanged'));
      }
      if (!permissionAllowed) throw new SessionPolicyError('unverified');
      if (!policy.isCurrent()) throw new SessionPolicyError('stale');
      if (dccRun.target && get().instances !== latestInstances && !sameDccTarget(route, resolveDccRun(dccRun, get().instances))) {
        throw new Error(i18n.t('chat.dccTargetUnavailable'));
      }
      const request = selected
        ? { options: { model: selected.model, execution: selected.execution }, context: { kind: 'other', app: 'desktop' } }
        : { options: runOptions, context: runContextPayload };
      if (foreground && (!foreground.current(turnId) || selected || wasAlreadyRunning ||
          runOptions.permission_mode || runOptions.persistent || surfaceSource !== 'desktop' || voiceMeta)) {
        throw new SessionPolicyError('unsafe');
      }
      // Uploads and policy checks can outlive the editor. Re-read its actual
      // registration on the same origin, even when the cached list never changed.
      if (panel) {
        if (!currentPanelRun(panel, dccRun)) {
          throw new Error(i18n.t('chat.dccTargetUnavailable'));
        }
        const inventory = await readDccInventory(get().runtimeConfig);
        if (admission.stopped) return;
        if (!policy.isCurrent()) throw new SessionPolicyError('stale');
        const live = inventory.forSend(dccRun);
        if (live !== get().instances) set({ instances: live });
        if (!sameDccTarget(route, resolveDccRun(dccRun, live))) {
          throw new Error(i18n.t('chat.dccTargetUnavailable'));
        }
      }
      latency.markPermissionReady();
      set((s) => ({
        threads: s.threads.map((t) =>
          t.id !== thread!.id
            ? t
            : {
                ...t,
                turns: t.turns.map((tr) =>
                  tr.id === turnId && tr.runStage === 'queued'
                    ? { ...tr, runStage: 'connecting' }
                    : tr,
                ),
              },
        ),
      }));
      const startCursor = thread.eventCursor;
      const isCanonicalPersonal = sessionId === 'personal_voxy-lead';
      if (admission.stopped) return;
      if (!currentPanelRun(panel, dccRun) || (panel && (get().activeThreadId !== thread.id ||
          !policy.isCurrent() || !matchesLinkedContext(panel, request.context) ||
          !sameDccTarget(route, resolveDccRun(dccRun, get().instances))))) {
        throw new Error(i18n.t('chat.dccTargetUnavailable'));
      }
      admission.submitted = true;
      const run = foreground
        ? await foreground.start(turnId, {
            sessionId, agentId, content: cleanUserPrompt, context: runContextPayload,
            options: runOptions, capabilities: runCapabilities,
            stillCurrent: () => !admission.stopped && policy.isCurrent(),
          })
        : isCanonicalPersonal
        ? await cuemeshClient.startPersonalRun({
            agentId,
            content: cleanUserPrompt,
            source: surfaceSource,
            lane: wasAlreadyRunning ? 'parallel' : 'auto',
            ...(direct && agentId === state.leadAgentId && !foreground && !selected && !voiceMeta &&
                !wasAlreadyRunning && !persistentMode && !quoted && !useOwnInputs && overrideText === undefined &&
                !dccRun.target && !dccRefs.length && !feedRefs.length && !images.length &&
                !files.length && !threadRefs.length && !skillIds.length && !turnContextBlock &&
                surfaceSource === 'desktop' && {
              directCurrent: () => !admission.stopped && policy.isCurrent() &&
                connection === cuemeshClient.getConnectionRevision() &&
                get().activeThreadId === thread!.id && get().leadAgentId === agentId &&
                get().activeAgentId === agentId && !selectedEngine(get(), connection),
            }),
            dccLock: primaryMentionedDcc?.id,
            ...(selected ? { sessionId } : {}),
            ...request,
            capabilities: runCapabilities,
          })
        : await cuemeshClient.startSessionRun({
            sessionId,
            ...(selected ? { agentId } : {}),
            content: cleanUserPrompt,
            ...request,
            capabilities: runCapabilities,
          });
      if (panel && (connection !== cuemeshClient.getConnectionRevision() ||
          !matchesLinkedReceipt(panel, run, sessionId, agentId, isCanonicalPersonal))) {
        // The POST may have succeeded. Never replay, watch or cancel an unverified run.
        retryDccRun = { refs: dccRefs, target: { kind: 'unavailable' } };
        throw new Error(i18n.t('runtimePicker.uncertain'));
      }
      engineTurn?.admitted(run);
      admitting.delete(turnId);
      if (admission.stopped) {
        // Never infer the owner from the currently selected conversation.
        // An unverified or stale response cannot authorize a cancel request.
        const matches = connection === cuemeshClient.getConnectionRevision()
          && run.session_id === sessionId && (!run.agent_id || run.agent_id === agentId)
          && typeof run.id === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,199}$/.test(run.id);
        if (!matches) {
          withdrawTurn(admission.threadId, turnId);
          get().showToast(i18n.t('conversationNav.cancelUnconfirmed'));
          endSpan(turnSpan.spanId, { status: 'error', meta: { stopUnconfirmed: true } });
          return;
        }
        set(s => ({
          modelChanges: bindModelChangeRun(s.modelChanges, connection, sessionId, agentId, turnId, run),
          threads: s.threads.map(t => t.id !== admission.threadId || t.cuemeshSessionId !== sessionId ? t :
            { ...t, turns: t.turns.map(tr => tr.id === turnId ? { ...tr, runId: run.id } : tr) }),
        }));
        await get().cancelLaneRun(run.id);
        endSpan(turnSpan.spanId, { status: 'ok', meta: { requestedStop: true } });
        return;
      }
      void get().refreshActiveLanes();
      latency.markAdmitted(run.id);
      if (currentCatalog.sessionManaged && !panel && !foreground && !engineTurn && !isCanonicalPersonal &&
          !voiceMeta && !dccRun.target && run.session_id === sessionId && run.agent_id === agentId && run.id) {
        endChoice = watchChoiceBoundary({ sessionId, agentId, connectionRevision: connection }, run.id);
      }

      set((s) => ({
        modelChanges: bindModelChangeRun(s.modelChanges, connection, sessionId, agentId, turnId, run),
        oraPhase: 'reason',
        threads: s.threads.map((t) =>
          t.id === thread!.id
            ? {
                ...t,
                activeRunId: run.id,
                turns: t.turns.map((tr) =>
                  tr.id === turnId
                    ? {
                        ...tr,
                        dccRun: retryDccRun,
                        runId: run.id,
                        runStage: tr.runStage === 'active' ? 'active' : 'awaiting_output',
                        steps: [
                          ...tr.steps,
                          {
                            id: `step_cuemesh_${run.id}`,
                            status: 'running',
                            text: `CueMesh Run · ${agentId} (${run.id.slice(0, 12)})`,
                          },
                        ],
                      }
                    : tr,
                ),
              }
            : t,
        ),
      }));
      void emitBuddyEvent({ type: 'orav', phase: 'reason' });

      const finalRun = await watchWorkbenchRun({
        sessionId,
        runId: run.id,
        initialCursor: startCursor,
        onEvents: (events, nextCursor, snapshots) => {
          if (engineTurn) {
            events = events.filter(event => {
              engineTurn.observe(run.id, event);
              // Project the requested model only after a unique matching event and terminal receipt.
              return event.event_type !== 'prompt.options.accepted';
            });
          }
          latency.observeEvents(events);
          if (latency.firstDeltaMs !== undefined) {
            firstTokenMs = latency.firstDeltaMs;
          }
          if (!engineTurn && !dccRun.target && get().autoFollowDccViewport && surfaceSource === 'desktop') {
            for (const ev of events) {
              if (ev.event_type === 'prompt.tool.started') {
                const rawTool = String(ev.data?.tool_name || ev.data?.title || '').toLowerCase();
                const dccHit = ['maya', 'houdini', 'blender', 'unreal', '3dsmax', 'krita', 'nuke'].find(
                  (app) => rawTool.includes(app),
                );
                if (dccHit) {
                  const inst = get().instances.find((i) => i.dccApp.toLowerCase() === dccHit && i.online);
                  const pidMatch = inst?.name.match(/\bpid\s+(\d+)\b/i);
                  get().openDccLiveViewportTab(
                    dccHit,
                    inst ? `${inst.name} 实时视口` : `${dccHit.toUpperCase()} 实时视口`,
                    pidMatch ? Number(pidMatch[1]) : undefined,
                    { autoFollow: true },
                  );
                  break;
                }
              }
            }
          }
          const elapsedSec = ((performance.now() - startedAtMs) / 1000).toFixed(1);
          set((s) => ({
            pendingApprovalsBySession: applyApprovalEventsToMap(
              s.pendingApprovalsBySession,
              sessionId,
              events,
            ),
            threads: s.threads.map((t) => {
              if (t.id !== thread!.id) return t;
              return {
                ...t,
                eventCursor: Math.max(t.eventCursor, nextCursor),
                turns: t.turns.map((tr) =>
                  tr.id === turnId ? applyLiveCueMeshEventsToTurn(tr, events, elapsedSec, snapshots) : tr,
                ),
              };
            }),
          }));
        },
      });

      const verifiedEngine = engineTurn?.finish(finalRun);
      if (engineTurn && !verifiedEngine) {
        get().showToast(i18n.t('runtimePicker.uncertain'));
      }
      if (!finalRun) {
        const abortMetrics = latency.snapshot('aborted');
        endSpan(turnSpan.spanId, {
          status: 'error',
          ttftMs: firstTokenMs,
          meta: { runId: run.id, aborted: true, latency: abortMetrics },
        });
        logTelemetry({
          category: 'thread',
          level: 'warn',
          action: 'prompt.latency',
          traceId: turnSpan.traceId,
          durationMs: abortMetrics.totalMs,
          ok: false,
          meta: { ...abortMetrics },
        });
        return;
      }
      const totalSec = ((performance.now() - startedAtMs) / 1000).toFixed(1);
      const latencyMetrics = latency.snapshot(finalRun.status);
      endSpan(turnSpan.spanId, {
        status: finalRun.status === 'failed' ? 'error' : 'ok',
        ttftMs: firstTokenMs,
        meta: {
          runId: run.id,
          totalSec,
          model: currentCatalog.currentModel,
          effort: currentCatalog.currentEffort || undefined,
          latency: latencyMetrics,
        },
      });
      logTelemetry({
        category: 'thread',
        level: 'info',
        action: 'prompt.latency',
        traceId: turnSpan.traceId,
        durationMs: latencyMetrics.totalMs,
        ok: finalRun.status !== 'failed',
        meta: { ...latencyMetrics },
      });
      let completedReplyText = finalRun.output || '';

      set((s) => ({
        pendingApprovalsBySession: clearApprovalsForRun(
          s.pendingApprovalsBySession,
          sessionId,
          run.id,
        ),
        threads: s.threads.map((t) => {
          if (t.id !== thread!.id) return t;
          const updatedTurns = t.turns.map((tr) => {
            if (tr.id !== turnId) return tr;
            const resolvedReply = finalReply(finalRun, tr.replyMarkdown, tr.replySource);
            completedReplyText = resolvedReply;
            const finishedSteps = settledSteps(tr.steps, finalRun.status);
            const modelUsed = engineTurn ? (verifiedEngine ? selected?.model : undefined) : tr.modelUsed;
            const effortUsed = engineTurn ? undefined : tr.effortUsed;
            const errorText =
              finalRun.status === 'failed'
                ? storedTurnFailure(finalRun.error)
                : undefined;
            const terminalAtMs =
              finalRun.status === 'failed' || finalRun.status === 'cancelled'
                ? parseTerminalTimestampMs(finalRun.completed_at) ?? Date.now()
                : undefined;
            persistRunTrace(run.id, {
              agentRequestId: tr.agentRequestId, sessionId: t.cuemeshSessionId,
              thoughtDurationSec: totalSec,
              steps: finishedSteps,
              modelUsed,
              effortUsed,
              errorText,
              failedAtMs: terminalAtMs,
              runStatus: terminalRunStatus(finalRun.status),
            });
            return {
              ...tr,
              modelUsed,
              effortUsed,
              streaming: false,
              runStatus: terminalRunStatus(finalRun.status),
              runStage: undefined,
              lastProgressSummary: undefined,
              interrupted: finalRun.status === 'cancelled',
              thoughtDurationSec: totalSec,
              replyMarkdown: resolvedReply,
              errorText,
              failedAtMs: terminalAtMs,
              steps: finishedSteps,
            };
          });
          const otherStreaming = updatedTurns.find((tr) => tr.streaming);
          return {
            ...t,
            running: Boolean(otherStreaming),
            activeRunId: otherStreaming?.runId,
            updatedAt: new Date().toISOString(),
            turns: updatedTurns,
          };
        }),
      }));
      void get().refreshActiveLanes();

      if (registration && (!engineTurn || verifiedEngine)) {
        const completed = get().threads.find(item => item.id === thread.id);
        if (completed) registerFinishedTurn(registration, finalRun, turnId, completed, () => {
          const now = get();
          const owner = now.threads.find(item => item.id === completed.id);
          return connection === cuemeshClient.getConnectionRevision() && now.liveRosterRevision === connection &&
            owner?.agentId === completed.agentId && owner.cuemeshSessionId === sessionId &&
            owner.projectDir === completed.projectDir && owner.worktreePath === completed.worktreePath;
        }, () => get().showToast(i18n.t('registration.failed')));
      }

      if (get().autoSpeakReplies && completedReplyText) {
        speakCompanionReply(completedReplyText.slice(0, 220), get().locale);
      }

      // Event-scoped incremental invalidation: only refresh workbench slices touched by this turn.
      const completedTurn = get()
        .threads.find((t) => t.id === thread!.id)
        ?.turns.find((tr) => tr.id === turnId);
      const refreshPlan = planPostRunRefresh({
        steps: completedTurn?.steps ?? [],
        replyMarkdown: completedReplyText,
        isPersonalThread: Boolean(thread!.cuemeshSessionId?.startsWith('personal_')),
      });
      if (refreshPlan.refreshLiveDccsAndFiles) {
        void get().refreshLiveDccsAndFiles();
        void get().refreshSceneOutliner(get().sceneOutlinerDcc, true);
      }
      if (refreshPlan.refreshPersonalMemory) {
        void get().refreshPersonalMemory();
      }
      if (refreshPlan.refreshAutomations) {
        void get().refreshAutomations();
      }
      if (
        refreshPlan.refreshLiveDccsAndFiles ||
        refreshPlan.refreshPersonalMemory ||
        refreshPlan.refreshAutomations
      ) {
        void get().refreshRuntimeConfig();
        void get().refreshTraceLogs(get().traceLogCategory);
      }

      const requested = endChoice?.();
      const applyRequested = Boolean(requested && finalRun.status === 'completed');
      const heldWrite = applyRequested && !get().pendingModelWrite;
      if (heldWrite) set({ pendingModelWrite: agentId });
      try {
        await policy.refreshAfterTurn(finalRun.status === 'failed');
        if (finalRun.status === 'failed') {
          applyScopedRootDenialToFailedTurn(set, thread.id, sessionId, agentId, turnId, run.id, connection);
        }
      } finally {
        if (heldWrite && get().pendingModelWrite === agentId) set({ pendingModelWrite: null });
      }
      if (applyRequested && requested) {
        if (admission.stopped || finalRun.id !== requested.runId || finalRun.session_id !== sessionId ||
            finalRun.agent_id !== agentId || requested.connectionRevision !== cuemeshClient.getConnectionRevision() ||
            get().activeThreadId !== thread.id || get().activeAgentId !== agentId ||
            !get().threads.some(row => row.id === thread.id && row.cuemeshSessionId === sessionId) ||
            displayedFullAccess(sessionId) || selectedEngine(get(), connection)) {
          logTelemetry({ category: 'thread', level: 'warn', action: 'agent.models', ok: false });
          get().showToast(i18n.t(requested.kind === 'model' ? 'composer.modelChangeFailed' : 'composerPanel.effortFailed'));
          return;
        }
        const updated = await changeManagedChoice(requested.kind, requested.value, requested);
        // A follow-up must never be sent on the previous model after a failed selection.
        if (!updated || get().modelCatalog !== updated) return;
      }
      // Drain next queued prompt scoped strictly to THIS thread so prompts never leak across threads!
      const active = get().threads.find(t => t.id === get().activeThreadId);
      const nextQueued = get().queuedPrompts.find(item => queuedForThread(item, active));
      if (finalRun.status === 'completed' &&
          !foreground && !engineTurn && !displayedFullAccess(sessionId) &&
          nextQueued && active?.id === thread.id && active.cuemeshSessionId === sessionId &&
          connection === cuemeshClient.getConnectionRevision() && dispatchCatalog(get(), active)) {
        if (!currentPanelRun(panel, nextQueued.dccRun)) {
          get().showToast(i18n.t('chat.dccTargetUnavailable'));
          return;
        }
        if (panel && active.running) return;
        set((s) => ({
          queuedPrompts: s.queuedPrompts.filter((q) => q.id !== nextQueued.id),
        }));
        logTelemetry({
          category: 'thread',
          action: 'thread.queue.drain',
          meta: { threadId: thread!.id, queuedId: nextQueued.id },
        });
        void get().sendPrompt(nextQueued.text, {
          fileRefs: nextQueued.fileRefs, imageRefs: nextQueued.imageRefs,
          quotedText: nextQueued.quotedText, feedRefs: nextQueued.feedRefs,
          threadRefs: nextQueued.threadRefs, skillChips: nextQueued.skillChips,
          scopedSkills: nextQueued.scopedSkills,
        }, { queuedDccRun: nextQueued.dccRun });
      }
    } catch (err) {
      if (admission.stopped) {
        withdrawTurn(admission.threadId, turnId);
        if (admission.submitted) {
          get().showToast(i18n.t('conversationNav.cancelUnconfirmed'));
          endSpan(turnSpan.spanId, { status: 'error', meta: { stopUnconfirmed: true } });
        }
        return;
      }
      const panelAttempt = panel && admitting.get(turnId) === admission;
      const review = err instanceof RunReviewRequired && admitting.has(turnId);
      const refused = err instanceof RunAdmissionDenied && admission.submitted && admitting.has(turnId);
      if (refused || err instanceof SessionPolicyError || review) {
        logTelemetry({ category: 'thread', ok: false,
          action: err instanceof SessionPolicyError ? 'agent.permission' : 'agent.submit',
          status: refused ? err.status : undefined,
          meta: { code: review ? 'needs_reconciliation' : refused ? 'forbidden' : 'unverified' } });
      }
      const unconfirmed = panelAttempt && admission.submitted && !refused && !review && !(err instanceof RunInputError);
      // The response body can echo a prompt or a private path. Keep only the status.
      const status = unconfirmed && err instanceof Error && /^CueMesh HTTP [45]\d{2}\b/.exec(err.message)?.[0];
      const notice = refused ? i18n.t('runtimePicker.sendDenied') : localSendNotice(err);
      // A native workspace-root denial must keep its closed cause code, even
      // if the transport wraps or classifies the rejected HTTP status as unconfirmed.
      const rootDenied = (err instanceof SessionPolicyError && err.reason === WORKSPACE_ROOT_DENIED_CODE) ||
        (err instanceof Error && isWorkspaceRootDenial(err.message));
      const message = rootDenied ? WORKSPACE_ROOT_DENIED_CODE
        : unconfirmed ? [i18n.t('chat.failure.panelUnconfirmedTitle'), status].filter(Boolean).join(' · ')
        : notice || storedTurnFailure(err instanceof Error ? err.message : err);
      // The native host returns cancelled only before it routes the request.
      // An ambiguous transport failure must still remain visible.
      const withdrawn = err instanceof SessionPolicyError && !panelAttempt && !useOwnInputs &&
        overrideText === undefined && admitting.get(turnId) === admission &&
        ((!admission.submitted && err.code === 'unsafe') || (err.code === 'cancelled' && !!foreground));
      // A provider may echo user input in a rejected response. Preserve only
      // the failure category and the same closed detail shown in the chat.
      const failure = classifyTurnFailure(rootDenied ? WORKSPACE_ROOT_DENIED_CODE : message);
      endSpan(turnSpan.spanId, withdrawn ? { status: 'ok', meta: { withdrawn: true } } : {
        status: 'error',
        ttftMs: firstTokenMs,
        meta: { error: failure.kind, detail: failure.rawDetail || undefined },
      });
      if (engineTurn) engineTurn.finish(false);
      if (panelAttempt && (connection !== cuemeshClient.getConnectionRevision() ||
          !get().threads.some(t => t.id === admission.threadId && t.cuemeshSessionId === sessionId && t.agentId === agentId))) {
        // A local ID may have been reused. Remove only our own optimistic row.
        set(s => ({
          threads: s.threads.map(t => {
            if (t.id !== admission.threadId) return t;
            const turns = t.turns.filter(tr => tr.id !== turnId || tr.inputOwner !== optimisticTurn.inputOwner);
            return turns.length === t.turns.length ? t : updateThreadTurns(t, turns);
          }),
        }));
        settleOraPhase();
        return;
      }
      const uploadRejected = images.some(image => image.uploadState === 'failed');
      const restore = (refused || panelAttempt || err instanceof RunInputError || err instanceof SessionPolicyError ||
        err instanceof EngineSelectionError || uploadRejected || review) && admitting.has(turnId) &&
        overrideText === undefined && !useOwnInputs && cuemeshClient.getConnectionRevision() === connection;
      const recovered = restore ? recoverRejectedInput(get(), { ...state, pendingImages: images }, thread!, inputRevision) : {};
      if (withdrawn) {
        const original = thread;
        const restored = !!recovered.draftsByThreadId;
        set(s => ({
          ...recovered,
          newChatThreadId: restored && s.activeThreadId === admission.threadId && !original.turns.length
            ? admission.threadId : s.newChatThreadId,
          threads: s.threads.map(t => {
            if (t.id !== admission.threadId || t.cuemeshSessionId !== sessionId || t.agentId !== agentId ||
                connection !== cuemeshClient.getConnectionRevision() ||
                !t.turns.some(tr => tr.id === turnId && !tr.runId && tr.inputOwner === optimisticTurn.inputOwner)) return t;
            if (!restored) {
              return updateThreadTurns(t, t.turns.map(tr => tr.id !== turnId ? tr : {
                ...tr, localUnsent: true, streaming: false, runStage: undefined, steps: [],
              }));
            }
            const remaining = t.turns.filter(tr => tr.id !== turnId);
            const next = updateThreadTurns(t, remaining);
            return !remaining.length ? { ...next, title: original.title } : next;
          }),
        }));
        settleOraPhase();
        if (err.code === 'unsafe' && !engineTurn && get().activeThreadId === admission.threadId &&
            connection === cuemeshClient.getConnectionRevision()) {
          useSessionPolicyStore.getState().requestReview(reviewScope);
        } else if (err.code === 'unsafe') get().showToast(blockedFullAccessMessage());
        return;
      }
      if (review) {
        // The service did not accept this prompt. Never replay it or clear an
        // interruption from another lane merely because the user pressed Send.
        const restored = Object.keys(recovered).length > 0;
        set(s => ({
          ...recovered,
          threads: s.threads.map(t => {
            if (t.id !== admission.threadId || t.cuemeshSessionId !== sessionId || t.agentId !== agentId ||
                connection !== cuemeshClient.getConnectionRevision()) return t;
            const turns = restored ? t.turns.filter(tr => tr.id !== turnId) : t.turns.map(tr => tr.id !== turnId ? tr
              : { ...tr, streaming: false, errorText: err.message, failedAtMs: Date.now() });
            return { ...updateThreadTurns(t, turns), runReview: inputOwner(t) };
          }),
        }));
        settleOraPhase();
        return;
      }
      if (uploadRejected && (recovered.pendingImages || recovered.attachmentDrafts)) {
        // No run was admitted. Restore the draft and retire the optimistic
        // card together so a retry cannot leave two copies of the prompt.
        set(s => ({
          ...recovered,
          threads: s.threads.map(t => t.id !== admission.threadId ? t
            : updateThreadTurns(t, t.turns.filter(turn => turn.id !== turnId))),
        }));
        settleOraPhase();
        return;
      }
      set(s => ({
        ...recovered,
        threads: s.threads.map(t => t.id !== admission.threadId ? t : updateThreadTurns(t, t.turns.map(tr => {
          if (tr.id !== turnId || hasReadError(tr)) return tr;
          const failed = {
            ...tr, dccRun: retryDccRun, streaming: false, errorText: message, failedAtMs: Date.now(),
            steps: settledSteps(tr.steps, 'failed'),
          };
          return panelAttempt && !tr.runId ? failedPanelTurn(failed, {
            threadId: admission.threadId, panel, unconfirmed, notice,
            draftRevision: recovered.draftsByThreadId ? inputRevision : undefined,
          }) : failed;
        }))),
      }));
      settleOraPhase();
    } finally {
      endChoice?.();
      if (admission.stopped) engineTurn?.finish(false);
      admitting.delete(turnId);
      if (admission.stopped && !admission.submitted) {
        if ((foreground || images.length) && !useOwnInputs && overrideText === undefined &&
            cuemeshClient.getConnectionRevision() === connection) {
          const restore = recoverRejectedInput(get(), state, thread, inputRevision);
          if (restore.pendingImages || restore.attachmentDrafts || (foreground && restore.draftsByThreadId)) set(s => ({
            ...restore, threads: s.threads.map(t => t.id !== admission.threadId ? t
              : updateThreadTurns(t, t.turns.filter(turn => turn.id !== turnId))),
          }));
        }
        endSpan(turnSpan.spanId, { status: 'ok', meta: { withdrawn: true } });
      }
    }
  },

  cancelActiveRun: async () => {
    const activeThread = get().threads.find((t) => t.id === get().activeThreadId);
    if (!activeThread) return;
    if (!activeThread.activeRunId) {
      const turn = [...activeThread.turns].reverse().find(t => t.streaming && !t.runId && admitting.has(t.id));
      const admission = turn && admitting.get(turn.id);
      if (!turn || !admission || admission.stopped || admission.threadId !== activeThread.id
          || admission.sessionId !== activeThread.cuemeshSessionId) return;
      admission.stopped = true;
      if (admission.submitted) get().showToast(i18n.t('conversationNav.stopRequested'));
      else withdrawTurn(activeThread.id, turn.id);
      return;
    }
    if (shouldSuppressRepeatStop(activeThread.id, Date.now(), activeThread.activeRunId)) return;
    logTelemetry({
      category: 'thread',
      action: 'thread.run.cancel',
      meta: { threadId: activeThread.id, runId: activeThread.activeRunId },
    });
    await get().cancelLaneRun(activeThread.activeRunId);
  },

  cancelLaneRun: async (runId) => {
    if (isSuppressed(runId)) return;
    const owner = get().threads.find(thread => thread.turns.some(turn => turn.runId === runId));
    const sessionId = owner?.cuemeshSessionId ?? 'personal_voxy-lead';
    suspendRun(runId, sessionId);
    try {
      await cuemeshClient.cancelRun(runId);
      if (sessionId === 'personal_voxy-lead') await confirmPersonalStop(runId);
    } catch {
      get().showToast(i18n.t('conversationNav.cancelUnconfirmed'));
    } finally {
      pendingStops.delete(runId);
    }
    void get().refreshActiveLanes();
  },

  refreshActiveLanes: async () => {
    try {
      const res = await cuemeshClient.listPersonalLanes('voxy-lead');
      set({ activeLanes: res.active.filter(lane => !isSuppressed(lane.run_id)) });
    } catch {
      // Ignore offline CueMesh
    }
  },

  steerActiveTurn: async (note, mode, opts) => {
    const state = get();
    const connection = cuemeshClient.getConnectionRevision();
    const initiatingThreadId = opts?.targetThreadId ?? get().activeThreadId;
    if (selectedEngine(state, connection)) {
      opts?.onAborted?.();
      state.showToast(i18n.t('runtimePicker.otherActions'));
      return;
    }
    const text = (note ?? get().composerText).trim();
    if (!text) return;
    let activeThread = get().threads.find((t) => t.id === initiatingThreadId);
    const panel = linkedDcc();
    if (panel !== undefined) {
      // Neither /inputs nor personal /steer can express the editor identity.
      // Only a fresh composer action can take the ordinary bound send/queue path.
      if (!activeThread || state.activeThreadId !== initiatingThreadId || !panel ||
          !currentLinkedDcc(panel, cuemeshClient.getBaseUrl()) || mode === 'preempt') {
        opts?.onAborted?.();
        state.showToast(i18n.t('chat.dccTargetUnavailable'));
        return;
      }
      return note === undefined
        ? state.sendPrompt()
        : state.sendPrompt(text, undefined, { preservePendingInputs: true });
    }
    const isCurrent = captureDraftGuard(get());
    const submitFollowUp = () => {
      const current = get();
      // A queued note or a cancellation in flight must not claim a newer selection.
      if (hasDraftInputs(current) || (note && (current.activeBoundDccId || current.composerVoiceMeta))) {
        return current.sendPrompt(text, undefined, { preservePendingInputs: true });
      }
      return current.sendPrompt(text);
    };
    const restoreOriginatingDraft = () => {
      if (note && !opts?.fallbackComposerText) {
        opts?.onAborted?.();
        return;
      }
      const restoreText = opts?.fallbackComposerText ?? text;
      set((s) => {
        const nextDrafts = { ...s.draftsByThreadId };
        if (initiatingThreadId) {
          if (restoreText) nextDrafts[initiatingThreadId] = restoreText;
        }
        return {
          draftsByThreadId: nextDrafts,
          composerText:
            !note && !s.composerText && s.activeThreadId === initiatingThreadId
              ? restoreText
              : s.composerText,
        };
      });
      opts?.onAborted?.();
    };
    if (!activeThread) {
      restoreOriginatingDraft();
      return;
    }
    const steerScope = sessionPolicyScope(activeThread.cuemeshSessionId, activeThread.agentId);
    const cachedSteerPolicy = useSessionPolicyStore.getState().state;
    if (steerScope && cachedSteerPolicy.status === 'loading' &&
        sameSessionPolicyScope(cachedSteerPolicy.scope, steerScope)) {
      restoreOriginatingDraft();
      return;
    }
    if (steerScope && cachedSteerPolicy.status === 'unavailable' && cachedSteerPolicy.error === 'unavailable' &&
        sameSessionPolicyScope(cachedSteerPolicy.scope, steerScope)) {
      const beforeRefresh = get();
      const refreshed = await useSessionPolicyStore.getState().load(steerScope);
      const current = get();
      const latestThread = current.threads.find(t => t.id === activeThread.id);
      const draftChangedDuringRefresh = !isCurrent(current) ||
        current.activeThreadId !== beforeRefresh.activeThreadId ||
        ((note === undefined || Boolean(opts?.fallbackComposerText)) && (
          current.composerText !== beforeRefresh.composerText ||
          current.composerRevision[activeThread.id] !== beforeRefresh.composerRevision[activeThread.id] ||
          current.composerVoiceMeta !== beforeRefresh.composerVoiceMeta ||
          current.pendingFiles !== beforeRefresh.pendingFiles ||
          current.pendingImages !== beforeRefresh.pendingImages ||
          current.pendingFeedRefs !== beforeRefresh.pendingFeedRefs ||
          current.pendingThreadRefs !== beforeRefresh.pendingThreadRefs ||
          current.pendingSkillIds !== beforeRefresh.pendingSkillIds ||
          current.pendingScopedSkills !== beforeRefresh.pendingScopedSkills ||
          current.quotedSelection !== beforeRefresh.quotedSelection ||
          current.pendingDccRefs !== beforeRefresh.pendingDccRefs ||
          current.pendingDccBindings !== beforeRefresh.pendingDccBindings ||
          current.draftsByThreadId[activeThread.id] !== beforeRefresh.draftsByThreadId[activeThread.id]
        ));
      if (draftChangedDuringRefresh) {
        opts?.onAborted?.();
        return;
      }
      if (connection !== cuemeshClient.getConnectionRevision() ||
          current.activeThreadId !== initiatingThreadId ||
          current.activeAgentId !== beforeRefresh.activeAgentId ||
          current.permissionMode !== beforeRefresh.permissionMode ||
          current.runtimeChangePending ||
          selectedEngine(current, connection) ||
          !latestThread || latestThread.cuemeshSessionId !== activeThread.cuemeshSessionId ||
          latestThread.agentId !== activeThread.agentId) {
        restoreOriginatingDraft();
        return;
      }
      if (refreshed.status === 'stale' ||
          !sameSessionPolicyScope(refreshed.scope, steerScope) ||
          useSessionPolicyStore.getState().state !== refreshed) {
        restoreOriginatingDraft();
        return;
      }
      if (!((refreshed.status === 'ready' && Boolean(refreshed.policy)) || refreshed.status === 'unsupported')) {
        get().showToast(policyFailureMessage(new SessionPolicyError(
          refreshed.error ?? 'unavailable',
          refreshed.policy?.rejection_reason,
        )));
        restoreOriginatingDraft();
        return;
      }
      activeThread = latestThread;
    }
    if (displayedFullAccess(activeThread.cuemeshSessionId)) {
      state.showToast(blockedFullAccessMessage());
      restoreOriginatingDraft();
      return;
    }
    const policy = captureDispatchPolicy(state, activeThread, connection);
    const isPersonalSession = Boolean(activeThread.cuemeshSessionId?.startsWith('personal_'));
    const effectiveMode: 'preempt' | 'steer' = mode ?? 'steer';
    // For personal-assistant sessions, never fall back to an arbitrary background lane
    // (`activeLanes[0]`); target only the thread's active dispatcher run or explicit main lane.
    const dispatcherLane = isPersonalSession
      ? get().activeLanes.find(
          (lane) => lane.lane_id === 'main' || lane.lane_id === 'dispatcher',
        )
      : undefined;
    const targetRunId = activeThread.activeRunId || dispatcherLane?.run_id;
    if (targetRunId && isSuppressed(targetRunId)) {
      restoreOriginatingDraft();
      return;
    }
    if (isThreadModelBackendIncompatible(get(), activeThread)) {
      get().showToast(i18n.t('composer.modelBackendMismatch'));
      restoreOriginatingDraft();
      return;
    }
    logTelemetry({
      category: 'thread',
      action: 'thread.run.steer',
      meta: {
        threadId: activeThread.id,
        sessionId: activeThread.cuemeshSessionId,
        targetRunId,
        mode: effectiveMode,
        textLength: text.length,
      },
    });
    if (!note) {
      set((s) => {
        const nextDrafts = { ...s.draftsByThreadId };
        if (initiatingThreadId) delete nextDrafts[initiatingThreadId];
        return {
          composerText: s.activeThreadId === initiatingThreadId ? '' : s.composerText,
          composerVoiceMeta: s.activeThreadId === initiatingThreadId ? null : s.composerVoiceMeta,
          draftsByThreadId: nextDrafts,
        };
      });
    }
    if (!isPersonalSession) {
      if (effectiveMode === 'steer') {
        const currentState = get();
        const currentThread = currentState.threads.find(t => t.id === initiatingThreadId);
        const enqueueFallback = () => {
          if (!currentThread) return false;
          const queued = queueFollowUp(currentState, currentThread, text, targetRunId);
          let nextCount = 0;
          set(s => {
            const nextQueued = [...s.queuedPrompts, queued];
            nextCount = nextQueued.length;
            if (note) {
              return { queuedPrompts: nextQueued };
            }
            return {
              queuedPrompts: nextQueued,
              composerText: s.activeThreadId === currentThread.id ? '' : s.composerText,
              composerVoiceMeta: s.activeThreadId === currentThread.id ? null : s.composerVoiceMeta,
              draftGeneration: s.draftGeneration + 1,
              draftsByThreadId: Object.fromEntries(Object.entries(s.draftsByThreadId)
                .filter(([id]) => id !== currentThread.id)),
            };
          });
          get().showToast(i18n.t('chat.queuedCount', { count: nextCount }));
          return true;
        };
        if (!currentThread || !policy.isCurrent() ||
            currentState.activeThreadId !== initiatingThreadId ||
            !isCurrent(currentState)) {
          restoreOriginatingDraft();
          return;
        }
        if (!targetRunId || !currentThread.running) {
          if (!enqueueFallback()) restoreOriginatingDraft();
          return;
        }
        try {
          await policy.resolve();
          if (!policy.isCurrent() || get().activeThreadId !== initiatingThreadId ||
              get().threads.find(t => t.id === initiatingThreadId)?.activeRunId !== targetRunId) {
            throw new SessionPolicyError('stale');
          }
          if (linkedDcc() !== undefined) throw new SessionPolicyError('stale');
          const receipt = await cuemeshClient.submitRunInput(
            targetRunId, text, crypto.randomUUID(),
          );
          if (receipt.outcome === 'refused') throw new Error('CueMesh refused the follow-up');
          set(s => ({
            threads: s.threads.map(t => t.id !== initiatingThreadId ? t : {
              ...t,
              turns: t.turns.map(turn => turn.runId === targetRunId
                ? { ...turn, steeredNotes: [...turn.steeredNotes, text] } : turn),
            }),
          }));
          return;
        } catch (error) {
          if (error instanceof RunInputUnsupportedError && policy.isCurrent() && enqueueFallback()) return;
          set(s => ({
            threads: s.threads.map(t => t.id !== initiatingThreadId ? t :
              { ...t, runReview: inputOwner(t) }),
          }));
          restoreOriginatingDraft();
          return;
        }
      }
      if (targetRunId) {
        // A refused replacement must not stop the original run. Send rechecks after cancellation.
        try {
          await policy.resolve();
          if (!policy.isCurrent() || get().activeThreadId !== initiatingThreadId ||
              get().threads.find(t => t.id === initiatingThreadId)?.activeRunId !== targetRunId) {
            throw new SessionPolicyError('stale');
          }
        } catch (error) {
          get().showToast(policyFailureMessage(error instanceof SessionPolicyError ? error : new SessionPolicyError('unavailable')));
          restoreOriginatingDraft();
          return;
        }
        await get().cancelLaneRun(targetRunId);
      }
      // Keep the steer bound to the originating thread: if the user switched away or the
      // thread can no longer accept the follow-up, preserve the draft on the original thread.
      const currentState = get();
      const targetAfterCancel = currentState.threads.find((t) => t.id === activeThread.id);
      const targetChatUnsupported =
        currentState.cuemeshAgents.find(
          (agent) => agent.id === (targetAfterCancel?.agentId || currentState.leadAgentId),
        )?.can_chat === false;
      const afterCancelMismatch = isThreadModelBackendIncompatible(
        currentState,
        targetAfterCancel,
      );
      if (
        !policy.isCurrent() ||
        currentState.activeThreadId !== activeThread.id || !isCurrent(currentState) ||
        !targetAfterCancel ||
        targetAfterCancel.running ||
        targetChatUnsupported ||
        afterCancelMismatch
      ) {
        if (afterCancelMismatch) get().showToast(i18n.t('composer.modelBackendMismatch'));
        restoreOriginatingDraft();
        return;
      }
      await submitFollowUp();
      return;
    }

    // Personal-assistant session with no active dispatcher run (e.g. only background parallel
    // lanes are running): route directly to the main dispatcher without cancelling any lane.
    if (!targetRunId) {
      const currentState = get();
      const targetThread = currentState.threads.find((t) => t.id === activeThread.id);
      if (currentState.activeThreadId !== activeThread.id || !targetThread) {
        restoreOriginatingDraft();
        return;
      }
      await submitFollowUp();
      return;
    }

    const personalId = activeThread.id;
    const personalSession = activeThread.cuemeshSessionId!;
    const steerConnection = cuemeshClient.getConnectionRevision();
    if (effectiveMode === 'preempt') suspendRun(targetRunId, personalSession);

    const turnId = `turn_steer_${Date.now()}`;
    const startedAtMs = performance.now();
    const optimisticTurn: ChatTurn = {
      id: turnId,
      agentId: activeThread.agentId || get().leadAgentId || 'voxy-lead',
      userText: `⚡ ${text}`,
      fileRefs: [],
      imageRefs: [],
      dccRefs: [],
      skillChips: [],
      modelUsed: get().modelCatalog.currentModel,
      effortUsed: get().modelCatalog.currentEffort,
      thoughtText: '',
      thoughtDurationSec: '0.0',
      steps: [],
      steeredNotes: [text],
      replyMarkdown: '',
      streaming: true,
      startedAtMs: Date.now(),
      lastProgressAtMs: Date.now(),
      timestamp: formatClock(),
    };

    const settledTurnIds = new Set<string>();
    set((s) => ({
      threads: s.threads.map((t) => {
        if (t.id !== personalId) return t;
        // Only settle the prior turn locally when explicitly preempting; non-cancelling
        // personal steer keeps background runs alive in place.
        const settledTurns =
          effectiveMode === 'preempt'
            ? t.turns.map((tr) => {
                if (tr.streaming && (!targetRunId || !tr.runId || tr.runId === targetRunId)) {
                  settledTurnIds.add(tr.id);
                  return { ...tr, streaming: false };
                }
                return tr;
              })
            : t.turns;
        return updateThreadTurns(t, [...settledTurns, optimisticTurn]);
      }),
    }));

    let accepted = false;
    try {
      const currentCatalog = state.modelCatalog;
      const steerSessionId = activeThread.cuemeshSessionId;
      const steerAgentId = activeThread.agentId;
      const permission = await policy.resolve();
      if (!policy.isCurrent()) throw new SessionPolicyError('stale');
      const steerAllowed = await syncWorkbenchPermissionMode({
        sessionId: steerSessionId, agentId: steerAgentId, desired: state.permissionMode, state, isCurrent: policy.isCurrent,
      }).catch(() => {
        get().showToast('当前权限模式无法确认，权限请求仍会进入审批流程。');
        return false;
      });
      if (!steerAllowed || !policy.isCurrent()) {
        if (effectiveMode === 'preempt') pendingStops.delete(targetRunId);
        set((s) => ({
          threads: s.threads.map((t) =>
            t.id !== personalId
              ? t
              : updateThreadTurns(
                  t,
                  t.turns
                    .filter((turn) => turn !== optimisticTurn)
                    .map((turn) => settledTurnIds.has(turn.id) ? { ...turn, streaming: true } : turn),
                ),
          ),
        }));
        restoreOriginatingDraft();
        settleOraPhase();
        return;
      }
      const { persistentMode, runCapabilities } = state;
      const runOptions = buildRunOptions({
        modelCatalog: currentCatalog,
        persistentMode: persistentMode && runCapabilities.persistent,
        orchestrationPolicy: loadOrchestrationPolicy(),
        emulatorPrefs: loadEmulatorPrefs(),
      });
      if (permission) runOptions.permission_mode = permission;
      if (linkedDcc() !== undefined) throw new SessionPolicyError('stale');
      const steeredRun = await cuemeshClient.steerPersonalRun({
        agentId: steerAgentId,
        runId: targetRunId,
        note: text,
        mode: effectiveMode,
        source: 'desktop',
        options: runOptions,
        capabilities: runCapabilities,
      });
      accepted = true;
      if (effectiveMode === 'preempt') {
        void confirmPersonalStop(targetRunId).finally(() => pendingStops.delete(targetRunId));
      }
      void get().refreshActiveLanes();

      set((s) => ({
        modelChanges: bindModelChangeRun(s.modelChanges, steerConnection, personalSession, steerAgentId, turnId, steeredRun),
        threads: s.threads.map((t) =>
          t.id === personalId
            ? {
                ...t,
                activeRunId: steeredRun.id,
                turns: t.turns.map((tr) =>
                  tr.id === turnId ? { ...tr, runId: steeredRun.id } : tr,
                ),
              }
            : t,
        ),
      }));

      const finalRun = await watchWorkbenchRun({
        sessionId: personalSession,
        runId: steeredRun.id,
        initialCursor: activeThread?.eventCursor ?? -1,
        onEvents: (events, nextCursor, snapshots) => {
          const elapsedSec = ((performance.now() - startedAtMs) / 1000).toFixed(1);
          set((s) => ({
            pendingApprovalsBySession: applyApprovalEventsToMap(
              s.pendingApprovalsBySession,
              personalSession,
              events,
            ),
            threads: s.threads.map((t) =>
              t.id === personalId
                ? {
                    ...t,
                    eventCursor: Math.max(t.eventCursor, nextCursor),
                    turns: t.turns.map((tr) =>
                      tr.id === turnId
                        ? applyLiveCueMeshEventsToTurn(tr, events, elapsedSec, snapshots)
                        : tr,
                    ),
                  }
                : t,
            ),
          }));
        },
      });
      if (!finalRun) return;
      const totalSec = ((performance.now() - startedAtMs) / 1000).toFixed(1);
      set((s) => ({
        pendingApprovalsBySession: clearApprovalsForRun(
          s.pendingApprovalsBySession,
          personalSession,
          steeredRun.id,
        ),
        threads: s.threads.map((t) => {
          if (t.id !== personalId) return t;
          const updated = t.turns.map((tr) =>
            tr.id === turnId
              ? {
                  ...tr,
                  streaming: false,
                  thoughtDurationSec: totalSec,
                  replyMarkdown: finalReply(finalRun, tr.replyMarkdown, tr.replySource),
                  interrupted: finalRun.status === 'cancelled',
                  steps: settledSteps(tr.steps, finalRun.status),
                  errorText: finalRun.status === 'failed' ? storedTurnFailure(finalRun.error) : undefined,
                  runStatus: terminalRunStatus(finalRun.status),
                }
              : tr,
          );
          const stillStreaming = updated.find((tr) => tr.streaming);
          return {
            ...t,
            running: Boolean(stillStreaming),
            activeRunId: stillStreaming?.runId,
            turns: updated,
          };
        }),
      }));
      void get().refreshActiveLanes();
      void get().syncPersonalTimeline();
      await policy.refreshAfterTurn(finalRun.status === 'failed');
      if (finalRun.status === 'failed') {
        applyScopedRootDenialToFailedTurn(
          set,
          personalId,
          personalSession,
          activeThread.agentId,
          turnId,
          steeredRun.id,
          connection,
        );
      }
    } catch (err) {
      if (!accepted) {
        if (effectiveMode === 'preempt') pendingStops.delete(targetRunId);
        set((s) => ({
          threads: s.threads.map((t) =>
            t.id !== personalId
              ? t
              : updateThreadTurns(
                  t,
                  t.turns.filter((turn) => turn !== optimisticTurn),
                ),
          ),
        }));
        restoreOriginatingDraft();
        settleOraPhase();
      }
      get().showToast(err instanceof SessionPolicyError ? policyFailureMessage(err) :
        err instanceof Error ? err.message : String(err));
    }
  },

  enqueueComposerPrompt: () => {
    const state = get();
    const rawText = state.composerText.trim();
    if ((!rawText && !state.pendingFiles.length && !state.pendingImages.length) ||
        state.pendingFiles.some(file => file.readState) ||
        state.pendingImages.some(image => image.uploadState === 'uploading')) return;
    const targetThreadId = state.activeThreadId;
    if (!targetThreadId) return;
    const target = state.threads.find(thread => thread.id === targetThreadId);
    if (target && displayedFullAccess(target.cuemeshSessionId)) return state.showToast(blockedFullAccessMessage());
    const restored = target && linkedDcc() && restoredPanelFailure(target, state.composerRevision[target.id] ?? 0);
    if (restored && panelSendFailure(restored)?.unconfirmed) {
      return state.showToast(i18n.t('chat.failure.panelUnconfirmedHint'));
    }
    const dccRun = captureDccRun(state, resolveCurrentSurfaceSource());
    if (!currentPanelRun(linkedDcc(), dccRun)) {
      state.showToast(i18n.t('chat.dccTargetUnavailable'));
      return;
    }
    const queued: QueuedPrompt = {
      id: crypto.randomUUID(),
      threadId: targetThreadId, inputOwner: inputOwner(target),
      quotedText: state.quotedSelection ?? undefined,
      feedRefs: state.pendingFeedRefs, threadRefs: state.pendingThreadRefs, skillChips: state.pendingSkillIds,
      scopedSkills: state.pendingScopedSkills,
      text: rawText,
      dccRun,
      createdAt: formatClock(),
      fileRefs: state.pendingFiles, imageRefs: state.pendingImages,
      thumbnailUrl: state.pendingImages[0]?.dataUrl,
    };
    logTelemetry({
      category: 'thread',
      action: 'thread.queue.manual_enqueue',
      meta: { threadId: targetThreadId, textLength: rawText.length },
    });
    set((s) => {
      const nextDrafts = { ...s.draftsByThreadId };
      if (s.activeThreadId) delete nextDrafts[s.activeThreadId];
      return {
        queuedPrompts: [...s.queuedPrompts, queued],
        draftGeneration: s.draftGeneration + 1,
        pendingFiles: [],
        pendingImages: [],
        ...composerReferences(),
        composerText: '',
        composerVoiceMeta: null,
        draftsByThreadId: nextDrafts,
      };
    });
    const threadQueueCount = get().queuedPrompts.filter(
      (q) => q.threadId === targetThreadId,
    ).length;
    get().showToast(i18n.t('chat.queuedCount', { count: threadQueueCount }));
  },

  editQueuedPrompt: (id) => {
    const item = get().queuedPrompts.find((q) => q.id === id);
    const active = get().threads.find(thread => thread.id === get().activeThreadId);
    if (!item || !queuedForThread(item, active)) return;
    if (!currentPanelRun(linkedDcc(), item.dccRun)) {
      get().showToast(i18n.t('chat.dccTargetUnavailable'));
      return;
    }
    if (hasDraftInputs(get())) {
      get().showToast(i18n.t('chat.attachments.resolve'));
      return;
    }
    const target = item.dccRun?.target;
    const binding = target?.kind === 'instance' ? target.binding : undefined;
    const refs = binding ? [binding.id] : item.dccRun?.refs ?? [];
    set((s) => ({
      queuedPrompts: s.queuedPrompts.filter((q) => q.id !== id),
      composerVoiceMeta: null,
      composerText: item.text,
      draftGeneration: s.draftGeneration + 1,
      pendingFiles: item.fileRefs ?? [],
      pendingImages: item.imageRefs ?? [],
      quotedSelection: item.quotedText ?? null,
      pendingFeedRefs: item.feedRefs ?? [],
      pendingThreadRefs: item.threadRefs ?? [],
      pendingSkillIds: item.skillChips ?? [],
      pendingScopedSkills: item.scopedSkills ?? [],
      pendingDccRefs: refs,
      pendingDccBindings: binding ? { [binding.id]: binding } : {},
    }));
  },

  removeQueuedPrompt: (id) =>
    set((s) => ({ queuedPrompts: s.queuedPrompts.filter((q) => q.id !== id) })),

  forkTurnToThread: async (turnId, targetAgentId) => {
    const activeThread = get().threads.find((t) => t.id === get().activeThreadId);
    if (!activeThread) return;
    const turn = activeThread.turns.find((t) => t.id === turnId);
    const destAgentId = targetAgentId || activeThread.agentId;
    try {
      const forkedSess = await cuemeshClient.forkSession({
        sourceSessionId: activeThread.cuemeshSessionId,
        targetAgentId: destAgentId,
        throughSeq: turn?.seq,
      });
      if (!forkedSess || typeof forkedSess.id !== 'string' || !forkedSess.id.trim()) {
        throw new Error('Invalid fork response: missing session id');
      }
      const hist = await cuemeshClient
        .getSessionMessages(forkedSess.id)
        .catch(() => ({ messages: [], event_cursor: -1 }));
      const turns = parsePersistedMessagesToTurns(hist.messages, destAgentId);
      const newThread: WorkbenchThread = {
        id: forkedSess.id,
        cuemeshSessionId: forkedSess.id,
        agentId: destAgentId,
        title: `⑂ ${activeThread.title}`,
        forkedFrom: activeThread.id,
        running: false,
        eventCursor: hist.event_cursor,
        updatedAt: forkedSess.updated_at,
        turns,
      };
      set((s) => ({
        threads: [newThread, ...s.threads],
        ...composerForThread(s, newThread.id),
        activeThreadId: newThread.id,
        activeAgentId: destAgentId,
      }));
      get().showToast(i18n.t('toast.forkedSession', { title: newThread.title }));
    } catch {
      // Fallback: create a clean session seeded with transcript summary if runtime doesn't support fork
      const createdId = await get().createNewThread(destAgentId);
      if (createdId && turn) {
        const seeded = `[Forked context]\n${turn.userText}\n\n`;
        set((s) =>
          s.activeThreadId === createdId
            ? { composerText: seeded }
            : { draftsByThreadId: { ...s.draftsByThreadId, [createdId]: seeded } },
        );
      }
    }
  },

  toggleTurnReaction: (turnId, emoji) =>
    set((s) => ({
      threads: s.threads.map((t) =>
        t.id === s.activeThreadId
          ? {
              ...t,
              turns: t.turns.map((tr) =>
                tr.id === turnId
                  ? { ...tr, reaction: tr.reaction === emoji ? undefined : emoji }
                  : tr,
              ),
            }
          : t,
      ),
    })),

  selectRightTab: (tabId) => {
    const state = get();
    const tab = state.rightTabs.find((t) => t.id === tabId);
    if (tab?.id === 'tab-magpie') {
      get().openMagpieTab();
      return;
    }
    const canonicalId = isScreenTabId(tabId) ? 'tab-screen' : tabId;
    set({
      rightTabs: tab && canonicalId !== tabId ? canonicalizeScreenTabs(state.rightTabs, { ...tab, id: canonicalId }) : state.rightTabs,
      activeRightTabId: canonicalId,
      diffTabRequested: tab?.kind === 'diff',
      rightPaneCollapsed: false,
      browserAddressInput: tab?.kind === 'browser' && tab.url ? tab.url : get().browserAddressInput,
    });
  },

  closeRightTab: (tabId) =>
    set((s) => {
      if (s.rightTabs.length <= 1) return s;
      const next = s.rightTabs.filter((t) => t.id !== tabId);
      const nextActive =
        s.activeRightTabId === tabId ? next[next.length - 1].id : s.activeRightTabId;
      return { rightTabs: next, activeRightTabId: nextActive };
    }),

  openFileInRightPane: async (filePath, title, options) => {
    let requestedMediaPath = '';
    let requestedMediaKind: 'image' | 'video' | null = null;
    let mediaRequestToken = 0;
    const isDecodedPath = Boolean(options?.isDecodedPath);
    const revision = cuemeshClient.getConnectionRevision();
    const mediaOrigin = (state: WorkbenchState) => {
      const thread = state.threads.find(item => item.id === state.activeThreadId);
      const root = thread
        ? thread.worktreePath?.trim() || thread.projectDir?.trim()
        : state.draftWorktreePath?.trim() || state.draftProjectDir?.trim();
      return { id: state.activeThreadId, session: thread?.cuemeshSessionId, agent: state.activeAgentId, root };
    };
    let origin = mediaOrigin(get());
    const currentMedia = () => {
      const current = mediaOrigin(get());
      return (
        (!mediaRequestToken || latestMediaRequestByPath.get(requestedMediaPath) === mediaRequestToken) &&
        revision === cuemeshClient.getConnectionRevision() &&
        current.id === origin.id &&
        current.session === origin.session &&
        current.agent === origin.agent &&
        current.root === origin.root
      );
    };
    try {
      const rawInput = filePath.trim();
      const rawHtml = /\.html?$/i.test(rawInput) && cuemeshClient.canPreviewWorkspaceHtml();
      if (!isDecodedPath && !rawHtml) {
        const directResourceKind = classifyDirectResourceUrl(rawInput);
        if (directResourceKind === 'presentation') {
          get().openPresentationInRightPane(rawInput, title);
          return;
        }
        if (directResourceKind === 'media') {
          get().openMediaInRightPane(rawInput, title);
          return;
        }
      }
      // Normalize `file://`, `vscode://file/`, `:line:col`, `#L1-L20`, and `.../` prefixes cleanly
      // unless the caller already holds a decoded native filesystem path.
      const normalizedReq = isDecodedPath || rawHtml
        ? { path: rawInput.replace(/\\/g, '/').trim(), line: undefined, isEllipsisTruncated: false }
        : normalizeWorkspaceFileRequest(filePath);
      let trimmed = normalizedReq.path;
      if (!trimmed) return;
      const desktopHtml = rawHtml || (/\.html?$/i.test(trimmed) && cuemeshClient.canPreviewWorkspaceHtml());
      const documentPreview = !desktopHtml && isWorkspaceDocument(trimmed);

      // Resolve relative and ellipsis-truncated paths against the originating workspace root or exact workspace files.
      const relativeMedia = !normalizedReq.isEllipsisTruncated && isRelativeMediaPath(rawInput, { isDecodedPath });
      const lookupMediaKind = !desktopHtml && !documentPreview
        ? detectMediaKind(rawInput, { isDecodedPath }) ?? detectMediaKind(trimmed, { isDecodedPath })
        : null;
      if (!desktopHtml && !documentPreview && (relativeMedia || normalizedReq.isEllipsisTruncated || !/^(?:[a-zA-Z]:\/|\/)/.test(trimmed))) {
        if (!origin.root && origin.session) {
          if (lookupMediaKind) {
            requestedMediaPath = trimmed;
            requestedMediaKind = lookupMediaKind;
            mediaRequestToken = ++nextMediaRequestToken;
            latestMediaRequestByPath.set(requestedMediaPath, mediaRequestToken);
          }
          try {
            // Session metadata is the authoritative workspace binding for native
            // CueMesh media. Recover it before rejecting a relative media link.
            const remote = await cuemeshClient.getSessionMeta(origin.session, AbortSignal.timeout(10_000));
            const current = mediaOrigin(get());
            if (
              (mediaRequestToken && latestMediaRequestByPath.get(requestedMediaPath) !== mediaRequestToken) ||
              revision !== cuemeshClient.getConnectionRevision() ||
              current.id !== origin.id ||
              current.session !== origin.session ||
              current.agent !== origin.agent
            ) {
              return;
            }
            const projectDir = remote.project_dir?.trim() || undefined;
            const worktreePath = remote.worktree_path?.trim() || undefined;
            const existingThread = get().threads.find((thread) => thread.id === origin.id);
            const existingRoot = existingThread?.worktreePath?.trim() || existingThread?.projectDir?.trim();
            if (existingRoot) {
              origin = { ...origin, root: existingRoot };
            } else if (projectDir || worktreePath) {
              set((state) => ({
                threads: state.threads.map((thread) =>
                  thread.cuemeshSessionId !== origin.session || thread.worktreePath?.trim() || thread.projectDir?.trim()
                    ? thread
                    : {
                        ...thread,
                        projectDir: projectDir ?? thread.projectDir,
                        worktreePath: worktreePath ?? thread.worktreePath,
                      },
                ),
              }));
              origin = { ...origin, root: worktreePath || projectDir };
            }
          } catch {
            // Keep the existing fail-closed behavior when the session binding cannot
            // be read or the connection changed.
            const current = mediaOrigin(get());
            if (
              (mediaRequestToken && latestMediaRequestByPath.get(requestedMediaPath) !== mediaRequestToken) ||
              revision !== cuemeshClient.getConnectionRevision() ||
              current.id !== origin.id ||
              current.session !== origin.session ||
              current.agent !== origin.agent
            ) {
              return;
            }
          }
        }
        const state = get();
        const workspaceRoot = origin.root;
        const normalizedRel = trimmed.replace(/\\/g, '/');

        if (relativeMedia) {
          const resolvedMedia = resolveRelativeMediaPath(rawInput, workspaceRoot, { isDecodedPath });
          if (!resolvedMedia) {
            state.showToast('无效的媒体路径或超出工作区范围');
            return;
          }
          if (workspaceRoot) {
            trimmed = resolvedMedia;
          } else {
            const matches = state.workspaceFiles.filter(
              (f) => f.relativePath.replace(/\\/g, '/') === resolvedMedia,
            );
            if (matches.length !== 1) {
              state.showToast(matches.length
                ? '存在多个同名媒体文件，请先选择来源项目或工作树'
                : '无法确定媒体所在的工作区，请先选择项目');
              return;
            }
            trimmed = matches[0].path;
          }
        } else {
          const suffixLower = normalizedRel.replace(/^\.\//, '').toLowerCase();
          const exactMatch = state.workspaceFiles.find(
            (f) => f.relativePath.replace(/\\/g, '/').toLowerCase() === suffixLower,
          );
          const matchedWsFile =
            exactMatch ??
            state.workspaceFiles.find((f) => {
              const rel = f.relativePath.replace(/\\/g, '/').toLowerCase();
              const full = f.path.replace(/\\/g, '/').toLowerCase();
              return rel.endsWith(`/${suffixLower}`) || full.endsWith(`/${suffixLower}`);
            });
          if (matchedWsFile) {
            trimmed = matchedWsFile.path;
          }
        }
      }

      logTelemetry({
        category: 'ui',
        action: 'file.open_request',
        meta: {
          line: normalizedReq.line,
        },
      });

      // Check if it's a Personal Memory file (`IDENTITY.md`, `SOUL.md`, `MEMORY.md`, `HEARTBEAT.md`, `memory/*.md`)
      if (
        /^(?:IDENTITY|SOUL|MEMORY|HEARTBEAT)\.md$/i.test(trimmed) ||
        /^memory\/[^/\\]+\.md$/i.test(trimmed.replace(/\\/g, '/'))
      ) {
        await get().openMarkdownEditorTab({
          path: trimmed.replace(/\\/g, '/'),
          title: title || trimmed.split(/[/\\]/).pop() || trimmed,
          scope: 'personal-memory',
        });
        return;
      }

      const previousMediaPath = requestedMediaPath;
      const previousMediaToken = mediaRequestToken;
      requestedMediaPath = trimmed;
      requestedMediaKind = desktopHtml ? null :
        detectMediaKind(rawInput, { isDecodedPath }) ??
        detectMediaKind(trimmed, { isDecodedPath });
      if (previousMediaToken && previousMediaPath !== requestedMediaPath) {
        if (latestMediaRequestByPath.get(previousMediaPath) === previousMediaToken) {
          latestMediaRequestByPath.delete(previousMediaPath);
        }
        mediaRequestToken = 0;
      }
      if (requestedMediaKind && requestedMediaPath) {
        mediaRequestToken = ++nextMediaRequestToken;
        latestMediaRequestByPath.set(requestedMediaPath, mediaRequestToken);
      }

      const isAbsoluteResolvedPath = /^(?:[a-zA-Z]:\/|\/)/.test(trimmed);
      // Built-in CueMesh serves media via `/api/v1/files/stream` (Range-capable, auth-guarded)
      // and does not register the legacy `/api/workspace/file` bridge route.
      if (
        (requestedMediaKind === 'image' || requestedMediaKind === 'video') &&
        !cuemeshClient.hasDistinctStudioBridge()
      ) {
        if (!isAbsoluteResolvedPath) {
          get().showToast('无法确定媒体文件所属工作区，请先选择项目或工作树');
          return;
        }
        const displayName = title || trimmed.split(/[/\\]/).pop() || trimmed;
        const streamUrl = resolveWorkspaceStreamUrl(trimmed);
        void cuemeshClient.postTraceLog({
          category: 'file',
          action: 'file.opened_in_container',
          summary: 'Opened file via CueMesh media stream',
          data: { mediaKind: requestedMediaKind },
        });
        if (!currentMedia()) return;
        get().openMediaInRightPane(streamUrl, displayName, requestedMediaKind, trimmed);
        return;
      }

      let loaded: LoadedWorkspaceFile | undefined;
      if (desktopHtml) {
        const scope = htmlPaneScope(get, filePath);
        try {
          // Pass the untouched argument. Never promote a decoded URI or guessed path.
          loaded = await cuemeshClient.previewWorkspaceHtml(filePath, scope.current);
        } catch {
          if (scope.current()) get().showToast('无法读取 HTML 预览，请确认文件和工作区权限。');
          return;
        }
        if (!scope.current()) return;
        scope.bind(loaded);
      } else {
        loaded = documentPreview
          ? await previewDocumentForPane(trimmed, normalizedReq.isEllipsisTruncated, get)
          : await cuemeshClient.readWorkspaceFile(trimmed);
        if (!loaded) return;
        if (requestedMediaKind && !currentMedia()) return;
        if (requestedMediaKind && loaded.exists === false) {
          throw Object.assign(new Error('Workspace media not found'), { status: 404 });
        }
        void cuemeshClient.postTraceLog({
          category: 'file',
          action: 'file.opened_in_container',
          summary: 'Opened file in right container',
          data: { mediaKind: loaded.mediaKind || 'text' },
        });
      }

      if (
        (loaded.mediaKind === 'image' || loaded.mediaKind === 'video') &&
        loaded.mediaUrl &&
        loaded.exists !== false
      ) {
        get().openMediaInRightPane(
          loaded.mediaUrl,
          title || loaded.name,
          loaded.mediaKind,
          loaded.path || trimmed,
        );
        return;
      }

      if (loaded.mediaKind === 'presentation' && loaded.mediaUrl && loaded.exists !== false) {
        get().openPresentationInRightPane(loaded.mediaUrl, title || loaded.name);
        return;
      }

      if (
        loaded.exists === false ||
        loaded.mediaKind === 'model3d' ||
        loaded.mediaKind === 'hdr_image' ||
        loaded.mediaKind === 'dcc_scene' ||
        loaded.mediaKind === 'directory' ||
        loaded.mediaKind === 'html' ||
        loaded.mediaKind === 'pdf' ||
        loaded.mediaKind === 'audio' ||
        loaded.mediaKind === 'presentation'
      ) {
        const tabId = `tab-asset-${encodeURIComponent(loaded.path)}`;
        const fav =
          loaded.mediaKind === 'model3d'
            ? '3D'
            : loaded.mediaKind === 'hdr_image'
              ? 'HDR'
              : loaded.mediaKind === 'directory'
                ? '📁'
                : '◈';
        set((s) => {
          const exists = s.rightTabs.some((t) => t.id === tabId);
          const tab: RightTab = {
            id: tabId,
            fav,
            favBg: '#1b2638',
            title: title || loaded.name,
            kind: 'asset',
            filePath: loaded.path,
            url: loaded.mediaUrl || undefined,
            mediaKind: loaded.mediaKind || 'pending',
          };
          return {
            loadedFiles: { ...s.loadedFiles, [loaded.path]: loaded },
            rightTabs: exists
              ? s.rightTabs.map((t) => (t.id === tabId ? tab : t))
              : [...s.rightTabs, tab],
            activeRightTabId: tabId,
            rightPaneCollapsed: false,
            railView: s.railView === 'home' || s.railView === 'files' ? s.railView : 'home',
          };
        });
        return;
      }

      if (!loaded.readOnly && (loaded.ext.toLowerCase() === '.md' || loaded.ext.toLowerCase() === '.mdx')) {
        const tabId = `tab-editor-workspace-${encodeURIComponent(loaded.path)}`;
        set((s) => {
          const exists = s.rightTabs.some((t) => t.id === tabId);
          const tab: RightTab = {
            id: tabId,
            fav: '✎',
            favBg: '#1e293b',
            title: title || loaded.name,
            kind: 'editor',
            filePath: loaded.path,
            editorPath: loaded.path,
            editorScope: 'workspace',
            markdown: loaded.content,
          };
          return {
            loadedFiles: { ...s.loadedFiles, [loaded.path]: loaded },
            rightTabs: exists
              ? s.rightTabs.map((t) => (t.id === tabId ? tab : t))
              : [...s.rightTabs, tab],
            activeRightTabId: tabId,
            rightPaneCollapsed: false,
          };
        });
        return;
      }

      const tabId = `tab-file-${encodeURIComponent(loaded.path)}`;
      set((s) => {
        const exists = s.rightTabs.some((t) => t.id === tabId);
        const tab: RightTab = {
          id: tabId,
          fav: '</>',
          favBg: '#1e2433',
          title: title || loaded.name,
          kind: 'code',
          filePath: loaded.path,
        };
        return {
          loadedFiles: { ...s.loadedFiles, [loaded.path]: loaded },
          rightTabs: exists
            ? s.rightTabs.map((t) => (t.id === tabId ? tab : t))
            : [...s.rightTabs, tab],
          activeRightTabId: tabId,
          rightPaneCollapsed: false,
        };
      });
    } catch (err) {
      if (requestedMediaKind && !currentMedia()) return;
      const message = err instanceof Error ? err.message : String(err);
      const statusMatch = /\bHTTP\s+(\d{3})\b/i.exec(message);
      const errorStatus =
        typeof (err as { status?: unknown })?.status === 'number'
          ? (err as { status: number }).status
          : statusMatch
            ? Number(statusMatch[1])
            : undefined;
      const routeMissing = Boolean((err as { routeMissing?: unknown })?.routeMissing);
      if (
        routeMissing &&
        (requestedMediaKind === 'image' || requestedMediaKind === 'video') &&
        requestedMediaPath &&
        /^(?:[a-zA-Z]:\/|\/)/.test(requestedMediaPath)
      ) {
        const displayTitle =
          title || requestedMediaPath.split(/[/\\]/).pop() || requestedMediaPath;
        get().openMediaInRightPane(
          resolveWorkspaceStreamUrl(requestedMediaPath),
          displayTitle,
          requestedMediaKind,
          requestedMediaPath,
        );
        return;
      }
      if (requestedMediaKind && requestedMediaPath) {
        const displayTitle =
          title || requestedMediaPath.split(/[/\\]/).pop() || requestedMediaPath;
        set((s) => {
          const existing = s.rightTabs.find(t => t.kind === 'media' && t.filePath === requestedMediaPath);
          const tabId = existing?.id ?? `tab-media-err-${encodeURIComponent(requestedMediaPath)}`;
          const tab: RightTab = {
            id: tabId,
            fav: requestedMediaKind === 'video' ? '▶' : '▣',
            favBg: requestedMediaKind === 'video' ? '#2c1e2e' : '#1e2c2b',
            title: displayTitle,
            kind: 'media',
            filePath: requestedMediaPath,
            mediaKind: requestedMediaKind,
            mediaError: true,
            mediaErrorStatus: errorStatus,
          };
          return {
            rightTabs: existing
              ? s.rightTabs.map((t) => (t.id === tabId ? tab : t))
              : [...s.rightTabs, tab],
            activeRightTabId: tabId,
            rightPaneCollapsed: false,
            railView: s.railView === 'home' || s.railView === 'feed' ? s.railView : 'home',
          };
        });
        return;
      }
      get().showToast(message);
    } finally {
      if (
        mediaRequestToken &&
        latestMediaRequestByPath.get(requestedMediaPath) === mediaRequestToken
      ) {
        latestMediaRequestByPath.delete(requestedMediaPath);
      }
    }
  },

  openMarkdownEditorTab: async ({ path, title, scope }) => {
    try {
      const normalizedPath = path.trim();
      let content = '';
      let hash = '';
      if (scope === 'personal-memory') {
        const fileRes = await cuemeshClient.readPersonalMemoryFile(normalizedPath, 'voxy-lead');
        content = fileRes.content;
        hash = fileRes.hash;
      } else {
        const wsRes = await cuemeshClient.readWorkspaceFile(normalizedPath);
        content = wsRes.content;
      }
      const displayTitle = title || normalizedPath.split(/[/\\]/).pop() || normalizedPath;
      const tabId = `tab-editor-${scope}-${encodeURIComponent(normalizedPath)}`;
      const tab: RightTab = {
        id: tabId,
        fav: '✎',
        favBg: '#232938',
        title: displayTitle,
        kind: 'editor',
        editorPath: normalizedPath,
        editorScope: scope,
        editorHash: hash,
        markdown: content,
      };
      set((s) => {
        const exists = s.rightTabs.some((t) => t.id === tabId);
        return {
          rightTabs: exists
            ? s.rightTabs.map((t) => (t.id === tabId ? tab : t))
            : [...s.rightTabs, tab],
          activeRightTabId: tabId,
          rightPaneCollapsed: false,
          railView: s.railView === 'home' || s.railView === 'memory' ? s.railView : 'home',
        };
      });
      void cuemeshClient.postTraceLog({
        category: 'memory',
        action: 'memory.editor_opened',
        summary: 'Opened Markdown editor in right container',
        data: { scope },
      });
    } catch (err) {
      get().showToast(err instanceof Error ? err.message : String(err));
    }
  },

  openPresentationInRightPane: (url, title) => {
    const rawUrl = url.trim();
    if (!rawUrl) return;
    const { targetPath, resolvedUrl } = resolveDirectResourceUrl(rawUrl);
    const displayTitle = title || resolveDirectResourceTitle(targetPath, 'Presentation');
    const existing = get().rightTabs.find((tab) => tab.kind === 'presentation' && tab.url === resolvedUrl);
    if (existing) {
      set({ activeRightTabId: existing.id, rightPaneCollapsed: false });
      return;
    }
    const id = `tab-presentation-${Date.now()}`;
    const tab: RightTab = {
      id,
      fav: '▣',
      favBg: '#1f2b3d',
      title: displayTitle,
      kind: 'presentation',
      url: resolvedUrl,
      presentationUrl: resolvedUrl,
      mediaKind: 'presentation',
    };
    set((state) => ({
      rightTabs: [...state.rightTabs, tab],
      activeRightTabId: id,
      rightPaneCollapsed: false,
      railView: state.railView === 'home' || state.railView === 'files' ? state.railView : 'home',
    }));
    void cuemeshClient.postTraceLog({
      category: 'presentation',
      action: 'presentation.preview_opened',
      summary: 'Opened presentation in right container',
    });
  },

  openMediaInRightPane: (url, title, mediaKind, filePath) => {
    const rawUrl = normalizeWorkspaceMediaUrl(url.trim());
    const { targetPath, resolvedUrl } = resolveDirectResourceUrl(rawUrl);
    const inferredKind: 'image' | 'video' =
      mediaKind || (VIDEO_EXT_RE.test(targetPath) ? 'video' : 'image');
    const displayTitle =
      title ||
      resolveDirectResourceTitle(
        targetPath,
        inferredKind === 'video' ? 'Video Preview' : 'Image Preview',
      );
    // A successful retry must replace the error in the same tab.
    const existing = get().rightTabs.find(
      (t) => t.kind === 'media' && (t.url === resolvedUrl || (filePath && t.filePath === filePath)),
    );
    if (existing) {
      const nextFilePath = filePath || existing.filePath;
      set((s) => ({
        rightTabs: s.rightTabs.map((t) =>
          t.id === existing.id
            ? { ...t, url: resolvedUrl, filePath: nextFilePath, mediaKind: inferredKind, mediaError: undefined, mediaErrorStatus: undefined }
            : t,
        ),
        activeRightTabId: existing.id,
        rightPaneCollapsed: false,
      }));
      return;
    }
    const id = `tab-media-${Date.now()}`;
    const tab: RightTab = {
      id,
      fav: inferredKind === 'video' ? '▶' : '▣',
      favBg: inferredKind === 'video' ? '#2c1e2e' : '#1e2c2b',
      title: displayTitle,
      kind: 'media',
      url: resolvedUrl,
      filePath,
      mediaKind: inferredKind,
    };
    set((s) => ({
      rightTabs: [...s.rightTabs, tab],
      activeRightTabId: id,
      rightPaneCollapsed: false,
      railView: s.railView === 'home' || s.railView === 'feed' ? s.railView : 'home',
    }));
    void cuemeshClient.postTraceLog({
      category: 'media',
      action: 'media.preview_opened',
      summary: 'Opened media in right container',
      data: { mediaKind: inferredKind },
    });
  },

  setAutoFollowDccViewport: (enabled) => set({ autoFollowDccViewport: enabled }),

  openDccLiveViewportTab: (dccApp, title, pid, options) => {
    const cleanDcc = dccApp.trim().toLowerCase().replace(/^dcc-target:/, '') || 'maya';
    const tabId = 'tab-screen';
    const resolvedPid =
      typeof pid === 'number' && pid > 0
        ? pid
        : (() => {
            const inst = get().instances.find((i) => i.dccApp.toLowerCase() === cleanDcc && i.online);
            const match = inst?.name.match(/\bpid\s+(\d+)\b/i);
            return match ? Number(match[1]) : undefined;
          })();
    const displayTitle = title?.trim() || i18n.t('screen.tabTitle', { defaultValue: '屏幕' });
    set((s) => {
      if (options?.autoFollow) {
        const currentScreen = s.rightTabs.find((tab) => isScreenTabId(tab.id));
        if (currentScreen?.monitorSource === 'virtual') {
          return s;
        }
      }
      const tab: RightTab = {
        id: tabId,
        fav: '◈',
        favBg: '#1e293b',
        title: displayTitle,
        kind: 'dcc-viewport',
        dccApp: cleanDcc,
        dccPid: resolvedPid,
        monitorSource: 'local',
      };
      return {
        rightTabs: canonicalizeScreenTabs(s.rightTabs, tab),
        activeRightTabId: tabId,
        rightPaneCollapsed: false,
        railView: 'home',
      };
    });
  },

  openPrivateDisplayTab: () => {
    const tab: RightTab = {
      id: 'tab-screen',
      fav: '◈',
      favBg: 'var(--dcc-card)',
      title: i18n.t('screen.tabTitle', { defaultValue: '屏幕' }),
      kind: 'dcc-viewport',
      dccApp: undefined,
      dccPid: undefined,
      monitorSource: 'virtual',
    };
    set((s) => ({
      rightTabs: canonicalizeScreenTabs(s.rightTabs, tab),
      activeRightTabId: tab.id,
      rightPaneCollapsed: false,
      railView: 'home',
    }));
  },

  snapLocalDccWindow: async (dccApp, mode = 'snap-side-by-side') => {
    const cleanDcc = dccApp.trim().toLowerCase().replace(/^dcc-target:/, '') || 'maya';
    try {
      const res = await cuemeshClient.snapDccWindow(cleanDcc, mode);
      if (res.ok) {
        get().showToast(
          mode === 'snap-side-by-side'
            ? `✓ 已将 ${res.title || cleanDcc.toUpperCase()} 磁吸分屏至右侧 (0ms 原生交互)`
            : `✓ 已唤起 ${res.title || cleanDcc.toUpperCase()} 原生窗口`,
        );
      } else {
        get().showToast(
          `当前本机未检测到运行中的 ${cleanDcc.toUpperCase()} 窗口，已在侧边栏展示视口预览容器`,
        );
      }
    } catch (err) {
      get().showToast(err instanceof Error ? err.message : String(err));
    }
  },

  openBrowserTab: (url = resolveCueMeshOrigin(), title = 'Browser') => {
    const normalized = /^https?:\/\//i.test(url) ? url : `https://${url}`;
    // CueMesh API endpoints require the Desktop fetch transport and should
    // never be opened as unauthenticated HTML browser tabs. Route the known
    // runtime entry to the embedded Gateway Center instead.
    if (/^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?\/api\/v1\/runtime\/?$/i.test(normalized)) {
      set({ railView: 'plugins', customizeSection: 'mcp', activePluginDetailId: null });
      return;
    }
    recordBrowsedPageInAgentMemory(
      normalized,
      title,
      get().leadAgentId || get().activeAgentId || 'voxy-lead',
    );
    const existing = get().rightTabs.find((t) => t.kind === 'browser' && t.url === normalized);
    if (existing) {
      set({
        activeRightTabId: existing.id,
        browserAddressInput: normalized,
        rightPaneCollapsed: false,
      });
      return;
    }
    const id = `tab-browser-${Date.now()}`;
    const tab: RightTab = {
      id,
      fav: '🌐',
      favBg: '#1e293b',
      title,
      kind: 'browser',
      url: normalized,
    };
    set((s) => ({
      rightTabs: [...s.rightTabs, tab],
      activeRightTabId: id,
      browserAddressInput: normalized,
      rightPaneCollapsed: false,
      railView: s.railView === 'home' || s.railView === 'feed' ? s.railView : 'home',
    }));
  },

  openMagpieTab: () => {
    // The right pane is only mounted on views that support the split. From
    // settings/plugins the launcher would otherwise select a hidden tab and
    // appear to do nothing, so switch to a view that shows the pane first.
    const supportsRightPane = (view: string) =>
      view === 'home' || view === 'feed' || view === 'memory';

    // The launcher tab can be closed with closeRightTab. Rebuild it on demand
    // so reopening always has a tab to mount instead of silently doing nothing.
    if (get().rightTabs.some((tab) => tab.id === 'tab-magpie')) {
      set((s) => ({
        activeRightTabId: 'tab-magpie',
        rightPaneCollapsed: false,
        railView: supportsRightPane(s.railView) ? s.railView : 'home',
      }));
    } else {
      set((s) => ({
        rightTabs: [...s.rightTabs, magpieLauncherTab()],
        activeRightTabId: 'tab-magpie',
        rightPaneCollapsed: false,
        railView: supportsRightPane(s.railView) ? s.railView : 'home',
      }));
    }

    void ensureMagpieWeb().then((status) => {
      // This callback lands after an async sidecar start. By then the user may
      // have closed the tab, focused another tab, or navigated elsewhere. A
      // background resolution must never resurrect a closed tab or steal the
      // current view — only an explicit openMagpieTab() call may do that.
      const ownsFocus = get().activeRightTabId === 'tab-magpie';
      if (!status.url || status.state !== 'running') {
        if (ownsFocus) get().showToast(status.last_error || 'Magpie 管理页暂不可用');
        return;
      }
      const current = get().rightTabs.find((tab) => tab.id === 'tab-magpie');
      if (!current) {
        // Closed while the sidecar was starting: leave it closed.
        return;
      }
      set((s) => ({
        rightTabs: s.rightTabs.map((tab) =>
          tab.id === 'tab-magpie'
            ? { ...tab, kind: 'browser', url: status.url, title: 'Magpie' }
            : tab,
        ),
        // Fill in the resolved URL on our tab, but only keep focus / address
        // bar when this launch still owns them. Never rewrite railView or
        // rightPaneCollapsed here: that would override user navigation.
        activeRightTabId: ownsFocus ? 'tab-magpie' : s.activeRightTabId,
        browserAddressInput: ownsFocus ? status.url : s.browserAddressInput,
      }));
    }).catch((error) => {
      if (get().activeRightTabId === 'tab-magpie') {
        get().showToast(`Magpie 管理页启动失败: ${String(error)}`);
      }
    });
  },

  openArtifactTab: (options) => {
    const existing = get().rightTabs.find((t) => t.kind === 'artifact');
    if (existing) {
      set((s) => ({
        rightTabs: s.rightTabs.map((t) =>
          t.id === existing.id
            ? {
                ...t,
                title: options?.title || t.title || 'Artifacts',
                artifactId: options?.artifactId ?? t.artifactId,
                gatewayReviewId: options?.gatewayReviewId ?? t.gatewayReviewId,
              }
            : t,
        ),
        activeRightTabId: existing.id,
        rightPaneCollapsed: false,
      }));
      return;
    }
    const id = 'tab-artifacts';
    const tab: RightTab = {
      id,
      fav: '✦',
      favBg: '#27231e',
      title: options?.title || 'Artifacts',
      kind: 'artifact',
      artifactId: options?.artifactId,
      gatewayReviewId: options?.gatewayReviewId,
    };
    set((s) => ({
      rightTabs: [...s.rightTabs, tab],
      activeRightTabId: id,
      rightPaneCollapsed: false,
    }));
  },

  openSessionTab: (options) => {
    const cleanSessionId = options.sessionId.trim();
    if (!cleanSessionId) return;
    const displayTitle = (options.title || options.label || cleanSessionId).trim().slice(0, 36);
    const existing = get().rightTabs.find(
      (t) => t.kind === 'session' && t.sessionId === cleanSessionId,
    );
    if (existing) {
      set((s) => ({
        rightTabs: s.rightTabs.map((t) =>
          t.id === existing.id
            ? {
                ...t,
                title: displayTitle || t.title,
                parentSessionId: options.parentSessionId ?? t.parentSessionId,
                agentId: options.agentId ?? t.agentId,
                subagentLabel: options.label ?? t.subagentLabel,
                subagentRole: options.role ?? t.subagentRole,
                requestedModel: options.model ?? t.requestedModel,
                requestedEffort: options.effort ?? t.requestedEffort,
              }
            : t,
        ),
        activeRightTabId: existing.id,
        rightPaneCollapsed: false,
      }));
      return;
    }
    const id = `tab-session-${cleanSessionId}`;
    const tab: RightTab = {
      id,
      fav: (options.label || 'S').slice(0, 1).toUpperCase(),
      favBg: '#25262b',
      title: displayTitle,
      kind: 'session',
      sessionId: cleanSessionId,
      parentSessionId: options.parentSessionId,
      agentId: options.agentId,
      subagentLabel: options.label || displayTitle,
      subagentRole: options.role,
      requestedModel: options.model,
      requestedEffort: options.effort,
    };
    set((s) => ({
      rightTabs: [...s.rightTabs, tab],
      activeRightTabId: id,
      rightPaneCollapsed: false,
    }));
  },

  openReportTab: (title, markdown) => {
    const id = `tab-report-${Date.now()}`;
    const tab: RightTab = {
      id,
      fav: '📄',
      favBg: '#222631',
      title: title.slice(0, 36),
      kind: 'report',
      markdown,
    };
    set((s) => ({
      rightTabs: [...s.rightTabs, tab],
      activeRightTabId: id,
      rightPaneCollapsed: false,
      railView: 'home',
    }));
  },

  navigateActiveBrowserTab: (rawUrl) => {
    const trimmed = rawUrl.trim();
    if (!trimmed) return;
    const normalized = /^https?:\/\//i.test(trimmed)
      ? trimmed
      : trimmed.startsWith('127.0.0.1') || trimmed.startsWith('localhost')
        ? `http://${trimmed}`
        : `https://${trimmed}`;
    let hostTitle = normalized;
    try {
      hostTitle = new URL(normalized).host || normalized;
    } catch {
      // Keep raw string
    }
    set((s) => ({
      browserAddressInput: normalized,
      rightTabs: s.rightTabs.map((t) =>
        t.id === s.activeRightTabId && t.kind === 'browser'
          ? { ...t, url: normalized, title: hostTitle }
          : t,
      ),
    }));
  },

  setBrowserAddressInput: (browserAddressInput) => set({ browserAddressInput }),

  openStandalonePet: async () => {
    const nextOpen = await togglePetWindow();
    set({ petWindowOpen: nextOpen });
    if (nextOpen && typeof window !== 'undefined' && !('__TAURI_INTERNALS__' in window)) {
      window.open(
        `/pet.html?skin=${get().skin}&locale=${get().locale}`,
        'dcc-buddy-pet',
        'width=260,height=210,menubar=no,toolbar=no,location=no,status=no',
      );
    }
  },

  runP0CaptureVerification: async () => {
    const ack = await triggerP0CaptureGate(600);
    set({
      lastCaptureAckMs: ack.ack_ms,
      snapshotGates: [
        {
          id: 'p0-yield',
          label: 'P0 YieldOverlay Gate',
          passed: ack.ack_ms <= 25 && ack.layers_cleared,
          detail: `ack=${ack.ack_ms}ms (<= 25ms SLA)`,
        },
      ],
    });
    get().showToast(i18n.t('toast.captureGatePassed', { ms: ack.ack_ms }));
  },

  toggleAgentProvision: async (agentId, mode, enabled) => {
    try {
      const res = await provisionAgent(agentId, mode, enabled);
      const refreshed = await scanLocalAgents();
      set({ detectedAgents: refreshed });
      get().showToast(res.message);
    } catch (err) {
      get().showToast(err instanceof Error ? err.message : String(err));
    }
  },

  startService: async (serviceId) => {
    try {
      const msg = await startEcosystemService(serviceId);
      await get().bootstrapEcosystem();
      get().showToast(msg);
    } catch (err) {
      get().showToast(err instanceof Error ? err.message : String(err));
    }
  },

  setActivePluginDetailId: (activePluginDetailId) => set({ activePluginDetailId }),

  searchRemoteMcpPlugins: async (query) => {
    const items = await cuemeshClient.searchRemoteMcpRegistry(query);
    set({ remoteRegistryPlugins: items });
  },

  installPlugin: async (pluginId) => {
    try {
      const updated = await cuemeshClient.installPlugin(pluginId);
      const item = updated.find((p) => p.id === pluginId);
      set({ plugins: updated });
      get().showToast(i18n.t('pluginsMarket.toastInstalled', { name: item?.name || pluginId }));
    } catch (err) {
      get().showToast(err instanceof Error ? err.message : String(err));
    }
  },

  installRemoteMcpPlugin: async (entry) => {
    try {
      const updated = await cuemeshClient.installRemoteMcpPlugin(entry);
      set({ plugins: updated });
      get().showToast(i18n.t('pluginsMarket.toastInstalled', { name: entry.name || entry.id }));
    } catch (err) {
      get().showToast(err instanceof Error ? err.message : String(err));
    }
  },

  uninstallPlugin: async (pluginId) => {
    try {
      const updated = await cuemeshClient.uninstallPlugin(pluginId);
      set((s) => ({
        plugins: updated,
        activePluginDetailId: s.activePluginDetailId === pluginId ? null : s.activePluginDetailId,
      }));
      get().showToast(i18n.t('pluginsMarket.toastUninstalled', { name: pluginId }));
    } catch (err) {
      get().showToast(err instanceof Error ? err.message : String(err));
    }
  },

  togglePluginEnabled: async (pluginId, enabled, boundAgentIds) => {
    try {
      const updated = await cuemeshClient.togglePlugin(pluginId, { enabled, boundAgentIds });
      set({ plugins: updated });
    } catch (err) {
      get().showToast(err instanceof Error ? err.message : String(err));
    }
  },

  savePluginConfiguration: async (pluginId, params) => {
    try {
      const updated = await cuemeshClient.configurePlugin(pluginId, params);
      const item = updated.find((p) => p.id === pluginId);
      set({ plugins: updated });
      if (!item) {
        get().showToast(
          i18n.t('pluginsMarket.toastConfigureMissing', {
            name: pluginId,
            defaultValue: `Plugin "${pluginId}" was not found in the updated catalog.`,
          }),
        );
        return false;
      }
      get().showToast(i18n.t('pluginsMarket.toastConfigured', { name: item.name || pluginId }));
      return true;
    } catch (err) {
      get().showToast(err instanceof Error ? err.message : String(err));
      return false;
    }
  },

  openNewLauncherTab: () => {
    const existing = get().rightTabs.find((t) => t.kind === 'newtab');
    if (existing) {
      set({ activeRightTabId: existing.id, rightPaneCollapsed: false });
      return;
    }
    const id = `tab-newtab-${Date.now()}`;
    set((s) => ({
      rightTabs: [
        ...s.rightTabs,
        { id, fav: '+', favBg: '#23252d', title: i18n.t('rightPane.newTabTitle', { defaultValue: '新标签页' }), kind: 'newtab' },
      ],
      activeRightTabId: id,
      rightPaneCollapsed: false,
    }));
  },

  openSlideshowTab: () => {
    const existing = get().rightTabs.find((t) => t.kind === 'slides');
    if (existing) {
      set({ activeRightTabId: existing.id, rightPaneCollapsed: false });
      return;
    }
    const id = `tab-slides-${Date.now()}`;
    set((s) => ({
      rightTabs: [
        ...s.rightTabs,
        { id, fav: '▣', favBg: '#272235', title: i18n.t('rightPane.slidesTabTitle', { defaultValue: '视口幻灯片' }), kind: 'slides' },
      ],
      activeRightTabId: id,
      rightPaneCollapsed: false,
    }));
  },

  captureBrowserImageToChat: async (imageUrl, label = 'viewport_capture.png') => {
    const isCurrent = captureDraftGuard(get());
    const full = () => get().pendingFiles.length + get().pendingImages.length >= attachmentLimit;
    const name = attachmentName(label);
    try {
      if (full()) {
        get().showToast(i18n.t('chat.attachments.limit', { count: attachmentLimit }));
        return;
      }
      if (!/^(?:blob:|data:image\/(?:png|jpeg|webp);base64,|https?:\/\/|\/(?:artifacts\/|api\/media\?))/i.test(imageUrl)) {
        throw new Error('Unsupported image source');
      }
      const response = await fetch(imageUrl);
      if (!response.ok || !isCurrent(get())) throw new Error('Image unavailable');
      const blob = await response.blob();
      const file = new File([blob], name, { type: blob.type });
      const image = await readSelection(localSelection(file, crypto.randomUUID()));
      if (!('dataUrl' in image)) throw new Error('Unsupported image type');
      if (!isCurrent(get()) || full()) return;
      set(s => ({
        pendingImages: [...s.pendingImages, { ...image, kind: 'viewport' }],
        railView: 'home',
      }));
      get().showToast(`已将截图「${name}」附加到输入框`);
    } catch {
      if (isCurrent(get())) get().showToast(i18n.t('chat.attachments.unavailable'));
    }
  },

  setLightboxImageUrl: (lightboxImageUrl) => set({ lightboxImageUrl }),

  setAgentDccAffinity: (agentId, affinity) => {
    const next = { ...get().agentAffinities, [agentId]: affinity };
    savePrefs({ agentAffinities: next });
    set({ agentAffinities: next });
  },

  refreshSceneOutliner: async (dcc, forceRefresh = false, instanceId?: string) => {
    const targetDcc = (dcc || get().sceneOutlinerDcc || 'maya').toLowerCase();
    const requestId = get().sceneOutlinerRequestId + 1;
    const source = sceneSource(get().instances, targetDcc, cuemeshClient, instanceId);
    if (!source) {
      set({ selectingSceneUri: null });
      return;
    }
    const hosts = sceneHosts(get().instances, targetDcc);
    if (hosts.length > 1 && !instanceId) {
      // Without an exact instance we cannot read back a unique outliner; keep the current view.
      set({ selectingSceneUri: null, sceneOutlinerLoading: false });
      return;
    }
    // Keep the current rows visible while an instance-scoped readback is in flight.
    const preserveRows = Boolean(instanceId) && get().sceneOutlinerDcc === targetDcc;
    set({
      sceneOutlinerRequestId: requestId,
      sceneOutlinerDcc: targetDcc,
      selectingSceneUri: null,
      sceneOutlinerLoading: true,
      ...(preserveRows ? {} : { sceneOutlinerObjects: [], activeSelectedSceneUri: null }),
    });

    let items: DccSceneObjectItem[] | null = null;
    try {
      if (forceRefresh) {
        const refreshed = await cuemeshClient.refreshDccScene(targetDcc, instanceId);
        items = refreshed.ok && refreshed.dcc.toLowerCase() === targetDcc ? refreshed.objects : null;
      } else {
        items = await cuemeshClient.listDccSceneObjects(targetDcc);
      }
    } catch {
      items = null;
    }

    if (get().sceneOutlinerRequestId !== requestId) return;
    // The Studio Bridge can change independently of the CueMesh connection revision.
    if (
      get().sceneOutlinerDcc !== targetDcc ||
      sceneSource(get().instances, targetDcc, cuemeshClient, instanceId) !== source
    ) {
      set({ sceneOutlinerLoading: false });
      return;
    }

    // A failed scoped readback must not erase the rows already on screen.
    if (items === null) {
      set({ sceneOutlinerLoading: false });
      return;
    }

    const objects = sceneReadback(items, targetDcc);
    set({
      sceneOutlinerObjects: objects,
      sceneOutlinerLoading: false,
      activeSelectedSceneUri: objects.find((item) => item.selected)?.uri ?? null,
    });
  },

  triggerDccDeepLink: async (uriOrParams) => {
    const targetUri = typeof uriOrParams === 'string' ? uriOrParams : uriOrParams.uri || null;
    const app = (targetUri?.match(/^dcc:\/\/([^/]+)\//i)?.[1] ??
      (typeof uriOrParams !== 'string' ? uriOrParams.dcc : null) ?? get().sceneOutlinerDcc).toLowerCase();
    const link = app === 'blender' && targetUri ? blenderObjectLink(targetUri) : null;
    const source = sceneSource(get().instances, app, cuemeshClient, link?.instanceId);
    if (app === 'blender' && (!link || !source)) {
      get().showToast(i18n.t('sidebar.outliner.invalidBlenderLink'));
      return null;
    }
    if (!link && sceneHosts(get().instances, app).length > 1) {
      get().showToast(i18n.t('sidebar.outliner.ambiguous', { app: app.toUpperCase() }));
      return null;
    }
    const requestId = get().sceneOutlinerRequestId + 1;
    const { activeThreadId, activeAgentId } = get();
    const sessionId = get().threads.find(t => t.id === activeThreadId)?.cuemeshSessionId;
    const current = () => get().sceneOutlinerRequestId === requestId &&
      get().activeThreadId === activeThreadId && get().activeAgentId === activeAgentId &&
      get().threads.find(t => t.id === activeThreadId)?.cuemeshSessionId === sessionId &&
      sceneSource(get().instances, app, cuemeshClient, link?.instanceId) === source;
    set({ sceneOutlinerRequestId: requestId, selectingSceneUri: targetUri, sceneOutlinerLoading: false });
    try {
      if (link && isTauriRuntime()) {
        if (link.ref) {
          const host = sceneHosts(get().instances, app).find(row => row.id === link.instanceId);
          const confirmed = host && await hasNativeBlenderTarget(host);
          if (!current()) return null;
          if (!confirmed) {
            get().showToast(i18n.t('sidebar.outliner.invalidBlenderLink'));
            return null;
          }
        }
      }
      const res = link && isTauriRuntime()
        ? (link.ref ? await activateNativeBlenderObject(link, current) : await activateLegacyBlenderScope(link, current))
        : await cuemeshClient.executeDccDeepLink(
          typeof uriOrParams === 'string' ? { uri: uriOrParams, focusWindow: true } : uriOrParams,
        );
      if (!current() || res.dcc?.toLowerCase() !== app) return null;
      if (link) {
        let pendingRefresh = false;
        if (res.instanceId !== link.instanceId) {
          get().showToast(i18n.t('sidebar.outliner.invalidBlenderLink'));
          return null;
        }
        if (res.staleScene) {
          pendingRefresh = get().sceneOutlinerDcc === app;
          get().showToast(i18n.t(pendingRefresh ? 'sidebar.outliner.staleBlenderScene' : 'sidebar.outliner.invalidBlenderLink'));
        } else if (res.ok !== true ||
            !Array.isArray(res.selected) || res.selected.length !== 1 || res.selected[0] !== link.target) {
          get().showToast(i18n.t('sidebar.outliner.invalidBlenderLink'));
          return null;
        } else {
          // Never project a selection by object name into a different Blender instance.
          const rows = get().sceneOutlinerObjects;
          const match = rows.find(row => matchesBlenderObject(row.uri, link));
          if (get().sceneOutlinerDcc === app && match) {
            set({
              activeSelectedSceneUri: match.uri,
              sceneOutlinerObjects: rows.map(row => {
                if (blenderObjectLink(row.uri)?.instanceId !== link.instanceId) return row;
                return { ...row, selected: row === match };
              }),
            });
          } else if (get().sceneOutlinerDcc === app) {
            pendingRefresh = true;
          }
          const key = !link.frame ? 'selected' : res.framed === true ? 'framed' : 'notFramed';
          get().showToast(i18n.t('sidebar.outliner.' + key, { name: link.target }));
        }
        if (pendingRefresh) void get().refreshSceneOutliner(app, true, link.instanceId);
        else set({ selectingSceneUri: null });
        return res.staleScene ? null : res;
      }
      // Inspecting an object must not redirect the next conversation turn.
      const message = res.ok ? `已定位并选中：${res.selected?.[0] || res.detail}` : res.detail;
      if (get().sceneOutlinerDcc !== app) {
        get().showToast(message);
        return res;
      }
      if (res.ok) {
        const selSet = new Set(res.selected || []);
        set((s) => ({
          activeSelectedSceneUri: targetUri ?? s.activeSelectedSceneUri,
          selectingSceneUri: null,
          sceneOutlinerObjects: s.sceneOutlinerObjects.map((obj) => ({
            ...obj,
            selected: obj.uri === targetUri || selSet.has(obj.path) || selSet.has(obj.name),
          })),
        }));
        get().showToast(message);
      } else if (res.staleScene) {
        if (Array.isArray(res.freshObjects)) {
          const objects = sceneReadback(res.freshObjects, app);
          set({
            sceneOutlinerObjects: objects,
            activeSelectedSceneUri: objects.find((item) => item.selected)?.uri ?? null,
          });
        } else {
          void get().refreshSceneOutliner(app, true);
        }
        get().showToast(res.detail || '场景已发生变化，已自动刷新最新大纲节点');
      } else {
        get().showToast(`未能选中：${res.detail}`);
      }
      return res;
    } catch (err) {
      if (current()) get().showToast(err instanceof Error ? err.message : String(err));
      return null;
    } finally {
      if (get().sceneOutlinerRequestId === requestId && get().selectingSceneUri !== null) {
        set({ selectingSceneUri: null });
      }
    }
  },

  openDccSetupDrawer: async (dccId) => {
    if (!dccId) {
      set({ dccSetupTargetId: null, dccSetupLastResult: null });
      return;
    }
    const cleanId = resolveDccReferenceMeta(dccId, get().instances).dccId;
    set({
      dccSetupTargetId: cleanId,
      dccSetupLastResult: null,
      sidebarCollapsed: false,
      railView: 'home',
    });
    await get().refreshDccSetupStatus(cleanId);
  },

  refreshDccSetupStatus: async (dccId) => {
    const cleanId = resolveDccReferenceMeta(dccId, get().instances).dccId;
    set({ dccSetupLoading: true });
    try {
      const status = await cuemeshClient.getDccSetupStatus(cleanId);
      set((s) => ({
        dccSetupLoading: false,
        dccSetupStatuses: { ...s.dccSetupStatuses, [cleanId]: status },
      }));
      return status;
    } catch (err) {
      set({ dccSetupLoading: false });
      get().showToast(err instanceof Error ? err.message : String(err));
      return null;
    }
  },

  configureDccHostApp: async (params) => {
    set({ dccSetupLoading: true });
    try {
      const previousCustom = (get().runtimeConfig?.customDccEndpoints || []).find(
        (ep) => ep.dcc_app.toLowerCase() === params.dcc.toLowerCase(),
      );
      const updated = await cuemeshClient.configureDccApp(params);
      set((s) => ({
        dccSetupLoading: false,
        dccSetupStatuses: { ...s.dccSetupStatuses, [updated.dccId]: updated },
      }));
      const trimmedUrl = (params.customEndpointUrl || '').trim();
      let gwSyncSuffix = '';
      if (trimmedUrl) {
        const reg = await registerGatewayDccEndpoint({
          dcc_app: params.dcc,
          endpoint_url: trimmedUrl,
          transport: params.transport,
          enabled: true,
        });
        if (reg?.registered_in_gateway) {
          gwSyncSuffix = '（已全局注册至 DCC-MCP 网关）';
        } else if (reg?.endpoint) {
          gwSyncSuffix = '（直连探活成功，等待网关接管）';
        }
      } else if (previousCustom?.endpoint_url) {
        await deregisterGatewayDccEndpoint({
          dccApp: params.dcc,
          endpointUrl: previousCustom.endpoint_url,
          instanceId: previousCustom.id,
        });
      }
      await get().refreshRuntimeConfig();
      await get().refreshLiveDccsAndFiles();
      get().showToast(`已保存 ${updated.displayName} 本机路径与接入配置${gwSyncSuffix}`);
    } catch (err) {
      set({ dccSetupLoading: false });
      get().showToast(err instanceof Error ? err.message : String(err));
    }
  },

  runOfficialDccAdapterInstall: async (params) => {
    set({ dccSetupInstalling: true });
    try {
      const res = await cuemeshClient.installDccAdapter(params);
      set({ dccSetupInstalling: false, dccSetupLastResult: res });
      await get().refreshDccSetupStatus(params.dcc);
      await get().refreshLiveDccsAndFiles();
      get().showToast(
        res.ok
          ? params.execute
            ? `官方适配器安装完成：${res.adapterName || params.dcc}`
            : `已生成官方安装计划：${res.command}`
          : res.error || '适配器安装未完成',
      );
      return res;
    } catch (err) {
      set({ dccSetupInstalling: false });
      get().showToast(err instanceof Error ? err.message : String(err));
      return null;
    }
  },

  setReplyLanguage: async (replyLanguage) => {
    try {
      const runtimeConfig = await cuemeshClient.updateRuntimeConfig({ replyLanguage });
      set({ runtimeConfig });
      const labels: Record<ReplyLanguageMode, string> = {
        'zh-CN': '简体中文 (zh-CN)',
        'en-US': 'English (en-US)',
        'ja-JP': '日本語 (ja-JP)',
        auto: '自动跟随提问语言 (Auto)',
      };
      get().showToast(`已更新全局智能体回复语言：${labels[replyLanguage]}`);
    } catch (err) {
      get().showToast(err instanceof Error ? err.message : String(err));
    }
  },

  refreshAutomations: async () => {
    const agentId = get().activeAgentId || get().leadAgentId || 'voxy-lead';
    const automations = await cuemeshClient.listAutomations(agentId).catch(() => []);
    set({ automations });
  },

  saveAutomationJob: async (params) => {
    try {
      const targetAgent = params.agentId || get().activeAgentId || get().leadAgentId || 'voxy-lead';
      const automations = await cuemeshClient.saveAutomation({ ...params, agentId: targetAgent });
      set({ automations });
      get().showToast(`✓ 已保存定时任务：${params.name}`);
      return true;
    } catch (err) {
      get().showToast(err instanceof Error ? err.message : String(err));
      return false;
    }
  },

  toggleAutomationJob: async (id, enabled) => {
    try {
      const existing = get().automations.find((j) => j.id === id);
      const automations = await cuemeshClient.toggleAutomation(id, enabled, existing);
      set({ automations });
    } catch (err) {
      get().showToast(err instanceof Error ? err.message : String(err));
    }
  },

  runAutomationJobNow: async (id) => {
    try {
      const existing = get().automations.find((j) => j.id === id);
      if (!existing?.agentId) return get().showToast(i18n.t('executionPolicy.status.unverified'));
      const agentId = existing.agentId;
      const { triggered, automations } = await withBoundedPersonalPolicy(agentId, () => {
        if (get().automations.find(job => job.id === id) !== existing || existing.agentId !== agentId) {
          throw new Error(i18n.t('executionPolicy.status.stale'));
        }
        return cuemeshClient.runAutomationNow(id, agentId);
      });
      set({ automations });
      get().showToast(`▶ 已触发定时任务运行 (${triggered.sessionId.slice(0, 10)})`);
      await get().bootstrapEcosystem();
      if (triggered.sessionId) {
        await get().selectThread(triggered.sessionId);
      }
    } catch (err) {
      get().showToast(err instanceof Error ? err.message : String(err));
    }
  },

  deleteAutomationJob: async (id) => {
    try {
      const existing = get().automations.find((j) => j.id === id);
      const agentId = existing?.agentId || get().activeAgentId || get().leadAgentId || 'voxy-lead';
      const automations = await cuemeshClient.deleteAutomation(id, agentId);
      set({ automations });
      get().showToast('已删除定时任务');
    } catch (err) {
      get().showToast(err instanceof Error ? err.message : String(err));
    }
  },

  setTopBannerCustomText: (topBannerCustomText) => {
    savePrefs({ topBannerCustomText });
    set({ topBannerCustomText });
  },

  setTopBannerVisible: (topBannerVisible) => {
    savePrefs({ topBannerVisible });
    set({ topBannerVisible });
  },

  addCustomQuickPrompt: (label, prompt) => {
    const trimmedLabel = label.trim();
    const trimmedPrompt = prompt.trim();
    if (!trimmedLabel || !trimmedPrompt) return;
    const next: QuickPromptPhrase[] = [
      ...get().customQuickPrompts,
      { id: `qp_${Date.now().toString(36)}`, label: trimmedLabel, prompt: trimmedPrompt },
    ];
    savePrefs({ customQuickPrompts: next });
    set({ customQuickPrompts: next });
  },

  removeCustomQuickPrompt: (id) => {
    const next = get().customQuickPrompts.filter((p) => p.id !== id);
    savePrefs({ customQuickPrompts: next });
    set({ customQuickPrompts: next });
  },

  setPluginsCategoryFilter: (pluginsCategoryFilter) => set({ pluginsCategoryFilter }),
  setCustomizeSection: (customizeSection) => set({ customizeSection, activePluginDetailId: null }),
  refreshNeedsYouCount: async () => {
    try {
      const inbox = await getNeedsYouInbox(30);
      set({ needsYouCount: typeof inbox?.total === 'number' ? inbox.total : 0 });
    } catch {
      // Ignore offline or older CueMesh servers without /api/v1/inbox/needs-you
    }
  },
  refreshRuntimeConfig: async () => {
    try {
      const runtimeConfig = await cuemeshClient.getRuntimeConfig();
      const displayName = buddyName(runtimeConfig.agentName);
      if (typeof document !== 'undefined') {
        document.title = buddyWindowTitle(displayName);
      }
      set((s) => ({
        runtimeConfig,
        threads: s.threads.map((th) =>
          th.id === 'personal_voxy-lead' ? { ...th, title: displayName } : th,
        ),
      }));
    } catch {
      // Ignore offline bridge
    }
  },
  saveRuntimeConfig: async (patch) => {
    try {
      const prevName = get().runtimeConfig?.agentName;
      const runtimeConfig = await cuemeshClient.updateRuntimeConfig(patch);
      const displayName = buddyName(runtimeConfig.agentName);
      if (typeof document !== 'undefined') {
        document.title = buddyWindowTitle(displayName);
      }
      set((s) => ({
        runtimeConfig,
        cuemeshAgents: s.cuemeshAgents.map((ag) =>
          ag.id === 'voxy-lead' ? { ...ag, name: displayName } : ag,
        ),
        threads: s.threads.map((th) =>
          th.id === 'personal_voxy-lead' ? { ...th, title: displayName } : th,
        ),
      }));
      if (patch.agentName && patch.agentName.trim() && patch.agentName.trim() !== prevName) {
        void emitBuddyEvent({ type: 'agent_renamed', message: displayName });
        await Promise.all([
          get().refreshPersonalMemory(),
          get().loadFeed(true),
        ]);
        get().showToast(`已将智能体全局名称更新为「${displayName}」，并同步至 IDENTITY.md 与全部界面`);
        return;
      }
      await get().refreshLiveDccsAndFiles();
      get().showToast('已更新 DCC-MCP 网关与独立 MCP 配置并热重载 CueMesh');
    } catch (err) {
      get().showToast(err instanceof Error ? err.message : String(err));
    }
  },

  syncPersonalTimeline: async () => {
    const connection = cuemeshClient.getConnectionRevision();
    // Reuse the visible chat refresh without making the timeline wait for a profile request.
    void refreshChatModel();
    try {
      const [tl, lanesRes, runRecords] = await Promise.all([
        cuemeshClient.getPersonalTimeline('voxy-lead', { limit: 60 }),
        cuemeshClient
          .listPersonalLanes('voxy-lead')
          .catch(() => ({ active: [] })),
        cuemeshClient.listRuns().catch(() => null),
      ]);

      if (connection !== cuemeshClient.getConnectionRevision()) return;
      if (tl.session?.agent_id && tl.session.agent_id !== 'voxy-lead') return;
      const verified = tl.session?.id === 'personal_voxy-lead' && tl.session.agent_id === 'voxy-lead';
      if (verified && !(await validSessionIndex([tl.session], cuemeshClient, connection))) return;
      if (connection !== cuemeshClient.getConnectionRevision()) return;
      const stateSnap = get();
      const prevLaneKey = stateSnap.activeLanes.map((l) => `${l.run_id}:${l.status}`).join('|');
      const active = stateSnap.threads.find(t => t.id === 'personal_voxy-lead');
      if (!active || (active.personalPlaceholder && (!verified || active.agentId !== tl.session?.agent_id)) ||
          (tl.session?.id && tl.session.id !== active.cuemeshSessionId) ||
          !Number.isSafeInteger(tl.event_cursor) || tl.event_cursor < active.eventCursor) return;
      const currentLanes = lanesRes.active.filter(lane => !isSuppressed(lane.run_id) &&
        ['running', 'queued', 'retry_wait'].includes(lane.status));
      const nextLaneKey = currentLanes.map((l) => `${l.run_id}:${l.status}`).join('|');
      if (prevLaneKey !== nextLaneKey) {
        set({ activeLanes: currentLanes });
      }
      const activeLaneRunIds = new Set(currentLanes.map(lane => lane.run_id));
      const latestRawLast = tl.messages[tl.messages.length - 1];
      const existingTurns = active?.turns ?? [];
      // Local notices do not change the last persisted message.
      let last = existingTurns.length - 1;
      while (last >= 0 && ownedPanelFailure(existingTurns[last], active)) last--;
      const existingLast = existingTurns[last];

      const authoritativeByRun = new Map<string, CueMeshRunRecord>();
      if (Array.isArray(runRecords)) {
        for (const run of runRecords) {
          if (run && typeof run.id === 'string' && run.id.trim() && run.session_id === 'personal_voxy-lead') {
            authoritativeByRun.set(run.id, run);
          }
        }
      }
      const hasStaleReceipt = existingTurns.some((turn) => {
        if (turn.streaming || !turn.runId) return false;
        const auth = authoritativeByRun.get(turn.runId);
        if (!auth) return false;
        if (auth.status === 'completed') return turn.errorText !== undefined || turn.failedAtMs !== undefined || Boolean(turn.interrupted);
        if (auth.status === 'cancelled') return !turn.interrupted || turn.errorText !== undefined;
        if (auth.status === 'failed') {
          const authError = auth.error ? storedTurnFailure(auth.error) : (turn.errorText ? storedTurnFailure(turn.errorText) : 'Failed');
          const authMs = parseTerminalTimestampMs(auth.completed_at);
          return turn.errorText !== authError || (authMs !== undefined && turn.failedAtMs !== authMs) || Boolean(turn.interrupted);
        }
        return false;
      });
      // Fast no-op bailout: if no active parallel lanes changed and message count, event cursor,
      // last message content, and memory gauge are unchanged, skip state mutation completely so
      // historical DOM nodes (especially <video> elements) NEVER re-render!
      if (
        !active.personalPlaceholder &&
        !hasStaleReceipt &&
        prevLaneKey === nextLaneKey &&
        activeLaneRunIds.size === 0 &&
        !active.running &&
        !existingTurns.some(turn => (panelSendFailure(turn) && !ownedPanelFailure(turn, active)) ||
          hasReadError(turn) || turn.imageRefs.length || turn.fileRefs.length ||
          turn.referenceImageIds?.length || turn.userPictures?.length || turn.replyPictures?.length) &&
        !tl.messages.some(message => message.images?.length || message.blocks?.length || message.context?.attrs?.desktop_file_refs ||
          message.context?.attrs?.desktop_image_ids || message.context?.attrs?.reference_image_id) &&
        tl.total_messages === stateSnap.personalTotalMessages &&
        tl.event_cursor <= active.eventCursor &&
        tl.episodes.length === stateSnap.personalEpisodes.length &&
        tl.memory_gauge?.lines === stateSnap.personalMemoryGauge?.lines &&
        (!latestRawLast ||
          (existingLast &&
            existingLast.seq === latestRawLast.seq &&
            (latestRawLast.role === 'user' ? existingLast.userText === latestRawLast.content :
              existingLast.replySource?.assistantMessageId === latestRawLast.id &&
              existingLast.replyMarkdown === latestRawLast.content)))
      ) {
        return;
      }

      const persistedTurns = parsePersistedMessagesToTurns(tl.messages, 'voxy-lead');
      const latestTurns = applyRunReceiptsToTurns(
        retainTimelinePrefix(existingTurns, persistedTurns, tl.earliest_seq),
        runRecords,
        'personal_voxy-lead',
      );
      for (const turn of latestTurns) {
        if (turn.runId && authoritativeByRun.get(turn.runId)?.status === 'completed') {
          clearCachedRunFailure(turn.runId, 'personal_voxy-lead');
        }
      }
      // The run POST can precede persistence of its prompt. A poll during
      // cancellation must not discard the only row we can reattach to.
      const persistedRunIds = new Set(latestTurns.map(turn => turn.runId));
      for (const turn of existingTurns) {
        if (turn.runId && !persistedRunIds.has(turn.runId) &&
            (pendingStops.has(turn.runId) || activeLaneRunIds.has(turn.runId))) {
          latestTurns.push(turn);
          persistedRunIds.add(turn.runId);
        }
      }
      const remoteInFlightRunIds: string[] = [];
      let refreshApprovals = false;

      set((s) => ({
        ...(s.personalEarliestSeq != null && tl.earliest_seq != null && s.personalEarliestSeq < tl.earliest_seq
          ? {} : { personalHasMore: tl.has_more, personalEarliestSeq: tl.earliest_seq }),
        personalTotalMessages: tl.total_messages,
        personalEpisodes: Array.isArray(tl.episodes) ? tl.episodes : [],
        personalMemoryGauge: tl.memory_gauge,
        threads: s.threads.map((th) => {
          if (th.id !== 'personal_voxy-lead') return th;
          const byId = new Map(th.turns.map((tr) => [tr.id, tr]));
          const byRun = new Map(
            th.turns.filter((tr) => tr.runId).map((tr) => [tr.runId!, tr]),
          );
          const mergedTurns = latestTurns.map((lt) => {
            const isLaneActive = Boolean(lt.runId && activeLaneRunIds.has(lt.runId));
            const isLocallyWatched = Boolean(lt.runId && activeRunControllers.has(lt.runId));

            if (lt.runId && isLaneActive && !isLocallyWatched) {
              remoteInFlightRunIds.push(lt.runId);
              if (byRun.get(lt.runId)?.streaming === false) refreshApprovals = true;
            }

            // If a run is currently watched via live SSE (either local or remote), keep its live streaming state!
            if (lt.runId && isLocallyWatched) {
              const liveExisting = byRun.get(lt.runId);
              if (liveExisting && liveExisting.streaming) {
                return updateLiveHistory(liveExisting, lt);
              }
            }

            const exactPrev = byId.get(lt.id);
            if (
              exactPrev && sameTimelineOwner(exactPrev, lt) &&
              !hasReadError(exactPrev) &&
              !exactPrev.streaming &&
              !isLaneActive &&
              exactPrev.seq === lt.seq && sameTimelinePrompt(exactPrev, lt) &&
              exactPrev.replySource?.assistantMessageId === lt.replySource?.assistantMessageId &&
              exactPrev.errorText === lt.errorText &&
              exactPrev.runStatus === lt.runStatus &&
              exactPrev.failedAtMs === lt.failedAtMs &&
              exactPrev.interrupted === lt.interrupted &&
              !exactPrev.fileRefs.length && !lt.fileRefs.length && !exactPrev.imageRefs.length &&
              exactPrev.userText === lt.userText &&
              exactPrev.replyMarkdown === lt.replyMarkdown &&
              exactPrev.referenceImageIds?.join() === lt.referenceImageIds?.join() &&
              !exactPrev.replyPictures?.length && !lt.replyPictures?.length &&
              !exactPrev.userPictures?.length && !lt.userPictures?.length
            ) {
              // Preserve exact object reference so memoized TurnItem skips re-rendering!
              return exactPrev;
            }
            const existing = lt.runId ? byRun.get(lt.runId) : exactPrev;
            if (!existing || !sameTimelineOwner(existing, lt) || !sameTimelinePrompt(existing, lt)) {
              return isLaneActive ? { ...lt, streaming: true } : lt;
            }
            if (existing.replySource?.supersededMessageId &&
                existing.replySource.supersededMessageId === lt.replySource?.assistantMessageId) {
              return { ...existing, streaming: isLaneActive };
            }
            const authoritative = lt.runId ? authoritativeByRun.get(lt.runId) : undefined;
            const authoritativeCompleted = authoritative?.status === 'completed';
            const authoritativeFailed = authoritative?.status === 'failed';
            const authoritativeCancelled = authoritative?.status === 'cancelled';
            const recovered = authoritativeCompleted || (hasReadError(existing) && (isLaneActive || hasPersistedReply(lt)));
            const resolvedInterrupted = authoritativeCompleted || authoritativeFailed
              ? false
              : authoritativeCancelled
                ? true
                : !isLaneActive && !recovered && existing.interrupted;
            const resolvedErrorText = isLaneActive || recovered || authoritativeCancelled
              ? undefined
              : authoritativeFailed
                ? lt.errorText
                : lt.errorText ?? existing.errorText;
            const resolvedRunStatus: ChatTurn['runStatus'] = isLaneActive || recovered
              ? undefined
              : authoritativeFailed ? 'failed'
                : authoritativeCancelled ? 'cancelled'
                  : authoritativeCompleted ? 'completed'
                    : existing.runStatus;
            const resolvedFailedAtMs = isLaneActive || recovered
              ? undefined
              : authoritativeFailed || authoritativeCancelled
                ? lt.failedAtMs
                : lt.failedAtMs ?? existing.failedAtMs;
            return {
              ...lt,
              [readError]: hasReadError(existing) && !recovered,
              id: existing.id,
              ...timelineInputs(existing, lt),
              ...timelineReply(existing, lt),
              interrupted: resolvedInterrupted,
              errorText: resolvedErrorText,
              runStatus: resolvedRunStatus,
              failedAtMs: resolvedFailedAtMs,
              runReviewResolved:
                isLaneActive ||
                recovered ||
                authoritativeCancelled ||
                (lt.errorText !== undefined && lt.errorText !== existing.errorText)
                  ? undefined
                  : existing.runReviewResolved,
              dccRun: existing.dccRun,
              streaming: isLaneActive,
              thoughtDurationSec:
                lt.thoughtDurationSec !== '0.0'
                  ? lt.thoughtDurationSec
                  : existing.thoughtDurationSec,
              steps: lt.steps.length > 0 ? lt.steps : existing.steps,
              agentRequestId: lt.agentRequestId ?? (lt.runId === existing.runId ? existing.agentRequestId : undefined),
              modelUsed: lt.modelUsed || existing.modelUsed,
              effortUsed: lt.effortUsed || existing.effortUsed,
            };
          });

          // Preserve local order: an older rejection must not become the
          // latest turn over a newer prompt that is still awaiting a receipt.
          const pendingOptimistic = th.turns.filter(
            (tr) => (tr.streaming && (!tr.runId || !persistedRunIds.has(tr.runId))) ||
              (!tr.runId && (ownedPanelFailure(tr, th) ||
                (tr.errorText === 'needs_reconciliation' && !!tr.inputOwner && matchesInputOwner(tr.inputOwner, th))) &&
                !mergedTurns.some(row => row.id === tr.id)),
          );
          const allTurns = mergeFreshDividers(
            'personal_voxy-lead',
            [...mergedTurns, ...pendingOptimistic],
          );
          return {
            ...updateThreadTurns(th, allTurns),
            ...(th.personalPlaceholder && { personalPlaceholder: false }),
            historyLoaded: true,
            eventCursor: Math.max(th.eventCursor, tl.event_cursor),
            updatedAt: tl.session?.updated_at || th.updatedAt,
          };
        }),
      }));

      if (refreshApprovals) void get().refreshSessionApprovals('personal_voxy-lead');
      // Reattach each remotely initiated run without consuming events from other lanes.
      for (const remoteRunId of remoteInFlightRunIds) {
        if (activeRunControllers.has(remoteRunId) || isSuppressed(remoteRunId)) continue;
        const startedAtMs = performance.now();
        // A session cursor can include other lanes. Resume only from this run's
        // last applied record. On a cold restore replay into an empty buffer.
        const source = get().threads.find(thread => thread.id === 'personal_voxy-lead')
          ?.turns.find(turn => turn.runId === remoteRunId)?.replySource;
        let replay = source?.event ? undefined : '';
        void watchWorkbenchRun({
          sessionId: 'personal_voxy-lead',
          runId: remoteRunId,
          initialCursor: source?.event?.seq ?? -1,
          onEvents: (events, nextCursor, snapshots) => {
            const elapsedSec = ((performance.now() - startedAtMs) / 1000).toFixed(1);
            set((s) => ({
              pendingApprovalsBySession: applyApprovalEventsToMap(
                s.pendingApprovalsBySession,
                'personal_voxy-lead',
                events,
              ),
              threads: s.threads.map((t) =>
                t.id === 'personal_voxy-lead'
                  ? {
                      ...t,
                      eventCursor: Math.max(t.eventCursor, nextCursor),
                      turns: t.turns.map((tr) => {
                        if (tr.runId !== remoteRunId) return tr;
                        const next = applyLiveCueMeshEventsToTurn(
                          replay === undefined ? tr : { ...tr, replyMarkdown: replay }, events, elapsedSec, snapshots,
                        );
                        if (replay !== undefined) {
                          replay = next.replyMarkdown;
                          if (!next.replySource?.assistantMessageId && tr.replyMarkdown.startsWith(replay) &&
                              !events.some(event => event.event_type === 'prompt.reply.promote_to_thought')) {
                            next.replyMarkdown = tr.replyMarkdown;
                          } else replay = undefined;
                        }
                        return next;
                      }),
                    }
                  : t,
              ),
            }));
          },
        })
          .then((finalRun) => {
            if (!finalRun) return;
            const totalSec = ((performance.now() - startedAtMs) / 1000).toFixed(1);
            set((s) => ({
              pendingApprovalsBySession: clearApprovalsForRun(
                s.pendingApprovalsBySession,
                'personal_voxy-lead',
                remoteRunId,
              ),
              threads: s.threads.map((t) => {
                if (t.id !== 'personal_voxy-lead') return t;
                const updatedTurns = t.turns.map((tr) => {
                  if (tr.runId !== remoteRunId) return tr;
                  const resolvedReply = finalReply(finalRun, tr.replyMarkdown, tr.replySource);
                  const finishedSteps = settledSteps(tr.steps, finalRun.status);
                  const errorText =
                    tr.errorText ||
                    (finalRun.status === 'failed'
                      ? storedTurnFailure(finalRun.error)
                      : undefined);
                  const terminalAtMs =
                    finalRun.status === 'failed' || finalRun.status === 'cancelled'
                      ? parseTerminalTimestampMs(finalRun.completed_at) ?? Date.now()
                      : undefined;
                  persistRunTrace(remoteRunId, {
                    agentRequestId: tr.agentRequestId, sessionId: t.cuemeshSessionId,
                    thoughtDurationSec: totalSec,
                    steps: finishedSteps,
                    modelUsed: tr.modelUsed,
                    effortUsed: tr.effortUsed,
                    errorText,
                    failedAtMs: terminalAtMs,
                    runStatus: terminalRunStatus(finalRun.status),
                  });
                  return {
                    ...tr,
                    streaming: false,
                    replyMarkdown: resolvedReply,
                    errorText,
                    runStatus: terminalRunStatus(finalRun.status),
                    failedAtMs: terminalAtMs,
                    thoughtDurationSec: totalSec,
                    interrupted: finalRun.status === 'cancelled',
                    steps: finishedSteps,
                  };
                });
                const otherStreaming = updatedTurns.find((tr) => tr.streaming);
                return {
                  ...t,
                  running: Boolean(otherStreaming),
                  activeRunId: otherStreaming?.runId,
                  turns: updatedTurns,
                };
              }),
            }));
            void get().syncPersonalTimeline();
            const remoteTurn = get()
              .threads.find((t) => t.id === 'personal_voxy-lead')
              ?.turns.find((tr) => tr.runId === remoteRunId);
            const remotePlan = planPostRunRefresh({
              steps: remoteTurn?.steps ?? [],
              replyMarkdown: remoteTurn?.replyMarkdown ?? finalRun.output ?? '',
              isPersonalThread: true,
            });
            if (remotePlan.refreshLiveDccsAndFiles) {
              void get().refreshLiveDccsAndFiles();
            }
            if (remotePlan.refreshPersonalMemory) {
              void get().refreshPersonalMemory();
            }
            if (remotePlan.refreshAutomations) {
              void get().refreshAutomations();
            }
          })
          .catch(() => undefined);
      }
    } catch {
      // Ignore transient poll failure
    }
  },

  loadOlderPersonalTurns: async () => {
    const { personalHasMore, personalEarliestSeq, personalHistoryLoading } = get();
    const connection = cuemeshClient.getConnectionRevision();
    if (!personalHasMore || personalEarliestSeq === null || personalHistoryLoading) return;
    set({ personalHistoryLoading: true });
    try {
      const [older, runRecords] = await Promise.all([
        cuemeshClient.getPersonalTimeline('voxy-lead', {
          limit: 50,
          beforeSeq: personalEarliestSeq,
        }),
        cuemeshClient.listRuns().catch(() => null),
      ]);
      if (connection !== cuemeshClient.getConnectionRevision() ||
          get().personalEarliestSeq !== personalEarliestSeq ||
          (older.session?.id && older.session.id !== 'personal_voxy-lead')) return;
      const next = older.earliest_seq;
      if (next == null || next >= personalEarliestSeq || !older.messages.length) {
        set({ personalHasMore: false });
        return;
      }
      const olderTurns = applyRunReceiptsToTurns(
        parsePersistedMessagesToTurns(older.messages, 'voxy-lead'),
        runRecords,
        'personal_voxy-lead',
      );
      if (Array.isArray(runRecords)) {
        const completedRunIds = new Set(
          runRecords
            .filter((run) => run && typeof run.id === 'string' && run.id.trim() &&
              run.session_id === 'personal_voxy-lead' && run.status === 'completed')
            .map((run) => run.id),
        );
        for (const turn of olderTurns) {
          if (turn.runId && completedRunIds.has(turn.runId)) {
            clearCachedRunFailure(turn.runId, 'personal_voxy-lead');
          }
        }
      }
      set((s) => ({
        personalHasMore: older.has_more,
        personalEarliestSeq: next,
        threads: s.threads.map((th) => th.id === 'personal_voxy-lead'
          ? { ...th, turns: mergeTimelinePages(olderTurns, th.turns) } : th),
      }));
    } catch (err) {
      get().showToast(err instanceof Error ? err.message : String(err));
    } finally {
      set({ personalHistoryLoading: false });
    }
  },

  refreshPersonalMemory: async () => {
    const [mem, ext] = await Promise.all([
      cuemeshClient.getPersonalMemory('voxy-lead').catch(() => null),
      cuemeshClient.listExternalAgentMemories().catch(() => []),
    ]);
    if (mem) {
      set({
        personalMemory: mem,
        personalMemoryGauge: mem.gauge,
        personalEpisodes: Array.isArray(mem.episodes) ? mem.episodes : [],
        externalMemories: ext,
      });
    } else {
      set({ externalMemories: ext });
    }
  },

  compactNowPersonalTimeline: async () => {
    try {
      const res = await cuemeshClient.compactPersonalTimeline('voxy-lead', 6);
      set({ personalEpisodes: Array.isArray(res.episodes) ? res.episodes : [] });
      await get().refreshPersonalMemory();
      get().showToast(`已归档压缩历史上下文（新增 ${res.compacted} 条消息至分集摘要）`);
    } catch (err) {
      get().showToast(err instanceof Error ? err.message : String(err));
    }
  },

  importExternalMemory: async (item) => {
    try {
      const res = await cuemeshClient.importExternalMemoryToPersonal(item);
      await get().refreshPersonalMemory();
      get().showToast(`已同步 ${item.provider.toUpperCase()} 记忆至 ${res.topicPath}`);
    } catch (err) {
      get().showToast(err instanceof Error ? err.message : String(err));
    }
  },

  loadFeed: async (force = false) => {
    if (get().feedLoading) return;
    const revision = cuemeshClient.getFeedRevision();
    set({ feedLoading: true, feedFreshCount: 0 });
    try {
      const prevItems = get().feedItems;
      const prevFetchedAt = get().feedFetchedAt;
      const prefsBefore = get().feedPreferences;
      const resp = await readFeed(revision, () => invokeNativeGetFeed(force), () => cuemeshClient.getFeed(force));
      if (!resp || revision !== cuemeshClient.getFeedRevision()) return;
      const normalizedPrefs =
        get().feedPreferences === prefsBefore
          ? normalizeFeedPreferences(prefsBefore, resp.preferences)
          : get().feedPreferences;
      const merged = mergeFeedItemsWithCache(prevItems, resp.items ?? [], normalizedPrefs);
      if (!resp.ok) {
        set({
          feedItems: merged.items,
          feedPreferences: normalizedPrefs,
          feedFetchedAt: prevFetchedAt || resp.fetchedAt || null,
          feedFromCache: merged.items.length > 0,
          feedFreshCount: 0,
          feedError: resp.error || 'Feed unavailable',
          feedUnavailable: Boolean(resp.unavailable),
          feedLoading: false,
        });
        if (force) {
          get().showToast(
            resp.unavailable
              ? i18n.t(
                  resp.error === 'feed_sources_disabled' ? 'feed.sourcesDisabled' : 'feed.unavailableToast',
                  'Curated live feed requires the native desktop app or a supported HTTP feed endpoint.',
                )
              : i18n.t(
                  'feed.refreshFailedToast',
                  'Feed refresh failed. Existing cache has been preserved.',
                ),
          );
        }
        return;
      }
      const fetchedAt = resp.fetchedAt;
      cuemeshClient.writeLocalFeedCache({
        fetchedAt,
        preferences: normalizedPrefs,
        items: merged.items,
      });
      set({
        feedItems: merged.items,
        feedPreferences: normalizedPrefs,
        feedFetchedAt: fetchedAt,
        feedFromCache: Boolean(resp.fromCache),
        feedInheritedFromLegacy: Boolean(resp.inheritedFromLegacy),
        feedFreshCount: resp.fromCache ? 0 : resp.freshCount ?? merged.freshCount,
        feedError: null,
        feedUnavailable: false,
        feedLoading: false,
      });
      if (force && !resp.fromCache) {
        const added = resp.freshCount ?? merged.freshCount;
        get().showToast(
          added > 0
            ? `已实时拉取 ${added} 条新动态（共缓存 ${merged.items.length} 条）`
            : `已完成实时检查，保留已缓存的 ${merged.items.length} 条历史动态`,
        );
      }
    } catch (err) {
      if (revision !== cuemeshClient.getFeedRevision()) return;
      set({
        feedLoading: false,
        feedFromCache: get().feedItems.length > 0,
        feedError: err instanceof Error ? err.message : String(err),
        feedUnavailable: false,
      });
      if (force) get().showToast(i18n.t('feed.refreshFailedToast'));
    }
  },

  refreshFeedWithPrompt: async (prompt, topics) => {
    if (get().feedLoading) return;
    const revision = cuemeshClient.getFeedRevision();
    set({ feedLoading: true, feedFreshCount: 0 });
    try {
      const patch: Partial<FeedPreferences> = {
        prompt,
        ...(topics ? { topics } : {}),
      };
      const prevItems = get().feedItems;
      const prevFetchedAt = get().feedFetchedAt;
      const prefsBefore = get().feedPreferences;
      const resp = await readFeed(revision, () => invokeNativeRefreshFeed(patch), () => cuemeshClient.refreshFeed(patch));
      if (!resp || revision !== cuemeshClient.getFeedRevision()) return;
      const normalizedPrefs =
        get().feedPreferences === prefsBefore
          ? normalizeFeedPreferences({ ...prefsBefore, ...patch }, resp.preferences)
          : get().feedPreferences;
      const merged = mergeFeedItemsWithCache(prevItems, resp.items ?? [], normalizedPrefs);
      if (!resp.ok) {
        set({
          feedItems: merged.items,
          feedPreferences: normalizedPrefs,
          feedFetchedAt: prevFetchedAt || resp.fetchedAt || null,
          feedFromCache: merged.items.length > 0,
          feedFreshCount: 0,
          feedError: resp.error || 'Feed refresh failed',
          feedUnavailable: Boolean(resp.unavailable),
          feedLoading: false,
        });
        get().showToast(
          resp.unavailable
            ? i18n.t(
                resp.error === 'feed_sources_disabled' ? 'feed.sourcesDisabled' : 'feed.unavailableToast',
                'Curated live feed requires the native desktop app or a supported HTTP feed endpoint.',
              )
            : i18n.t(
                'feed.refreshFailedToast',
                'Feed refresh failed. Existing cache has been preserved.',
              ),
        );
        return;
      }
      const fetchedAt = resp.fetchedAt;
      cuemeshClient.writeLocalFeedCache({
        fetchedAt,
        preferences: normalizedPrefs,
        items: merged.items,
      });
      set({
        feedItems: merged.items,
        feedPreferences: normalizedPrefs,
        feedFetchedAt: fetchedAt,
        feedFromCache: Boolean(resp.fromCache),
        feedFreshCount: resp.fromCache ? 0 : resp.freshCount ?? merged.freshCount,
        feedError: null,
        feedUnavailable: false,
        feedLoading: false,
      });
      if (!resp.fromCache) {
        get().showToast(
          `已按最新提示词实时刷新（新增 ${resp.freshCount ?? merged.freshCount} 条 · 共 ${merged.items.length} 条）`,
        );
      }
    } catch (err) {
      if (revision !== cuemeshClient.getFeedRevision()) return;
      set({
        feedLoading: false,
        feedFromCache: get().feedItems.length > 0,
        feedError: err instanceof Error ? err.message : String(err),
        feedUnavailable: false,
      });
      get().showToast(i18n.t('feed.refreshFailedToast'));
    }
  },

  setFeedLayout: async (layout) => {
    const revision = cuemeshClient.getFeedRevision();
    const optimistic = normalizeFeedPreferences(get().feedPreferences, { layout });
    set({ feedPreferences: optimistic });
    try {
      const patch = { layout, refresh: false };
      const resp = await readFeed(revision, () => invokeNativeUpdateFeedPreferences(patch),
        () => cuemeshClient.updateFeedPreferences(patch));
      if (!resp || revision !== cuemeshClient.getFeedRevision()) return;
      const nextPrefs =
        get().feedPreferences === optimistic
          ? normalizeFeedPreferences(optimistic, resp.preferences)
          : get().feedPreferences;
      const cachedFetchedAt = get().feedFetchedAt;
      if (resp.ok && cachedFetchedAt) {
        cuemeshClient.writeLocalFeedCache({
          fetchedAt: cachedFetchedAt,
          preferences: nextPrefs,
          items: get().feedItems,
        });
      }
      set({ feedPreferences: nextPrefs });
    } catch {
      // Keep optimistic layout
    }
  },

  saveFeedTopicTags: async (topicTags, options) => {
    const shouldRefresh = Boolean(options?.refresh);
    if (shouldRefresh && get().feedLoading) return;
    const revision = cuemeshClient.getFeedRevision();
    const prevFetchedAt = get().feedFetchedAt;
    const optimisticPrefs = normalizeFeedPreferences(get().feedPreferences, {
      topicTags,
      topics: topicTags.filter((t) => t.enabled).map((t) => t.id),
    });
    const retagged = mergeFeedItemsWithCache(get().feedItems, [], optimisticPrefs);
    set({
      feedPreferences: optimisticPrefs,
      feedItems: retagged.items,
      ...(shouldRefresh ? { feedLoading: true, feedFreshCount: 0 } : {}),
    });
    try {
      const patch = {
        topicTags: optimisticPrefs.topicTags,
        topics: optimisticPrefs.topics,
        refresh: shouldRefresh,
      };
      const resp = await readFeed(revision, () => invokeNativeUpdateFeedPreferences(patch),
        () => cuemeshClient.updateFeedPreferences(patch));
      if (!resp || revision !== cuemeshClient.getFeedRevision()) return;
      const nextPrefs =
        get().feedPreferences === optimisticPrefs
          ? normalizeFeedPreferences(optimisticPrefs, resp.preferences)
          : get().feedPreferences;
      const merged = mergeFeedItemsWithCache(get().feedItems, resp.items ?? [], nextPrefs);
      if (!resp.ok) {
        set({
          feedPreferences: nextPrefs,
          feedItems: merged.items,
          feedFetchedAt: prevFetchedAt || resp.fetchedAt || null,
          feedFromCache: merged.items.length > 0,
          feedError: shouldRefresh ? resp.error || 'Feed refresh failed' : get().feedError,
          feedUnavailable: shouldRefresh ? Boolean(resp.unavailable) : get().feedUnavailable,
          feedLoading: shouldRefresh ? false : get().feedLoading,
        });
        get().showToast(
          shouldRefresh
            ? resp.unavailable
              ? i18n.t(
                  resp.error === 'feed_sources_disabled' ? 'feed.sourcesDisabled' : 'feed.unavailableToast',
                  'Curated live feed requires the native desktop app or a supported HTTP feed endpoint.',
                )
              : i18n.t(
                  'feed.refreshFailedToast',
                  'Feed refresh failed. Existing cache has been preserved.',
                )
            : '已保存自定义动态标签',
        );
        return;
      }
      const fetchedAt = shouldRefresh ? resp.fetchedAt : get().feedFetchedAt;
      if (fetchedAt) {
        cuemeshClient.writeLocalFeedCache({
          fetchedAt,
          preferences: nextPrefs,
          items: merged.items,
        });
      }
      set({
        feedPreferences: nextPrefs,
        feedItems: merged.items,
        feedFetchedAt: fetchedAt || null,
        feedFromCache: shouldRefresh ? Boolean(resp.fromCache) : get().feedFromCache,
        feedFreshCount: resp.fromCache ? 0 : resp.freshCount ?? merged.freshCount,
        feedError: shouldRefresh ? null : get().feedError,
        feedUnavailable: shouldRefresh ? false : get().feedUnavailable,
        feedLoading: shouldRefresh ? false : get().feedLoading,
      });
      get().showToast(
        shouldRefresh && !resp.fromCache
          ? `已更新动态标签并实时拉取（新增 ${resp.freshCount ?? merged.freshCount} 条）`
          : '已保存自定义动态标签',
      );
    } catch (err) {
      if (revision !== cuemeshClient.getFeedRevision()) return;
      set({
        feedLoading: shouldRefresh ? false : get().feedLoading,
        feedError: shouldRefresh ? (err instanceof Error ? err.message : String(err)) : get().feedError,
      });
      get().showToast(i18n.t('feed.refreshFailedToast'));
    }
  },

  resetFeedTopicTags: async () => {
    const defaults = DEFAULT_FEED_TOPIC_TAGS.map((t) => ({
      ...t,
      keywords: [...t.keywords],
    }));
    await get().saveFeedTopicTags(defaults, { refresh: false });
  },

  updateFeedSubscriptions: async (patch) => {
    const revision = cuemeshClient.getFeedRevision();
    const currentSubs = get().feedPreferences.subscriptions;
    const optimisticPrefs = normalizeFeedPreferences(get().feedPreferences, {
      subscriptions: {
        enabled: currentSubs?.enabled ?? false,
        channelIds: currentSubs?.channelIds ?? [],
        topicIds: currentSubs?.topicIds ?? [],
        autoPushOnRefresh: currentSubs?.autoPushOnRefresh ?? false,
        maxItemsPerPush: currentSubs?.maxItemsPerPush ?? 5,
        scheduleExpr: currentSubs?.scheduleExpr ?? '0 9 * * 1-5',
        lastDispatchedAt: currentSubs?.lastDispatchedAt ?? null,
        ...patch,
      },
    });
    set({ feedPreferences: optimisticPrefs });
    try {
      const update = { subscriptions: optimisticPrefs.subscriptions, refresh: false };
      const resp = await readFeed(revision, () => invokeNativeUpdateFeedPreferences(update),
        () => cuemeshClient.updateFeedPreferences(update));
      if (!resp || revision !== cuemeshClient.getFeedRevision()) return;
      const nextPrefs = normalizeFeedPreferences(optimisticPrefs, resp.preferences);
      cuemeshClient.writeLocalFeedCache({
        fetchedAt: get().feedFetchedAt || '',
        preferences: nextPrefs,
        items: get().feedItems,
      });
      set({ feedPreferences: nextPrefs });
    } catch {
      // Keep optimistic local preference
    }
  },

  dispatchFeedToChannels: async (options) => {
    set({ feedDispatching: true });
    try {
      const nativeReport = await invokeNativeDispatchFeedToChannels(options);
      if (nativeReport) {
        set((s) => ({
          feedDispatching: false,
          feedLastDispatchReport: nativeReport,
          feedPreferences: normalizeFeedPreferences(s.feedPreferences, {
            subscriptions: {
              ...(s.feedPreferences.subscriptions ?? {
                enabled: true,
                channelIds: [],
                topicIds: [],
                autoPushOnRefresh: false,
                maxItemsPerPush: 5,
                scheduleExpr: '0 9 * * 1-5',
              }),
              lastDispatchedAt: nativeReport.dispatchedAt,
            },
          }),
        }));
        const okCount = nativeReport.results.filter((r) => r.delivered).length;
        get().showToast(
          okCount > 0
            ? `已通过共享渠道推送 ${nativeReport.itemCount} 条动态至 ${okCount}/${nativeReport.results.length} 个通道`
            : `动态推送未送达（${nativeReport.results[0]?.error || '请检查通道 Webhook / 连接状态'}）`,
        );
        void get().refreshBotBindings();
        return nativeReport;
      }

      // Non-Tauri browser fallback reusing CueMesh `/api/v1/channels/{id}/messages`
      const targetIds =
        options?.channelIds && options.channelIds.length > 0
          ? options.channelIds
          : get().feedPreferences.subscriptions?.channelIds ?? [];
      const selectedBindings = get().botBindings.filter((b) => targetIds.includes(b.id));
      if (selectedBindings.length === 0) {
        throw new Error('请先勾选至少一个已绑定的通道（企微 / 微信 / 飞书 / 钉钉）');
      }
      const report = await cuemeshClient.dispatchFeedDigestViaCueMeshChannels(
        get().feedItems,
        selectedBindings,
        options?.limit ?? get().feedPreferences.subscriptions?.maxItemsPerPush ?? 5,
      );
      set({ feedDispatching: false, feedLastDispatchReport: report });
      const okCount = report.results.filter((r) => r.delivered).length;
      get().showToast(
        okCount > 0
          ? `已推送 ${report.itemCount} 条动态至 ${okCount}/${report.results.length} 个通道`
          : `动态推送未送达（${report.results[0]?.error || '请检查通道配置'}）`,
      );
      return report;
    } catch (err) {
      set({ feedDispatching: false });
      get().showToast(err instanceof Error ? err.message : String(err));
      return null;
    }
  },

  toggleLikeFeedItem: async (item) => {
    const revision = cuemeshClient.getFeedRevision();
    const nextLiked = !item.liked;
    set((s) => ({
      feedItems: s.feedItems.map((it) => (it.id === item.id ? { ...it, liked: nextLiked } : it)),
    }));
    try {
      const nativeRes = cuemeshClient.hasLocalFeedOwner() ? await invokeNativeToggleFeedLike(item.id) : null;
      if (revision !== cuemeshClient.getFeedRevision()) return;
      const res = nativeRes ?? (await cuemeshClient.toggleFeedLike(item.id, item));
      if (!res.ok || revision !== cuemeshClient.getFeedRevision()) return;
      set((s) => ({
        feedPreferences: normalizeFeedPreferences(s.feedPreferences, { likedIds: res.likedIds }),
      }));
      if (nextLiked) {
        const snippet = `${item.title}${item.linkUrl ? ` (${item.linkUrl})` : ''}`.slice(0, 240);
        void cuemeshClient
          .updatePersonalMemory({
            agentId: get().leadAgentId || get().activeAgentId || 'voxy-lead',
            action: 'remember',
            topic: 'feed-favorites',
            source: 'feed-favorite',
            content: `Saved feed item [${item.topicTag || 'Feed'}]: ${snippet}`,
          })
          .then(() => get().refreshPersonalMemory())
          .catch(() => {
            void get().refreshPersonalMemory();
          });
        get().showToast(
          i18n.t('feed.savedToMemoryToast', 'Saved and synced to Agent memory'),
        );
      }
    } catch {
      // Keep optimistic toggle
    }
  },

  discussFeedItemInChat: async (item) => {
    const summaryText = `${item.summaryBeforeLink} ${item.linkText} ${item.summaryAfterLink}`
      .replace(/\s+/g, ' ')
      .trim();
    const ref: AttachedFeedRef = {
      id: item.id,
      title: item.title,
      linkText: item.linkText || item.metrics.source || item.sourceKind,
      linkUrl: item.linkUrl,
      topicTag: item.topicTag,
      sourceKind: item.sourceKind,
      summary: summaryText,
      actionKind: item.actionKind,
    };
    const defaultEditableDraft =
      item.actionKind === 'do_it'
        ? '帮我拆解这条动态的核心实现，并结合我们本地管线给出最小可落地步骤。'
        : '结合这条动态的核心信息，帮我梳理关键变化与我们可以借鉴的点。';

    const targetDraft = composerForThread(get(), 'personal_voxy-lead');
    const targetText = targetDraft.composerText ?? get().composerText;
    const targetFeeds = targetDraft.pendingFeedRefs ?? get().pendingFeedRefs;
    set({
      ...targetDraft,
      railView: 'home',
      activeThreadId: 'personal_voxy-lead',
      activeAgentId: 'voxy-lead',
      pendingFeedRefs: targetFeeds.some(f => f.id === ref.id) ? targetFeeds : [...targetFeeds, ref],
      composerText: targetText.trim() ? targetText : defaultEditableDraft,
    });

    void cuemeshClient.postTraceLog({
      category: 'feed',
      action: 'feed.referenced_in_chat',
      summary: `Attached Feed item "${item.title}" to chat composer for user edit/confirmation`,
      data: {
        feedId: item.id,
        title: item.title,
        url: item.linkUrl,
        actionKind: item.actionKind,
      },
    });
    void get().refreshTraceLogs(get().traceLogCategory);
    get().showToast('已将热点动态作为引用卡片加入输入框，确认或编辑后即可发送');
  },

  setAgentProfileOpen: (open, tab) => {
    set((s) => ({
      agentProfileOpen: open,
      agentProfileTab: tab ?? s.agentProfileTab,
    }));
    if (open) {
      void get().refreshPersonalMemory();
      void get().refreshTraceLogs(get().traceLogCategory);
    }
  },

  setAgentProfileTab: (agentProfileTab) => {
    set({ agentProfileTab });
    if (agentProfileTab === 'logs') {
      void get().refreshTraceLogs(get().traceLogCategory);
    } else if (agentProfileTab === 'identity' || agentProfileTab === 'activity') {
      void get().refreshPersonalMemory();
    }
  },

  selectRuntime: async (runtimeId) => {
    const option = getBuiltInRuntimeOption(runtimeId);
    if (!option) return;
    const state = get();
    const targetAgent = state.cuemeshAgents.find((agent) => agent.id === option.agentId);
    const targetDiscovery = state.cuemeshRuntimeDiscovery.find((runtime) =>
      option.detectionIds.includes(runtime.id),
    );
    const unavailable =
      targetAgent?.can_chat === false ||
      targetAgent?.available === false ||
      (targetDiscovery?.availability && targetDiscovery.availability !== 'available');
    if (unavailable) {
      get().showToast(`${option.label} 当前不可用。${option.nextSteps}`);
      return;
    }
    if (get().runtimeChangePending || get().pendingModelWrite) {
      get().showToast(i18n.t('composer.modelPending'));
      return;
    }

    // Keep legacy `backend` synchronized for wrapper runtimes so existing
    // manifest watchers and model compatibility checks stay consistent.
    const legacyBackend =
      runtimeId === 'claude-code' || runtimeId === 'codex' ? runtimeId : undefined;
    set({ runtimeChangePending: true });
    try {
      const updatedConfig = legacyBackend
        ? await cuemeshClient.updateRuntimeConfig({
            backend: legacyBackend,
            selectedRuntimeId: legacyBackend,
          })
        : await cuemeshClient
            .updateRuntimeConfig({ selectedRuntimeId: runtimeId })
            .catch(() => get().runtimeConfig);
      if (updatedConfig) set({ runtimeConfig: updatedConfig });
      // Give CueMesh manifest file watcher ~350ms to pick up a rewritten wrapper runtime type
      if (legacyBackend) {
        await new Promise((resolve) => window.setTimeout(resolve, 380));
      }

      const catalogRequestId = get().modelCatalogRequestId + 1;
      set({ modelCatalogRequestId: catalogRequestId });
      const [agents, runtimeData, catalog] = await Promise.all([
        cuemeshClient.listAgents().catch(() => get().cuemeshAgents),
        legacyBackend ? cuemeshClient.listRuntimes(true).catch(() => null) : Promise.resolve(null),
        legacyBackend
          ? cuemeshClient.discoverModelCatalog('voxy-lead', 'personal_voxy-lead', legacyBackend, true)
          : Promise.resolve(null),
      ]);
      const effectiveBackend = legacyBackend ?? runtimeId;
      const revalidatedModel = catalog
        ? isIncompatibleModelBackendPair(catalog.currentModel, effectiveBackend)
          ? pickCompatibleModel(catalog.models, effectiveBackend)
          : catalog.currentModel
        : undefined;
      const revalidatedCatalog =
        catalog && revalidatedModel !== catalog.currentModel
          ? { ...catalog, currentModel: revalidatedModel ?? '' }
          : catalog;
      const isLatestCatalogRequest = get().modelCatalogRequestId === catalogRequestId;
      if (
        isLatestCatalogRequest &&
        revalidatedCatalog &&
        legacyBackend &&
        revalidatedCatalog.currentModel &&
        revalidatedCatalog.currentModel !== 'default' &&
        !isIncompatibleModelBackendPair(revalidatedCatalog.currentModel, legacyBackend)
      ) {
        cuemeshClient.rememberModelSelection(
          revalidatedCatalog,
          'voxy-lead',
          'personal_voxy-lead',
        );
      }
      set({
        cuemeshAgents: agents,
        ...(runtimeData
          ? {
              cuemeshRuntimes: runtimeData.runtimes,
              assistantInventory: runtimeData.inventory,
            }
          : legacyBackend
            ? {
                cuemeshRuntimes: clearStaleWrapperProtocols(get().cuemeshRuntimes, 'voxy-lead'),
              }
            : {}),
        modelCatalog: isLatestCatalogRequest && revalidatedCatalog
          ? revalidatedCatalog
          : get().modelCatalog,
      });

      // For non-wrapper built-in runtimes, switch to a dedicated session draft
      // and preserve any unsent text in the previous thread.
      if (!legacyBackend) {
        const plan = planRuntimeSwitch(runtimeId, state.composerText);
        const previousThreadId = state.activeThreadId;
        if (plan.preserveDraft && previousThreadId) {
          set((current) => ({
            draftsByThreadId: {
              ...current.draftsByThreadId,
              [previousThreadId]: current.composerText,
            },
          }));
        }
        await get().createNewThread(plan.agentId);
        const activeDraft = get().threads.find((thread) => thread.id === get().activeThreadId);
        const runtimeCatalogRequestId = get().modelCatalogRequestId + 1;
        set({ modelCatalogRequestId: runtimeCatalogRequestId });
        const runtimeCatalog = await cuemeshClient
          .discoverModelCatalog(plan.agentId, activeDraft?.cuemeshSessionId, runtimeId, true)
          .catch(() => null);
        if (runtimeCatalog && get().modelCatalogRequestId === runtimeCatalogRequestId) {
          set({ modelCatalog: runtimeCatalog });
        }
        get().showToast(
          `${option.label} · 已创建独立会话草稿。${plan.preserveDraft ? '原会话草稿已保留。' : ''}`,
        );
      }
      await get().refreshTraceLogs(get().traceLogCategory);
    } catch (err) {
      get().showToast(err instanceof Error ? err.message : String(err));
    } finally {
      set({ runtimeChangePending: false });
    }
  },

  switchAgentBackend: async (backend) => {
    await get().selectRuntime(backend);
  },

  updateProactiveSettings: async (patch) => {
    try {
      const proactive = await cuemeshClient.updateProactiveConfig(patch, 'voxy-lead');
      set((s) => ({
        personalMemory: s.personalMemory ? { ...s.personalMemory, proactive } : s.personalMemory,
      }));
      void cuemeshClient.postTraceLog({
        category: 'proactive',
        action: 'proactive.config_updated',
        summary: `Updated proactive loop: enabled=${proactive.enabled}, interval=${proactive.interval_minutes ?? proactive.heartbeat_interval_minutes ?? 60}m`,
        data: proactive as unknown as Record<string, unknown>,
      });
      void get().refreshTraceLogs(get().traceLogCategory);
      get().showToast('已更新 Personal Agent 主动巡检与后台整理策略');
    } catch (err) {
      get().showToast(err instanceof Error ? err.message : String(err));
    }
  },

  triggerProactiveCheckIn: async (reason) => {
    try {
      const agentDisplayName = resolveAgentDisplayName(get());
      const res = await withBoundedPersonalPolicy('voxy-lead', () => cuemeshClient.triggerProactivePulse(
        reason || `Manual proactive studio pulse for ${agentDisplayName}`,
        'voxy-lead',
      ));
      set({
        ...composerForThread(get(), 'personal_voxy-lead'),
        railView: 'home',
        activeThreadId: 'personal_voxy-lead',
        activeAgentId: 'voxy-lead',
      });
      void cuemeshClient.postTraceLog({
        category: 'proactive',
        action: 'proactive.pulse_triggered',
        summary: `Triggered proactive check-in run (${res.run_id || 'queued'})`,
        runId: res.run_id,
        sessionId: 'personal_voxy-lead',
      });
      get().showToast(`⚡ 已触发 ${agentDisplayName} 主动巡检脉冲，结果将自动写入主时间线`);
      if (res.run_id) {
        const runId = res.run_id;
        const optimisticTurn: ChatTurn = {
          id: `turn_${runId}`,
          runId,
          agentId: 'voxy-lead',
          source: 'PROACTIVE',
          userText: `⚡ ${agentDisplayName} 主动巡检脉冲 (HEARTBEAT.md)`,
          fileRefs: [],
          imageRefs: [],
          dccRefs: [],
          skillChips: [],
          thoughtText: 'CueMesh background proactive worker dispatched HEARTBEAT.md check-in',
          thoughtDurationSec: '0.1',
          steps: [
            {
              id: `step_proactive_${runId}`,
              status: 'running',
              text: `Proactive Heartbeat Run (${runId.slice(0, 12)})`,
            },
          ],
          steeredNotes: [],
          replyMarkdown: '',
          streaming: true,
          timestamp: formatClock(),
        };
        set((s) => ({
          threads: s.threads.map((t) =>
            t.id === 'personal_voxy-lead'
              ? {
                  ...t,
                  running: true,
                  activeRunId: runId,
                  turns: [...t.turns, optimisticTurn],
                }
              : t,
          ),
        }));
        const finalRun = await watchWorkbenchRun({
          sessionId: 'personal_voxy-lead',
          runId,
          initialCursor: -1,
          onEvents: (events, nextCursor, snapshots) => {
            set((s) => ({
              pendingApprovalsBySession: applyApprovalEventsToMap(
                s.pendingApprovalsBySession,
                'personal_voxy-lead',
                events,
              ),
              threads: s.threads.map((t) => {
                if (t.id !== 'personal_voxy-lead') return t;
                return {
                  ...t,
                  eventCursor: Math.max(t.eventCursor, nextCursor),
                  turns: t.turns.map((tr) => {
                    if (tr.runId !== runId) return tr;
                    return applyLiveCueMeshEventsToTurn(tr, events, undefined, snapshots);
                  }),
                };
              }),
            }));
          },
        });
        if (!finalRun) return;
        set((s) => ({
          pendingApprovalsBySession: clearApprovalsForRun(
            s.pendingApprovalsBySession,
            'personal_voxy-lead',
            runId,
          ),
          threads: s.threads.map((t) =>
            t.id === 'personal_voxy-lead'
              ? updateThreadTurns(t, t.turns.map((tr) =>
                tr.runId === runId
                  ? {
                      ...tr,
                      streaming: false,
                      replyMarkdown: finalReply(finalRun, tr.replyMarkdown, tr.replySource),
                      interrupted: finalRun.status === 'cancelled',
                      steps: settledSteps(tr.steps, finalRun.status),
                      runStatus: terminalRunStatus(finalRun.status),
                    }
                  : tr,
                ))
              : t,
          ),
        }));
      }
      await get().syncPersonalTimeline();
      await get().refreshPersonalMemory();
      await get().refreshTraceLogs(get().traceLogCategory);
    } catch (err) {
      get().showToast(err instanceof Error ? err.message : String(err));
    }
  },

  createAutonomyTask: async (params) => {
    try {
      await cuemeshClient.saveAutonomyTask(params, 'voxy-lead');
      await get().refreshPersonalMemory();
      await get().refreshTraceLogs(get().traceLogCategory);
      get().showToast(`已添加自主目标：${params.title}`);
    } catch (err) {
      get().showToast(err instanceof Error ? err.message : String(err));
    }
  },

  runAutonomyTask: async (taskId) => {
    try {
      const res = await withBoundedPersonalPolicy('voxy-lead', () => cuemeshClient.runAutonomyTaskNow(taskId, 'voxy-lead'));
      const agentDisplayName = resolveAgentDisplayName(get());
      get().showToast(`▶ ${agentDisplayName} 已开始自主执行任务 (${res.run_id?.slice(0, 10) || taskId})`);
      set({ railView: 'home' });
      await get().selectThread('personal_voxy-lead');
      await get().refreshPersonalMemory();
      await get().syncPersonalTimeline();
      await get().refreshTraceLogs(get().traceLogCategory);
    } catch (err) {
      get().showToast(err instanceof Error ? err.message : String(err));
    }
  },

  deleteAutonomyTask: async (taskId) => {
    try {
      await cuemeshClient.deleteAutonomyTask(taskId, 'voxy-lead');
      await get().refreshPersonalMemory();
    } catch (err) {
      get().showToast(err instanceof Error ? err.message : String(err));
    }
  },

  updateFederationConfig: async (params) => {
    try {
      const status = await cuemeshClient.updateFederationSyncConfig(params, 'voxy-lead');
      set((s) => ({
        personalMemory: s.personalMemory ? { ...s.personalMemory, federation: status } : null,
      }));
      await get().refreshPersonalMemory();
      await get().refreshTraceLogs(get().traceLogCategory);
      get().showToast(
        params.join_pairing_token
          ? `✓ 已加入统一智能体身份 (${status.agent_uid.slice(0, 16)}…)`
          : '✓ 已保存跨设备一体身份与云同步配置',
      );
    } catch (err) {
      get().showToast(err instanceof Error ? err.message : String(err));
    }
  },

  syncWithCloudNow: async () => {
    try {
      const res = await cuemeshClient.triggerFederationSyncNow('voxy-lead');
      set((s) => ({
        personalMemory: s.personalMemory ? { ...s.personalMemory, federation: res.status } : null,
      }));
      await Promise.all([
        get().syncPersonalTimeline(),
        get().refreshPersonalMemory(),
        get().refreshTraceLogs(get().traceLogCategory),
      ]);
      get().showToast(
        `✓ 双向同步完成：推送 ${res.pushed_accepted} 条消息 · 拉取 ${res.pulled_applied} 条消息 · 合并 ${res.merged_remote_facts} 条记忆`,
      );
    } catch (err) {
      get().showToast(err instanceof Error ? err.message : String(err));
    }
  },

  refreshTraceLogs: async (category, q) => {
    const cat = category ?? get().traceLogCategory ?? 'all';
    set({ traceLogCategory: cat });
    const res = await cuemeshClient.getTraceLogs({ limit: 150, category: cat, q });
    set({ traceLogs: res.items, traceLogFile: res.file });
  },

  clearAllTraceLogs: async () => {
    await cuemeshClient.clearTraceLogs();
    await get().refreshTraceLogs(get().traceLogCategory);
    get().showToast('已清空调试追溯日志');
  },
}));

cuemeshClient.onFeedSourceChange(() => useWorkbenchStore.setState(feedSnapshot()));
// Leaving a destination consumes its pending choice, even if navigation
// returns to the same ID before a slow catalog request completes.
useWorkbenchStore.subscribe((next, previous) => {
  const ticket = next.pendingDestinationModel;
  if (!ticket || ticket !== previous.pendingDestinationModel) return;
  if (next.cuemeshOnline !== previous.cuemeshOnline || next.activeThreadId !== previous.activeThreadId ||
      next.activeAgentId !== previous.activeAgentId || next.liveRosterRevision !== previous.liveRosterRevision) {
    useWorkbenchStore.setState({ pendingDestinationModel: undefined });
  }
});
// Invalidate a pending dialog as well as in-memory consent, including away-and-back navigation.
useWorkbenchStore.subscribe((next, previous) => {
  const policy = useSessionPolicyStore.getState();
  const scope = policy.state.scope;
  if (!scope) return;
  if (next.activeThreadId !== previous.activeThreadId || next.activeAgentId !== previous.activeAgentId ||
      next.liveRosterRevision !== previous.liveRosterRevision || next.cuemeshOnline !== previous.cuemeshOnline ||
      (!previous.runtimeChangePending && next.runtimeChangePending) ||
      (next.railView !== previous.railView && next.railView !== 'home') ||
      (next.cuemeshRuntimes !== previous.cuemeshRuntimes &&
        next.cuemeshRuntimes.find(r => r.agent_id === scope.agentId) !== previous.cuemeshRuntimes.find(r => r.agent_id === scope.agentId)) ||
      (next.threads !== previous.threads && !next.threads.some(t => t.id === next.activeThreadId &&
        t.cuemeshSessionId === scope.sessionId && t.agentId === scope.agentId))) invalidateForegroundPolicy();
});
// Long-lived store-level ingestion for live voice approval events so approval cards
// are never missed while CenterChatPane is unmounted (e.g. while Settings is open).
if (typeof window !== 'undefined') {
  const globalKey = '__dccWorkbenchApprovalBridgeBound';
  const win = window as unknown as Record<string, unknown>;
  if (!win[globalKey]) {
    win[globalKey] = true;
    window.addEventListener('dcc:live-approval-requested', (ev: Event) => {
      const detail = (
        ev as CustomEvent<{
          sessionId?: string | null;
          approval?: Record<string, unknown>;
        }>
      ).detail;
      const store = useWorkbenchStore.getState();
      // A live notification is a hint. Retrieve the complete command identity
      // and the currently offered options from the owning session.
      const targetSession = detail?.sessionId?.trim();
      if (targetSession && (!detail.approval?.session_id || detail.approval.session_id === targetSession)) {
        void store.refreshSessionApprovals(targetSession);
      }
    });

    window.addEventListener('dcc:live-approval-resolved', (ev: Event) => {
      const detail = (
        ev as CustomEvent<{ sessionId?: string | null; runId?: unknown; approvalId?: string }>
      ).detail;
      const store = useWorkbenchStore.getState();
      const targetSession = detail?.sessionId?.trim();
      if (targetSession && detail.approvalId && typeof detail.runId === 'string' && detail.runId) {
        store.removePendingApproval(targetSession, detail.runId, detail.approvalId);
      } else if (targetSession) {
        void store.refreshSessionApprovals(targetSession);
      }
    });
  }
}




