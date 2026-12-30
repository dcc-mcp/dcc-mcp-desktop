import type { CueMeshAgentAdmission } from '../../../types/workbench';
import type { ToolEventData } from '../../../lib/assistantExecution';
import type { SessionEventPosition } from '../../../lib/cueMeshCursor';
import type { PolicyProvider, SessionPolicyReader } from '../../../api/sessionPolicy';
import { invoke } from '@tauri-apps/api/core';
import { resolveRuntimeProvider } from './runtimeContract.ts';
import {
  flattenPermissionOptionValues, isPermissionAcpOption, supportsNativePermissionMode, type PermissionAcpOption,
} from './permissionModes.ts';

export { resolveRuntimeProvider };

export interface Agent extends CueMeshAgentAdmission {
  id: string;
  profile?: string;
  type?: string;
  name: string | null;
  provider: string | null;
  avatar: string | null;
  description: string | null;
  instructions: string | null;
  model: string | null;
  capabilities: { acp: string; sessions?: string };
}

export interface DccReadScope {
  app: string;
  instance_id: string;
  gateway_id: string;
}

export interface DccAssignmentSource extends DccReadScope {
  run_id: string;
  display_id?: string | null;
}

export interface AgentRuntime {
  agent_id: string;
  capabilities?: {
    reference_images?: boolean;
    max_reference_images?: number;
    max_reference_image_bytes?: number;
    max_attachments?: number;
  };
  entrypoints: Record<string, RuntimeEntrypoint>;
  runtime_provider?: RuntimeProvider | null;
  runtime_contract?: RuntimeProvider | null;
  subagents?: {
    parent?: boolean;
    target?: boolean;
    dcc_read_target?: boolean;
    assignment_options?: boolean;
  };
}

export type RuntimeOptionsSource = 'run_options' | 'session_options' | 'session_discovery';

export interface RuntimeProvider {
  id: string;
  kind: 'agent' | 'orchestrator';
  registered: boolean;
  execution?: 'native' | 'remote';
  options_source?: RuntimeOptionsSource | null;
  capabilities: {
    prompt: boolean;
    model_options?: boolean;
    thought_level_options?: boolean;
    dcc_context?: boolean;
    reference_images?: boolean;
    runtime_approvals?: boolean;
    per_run_skills?: boolean;
    subagent_parent?: boolean;
    subagent_target?: boolean;
    subagent_dcc_read_target?: boolean;
    mcp_plugin_binding?: boolean;
  };
  availability?: {
    command?: 'not_configured' | 'not_found' | 'not_executable' | 'resolved';
    command_available?: boolean;
    configured?: boolean;
    can_submit?: boolean;
    connection?: 'unverified';
    login?: 'unknown';
  } | null;
}

export interface RuntimeEntrypoint {
  configured?: boolean;
  available?: boolean;
  transport?: string;
  protocol?: string;
  existing_session_only?: boolean;
  runtime_configurable?: boolean;
  stage?: 'stopped' | 'initialized';
  source?: 'memory' | 'environment' | 'disabled' | 'unconfigured';
  image_input?: 'supported' | 'unsupported' | 'unknown';
  controls?: { model?: string; effort?: string; instructions?: string } | null;
}

export interface WorkBuddyCloudConnectionStatus {
  source?: RuntimeEntrypoint['source'];
  configured: boolean;
  can_submit?: boolean;
  connection?: unknown;
  login?: unknown;
}

export const WORKBUDDY_HTTP_AUTH_METHODS = ['external', 'internal', 'ioa'] as const;
export type WorkbuddyHttpAuthMethod = typeof WORKBUDDY_HTTP_AUTH_METHODS[number];
/** `cancellation_requested` acknowledges DELETE 202; `cancelled` confirms the pending POST ended. */
export type WorkbuddyHttpAuthStatus =
  | 'unknown'
  | 'session_verified'
  | 'cancelled'
  | 'cancellation_requested';

export interface WorkbuddyHttpAuthResponse {
  status: WorkbuddyHttpAuthStatus;
  methods: WorkbuddyHttpAuthMethod[];
}

export type WorkbuddyHttpAuthRequest =
  | { kind: 'workbuddy_http_auth'; id: string }
  | { kind: 'start_workbuddy_http_auth'; id: string; method_id: WorkbuddyHttpAuthMethod; attempt_id: string }
  | { kind: 'cancel_workbuddy_http_auth'; id: string; attempt_id: string };

export type WorkbuddyHttpRuntimeStage =
  | 'installed'
  | 'starting'
  | 'initialized'
  | 'unsupported_installation'
  | 'unsupported_platform';

