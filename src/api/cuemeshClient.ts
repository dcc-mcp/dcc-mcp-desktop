import { readInventory, type AssistantInventory } from '../lib/assistantReadiness';
import { identifier } from '../lib/remoteWorkspace';
import {
  checkRunExecution, checkStandardRun, EngineSelectionError, readAdmittedRun, readEngineOptions, startEngineRun,
  type EngineExecutionReceipt, type EngineOptions,
} from './engineOptions';
import {
  readSessionPolicy, writeSessionPolicy, type SessionPolicy, type SessionPolicyChoice, type SessionPolicyScope,
} from './sessionPolicy';
import { invoke } from '@tauri-apps/api/core';
import { buddyName } from '../lib/buddyIdentity';
import { publicBotBindings } from '../lib/botBindingView.mjs';
import { createProjectRegistry, notifyProjectRegistryChanged } from './projectRegistry';
import type { SessionImage } from '../lib/conversationMedia';
import type { PublishedImage } from '../vendor/conversation/images';
import type { TranscriptBlock } from '../vendor/conversation/transcript-types';
import { eventPageLimit, readEventPage, type SessionEventPosition } from '../lib/cueMeshCursor';
import { isAssistantSnapshot, sessionMessages } from '../lib/chatTranscript';
import {
  isNativeCommandApprovalTitle,
  parseCommandExecutionIdentity,
  resolveApprovalDescription,
  type ApprovalToolContext,
  type CommandExecutionApprovalIdentity,
} from '../lib/approvalDescription';
import i18n from '../i18n';
import { assertRunOwner, belongsToRun, withLiveExecution, type LiveRunOptions, type ToolEventData } from '../lib/assistantExecution';
import {
  parseRunCommandsResponse,
  unsupportedReceiptCapability,
  type RunCommandsResult,
} from '../lib/commandReceipts';
import {
  isEmbeddedReviewHost, isLocalSessionReview, isRunReviewConflict, reviewRunIds, RunReviewRequired, SessionReviewBusy, singleReviewOnly, type RunResume,
} from './runReview';
import { AcpIdleWatchdog } from '../lib/acpTurnTiming';
import {
  parseLoopbackOriginPort,
  usesManagedCueMeshOrigin,
  resolveCueMeshOrigin,
  resolveLocalStudioBridgeOrigin,
  normalizeWorkspaceMediaUrl,
  isLoopbackOriginForPort,
} from '../platform/platformAdapter';
import { loopbackAwareFetch as fetch } from './tauriLoopbackFetch';
import { confirmsNativeDccSetup, dccSetupCheck, dccSetupRoutes } from './dccSetupTransport';
import { probeWorkspaceMedia } from './workspaceStreamProbe';
import { readWorkspaceDocumentPreview } from './workspaceDocumentPreview';
import { isCuratedArticle, isFeedTimestamp, requireFeedSnapshot, withFeedDeadline } from './feedGuard';
import { isDesktopHtmlOrigin, readWorkspaceHtmlPreview } from './workspaceHtmlPreview';
import { isIncompatibleModelBackendPair, pickCompatibleModel } from '../lib/modelCompatibility';
import { loadModelPreference, saveModelPreference } from '../lib/modelPreferences';
import { sessionModelCatalog, unavailableSessionModels, usesSessionModels } from '../lib/sessionModels';
import {
  cueMeshRunOptions,
  resolveRunCapabilities,
  RunAdmissionDenied,
  RunInputError,
  type CueMeshRunCapabilities,
} from './runAdmission';
import {
  captureDccLiveFrameNative,
  getCueMeshHostStatus,
  discoverHostModelsNative,
  sendDccViewportInputNative,
  snapDccWindowNative,
  wakeDccWindowBehindNative,
  type DccRemoteInputEventNative,
} from './workbenchCommands';
import {
  FEED_CACHE_STORAGE_KEY,
  FEED_PREFS_STORAGE_KEY,
  LEGACY_FEED_PREFS_STORAGE_KEY,
  formatFeedDigestMarkdown,
  mergeFeedItemsWithCache,
  normalizeFeedPreferences,
} from '../utils/feedManager';
import type {
  ActivePersonalLane,
  AutonomousTaskItem,
  BotChannelBinding,
  ChannelDispatchResult,
  CueMeshAgentProfile,
  CueMeshBotJob,
  CueMeshRuntimeEntry,
  DccAdapterInstallResult,
  DccDeepLinkResult,
  DccLiveFramePayload,
  DccSceneObjectItem,
  DccSetupStatus,
  ExternalAgentMemoryItem,
  FederationSyncStatus,
  FeedCuratedItem,
  FeedDispatchReport,
  FeedPreferences,
  FeedResponse,
  HeadlessExternalCallRecord,
  HeadlessServiceStatus,
  ImBotPlatform,
  LoadedWorkspaceFile,
  ModelOptionItem,
  PersonalAgentBackend,
  RuntimeDiscoveryEntry,
  PersonalEpisodeSummary,
  PersonalMemoryGauge,
  PersonalMemoryOverview,
  ProactiveRuntimeConfig,
  RemoteMcpRegistryEntry,
  ModelPreferenceScope,
  SessionModelCatalog,
  SkillStub,
  StudioAutomationJob,
  StudioPluginEntry,
  StudioRuntimeConfig,
  TraceLogEntry,
  WebReaderPayload,
  WorldSensorSnapshot,
  WorkspaceFileItem,
  WorkspaceGitDiff,
} from '../types/workbench';

export interface CueMeshRuntimeSummary {
  instance_id?: string;
  product?: string;
  mode?: string;
  bind?: string;
  api_version?: string;
  database?: string;
  storage?: string;
  run_options?: Record<string, unknown> | null;
  capabilities?: Record<string, unknown> | null;
  features?: Record<string, unknown> | null;
}

export function isUnsupportedSessionApiError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '');
  return /CueMesh HTTP 404[^\n]*\/api\/v1\/sessions(?:[/?)]|$)/i.test(message);
}

export interface CueMeshRawSession {
  id: string;
  agent_id: string;
  status?: string;
  archived?: boolean;
  title?: string | null;
  pinned?: boolean;
  project_dir?: string | null;
  git_branch?: string | null;
  worktree_path?: string | null;
  source?: string | null;
  external_id?: string | null;
  thread_kind?: string | null;
  has_voice?: boolean;
  created_at?: string;
  updated_at: string;
}

export interface CueMeshRawMessage {
  id: string;
  session_id?: string;
  images?: readonly PublishedImage[];
  blocks?: readonly TranscriptBlock[];
  role: string;
  content: string;
  run_id?: string;
  seq?: number;
  created_at?: string;
  context?: {
    kind?: string;
    app?: string;
    host?: string;
    origin_source?: string;
    bot_name?: string;
    trigger_name?: string;
    attrs?: Record<string, unknown>;
  };
}

export interface CueMeshMessageHistory {
  messages: CueMeshRawMessage[];
  event_cursor: number;
}

export interface CueMeshSessionProvenance {
  schema_version: number;
  session_id: string;
  agent_id: string;
  harness_id?: string | null;
  model?: string | null;
  effort?: string | null;
  permission_mode?: string | null;
  project_dir?: string | null;
  bound_at: string;
}

export interface CueMeshSessionProvenanceResponse {
  session_id: string;
  bound: boolean;
  provenance: CueMeshSessionProvenance | null;
}

export type CueMeshAdmissionSurface =
  | 'direct-busy'
  | 'direct'
  | 'room'
  | 'room-steer'
  | 'guarded'
  | 'unattended'
  | 'peer'
  | 'opened-thread'
  | 'incident';

export type CueMeshFollowUpChoice = 'steer' | 'queue' | 'restart';

export interface CueMeshAdmissionMessage {
  carries_images?: boolean;
  engine_can_steer?: boolean;
  engine_can_steer_images?: boolean;
  pending_approval?: boolean;
  follow_up?: CueMeshFollowUpChoice | null;
  is_queue_head?: boolean;
  speaker_present?: boolean;
  speaker_addressed?: boolean | null;
}

export interface CueMeshAdmissionState {
  agent_present?: boolean;
  agent_busy?: boolean;
  thread_busy?: boolean;
  thread_running?: boolean;
  at_capacity?: boolean;
  group_turn?: boolean;
  parks_behind_coordination?: boolean;
  room_working?: boolean;
  thread_working?: boolean | null;
  session_fenced?: boolean;
}

export type CueMeshAdmissionDecision =
  | { action: 'start' }
  | { action: 'steer' }
  | {
      action: 'queue';
      reason?: 'capacity' | 'group-turn';
      blocked_by?: 'images' | 'addressee';
      chose?: CueMeshFollowUpChoice;
    }
  | {
      action: 'refuse';
      code: 'guarded-busy' | 'queue-head-only' | 'busy' | 'missing' | 'fenced';
    };

export interface CueMeshAdmissionResponse {
  session_id: string;
  mode: 'live' | 'hypothetical';
  surface: CueMeshAdmissionSurface;
  state: Required<Omit<CueMeshAdmissionState, 'thread_working'>> & {
    thread_working: boolean | null;
  };
  decision: CueMeshAdmissionDecision;
}

export interface CueMeshCodexWarmPoolStatus {
  enabled: boolean;
  active_warm_sessions: number;
  max_warm_sessions: number;
  idle_ttl_secs: number;
  session_ids: string[];
}

export interface CueMeshApprovalOption {
  id: string;
  label: string;
  kind?: string | null;
}

export interface CueMeshPendingApproval {
  requested_seq?: number;
  approval_id: string;
  session_id: string;
  run_id: string;
  title: string;
  detail: string;
  expires_at?: string;
  options: CueMeshApprovalOption[];
  call_id?: string;
  approval_kind?: string;
  command_execution?: CommandExecutionApprovalIdentity;
  native_command_identified?: boolean;
}

export interface CueMeshRunRecord {
  id: string;
  execution?: EngineExecutionReceipt;
  status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled' | string;
  session_id?: string | null;
  agent_id?: string | null;
  output?: string | null;
  error?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
  completed_at?: string | null;
  options?: {
    model?: string | null;
    effort?: string | null;
    tier?: string | null;
  } | null;
}

export interface CueMeshRunInputReceipt {
  run_id: string;
  input_id: string;
  outcome?: 'queued' | 'steered' | 'refused' | string;
  reason?: string;
  control?: Record<string, unknown>;
}

export class RunInputUnsupportedError extends Error {
  constructor(message = 'CueMesh does not support safe run inputs') {
    super(message);
    this.name = 'RunInputUnsupportedError';
  }
}

export interface CueMeshPromptEvent extends SessionEventPosition {
  event_type: string;
  /** EventRecord.created_at from CueMesh (ISO-8601 string), absent in older payloads. */
  created_at?: string;
  /** Legacy/alternate server event timestamp (ISO-8601 string or epoch ms). */
  ts?: string | number;
  data: ToolEventData & {
    turn_id?: string;
    agent_request_id?: string;
    message_id?: string;
    role?: string;
    model?: string;
    effort?: string;
    provider?: string;
    error?: string | null;
    title?: string;
    detail?: string;
    approval_kind?: string;
    command_execution?: CommandExecutionApprovalIdentity;
    summary?: string;
    layers?: Record<string, unknown>;
    option_id?: string;
    expires_at?: string;
    call_id?: string;
    tool_call_id?: string;
    options?: CueMeshApprovalOption[];
  };
}

export interface CueMeshEventPage {
  events: CueMeshPromptEvent[];
  next_after: number;
}

export interface CueMeshDccGatewayInstance {
  id: string;
  app: string;
  label: string;
  version?: string | null;
  instance_type?: string | null;
  host_pid?: number;
  files?: string[];
}

function makeIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `key_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function isTauriSetupRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

function isFetchUnavailableError(error: unknown): boolean {
  if (error instanceof TypeError) return true;
  const message = error instanceof Error ? error.message : String(error);
  return message.includes('Loopback HTTP request failed');
}

// The native loopback transport can finish after abort. Bound the caller's wait
// and keep model publication outside the race so late replies cannot select a model.
async function withModelDeadline<T>(ms: number, operation: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error('Model request timed out'));
      }, ms);
    });
    return await Promise.race([operation(controller.signal), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

export class CueMeshClient {
  private baseUrl: string;
  private studioBridgeUrl: string;
  private bearerToken?: string;

  constructor(
    baseUrl = resolveCueMeshOrigin(),
    studioBridgeUrl = resolveLocalStudioBridgeOrigin() || resolveCueMeshOrigin(),
    bearerToken?: string,
  ) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.studioBridgeUrl = studioBridgeUrl.replace(/\/$/, '');
    this.bearerToken = bearerToken;
  }

  readonly projectRegistry = createProjectRegistry(this, async (path, init) => {
    const revision = this.getConnectionRevision();
    const { desktopManaged, desktopProjects } = await import('./desktopManagement');
    if (revision !== this.getConnectionRevision() || init.signal?.aborted) throw new Error('Connection changed');
    if (!desktopManaged(this)) return this.requestJson<unknown>(path, init);
    const route = /^\/api\/v1\/personal\/([^/?#]+)\/projects(?:\?limit=50&offset=(\d+))?$/.exec(path);
    if (!route || !init.signal || (init.method === 'POST') !== !!init.jsonBody) {
      throw new Error('Invalid project action');
    }
    const data = await desktopProjects(this, decodeURIComponent(route[1]), Number(route[2] || '0'),
      init.jsonBody?.name, init.signal);
    return { data };
  });

  /** Opaque local revision. Credentials never leave the client. */
  getConnectionRevision(): number {
    return this.endpointGeneration;
  }

  getBaseUrl(): string {
    return this.baseUrl;
  }

  getStudioBridgeUrl(): string {
    return this.studioBridgeUrl;
  }

  getAuthHeaders(): Record<string, string> {
    return this.bearerToken ? { Authorization: `Bearer ${this.bearerToken}` } : {};
  }

  getEngineOptions(agentId: string, sessionId?: string, signal?: AbortSignal): Promise<EngineOptions | null> {
    return readEngineOptions(this, agentId, sessionId, signal);
  }

  getSessionPolicy(scope: SessionPolicyScope) {
    return readSessionPolicy(this, scope);
  }

  updateSessionPolicy(
    scope: SessionPolicyScope, choice: SessionPolicyChoice, previous: SessionPolicy, current: () => boolean,
  ) {
    return writeSessionPolicy(this, scope, choice, previous, current);
  }

  private preferenceAccount?: Promise<string | null>;
  private readonly profileModels = new Map<string, { model: string | null; order: number; revision?: number }>();
  private modelOrder = 0;
  private readonly modelRuntimes = new Map<string, CueMeshRuntimeEntry>();
  private readonly catalogReads = new Map<string, {
    identity: string;
    refresh: boolean;
    request: Promise<SessionModelCatalog>;
  }>();
  private runtimeOrder = 0;
  private endpointGeneration = 0;
  private htmlBridgeGeneration = 0;
  private currentPreferenceScopes = new WeakSet<ModelPreferenceScope>();

  private async resolveEndpointAccount(): Promise<{
    revision: number;
    origin: string;
    userId: string;
  } | null> {
    const revision = this.endpointGeneration;
    let endpoint: URL;
    try {
      endpoint = new URL(this.baseUrl);
    } catch {
      return null;
    }
    if (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password ||
        endpoint.search || endpoint.hash || endpoint.pathname !== '/') return null;
    const local = ['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname);
    let userId: string | null = 'local';
    if (this.bearerToken || !local) {
      this.preferenceAccount ??= withModelDeadline(8000, signal =>
        this.requestJson<{account_id?: string}>('/api/v1/accounts/me', { signal }))
        .then(({data}) => data?.account_id ? 'account-' + data.account_id : null)
        .catch(() => null);
      const account = this.preferenceAccount;
      userId = await account;
      if (!userId || account !== this.preferenceAccount || revision !== this.endpointGeneration) {
        if (!userId && account === this.preferenceAccount) this.preferenceAccount = undefined;
        return null;
      }
    }
    return { revision, origin: endpoint.origin, userId };
  }

  /** Resolves the canonical endpoint+account pair for private display isolation. */
  async getDisplayAccountScope(): Promise<{ revision: number; account: string; userId?: string } | null> {
    const resolved = await this.resolveEndpointAccount();
    if (!resolved) return null;
    return {
      revision: resolved.revision,
      account: JSON.stringify([resolved.origin, resolved.userId]),
      userId: resolved.userId,
    };
  }

  private async preferenceScope(
    agentId: string, sessionId?: string, backend?: string,
  ): Promise<ModelPreferenceScope | undefined> {
    if (!agentId) return undefined;
    const resolved = await this.resolveEndpointAccount();
    if (!resolved) return undefined;
    return { agentId, backend, sessionId, userId: resolved.userId, endpoint: resolved.origin };
  }

  isCurrentModelCatalog(
    catalog: SessionModelCatalog, agentId: string, sessionId?: string | null,
  ): boolean {
    if (catalog.refreshing) return false;
    const scope = catalog.preferenceScope;
    // Unscoped catalogs are usable in memory only. A scoped catalog must have
    // been issued by this client since the last credential or endpoint change.
    if (catalog.sessionManaged && !scope) return false;
    return !scope || (this.currentPreferenceScopes.has(scope) &&
      scope.agentId === agentId && (!scope.sessionId || scope.sessionId === sessionId));
  }

  rememberModelSelection(
    catalog: SessionModelCatalog, agentId: string, sessionId?: string | null,
  ): void {
    const scope = catalog.preferenceScope;
    if (!scope || !this.isCurrentModelCatalog(catalog, agentId, sessionId)) return;
    saveModelPreference({ ...scope, sessionId: sessionId || undefined }, {
      model: catalog.currentModel, effort: catalog.currentEffort, tier: catalog.currentTier,
    }, catalog.source === 'acp_options' ? 'session' : 'agent');
  }

  setEndpoint(baseUrl: string, bearerToken?: string, studioBridgeUrl?: string): void {
    const clean = baseUrl.replace(/\/$/, '');
    const connectionBefore = this.endpointGeneration;
    const previousBaseUrl = this.baseUrl;
    const previousBridge = this.studioBridgeUrl;
    const previousRevision = this.endpointGeneration;
    // A status refresh may omit the token for an unchanged endpoint. A new
    // endpoint can only use credentials supplied for that endpoint.
    const token = this.baseUrl === clean && bearerToken === undefined ? this.bearerToken : bearerToken;
    if (this.baseUrl !== clean || token !== this.bearerToken) {
      this.endpointGeneration++;
      this.preferenceAccount = undefined;
      this.currentPreferenceScopes = new WeakSet();
      this.profileModels.clear();
      this.modelRuntimes.clear();
      this.catalogReads.clear();
      this.runtimeOrder++;
    }
    this.baseUrl = clean;
    // The packaged Desktop has two local contracts. CueMesh owns the main
    // session API, while the optional Studio Bridge owns DCC setup, workspace
    // files, and local browser helpers. Keep an existing bridge when a
    // CueMesh status refresh changes only the session endpoint.
    const bridge = studioBridgeUrl?.trim().replace(/\/$/, '');
    if (bridge) {
      this.studioBridgeUrl = bridge;
    } else if (this.studioBridgeUrl === previousBaseUrl || !this.studioBridgeUrl) {
      this.studioBridgeUrl = clean;
    }
    if (previousBridge !== this.studioBridgeUrl) this.htmlBridgeGeneration++;
    this.bearerToken = token;
    if (connectionBefore !== this.endpointGeneration) notifyProjectRegistryChanged(this.endpointGeneration);
    if (previousRevision !== this.endpointGeneration || previousBridge !== this.studioBridgeUrl) {
      this.feedMemory = {};
      this.feedRevision++;
      for (const notify of this.feedListeners) notify();
    }
  }

  private headers(json = false, extra?: Record<string, string>): HeadersInit {
    const h: Record<string, string> = { Accept: 'application/json' };
    if (json) {
      h['Content-Type'] = 'application/json';
    }
    if (this.bearerToken) {
      h.Authorization = `Bearer ${this.bearerToken}`;
    }
    if (extra) {
      Object.assign(h, extra);
    }
    return h;
  }

  private async requestJson<T>(
    path: string,
    init?: RequestInit & { jsonBody?: unknown; extraHeaders?: Record<string, string> },
  ): Promise<{ data: T; etag: number | null }> {
    return this.requestJsonAt<T>(`${this.baseUrl}${path}`, path, init);
  }

  private async requestJsonAt<T>(
    url: string,
    path: string,
    init?: RequestInit & { jsonBody?: unknown; extraHeaders?: Record<string, string> },
  ): Promise<{ data: T; etag: number | null }> {
    const resp = await fetch(url, {
      method: init?.method ?? 'GET',
      credentials: 'include',
      headers: this.headers(init?.jsonBody !== undefined, init?.extraHeaders),
      body: init?.jsonBody !== undefined ? JSON.stringify(init.jsonBody) : init?.body,
      ...(init?.redirect ? { redirect: init.redirect } : {}),
      ...(init?.cache ? { cache: init.cache } : {}),
      signal: init?.signal,
    });
    if (!resp.ok) {
      if ((resp.status === 401 || resp.status === 403) && init?.method === 'POST' &&
          /^\/api\/v1\/(?:sessions|personal)\/[^/]+\/runs$/.test(path)) throw new RunAdmissionDenied(resp.status);
      if (resp.status === 422 && init?.method === 'POST' && /\/runs(?:\/[^/]+\/steer)?$/.test(path)) {
        throw await RunInputError.fromResponse(resp);
      }
      const errBody = await resp.json().catch(() => null) as { error?: unknown } | null;
      if (isRunReviewConflict(resp.status, init?.method, path, errBody)) throw new RunReviewRequired();
      const detail = typeof errBody?.error === 'string' && errBody.error ? `: ${errBody.error}` : '';
      throw new Error(`CueMesh HTTP ${resp.status} (${path})${detail}`);
    }
    // CueMesh starts a new profile at revision zero. Only strong, exact revisions can authorize a write.
    const revision = /^"(0|[1-9]\d*)"$/u.exec(resp.headers.get('ETag') ?? '');
    const etag = revision && Number.isSafeInteger(Number(revision[1])) ? Number(revision[1]) : null;
    const text = await resp.text();
    const data = (text ? JSON.parse(text) : null) as T;
    return { data, etag };
  }

  async getRuntime(): Promise<CueMeshRuntimeSummary> {
    const { data } = await this.requestJson<CueMeshRuntimeSummary>('/api/v1/runtime');
    return data;
  }

  async schedulerHealth(signal?: AbortSignal) {
    const revision = this.endpointGeneration;
    const { data } = await this.requestJson<{
      product?: string; instance_id?: string; status?: string; last_tick?: string;
    }>('/api/v1/scheduler', { signal, cache: 'no-store', redirect: 'error' });
    if (revision !== this.endpointGeneration || data?.product !== 'CueMesh' ||
        typeof data.instance_id !== 'string' || !data.instance_id) throw new Error('Unverified scheduler');
    const tick = typeof data.last_tick === 'string' ? Date.parse(data.last_tick) : NaN;
    return { instance: data.instance_id, tick: Number.isFinite(tick) ? tick : null,
      status: data.status === 'running' ? 'running' : data.status === 'starting' ? 'starting' : 'degraded' };
  }

  async getRunCapabilities(): Promise<CueMeshRunCapabilities> {
    try {
      const runtime = await this.getRuntime();
      return resolveRunCapabilities(runtime);
    } catch {
      // Older strict schemas may not expose capability metadata; stay conservative.
      return { persistent: false };
    }
  }

  /** Preview only. Applying a choice still requires the selected session's own catalog. */
  async browseModels(agentId: string, refresh: boolean): Promise<unknown> {
    if (!agentId || agentId === '.' || agentId === '..') throw new Error('Missing model owner');
    const revision = this.endpointGeneration;
    const { data } = await withModelDeadline(20_000, signal => this.requestJson<unknown>(
      '/api/v1/agents/' + encodeURIComponent(agentId) + '/model-catalog' + (refresh ? '?refresh=true' : ''),
      { signal, redirect: 'error', cache: 'no-store' },
    ));
    if (this.endpointGeneration !== revision) throw new Error('CueMesh endpoint changed');
    return data;
  }

  async listAgents(signal?: AbortSignal, onlyAgent?: string): Promise<CueMeshAgentProfile[]> {
    const generation = this.endpointGeneration;
    const order = ++this.modelOrder;
    const path = onlyAgent ? '/api/v1/agents?agent_id=' + encodeURIComponent(onlyAgent) : '/api/v1/agents';
    const { data } = await this.requestJson<{
      agents?: Array<Record<string, unknown>>; templates?: unknown[];
    }>(path, { signal, redirect: 'error', cache: 'no-store' });
    const templates = new Set(Array.isArray(data?.templates) ? data.templates.filter(item => typeof item === 'string') : []);
    const rows = Array.isArray(data?.agents) ? data.agents : [];
    const list = onlyAgent ? rows.filter(row => row?.id === onlyAgent) : rows;
    const current = generation === this.endpointGeneration && !signal?.aborted;
    if (current && !onlyAgent) {
      const present = new Set(list.map(row => row.id));
      for (const [id, known] of this.profileModels) {
        if (known.order < order && !present.has(id)) this.profileModels.delete(id);
      }
    }
    return list.map((raw) => {
      const id = String(raw.id ?? '');
      let model = typeof raw.model === 'string' ? raw.model : null;
      if (current && typeof raw.id === 'string') {
        // The directory has no per-agent ETags. A read issued before a confirmed write cannot undo it.
        const known = this.profileModels.get(id);
        if (known && known.order > order) model = known.model;
        else this.profileModels.set(id, { model, order, revision: known?.model === model ? known.revision : undefined });
      }
      return {
        id,
        type: typeof raw.type === 'string' ? raw.type : 'generic',
        name: id === 'voxy-lead' ? buddyName(typeof raw.name === 'string' ? raw.name : undefined)
          : typeof raw.name === 'string' && raw.name.trim() ? raw.name : id,
        role: typeof raw.role === 'string' ? raw.role : undefined,
        profile: typeof raw.profile === 'string' ? raw.profile : undefined,
        templateId:
          typeof raw.template_id === 'string' && raw.template_id.trim()
            ? raw.template_id
            : typeof raw.templateId === 'string' && raw.templateId.trim()
              ? raw.templateId
              : undefined,
        provider: typeof raw.provider === 'string' ? raw.provider : null,
        avatar: typeof raw.avatar === 'string' ? raw.avatar : null,
        description: typeof raw.description === 'string' ? raw.description : '',
        instructions: typeof raw.instructions === 'string' ? raw.instructions : '',
        model,
        isLead: id === 'voxy-lead' || id === 'claude-lead' || raw.role === 'lead',
        isRuntimeTemplate: !!id && templates.has(id),
        ...(typeof raw.enabled === 'boolean' && { enabled: raw.enabled }),
        tags: Array.isArray(raw.tags) ? raw.tags.map(String) : undefined,
        can_chat: typeof raw.can_chat === 'boolean' ? raw.can_chat : undefined,
        available: typeof raw.available === 'boolean' ? raw.available : undefined,
        available_pending: typeof raw.available_pending === 'boolean' ? raw.available_pending : undefined,
        capabilities: (raw.capabilities as CueMeshAgentProfile['capabilities']) ?? undefined,
      };
    });
  }

  async preferredAssistant(): Promise<string | null> {
    const { data } = await this.requestJson<{ default_agent_id?: unknown }>(
      '/api/v1/settings/preferences', { signal: AbortSignal.timeout(3500) },
    );
    return typeof data?.default_agent_id === 'string' ? data.default_agent_id : null;
  }

  async listRuntimes(refresh = false, signal?: AbortSignal, onlyAgent?: string): Promise<{
    inventory: AssistantInventory;
    runtimes: CueMeshRuntimeEntry[];
    installedCommands: Array<{ id: string; name: string; command: string }>;
    runtimeDiscovery?: RuntimeDiscoveryEntry[];
    discoveryPending?: boolean;
  }> {
    const revision = this.endpointGeneration;
    // A single-agent availability check cannot replace the roster or cancel
    // a concurrent full refresh. Older hosts may return the whole directory.
    const order = onlyAgent ? undefined : ++this.runtimeOrder;
    const query = new URLSearchParams();
    if (refresh) query.set('refresh', 'true');
    if (onlyAgent) query.set('agent_id', onlyAgent);
    const { data } = await this.requestJson<{
      runtimes?: CueMeshRuntimeEntry[];
      installed_commands?: Array<{ id: string; name: string; command: string }>;
      local_discovery?: Parameters<typeof readInventory>[0]['local_discovery'];
      discovery_pending?: boolean;
      default_agent_id?: string;
    }>(query.size ? '/api/v1/runtimes?' + query : '/api/v1/runtimes', {
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(5000)]) : AbortSignal.timeout(5000),
      cache: 'no-store', redirect: 'error',
    });
    signal?.throwIfAborted();
    if (revision !== this.endpointGeneration) throw new Error('CueMesh endpoint changed');
    const rows = Array.isArray(data?.runtimes) ? data.runtimes : [];
    const runtimes = onlyAgent ? rows.filter(row => row?.agent_id === onlyAgent) : rows;
    if (order === this.runtimeOrder) {
      this.modelRuntimes.clear();
      for (const runtime of runtimes) {
        if (runtime?.agent_id) this.modelRuntimes.set(runtime.agent_id, runtime);
      }
    }
    const localDiscovery = Array.isArray(data?.local_discovery?.runtimes)
      ? data.local_discovery.runtimes.map((runtime) => ({
          id: String(runtime.id ?? ''),
          installed: true,
          available: runtime.availability === 'available',
          availability: runtime.availability as RuntimeDiscoveryEntry['availability'],
          probePending: runtime.availability === 'checking',
        }))
      : [];
    return {
      inventory: readInventory(data ?? {}),
      runtimes,
      installedCommands: Array.isArray(data?.installed_commands) ? data.installed_commands : [],
      runtimeDiscovery: localDiscovery,
      discoveryPending: Boolean(data?.discovery_pending),
    };
  }

  private async agentRunOptions(agentId: string, signal?: AbortSignal) {
    const { data } = await this.requestJson<{
      models?: Array<string | { value?: string; label?: string }>;
      model_labels?: Record<string, string>;
      efforts?: Array<string | { value?: string; label?: string }>;
      tiers?: string[];
    }>(`/api/v1/agents/${encodeURIComponent(agentId)}/run-options`, { signal, redirect: 'error', cache: 'no-store' });
    const models: ModelOptionItem[] = [];
    const seen = new Set<string>();
    for (const entry of Array.isArray(data?.models) ? data.models : []) {
      const value = typeof entry === 'string' ? entry : entry?.value;
      if (typeof value !== 'string' || !value.trim() || value !== value.trim() || seen.has(value)) continue;
      const label = (typeof entry === 'string' ? undefined : entry?.label) || data.model_labels?.[value];
      models.push({ value, label: typeof label === 'string' && label.trim() ? label : value });
      seen.add(value);
    }
    return { data, models };
  }

  /** A new Bot can use only a model advertised by its selected template. */
  async listAgentModels(agentId: string, signal?: AbortSignal): Promise<ModelOptionItem[]> {
    const revision = this.endpointGeneration;
    const { models } = await this.agentRunOptions(agentId, signal);
    return revision === this.endpointGeneration && !signal?.aborted ? models : [];
  }

  async createSpecialistAgent(params: {
    templateId: string;
    name: string;
    avatar: string;
    description: string;
    instructions: string;
  }): Promise<CueMeshAgentProfile> {
    const { data } = await this.requestJson<Record<string, unknown>>('/api/v1/agents', {
      method: 'POST',
      redirect: 'error',
      jsonBody: {
        template_id: params.templateId,
        name: params.name.trim(),
        avatar: params.avatar,
        description: params.description.trim(),
        instructions: params.instructions.trim(),
      },
    });
    const id = typeof data?.id === 'string' ? data.id : '';
    if (!id.trim() || id !== id.trim() || id === params.templateId ||
        (data.template_id && data.template_id !== params.templateId)) {
      throw new Error('Unverified agent creation response');
    }
    return {
      id,
      type: typeof data.type === 'string' ? data.type : 'generic',
      name: typeof data.name === 'string' && data.name.trim() ? data.name : params.name,
      role: typeof data.role === 'string' ? data.role : 'specialist',
      provider: typeof data.provider === 'string' ? data.provider : null,
      avatar: typeof data.avatar === 'string' ? data.avatar : params.avatar,
      description: typeof data.description === 'string' ? data.description : params.description,
      instructions: typeof data.instructions === 'string' ? data.instructions : params.instructions,
      model: typeof data.model === 'string' ? data.model : null,
      isLead: false,
      templateId: typeof data.template_id === 'string' && data.template_id.trim()
        ? data.template_id
        : params.templateId,
    };
  }

  private async readAgentModel(agentId: string, signal: AbortSignal) {
    const generation = this.endpointGeneration;
    const { data, etag } = await this.requestJson<{ id?: string; model?: string }>(
      `/api/v1/agents/${encodeURIComponent(agentId)}`, { signal, redirect: 'error', cache: 'no-store' },
    );
    const known = this.profileModels.get(agentId);
    const model = typeof data?.model === 'string' ? data.model : null;
    if (signal.aborted || generation !== this.endpointGeneration || data?.id !== agentId || etag === null ||
        (known?.revision !== undefined && (etag < known.revision ||
          (etag === known.revision && model !== known.model)))) {
      throw new Error('Unable to verify the current agent revision');
    }
    return { model, revision: etag };
  }

  /** Read one shared agent choice without rediscovering runtimes or refreshing the whole directory. */
  async refreshAgentModel(agentId: string): Promise<string | null> {
    const generation = this.endpointGeneration;
    const order = ++this.modelOrder;
    const snapshot = await withModelDeadline(5000, signal => this.readAgentModel(agentId, signal));
    if (generation !== this.endpointGeneration || (this.profileModels.get(agentId)?.order ?? 0) > order) return null;
    this.profileModels.set(agentId, { ...snapshot, order });
    return snapshot.model;
  }

  /**
   * Persist the agent's default model so a new session starts from the model
   * the person picked in chat. Separate from `updateAgentProfile` because that
   * payload is validated to four fields only.
   */
  async setAgentModel(agentId: string, model: string): Promise<void> {
    const generation = this.endpointGeneration;
    const revision = await withModelDeadline(8000, async signal => {
      const current = await this.readAgentModel(agentId, signal);
      if (generation !== this.endpointGeneration || signal.aborted) throw new Error('CueMesh endpoint changed');
      const saved = await this.requestJson<{ id?: string; model?: string }>(`/api/v1/agents/${encodeURIComponent(agentId)}`, {
        method: 'PATCH', signal, redirect: 'error',
        extraHeaders: { 'If-Match': `"${current.revision}"` },
        jsonBody: { model },
      });
      if (saved.data?.id !== agentId || saved.data?.model !== model ||
          saved.etag === null || saved.etag <= current.revision) {
        throw new Error('Agent model was not confirmed');
      }
      return saved.etag;
    });
    if (generation !== this.endpointGeneration || revision < (this.profileModels.get(agentId)?.revision ?? 0)) {
      throw new Error('Agent model was not confirmed');
    }
    this.profileModels.set(agentId, { model, revision, order: ++this.modelOrder });
  }

  async updateAgentProfile(
    agentId: string,
    profile: { name: string; avatar: string; description: string; instructions: string },
  ): Promise<void> {
    const generation = this.endpointGeneration;
    const current = await this.requestJson<Record<string, unknown>>(
      `/api/v1/agents/${encodeURIComponent(agentId)}`,
    );
    if (generation !== this.endpointGeneration || current.data?.id !== agentId || current.etag === null) {
      throw new Error('Unable to verify the current agent revision');
    }
    await this.requestJson(`/api/v1/agents/${encodeURIComponent(agentId)}`, {
      method: 'PATCH',
      extraHeaders: { 'If-Match': `"${current.etag}"` },
      jsonBody: profile,
    });
  }

  async listDccInstances(): Promise<CueMeshDccGatewayInstance[]> {
    const { data } = await this.requestJson<{ instances?: CueMeshDccGatewayInstance[] }>(
      '/api/v1/dcc/instances',
    );
    return Array.isArray(data?.instances) ? data.instances : [];
  }

  async listSessions(): Promise<CueMeshRawSession[]> {
    const { data } = await this.requestJson<{ sessions?: CueMeshRawSession[] }>('/api/v1/sessions');
    return Array.isArray(data?.sessions) ? data.sessions : [];
  }

  async listRuns(): Promise<CueMeshRunRecord[]> {
    const revision = this.getConnectionRevision();
    const { data } = await this.requestJson<{ runs?: CueMeshRunRecord[] }>('/api/v1/runs');
    if (revision !== this.getConnectionRevision()) throw new EngineSelectionError('stale');
    return Array.isArray(data?.runs) ? data.runs.map(run => checkRunExecution(this, run)) : [];
  }

  async createSession(
    agentId: string,
    meta?: {
      title?: string;
      projectDir?: string;
      gitBranch?: string;
      worktreePath?: string;
    },
  ): Promise<CueMeshRawSession> {
    const body: Record<string, unknown> = { agent_id: agentId };
    if (meta?.title?.trim()) body.title = meta.title.trim();
    if (meta?.projectDir?.trim()) body.project_dir = meta.projectDir.trim();
    if (meta?.gitBranch?.trim()) body.git_branch = meta.gitBranch.trim();
    if (meta?.worktreePath?.trim()) body.worktree_path = meta.worktreePath.trim();
    const { data } = await this.requestJson<CueMeshRawSession>('/api/v1/sessions', {
      method: 'POST',
      jsonBody: body,
    });
    return data;
  }

  async updateSessionMeta(
    sessionId: string,
    meta: {
      title?: string;
      pinned?: boolean;
      archived?: boolean;
      projectDir?: string;
      gitBranch?: string;
      worktreePath?: string;
      threadKind?: 'chat' | 'voice';
      hasVoice?: boolean;
    },
  ): Promise<CueMeshRawSession> {
    const body: Record<string, unknown> = {};
    if (meta.title !== undefined) body.title = meta.title;
    if (meta.pinned !== undefined) body.pinned = meta.pinned;
    if (meta.archived !== undefined) body.archived = meta.archived;
    if (meta.projectDir !== undefined) body.project_dir = meta.projectDir;
    if (meta.gitBranch !== undefined) body.git_branch = meta.gitBranch;
    if (meta.worktreePath !== undefined) body.worktree_path = meta.worktreePath;
    if (meta.threadKind !== undefined) body.thread_kind = meta.threadKind;
    if (meta.hasVoice !== undefined) body.has_voice = meta.hasVoice;
    const { data } = await this.requestJson<CueMeshRawSession>(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}`,
      {
        method: 'PATCH',
        jsonBody: body,
      },
    );
    return data;
  }

  async getSessionMeta(
    sessionId: string,
    signal?: AbortSignal,
    timeoutMs = 10_000,
  ): Promise<CueMeshRawSession> {
    const requestPromise = this.requestJson<CueMeshRawSession>(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}`,
      signal ? { signal } : undefined,
    ).then(({ data }) => data);

    if (timeoutMs <= 0 && !signal) {
      return requestPromise;
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    const deadlinePromise = new Promise<never>((_, reject) => {
      if (signal?.aborted) {
        reject(signal.reason instanceof Error ? signal.reason : new Error('Session metadata request aborted'));
        return;
      }
      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          reject(new Error(`Session metadata request timed out after ${timeoutMs}ms`));
        }, timeoutMs);
      }
      if (signal) {
        onAbort = () => {
          reject(signal.reason instanceof Error ? signal.reason : new Error('Session metadata request aborted'));
        };
        signal.addEventListener('abort', onAbort, { once: true });
      }
    });

    try {
      return await Promise.race([requestPromise, deadlinePromise]);
    } catch (error) {
      // Prevent an unhandled rejection if the underlying transport ignores AbortSignal and rejects later.
      void requestPromise.catch(() => {});
      throw error;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      if (signal && onAbort) signal.removeEventListener('abort', onAbort);
    }
  }

  async deleteSession(sessionId: string): Promise<void> {
    await this.requestJson(`/api/v1/sessions/${encodeURIComponent(sessionId)}`, {
      method: 'DELETE',
    });
  }

  async searchSessions(params: {
    query?: string;
    agentId?: string;
    limit?: number;
    includeArchived?: boolean;
  }): Promise<
    Array<{
      session_id: string;
      agent_id: string;
      title: string;
      thread_kind?: string | null;
      has_voice?: boolean;
      project_dir?: string | null;
      updated_at: string;
      matched_snippets: Array<{
        message_id?: string;
        seq?: number;
        role: string;
        snippet: string;
        created_at?: string;
      }>;
    }>
  > {
    const qs = new URLSearchParams();
    if (params.query?.trim()) qs.set('q', params.query.trim());
    if (params.agentId?.trim()) qs.set('agent_id', params.agentId.trim());
    if (params.limit) qs.set('limit', String(params.limit));
    if (params.includeArchived) qs.set('include_archived', 'true');
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    try {
      const { data } = await this.requestJson<{
        sessions?: Array<{
          session_id: string;
          agent_id: string;
          title: string;
          thread_kind?: string | null;
          has_voice?: boolean;
          project_dir?: string | null;
          updated_at: string;
          matched_snippets?: Array<{
            message_id?: string;
            seq?: number;
            role: string;
            snippet: string;
            created_at?: string;
          }>;
        }>;
      }>(`/api/v1/sessions/search${suffix}`);
      return (data?.sessions ?? []).map((item) => ({
        ...item,
        matched_snippets: Array.isArray(item.matched_snippets) ? item.matched_snippets : [],
      }));
    } catch {
      // Graceful fallback against older CueMesh builds without /sessions/search:
      const sessions = await this.listSessions().catch(() => []);
      const q = (params.query ?? '').trim().toLowerCase();
      return sessions
        .filter((s) => {
          if (params.agentId && s.agent_id !== params.agentId) return false;
          if (!q) return true;
          return (
            (s.title || '').toLowerCase().includes(q) ||
            s.id.toLowerCase().includes(q) ||
            (s.project_dir || '').toLowerCase().includes(q)
          );
        })
        .slice(0, params.limit ?? 20)
        .map((s) => ({
          session_id: s.id,
          agent_id: s.agent_id,
          title: s.title || s.id,
          thread_kind: s.thread_kind ?? null,
          has_voice: Boolean(s.has_voice),
          project_dir: s.project_dir ?? null,
          updated_at: s.updated_at,
          matched_snippets: [],
        }));
    }
  }

  async getSessionContextDigest(
    sessionId: string,
    opts?: { limit?: number; maxChars?: number },
  ): Promise<{
    session_id: string;
    title: string;
    agent_id?: string;
    thread_kind?: string | null;
    message_count: number;
    formatted_digest: string;
  }> {
    const qs = new URLSearchParams();
    if (opts?.limit) qs.set('limit', String(opts.limit));
    if (opts?.maxChars) qs.set('max_chars', String(opts.maxChars));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    try {
      const { data } = await this.requestJson<{
        session_id: string;
        title?: string;
        agent_id?: string;
        thread_kind?: string | null;
        message_count?: number;
        formatted_digest?: string;
      }>(`/api/v1/sessions/${encodeURIComponent(sessionId)}/context${suffix}`);
      if (data?.formatted_digest) {
        return {
          session_id: data.session_id || sessionId,
          title: data.title || sessionId,
          agent_id: data.agent_id,
          thread_kind: data.thread_kind ?? null,
          message_count: data.message_count ?? 0,
          formatted_digest: data.formatted_digest,
        };
      }
    } catch {
      // Fallback to raw session messages if /context is unavailable.
    }
    const hist = await this.getSessionMessages(sessionId).catch(() => ({
      messages: [],
      event_cursor: -1,
    }));
    const filtered = hist.messages
      .filter((m) => {
        if (m.role !== 'user' && m.role !== 'assistant') return false;
        const c = m.content || '';
        return (
          c.trim().length > 0 &&
          !c.includes('[Proactive Check-in') &&
          !c.includes('World Sensor Snapshot:') &&
          !c.includes('HEARTBEAT.md') &&
          !/^(?:assistant:\s*)?\[HEARTBEAT_OK\]$/i.test(c.trim())
        );
      })
      .slice(-(opts?.limit ?? 12));
    const maxChars = opts?.maxChars ?? 3600;
    const lines = filtered.map((m) => {
      const role = m.role === 'user' ? 'User' : 'Assistant';
      return `- ${role}: ${m.content.replace(/\s+/g, ' ').trim().slice(0, 320)}`;
    });
    return {
      session_id: sessionId,
      title: sessionId,
      message_count: filtered.length,
      formatted_digest: lines.join('\n').slice(0, maxChars),
    };
  }

  async cleanupEmptySessions(sessionIdsFallback?: string[]): Promise<{ deletedCount: number }> {
    try {
      const { data } = await this.requestJson<{ deleted_count?: number }>(
        '/api/v1/sessions/cleanup',
        {
          method: 'POST',
          jsonBody: {},
        },
      );
      if (typeof data?.deleted_count === 'number') {
        return { deletedCount: data.deleted_count };
      }
    } catch {
      // Graceful fallback: delete candidate empty sessions one by one.
    }
    let deletedCount = 0;
    for (const id of sessionIdsFallback ?? []) {
      try {
        await this.deleteSession(id);
        deletedCount++;
      } catch {
        // Ignore locked/missing sessions.
      }
    }
    return { deletedCount };
  }

  async forkSession(params: {
    sourceSessionId: string;
    targetAgentId: string;
    throughSeq?: number;
  }): Promise<CueMeshRawSession> {
    const key = makeIdempotencyKey();
    const body: Record<string, unknown> = {
      agent_id: params.targetAgentId,
      key,
    };
    if (params.throughSeq !== undefined) {
      body.through_seq = params.throughSeq;
    }
    const { data } = await this.requestJson<{ session: CueMeshRawSession }>(
      `/api/v1/sessions/${encodeURIComponent(params.sourceSessionId)}/fork`,
      {
        method: 'POST',
        extraHeaders: { 'Idempotency-Key': key },
        jsonBody: body,
      },
    );
    return data.session;
  }

  async getSessionMessages(
    sessionId: string,
    signal?: AbortSignal,
  ): Promise<CueMeshMessageHistory> {
    const { data } = await this.requestJson<CueMeshMessageHistory>(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/messages`,
      signal ? { signal } : undefined,
    );
    return {
      messages: sessionMessages(data?.messages, sessionId),
      event_cursor: typeof data?.event_cursor === 'number' ? data.event_cursor : -1,
    };
  }

  async discoverModelCatalog(
    agentId: string,
    sessionId?: string,
    backendOverride?: PersonalAgentBackend,
    refresh = false,
  ): Promise<SessionModelCatalog> {
    const runtime = this.modelRuntimes.get(agentId);
    if (!sessionId || !usesSessionModels(agentId, runtime)) {
      return this.queryModelCatalog(agentId, sessionId, backendOverride, refresh);
    }
    // A warm-up may take seconds. Share only concurrent reads with the same
    // provider scope and refresh intent, never results from a different
    // account, runtime, earlier point in a write, or non-forced background read.
    const identity = JSON.stringify([agentId, backendOverride, runtime?.provider,
      runtime?.access_mode, runtime?.type, runtime?.entrypoints?.acp]);
    const existing = this.catalogReads.get(sessionId);
    if (existing?.identity === identity && (existing.refresh || !refresh)) return existing.request;
    const request = this.queryModelCatalog(agentId, sessionId, backendOverride, refresh);
    this.catalogReads.set(sessionId, { identity, refresh, request });
    try {
      return await request;
    } finally {
      if (this.catalogReads.get(sessionId)?.request === request) this.catalogReads.delete(sessionId);
    }
  }

  private async queryModelCatalog(
    agentId: string, sessionId?: string, backendOverride?: PersonalAgentBackend,
    refresh = false,
  ): Promise<SessionModelCatalog> {
    const generation = this.endpointGeneration;
    const managed = usesSessionModels(agentId, this.modelRuntimes.get(agentId));
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<SessionModelCatalog>((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve(managed ? unavailableSessionModels() : {
          source: 'default', models: [], currentModel: '', efforts: [], currentEffort: '',
          tiers: [], currentTier: 'standard',
        });
      }, managed ? 20000 : 8000);
    });
    try {
      const catalog = await Promise.race([
        this.readModelCatalog(controller.signal, agentId, sessionId, backendOverride, refresh), deadline,
      ]);
      if (this.endpointGeneration !== generation) throw new Error('CueMesh endpoint changed');
      return catalog;
    } finally {
      clearTimeout(timer);
    }
  }

  private async readModelCatalog(
    signal: AbortSignal,
    agentId: string,
    sessionId?: string,
    backendOverride?: PersonalAgentBackend,
    refresh = false,
  ): Promise<SessionModelCatalog> {
    const generation = this.endpointGeneration;
    const runtime = this.modelRuntimes.get(agentId);
    const preferenceScope = await this.preferenceScope(agentId, sessionId, backendOverride);
    const assertCurrent = () => {
      signal.throwIfAborted();
      if (generation !== this.endpointGeneration) throw new Error('CueMesh endpoint changed');
    };
    assertCurrent();
    const remember = (
      catalog: SessionModelCatalog,
      backend = backendOverride as string | undefined,
      catalogBackendMatches = true,
    ) => {
      assertCurrent();
      const inferredBackend =
        backend ??
        (/codex/i.test(agentId)
          ? 'codex'
          : /claude/i.test(agentId)
            ? 'claude-code'
            : undefined);
      const modelValues = catalog.models.map((entry) => entry.value);
      const nonDefaultModels = modelValues.filter((value) => value !== 'default');
      const hasCodexCompatibleModel =
        inferredBackend?.trim().toLowerCase() === 'codex' &&
        nonDefaultModels.some(
          (value) => !isIncompatibleModelBackendPair(value, inferredBackend),
        );
      // A Claude-CLI runtime can still expose exclusively Anthropic options while a stale
      // `codex` backend override is passed in; avoid tagging its scope as `codex`.
      const effectiveBackend =
        inferredBackend?.trim().toLowerCase() === 'codex' &&
        !hasCodexCompatibleModel &&
        nonDefaultModels.length > 0 &&
        nonDefaultModels.every((value) => isIncompatibleModelBackendPair(value, inferredBackend))
          ? 'claude-code'
          : inferredBackend;
      const scope = preferenceScope && { ...preferenceScope, backend: effectiveBackend };
      if (scope) this.currentPreferenceScopes.add(scope);
      const saved = scope ? loadModelPreference(scope) : null;
      const accepted = (values: string[], ...candidates: (string | undefined | null)[]) =>
        candidates.find((value): value is string => !!value && values.includes(value)) ?? values[0];
      const profile = this.profileModels.get(agentId)?.model;
      const filterOverride = (value: string | undefined | null) =>
        hasCodexCompatibleModel &&
        (value === 'default' || isIncompatibleModelBackendPair(value, inferredBackend))
          ? undefined
          : value;
      const filterCatalogDefault = (value: string | undefined | null) =>
        catalogBackendMatches ? filterOverride(value) : value;
      const modelFallback = hasCodexCompatibleModel
        ? pickCompatibleModel(catalog.models, inferredBackend)
        : modelValues[0];
      const model =
        [
          // Ordinary runs share the confirmed agent choice across origins and sessions.
          filterOverride(profile),
          filterOverride(saved?.model),
          filterCatalogDefault(catalog.currentModel),
        ].find((value): value is string => !!value && modelValues.includes(value)) ?? modelFallback;
      const effort = accepted(catalog.efforts.map((entry) => entry.value),
        saved?.effort, catalog.currentEffort, 'medium');
      return {
        ...catalog,
        currentModel: model || 'default',
        currentEffort: effort || '',
        currentTier: accepted(catalog.tiers, saved?.tier, catalog.currentTier) || 'standard',
        ...(scope ? { preferenceScope: scope } : {}),
      };
    };
    const fromAgent = async () => {
      assertCurrent();
      const { data, models } = await this.agentRunOptions(agentId, signal);
      if (!models.length) return null;
      const rawEfforts = Array.isArray(data.efforts) ? data.efforts : [];
      const efforts = rawEfforts
        .map((entry) =>
          typeof entry === 'string'
            ? { value: entry, label: entry }
            : { value: String(entry?.value ?? ''), label: String(entry?.label ?? entry?.value ?? '') },
        )
        .filter((item) => Boolean(item.value));
      const tiers = data.tiers?.length ? data.tiers : ['standard'];
      return remember({
        source: 'run_options', models, currentModel: models[0].value,
        efforts, currentEffort: efforts.find((e) => e.value === 'medium')?.value || efforts[0]?.value || '',
        tiers, currentTier: tiers[0],
      });
    };

    const readSession = async () => {
      if (!sessionId || sessionId.startsWith('draft:')) return null;
      assertCurrent();
      const { data } = await this.requestJson<unknown>(
        `/api/v1/sessions/${encodeURIComponent(sessionId)}/acp-options${refresh ? '?refresh=true' : ''}`,
        { signal, redirect: 'error', cache: 'no-store' },
      );
      assertCurrent();
      const options = sessionModelCatalog(data, sessionId, agentId, runtime);
      if (!options || !preferenceScope) return null;
      // An ACP snapshot, including a committed routing group, wins over every local preference.
      this.currentPreferenceScopes.add(preferenceScope);
      return { ...options, preferenceScope };
    };

    if (usesSessionModels(agentId, runtime)) {
      const entry = runtime?.entrypoints?.acp;
      if (!preferenceScope || runtime?.access_mode === 'disabled' || entry?.configured === false) {
        return unavailableSessionModels();
      }
      try {
        return await readSession() ?? unavailableSessionModels();
      } catch {
        assertCurrent();
        return unavailableSessionModels();
      }
    }

    // 0. The server validates personal runs against the agent's ACP-advertised
    //    run-options, independent of the desktop's remembered runtime backend.
    //    A stale `backendOverride` (e.g. "codex" left over from a prior session)
    //    must not turn a Claude-CLI agent into a "CLI host" and replace its
    //    options with the local host model catalog, which the server then rejects
    //    with HTTP 400. Only the agent's identity decides whether host discovery
    //    takes priority; the remembered backend never does. `remember()` drops
    //    saved choices/tiers that are not in the authoritative run-options list.
    const isCliHostAgent =
      !agentId ||
      /codex|claude/i.test(agentId);
    if (!isCliHostAgent) {
      const options = await fromAgent().catch(() => null);
      if (options) return options;
    }

    // 1. Native Tauri host discovery (reads ~/.codex/config.toml `model_catalog_json` +
    //    `models_cache.json`, ~/.claude/settings.json, and loopback proxy `/models`).
    const nativeHostBackend = backendOverride === 'claude-code' || backendOverride === 'codex'
      ? backendOverride
      : undefined;
    assertCurrent();
    const nativeCatalog = nativeHostBackend
      ? await discoverHostModelsNative(nativeHostBackend)
      : null;
    if (nativeCatalog && Array.isArray(nativeCatalog.models) && nativeCatalog.models.length > 0) {
      const bk = backendOverride || nativeCatalog.backend || 'codex';
      const isCodex = bk === 'codex';
      const preferredDefault =

        (nativeCatalog.defaultModel &&
        nativeCatalog.models.some((m) => m.value === nativeCatalog.defaultModel)
          ? nativeCatalog.defaultModel
          : null) ||
        (isCodex
          ? nativeCatalog.models[0].value
          : nativeCatalog.models.find((m) => m.value === 'sonnet')?.value ||
            nativeCatalog.models.find((m) => m.value.includes('claude-sonnet'))?.value ||
            nativeCatalog.models[0].value);
      const efforts = Array.isArray(nativeCatalog.efforts) ? nativeCatalog.efforts : [];
      return remember({
        source: 'run_options',
        models: nativeCatalog.models,
        currentModel: preferredDefault,
        efforts,
        currentEffort: efforts.find((e) => e.value === 'medium')?.value || efforts[0]?.value || '',
        tiers: ['standard'],
        currentTier: 'standard',
      }, bk, !nativeCatalog.backend || nativeCatalog.backend === bk);
    }

    // 1. Query Studio Bridge unified model catalog (reads full ~/.claude/settings.json 70+ models + ~/.codex/models_cache.json + CueMesh run-options)
    try {
      const qs = backendOverride ? `?backend=${encodeURIComponent(backendOverride)}` : '';
      assertCurrent();
      const resp = await fetch(`${this.studioBridgeUrl}/api/models/catalog${qs}`, { signal });
      if (resp.ok) {
        const payload = (await resp.json()) as {
          backend?: PersonalAgentBackend;
          defaultModel?: string | null;
          models?: Array<{ value: string; label: string }>;
          efforts?: Array<{ value: string; label: string }>;
        };
        if (Array.isArray(payload.models) && payload.models.length > 0) {
          const isCodex = (backendOverride || payload.backend) === 'codex';

          const preferredDefault =
            (payload.defaultModel &&
            payload.models.some((m) => m.value === payload.defaultModel)
              ? payload.defaultModel
              : null) ||
            (isCodex
              ? payload.models[0].value
              : payload.models.find((m) => m.value === 'sonnet')?.value ||
                payload.models.find((m) => m.value.includes('claude-sonnet'))?.value ||
                payload.models[0].value);
          const efforts = Array.isArray(payload.efforts) ? payload.efforts : [];

          return remember({
            source: 'run_options',
            models: payload.models,
            currentModel: preferredDefault,
            efforts,
            currentEffort: efforts.find((e) => e.value === 'medium')?.value || efforts[0]?.value || '',
            tiers: ['standard'],
            currentTier: 'standard',
          }, backendOverride || payload.backend, !payload.backend || !backendOverride || payload.backend === backendOverride);
        }
      }
    } catch {
      // Fall through to direct CueMesh discovery
    }

    if (sessionId) {
      const session = await readSession().catch(() => null);
      if (session) return session;
    }

    if (isCliHostAgent && agentId) {
      const options = await fromAgent().catch(() => null);
      if (options) return options;
    }

    return {
      source: 'default',
      models: [{
        value: 'default',
        label:
          backendOverride === 'codex'
            ? 'Auto (Codex)'
            : backendOverride === 'claude-code'
              ? 'Auto (Claude Code)'
              : 'Auto (Runtime unavailable)',
      }],
      currentModel: 'default',
      efforts: [],
      currentEffort: '',
      tiers: ['standard'],
      currentTier: 'standard',
    };
  }

  private async writeSessionOption<T>(session: string, write: () => Promise<T>): Promise<T> {
    this.catalogReads.delete(session);
    try {
      return await write();
    } finally {
      this.catalogReads.delete(session);
    }
  }

  async setSessionAcpOption(sessionId: string, configId: string, value: string): Promise<unknown> {
    return this.writeSessionOption(sessionId, async () => {
      const { data } = await withModelDeadline(12_000, signal => this.requestJson(
        `/api/v1/sessions/${encodeURIComponent(sessionId)}/acp-options`, {
          method: 'PUT', signal, redirect: 'error', jsonBody: { configId, value },
        }));
      return data;
    });
  }

  /** A lost response can be reconciled with a single read. Never replay the mutation. */
  async changeSessionChoice(agent: string, session: string, configId: string, value: string) {
    const revision = this.endpointGeneration;
    const current = () => {
      if (revision !== this.endpointGeneration) throw new Error('CueMesh endpoint changed');
    };
    const runtime = this.modelRuntimes.get(agent);
    if (runtime?.access_mode === 'disabled' || runtime?.entrypoints?.acp?.configured === false) {
      throw new Error('Unavailable session runtime');
    }
    let receipt: unknown;
    try {
      receipt = await this.setSessionAcpOption(session, configId, value);
    } catch (error) {
      current();
      if (error instanceof Error && /CueMesh HTTP 4\d\d\b/.test(error.message)) throw error;
    }
    current();
    const acknowledged = receipt != null;
    if (!acknowledged) {
      const path = `/api/v1/sessions/${encodeURIComponent(session)}/acp-options`;
      const { data } = await withModelDeadline(8000, signal =>
        this.requestJson(path, { signal, redirect: 'error', cache: 'no-store' }));
      current();
      receipt = data;
    }
    const catalog = sessionModelCatalog(receipt, session, agent, this.modelRuntimes.get(agent));
    if (!catalog) throw new Error('Unconfirmed session options');
    // The CodeBuddy adapter can explicitly confirm a default toggle as a concrete level.
    // A read after a lost write cannot prove that resolution.
    const resolvedDefault = acknowledged && value === 'enabled' && configId === catalog.effortConfigId &&
      (runtime?.type === 'workbuddy' || agent === 'codebuddy') &&
      /^(minimal|low|medium|high|xhigh|max)$/.test(catalog.currentEffort);
    return { catalog, resolvedDefault };
  }

  /** Perform a native ACP option request for the workbench permission-mode sync. */
  async requestAcpOptions<T>(
    operation:
      | { kind: 'session_acp_options'; session_id: string }
      | { kind: 'set_session_acp_option'; session_id: string; config_id: string; value: string },
    baseUrl?: string,
  ): Promise<T> {
    const path = `/api/v1/sessions/${encodeURIComponent(operation.session_id)}/acp-options`;
    const requestJson = <R>(targetPath: string, init?: RequestInit & { jsonBody?: unknown; extraHeaders?: Record<string, string> }) =>
      baseUrl && baseUrl.replace(/\/$/, '') !== this.baseUrl
        ? this.requestJsonAt<R>(baseUrl.replace(/\/$/, '') + targetPath, targetPath, init)
        : this.requestJson<R>(targetPath, init);
    const init = { redirect: 'error', signal: AbortSignal.timeout(16_000), cache: 'no-store' } as const;
    if (operation.kind === 'session_acp_options') {
      const { data } = await requestJson<T>(path, init);
      return data;
    }
    return this.writeSessionOption(operation.session_id, async () => {
      const { data } = await requestJson<T>(path, {
        ...init, method: 'PUT',
        jsonBody: { configId: operation.config_id, value: operation.value },
      });
      return data;
    });
  }

  async getSessionImage(sessionId: string, id: string, signal: AbortSignal): Promise<SessionImage> {
    const { data } = await this.requestJson<SessionImage>(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/images/${encodeURIComponent(id)}`,
      { signal },
    );
    if (data?.id !== id) throw new Error('CueMesh returned a different reference image');
    return data;
  }

  async uploadSessionImage(params: {
    sessionId: string;
    name: string;
    mimeType: string;
    base64Data: string;
  }): Promise<{ id: string }> {
    const { data } = await this.requestJson<{ id: string }>(
      `/api/v1/sessions/${encodeURIComponent(params.sessionId)}/images`,
      {
        method: 'POST',
        jsonBody: {
          name: params.name,
          mime_type: params.mimeType,
          data: params.base64Data,
        },
      },
    );
    return data;
  }

  async startSessionRun(params: {
    sessionId: string;
    requestId?: string;
    agentId?: string;
    content: string;
    options?: Record<string, unknown>;
    capabilities?: CueMeshRunCapabilities;
    context?: Record<string, unknown>;
  }): Promise<CueMeshRunRecord> {
    const options = cueMeshRunOptions(params.options, params.capabilities, params);
    const key = params.requestId ?? makeIdempotencyKey();
    if (params.requestId !== undefined && !/^[a-zA-Z0-9_-]{16,96}$/.test(key)) throw new Error('Invalid request ID');
    if ('execution' in options) return startEngineRun(this, 'session', params, options, key);
    const body: Record<string, unknown> = {
      content: params.content,
      options,
    };
    if (params.context) {
      body.context = params.context;
    }
    const { data } = await this.requestJson<CueMeshRunRecord>(
      `/api/v1/sessions/${encodeURIComponent(params.sessionId)}/runs`,
      {
        method: 'POST',
        ...(params.requestId !== undefined && { redirect: 'error' as const, signal: AbortSignal.timeout(15_000) }),
        extraHeaders: { 'Idempotency-Key': key },
        jsonBody: body,
      },
    );
    return checkStandardRun(data);
  }

  private async readSessionReview(sessionId: string, agentId: string) {
    const { data } = await this.requestJson<RunResume>(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/resume`, {
        signal: AbortSignal.timeout(10_000), redirect: 'error', cache: 'no-store',
      },
    );
    return { snapshot: data, pending: reviewRunIds(data, sessionId, agentId) };
  }

  async getUnresolvedRuns(sessionId: string, agentId: string) {
    return (await this.readSessionReview(sessionId, agentId)).pending;
  }

  async sessionActivityState(sessionId: string, agentId: string) {
    return (await this.sessionActivity(sessionId, agentId)).state;
  }

  async sessionActivity(sessionId: string, agentId: string) {
    const { snapshot, pending } = await this.readSessionReview(sessionId, agentId);
    if (pending.length) return { state: 'needs_reconciliation' as const, runId: null };
    if (!Array.isArray(snapshot.active_tasks) || !Array.isArray(snapshot.pending_approval_ids) ||
        snapshot.truncated?.unresolved_run_ids !== false || snapshot.truncated.active_tasks !== false ||
        snapshot.truncated.pending_approval_ids !== false) return { state: 'unverified' as const, runId: null };
    if (snapshot.pending_approval_ids.length) return { state: 'awaiting_approval' as const, runId: null };
    const [task] = snapshot.active_tasks as Array<{ id?: unknown; status?: string; kind?: string }>;
    const runId = snapshot.active_tasks.length === 1 && task?.status === 'running' &&
      task.kind === 'prompt' && typeof task.id === 'string' && /^[\w-]{1,160}$/.test(task.id) ? task.id : null;
    return { state: snapshot.active_tasks.length ? 'busy' as const : 'idle' as const, runId };
  }

  /** Only the interruption the user reviewed may be acknowledged. Never resubmit a prompt here. */
  async confirmRunReview(sessionId: string, agentId: string, runId: string, current: () => boolean) {
    const revision = this.getConnectionRevision();
    const active = () => revision === this.getConnectionRevision() && current();
    if (!active()) throw new Error('Session changed');
    // Choose the host's documented operation before sending a write. Never
    // change routes in response to an authentication or permission failure.
    const host = this.bearerToken ? null : await getCueMeshHostStatus();
    let local = isLocalSessionReview(host, this.baseUrl);
    if (!host && !this.bearerToken && typeof window !== 'undefined' &&
        window.location?.origin === this.baseUrl && /^http:\/\/127\.0\.0\.1:\d+$/.test(this.baseUrl)) {
      if (!active()) throw new Error('Session changed');
      const { data } = await this.requestJson<Record<string, unknown>>('/api/v1/daemon/status', {
        redirect: 'error', signal: AbortSignal.timeout(5_000),
      });
      local = isEmbeddedReviewHost(data, this.baseUrl);
    }
    if (!active()) throw new Error('Session changed');
    const { pending, snapshot } = await this.readSessionReview(sessionId, agentId);
    if (!active()) throw new Error('Session changed');
    if (pending[0] !== runId) return pending;
    const root = `/api/v1/sessions/${encodeURIComponent(sessionId)}`;
    const note = 'Operator reviewed this interrupted run in DCC Buddy.';
    const options = { method: 'POST', redirect: 'error' as const, signal: AbortSignal.timeout(10_000) };
    if (local) {
      if (!singleReviewOnly(snapshot)) throw new SessionReviewBusy();
      const { data } = await this.requestJson<{ ok: boolean; session_id: string; run_id?: string; acknowledged_runs: number }>(
        root + '/reconcile', { ...options, jsonBody: { note, run_id: runId } },
      );
      if (!active() || data?.session_id !== sessionId || data.ok !== true || data.acknowledged_runs !== 1 ||
          (data.run_id !== undefined && data.run_id !== runId)) {
        throw new Error('Unconfirmed review receipt');
      }
    } else {
      const resolution = 'verified_safe_to_continue';
      const { data } = await this.requestJson<{ session_id: string; run_id: string; resolution: string }>(
        root + '/reconciliations/' + encodeURIComponent(runId), { ...options, jsonBody: { resolution, note } },
      );
      if (!active() || data?.session_id !== sessionId || data?.run_id !== runId || data?.resolution !== resolution) {
        throw new Error('Unconfirmed review receipt');
      }
    }
    const remaining = await this.getUnresolvedRuns(sessionId, agentId);
    if (!active() || remaining.includes(runId)) throw new Error('Unconfirmed review result');
    return remaining;
  }

  async resetSession(
    sessionId: string,
    note = 'Start fresh: operator reset session context',
  ): Promise<{ ok: boolean; acknowledged_runs: number; reset_at?: string }> {
    const { data } = await this.requestJson<{
      ok?: boolean;
      acknowledged_runs?: number;
      reset_at?: string;
    }>(`/api/v1/sessions/${encodeURIComponent(sessionId)}/reset`, {
      method: 'POST',
      jsonBody: { note },
    });
    if (data?.ok === false) {
      throw new Error('Session reset was rejected by CueMesh');
    }
    return {
      ok: true,
      acknowledged_runs: typeof data?.acknowledged_runs === 'number' ? data.acknowledged_runs : 0,
      reset_at: data?.reset_at,
    };
  }

  async getSessionProvenance(sessionId: string): Promise<CueMeshSessionProvenanceResponse> {
    const { data } = await this.requestJson<CueMeshSessionProvenanceResponse>(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/provenance`,
    );
    return {
      session_id: data?.session_id ?? sessionId,
      bound: Boolean(data?.bound),
      provenance: data?.provenance ?? null,
    };
  }

  async evaluateSessionAdmission(
    sessionId: string,
    body: {
      surface?: CueMeshAdmissionSurface;
      message?: CueMeshAdmissionMessage;
      state_override?: CueMeshAdmissionState;
    } = {},
  ): Promise<CueMeshAdmissionResponse> {
    const { data } = await this.requestJson<CueMeshAdmissionResponse>(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/admit`,
      {
        method: 'POST',
        jsonBody: body,
      },
    );
    return data;
  }

  async getCodexWarmPoolStatus(): Promise<CueMeshCodexWarmPoolStatus> {
    const { data } = await this.requestJson<CueMeshCodexWarmPoolStatus>(
      '/api/v1/codex/warm-pool',
    );
    return {
      enabled: Boolean(data?.enabled),
      active_warm_sessions:
        typeof data?.active_warm_sessions === 'number' ? data.active_warm_sessions : 0,
      max_warm_sessions: typeof data?.max_warm_sessions === 'number' ? data.max_warm_sessions : 0,
      idle_ttl_secs: typeof data?.idle_ttl_secs === 'number' ? data.idle_ttl_secs : 0,
      session_ids: Array.isArray(data?.session_ids) ? data.session_ids : [],
    };
  }

  async listSessionApprovals(
    sessionId: string,
    toolContext?: Pick<ApprovalToolContext, 'snapshot'>,
  ): Promise<CueMeshPendingApproval[]> {
    const { data } = await this.requestJson<{ session_id?: string; approvals?: CueMeshPendingApproval[] }>(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/approvals`,
    );
    if ((data?.session_id && data.session_id !== sessionId) || !Array.isArray(data?.approvals) ||
        data.approvals.some(a => !a || a.session_id !== sessionId || !a.run_id || !a.approval_id || !Array.isArray(a.options))) {
      throw new Error('Invalid session approval snapshot');
    }
    const approvals = data.approvals;
    return approvals.map((approval) => {
      const { native_command_identified: _untrustedNativeCommandIdentified, ...safeApproval } = approval;
      const commandExecution = parseCommandExecutionIdentity(safeApproval.command_execution);
      const description = resolveApprovalDescription({
        title: safeApproval.title,
        detail: safeApproval.detail,
        callId: safeApproval.call_id,
        events: toolContext?.snapshot(),
        runId: safeApproval.run_id,
        sessionId: safeApproval.session_id || sessionId,
        approvalKind: safeApproval.approval_kind,
        commandExecution,
        t: (key, fallback) => i18n.t(key, fallback),
      }, safeApproval.options);
      return {
        ...safeApproval,
        ...(commandExecution ? { command_execution: commandExecution } : {}),
        title: description.title,
        detail: description.detail,
        ...(isNativeCommandApprovalTitle(description.title) && description.identified
          ? { native_command_identified: true }
          : {}),
      };
    });
  }

  async decideRunApproval(
    runId: string,
    approvalId: string,
    optionId: string,
    sessionId?: string,
  ): Promise<{ session_id?: string; run_id: string; approval_id: string; option_id: string; status: string } | null> {
    const revision = this.getConnectionRevision();
    const { data } = await this.requestJson<{
      session_id?: string;
      run_id: string;
      approval_id: string;
      option_id: string;
      status: string;
    }>(
      `/api/v1/runs/${encodeURIComponent(runId)}/approvals/${encodeURIComponent(approvalId)}`,
      {
        method: 'POST',
        jsonBody: { option_id: optionId, ...(sessionId && { session_id: sessionId }) },
      },
    );
    if (revision !== this.getConnectionRevision()) throw new Error('Approval connection changed');
    return data;
  }

  async getRun(runId: string, signal?: AbortSignal): Promise<CueMeshRunRecord> {
    const admitted = readAdmittedRun(this, runId, signal);
    if (admitted) return admitted;
    const revision = this.getConnectionRevision();
    const { data } = await this.requestJson<CueMeshRunRecord>(
      `/api/v1/runs/${encodeURIComponent(runId)}`,
      { signal },
    );
    if (revision !== this.getConnectionRevision()) throw new EngineSelectionError('stale');
    return checkRunExecution(this, data, runId);
  }

  /** Submit one durable follow-up to the exact running task. Never retries this POST. */
  async submitRunInput(
    runId: string,
    content: string,
    idempotencyKey: string,
  ): Promise<CueMeshRunInputReceipt> {
    const path = `/api/v1/runs/${encodeURIComponent(runId)}/inputs`;
    try {
      const { data } = await this.requestJson<unknown>(path, {
        method: 'POST',
        jsonBody: { content, idempotency_key: idempotencyKey },
      });
      const value = data as Partial<CueMeshRunInputReceipt> | null;
      if (!value || value.run_id !== runId || typeof value.input_id !== 'string' ||
          !value.input_id.trim() ||
          (value.outcome !== undefined && !['queued', 'steered', 'refused'].includes(value.outcome))) {
        throw new Error('CueMesh returned an unconfirmed run-input receipt');
      }
      return value as CueMeshRunInputReceipt;
    } catch (error) {
      if (error instanceof Error && /CueMesh HTTP (404|405|501)\b/.test(error.message)) {
        throw new RunInputUnsupportedError();
      }
      throw error;
    }
  }

  /**
   * Read-only lookup of structured command receipts for a run.
   * Returns an explicit `unsupported` result on HTTP 404/501 without throwing
   * fake failures or falling back to local execution.
   */
  async getRunCommands(
    runId: string,
    opts?: { commandId?: string; attempt?: number; signal?: AbortSignal },
  ): Promise<RunCommandsResult> {
    const qs = new URLSearchParams();
    if (opts?.commandId !== undefined) qs.set('command_id', opts.commandId);
    if (opts?.attempt !== undefined) qs.set('attempt', String(opts.attempt));
    const suffix = qs.toString();
    const path = `/api/v1/runs/${encodeURIComponent(runId)}/commands${suffix ? `?${suffix}` : ''}`;
    const resp = await fetch(`${this.baseUrl}${path}`, {
      method: 'GET',
      credentials: 'include',
      headers: this.headers(false),
      signal: opts?.signal,
    });
    if (resp.status === 404 || resp.status === 501) {
      const reason = `Server does not expose command receipts (HTTP ${resp.status})`;
      return {
        status: 'unsupported',
        httpStatus: resp.status,
        capability: unsupportedReceiptCapability(reason),
        reason,
      };
    }
    if (!resp.ok) {
      // A service error may contain command text or an artifact grant.
      throw new Error(`CueMesh HTTP ${resp.status} (command receipts)`);
    }
    const parsed: unknown = await resp.json().catch(() => null);
    const data = parseRunCommandsResponse(parsed, runId);
    if (!data || data.commands.some((row) =>
      (opts?.commandId !== undefined && row.command_id !== opts.commandId) ||
      (opts?.attempt !== undefined && row.attempt !== opts.attempt))) {
      const reason = 'Server returned an unsupported command receipts payload';
      return {
        status: 'unsupported',
        httpStatus: resp.status,
        capability: unsupportedReceiptCapability(reason),
        reason,
      };
    }
    return { status: 'ok', data };
  }

  async cancelRun(runId: string): Promise<void> {
    await this.requestJson(`/api/v1/runs/${encodeURIComponent(runId)}/cancel`, {
      method: 'POST',
      jsonBody: {},
    });
  }

  async getSessionEvents(sessionId: string, after: number, signal?: AbortSignal): Promise<CueMeshEventPage> {
    const { data } = await this.requestJson<CueMeshEventPage & { session_id?: string }>(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/events.json?after=${after}`, { signal },
    );
    if (!Array.isArray(data?.events) || !Number.isSafeInteger(data.next_after)) {
      throw new Error('CueMesh returned an invalid event cursor');
    }
    if (data.session_id !== undefined && data.session_id !== sessionId) {
      throw new Error('CueMesh returned a different session');
    }
    return { events: data.events, next_after: data.next_after };
  }

  watchSessionRun(params: LiveRunOptions & {
    sessionId: string;
    initialCursor: number;
    onEvents: (events: CueMeshPromptEvent[], nextCursor: number, snapshots?: CueMeshRawMessage[]) => void;
    onReconnecting?: (reconnecting: boolean) => void;
  }): Promise<CueMeshRunRecord> {
    return withLiveExecution(params, async (report) => {
      const watchController = new AbortController();
      const onCallerAbort = () => watchController.abort();
      if (params.signal.aborted) watchController.abort();
      else params.signal.addEventListener('abort', onCallerAbort, { once: true });
      const idleWatchdog = new AcpIdleWatchdog(() => watchController.abort());
      let cursor = params.initialCursor;
      let terminalRun: CueMeshRunRecord | null = null;
      let consecutiveReplays = 0;
      let tick = 0;
      let failures = 0;
      const connection = this.getConnectionRevision();
      const wait = (delay: number) => new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          watchController.signal.removeEventListener('abort', done);
          resolve();
        };
        const timer = setTimeout(done, delay);
        watchController.signal.addEventListener('abort', done, { once: true });
      });
      let lastKnownRun: CueMeshRunRecord | null = null;
      const isAbortError = (error: unknown): boolean =>
        error instanceof Error && error.name === 'AbortError';
      // A HTTP abort can race with a freshly completed backend run; confirm the
      // authoritative status before reporting a timeout or cancellation.
      const confirmRunStatus = async (): Promise<CueMeshRunRecord | null> => {
        if (connection !== this.getConnectionRevision()) return null;
        try {
          const run = await this.getRun(params.runId, AbortSignal.timeout(3000));
          assertRunOwner(run, params.runId, params.sessionId);
          return run;
        } catch {
          return null;
        }
      };
      const terminalStatus = (run: CueMeshRunRecord | null): CueMeshRunRecord | null =>
        run && ['completed', 'failed', 'cancelled'].includes(run.status) ? run : null;
      try {
        while (!watchController.signal.aborted) {
          const sawTerminalBefore = terminalRun !== null;
          if (this.getConnectionRevision() !== connection) throw new Error('CueMesh connection changed');
          let page: ReturnType<typeof readEventPage<CueMeshPromptEvent>>;
          let run: CueMeshRunRecord;
          let matching: CueMeshPromptEvent[];
          let snapshots: CueMeshRawMessage[] | undefined;
          let catchingUp: boolean;
          try {
            const checkRun = failures > 0 || tick % 3 === 0 || terminalRun !== null || lastKnownRun?.status !== 'running';
            const [snapshot, raw] = await Promise.all([
              checkRun ? this.getRun(params.runId, watchController.signal) : Promise.resolve(lastKnownRun!),
              this.getSessionEvents(params.sessionId, cursor, watchController.signal),
            ]);
            if (watchController.signal.aborted) break;
            if (this.getConnectionRevision() !== connection) throw new Error('CueMesh connection changed');
            assertRunOwner(snapshot, params.runId, params.sessionId);
            page = readEventPage(cursor, raw, params.sessionId, consecutiveReplays);
            catchingUp = raw.events.length >= eventPageLimit;
            matching = page.events.filter(ev => belongsToRun(ev, params.runId, params.sessionId));
            // A cached running snapshot must not revive a late tool on a terminal run.
            const confirm = !checkRun && matching.some(event =>
              event.event_type === 'prompt.tool.started' || event.event_type === 'prompt.tool.updated');
            run = confirm ? await this.getRun(params.runId, watchController.signal) : snapshot;
            assertRunOwner(run, params.runId, params.sessionId);
            if (matching.some(isAssistantSnapshot) && !watchController.signal.aborted &&
                this.getConnectionRevision() === connection) {
              snapshots = (await this.getSessionMessages(params.sessionId, watchController.signal)).messages;
            }
          } catch (error) {
            if (watchController.signal.aborted || isAbortError(error)) break;
            const transient = error instanceof Error &&
              (/^CueMesh HTTP (429|5\d\d)\b/.test(error.message) ||
                (error instanceof TypeError && /fetch|network/i.test(error.message)));
            if (!transient || failures >= 3) throw error;
            report([], 'disconnected');
            if (failures === 0) params.onReconnecting?.(true);
            await wait(250 * 2 ** failures++);
            continue;
          }
          if (watchController.signal.aborted) break;
          if (this.getConnectionRevision() !== connection) throw new Error('CueMesh connection changed');
          if (failures) params.onReconnecting?.(false);
          failures = 0;
          lastKnownRun = run;
          tick += 1;
          cursor = page.next_after;
          if (run.status === 'completed' || run.status === 'failed' || run.status === 'cancelled') {
            terminalRun = run;
          }
          if (page.replay) {
            await wait(Math.min(100 * 2 ** consecutiveReplays++, 1000));
            continue;
          }
          consecutiveReplays = 0;
          report(matching, terminalRun?.status ?? run.status, catchingUp);
          if (matching.length > 0) {
            idleWatchdog.observe(matching);
            params.onEvents(matching, cursor, snapshots);
          }
          if (!terminalRun && !catchingUp) idleWatchdog.arm();
          if (catchingUp) continue;
          if (terminalRun && sawTerminalBefore) {
            return terminalRun;
          }
          if (terminalRun) {
            continue;
          }
          if (watchController.signal.aborted) break;
          await wait(70);
        }
        // An explicit user stop stays cancelled; a watchdog expiry reconciles
        // with the backend first so a racing completion is never reported as a
        // timeout, and a still-running backend prompt is never auto-replayed.
        const confirmed = await confirmRunStatus();
        const confirmedTerminal = terminalStatus(confirmed);
        if (confirmedTerminal) return confirmedTerminal;
        if (params.signal.aborted && !idleWatchdog.expired) {
          return { id: params.runId, session_id: params.sessionId, status: 'cancelled' };
        }
        if (confirmed && !['completed', 'failed', 'cancelled'].includes(confirmed.status)) {
          if (!params.signal.aborted && connection === this.getConnectionRevision()) {
            try {
              await this.cancelRun(params.runId);
            } catch {
              // Best-effort cancellation; the backend still owns the running prompt.
            }
          }
          return {
            id: params.runId,
            session_id: params.sessionId,
            status: 'failed',
            error: 'needs_reconciliation: CueMesh prompt timed out after a period of inactivity; backend run status unconfirmed, inspect before continuing',
          };
        }
        return {
          id: params.runId,
          session_id: params.sessionId,
          status: 'failed',
          error: 'needs_reconciliation: CueMesh prompt timed out after a period of inactivity; backend run status unconfirmed, inspect before continuing',
        };
      } finally {
        idleWatchdog.dispose();
        params.signal.removeEventListener('abort', onCallerAbort);
      }
    });
  }

  async assignSubagent(params: {
    sessionId: string;
    agentId: string;
    label: string;
    task: string;
    instructions?: string;
    skillIds?: string[];
  }): Promise<unknown> {
    const key = makeIdempotencyKey();
    const { data } = await this.requestJson(
      `/api/v1/sessions/${encodeURIComponent(params.sessionId)}/subagents/assign`,
      {
        method: 'POST',
        extraHeaders: { 'Idempotency-Key': key },
        jsonBody: {
          key,
          recipient: {
            agent_id: params.agentId,
            label: params.label,
            task: params.task,
            instructions: params.instructions ?? '',
            skill_ids: params.skillIds ?? [],
          },
        },
      },
    );
    return data;
  }

  async listBots(): Promise<CueMeshBotJob[]> {
    const { data } = await this.requestJson<{ bots?: CueMeshBotJob[] }>('/api/v1/bots');
    return Array.isArray(data?.bots) ? data.bots : [];
  }

  // ============================================================================
  // Shared IM Bot Channel Bindings (WeCom / WeChat / Feishu / DingTalk / Webhook)
  // ============================================================================

  readLocalBotBindings(): BotChannelBinding[] {
    if (typeof window === 'undefined') return [];
    try {
      const raw = window.localStorage.getItem('dcc_buddy_bot_bindings_v1');
      if (raw === null) return [];
      const rows = publicBotBindings(JSON.parse(raw));
      if (JSON.stringify(rows) !== raw) this.writeLocalBotBindings(rows);
      return rows;
    } catch {
      // An unreadable legacy cache may still contain private settings.
      this.writeLocalBotBindings([]);
      return [];
    }
  }

  writeLocalBotBindings(bindings: BotChannelBinding[]): BotChannelBinding[] {
    const rows = publicBotBindings(bindings);
    if (typeof window === 'undefined') return rows;
    try {
      window.localStorage.setItem('dcc_buddy_bot_bindings_v1', JSON.stringify(rows));
    } catch {
      try {
        window.localStorage.removeItem('dcc_buddy_bot_bindings_v1');
      } catch {
        // Storage may be disabled. Never return the unfiltered input.
      }
    }
    return rows;
  }

  async listBotBindings(nativeBindings?: BotChannelBinding[] | null): Promise<BotChannelBinding[]> {
    const byId = new Map<string, BotChannelBinding>();
    const addAll = (items: BotChannelBinding[]) => {
      for (const item of items) {
        if (item?.id) byId.set(item.id, item);
      }
    };

    // A successful native read owns the entire local list, including an empty one.
    // Never union a deleted grant back in from a previous account or Studio.
    if (Array.isArray(nativeBindings)) return this.writeLocalBotBindings(nativeBindings);
    addAll(this.readLocalBotBindings());

    try {
      const resp = await fetch(`${this.studioBridgeUrl}/api/bot-bindings`);
      if (resp.ok) {
        const body = (await resp.json()) as { bindings?: BotChannelBinding[] };
        if (Array.isArray(body.bindings)) {
          byId.clear();
          addAll(body.bindings);
        }
      }
    } catch {
      // Studio bridge optional in pure Tauri + embedded CueMesh mode
    }

    try {
      const { data } = await this.requestJson<{
        channels?: Array<{
          id: string;
          type: string;
          route?: { default_agent?: string; platform?: ImBotPlatform; bot_name?: string };
          status?: { configured?: boolean };
        }>;
      }>('/api/v1/channels');
      for (const ch of data?.channels ?? []) {
        if (byId.has(ch.id)) continue;
        const resolvedPlatform: ImBotPlatform =
          ch.route?.platform ||
          (ch.type === 'wecom'
            ? 'wecom'
            : ch.type === 'wechat'
              ? 'wechat'
              : ch.type === 'dingtalk'
                ? 'dingtalk'
                : 'feishu');
        byId.set(ch.id, {
          id: ch.id,
          agentId: ch.route?.default_agent || 'voxy-lead',
          platform: resolvedPlatform,
          botName: ch.route?.bot_name || ch.id,
          cuemeshChannelId: ch.id,
          enabled: Boolean(ch.status?.configured ?? true),
          autoReply: true,
          callbackUrl: `${this.baseUrl}/api/v1/channels/${ch.id}/ingress`,
          lastStatus: ch.status?.configured ? 'ready' : 'unconfigured',
        });
      }
    } catch {
      // CueMesh channels endpoint optional
    }

    const merged = Array.from(byId.values());
    return this.writeLocalBotBindings(merged);
  }

  async saveBotBinding(
    binding: Partial<BotChannelBinding> & { agentId: string; platform: ImBotPlatform; botName: string },
  ): Promise<BotChannelBinding[]> {
    try {
      const resp = await fetch(`${this.studioBridgeUrl}/api/bot-bindings`, {
        method: 'POST',
        redirect: 'error',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(binding),
      });
      if (resp.ok) {
        const body = (await resp.json()) as { bindings?: BotChannelBinding[] };
        const list = Array.isArray(body.bindings) ? body.bindings : [];
        return this.writeLocalBotBindings(list);
      }
    } catch {
      // Metadata can be kept locally. Credentials require the owning service.
    }
    const existing = this.readLocalBotBindings();
    const privateFields = ['appId', 'webhookUrl', 'secretSign', 'verificationToken'] as const;
    if (privateFields.some(key => binding[key] !== undefined && (binding.id || binding[key] !== ''))) {
      throw new Error('Bot binding service unavailable. Private settings were not saved.');
    }
    const id = binding.id || `bot_${binding.platform}_${Date.now().toString(36)}`;
    const record: BotChannelBinding = {
      id,
      agentId: binding.agentId || 'voxy-lead',
      platform: binding.platform,
      botName: binding.botName,
      cuemeshChannelId: binding.cuemeshChannelId ?? null,
      enabled: binding.enabled ?? true,
      autoReply: binding.autoReply ?? true,
      callbackUrl: binding.callbackUrl || `${this.baseUrl}/api/v1/channels/${id}/ingress`,
      // CueMesh 0.14.0 needs the active inbound session for WeCom websocket
      // replies. Omit to retain an existing session, pass '' to clear it.
      sessionId:
        binding.sessionId !== undefined
          ? binding.sessionId || null
          : (existing.find((b) => b.id === id)?.sessionId ?? null),
      lastStatus: 'local_only',
    };
    const next = existing.some((b) => b.id === id)
      ? existing.map((b) => (b.id === id ? record : b))
      : [...existing, record];
    return this.writeLocalBotBindings(next);
  }

  async deleteBotBinding(bindingId: string): Promise<BotChannelBinding[]> {
    try {
      const resp = await fetch(
        `${this.studioBridgeUrl}/api/bot-bindings/${encodeURIComponent(bindingId)}`,
        { method: 'DELETE' },
      );
      if (resp.ok) {
        const body = (await resp.json()) as { bindings?: BotChannelBinding[] };
        const list = Array.isArray(body.bindings) ? body.bindings : [];
        return this.writeLocalBotBindings(list);
      }
    } catch {
      // Fall back to local persistence
    }
    const next = this.readLocalBotBindings().filter((b) => b.id !== bindingId);
    return this.writeLocalBotBindings(next);
  }

  async dispatchFeedDigestViaCueMeshChannels(
    items: FeedCuratedItem[],
    bindings: BotChannelBinding[],
    maxItems = 5,
  ): Promise<FeedDispatchReport> {
    const { title, markdown } = formatFeedDigestMarkdown(items, maxItems);
    const results: ChannelDispatchResult[] = [];
    for (const binding of bindings) {
      const channelId = binding.cuemeshChannelId || binding.id;
      const sessionId = binding.sessionId?.trim() || null;
      // CueMesh 0.14.0 requires the session of an active inbound WeCom reply;
      // sending null returns HTTP 400, so fail fast with an actionable error.
      if (binding.platform === 'wecom' && !sessionId) {
        results.push({
          bindingId: binding.id,
          botName: binding.botName,
          platform: binding.platform,
          delivered: false,
          httpStatus: null,
          transport: 'cuemesh-channel',
          error:
            'WeCom websocket delivery requires an active inbound session_id; configure a webhook URL or supply the active session',
        });
        continue;
      }
      try {
        const resp = await fetch(
          `${this.baseUrl}/api/v1/channels/${encodeURIComponent(channelId)}/messages`,
          {
            method: 'POST',
            headers: this.headers(true),
            credentials: 'include',
            body: JSON.stringify({
              text: `${title}\n\n${markdown}`,
              session_id: sessionId,
            }),
          },
        );
        results.push({
          bindingId: binding.id,
          botName: binding.botName,
          platform: binding.platform,
          delivered: resp.ok,
          httpStatus: resp.status,
          transport: 'cuemesh-channel',
          error: resp.ok ? null : `HTTP ${resp.status}`,
        });
      } catch {
        results.push({
          bindingId: binding.id,
          botName: binding.botName,
          platform: binding.platform,
          delivered: false,
          httpStatus: null,
          transport: 'cuemesh-channel',
          error: 'CueMesh channel request failed',
        });
      }
    }
    return {
      ok: results.some((r) => r.delivered),
      dispatchedAt: new Date().toISOString(),
      itemCount: Math.min(items.length, maxItems),
      results,
    };
  }

  async testBotBindingDispatch(params: {
    bindingId: string;
    text: string;
    sender?: string;
  }): Promise<{
    ok: boolean;
    sessionId: string;
    runId: string;
    agentId: string;
    platform: ImBotPlatform;
  }> {
    const resp = await fetch(
      `${this.studioBridgeUrl}/api/bot-bindings/${encodeURIComponent(params.bindingId)}/test`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: params.text,
          sender: params.sender || 'Studio TD',
        }),
      },
    );
    if (!resp.ok) {
      const err = (await resp.json().catch(() => ({}))) as { error?: string };
      throw new Error(err.error || `Bot test dispatch HTTP ${resp.status}`);
    }
    return resp.json();
  }

  // ============================================================================
  // Studio Bridge: Real Workspace File Explorer, Git Diff & Installed Skills
  // ============================================================================

  async searchWorkspaceFiles(query = '', signal?: AbortSignal): Promise<WorkspaceFileItem[]> {
    const resp = await fetch(
      `${this.studioBridgeUrl}/api/workspace/files?q=${encodeURIComponent(query)}`,
      { signal },
    );
    if (!resp.ok) throw new Error(`Search files HTTP ${resp.status}`);
    const body = (await resp.json()) as { items?: WorkspaceFileItem[] };
    if (!Array.isArray(body?.items) || body.items.some(file =>
      !file || typeof file.path !== 'string' || !file.path || typeof file.name !== 'string' ||
      typeof file.relativePath !== 'string' || typeof file.ext !== 'string' ||
      !Number.isFinite(file.sizeBytes) || file.sizeBytes < 0
    )) throw new Error('Invalid workspace file list');
    return body.items;
  }

  canPreviewWorkspaceHtml(): boolean {
    return !this.bearerToken && this.baseUrl === this.studioBridgeUrl && isDesktopHtmlOrigin(this.baseUrl);
  }

  /** Only an explicit pane open may opt in. General reads never request HTML source. */
  async previewWorkspaceHtml(filePath: string, current: () => boolean): Promise<LoadedWorkspaceFile> {
    const revision = this.getConnectionRevision();
    const bridge = this.htmlBridgeGeneration;
    return readWorkspaceHtmlPreview({
      base: this.baseUrl, path: filePath,
      current: () => revision === this.getConnectionRevision() && bridge === this.htmlBridgeGeneration &&
        this.canPreviewWorkspaceHtml() && current(),
      normalize: file => this.normalizeWorkspaceFile(file),
    });
  }

  private async previewWorkspaceDocument(filePath: string, signal?: AbortSignal): Promise<LoadedWorkspaceFile> {
    const revision = this.getConnectionRevision();
    const bridge = this.studioBridgeUrl;
    const assertCurrent = () => {
      signal?.throwIfAborted();
      if (revision !== this.getConnectionRevision() || bridge !== this.studioBridgeUrl) {
        throw new Error('Workspace connection changed');
      }
    };
    const loaded = await readWorkspaceDocumentPreview({
      base: this.baseUrl, bridge, path: filePath, signal, assertCurrent,
    });
    assertCurrent();
    return this.normalizeWorkspaceFile(loaded);
  }

  async readWorkspaceFile(
    filePath: string, signal?: AbortSignal, purpose: 'read' | 'document-preview' = 'read',
  ): Promise<LoadedWorkspaceFile> {
    if (purpose === 'document-preview') return this.previewWorkspaceDocument(filePath, signal);
    const revision = this.getConnectionRevision();
    const resp = await fetch(
      `${this.studioBridgeUrl}/api/workspace/file?path=${encodeURIComponent(filePath)}`,
      { signal },
    );
    // Packaged CueMesh serves media via Range even without the optional Studio metadata route.
    const routeMissing = resp.status === 404 && !resp.headers.get('content-type')?.toLowerCase().includes('json');
    if (routeMissing && this.studioBridgeUrl === this.baseUrl && revision === this.getConnectionRevision()) {
      const media = await probeWorkspaceMedia(this.baseUrl, filePath, signal);
      if (revision !== this.getConnectionRevision()) throw new Error('Workspace connection changed');
      if (media) return media;
    }
    if (!resp.ok) {
      const err = new Error(`Read file HTTP ${resp.status}`) as Error & {
        status?: number;
        routeMissing?: boolean;
      };
      err.status = resp.status;
      if (routeMissing) err.routeMissing = true;
      throw err;
    }
    const loaded = (await resp.json()) as LoadedWorkspaceFile;
    return this.normalizeWorkspaceFile(loaded);
  }

  private normalizeWorkspaceFile(loaded: LoadedWorkspaceFile): LoadedWorkspaceFile {
    const normalizeEntry = <T extends { mediaUrl?: string | null }>(entry: T): T =>
      entry.mediaUrl ? { ...entry, mediaUrl: normalizeWorkspaceMediaUrl(entry.mediaUrl) } : entry;
    return {
      ...loaded,
      mediaUrl: loaded.mediaUrl ? normalizeWorkspaceMediaUrl(loaded.mediaUrl) : loaded.mediaUrl,
      companionMtlUrl: loaded.companionMtlUrl
        ? normalizeWorkspaceMediaUrl(loaded.companionMtlUrl)
        : loaded.companionMtlUrl,
      directoryEntries: loaded.directoryEntries?.map(normalizeEntry),
      relatedFiles: loaded.relatedFiles?.map(normalizeEntry),
    };
  }

  async saveWorkspaceFile(filePath: string, content: string): Promise<LoadedWorkspaceFile> {
    const resp = await fetch(`${this.studioBridgeUrl}/api/workspace/file`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: filePath, content }),
    });
    if (!resp.ok) {
      const err = (await resp.json().catch(() => ({}))) as { error?: string };
      throw new Error(err.error || `Save file HTTP ${resp.status}`);
    }
    return (await resp.json()) as LoadedWorkspaceFile;
  }

  async getWorkspaceGitDiff(): Promise<WorkspaceGitDiff> {
    const resp = await fetch(`${this.studioBridgeUrl}/api/workspace/git-diff`);
    if (!resp.ok) {
      return { branch: 'main', totalAdded: 0, totalRemoved: 0, files: [], patchPreview: '' };
    }
    return (await resp.json()) as WorkspaceGitDiff;
  }

  async listInstalledSkills(): Promise<SkillStub[]> {
    const resp = await fetch(`${this.studioBridgeUrl}/api/workspace/skills`);
    if (!resp.ok) return [];
    const body = (await resp.json()) as { items?: SkillStub[] };
    return Array.isArray(body.items) ? body.items : [];
  }

  // ============================================================================
  // Plugins Manager & Official MCP Registry (DCC-MCP Default + Ecosystem Plugins)
  // ============================================================================

  async listPlugins(): Promise<StudioPluginEntry[]> {
    const builtinGithubPlugin: StudioPluginEntry = {
      id: 'github',
      name: 'GitHub & Code Review',
      publisher: 'CueMesh',
      category: 'dev',
      version: '1.0.0',
      iconBg: '#18181b',
      iconFg: '#fafafa',
      monogram: 'GH',
      isBuiltInDefault: true,
      installed: true,
      enabled: true,
      transport: 'streamable-http',
      endpoint: `${this.baseUrl}/api/v1/personal/voxy-lead/github`,
      authType: 'bearer',
      repoUrl: 'https://github.com',
      summaryZh: '通过 CueMesh 一键创建 GitHub App、自有 Token 或 gh CLI 连接账号，驱动代码审查与 PR 自动巡检',
      summaryEn: 'Connect GitHub via CueMesh App Manifest, Device Flow, PAT, or gh CLI for Code Review & PR automation',
      summaryJa: 'CueMesh経由でGitHub App/PAT/gh CLIを接続し、コードレビューとPR自動化を実現',
      mcpServers: ['cuemesh-github'],
      bundledSkills: ['code-review', 'pr-demo-video', 'stagecut'],
      configKeyLabel: 'GitHub Token / App',
      configuredSecretMasked: '',
      boundAgentIds: ['voxy-lead'],
      runtimeStatus: 'ready',
      runtimeDetail: `${this.baseUrl}/api/v1/personal/voxy-lead/github`,
    };
    try {
      const resp = await fetch(`${this.studioBridgeUrl}/api/plugins`);
      if (resp.ok) {
        const body = (await resp.json()) as { plugins?: StudioPluginEntry[] };
        if (Array.isArray(body.plugins)) {
          return body.plugins.some((p) => p.id === 'github')
            ? body.plugins
            : [...body.plugins, builtinGithubPlugin];
        }
      }
    } catch {
      // Fall back to native CueMesh /api/v1/plugins/installed
    }
    const builtins: StudioPluginEntry[] = [
      {
        id: 'dcc-mcp-gateway',
        name: 'DCC-MCP Gateway',
        publisher: 'DCC-MCP',
        category: 'dcc',
        version: '0.23.4',
        iconBg: '#27272a',
        iconFg: '#f4f4f5',
        monogram: 'DM',
        isBuiltInDefault: true,
        installed: true,
        enabled: true,
        transport: 'streamable-http',
        endpoint: 'http://127.0.0.1:9765/mcp',
        authType: 'loopback',
        repoUrl: 'https://github.com/dcc-mcp/dcc-mcp-core',
        summaryZh: '跨 40+ 款 DCC 软件的统一 MCP 网关与工具技能路由桥接层',
        summaryEn: 'Unified MCP Gateway and progressive skill router across 40+ DCC hosts',
        summaryJa: '40以上のDCCホスト向け統合MCPゲートウェイとスキルルーター',
        mcpServers: ['dcc-mcp-gateway'],
        bundledSkills: ['dcc-mcp', 'dcc-cua'],
        configKeyLabel: 'Gateway Endpoint',
        configuredSecretMasked: '',
        boundAgentIds: ['voxy-lead', 'dcc-main'],
        runtimeStatus: 'live',
        runtimeDetail: 'http://127.0.0.1:9765/mcp',
      },
      builtinGithubPlugin,
      {
        id: 'cuemesh-magpie-artifacts',
        name: 'Magpie Interactive Artifacts',
        publisher: 'CueMesh',
        category: 'collab',
        version: '0.4.0',
        iconBg: '#27272a',
        iconFg: '#f4f4f5',
        monogram: 'MA',
        isBuiltInDefault: true,
        installed: true,
        enabled: true,
        transport: 'streamable-http',
        endpoint: `${this.baseUrl}/mcp`,
        authType: 'hmac-capability',
        repoUrl: 'https://github.com/dcc-mcp/cuemesh',
        summaryZh: '内嵌沙箱化交互微应用发布、批注审阅与单端口 /mcp 服务',
        summaryEn: 'Sandboxed interactive review artifacts and built-in /mcp endpoint',
        summaryJa: 'サンドボックス化されたインタラクティブ成果物と内蔵 /mcp エンドポイント',
        mcpServers: ['cuemesh-artifacts'],
        bundledSkills: ['generative_ui'],
        configKeyLabel: 'MCP Endpoint',
        configuredSecretMasked: '',
        boundAgentIds: ['voxy-lead'],
        runtimeStatus: 'live',
        runtimeDetail: `${this.baseUrl}/mcp`,
      },
    ];
    try {
      const { data } = await this.requestJson<{
        plugins?: Record<string, { id: string; version: string; endpoint: string }>;
      }>('/api/v1/plugins/installed');
      for (const reg of Object.values(data?.plugins ?? {})) {
        if (builtins.some((b) => b.id === reg.id)) continue;
        builtins.push({
          id: reg.id,
          name: reg.id,
          publisher: 'MCP Registry',
          category: 'dev',
          version: reg.version || '1.0.0',
          iconBg: '#27272a',
          iconFg: '#e4e4e7',
          monogram: reg.id.slice(0, 2).toUpperCase(),
          isBuiltInDefault: false,
          installed: true,
          enabled: true,
          transport: 'streamable-http',
          endpoint: reg.endpoint,
          authType: 'bearer',
          repoUrl: reg.endpoint,
          summaryZh: reg.endpoint,
          summaryEn: reg.endpoint,
          summaryJa: reg.endpoint,
          mcpServers: [reg.id],
          bundledSkills: [],
          configKeyLabel: 'Endpoint',
          configuredSecretMasked: '',
          boundAgentIds: ['voxy-lead'],
          runtimeStatus: 'ready',
          runtimeDetail: reg.endpoint,
        });
      }
    } catch {
      // Keep built-in plugin defaults
    }
    return builtins;
  }

  async searchRemoteMcpRegistry(query: string): Promise<RemoteMcpRegistryEntry[]> {
    const q = query.trim();
    if (q.length < 3) return [];
    try {
      const resp = await fetch(
        `${this.studioBridgeUrl}/api/plugins/registry-search?q=${encodeURIComponent(q)}`,
      );
      if (resp.ok) {
        const body = (await resp.json()) as { plugins?: RemoteMcpRegistryEntry[] };
        if (Array.isArray(body.plugins)) return body.plugins;
      }
    } catch {
      // Fall back to native CueMesh /api/v1/plugins/search
    }
    try {
      const { data } = await this.requestJson<{ plugins?: RemoteMcpRegistryEntry[] }>(
        `/api/v1/plugins/search?q=${encodeURIComponent(q)}`,
      );
      return Array.isArray(data?.plugins) ? data.plugins : [];
    } catch {
      return [];
    }
  }

  async installPlugin(pluginId: string): Promise<StudioPluginEntry[]> {
    const resp = await fetch(
      `${this.studioBridgeUrl}/api/plugins/${encodeURIComponent(pluginId)}/install`,
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' },
    );
    if (!resp.ok) throw new Error(`Install plugin HTTP ${resp.status}`);
    const body = (await resp.json()) as { plugins?: StudioPluginEntry[] };
    return Array.isArray(body.plugins) ? body.plugins : [];
  }

  async installRemoteMcpPlugin(entry: RemoteMcpRegistryEntry): Promise<StudioPluginEntry[]> {
    const resp = await fetch(`${this.studioBridgeUrl}/api/plugins/install-remote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: entry.id,
        name: entry.name,
        version: entry.version,
        description: entry.description || '',
        endpoint: entry.remotes?.[0]?.endpoint || '',
      }),
    });
    if (!resp.ok) throw new Error(`Install remote MCP plugin HTTP ${resp.status}`);
    const body = (await resp.json()) as { plugins?: StudioPluginEntry[] };
    return Array.isArray(body.plugins) ? body.plugins : [];
  }

  async uninstallPlugin(pluginId: string): Promise<StudioPluginEntry[]> {
    const resp = await fetch(
      `${this.studioBridgeUrl}/api/plugins/${encodeURIComponent(pluginId)}/uninstall`,
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' },
    );
    if (!resp.ok) {
      const err = (await resp.json().catch(() => ({}))) as { error?: string };
      throw new Error(err.error || `Uninstall plugin HTTP ${resp.status}`);
    }
    const body = (await resp.json()) as { plugins?: StudioPluginEntry[] };
    return Array.isArray(body.plugins) ? body.plugins : [];
  }

  async togglePlugin(
    pluginId: string,
    params: { enabled?: boolean; boundAgentIds?: string[] },
  ): Promise<StudioPluginEntry[]> {
    const resp = await fetch(
      `${this.studioBridgeUrl}/api/plugins/${encodeURIComponent(pluginId)}/toggle`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
      },
    );
    if (!resp.ok) throw new Error(`Toggle plugin HTTP ${resp.status}`);
    const body = (await resp.json()) as { plugins?: StudioPluginEntry[] };
    return Array.isArray(body.plugins) ? body.plugins : [];
  }

  async configurePlugin(
    pluginId: string,
    params: { endpoint?: string; secretValue?: string; boundAgentIds?: string[] },
  ): Promise<StudioPluginEntry[]> {
    const resp = await fetch(
      `${this.studioBridgeUrl}/api/plugins/${encodeURIComponent(pluginId)}/configure`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
      },
    );
    if (!resp.ok) throw new Error(`Configure plugin HTTP ${resp.status}`);
    const body = (await resp.json()) as { plugins?: StudioPluginEntry[] };
    return Array.isArray(body.plugins) ? body.plugins : [];
  }

  async listDccSceneObjects(dcc: string): Promise<DccSceneObjectItem[]> {
    const resp = await fetch(
      `${this.studioBridgeUrl}/api/dcc/scene-objects?dcc=${encodeURIComponent(dcc)}`,
    );
    if (!resp.ok) return [];
    const body = (await resp.json()) as { items?: DccSceneObjectItem[] };
    return Array.isArray(body.items) ? body.items : [];
  }

  async executeDccDeepLink(params: {
    uri?: string;
    dcc?: string;
    target?: string;
    focusWindow?: boolean;
  }): Promise<DccDeepLinkResult> {
    const resp = await fetch(`${this.studioBridgeUrl}/api/dcc/deeplink`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    const body = (await resp.json()) as DccDeepLinkResult & { error?: string };
    if (!resp.ok) {
      throw new Error(body.error || `DCC deep-link HTTP ${resp.status}`);
    }
    return body;
  }

  hasDistinctStudioBridge(): boolean {
    return Boolean(this.studioBridgeUrl) && this.studioBridgeUrl !== this.baseUrl;
  }

  private isUnsupportedScheduleRoute(err: unknown): boolean {
    const msg = err instanceof Error ? err.message : String(err ?? '');
    return /^CueMesh HTTP (?:404|405|501)\b/.test(msg);
  }

  private encodePromptWithTargetDcc(prompt: string, targetDcc?: string | null): string {
    const cleanPrompt = prompt.replace(/^\[Target DCC:\s*[^\]]+\]\r?\n/, '');
    const cleanDcc = targetDcc?.trim();
    return cleanDcc ? `[Target DCC: ${cleanDcc}]\n${cleanPrompt}` : cleanPrompt;
  }

  private mapPersonalScheduleRows(
    schedules: Array<Record<string, unknown>>,
    fallbackAgentId: string,
    connection: number,
  ): StudioAutomationJob[] {
    if (connection !== this.getConnectionRevision()) throw new Error('Schedule connection changed');
    const ids = new Set<string>();
    return schedules.map((item) => {
      if (!identifier(item?.id) || ids.has(item.id) ||
          (item.agent_id != null && item.agent_id !== fallbackAgentId)) {
        throw new Error('Unverified schedule list');
      }
      ids.add(item.id);
      const resolvedAgentId = String(item.agent_id ?? fallbackAgentId);
      const rawPrompt = String(item.prompt ?? '');
      const dccPrefixMatch = rawPrompt.match(/^\[Target DCC:\s*([^\]]+)\]\r?\n/);
      const cleanPrompt = dccPrefixMatch ? rawPrompt.slice(dccPrefixMatch[0].length) : rawPrompt;
      const targetDcc =
        typeof item.target_dcc === 'string' && item.target_dcc.trim()
          ? item.target_dcc.trim()
          : dccPrefixMatch?.[1]?.trim() || null;
      const lastRunId = typeof item.last_run_id === 'string' ? item.last_run_id : null;
      const lastRunAt = typeof item.last_run_at === 'string' ? item.last_run_at : null;
      const runCount = typeof item.run_count === 'number' ? item.run_count : 0;
      const explicitSessionId =
        typeof item.last_session_id === 'string' && item.last_session_id.trim()
          ? item.last_session_id.trim()
          : null;
      const revision = item.revision;
      const writable = typeof revision === 'number' && Number.isSafeInteger(revision) && revision > 0 &&
        typeof item.enabled === 'boolean' && typeof item.name === 'string' &&
        typeof item.schedule_expr === 'string' && typeof item.prompt === 'string' &&
        (item.target_dcc == null || typeof item.target_dcc === 'string');
      return {
        id: item.id,
        source: writable ? {
          kind: 'cuemesh', connection, revision, prompt: rawPrompt,
          targetDcc: typeof item.target_dcc === 'string' ? item.target_dcc : null,
        } : undefined,
        name: String(item.name ?? item.title ?? 'Scheduled Job'),
        agentId: resolvedAgentId,
        targetDcc,
        scheduleExpr: String(item.schedule_expr ?? item.cron ?? '0 9 * * *'),
        scheduleLabel: String(item.schedule_label ?? item.schedule_expr ?? item.cron ?? '0 9 * * *'),
        prompt: cleanPrompt,
        notifyBotBindingId: null,
        enabled: item.enabled !== false,
        createdAt: String(item.created_at ?? new Date().toISOString()),
        lastRunAt,
        nextRunAt: typeof item.next_run_at === 'string' ? item.next_run_at : null,
        lastSessionId: explicitSessionId === `personal_${resolvedAgentId}` ? explicitSessionId : null,
        lastRunId,
        lastStatus: String(item.last_status ?? 'idle'),
        runCount,
      };
    });
  }

  private studioJobs(rows: StudioAutomationJob[] | undefined, connection: number, origin: string): StudioAutomationJob[] {
    if (connection !== this.getConnectionRevision() || origin !== this.studioBridgeUrl) {
      throw new Error('Schedule connection changed');
    }
    return Array.isArray(rows) ? rows.map(row => ({ ...row, source: { kind: 'studio', connection, origin } })) : [];
  }

  private scheduleSource(job: StudioAutomationJob) {
    const source = job.source;
    if (!identifier(job.id) || !identifier(job.agentId) || !source ||
        source.connection !== this.getConnectionRevision() ||
        (source.kind === 'studio' && (!this.hasDistinctStudioBridge() || source.origin !== this.studioBridgeUrl))) {
      throw new Error('Unverified schedule. Refresh before continuing.');
    }
    return source;
  }

  async listAutomations(agentId = 'voxy-lead'): Promise<StudioAutomationJob[]> {
    const safeAgent = encodeURIComponent(agentId || 'voxy-lead');
    const connection = this.getConnectionRevision();
    const origin = this.studioBridgeUrl;
    try {
      const { data } = await this.requestJson<{
        schedules?: Array<Record<string, unknown>>;
      }>(`/api/v1/personal/${safeAgent}/schedules`);
      if (Array.isArray(data?.schedules)) {
        return this.mapPersonalScheduleRows(data.schedules, agentId || 'voxy-lead', connection);
      }
      return [];
    } catch (err) {
      if (!this.isUnsupportedScheduleRoute(err) || connection !== this.getConnectionRevision() ||
          origin !== this.studioBridgeUrl) throw err;
    }
    if (this.hasDistinctStudioBridge()) {
      try {
        const resp = await fetch(`${this.studioBridgeUrl}/api/automations`);
        if (resp.ok) {
          const body = (await resp.json()) as { automations?: StudioAutomationJob[] };
          return this.studioJobs(body.automations, connection, origin);
        }
      } catch {
        // Ignore bridge error when CueMesh is running standalone.
      }
    }
    return [];
  }

  async saveAutomation(params: {
    name: string;
    agentId: string;
    targetDcc?: string | null;
    scheduleExpr: string;
    scheduleLabel?: string;
    prompt: string;
    notifyBotBindingId?: string | null;
    enabled?: boolean;
  }): Promise<StudioAutomationJob[]> {
    const targetAgent = params.agentId || 'voxy-lead';
    const connection = this.getConnectionRevision();
    const origin = this.studioBridgeUrl;
    try {
      const { data } = await this.requestJson<{
        schedules?: Array<Record<string, unknown>>;
      }>(`/api/v1/personal/${encodeURIComponent(targetAgent)}/schedules`, {
        method: 'POST',
        jsonBody: {
          name: params.name,
          schedule_expr: params.scheduleExpr,
          prompt: this.encodePromptWithTargetDcc(params.prompt, params.targetDcc),
          target_dcc: params.targetDcc ?? null,
          enabled: params.enabled ?? true,
        },
      });
      if (Array.isArray(data?.schedules)) {
        return this.mapPersonalScheduleRows(data.schedules, targetAgent, connection);
      }
      throw new Error('Schedule creation was not confirmed. Refresh before continuing.');
    } catch (err) {
      if (connection !== this.getConnectionRevision() || origin !== this.studioBridgeUrl ||
          !this.hasDistinctStudioBridge() || !this.isUnsupportedScheduleRoute(err)) {
        throw err;
      }
    }
    const resp = await fetch(`${this.studioBridgeUrl}/api/automations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    if (!resp.ok) {
      const err = (await resp.json().catch(() => ({}))) as { error?: string };
      throw new Error(err.error || `Save automation HTTP ${resp.status}`);
    }
    const body = (await resp.json()) as { automations?: StudioAutomationJob[] };
    return this.studioJobs(body.automations, connection, origin);
  }

  async toggleAutomation(job: StudioAutomationJob, enabled: boolean): Promise<StudioAutomationJob[]> {
    const { id, agentId } = job;
    const source = this.scheduleSource(job);
    if (source.kind === 'cuemesh') {
      // Preserve the exact prompt and target, including a legacy prompt-only target.
      const { data } = await this.requestJson<{ ok: boolean; schedules: Array<Record<string, unknown>> }>(
        `/api/v1/personal/${encodeURIComponent(agentId)}/schedules`, {
          method: 'POST',
          jsonBody: {
            id, name: job.name, enabled, expected_revision: source.revision,
            schedule_expr: job.scheduleExpr, prompt: source.prompt, target_dcc: source.targetDcc,
          },
        });
      const rows = this.mapPersonalScheduleRows(data?.schedules ?? [], agentId, source.connection);
      const saved = rows.find(row => row.id === id);
      if (data?.ok !== true || !saved || saved.enabled !== enabled ||
          saved.name !== job.name || saved.scheduleExpr !== job.scheduleExpr ||
          saved.source?.kind !== 'cuemesh' || saved.source.revision !== source.revision + Number(enabled !== job.enabled) ||
          saved.source.prompt !== source.prompt || saved.source.targetDcc !== source.targetDcc) {
        throw new Error('Schedule change was not confirmed. Refresh before continuing.');
      }
      return rows;
    }
    const resp = await fetch(
      `${this.studioBridgeUrl}/api/automations/${encodeURIComponent(id)}/toggle`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled }),
      },
    );
    if (!resp.ok) throw new Error(`Toggle automation HTTP ${resp.status}`);
    const body = (await resp.json()) as { automations?: StudioAutomationJob[] };
    return this.studioJobs(body.automations, source.connection, source.origin);
  }

  async runAutomationNow(job: StudioAutomationJob): Promise<{
    triggered: { automationId: string; sessionId: string; runId: string | null };
    automations: StudioAutomationJob[];
  }> {
    const { id, agentId } = job;
    const source = this.scheduleSource(job);
    if (source.kind === 'cuemesh') {
      const { data } = await this.requestJson<{
        ok?: boolean;
        run_id?: string | null;
        session_id?: string | null;
        schedules?: Array<Record<string, unknown>>;
      }>(
        `/api/v1/personal/${encodeURIComponent(agentId)}/schedules/${encodeURIComponent(id)}/run`,
        { method: 'POST', jsonBody: { expected_revision: source.revision } },
      );
      const automations = this.mapPersonalScheduleRows(data?.schedules ?? [], agentId, source.connection);
      const admitted = automations.find(row => row.id === id);
      if (data?.ok !== true || data.session_id !== `personal_${agentId}` || !identifier(data.run_id) ||
          admitted?.source?.kind !== 'cuemesh' ||
          admitted.source.revision !== source.revision || admitted.lastRunId !== data.run_id) {
        throw new Error('Schedule run was not confirmed. Refresh before continuing.');
      }
      admitted.lastSessionId = data.session_id;
      return { triggered: { automationId: id, sessionId: data.session_id, runId: data.run_id }, automations };
    }
    const resp = await fetch(
      `${this.studioBridgeUrl}/api/automations/${encodeURIComponent(id)}/run`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      },
    );
    if (!resp.ok) {
      const err = (await resp.json().catch(() => ({}))) as { error?: string };
      throw new Error(err.error || `Run automation HTTP ${resp.status}`);
    }
    const body = (await resp.json()) as {
      triggered: { automationId: string; sessionId: string; runId: string | null };
      automations?: StudioAutomationJob[];
    };
    return {
      triggered: body.triggered,
      automations: this.studioJobs(body.automations, source.connection, source.origin),
    };
  }

  async deleteAutomation(id: string, agentId = 'voxy-lead'): Promise<StudioAutomationJob[]> {
    const connection = this.getConnectionRevision();
    const origin = this.studioBridgeUrl;
    let nativeRows: StudioAutomationJob[] | null = null;
    try {
      const { data } = await this.requestJson<{
        schedules?: Array<Record<string, unknown>>;
      }>(
        `/api/v1/personal/${encodeURIComponent(agentId || 'voxy-lead')}/schedules/${encodeURIComponent(id)}`,
        { method: 'DELETE' },
      );
      if (Array.isArray(data?.schedules)) {
        nativeRows = this.mapPersonalScheduleRows(data.schedules, agentId || 'voxy-lead', connection);
      }
      if (!nativeRows) throw new Error('Schedule deletion was not confirmed. Refresh before continuing.');
    } catch (err) {
      if (connection !== this.getConnectionRevision() || origin !== this.studioBridgeUrl ||
          !this.hasDistinctStudioBridge() || !this.isUnsupportedScheduleRoute(err)) {
        throw err;
      }
    }
    if (nativeRows !== null) {
      // Keep legacy Studio Bridge store in sync so its cron loop cannot keep running
      // or re-mirroring a job that was deleted through native CueMesh.
      if (this.hasDistinctStudioBridge() && origin === this.studioBridgeUrl) {
        await fetch(`${origin}/api/automations/${encodeURIComponent(id)}`, {
          method: 'DELETE',
        }).catch(() => undefined);
      }
      return nativeRows;
    }
    const resp = await fetch(
      `${this.studioBridgeUrl}/api/automations/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    );
    if (!resp.ok) throw new Error(`Delete automation HTTP ${resp.status}`);
    const body = (await resp.json()) as { automations?: StudioAutomationJob[] };
    return this.studioJobs(body.automations, connection, origin);
  }

  // ==========================================================================
  // Personal Agent Infinite Timeline & Cross-DCC Shared Memory (`/api/v1/personal/...`)
  // ==========================================================================

  async getPersonalTimeline(
    agentId = 'voxy-lead',
    params?: { limit?: number; beforeSeq?: number },
  ): Promise<{
    identity_name?: string;
    session: CueMeshRawSession;
    messages: CueMeshRawMessage[];
    total_messages: number;
    has_more: boolean;
    earliest_seq: number | null;
    event_cursor: number;
    episodes: PersonalEpisodeSummary[];
    memory_gauge: PersonalMemoryGauge;
  }> {
    const qs = new URLSearchParams();
    if (params?.limit) qs.set('limit', String(params.limit));
    if (typeof params?.beforeSeq === 'number') qs.set('before_seq', String(params.beforeSeq));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    const { data } = await this.requestJson<{
      identity_name?: string;
      session: CueMeshRawSession;
      messages: CueMeshRawMessage[];
      total_messages: number;
      has_more: boolean;
      earliest_seq: number | null;
      event_cursor: number;
      episodes: PersonalEpisodeSummary[];
      memory_gauge: PersonalMemoryGauge;
    }>(`/api/v1/personal/${encodeURIComponent(agentId)}/timeline${suffix}`);
    return { ...data, messages: sessionMessages(data?.messages, data?.session?.id ?? 'personal_' + agentId) };
  }

  async startPersonalRun(params: {
    agentId?: string;
    sessionId?: string;
    content: string;
    directCurrent?: () => boolean;
    source?: string;
    lane?: 'auto' | 'parallel' | 'worker' | 'frontdesk' | 'serial';
    dccLock?: string;
    parentRunId?: string;
    context?: Record<string, unknown>;
    options?: Record<string, unknown>;
    capabilities?: CueMeshRunCapabilities;
  }): Promise<CueMeshRunRecord & { personal_session_id?: string; lane_id?: string; dcc_lock?: string | null }> {
    const agentId = params.agentId || 'voxy-lead';
    const options = cueMeshRunOptions(params.options, params.capabilities, params);
    if ('execution' in options) return startEngineRun(this, 'personal', params, options, makeIdempotencyKey());
    const key = makeIdempotencyKey();
    if (params.directCurrent && !params.dccLock && !params.parentRunId && !params.sessionId) {
      const { desktopPrimaryRun } = await import('./desktopManagement');
      if (!params.directCurrent()) throw new Error('Conversation changed');
      const receipt = await desktopPrimaryRun<CueMeshRunRecord & { personal_session_id?: string }>(
        this, { ...params, agentId }, options, key, params.directCurrent,
      );
      if (receipt) {
        const session = receipt.personal_session_id || receipt.session_id;
        if (!receipt.id?.trim() || session !== 'personal_' + agentId || receipt.agent_id !== agentId ||
            receipt.execution) throw new Error('Unverified primary run receipt');
        return checkStandardRun(receipt);
      }
      if (!params.directCurrent()) throw new Error('Conversation changed');
    }
    const { data } = await this.requestJson<
      CueMeshRunRecord & {
        personal_session_id?: string;
        lane_id?: string;
        dcc_lock?: string | null;
      }
    >(`/api/v1/personal/${encodeURIComponent(agentId)}/runs`, {
      method: 'POST',
      extraHeaders: { 'Idempotency-Key': key },
      jsonBody: {
        content: params.content,
        source: params.source || 'desktop',
        lane: params.lane || 'auto',
        ...(params.dccLock ? { dcc_lock: params.dccLock } : {}),
        ...(params.parentRunId ? { parent_run_id: params.parentRunId } : {}),
        context: params.context ?? { kind: 'other', app: params.source || 'desktop' },
        options,
      },
    });
    return checkStandardRun(data);
  }

  async listPersonalLanes(
    agentId = 'voxy-lead',
  ): Promise<{ active: ActivePersonalLane[]; recent: ActivePersonalLane[] }> {
    const { data } = await this.requestJson<{
      active?: ActivePersonalLane[];
      recent?: ActivePersonalLane[];
    }>(`/api/v1/personal/${encodeURIComponent(agentId)}/lanes`);
    return {
      active: Array.isArray(data.active) ? data.active : [],
      recent: Array.isArray(data.recent) ? data.recent : [],
    };
  }

  async steerPersonalRun(
    params: {
      agentId?: string;
      runId: string;
      note: string;
      mode?: 'preempt' | 'steer';
      source?: string;
      options?: Record<string, unknown>;
      capabilities?: CueMeshRunCapabilities;
    },
    agentId = params.agentId ?? 'voxy-lead',
  ): Promise<
    CueMeshRunRecord & {
      personal_session_id?: string;
      lane_id?: string;
      steered_from_run_id?: string;
      cancelled_previous?: boolean;
    }
  > {
    if (params.options && 'execution' in params.options) throw new EngineSelectionError('denied');
    const { data } = await this.requestJson<
      CueMeshRunRecord & {
        personal_session_id?: string;
        lane_id?: string;
        steered_from_run_id?: string;
        cancelled_previous?: boolean;
      }
    >(
      `/api/v1/personal/${encodeURIComponent(agentId)}/runs/${encodeURIComponent(params.runId)}/steer`,
      {
        method: 'POST',
        jsonBody: {
          note: params.note,
          mode: params.mode || 'steer',
          source: params.source || 'desktop',
          options: cueMeshRunOptions(params.options, params.capabilities),
        },
      },
    );
    return data;
  }

  async getDccLiveFrame(
    dcc: string,
    pid?: number | null,
    maxWidth?: number | null,
  ): Promise<DccLiveFramePayload> {
    const quality = maxWidth && maxWidth <= 680 ? 72 : 78;
    const native = await captureDccLiveFrameNative(dcc, pid, maxWidth ?? null, quality);
    if (native && (native.liveWindowFound || native.ok)) {
      return native;
    }
    try {
      const qs = new URLSearchParams({ dcc });
      if (pid && pid > 0) qs.set('pid', String(pid));
      if (maxWidth && maxWidth >= 320) qs.set('w', String(Math.min(1440, Math.round(maxWidth))));
      const resp = await fetch(`${this.studioBridgeUrl}/api/dcc/live-frame?${qs.toString()}`);
      if (!resp.ok) {
        return { ok: false, dcc, liveWindowFound: false, source: 'none' };
      }
      return (await resp.json()) as DccLiveFramePayload;
    } catch {
      return { ok: false, dcc, liveWindowFound: false, source: 'none' };
    }
  }

  getDccLiveStreamUrl(
    dcc: string,
    pid?: number | null,
    fps = 60,
    maxWidth?: number | null,
  ): string | null {
    if (!this.studioBridgeUrl) return null;
    const qs = new URLSearchParams({
      dcc,
      fps: String(Math.min(60, Math.max(1, Math.round(fps)))),
    });
    if (pid && pid > 0) qs.set('pid', String(pid));
    if (maxWidth && maxWidth >= 320) qs.set('w', String(Math.min(1440, Math.round(maxWidth))));
    return `${this.studioBridgeUrl}/api/dcc/live-stream?${qs.toString()}`;
  }

  async wakeDccWindowBehind(
    dcc: string,
    pid?: number | null,
  ): Promise<{ ok: boolean; dcc: string; mode?: string; title?: string; reason?: string }> {
    const native = await wakeDccWindowBehindNative(dcc, pid);
    if (native) return native;
    try {
      const resp = await fetch(`${this.studioBridgeUrl}/api/dcc/wake-behind`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dcc, pid: pid ?? null }),
      });
      return (await resp.json()) as { ok: boolean; dcc: string; mode?: string; title?: string; reason?: string };
    } catch (err) {
      return { ok: false, dcc, reason: err instanceof Error ? err.message : String(err) };
    }
  }

  async getHeadlessServiceStatus(): Promise<HeadlessServiceStatus | null> {
    try {
      const resp = await fetch(`${this.studioBridgeUrl}/api/headless/status`, {
        signal: AbortSignal.timeout(2500),
      });
      if (!resp.ok) return null;
      return (await resp.json()) as HeadlessServiceStatus;
    } catch {
      return null;
    }
  }

  async listHeadlessExternalCalls(): Promise<HeadlessExternalCallRecord[]> {
    try {
      const resp = await fetch(`${this.studioBridgeUrl}/api/headless/calls`, {
        signal: AbortSignal.timeout(2500),
      });
      if (!resp.ok) return [];
      const data = (await resp.json()) as { calls?: HeadlessExternalCallRecord[] };
      return Array.isArray(data.calls) ? data.calls : [];
    } catch {
      return [];
    }
  }

  async getHeadlessSkillMarkdown(): Promise<string | null> {
    try {
      const resp = await fetch(`${this.studioBridgeUrl}/api/headless/skill-md`, {
        signal: AbortSignal.timeout(2500),
      });
      if (!resp.ok) return null;
      return await resp.text();
    } catch {
      return null;
    }
  }

  async snapDccWindow(
    dcc: string,
    mode: 'snap-side-by-side' | 'focus-dcc' = 'snap-side-by-side',
  ): Promise<{ ok: boolean; dcc: string; mode?: string; title?: string; reason?: string }> {
    const native = await snapDccWindowNative(dcc, mode);
    if (native) {
      return native;
    }
    try {
      const resp = await fetch(`${this.studioBridgeUrl}/api/dcc/window-snap`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dcc, mode }),
      });
      return (await resp.json()) as {
        ok: boolean;
        dcc: string;
        mode?: string;
        title?: string;
        reason?: string;
      };
    } catch (error) {
      return {
        ok: false,
        dcc,
        mode,
        reason: error instanceof Error ? error.message : String(error),
      };
    }
  }

  /**
   * Transport-neutral remote input pass-through for DCC Live Viewport.
   * Uses native Rust Win32 SendInput inside Tauri Desktop and falls back to
   * HTTP `/api/dcc/viewport-input` for Web / Mobile LAN remote control.
   */
  async sendDccViewportInput(
    dcc: string,
    event: DccRemoteInputEventNative,
  ): Promise<{ ok: boolean; dcc: string; reason?: string }> {
    const native = await sendDccViewportInputNative(dcc, event);
    if (native) {
      return native;
    }
    try {
      const resp = await fetch(`${this.studioBridgeUrl}/api/dcc/viewport-input`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dcc, event }),
      });
      if (!resp.ok) {
        return { ok: false, dcc, reason: `HTTP ${resp.status}` };
      }
      return (await resp.json()) as { ok: boolean; dcc: string; reason?: string };
    } catch (error) {
      return {
        ok: false,
        dcc,
        reason: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async getPersonalMemory(agentId = 'voxy-lead'): Promise<PersonalMemoryOverview> {
    const { data } = await this.requestJson<PersonalMemoryOverview>(
      `/api/v1/personal/${encodeURIComponent(agentId)}/memory`,
    );
    return data;
  }

  async readPersonalMemoryFile(
    path: string,
    agentId = 'voxy-lead',
  ): Promise<{ path: string; content: string; hash: string; bytes: number }> {
    const { data } = await this.requestJson<{
      path: string;
      text?: string;
      content?: string;
      hash: string;
      bytes: number;
    }>(
      `/api/v1/personal/${encodeURIComponent(agentId)}/memory/file?path=${encodeURIComponent(path)}`,
    );
    return {
      path: data.path,
      content: data.text ?? data.content ?? '',
      hash: data.hash,
      bytes: data.bytes,
    };
  }

  async writePersonalMemoryFile(params: {
    agentId?: string;
    path: string;
    content: string;
    expectedHash?: string;
  }): Promise<{ ok: boolean; path: string; hash: string; gauge: PersonalMemoryGauge }> {
    const agentId = params.agentId || 'voxy-lead';
    const { data } = await this.requestJson<{
      ok: boolean;
      path: string;
      hash: string;
      gauge: PersonalMemoryGauge;
    }>(`/api/v1/personal/${encodeURIComponent(agentId)}/memory/file`, {
      method: 'PUT',
      jsonBody: {
        path: params.path,
        text: params.content,
        expected_hash: params.expectedHash,
      },
    });
    return data;
  }

  async updatePersonalMemory(params: {
    agentId?: string;
    action: 'remember' | 'forget' | 'topic';
    content: string;
    topic?: string;
    source?: string;
    until?: string;
  }): Promise<Record<string, unknown>> {
    const agentId = params.agentId || 'voxy-lead';
    const { data } = await this.requestJson<Record<string, unknown>>(
      `/api/v1/personal/${encodeURIComponent(agentId)}/memory/update`,
      {
        method: 'POST',
        jsonBody: {
          action: params.action,
          content: params.content,
          topic: params.topic,
          source: params.source || 'desktop',
          until: params.until,
        },
      },
    );
    return data;
  }

  async recallPersonalMemory(
    query: string,
    agentId = 'voxy-lead',
  ): Promise<{ query: string; results: string[] }> {
    const { data } = await this.requestJson<{
      query: string;
      hits?: string[];
      results?: string[];
    }>(
      `/api/v1/personal/${encodeURIComponent(agentId)}/memory/recall?q=${encodeURIComponent(query)}`,
    );
    const list = Array.isArray(data?.hits)
      ? data.hits
      : Array.isArray(data?.results)
        ? data.results
        : [];
    return { query: data?.query || query, results: list };
  }

  async deletePersonalMemoryFile(path: string, agentId = 'voxy-lead'): Promise<void> {
    await this.requestJson(
      `/api/v1/personal/${encodeURIComponent(agentId)}/memory/file?path=${encodeURIComponent(path)}`,
      { method: 'DELETE' },
    );
  }

  async listExternalAgentMemories(): Promise<ExternalAgentMemoryItem[]> {
    const resp = await fetch(`${this.studioBridgeUrl}/api/memory/external-sources`);
    if (!resp.ok) return [];
    const body = (await resp.json()) as { items?: ExternalAgentMemoryItem[] };
    return Array.isArray(body.items) ? body.items : [];
  }

  async importExternalMemoryToPersonal(item: ExternalAgentMemoryItem): Promise<{
    ok: boolean;
    topicPath: string;
  }> {
    const resp = await fetch(`${this.studioBridgeUrl}/api/memory/import-external`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ item }),
    });
    if (!resp.ok) throw new Error(`Import memory HTTP ${resp.status}`);
    return (await resp.json()) as { ok: boolean; topicPath: string };
  }

  async compactPersonalTimeline(
    agentId = 'voxy-lead',
    keepTail = 6,
  ): Promise<{ ok: boolean; compacted: number; episodes: PersonalEpisodeSummary[] }> {
    const { data } = await this.requestJson<{
      ok: boolean;
      compacted: number;
      episodes: PersonalEpisodeSummary[];
    }>(`/api/v1/personal/${encodeURIComponent(agentId)}/compact`, {
      method: 'POST',
      jsonBody: { keep_tail: keepTail },
    });
    return data;
  }

  // ==========================================================================
  // Real Prompt-Curated Live Feed (`/api/feed` + Persistent Local Cache)
  // ==========================================================================

  private feedMemory: {
    preferences?: FeedPreferences;
    cache?: { fetchedAt: string | null; items: FeedCuratedItem[] };
  } = {};
  private feedRevision = 0;
  private readonly feedListeners = new Set<() => void>();

  getFeedRevision(): number {
    return this.feedRevision;
  }

  onFeedSourceChange(notify: () => void): () => void {
    this.feedListeners.add(notify);
    return () => this.feedListeners.delete(notify);
  }

  // Only the managed desktop and the legacy credential-free local bridge own
  // local feed storage. Cookie and bearer clients keep a connection-local cache.
  hasLocalFeedOwner(): boolean {
    if (this.bearerToken) return false;
    if (!this.hasDistinctStudioBridge()) return usesManagedCueMeshOrigin(this.baseUrl);
    return !!parseLoopbackOriginPort(this.baseUrl) && !!parseLoopbackOriginPort(this.studioBridgeUrl);
  }

  private feedStorageKey(key: string): string {
    return this.hasDistinctStudioBridge() ? `${key}:${this.baseUrl}:${this.studioBridgeUrl}` : key;
  }

  readLocalFeedPrefs(patch?: Partial<FeedPreferences>): FeedPreferences {
    if (!this.hasLocalFeedOwner()) {
      const prefs = normalizeFeedPreferences(this.feedMemory.preferences, patch);
      if (patch) this.feedMemory.preferences = prefs;
      return prefs;
    }
    let saved: Partial<FeedPreferences> = {};
    let migratedFromUnscoped = false;
    try {
      if (typeof window !== 'undefined') {
        const scopedKey = this.feedStorageKey(FEED_PREFS_STORAGE_KEY);
        const scopedRaw =
          window.localStorage.getItem(scopedKey) ||
          window.localStorage.getItem(this.feedStorageKey(LEGACY_FEED_PREFS_STORAGE_KEY));
        // Migrate historical unscoped preferences for a credential-free browser
        // connection with a distinct local bridge while keeping authenticated
        // connections and alternate Tauri bridges isolated.
        const raw =
          scopedRaw ||
          (!isTauriSetupRuntime() && this.hasDistinctStudioBridge()
            ? window.localStorage.getItem(FEED_PREFS_STORAGE_KEY) ||
              window.localStorage.getItem(LEGACY_FEED_PREFS_STORAGE_KEY)
            : null);
        if (raw) {
          const parsed = JSON.parse(raw) as unknown;
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            saved = parsed as Partial<FeedPreferences>;
            migratedFromUnscoped = !scopedRaw;
          }
        }
      }
    } catch {
      // Ignore restricted storage
    }
    const next = normalizeFeedPreferences(saved, patch);
    if (!patch && !migratedFromUnscoped) return next;
    try {
      if (typeof window !== 'undefined') {
        window.localStorage.setItem(this.feedStorageKey(FEED_PREFS_STORAGE_KEY), JSON.stringify(next));
      }
    } catch {
      // Ignore
    }
    return next;
  }

  readLocalFeedCache(): { fetchedAt: string | null; items: FeedCuratedItem[] } {
    if (!this.hasLocalFeedOwner()) return this.feedMemory.cache ?? { fetchedAt: null, items: [] };
    try {
      if (typeof window !== 'undefined') {
        // The historical browser bridge used the unscoped key. Inside Tauri
        // that key belongs to the managed desktop, never an alternate bridge.
        const raw = window.localStorage.getItem(this.feedStorageKey(FEED_CACHE_STORAGE_KEY)) ??
          (!isTauriSetupRuntime() ? window.localStorage.getItem(FEED_CACHE_STORAGE_KEY) : null);
        if (raw) {
          const parsed = JSON.parse(raw) as {
            fetchedAt?: string;
            items?: FeedCuratedItem[];
          };
          return {
            fetchedAt: isFeedTimestamp(parsed.fetchedAt) ? parsed.fetchedAt : null,
            items: Array.isArray(parsed.items) ? parsed.items.filter(isCuratedArticle) : [],
          };
        }
      }
    } catch {
      // Ignore restricted storage
    }
    return { fetchedAt: null, items: [] };
  }

  writeLocalFeedCache(payload: {
    fetchedAt: string;
    preferences: FeedPreferences;
    items: FeedCuratedItem[];
  }): void {
    if (!this.hasLocalFeedOwner()) {
      this.feedMemory.preferences = payload.preferences;
      this.feedMemory.cache = { fetchedAt: payload.fetchedAt || null, items: payload.items };
      return;
    }
    try {
      if (typeof window !== 'undefined') {
        window.localStorage.setItem(
          this.feedStorageKey(FEED_PREFS_STORAGE_KEY),
          JSON.stringify(normalizeFeedPreferences(payload.preferences)),
        );
        window.localStorage.setItem(
          this.feedStorageKey(FEED_CACHE_STORAGE_KEY),
          JSON.stringify({
            fetchedAt: payload.fetchedAt,
            items: payload.items,
          }),
        );
      }
    } catch {
      // Ignore storage quota errors
    }
  }

  private readonly feedFetchTimeoutMs = 10_000;

  private feedRequestOptions(init?: RequestInit): RequestInit {
    const separate = this.hasDistinctStudioBridge();
    return {
      ...init,
      cache: 'no-store',
      redirect: 'error',
      credentials: separate ? 'omit' : 'include',
      headers: separate ? init?.headers : this.headers(!!init?.body),
    };
  }

  private fetchFeedWithTimeout(url: string, init?: RequestInit) {
    return withFeedDeadline(async signal => {
      const response = await fetch(url, { ...this.feedRequestOptions(init), signal });
      const body: FeedResponse | null = response.ok ? await response.json() : null;
      if (response.ok && body?.ok !== false) requireFeedSnapshot(body);
      return { ok: response.ok, status: response.status, body };
    }, this.feedFetchTimeoutMs);
  }

  private discardedFeedResponse(): FeedResponse {
    return this.buildFailedFeedResponse({ fetchedAt: null, items: [] }, normalizeFeedPreferences(), 'Feed source changed', false);
  }

  private isFeedEndpointUnavailableStatus(status: number): boolean {
    return status === 404 || status === 405 || status === 501;
  }

  private buildFailedFeedResponse(
    cached: { fetchedAt: string | null; items: FeedCuratedItem[] },
    prefs: FeedPreferences,
    error: string,
    unavailable: boolean,
  ): FeedResponse {
    const merged = mergeFeedItemsWithCache(cached.items, [], prefs);
    return {
      ok: false,
      fetchedAt: cached.fetchedAt || '',
      fromCache: merged.items.length > 0,
      freshCount: 0,
      totalCachedCount: merged.items.length,
      unavailable,
      error,
      preferences: prefs,
      items: merged.items,
    };
  }

  private formatFeedFetchError(err: unknown): string {
    if (err && typeof err === 'object' && 'name' in err && (err as { name?: unknown }).name === 'AbortError') {
      return 'Feed request timed out';
    }
    return 'Network error';
  }

  async getFeed(refresh = false): Promise<FeedResponse> {
    const revision = this.feedRevision;
    const cached = this.readLocalFeedCache();
    const localPrefs = this.readLocalFeedPrefs();
    try {
      const resp = await this.fetchFeedWithTimeout(
        `${this.studioBridgeUrl}/api/feed${refresh ? '?refresh=1' : ''}`,
      );
      if (revision !== this.feedRevision) return this.discardedFeedResponse();
      if (resp.ok) {
        const body = resp.body;
        if (body.ok === false) {
          return this.buildFailedFeedResponse(
            cached,
            localPrefs,
            'Feed request failed',
            Boolean(body.unavailable),
          );
        }
        const prefs = normalizeFeedPreferences(localPrefs, body.preferences);
        const merged = mergeFeedItemsWithCache(cached.items, body.items ?? [], prefs);
        const result: FeedResponse = {
          ...body,
          ok: true,
          unavailable: false,
          fetchedAt: body.fetchedAt,
          fromCache: Boolean(body.fromCache),
          freshCount: body.fromCache ? 0 : merged.freshCount,
          totalCachedCount: merged.items.length,
          preferences: prefs,
          items: merged.items,
        };
        this.writeLocalFeedCache(result);
        return result;
      }
      return this.buildFailedFeedResponse(
        cached,
        localPrefs,
        `HTTP ${resp.status}`,
        this.isFeedEndpointUnavailableStatus(resp.status),
      );
    } catch (err) {
      if (revision !== this.feedRevision) return this.discardedFeedResponse();
      return this.buildFailedFeedResponse(
        cached,
        localPrefs,
        this.formatFeedFetchError(err),
        false,
      );
    }
  }

  async refreshFeed(patch?: Partial<FeedPreferences>): Promise<FeedResponse> {
    const revision = this.feedRevision;
    const cached = this.readLocalFeedCache();
    const prefs = this.readLocalFeedPrefs();
    try {
      const resp = await this.fetchFeedWithTimeout(`${this.studioBridgeUrl}/api/feed/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch ?? {}),
      });
      if (revision !== this.feedRevision) return this.discardedFeedResponse();
      if (resp.ok) {
        const body = resp.body;
        if (body.ok === false) {
          return this.buildFailedFeedResponse(
            cached,
            prefs,
            'Feed refresh failed',
            Boolean(body.unavailable),
          );
        }
        const nextPrefs = normalizeFeedPreferences(normalizeFeedPreferences(prefs, patch), body.preferences);
        const merged = mergeFeedItemsWithCache(cached.items, body.items ?? [], nextPrefs);
        const result: FeedResponse = {
          ...body,
          ok: true,
          unavailable: false,
          fetchedAt: body.fetchedAt,
          fromCache: Boolean(body.fromCache),
          freshCount: body.fromCache ? 0 : merged.freshCount,
          totalCachedCount: merged.items.length,
          preferences: nextPrefs,
          items: merged.items,
        };
        this.writeLocalFeedCache(result);
        return result;
      }
      return this.buildFailedFeedResponse(
        cached,
        prefs,
        `HTTP ${resp.status}`,
        this.isFeedEndpointUnavailableStatus(resp.status),
      );
    } catch (err) {
      if (revision !== this.feedRevision) return this.discardedFeedResponse();
      return this.buildFailedFeedResponse(
        cached,
        prefs,
        this.formatFeedFetchError(err),
        false,
      );
    }
  }

  async updateFeedPreferences(
    patch: Partial<FeedPreferences> & { refresh?: boolean },
  ): Promise<FeedResponse> {
    const revision = this.feedRevision;
    const cached = this.readLocalFeedCache();
    const prefs = this.readLocalFeedPrefs(patch.refresh ? undefined : patch);
    try {
      const resp = await this.fetchFeedWithTimeout(`${this.studioBridgeUrl}/api/feed/preferences`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      if (revision !== this.feedRevision) return this.discardedFeedResponse();
      if (resp.ok) {
        const body = resp.body;
        if (body.ok === false) {
          return this.buildFailedFeedResponse(
            cached,
            prefs,
            'Feed preferences update failed',
            Boolean(body.unavailable),
          );
        }
        const nextPrefs = normalizeFeedPreferences(normalizeFeedPreferences(prefs, patch), body.preferences);
        const merged = mergeFeedItemsWithCache(cached.items, body.items ?? [], nextPrefs);
        const result: FeedResponse = {
          ...body,
          ok: true,
          unavailable: false,
          fetchedAt: patch.refresh ? body.fetchedAt : cached.fetchedAt || '',
          fromCache: !patch.refresh || Boolean(body.fromCache),
          freshCount: !patch.refresh || body.fromCache ? 0 : merged.freshCount,
          totalCachedCount: merged.items.length,
          preferences: nextPrefs,
          items: merged.items,
        };
        if (result.fetchedAt) {
          this.writeLocalFeedCache(result);
        }
        return result;
      }
      return this.buildFailedFeedResponse(
        cached,
        prefs,
        `HTTP ${resp.status}`,
        this.isFeedEndpointUnavailableStatus(resp.status),
      );
    } catch (err) {
      if (revision !== this.feedRevision) return this.discardedFeedResponse();
      return this.buildFailedFeedResponse(
        cached,
        prefs,
        this.formatFeedFetchError(err),
        false,
      );
    }
  }

  async toggleFeedLike(
    id: string,
    item?: FeedCuratedItem,
  ): Promise<{ ok: boolean; id: string; liked: boolean; likedIds: string[] }> {
    const revision = this.feedRevision;
    try {
      const resp = await fetch(`${this.studioBridgeUrl}/api/feed/like`, this.feedRequestOptions({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, item }),
      }));
      if (resp.ok) {
        return (await resp.json()) as { ok: boolean; id: string; liked: boolean; likedIds: string[] };
      }
    } catch {
      // Fall back to local storage
    }
    if (revision !== this.feedRevision) return { ok: false, id, liked: false, likedIds: [] };
    const current = this.readLocalFeedPrefs();
    const exists = current.likedIds.includes(id);
    const likedIds = exists
      ? current.likedIds.filter((x) => x !== id)
      : [...current.likedIds, id];
    const nextPrefs = this.readLocalFeedPrefs({ likedIds });
    const cached = this.readLocalFeedCache();
    if (cached.items.length > 0) {
      this.writeLocalFeedCache({
        fetchedAt: cached.fetchedAt || '',
        preferences: nextPrefs,
        items: cached.items.map((it) => (it.id === id ? { ...it, liked: !exists } : it)),
      });
    }
    return { ok: true, id, liked: !exists, likedIds };
  }

  // ==========================================================================
  // Dynamic DCC-MCP Gateway & Independent MCP Server Configuration + Web Reader
  // ==========================================================================

  private buildDefaultRuntimeConfig(patch?: Partial<StudioRuntimeConfig>): StudioRuntimeConfig {
    let saved: Partial<StudioRuntimeConfig> = {};
    try {
      if (typeof window !== 'undefined') {
        const raw = window.localStorage.getItem('dcc_buddy_runtime_config_v1');
        if (raw) saved = JSON.parse(raw) as Partial<StudioRuntimeConfig>;
      }
    } catch {
      // Ignore
    }
    const gwUrl = (patch?.dccMcpGatewayUrl ?? saved.dccMcpGatewayUrl ?? 'http://127.0.0.1:9765').replace(
      /\/$/,
      '',
    );
    const cmUrl = (patch?.cuemeshUrl ?? saved.cuemeshUrl ?? this.baseUrl).replace(/\/$/, '');
    const merged: StudioRuntimeConfig = {
      agentName: buddyName(patch?.agentName ?? saved.agentName),
      backend: patch?.backend ?? saved.backend ?? 'claude-code',
      selectedRuntimeId:
        patch?.backend && patch.backend !== saved.backend
          ? patch.backend
          : (patch?.selectedRuntimeId ?? saved.selectedRuntimeId ?? patch?.backend ?? saved.backend ?? 'claude-code'),
      replyLanguage: patch?.replyLanguage ?? saved.replyLanguage ?? 'zh-CN',
      personalAgentHomeDir: patch?.personalAgentHomeDir ?? saved.personalAgentHomeDir ?? '~/.dcc-buddy',
      studioWorkspaceDir: patch?.studioWorkspaceDir ?? saved.studioWorkspaceDir ?? '',
      dccAppPaths: { ...(saved.dccAppPaths ?? {}), ...(patch?.dccAppPaths ?? {}) },
      dccMcpGatewayUrl: gwUrl,
      cuemeshUrl: cmUrl,
      autoScanLocalPorts: patch?.autoScanLocalPorts ?? saved.autoScanLocalPorts ?? true,
      browserAuth: patch?.browserAuth ?? saved.browserAuth ?? {
        agentAccessEnabled: true,
        mode: 'persistent-webview',
        cdpEndpoint: 'http://127.0.0.1:9222',
        authorizedDomains: ['github.com', 'pypi.org', '127.0.0.1', 'localhost'],
      },
      customDccEndpoints: patch?.customDccEndpoints ?? saved.customDccEndpoints ?? [],
      independentMcpServers: patch?.independentMcpServers ?? saved.independentMcpServers ?? [
        {
          id: 'dcc-mcp-gateway',
          name: 'DCC-MCP Gateway',
          transport: 'streamable-http',
          endpoint: `${gwUrl}/mcp`,
          enabled: true,
          builtin: true,
          description: '动态识别网关内注册的所有 DCC 实例（IP / 端口 / 40+ 软件类型自动路由）',
        },
        {
          id: 'cuemesh-magpie-mcp',
          name: 'CueMesh Interactive Artifacts MCP',
          transport: 'streamable-http',
          endpoint: `${cmUrl}/mcp`,
          enabled: true,
          builtin: true,
          description: '单端口交互审阅微应用发布与跨端持久记忆 MCP 服务',
        },
      ],
    };
    try {
      if (typeof window !== 'undefined') {
        window.localStorage.setItem('dcc_buddy_runtime_config_v1', JSON.stringify(merged));
      }
    } catch {
      // Ignore
    }
    return merged;
  }

  async getRuntimeConfig(): Promise<StudioRuntimeConfig> {
    try {
      const resp = await fetch(`${this.studioBridgeUrl}/api/config`);
      if (resp.ok) {
        const body = (await resp.json()) as { config: StudioRuntimeConfig };
        return { ...body.config, agentName: buddyName(body.config.agentName) };
      }
    } catch {
      // Fall back to embedded CueMesh runtime config
    }
    return this.buildDefaultRuntimeConfig();
  }

  async updateRuntimeConfig(patch: Partial<StudioRuntimeConfig>): Promise<StudioRuntimeConfig> {
    try {
      const resp = await fetch(`${this.studioBridgeUrl}/api/config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      if (resp.ok) {
        const body = (await resp.json()) as { config: StudioRuntimeConfig };
        if (patch.backend && body.config?.backend !== patch.backend) {
          throw new Error('Runtime change was not confirmed');
        }
        return { ...body.config, agentName: buddyName(body.config.agentName) };
      }
      if (patch.backend) {
        throw new Error(`Runtime configuration rejected (HTTP ${resp.status})`);
      }
    } catch (error) {
      if (patch.backend) throw error;
      // Fall back to embedded CueMesh identity + local config persistence
    }
    const next = this.buildDefaultRuntimeConfig(patch);
    if (patch.agentName) {
      await this.requestJson('/api/v1/personal/voxy-lead/identity', {
        method: 'PUT',
        jsonBody: { name: next.agentName },
      }).catch(() => undefined);
    }
    return next;
  }

  async getManifestYaml(): Promise<{ path: string; yaml: string }> {
    const resp = await fetch(`${this.studioBridgeUrl}/api/config/manifest`);
    if (!resp.ok) throw new Error(`Get manifest HTTP ${resp.status}`);
    const body = (await resp.json()) as { path: string; yaml: string };
    return { path: body.path, yaml: body.yaml };
  }

  async saveManifestYaml(yaml: string): Promise<{ ok: boolean; path: string }> {
    const resp = await fetch(`${this.studioBridgeUrl}/api/config/manifest`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ yaml }),
    });
    if (!resp.ok) {
      const err = (await resp.json().catch(() => ({}))) as { error?: string };
      throw new Error(err.error || `Save manifest HTTP ${resp.status}`);
    }
    return (await resp.json()) as { ok: boolean; path: string };
  }

  async fetchWebReader(url: string): Promise<WebReaderPayload> {
    const resp = await fetch(
      `${this.studioBridgeUrl}/api/reader?url=${encodeURIComponent(url)}`,
    );
    return (await resp.json()) as WebReaderPayload;
  }

  // ==========================================================================
  // Unified Debug & Audit Trace Logs (`/api/logs`) & Proactive Personal Worker
  // ==========================================================================

  async getTraceLogs(params?: {
    limit?: number;
    category?: string;
    q?: string;
  }): Promise<{ file: string; items: TraceLogEntry[] }> {
    const qs = new URLSearchParams();
    if (params?.limit) qs.set('limit', String(params.limit));
    if (params?.category && params.category !== 'all') qs.set('category', params.category);
    if (params?.q) qs.set('q', params.q);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    try {
      const resp = await fetch(`${this.studioBridgeUrl}/api/logs${suffix}`);
      if (resp.ok) {
        const body = (await resp.json()) as { file?: string; items?: TraceLogEntry[] };
        return {
          file: body.file || '',
          items: Array.isArray(body.items) ? body.items : [],
        };
      }
    } catch {
      // Fall back to native CueMesh /api/v1/personal/voxy-lead/traces
    }
    try {
      const { data } = await this.requestJson<{
        traces?: Array<Record<string, unknown>>;
      }>(`/api/v1/personal/voxy-lead/traces${suffix}`);
      const items: TraceLogEntry[] = (data?.traces ?? []).map((t, idx) => ({
        id: String(t.id ?? `trace_${idx}`),
        ts: String(t.ts ?? t.created_at ?? new Date().toISOString()),
        level: String(t.level ?? 'info'),
        category: String(t.category ?? 'personal'),
        action: String(t.action ?? t.kind ?? 'event'),
        summary: String(t.summary ?? t.detail ?? ''),
        sessionId: typeof t.session_id === 'string' ? t.session_id : null,
        runId: typeof t.run_id === 'string' ? t.run_id : null,
        agentId: typeof t.agent_id === 'string' ? t.agent_id : 'voxy-lead',
      }));
      return { file: 'cuemesh://personal/voxy-lead/traces', items };
    } catch {
      return { file: '', items: [] };
    }
  }

  async postTraceLog(entry: {
    level?: 'info' | 'warn' | 'error';
    category: string;
    action: string;
    summary: string;
    sessionId?: string;
    runId?: string;
    agentId?: string;
    data?: Record<string, unknown>;
  }): Promise<void> {
    await fetch(`${this.studioBridgeUrl}/api/logs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(entry),
    }).catch(() => undefined);
  }

  async clearTraceLogs(): Promise<void> {
    await fetch(`${this.studioBridgeUrl}/api/logs`, { method: 'DELETE' }).catch(() => undefined);
  }

  async getProactiveConfig(agentId = 'voxy-lead'): Promise<ProactiveRuntimeConfig> {
    const { data } = await this.requestJson<{ proactive: ProactiveRuntimeConfig }>(
      `/api/v1/personal/${encodeURIComponent(agentId)}/proactive`,
    );
    return data.proactive;
  }

  async updateProactiveConfig(
    patch: Partial<ProactiveRuntimeConfig>,
    agentId = 'voxy-lead',
  ): Promise<ProactiveRuntimeConfig> {
    const { data } = await this.requestJson<{ proactive: ProactiveRuntimeConfig }>(
      `/api/v1/personal/${encodeURIComponent(agentId)}/proactive`,
      {
        method: 'PUT',
        jsonBody: patch,
      },
    );
    return data.proactive;
  }

  async triggerProactivePulse(
    reason?: string,
    agentId = 'voxy-lead',
  ): Promise<{ ok: boolean; run_id?: string; session_id?: string }> {
    const { data } = await this.requestJson<{ ok: boolean; run_id?: string; session_id?: string }>(
      `/api/v1/personal/${encodeURIComponent(agentId)}/proactive/pulse`,
      {
        method: 'POST',
        jsonBody: reason ? { reason } : {},
      },
    );
    return data;
  }

  // ==========================================================================
  // CueMesh Self-Directed Autonomous Tasks & Sovereign Cloud Federation Sync
  // ==========================================================================

  async listAutonomyTasks(
    agentId = 'voxy-lead',
  ): Promise<{ tasks: AutonomousTaskItem[]; sensor_state: WorldSensorSnapshot }> {
    const { data } = await this.requestJson<{
      tasks: AutonomousTaskItem[];
      sensor_state: WorldSensorSnapshot;
    }>(`/api/v1/personal/${encodeURIComponent(agentId)}/autonomy/tasks`);
    return data;
  }

  async saveAutonomyTask(
    params: {
      id?: string;
      title: string;
      goal: string;
      trigger_kind?: string;
      status?: string;
      priority?: string;
      due_at?: string;
    },
    agentId = 'voxy-lead',
  ): Promise<AutonomousTaskItem[]> {
    const { data } = await this.requestJson<{ ok: boolean; tasks: AutonomousTaskItem[] }>(
      `/api/v1/personal/${encodeURIComponent(agentId)}/autonomy/tasks`,
      {
        method: 'POST',
        jsonBody: params,
      },
    );
    return Array.isArray(data.tasks) ? data.tasks : [];
  }

  async runAutonomyTaskNow(
    taskId: string,
    agentId = 'voxy-lead',
  ): Promise<{ ok: boolean; run_id?: string; session_id?: string; tasks: AutonomousTaskItem[] }> {
    const { data } = await this.requestJson<{
      ok: boolean;
      run_id?: string;
      session_id?: string;
      tasks: AutonomousTaskItem[];
    }>(
      `/api/v1/personal/${encodeURIComponent(agentId)}/autonomy/tasks/${encodeURIComponent(taskId)}/run`,
      {
        method: 'POST',
        jsonBody: {},
      },
    );
    return data;
  }

  async deleteAutonomyTask(taskId: string, agentId = 'voxy-lead'): Promise<AutonomousTaskItem[]> {
    const { data } = await this.requestJson<{ ok: boolean; tasks: AutonomousTaskItem[] }>(
      `/api/v1/personal/${encodeURIComponent(agentId)}/autonomy/tasks/${encodeURIComponent(taskId)}`,
      {
        method: 'DELETE',
      },
    );
    return Array.isArray(data.tasks) ? data.tasks : [];
  }

  async getFederationSyncStatus(agentId = 'voxy-lead'): Promise<FederationSyncStatus> {
    const { data } = await this.requestJson<FederationSyncStatus>(
      `/api/v1/personal/${encodeURIComponent(agentId)}/sync/status`,
    );
    return data;
  }

  async updateFederationSyncConfig(
    params: {
      node_label?: string;
      node_role?: string;
      cloud_upstream_url?: string;
      auto_sync_enabled?: boolean;
      auto_sync_interval_sec?: number;
      join_pairing_token?: string;
      rotate_secret?: boolean;
    },
    agentId = 'voxy-lead',
  ): Promise<FederationSyncStatus> {
    const { data } = await this.requestJson<{ ok: boolean; status: FederationSyncStatus }>(
      `/api/v1/personal/${encodeURIComponent(agentId)}/sync/config`,
      {
        method: 'PUT',
        jsonBody: params,
      },
    );
    return data.status;
  }

  async triggerFederationSyncNow(agentId = 'voxy-lead'): Promise<{
    ok: boolean;
    pushed_accepted: number;
    pulled_applied: number;
    merged_remote_facts: number;
    status: FederationSyncStatus;
  }> {
    const { data } = await this.requestJson<{
      ok: boolean;
      pushed_accepted: number;
      pulled_applied: number;
      merged_remote_facts: number;
      status: FederationSyncStatus;
    }>(`/api/v1/personal/${encodeURIComponent(agentId)}/sync/now`, {
      method: 'POST',
      jsonBody: {},
    });
    return data;
  }

  private async requestDccSetup<T extends DccSetupStatus | DccAdapterInstallResult>(
    command: keyof typeof dccSetupRoutes,
    request: { dcc: string; execute?: boolean },
  ): Promise<T> {
    const revision = this.getConnectionRevision();
    const base = this.baseUrl;
    const bridge = this.studioBridgeUrl;
    const inspect = command === 'inspect_dcc_setup';
    const install = command === 'install_dcc_adapter';
    const execute = request.execute === true;
    const method = inspect ? 'GET' : 'POST';
    const unavailable = () => new Error(i18n.t('dccSetupTransport.unavailable',
      'DCC setup is unavailable on this connection. Check the local DCC Buddy service or Studio connection.'));
    // An empty DCC can select the Studio default. Never guess the target or consent.
    if (typeof request.dcc !== 'string' || !request.dcc.trim() ||
        (request.execute !== undefined && typeof request.execute !== 'boolean')) throw unavailable();
    const route = bridge + '/api/dcc/' + dccSetupRoutes[command];
    const managed = isTauriSetupRuntime() && !this.bearerToken && bridge === base && usesManagedCueMeshOrigin(base);
    const failure = () => {
      if (inspect) return unavailable();
      if (install && !execute) return new Error(i18n.t('dccSetupTransport.planFailed',
        'Could not prepare the installation plan. Check the selected DCC and executable path.'));
      return new Error(i18n.t('dccSetupTransport.unconfirmed',
        'The result is unconfirmed. Check the DCC settings and adapter status before trying again.'));
    };
    const assertCurrent = () => {
      if (revision !== this.getConnectionRevision() || base !== this.baseUrl || bridge !== this.studioBridgeUrl ||
          (managed && !usesManagedCueMeshOrigin(base))) {
        throw new Error(i18n.t('dccSetupTransport.changed',
          'The connection changed. Check the current DCC settings and adapter status.'));
      }
    };
    const checked = (result: T): T => {
      assertCurrent();
      if (!result || typeof result.dccId !== 'string' || !result.dccId) throw failure();
      if (install && result.ok === false) return result;
      if (result.ok !== true || (install && (!('executed' in result) || result.executed !== execute))) {
        throw failure();
      }
      return result;
    };

    // A selected Studio endpoint and the embedded session service are separate authorities.
    const host = managed ? await getCueMeshHostStatus() : null;
    assertCurrent();
    if (managed && (!host?.online || host.loopback_url !== base || !isLoopbackOriginForPort(base, host.port))) {
      throw unavailable();
    }
    if (managed && host?.mode === 'inproc') {
      if (!isLocalSessionReview(host, base)) throw unavailable();
      // An IPC-only ownership check carries no user data. A Studio response,
      // including an empty 404 or 405, can never authorize a local mutation.
      const scope = dccSetupCheck(base, command);
      const proof = await invoke<unknown>('verify_dcc_setup_host', { request: scope }).catch(() => null);
      assertCurrent();
      if (!confirmsNativeDccSetup(proof, scope)) throw unavailable();
      const current = await getCueMeshHostStatus();
      assertCurrent();
      if (!isLocalSessionReview(current, base) || current?.home_dir !== host.home_dir) throw unavailable();
      const args = inspect ? { dcc: request.dcc } : { request };
      return checked(await invoke<T>(command, args).catch(() => { throw failure(); }));
    }

    const url = route + (inspect ? '?dcc=' + encodeURIComponent(request.dcc) : '');
    let response: Response;
    try {
      response = await fetch(url, {
        method, redirect: 'error', cache: 'no-store',
        ...(!inspect && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request) }),
      });
    } catch (error) {
      assertCurrent();
      // A failed transport may have delivered a write. Never resubmit it.
      if ((inspect || (install && !execute)) && isFetchUnavailableError(error)) throw unavailable();
      throw failure();
    }
    assertCurrent();
    if (response.redirected || (response.url && response.url !== url)) throw failure();
    if (response.ok) return checked(await response.json().catch(() => { throw failure(); }));
    const { status } = response;
    if (status === 401 || status === 403) {
      throw new Error(i18n.t('dccSetupTransport.denied', {
        defaultValue: 'DCC setup was denied ({{status}}). Check permissions for this connection.', status,
      }));
    }
    if (inspect) {
      throw new Error(i18n.t('dccSetupTransport.statusFailed', {
        defaultValue: 'Setup status failed ({{status}}). Check the current connection.', status,
      }));
    }
    if (status === 404 || status === 405) throw unavailable();
    throw failure();
  }

  async getDccSetupStatus(dcc: string): Promise<DccSetupStatus> {
    return this.requestDccSetup('inspect_dcc_setup', { dcc });
  }

  async configureDccApp(params: {
    dcc: string;
    executablePath?: string;
    customEndpointUrl?: string;
    transport?: 'mcp' | 'ue_http';
  }): Promise<DccSetupStatus> {
    const { dcc, executablePath, customEndpointUrl, transport } = params;
    return this.requestDccSetup('configure_dcc_setup', {
      dcc,
      ...(executablePath !== undefined && { executablePath }),
      ...(customEndpointUrl !== undefined && { customEndpointUrl }),
      ...(transport !== undefined && { transport }),
    });
  }

  async installDccAdapter(params: {
    dcc: string;
    dccPath?: string;
    execute?: boolean;
  }): Promise<DccAdapterInstallResult> {
    const { dcc, dccPath, execute } = params;
    return this.requestDccSetup('install_dcc_adapter', {
      dcc,
      ...(dccPath !== undefined && { dccPath }),
      ...(execute !== undefined && { execute }),
    });
  }

  async refreshDccScene(dcc: string, instanceId?: string): Promise<{
    ok: boolean;
    dcc: string;
    scene?: string;
    objects: DccSceneObjectItem[];
    selectedPaths?: string[];
    refreshedAt?: string;
  }> {
    const resp = await fetch(`${this.studioBridgeUrl}/api/dcc/refresh-scene`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dcc, ...(instanceId ? { instanceId } : {}) }),
    });
    if (!resp.ok) {
      throw new Error(`Refresh scene failed (${resp.status})`);
    }
    const body = (await resp.json()) as {
      ok: boolean;
      dcc: string;
      scene?: string;
      objects?: DccSceneObjectItem[];
      selectedPaths?: string[];
      refreshedAt?: string;
      instanceId?: string;
    };
    if (instanceId && body.ok && body.instanceId && body.instanceId !== instanceId) {
      return { ok: false, dcc: body.dcc, objects: [] };
    }
    return {
      ok: Boolean(body.ok),
      dcc: body.dcc || dcc,
      scene: body.scene,
      objects: Array.isArray(body.objects) ? body.objects : [],
      selectedPaths: body.selectedPaths,
      refreshedAt: body.refreshedAt,
    };
  }
}

export const cuemeshClient = new CueMeshClient();


