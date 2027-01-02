import type { ReplySource } from '../lib/chatTranscript';
import type { Picture } from '../vendor/conversation/images';
import type { PersonaState } from '../vendor/conversation/Persona';

export const VOXY_SKINS = [
  'classic', 'fold', 'chick', 'model', 'rig', 'skin', 'anim', 'param', 'lookdev', 'code',
] as const;
export type VoxySkin = (typeof VOXY_SKINS)[number];

export interface AssistantAppearance {
  skin: VoxySkin;
  avatar?: string | null;
  state: PersonaState;
}

export type CompanionIpcEvent = BuddyIpcEvent
  | { type: 'assistant_requested' }
  | { type: 'assistant_changed'; appearance: AssistantAppearance; revision: number };

export function isVoxySkin(value: unknown): value is VoxySkin {
  return VOXY_SKINS.some((id) => id === value);
}

export function nextVoxySkin(skin: VoxySkin): VoxySkin {
  return VOXY_SKINS[(VOXY_SKINS.indexOf(skin) + 1) % VOXY_SKINS.length];
}

export type ChatSkinId =
  | 'muse-calm'
  | 'codex-minimal'
  | 'antigravity-studio'
  | 'graphite-dcc'
  | 'warm-editorial'
  | 'compact-td';

export type ChatFontPreset = 'codex-sans' | 'antigravity-sans' | 'crisp-medium';
export type ChatTextSize = 'compact' | 'standard' | 'comfortable';

export type UiLocale = string;

export type RailViewId =
  | 'home'
  | 'work'
  | 'feed'
  | 'memory'
  | 'agents'
  | 'files'
  | 'automations'
  | 'assay'
  | 'plugins'
  | 'settings';

export type VoiceEngineId = 'codex-openai' | 'webspeech';

export type InputModality = 'text' | 'voice_dictation' | 'voice_live_call';

export interface ComposerVoiceMeta {
  inputModality: 'voice_dictation' | 'voice_live_call';
  provider?: string;
  locale?: string;
  possibleHomophones: boolean;
}

export type PersonalAgentBackend =
  | 'claude-code'
  | 'codex'
  | 'workbuddy'
  | 'codebuddy'
  | 'antigravity'
  | 'cursor';

export type OraPhase = 'idle' | 'observe' | 'reason' | 'act' | 'verify';

export type ImBotPlatform = 'feishu' | 'dingtalk' | 'wecom' | 'wechat' | 'webhook';

export interface ServiceProbe {
  id: string;
  name: string;
  online: boolean;
  endpoint: string;
  version: string;
  mode: string;
  detail: string;
}

export interface EcosystemStatus {
  cuemesh: ServiceProbe;
  gateway: ServiceProbe;
  buddy: ServiceProbe;
  cua: ServiceProbe;
}

export interface SkillStub {
  id: string;
  name: string;
  description: string;
  category: string;
  source: string;
  path: string;
  has_tools_yaml: boolean;
  estimated_tokens: number;
}

export interface HydratedSkill {
  id: string;
  name: string;
  content: string;
  tools_yaml: string | null;
  token_estimate: number;
}

export interface CaptureGateAck {
  ack_ms: number;
  layers_cleared: boolean;
}

/** CueMesh 0.8 separates admission from runtime discovery. Older servers omit these fields. */
export interface CueMeshAgentAdmission {
  can_chat?: boolean;
  available?: boolean;
  available_pending?: boolean;
}

export interface CueMeshAgentProfile extends CueMeshAgentAdmission {
  /** Explicit membership in the authenticated agent directory's runtime templates. */
  isRuntimeTemplate?: boolean;
  enabled?: boolean;
  id: string;
  role?: string;
  profile?: string;
  type?: string;
  name: string;
  provider: string | null;
  avatar: string | null;
  description: string;
  instructions: string;
  model: string | null;
  isLead?: boolean;
  templateId?: string;
  tags?: string[];
  capabilities?: {
    acp?: string;
    sessions?: string;
  };
}

export interface CueMeshRuntimeEntry {
  agent_id: string;
  access_mode?: string;
  model?: string | null;
  name?: string;
  provider?: string;
  type?: string;
  available?: boolean;
  availability?: RuntimeAvailabilityStatus;
  entrypoints?: Record<
    string,
    {
      available?: boolean;
      configured?: boolean;
      transport?: string;
      protocol?: string;
      permission_provider?: string;
      controls?: {
        model?: string;
        effort?: string;
        instructions?: string;
      } | null;
    }
  >;
}