export type WorkbuddyHttpRuntimeStatus =
  | { stage: 'initialized'; version: string; login: 'unknown' }
  | { stage: 'installed' | 'unsupported_installation'; supported_version: string; login: 'unknown' }
  | { stage: 'starting' | 'unsupported_platform'; login: 'unknown' };

export type WorkbuddyHttpRuntimeRequest =
  | { kind: 'workbuddy_http_runtime'; id: string }
  | { kind: 'start_workbuddy_http_runtime'; id: string }
  | { kind: 'stop_workbuddy_http_runtime'; id: string };

export type WorkbuddyHttpRuntimeStopResult = null;

export const WORKBUDDY_HTTP_RUNTIME_FAILURE_PREFIX = 'workbuddy_runtime:';
export const WORKBUDDY_HTTP_RUNTIME_FAILURE_CODES = [
  'unsupported_installation',
  'unsupported_platform',
  'runtime_environment_unavailable',
  'signature_verification_failed',
  'runtime_preparation_failed',
  'process_start_failed',
  'process_exited',
  'listener_verification_failed',
  'listener_timeout',
  'acp_initialization_failed',
] as const;

export type WorkbuddyHttpRuntimeFailureCode = typeof WORKBUDDY_HTTP_RUNTIME_FAILURE_CODES[number];

export function parseWorkbuddyHttpRuntimeFailure(
  cause: unknown,
): WorkbuddyHttpRuntimeFailureCode | null {
  const detail = cause instanceof Error ? cause.message : String(cause);
  if (!detail.startsWith(WORKBUDDY_HTTP_RUNTIME_FAILURE_PREFIX)) return null;
  const code = detail.slice(WORKBUDDY_HTTP_RUNTIME_FAILURE_PREFIX.length);
  return (WORKBUDDY_HTTP_RUNTIME_FAILURE_CODES as readonly string[]).includes(code)
    ? code as WorkbuddyHttpRuntimeFailureCode
    : null;
}

/** A listener is ready only when the backend stage is exactly `initialized`. */
export function isWorkbuddyHttpRuntimeInitialized(
  status: WorkbuddyHttpRuntimeStatus | null | undefined,
): status is Extract<WorkbuddyHttpRuntimeStatus, { stage: 'initialized' }> {
  return status?.stage === 'initialized' && status.login === 'unknown';
}

export interface Session {
  id: string;
  agent_id: string;
  updated_at: string;
  title?: string | null;
}

export interface SessionForkRequest {
  source_session_id: string;
  target_agent_id: string;
  key: string;
  through_seq?: number;
}

export interface SessionForkResponse {
  session: Session;
  source_session_id: string;
  copied_messages: number;
  created: boolean;
}

export interface SubagentRecipient {
  agent_id: string; label: string; task: string; instructions: string; skill_ids: string[];
}
export type SubagentSuggestion = SubagentRecipient;
export interface SubagentPendingApproval {
  approval_id: string;
  session_id: string;
  run_id: string;
  expires_at: string;
}
export interface SubagentChild {
  proposal_id: string; agent_id: string; session_id: string; run_id: string; label: string; status: string | null;
  /** Local rail projection only. Never use a roster status alone as a stop target. */
  stopDisabled?: boolean;
  mode?: string; can_continue?: boolean; effective_skill_ids?: string[] | null;
  dcc_read_scope?: DccReadScope | null;
  pending_approvals?: SubagentPendingApproval[] | null;
}
export interface SubagentAssignmentResult { children: SubagentChild[] }
export function mergeSubagentChildren(existing: readonly SubagentChild[], assigned: readonly SubagentChild[]) {
  const merged = new Map<string, SubagentChild>();
  for (const child of assigned) merged.set(`${child.session_id}:${child.run_id}`, child);
  for (const child of existing) {
    const key = `${child.session_id}:${child.run_id}`;
    if (!merged.has(key)) merged.set(key, child);
  }
  return [...merged.values()];
}
export interface SubagentState {
  proposal: { id: string; children: SubagentSuggestion[] } | null;
  children: SubagentChild[];
  parent: { session_id: string; proposal_id: string; mode?: string; can_continue?: boolean;
    effective_skill_ids?: string[] | null; dcc_read_scope?: DccReadScope | null } | null;
  pending_approvals?: SubagentPendingApproval[] | null;
}

export interface Message {
  id: string;
  session_id?: string;
  images?: readonly import('../../../vendor/conversation/images').PublishedImage[];
  role: string;
  content: string;
  run_id?: string;
  dcc_assignment_source?: DccAssignmentSource;
  context?: { kind: string; app: string; host?: string; captured_at?: string; attrs?: Record<string, unknown> };
  seq?: number;
  created_at?: string;
}

