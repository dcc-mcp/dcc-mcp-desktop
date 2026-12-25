export type CueProductArchetype = 'chatbot' | 'personal-agent' | 'agent-team';

export type CueSurfaceMode = 'desktop' | 'embedded-dock' | 'widget';

export type CueContextKind = 'dcc' | 'channel' | 'runtime' | 'browser' | 'shell' | 'other';

export type AgentSleepState = 'sleeping' | 'waking' | 'awake' | 'deferred';

export type AutonomyMode = 'inspect_only' | 'sandbox_auto' | 'supervised_write';

export type OutboxItemKind = 'approval' | 'run_outcome' | 'conversation' | 'delivery_issue';

export type WorkItemStatus = 'triage' | 'ready' | 'in_progress' | 'in_review' | 'done';

export type ArtifactReviewStatus = 'pending' | 'approved' | 'changes_requested';

export type MemoryScope = 'global' | 'workspace' | 'context';

export type WorkspaceGrantRole = 'viewer' | 'operator' | 'reviewer';

export interface CueMeshEndpointStatus {
  status: 'ok' | 'offline';
  address: string;
  pid: number | null;
  mode: string;
  token_required: boolean;
  source: string;
}

export interface CuePromptContext {
  kind: CueContextKind;
  app: string;
  host?: string;
  captured_at?: string;
  attrs: Record<string, unknown>;
}

export interface CueTargetEntity {
  id: string;
  kind: CueContextKind;
  app: string;
  display_id: string;
  version: string;
  pid_or_ref: string;
  protocol: string;
  mode_badge: 'gui' | 'standalone' | 'workspace' | 'sandbox';
  resource_name: string | null;
  resource_path: string | null;
  dirty_state: 'clean' | 'unsaved';
  selection: string[];
  lease_owner: string | null;
  skill_count: number;
  healthy: boolean;
}

export interface CueAgentTemplate {
  id: string;
  name: string;
  runtime_type: 'claude-cli' | 'codex-app' | 'acp' | 'dcc-mcp';
  provider: string;
  default_model: string;
  description: string;
  default_avatar: string;
  default_skills: string[];
}

export interface CueAgent {
  id: string;
  etag: string;
  name: string;
  role_badge: string;
  avatar: string;
  mark: string;
  runtime_type: 'claude-cli' | 'codex-app' | 'acp' | 'dcc-mcp';
  provider: string;
  model: string;
  effort: 'low' | 'medium' | 'high';
  fast_tier: boolean;
  available_models: string[];
  description: string;
  instructions: string;
  sleep_state: AgentSleepState;
  autonomy_mode: AutonomyMode;
  bound_target_id: string | null;
  next_wakeup_label: string | null;
  followup_reason: string | null;
  channels: string[];
  skills: string[];
  mcp_servers: string[];
  tokens_today: number;
  cost_usd_today: number;
}

export interface CueProposalOperation {
  id: string;
  tool: string;
  summary: string;
  reversible: boolean;
  diff_preview: string;
}

export interface CueActionProposal {
  proposal_id: string;
  message_id: string;
  session_id: string;
  agent_id: string;
  title: string;
  summary: string;
  captured_target_id: string;
  captured_target_label: string;
  captured_resource: string;
  status: 'pending' | 'approved' | 'rejected';
  risk_reason: string;
  mcp_app_uri: string;
  mcp_app_html?: string;
  before_spec: string;
  after_spec: string;
  operations: CueProposalOperation[];
  created_at: string;
}

export interface CueToolReceipt {
  id: string;
  tool_name: string;
  target_label: string;
  duration_ms: number;
  status: 'completed' | 'running' | 'deferred' | 'failed';
  command_preview: string;
  result_summary: string;
}

export interface CueMcpAppDescriptor {
  app_id: string;
  server_id: string;
  tool_name: string;
  title: string;
  resource_uri: string;
  html_source: string;
  /** Explicit allowlist of MCP tools this sandboxed panel is permitted to request. */
  allowed_tools?: readonly string[];
  /** Read-only panels are blocked from calling any tool even if `allowed_tools` is set. */
  read_only?: boolean;
}

export interface CueMessage {
  id: string;
  session_id: string;
  role: 'user' | 'assistant' | 'system';
  author_name: string;
  content: string;
  created_at: string;
  context_badge?: {
    kind: CueContextKind;
    app: string;
    target_id: string;
    display_id: string;
    resource: string;
    selection: string[];
  };
  attachment_label?: string;
  tool_calls?: CueToolReceipt[];
  proposal_id?: string;
  mcp_app?: CueMcpAppDescriptor;
  followup_scheduled?: string;
}

export interface CueSession {
  id: string;
  agent_id: string;
  title: string;
  updated_at: string;
  bound_target_id: string | null;
  event_cursor: number;
  archived?: boolean;
}

export interface CueOutboxItem {
  id: string;
  etag: string;
  kind: OutboxItemKind;
  agent_id: string;
  agent_name: string;
  source: 'studio' | 'schedule' | 'team_run' | 'feishu' | 'wecom' | 'wechat' | 'webhook';
  title: string;
  preview: string;
  updated_at: string;
  activity_revision: number;
  unread: boolean;
  pinned: boolean;
  archived: boolean;
  pending_decision: boolean;
  target: {
    session_id?: string;
    proposal_id?: string;
    team_run_id?: string;
    work_item_id?: string;
    target_id?: string;
    target_label?: string;
    channel_id?: string;
  };
}