export type RuntimeAvailabilityStatus =
  | 'available'
  | 'checking'
  | 'needs_login'
  | 'needs_configuration'
  | 'needs_verification'
  | 'unavailable'
  | 'missing'
  | 'unknown';

export interface RuntimeDiscoveryEntry {
  id: string;
  name?: string;
  command?: string;
  installed?: boolean;
  available?: boolean;
  availability?: RuntimeAvailabilityStatus;
  probePending?: boolean;
  lastAvailability?: RuntimeAvailabilityStatus;
}

export interface ModelOptionItem {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface SessionModelCatalog {
  /** A previously confirmed list retained for display only during a fresh read. */
  refreshing?: boolean;
  sessionManaged?: boolean;
  modelReadOnly?: boolean;
  effortReadOnly?: boolean;
  unconfirmed?: boolean;
  preferenceScope?: ModelPreferenceScope;
  source: 'acp_options' | 'run_options' | 'default';
  models: ModelOptionItem[];
  currentModel: string;
  efforts: ModelOptionItem[];
  currentEffort: string;
  tiers: string[];
  currentTier: string;
  modelConfigId?: string;
  effortConfigId?: string;
}

export interface ModelPreferenceScope {
  agentId?: string | null;
  backend?: string | null;
  sessionId?: string | null;
  userId?: string | null;
  endpoint?: string | null;
}

export interface ModelPreferenceValues {
  model?: string;
  effort?: string;
  tier?: string;
  savedAt: number;
}

export interface BotChannelBinding {
  id: string;
  agentId: string;
  platform: ImBotPlatform;
  botName: string;
  cuemeshChannelId?: string | null;
  // Write-only configuration. Omit to retain the existing value, pass '' to clear.
  appId?: string;
  webhookUrl?: string;
  secretSign?: string;
  verificationToken?: string;
  enabled: boolean;
  autoReply: boolean;
  callbackUrl: string;
  sessionId?: string | null;
  lastRunId?: string | null;
  lastStatus?: string | null;
  lastTriggeredAt?: string | null;
}

export type DccInstanceType = 'gui' | 'standalone' | 'headless' | 'worker';

export interface BuddyInstance {
  id: string;
  name: string;
  dccApp: string;
  version: string;
  scene: string;
  protocol: string;
  port: string;
  pid?: number;
  hostPid?: number;
  parentPid?: number;
  launchId?: string;
  instanceType?: DccInstanceType;
  role?: string;
  displayName?: string;
  source?: string;
  transport?: 'mcp' | 'ue_http' | 'cuemesh_gateway';
  endpointUrl?: string;
  gatewayId?: string;
  online: boolean;
  nodes: string[];
  loadedSkills: string[];
}

export interface LiveDccEndpoint {
  id: string;
  name: string;
  dcc_app: string;
  version: string;
  scene: string;
  protocol: string;
  port: number;
  endpoint_url: string;
  transport: 'mcp' | 'ue_http';
  online: boolean;
  pid?: number;
  host_pid?: number;
  parent_pid?: number;
  launch_id?: string;
  instance_type?: DccInstanceType;
  role?: string;
  display_name?: string;
  source?: string;
}

export interface GatewayRegistrationOutcome {
  registered_in_gateway: boolean;
  endpoint: LiveDccEndpoint | null;
  message: string;
}

export interface RunningDccWindow {
  dccApp: string;
  pid: number;
  title: string;
  iconic: boolean;
}

export interface LivePipelineTurnResponse {
  ok: boolean;
  dcc_app: string;
  stage_id: string;
  summary_markdown: string;
  thought_trace: string;
  script_name: string;
  script_code: string;
  artifact_file?: string;
  screenshot_url?: string;
  metrics?: Record<string, unknown>;
}

export interface AttachedFileRef {
  id: string;
  name: string;
  path: string;
  relativePath: string;
  ext: string;
  sizeBytes: number;
  language: string;
  mimeType?: string;
  /** Only a locally selected File grants access to bytes, never restored metadata. */
  localFile?: File;
  metadataOnly?: boolean;
  readState?: 'reading' | 'failed';
  previewContent?: string;
}

/** A path reported by the native clipboard after an explicit paste action. */
export interface NativeClipboardFileRef {
  path: string;
  name: string;
  sizeBytes: number;
}

export interface NativeClipboardReadResult {
  files: NativeClipboardFileRef[];
  rejected: string[];
}

export interface AttachedImageRef {
  id: string;
  name: string;
  mimeType: string;
  dataUrl: string;
  base64Data: string;
  uploadedImageId?: string;
  uploadedSessionId?: string;
  uploadedConnection?: number;
  uploadState?: 'uploading' | 'ready' | 'failed';
  kind: 'anatomy' | 'viewport' | 'upload';
}

export interface AttachedFeedRef {
  id: string;
  title: string;
  linkText: string;
  linkUrl: string;
  topicTag: string;
  sourceKind: 'github' | 'pypi' | 'hn' | 'proposal' | string;
  summary: string;
  actionKind?: 'discuss' | 'do_it';
}

export interface GeneratedImageStepMeta {
  prompt: string;
  status: 'generating' | 'done' | 'failed';
  model?: string;
  aspectRatio?: string;
  progressPct?: number;
  stageLabel?: string;
  imageUrl?: string;
  width?: number;
  height?: number;
  targetDcc?: string;
}

export interface ExecutionStep {
  id: string;
  /** User-facing progress summary promoted before a tool boundary; never private reasoning. */
  kind?: 'summary';
  status: 'running' | 'done' | 'failed';
  text: string;
  /** Canonical MCP/runtime tool identifier when emitted by CueMesh events. */
  toolName?: string;
  toolKind?: 'mcp' | 'cua' | 'image_gen' | 'native';
  command?: { exitCode?: number; output?: string; elapsedMs?: number };
  /** A turn can finish before the tool result reaches this history slice. */
  resultUnknown?: boolean;
  cancelled?: boolean;
  dccApp?: string;
  durationMs?: string;
  generatedImage?: GeneratedImageStepMeta;
  file?: {
    id: string;
    name: string;
    path: string;
    tag: '</>' | 'M+';
    added?: number;
    removed?: number;
  };
}

/** Local selection evidence. Display labels and prompt text never identify a host. */
export interface DccInstanceBinding {
  id: string;
  app: string;
  pid?: number;
  launchId?: string;
}

export interface DccRunIntent {
  refs: string[];
  target?:
    | { kind: 'instance'; binding: DccInstanceBinding }
    | { kind: 'app'; app: string; previous?: DccInstanceBinding }
    | { kind: 'unavailable' };
}

export interface ChatTurn {
  id: string;
  /** Optional structural row kind; `'fresh-start'` renders an engine-reset divider. */
  kind?: 'turn' | 'fresh-start';
  runId?: string;
  agentRequestId?: string;
  seq?: number;
  agentId: string;
  source?: string;
  inputModality?: InputModality;
  userText: string;
  /** True when userText is already free of generated metadata prefixes (live or parsed). */
  rawUserText?: boolean;
  /** Admission stopped while the user was already editing a newer draft. */
  localUnsent?: true;
  inputOwner?: ChatInputOwner;
  quotedText?: string;
  threadRefs?: AttachedThreadRef[];
  fileRefs: AttachedFileRef[];
  imageRefs: AttachedImageRef[];
  referenceImageIds?: string[];
  userPictures?: Picture[];
  replyPictures?: (Picture & { viewed?: boolean })[];
  feedRefs?: AttachedFeedRef[];
  dccRefs: string[];
  dccRun?: DccRunIntent;
  skillChips: string[];
  scopedSkills?: import('../lib/skillSelection').ScopedSkill[];
  requiresSkillReselection?: boolean;
  modelUsed?: string;
  effortUsed?: string;
  thoughtText: string;
  thoughtDurationSec: string;
  steps: ExecutionStep[];
  steeredNotes: string[];
  replyMarkdown: string;
  replySource?: ReplySource;
  interrupted?: boolean;
  reconnecting?: boolean;
  streaming: boolean;
  errorText?: string;
  /** Durable terminal run status retained across history reload and outcome expiry. */
  runStatus?: 'completed' | 'failed' | 'cancelled';
  /** True once run reconciliation succeeded for this failed turn so Retry can replace Review. */
  runReviewResolved?: boolean;
  /** True pre-delta lifecycle stage before first reply delta or tool start. */
  runStage?: 'queued' | 'connecting' | 'awaiting_output' | 'active';
  /** Bounded last public progress summary retained across tool promotions and quiet gaps. */
  lastProgressSummary?: string;
  /** Epoch milliseconds when this turn started, used to bound the CueMesh ACP read loop. */
  startedAtMs?: number;
  /** Epoch milliseconds of the latest meaningful ACP progress event in this turn. */
  lastProgressAtMs?: number;
  /** Epoch milliseconds when this turn reached a terminal failed/cancelled state. */
  failedAtMs?: number;
  /** Epoch milliseconds when the currently pending approval was requested. */
  approvalRequestedAtMs?: number;
  /** Server-provided expiry for the currently pending approval card. */
  approvalExpiresAtMs?: number;
  reaction?: string;
  timestamp: string;
}

export interface AttachedThreadRef {
  sessionId: string;
  title: string;
  agentId?: string;
  threadKind?: 'chat' | 'voice';
  digest: string;
  messageCount: number;
}

export interface WorkbenchThread {
  id: string;
  cuemeshSessionId: string;
  /** Ephemeral review prompt after CueMesh explicitly refused a new submission. */
  runReview?: ChatInputOwner;
  /** A local home surface has no verified server session to return to yet. */
  personalPlaceholder?: boolean;
  /** True for an unmaterialized blank New Chat draft (never shown as an empty sidebar row). */
  isDraft?: boolean;
  /** True when the server-reported title was missing or a raw internal `ses_...` ID before display normalization. */
  rawTitleWasSessionId?: boolean;
  /** True once this thread's message history has been fetched from CueMesh in the current session. */
  historyLoaded?: boolean;
  agentId: string;
  boundDccId?: string;
  title: string;
  pinned?: boolean;
  projectDir?: string;
  gitBranch?: string;
  worktreePath?: string;
  importSource?: string;
  threadKind?: 'chat' | 'voice';
  hasVoice?: boolean;
  /** True when this coding or task thread was dispatched from the Personal Agent conversation. */
  createdByPersonal?: boolean;
  /** Back-link to the Personal Agent thread that originated this delegated task. */
  dispatchedFromThreadId?: string;
  /** Optional scheduled automation job identifier that triggered this thread. */
  scheduledJobId?: string;
  sourceChannel?: ImBotPlatform;
  running: boolean;
  activeRunId?: string;
  eventCursor: number;
  forkedFrom?: string;
  updatedAt: string;
  turns: ChatTurn[];
}

/** Local draft ownership only. Never serialize this as a transport credential. */
export interface ChatInputOwner {
  sessionId: string;
  agentId: string;
  connection: number;
}

export interface QueuedPrompt {
  id: string;
  inputOwner?: ChatInputOwner;
  quotedText?: string;
  threadRefs?: AttachedThreadRef[];
  feedRefs?: AttachedFeedRef[];
  skillChips?: string[];
  scopedSkills?: import('../lib/skillSelection').ScopedSkill[];
  threadId?: string;
  text: string;
  dccRun?: DccRunIntent;
  createdAt: string;
  thumbnailUrl?: string;
  fileRefs?: AttachedFileRef[];
  imageRefs?: AttachedImageRef[];
  /** The active run this follow-up was waiting behind, if known. */
  sourceRunId?: string;
  sourceAttempt?: number;
  deliveryState?: 'queued' | 'unconfirmed';
}

export type RightTabKind =
  | 'diff'
  | 'code'
  | 'browser'
  | 'newtab'
  | 'slides'
  | 'report'
  | 'editor'
  | 'media'
  | 'presentation'
  | 'asset'
  | 'dcc-viewport'
  | 'artifact'
  | 'session';

export interface RightTab {
  id: string;
  fav: string;
  favBg: string;
  title: string;
  kind: RightTabKind;
  url?: string;
  filePath?: string;
  dccApp?: string;
  dccPid?: number;
  monitorSource?: 'virtual' | 'local';
  artifactId?: string;
  gatewayReviewId?: string;
  markdown?: string;
  sessionId?: string;
  parentSessionId?: string;
  agentId?: string;
  subagentLabel?: string;
  subagentRole?: string;
  requestedModel?: string;
  requestedEffort?: string;
  mediaKind?:
    | 'image'
    | 'video'
    | 'audio'
    | 'pdf'
    | 'html'
    | 'presentation'
    | 'model3d'
    | 'hdr_image'
    | 'dcc_scene'
    | 'directory'
    | 'pending';
  /** Source-declared constant FPS for video; omit when unknown or variable-rate. */
  sourceFps?: number;
  /** True when workspace file pre-read failed for a media tab (even without an HTTP status). */
  mediaError?: boolean;
  /** HTTP status code when workspace file pre-read failed for a media tab. */
  mediaErrorStatus?: number;
  presentationUrl?: string;
  editorPath?: string;
  editorScope?: 'personal-memory' | 'workspace';
  editorHash?: string;
}

export interface IndependentMcpServerConfig {
  id: string;
  name: string;
  transport: 'streamable-http' | 'sse' | 'stdio' | string;
  endpoint: string;
  enabled: boolean;
  builtin?: boolean;
  description?: string;
}

export interface CustomDccEndpointConfig {
  id?: string;
  name?: string;
  dcc_app: string;
  version?: string;
  endpoint_url: string;
  transport?: 'mcp' | 'ue_http';
  port?: number;
  enabled?: boolean;
}

export interface BrowserAuthConfig {
  agentAccessEnabled: boolean;
  mode: 'persistent-webview' | 'cdp-attach';
  cdpEndpoint: string;
  authorizedDomains: string[];
}

export type ReplyLanguageMode = 'zh-CN' | 'en-US' | 'ja-JP' | 'auto';

export interface StudioRuntimeConfig {
  agentName: string;
  backend?: PersonalAgentBackend;
  /** Selected main-chat runtime. `backend` remains for legacy Personal Agent config compatibility. */
  selectedRuntimeId?: PersonalAgentBackend;
  replyLanguage?: ReplyLanguageMode;
  /** Configurable Personal Agent data root (`DCC_BUDDY_HOME`, defaults to `~/.dcc-buddy`). */
  personalAgentHomeDir?: string;
  studioWorkspaceDir?: string;
  dccAppPaths?: Record<string, string>;
  dccMcpGatewayUrl: string;
  cuemeshUrl: string;
  autoScanLocalPorts: boolean;
  browserAuth?: BrowserAuthConfig;
  customDccEndpoints: CustomDccEndpointConfig[];
  independentMcpServers: IndependentMcpServerConfig[];
}

export interface DccOfficialAdapterSummary {
  available: boolean;
  canonicalDccType: string;
  name?: string;
  version?: string;
  description?: string;
  repoUrl?: string;
  pipPackage?: string;
  instructionsUrl?: string;
  catalogInstallAvailable?: boolean;
}

export interface DccSetupStatus {
  ok: boolean;
  dccId: string;
  displayName: string;
  canonicalDccType: string;
  liveOnline: boolean;
  liveInstances: Array<{
    id: string;
    name: string;
    endpointUrl: string;
    scene: string;
  }>;
  hostInstalled: boolean;
  configuredExecutablePath: string | null;
  customEndpointUrl?: string | null;
  detectedHostPaths: string[];
  officialDownloadUrl?: string;
  dccmcpCliFound: boolean;
  dccmcpVersion: string | null;
  officialAdapter: DccOfficialAdapterSummary;
  controlRoute: 'typed-adapter' | 'dcc-cua' | 'custom-mcp';
  planCommand: string | null;
  executeCommand: string | null;
  installSteps: Array<{ name: string; description: string }>;
  nextSteps: Array<{ name: string; description: string; command?: string; url?: string }>;
  guidanceSummary: string;
}

export interface DccAdapterInstallResult {
  ok: boolean;
  dccId: string;
  canonicalDccType: string;
  executed: boolean;
  command: string;
  adapterName?: string;
  adapterVersion?: string;
  steps?: Array<{ name: string; description: string; status?: string }>;
  outputSummary: string;
  instructionsUrl?: string;
  error?: string;
}

export interface GitHubEntityPayload {
  kind: 'pull' | 'issue' | 'repo';
  owner: string;
  repo: string;
  repoFullName: string;
  number?: number;
  title: string;
  state: string;
  draft?: boolean;
  author: string;
  createdAt?: string;
  updatedAt?: string;
  headRef?: string;
  baseRef?: string;
  additions?: number | null;
  deletions?: number | null;
  changedFiles?: number | null;
  labels?: string[];
  reviewers?: string[];
  assignees?: string[];
  stars?: number;
  forks?: number;
  language?: string;
  license?: string;
  description?: string;
  body?: string;
  timeline?: Array<{
    id: string;
    actor: string;
    createdAt: string;
    body: string;
  }>;
}

export interface WebReaderPayload {
  ok: boolean;
  url: string;
  host?: string;
  title?: string;
  description?: string;
  frameAllowed: boolean;
  proxyUrl?: string;
  githubEntity?: GitHubEntityPayload;
  markdown?: string;
  error?: string;
}

export interface DccSceneObjectItem {
  name: string;
  shortName?: string;
  path: string;
  type: string;
  uri: string;
  selected?: boolean;
}

export interface DccDeepLinkResult {
  ok: boolean;
  dcc: string;
  instanceId?: string;
  framed?: boolean;
  selected: string[];
  activeSelection?: string[];
  nodeType?: string;
  bbox?: number[];
  staleScene?: boolean;
  freshObjects?: DccSceneObjectItem[];
  detail: string;
}

export interface AutomationHistoryEvent {
  id: string;
  ts: string;
  status: string;
  title: string;
  detail: string;
}

export interface StudioAutomationJob {
  id: string;
  /** Bound to the authority that supplied this row. Display labels are not wire values. */
  source?:
    | { kind: 'cuemesh'; connection: number; revision: number; prompt: string; targetDcc: string | null }
    | { kind: 'studio'; connection: number; origin: string };
  name: string;
  agentId: string;
  targetDcc: string | null;
  scheduleExpr: string;
  scheduleLabel: string;
  prompt: string;
  notifyBotBindingId: string | null;
  enabled: boolean;
  createdAt: string;
  lastRunAt: string | null;
  nextRunAt?: string | null;
  lastSessionId: string | null;
  lastRunId: string | null;
  lastStatus: string;
  runCount: number;
  history?: AutomationHistoryEvent[];
}

export interface AgentDccAffinity {
  mode: 'auto' | 'pinned';
  dccApp?: string;
  version?: string;
}

export interface QuickPromptPhrase {
  id: string;
  label: string;
  prompt: string;
}

export interface WorkspaceFileItem {
  path: string;
  relativePath: string;
  name: string;
  ext: string;
  language: string;
  sizeBytes: number;
  updatedAt: string;
  source: 'workspace' | 'dcc_output';
}

export interface DirectoryPreviewEntry {
  name: string;
  path: string;
  isDir?: boolean;
  ext: string;
  sizeBytes: number;
  updatedAt?: string;
  mediaKind?: string;
  mediaUrl?: string | null;
}

export interface LoadedWorkspaceFile {
  exists?: boolean;
  readOnly?: boolean;
  path: string;
  name: string;
  ext: string;
  language: string;
  sizeBytes: number;
  updatedAt: string;
  content: string;
  mediaKind?:
    | 'image'
    | 'video'
    | 'audio'
    | 'pdf'
    | 'html'
    | 'presentation'
    | 'model3d'
    | 'hdr_image'
    | 'dcc_scene'
    | 'directory'
    | 'pending'
    | null;
  mediaUrl?: string | null;
  companionMtlUrl?: string | null;
  directoryEntries?: DirectoryPreviewEntry[];
  relatedFiles?: DirectoryPreviewEntry[];
}

export interface ActivePersonalLane {
  run_id: string;
  lane_id: string;
  source: string;
  status: 'queued' | 'running' | 'retry_wait' | 'completed' | 'failed' | 'cancelled' | string;
  prompt_preview: string;
  dcc_lock?: string | null;
  created_at: string;
  updated_at: string;
  completed_at?: string | null;
}

export interface DccLiveFramePayload {
  ok: boolean;
  dcc: string;
  liveWindowFound: boolean;
  iconic?: boolean;
  pid?: number | null;
  hwnd?: number | null;
  frameMs?: number;
  windowTitle?: string;
  width?: number;
  height?: number;
  source: 'win32_dwm' | 'recent_snapshot' | 'none' | string;
  snapshotName?: string | null;
  frameUrl?: string | null;
  capturedAt?: string;
  error?: string;
}

export interface HeadlessServiceStatus {
  ok: boolean;
  service: string;
  version: string;
  mcpEndpoint: string;
  skillEndpoint: string;
  transport: string;
  toolsCount: number;
  tools: Array<{ name: string; description: string }>;
  liveDccCount: number;
  recentCallCount: number;
  memoryFile: string;
}

export interface HeadlessExternalCallRecord {
  id: string;
  caller: string;
  tool: string;
  ok: boolean;
  durationMs: number;
  summary: string;
  timestamp: string;
}

export interface GitDiffFileEntry {
  status: string;
  relativePath: string;
  fullPath: string;
  added: number;
  removed: number;
}

export interface WorkspaceGitDiff {
  branch: string;
  totalAdded: number;
  totalRemoved: number;
  files: GitDiffFileEntry[];
  patchPreview: string;
}

export interface CueMeshBotJob {
  id: string;
  revision: number;
  config: {
    name: string;
    agent_id: string;
    workflow_id: string;
    instance_id: string;
    input: Record<string, unknown>;
    enabled: boolean;
  };
}

export type PluginCategory = 'dcc' | 'dev' | 'browser' | 'collab' | 'cloud';

export interface StudioPluginEntry {
  id: string;
  name: string;
  publisher: string;
  category: PluginCategory;
  version: string;
  iconBg: string;
  iconFg: string;
  monogram: string;
  isBuiltInDefault: boolean;
  installed: boolean;
  enabled: boolean;
  transport: string;
  endpoint: string;
  authType: string;
  repoUrl: string;
  summaryZh: string;
  summaryEn: string;
  summaryJa: string;
  mcpServers: string[];
  bundledSkills: string[];
  configKeyLabel: string;
  configuredSecretMasked: string;
  boundAgentIds: string[];
  runtimeStatus: 'live' | 'ready' | 'disabled' | 'available' | string;
  runtimeDetail: string;
}

export interface RemoteMcpRegistryEntry {
  id: string;
  name: string;
  description?: string | null;
  version: string;
  remotes?: Array<{
    transport: string;
    endpoint: string;
    host?: string | null;
  }>;
}

export interface SnapshotGateCheck {
  id: string;
  label: string;
  passed: boolean;
  detail: string;
}

export interface ScriptDispatchResult {
  action: 'notify' | 'agent' | 'webhook' | string;
  delivered: boolean;
  transport: string;
  detail: string;
}

export interface BuddyIpcEvent {
  type:
    | 'orav'
    | 'status'
    | 'yield_overlay'
    | 'approval'
    | 'typing'
    | 'skin_changed'
    | 'locale_changed'
    | 'agent_renamed'
    | 'script_automation_event'
    | 'script_automation_notification'
    | 'script_automation_agent_wakeup'
    | 'script_automation_dispatch_result';
  phase?: OraPhase;
  skin?: VoxySkin;
  locale?: string;
  ttl_ms?: number;
  ack_ms?: number;
  command?: string;
  agent?: string;
  message?: string;
  taskId?: string;
  taskName?: string;
  events?: Array<Record<string, unknown>>;
  prompt?: string;
  dispatch?: ScriptDispatchResult;
}

export interface PersonalEpisodeSummary {
  id: string;
  start_seq: number;
  end_seq: number;
  created_at: string;
  reason: string;
  summary: string;
}

export interface PersonalMemoryGauge {
  lines: number;
  max_lines: number;
  bytes: number;
  max_bytes: number;
  pct: number;
  status: 'ok' | 'warning' | 'full' | string;
}

export interface PersonalTopicMeta {
  name: string;
  path: string;
  title: string;
  description: string;
  bytes: number;
  updated_at: string;
}

export interface AutonomousTaskItem {
  id: string;
  title: string;
  goal: string;
  trigger_kind: 'idle' | 'dcc_change' | 'interval' | 'follow_up' | string;
  status: 'pending' | 'running' | 'completed' | 'snoozed' | string;
  priority: 'low' | 'normal' | 'high' | string;
  origin_node_id?: string;
  created_at: string;
  due_at?: string | null;
  completed_at?: string | null;
  last_run_id?: string | null;
  last_result?: string | null;
}

export interface WorldSensorSnapshot {
  checked_at: string;
  live_dcc_signature: string;
  live_dcc_count: number;
  memory_lines: number;
  pending_autonomy_tasks: number;
  last_delta?: string | null;
  silent_heartbeat_count?: number;
}

export interface FederationPeerNode {
  node_id: string;
  node_label: string;
  node_role: 'local-primary' | 'peer-workstation' | 'cloud-hub' | string;
  os: string;
  hostname?: string;
  capabilities: string[];
  last_seen_at?: string | null;
  last_seq?: number;
}

export interface FederationSyncStatus {
  agent_uid: string;
  node_id: string;
  node_label: string;
  node_role: string;
  os: string;
  hostname: string;
  pairing_token: string;
  pairing_token_masked: string;
  cloud_upstream_url?: string | null;
  auto_sync_enabled: boolean;
  auto_sync_interval_sec: number;
  local_latest_seq?: number;
  last_pushed_seq: number;
  last_pulled_seq: number;
  last_sync_at?: string | null;
  last_sync_status?: string | null;
  last_sync_error?: string | null;
  known_peers: FederationPeerNode[];
  forget_tombstones_count?: number;
}

export interface ProactiveRuntimeConfig {
  enabled: boolean;
  auto_on_delta?: boolean;
  silent_when_ok?: boolean;
  interval_minutes?: number;
  heartbeat_interval_minutes?: number;
  idle_consolidation_minutes?: number;
  quiet_start_hour?: number;
  quiet_end_hour?: number;
  pulse_count?: number;
  silent_ok_count?: number;
  last_pulse_at?: string | null;
  last_run_id?: string | null;
  last_delta?: string | null;
}

export interface PersonalScheduleEntry {
  id: string;
  name: string;
  cron: string;
  prompt: string;
  kind?: string;
  enabled: boolean;
  target_dcc?: string | null;
  last_run_at?: string | null;
  last_run_id?: string | null;
  last_status?: string | null;
  run_count?: number;
}

export interface TraceLogEntry {
  id: string;
  ts: string;
  level: 'info' | 'warn' | 'error' | string;
  category: string;
  action: string;
  summary: string;
  sessionId?: string | null;
  runId?: string | null;
  agentId?: string | null;
  data?: Record<string, unknown>;
}

export interface PersonalMemoryOverview {
  agent_id: string;
  identity_name?: string;
  workspace_path: string;
  gauge: PersonalMemoryGauge;
  memory_md: string;
  memory_updated_at?: string;
  identity_md?: string;
  identity_updated_at?: string;
  soul_md?: string;
  soul_updated_at?: string;
  heartbeat_md?: string;
  heartbeat_updated_at?: string;
  hash: string;
  topics: PersonalTopicMeta[];
  logs: string[];
  episodes: PersonalEpisodeSummary[];
  proactive?: ProactiveRuntimeConfig;
  schedules?: PersonalScheduleEntry[];
  autonomy_tasks?: AutonomousTaskItem[];
  sensor_state?: WorldSensorSnapshot;
  federation?: FederationSyncStatus;
}

export interface ExternalAgentMemoryItem {
  id: string;
  provider: 'claude' | 'codex' | 'antigravity';
  memoryType: 'project' | 'user' | 'feedback' | 'reference' | 'rollout' | 'summary';
  slug: string;
  title: string;
  description: string;
  projectLabel: string;
  updatedAt: string;
  preview: string;
  fullMarkdown: string;
  selectedForPhase2?: boolean;
}

export type FeedLayoutMode = 'x' | 'moments' | 'xiaohongshu';

export interface FeedTopicTag {
  id: string;
  label: string;
  keywords: string[];
  enabled: boolean;
}

export interface FeedSubscriptionConfig {
  enabled: boolean;
  channelIds: string[];
  topicIds: string[];
  autoPushOnRefresh: boolean;
  maxItemsPerPush: number;
  scheduleExpr: string;
  lastDispatchedAt?: string | null;
}

export interface FeedPreferences {
  prompt: string;
  topics: string[];
  topicTags?: FeedTopicTag[];
  layout: FeedLayoutMode;
  likedIds: string[];
  subscriptions?: FeedSubscriptionConfig;
}

export interface ChannelDispatchResult {
  bindingId: string;
  botName: string;
  platform: string;
  delivered: boolean;
  httpStatus?: number | null;
  transport: string;
  error?: string | null;
}

export interface FeedDispatchReport {
  ok: boolean;
  dispatchedAt: string;
  itemCount: number;
  results: ChannelDispatchResult[];
}

export interface FeedPackageCard {
  name: string;
  author: string;
  version: string;
  summary: string;
  meta: string;
}

export interface FeedCuratedItem {
  id: string;
  sourceKind: 'github' | 'pypi' | 'hn' | 'proposal';
  topicTag: string;
  title: string;
  summaryBeforeLink: string;
  linkText: string;
  linkUrl: string;
  summaryAfterLink: string;
  publishedAt: string;
  coverImageUrl: string | null;
  packageCard: FeedPackageCard | null;
  metrics: {
    stars?: number;
    points?: number;
    comments?: number;
    language?: string;
    version?: string;
    source?: string;
  };
  actionKind: 'discuss' | 'do_it';
  actionLabel: string;
  chatPrompt: string;
  liked: boolean;
}

export interface FeedResponse {
  ok: boolean;
  fetchedAt: string;
  fromCache?: boolean;
  inheritedFromLegacy?: boolean;
  freshCount?: number;
  totalCachedCount?: number;
  unavailable?: boolean;
  error?: string;
  preferences: FeedPreferences;
  items: FeedCuratedItem[];
}