const fullDccInstanceId = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function supportsDccReadAssignment(
  runtime: Pick<AgentRuntime, 'subagents' | 'runtime_contract' | 'runtime_provider'> | null | undefined,
) {
  const provider = resolveRuntimeProvider(runtime);
  if (provider) {
    return provider.capabilities?.subagent_dcc_read_target === true;
  }
  return runtime?.subagents?.dcc_read_target === true;
}

export function readDccAssignmentSource(
  message: Pick<Message, 'run_id' | 'dcc_assignment_source'> | null | undefined,
): DccAssignmentSource | undefined {
  const source = message?.dcc_assignment_source as Partial<Record<keyof DccAssignmentSource, unknown>> | null | undefined;
  const messageRunId = message?.run_id as unknown;
  if (!source
    || typeof source.run_id !== 'string' || !source.run_id.trim()
    || typeof source.app !== 'string' || !source.app.trim()
    || typeof source.instance_id !== 'string' || !fullDccInstanceId.test(source.instance_id)
    || typeof source.gateway_id !== 'string' || !source.gateway_id.trim()
    || (messageRunId != null && typeof messageRunId !== 'string')
    || (typeof messageRunId === 'string' && messageRunId !== source.run_id)) return;
  return source as DccAssignmentSource;
}

export function dccSourceMatchesInventory(
  source: DccAssignmentSource | null | undefined,
  instances: readonly DccInstance[],
) {
  if (!source) return false;
  return instances.some((instance) => instance.id === source.instance_id
    && instance.app === source.app
    && typeof instance.gateway_id === 'string'
    && instance.gateway_id === source.gateway_id);
}

export function dccAssignmentConfirmationKey(
  connection: Connection,
  sessionId: string,
  messageId: string,
  recipient: SubagentRecipient,
  source: DccAssignmentSource,
) {
  return JSON.stringify([
    connection.baseUrl, connection.token, sessionId, messageId, recipient.agent_id,
    recipient.label, recipient.task, source.run_id, source.app, source.instance_id, source.gateway_id,
  ]);
}

export interface BotConfig {
  name: string;
  agent_id: string;
  workflow_id: string;
  instance_id: string;
  input: Record<string, unknown>;
  enabled: boolean;
}
export interface Bot { id: string; revision: number; config: BotConfig }
export interface ScheduleConfig { interval_seconds: number; start_at_unix: number; enabled: boolean }
export interface BotSchedule {
  id: string; revision: number; config: ScheduleConfig;
  next_run_at_unix: number; last_run_id?: string | null; last_error?: string | null;
}

export interface DccInstance {
  id: string;
  app: string;
  label: string;
  host_pid?: number | null;
  gateway_id?: string | null;
  version?: string | null;
  instance_type?: 'gui' | 'standalone' | null;
  files?: string[];
}

export function mapDccInventory(payload: unknown): DccInstance[] {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return [];
  const response = payload as { instances?: unknown; gateway?: unknown };
  if (!Array.isArray(response.instances)) return [];
  const gateway = response.gateway;
  const rawGatewayId = gateway && typeof gateway === 'object' && !Array.isArray(gateway)
    ? (gateway as { gateway_id?: unknown }).gateway_id
    : undefined;
  const gatewayId = typeof rawGatewayId === 'string'
    && rawGatewayId.trim()
    && rawGatewayId === rawGatewayId.trim() ? rawGatewayId : undefined;
  return response.instances.flatMap((instance) => instance && typeof instance === 'object' && !Array.isArray(instance)
    ? [{ ...(instance as DccInstance), gateway_id: gatewayId }]
    : []);
}

export interface DccSkill { name: string; loaded: boolean; tool_count: number }

export interface AgentResourceList<T> {
  status: 'supported' | 'unknown' | 'unsupported';
  items?: T[];
  reason?: string | null;
}

interface AgentResource {
  id: string;
  name: string;
  description?: string | null;
  enabled: boolean;
  source: string;
  drift: boolean;
}

export interface AgentSkill extends AgentResource { version?: string | null }
export interface AgentPlugin extends AgentResource { transport?: string | null }

export interface PluginSearchRemote {
  transport: 'streamable-http';
  endpoint: string;
  host: string | null;
  declared_headers: string[];
}

export interface PluginSearchEntry {
  id: string;
  name: string;
  description: string | null;
  version: string;
  review: 'community';
  remotes: PluginSearchRemote[];
}

export interface PluginSearchResponse {
  source: 'mcp-registry';
  plugins: PluginSearchEntry[];
  next_cursor: string | null;
}