export interface ScopedMemoryNote {
  id: string;
  agent_id: string;
  scope: MemoryScope;
  scope_target: string;
  title: string;
  content: string;
  updated_at: string;
  pinned: boolean;
}

export interface CueArtifactVersion {
  version: number;
  filename: string;
  format: string;
  size_label: string;
  sha256: string;
  spec_summary: string;
  uploaded_at: string;
  uploaded_by: string;
  review_status: ArtifactReviewStatus;
  reviewer_note?: string;
}

export interface CueWorkArtifact {
  id: string;
  name: string;
  producer_label: string;
  versions: CueArtifactVersion[];
}

export interface CueWorkItemEvent {
  seq: number;
  actor: string;
  actor_kind: 'human' | 'agent' | 'trigger';
  summary: string;
  timestamp: string;
}

export interface CueWorkItem {
  id: string;
  code: string;
  workspace_id: string;
  module_tag: string;
  title: string;
  description: string;
  status: WorkItemStatus;
  priority: 'urgent' | 'high' | 'normal';
  revision: number;
  assignee_agent_id: string | null;
  bound_target_id: string | null;
  lease_owner: string | null;
  linked_session_id: string | null;
  updated_at: string;
  artifacts: CueWorkArtifact[];
  events: CueWorkItemEvent[];
}

export interface CueWorkflowStep {
  id: string;
  label: string;
  agent_id: string;
  agent_name: string;
  kind: 'tool' | 'prompt';
  tool_or_prompt: string;
  ref_input?: string;
  expect_summary?: string;
  status: 'completed' | 'running' | 'queued' | 'deferred' | 'failed';
  duration_ms?: number;
  receipt?: string;
}

export interface CueTeamWorkflow {
  id: string;
  name: string;
  app_scope: string;
  description: string;
  max_steps: number;
  example_input: Record<string, string>;
  steps: CueWorkflowStep[];
}

export interface CueTeamRun {
  id: string;
  workflow_id: string;
  workflow_name: string;
  target_id: string;
  target_label: string;
  status: 'running' | 'completed' | 'deferred' | 'cancelled' | 'failed';
  started_at: string;
  lease_owner: string;
  current_step_index: number;
  input_values: Record<string, string>;
  steps: CueWorkflowStep[];
}

export interface CueScheduledBot {
  id: string;
  revision: number;
  name: string;
  agent_id: string;
  workflow_id: string;
  target_id: string;
  target_label: string;
  schedule_kind: 'calendar' | 'interval' | 'followup';
  cadence_label: string;
  timezone: string;
  next_run_at: string;
  last_outcome: 'succeeded' | 'deferred' | 'idle';
  enabled: boolean;
  coalesced_events: number;
}

export interface CueWorkspaceGrant {
  id: string;
  label: string;
  role: WorkspaceGrantRole;
  kind: 'device' | 'plugin';
  one_time_code?: string;
  created_at: string;
  active: boolean;
}

export interface CueWebhookTrigger {
  id: string;
  name: string;
  event_type_filter: string;
  secret_env: string;
  ingress_path: string;
  dispatch_bot_id: string | null;
  deliveries_count: number;
}

export interface CueBackupSnapshot {
  id: string;
  filename: string;
  created_at: string;
  size_label: string;
  includes_manifests: boolean;
}

export interface CueProviderHealth {
  id: string;
  name: string;
  command_or_endpoint: string;
  installed: boolean;
  authenticated: boolean;
  last_probe_state: 'idle' | 'probing' | 'succeeded' | 'failed';
  last_probe_note: string;
}

export interface WakeQueueEvent {
  id: string;
  timestamp: string;
  source: 'webhook' | 'watch_folder' | 'timer' | 'approval_token' | 'feishu' | 'wecom';
  target_agent_id: string;
  signal: string;
  disposition: 'woke_run' | 'coalesced' | 'queued_behind_lease';
}

export interface OutboxPolicyConfig {
  quiet_hours_enabled: boolean;
  quiet_hours_range: string;
  escalate_approvals_to_im: boolean;
  active_channels: Array<{
    id: string;
    name: string;
    transport: string;
    connected: boolean;
    bound_agent_id: string;
  }>;
}

/** Where CueMesh discovered a catalog model. */
export type CueModelSource = 'run_options' | 'host_config' | 'proxy' | 'local_service' | 'acp';

export interface CueModelCatalogEntry {
  value: string;
  label: string;
  provider: string;
  source: CueModelSource;
  vision: boolean;
  default: boolean;
}

/** `GET /api/v1/models/catalog?agent=<id>` response. */
export interface CueModelCatalog {
  agent: string;
  default_model: string | null;
  models: CueModelCatalogEntry[];
  efforts: Array<{ value: string; label: string }>;
  tiers: string[];
  sources: string[];
  generated_at: string;
}

/** `GET /api/v1/models/catalog` response (all agents). */
export interface CueModelCatalogIndex {
  agents: CueModelCatalog[];
  generated_at: string;
}