export interface InstalledPluginRegistration {
  id: string;
  version: string;
  endpoint: string;
}

export interface InstalledPluginsResponse {
  plugins: Record<string, InstalledPluginRegistration>;
}

export interface PluginConnection {
  id: string;
  enabled: boolean;
  agent_id?: string;
  plugin_id?: string;
}

export interface PluginBindingConnection {
  id: string;
  kind: 'mcp_binding';
  agent_id: string;
  plugin_id: string;
  enabled: boolean;
}

export interface McpBindingIndex {
  ids: Record<string, string>;
  ambiguous: string[];
  invalid: string[];
  error?: string;
}

function safeConnectionId(value: unknown): value is string {
  return typeof value === 'string'
    && value.length > 0
    && value === value.trim()
    && value !== '.'
    && value !== '..'
    && !/\p{Cc}/u.test(value);
}

export function readMcpBindingConnections(
  payload: unknown,
  agentId: string,
  pluginIds: readonly string[],
): McpBindingIndex {
  const result: McpBindingIndex = { ids: {}, ambiguous: [], invalid: [] };
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)
    || !Array.isArray((payload as { connections?: unknown }).connections)) {
    result.error = 'CueMesh returned an invalid connection list';
    return result;
  }

  const requested = new Set(pluginIds);
  const enabledIds = new Map<string, string[]>();
  const invalid = new Set<string>();
  for (const value of (payload as { connections: unknown[] }).connections) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    const connection = value as Record<string, unknown>;
    if (connection.kind !== 'mcp_binding' || connection.agent_id !== agentId) continue;
    if (typeof connection.plugin_id !== 'string' || !requested.has(connection.plugin_id)) continue;
    const pluginId = connection.plugin_id;
    if (typeof connection.enabled !== 'boolean' || !safeConnectionId(connection.id)) {
      invalid.add(pluginId);
      continue;
    }
    if (!connection.enabled) continue;
    const ids = enabledIds.get(pluginId) ?? [];
    ids.push(connection.id);
    enabledIds.set(pluginId, ids);
  }

  for (const pluginId of requested) {
    if (invalid.has(pluginId)) {
      result.invalid.push(pluginId);
      continue;
    }
    const ids = enabledIds.get(pluginId) ?? [];
    if (ids.length === 1) result.ids[pluginId] = ids[0];
    else if (ids.length > 1) result.ambiguous.push(pluginId);
  }
  return result;
}

export interface Run {
  id: string;
  status: string;
  kind?: string;
  source?: string;
  session_id?: string | null;
  agent_id?: string | null;
  output?: string;
  error?: string;
}

export interface TeamStep {
  id: string;
  label: string;
  agent_id: string;
}

export interface TeamRun {
  id: string;
  workflow_id: string;
  name: string;
  status: string;
  instance_id: string;
  error?: string | null;
  steps: (TeamStep & { status: string; result?: {
    output: unknown; request_id?: string; run_id?: string; error?: string;
  } | null })[];
}

import type { CommandExecutionApprovalIdentity } from '../../../lib/approvalDescription.ts';

export interface PromptEvent extends SessionEventPosition {
  event_type: string;
  data: ToolEventData & { message_id?: string; role?: string; title?: string; detail?: string; expires_at?: string;
    call_id?: string; tool_call_id?: string; approval_kind?: string;
    command_execution?: CommandExecutionApprovalIdentity;
    options?: Array<{ id: string; label: string; kind: string }>; ui?: unknown };
}

export interface RunApproval {
  run_id: string;
  approval_id: string;
  title: string;
  detail: string;
  expires_at: string;
  options: Array<{ id: string; label: string; kind: string }>;
  ui?: unknown;
  call_id?: string;
  approval_kind?: string;
  command_execution?: CommandExecutionApprovalIdentity;
  native_command_identified?: boolean;
}

export interface SessionEventPage {
  events: PromptEvent[];
  next_after: number;
}

export interface MessageHistory {
  messages: Message[];
  event_cursor: number;
}

export interface InboxItem {
  id: string;
  kind: 'conversation' | 'approval' | 'run_outcome' | 'delivery_issue';
  agent_id?: string | null;
  title: string;
  preview: string;
  source: string;
  updated_at: string;
  activity_revision: number;
  revision: number;
  unread: boolean;
  pinned: boolean;
  archived: boolean;
  pending: boolean;
  target: { session_id?: string | null; message_seq?: number; run_id?: string | null; approval_id?: string | null;
    team_run_id?: string | null; instance_id?: string | null };
}

export type InboxFilter = 'all' | 'unread' | 'archived';
export interface InboxPage {
  items: InboxItem[];
  next_cursor: string | null;
  sync_cursor: number;
  counts: { active_unread: number; pending_approvals: number };
}

export interface Provider {
  id: string;
  name: string;
  runtime_kind: string;
  health_status: string;
  actions: string[];
}

export interface Operation {
  id: string;
  state: 'queued' | 'running' | 'succeeded' | 'failed';
}

export interface Channel {
  id: string;
  type: string;
  status: { configured: boolean; connected: boolean; transport: string };
}

export interface Preferences {
  theme: 'system' | 'light' | 'dark';
  locale: string | null;
}

export type AgentProfile = Record<'name' | 'avatar' | 'description' | 'instructions', string>;
export interface Connection { baseUrl: string; token: string }
export interface Reply<T> { data: T; revision: number | null }

export const MAX_RUN_SKILL_IDS = 16;

export type RunOptions = Partial<{
  permission_mode: 'approval' | 'workspace-write';
  model: string;
  effort: string;
  tier: string;
  skill_ids: readonly string[];
}>;

export function validateRunOptions(options: RunOptions): RunOptions {
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw new Error('CueMesh run options must be an object');
  }
  if (options.permission_mode !== undefined && options.permission_mode !== 'approval' &&
      options.permission_mode !== 'workspace-write') throw new Error('Unsupported desktop permission mode');
  if (options.skill_ids === undefined) return { ...options };
  if (!Array.isArray(options.skill_ids)) {
    throw new Error('CueMesh run Skill IDs must be an array of strings');
  }
  if (options.skill_ids.length > MAX_RUN_SKILL_IDS) {
    throw new Error(`CueMesh run Skill IDs must contain at most ${MAX_RUN_SKILL_IDS} entries`);
  }

  const seen = new Set<string>();
  for (const skillId of options.skill_ids) {
    if (typeof skillId !== 'string' || !skillId || skillId.trim() !== skillId || /\p{Cc}/u.test(skillId)) {
      throw new Error('CueMesh run Skill IDs must be non-empty untrimmed strings');
    }
    if (seen.has(skillId)) throw new Error('CueMesh run Skill IDs must be unique');
    seen.add(skillId);
  }
  return { ...options, skill_ids: [...options.skill_ids] };
}

export interface RunOptionsCatalog { models: string[]; model_labels?: Record<string, string>; efforts: string[]; tiers: string[]; fast_models?: string[] }
export type SubagentAssignmentOptions = Pick<RunOptions, 'model' | 'effort'>;
export interface AcpOptionValue { value: string; name: string }
export interface AcpOption { id: string; name: string; category: 'model' | 'thought_level' | 'mode'; currentValue?: string | null; options: Array<AcpOptionValue | { group?: string; name?: string; options: AcpOptionValue[] }> }

export type WorkspaceRead =
  | { kind: 'workspace'; op: 'nodes' }
  | { kind: 'workspace'; op: 'node_file'; node_id: string; instance_id: string; runtime_version: string;
      run_id: string; attempt: number; cwd: string; base_commit: string; path: string }
  | { kind: 'workspace'; op: 'task' | 'commands'; run_id: string }
  | { kind: 'workspace'; op: 'output'; artifact_id: string; session_id: string; read_token: string;
      start_line: number; char_offset: number };

export type Request =
  | WorkspaceRead
  | { kind: 'team_workflows' | 'team_runs' }
  | { kind: 'bots' }
  | { kind: 'save_bot'; id: string; revision: number; config: BotConfig }
  | { kind: 'bot_schedules'; id: string }
  | { kind: 'save_bot_schedule'; id: string; schedule_id: string; revision: number; config: ScheduleConfig }
  | { kind: 'start_bot'; id: string; key: string }
  | { kind: 'upload_image'; session_id: string; name: string; mime_type: string; data: string }
  | { kind: 'reference_image'; session_id: string; id: string }
  | { kind: 'team_run' | 'cancel_team_run'; id: string }
  | { kind: 'start_team_run'; id: string; instance_id: string; input: Record<string, unknown>; key: string }
  | { kind: 'dcc_instances' }
  | { kind: 'dcc_context'; instance_id: string }
  | { kind: 'dcc_skills'; instance_id: string }
  | { kind: 'load_dcc_skill'; instance_id: string; name: string }
  | { kind: 'create_agent'; template_id: string; profile: AgentProfile }
  | { kind: 'enterprise_connection' | 'clear_enterprise_connection'; id: string }
  | { kind: 'update_enterprise_connection'; id: string; agent_url: string; session_id: string; token: string }
  | { kind: 'workbuddy_cloud_connection' | 'clear_workbuddy_cloud_connection'; id: string }
  | { kind: 'update_workbuddy_cloud_connection'; id: string; task_id: string; access_token: string; delegated_acp_host?: string }
  | WorkbuddyHttpAuthRequest
  | WorkbuddyHttpRuntimeRequest
  | { kind: 'workbuddy_local_status' | 'workbuddy_local_clear' | 'workbuddy_local_authorize' | 'workbuddy_local_cancel_authorization' | 'workbuddy_local_online' }
  | { kind: 'workbuddy_local_configure'; client_id: string; client_secret: string | null; redirect_uri: string }
  | { kind: 'workbuddy_local_exchange'; state: string; code: string }
  | { kind: 'workbuddy_local_history'; limit: number; offset: number }
  | { kind: 'workbuddy_local_send'; session_id: string; content: string }
  | { kind: 'subagents'; session_id: string }
  | { kind: 'start_subagents'; session_id: string; proposal_id: string }
  | { kind: 'assign_subagent'; session_id: string; key: string; recipient: SubagentRecipient; options?: SubagentAssignmentOptions; dcc_source_run_id?: string }
  | { kind: 'agent_skills' | 'agent_plugins'; id: string }
  | { kind: 'set_agent_plugin'; id: string; plugin_id: string; enabled: boolean }
  | { kind: 'plugin_search'; q: string; cursor?: string }
  | { kind: 'installed_plugins' }
  | { kind: 'register_plugin'; id: string; version: string; endpoint: string }
  | { kind: 'connect_plugin'; agent_id: string; plugin_id: string }
  | { kind: 'disconnect_plugin'; id: string }
  | { kind: 'agents' | 'sessions' | 'runtimes' | 'runs' | 'preferences' | 'providers' | 'connections' }
  | { kind: 'agent' | 'run' | 'cancel_run' | 'check_provider' | 'operation'; id: string }
  | { kind: 'decide_run_approval'; run_id: string; approval_id: string; option_id: string }
  | { kind: 'messages'; session_id: string }
  | { kind: 'events'; session_id: string; after: number }
  | { kind: 'create_session'; agent_id: string }
  | { kind: 'fork_session'; session_id: string; agent_id: string; key: string; through_seq?: number }
  | { kind: 'session_acp_options'; session_id: string }
  | { kind: 'session_policy'; session_id: string; agent_id: string }
  | { kind: 'set_session_acp_option'; session_id: string; config_id: string; value: string }
  | { kind: 'create_run'; session_id: string; content: string; key: string; options: RunOptions; context?: Message['context'] }
  | { kind: 'options' | 'studio_instances'; id: string }
  | { kind: 'studio_scene' | 'studio_preview'; id: string; instance_id: string }
  | { kind: 'dcc_plan'; session_id: string }
  | { kind: 'approve_plan'; session_id: string; instance_id: string; message_id: string }
  | { kind: 'inbox'; view: InboxFilter; cursor?: string; item_kind?: InboxItem['kind'] }
  | { kind: 'read_inbox'; id: string; through: number }
  | { kind: 'update_inbox'; id: string; revision: number; pinned?: boolean; archived?: boolean }
  | { kind: 'update_agent'; id: string; revision: number; profile: AgentProfile }
  | { kind: 'update_preferences'; revision: number; theme: Preferences['theme']; locale: string };

export function boundedAcpPermission(value: string): boolean {
  return ['default', 'plan', 'read-only', 'acceptEdits', 'workspace-write'].includes(value);
}

/** Only a matched local WorkBuddy runtime has a native mode selector. */
export function isLocalWorkBuddy(agent?: Agent, runtime?: AgentRuntime): boolean {
  if (!agent || !runtime || agent.id !== runtime.agent_id || !supportsNativePermissionMode(agent, runtime)) return false;
  const provider = runtime.runtime_contract ?? runtime.runtime_provider;
  const entry = runtime.entrypoints.acp;
  return provider?.execution !== 'remote' && provider?.registered !== false &&
    provider?.availability?.can_submit !== false && provider?.availability?.configured !== false &&
    (provider?.availability?.login as string | undefined) !== 'required' &&
    entry.available === true && entry.configured !== false &&
    (!entry.transport || ['acp', 'stdio'].includes(entry.transport)) &&
    (!entry.protocol || ['acp', 'codebuddy-acp'].includes(entry.protocol));
}

export function policyProviderForRuntime(agent?: Agent, runtime?: AgentRuntime): PolicyProvider | undefined {
  const protocol = runtime?.entrypoints?.acp?.protocol;
  if (protocol === 'codex-app-server' || protocol === 'claude-cli') return protocol;
  if (isLocalWorkBuddy(agent, runtime)) return 'generic-acp';
}

/** Narrow the advertised selector before negotiation. Raw Auto and unrecognized values are never candidates. */
export function boundedWorkBuddyMode(options: PermissionAcpOption[], desired: 'approval' | 'auto'): PermissionAcpOption | null {
  const modes = options.filter(option => option.id === 'mode' || option.category === 'mode');
  if (!modes.length) return null;
  const [mode] = modes;
  if (modes.length !== 1 || mode.id !== 'mode' || mode.category !== 'mode' || !isPermissionAcpOption(mode)) {
    throw new Error('Invalid WorkBuddy permission selector');
  }
  const available = flattenPermissionOptionValues(mode);
  const edits = available.includes('workspace-write') ? 'workspace-write' : 'acceptEdits';
  const approved = desired === 'auto' ? [edits] : ['default', 'plan', 'read-only'];
  const choices = approved.filter(value => available.includes(value));
  if (!choices.length) throw new Error('Unsupported WorkBuddy permission mode');
  return { ...mode, options: choices.map(value => ({ value })) };
}

export function confirmWorkBuddyMode(data: unknown, value: string): void {
  const options = (data as { configOptions?: PermissionAcpOption[] } | null)?.configOptions;
  const modes = Array.isArray(options) ? options.filter(item => item?.id === 'mode' || item?.category === 'mode') : [];
  const mode = modes[0];
  if (!boundedAcpPermission(value) || modes.length !== 1 || mode.id !== 'mode' || mode.category !== 'mode' ||
      !isPermissionAcpOption(mode) || mode.currentValue !== value || !Array.isArray(mode.options) ||
      !flattenPermissionOptionValues(mode).includes(value)) throw new Error('Unconfirmed WorkBuddy permission');
}

export async function request<T>(connection: Connection, request: Request) {
  if (request.kind === 'set_session_acp_option' && request.config_id === 'mode' && !boundedAcpPermission(request.value)) {
    throw new Error('Unsupported native permission mode');
  }
  const validated = request.kind === 'create_run'
    ? { ...request, options: validateRunOptions(request.options) }
    : request;
  const reply = await invoke<Reply<T>>('cuemesh_request', { ...connection, request: validated });
  if (request.kind === 'set_session_acp_option' && request.config_id === 'mode') {
    confirmWorkBuddyMode(reply.data, request.value);
  }
  return reply;
}

export async function read<T>(connection: Connection, operation: Request): Promise<T> {
  return (await request<T>(connection, operation)).data;
}

/** Each immutable selection owns a reader. Never borrow the global workbench endpoint. */
export function connectionPolicyReader(connection: Connection, current: () => boolean): SessionPolicyReader {
  const { baseUrl, token } = connection;
  const active = () => current() && connection.baseUrl === baseUrl && connection.token === token;
  const reader: SessionPolicyReader = {
    getConnectionRevision: () => active() ? 0 : -1,
    async getSessionPolicy(scope) {
      const { readPolicyProof, SessionPolicyError } = await import('../../../api/sessionPolicy');
      if (!active()) throw new SessionPolicyError('stale');
      return readPolicyProof(reader, scope, () => read({ baseUrl, token }, {
        kind: 'session_policy', session_id: scope.sessionId, agent_id: scope.agentId,
      }));
    },
  };
  return reader;
}

export function sessionForkOperation(input: SessionForkRequest): Request {
  return {
    kind: 'fork_session',
    session_id: input.source_session_id,
    agent_id: input.target_agent_id,
    key: input.key,
    ...(input.through_seq === undefined ? {} : { through_seq: input.through_seq }),
  };
}

export async function forkSession(
  connection: Connection,
  input: SessionForkRequest,
): Promise<SessionForkResponse> {
  return read<SessionForkResponse>(connection, sessionForkOperation(input));
}

export function unsupportedSessionFork(cause: unknown) {
  const detail = cause instanceof Error ? cause.message : String(cause);
  return /^CueMesh returned HTTP (?:404 Not Found|405 Method Not Allowed)$/i.test(detail.trim());
}

export function errorMessage(cause: unknown) {
  const detail = cause instanceof Error ? cause.message : String(cause);
  if (detail === 'CueMesh returned an invalid event cursor' || detail === 'CueMesh event cursor did not advance') {
    return '流式事件顺序异常，已停止更新';
  }
  if (detail.includes('ACP runtime did not confirm the requested option')) {
    return 'Agent 未确认模型或思考强度是否更改，请查看当前设置后重试。';
  }
  if (detail.includes('UserPromptSubmit hook blocked the prompt')) {
    return 'Agent 运行时报告 UserPromptSubmit hook 阻断。请检查 Agent 日志和关联应用的 hook 状态，确认原因后重试。';
  }
  if (/\bquota exceeded\b/i.test(detail)) {
    return '当前 Agent 的可用额度已用尽，请检查该服务的额度后重试。';
  }
  const codexFailures: Record<string, string> = {
    'rate limit exceeded': 'Codex 请求过于频繁，请稍后重试。',
    'authentication required': 'Codex 登录状态未通过验证，请检查登录后重试。',
    'context window exceeded': '当前对话超出 Codex 的上下文限制，请缩短内容或新建会话。',
    'selected model unavailable': '所选 Codex 模型不可用，请检查模型设置。',
    'provider unavailable': 'Codex 服务暂时不可用，请稍后重试。',
    'inference hook denied the request': 'Codex 运行时报告推理请求被 hook 拒绝，请检查相关配置。',
    'turn interrupted': 'Codex 本次回复已中断。',
    'turn completed without text': 'Codex 本次运行已完成，但没有返回文字。',
    'turn failed; cause not confirmed': 'Codex 本次运行失败，原因尚未确认。',
    'turn ended with an unrecognized status': 'Codex 返回了无法识别的运行状态。',
  };
  const codexFailure = /Codex app-server: ([^\r\n]+)$/.exec(detail)?.[1];
  if (codexFailure && codexFailures[codexFailure]) return codexFailures[codexFailure];
  return detail.includes('412') ? '内容已在其他窗口更新，请刷新后重试。' : detail;
}

export async function subagentAssignmentKey(
  sessionId: string,
  sourceMessageId: string,
  recipient: SubagentRecipient,
  dccSourceRunId?: string,
  options?: SubagentAssignmentOptions,
) {
  const sourceRunId = dccSourceRunId?.trim();
  const model = options?.model?.trim();
  const effort = options?.effort?.trim();
  const assignmentOptions = model || effort ? [model || null, effort || null] : [];
  const input = JSON.stringify([
    sessionId, sourceMessageId, recipient.agent_id, recipient.label, recipient.task,
    recipient.instructions, recipient.skill_ids,
    ...(sourceRunId ? [sourceRunId] : []),
    ...(assignmentOptions.length ? [assignmentOptions] : []),
  ]);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return `desktop-handoff-${Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')}`;
}

export function unsupportedSubagentAssignment(cause: unknown) {
  const detail = cause instanceof Error ? cause.message : String(cause);
  return /^CueMesh returned HTTP (?:404 Not Found|405 Method Not Allowed)$/i.test(detail.trim());
}

export function subagentAssignmentErrorMessage(cause: unknown) {
  const detail = cause instanceof Error ? cause.message : String(cause);
  if (unsupportedSubagentAssignment(cause)) {
    return '当前 CueMesh 网关不支持直接创建子会话。';
  }
  if (detail.includes('409')) {
    if (/Assignment key already used/i.test(detail)) {
      return '同一交接请求的参数已变化，服务端拒绝了幂等冲突。请重新生成交接建议后再试。';
    }
    if (/no longer current|active prompt|newer message/i.test(detail)) {
      return '父会话仍有运行中的任务或已有更新的消息，请等待完成并基于最新回复重新交接。';
    }
  }
  if (/not enabled for delegation/i.test(detail)) {
    return '当前父 Agent 未启用任务分派，请先在 Agent 配置中启用父会话分派能力。';
  }
  if (/selected Agent is unavailable for delegation/i.test(detail)) {
    return '接收方 Agent 当前不可用于独立子会话，请检查其分派能力和运行状态。';
  }
  if (/Unable to reach the CueMesh service|timed out|Invalid CueMesh JSON response/i.test(detail)) {
    return '尚未确认交接是否完成。请等待子任务状态刷新；如需重试，点击同一按钮会复用本次幂等键。';
  }
  return `交接未完成：${errorMessage(cause)}`;
}

export const field = 'w-full rounded-lg border border-[var(--dcc-divider)] bg-[#17171a] px-3 py-2 text-sm text-[var(--dcc-text)] placeholder:text-[var(--dcc-muted)] disabled:opacity-50';
export const secondary = 'rounded-lg border border-[var(--dcc-divider)] bg-[var(--dcc-card)] px-3 py-2 text-sm text-[var(--dcc-text)] hover:bg-[#2b2b2f] disabled:opacity-50';
export const primary = 'rounded-lg bg-[#d9f99d] px-3 py-2 text-sm font-semibold text-[#17220f] hover:bg-[#ecfccb] disabled:opacity-50';
