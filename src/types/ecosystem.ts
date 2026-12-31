export const conversationDisplayModes = ['hidden', 'minimal', 'steps_only', 'expanded'] as const;
export type ReasoningDisplayMode = typeof conversationDisplayModes[number];

export interface WecomInstallation {
  id: string;
  agent_id: string;
  bot_id: string;
  bot_name: string;
  mode: 'aibot_longconn' | 'group_webhook' | 'reused_existing' | string;
  webhook_url?: string | null;
  secret_configured: boolean;
  secret_masked?: string;
  secret_reversible?: boolean;
  ws_connected?: boolean;
  ws_state?:
    | 'connected'
    | 'connecting'
    | 'reconnecting'
    | 'auth_failed'
    | 'needs_secret'
    | 'webhook_only'
    | 'disconnected'
    | string;
  last_connected_at?: string | null;
  last_error?: string | null;
  messages_received?: number;
  messages_replied?: number;
  status: 'active' | 'revoked' | string;
  source_origin: string;
  created_at: string;
  updated_at: string;
}

export interface WecomProbeResult {
  ok: boolean;
  errcode?: number | null;
  errmsg?: string | null;
  ws_url?: string;
  latency_ms?: number;
}

export interface DiscoveredWecomCandidate {
  candidate_id: string;
  bot_id: string;
  bot_name: string;
  mode: string;
  origin: string;
  webhook_url?: string | null;
  already_bound_to?: string | null;
}

export interface ListWecomInstallationsPayload {
  installations: WecomInstallation[];
  discovered_existing: DiscoveredWecomCandidate[];
  configured: boolean;
  install_supported?: boolean;
  scan_install_supported?: boolean;
  official_qc_source_configured?: boolean;
  active_source_id?: string | null;
}

export interface BeginWecomScanResponse {
  session_id: string;
  status: 'creating' | 'pending' | 'success' | 'error' | string;
  provider_mode?: 'official_wecom_qc' | 'local_companion_qr' | string;
  official_qc_source_configured?: boolean;
  active_source_id?: string | null;
  qr_code_url?: string | null;
  expires_in_seconds?: number;
  poll_interval_seconds: number;
  error_reason?: string | null;
  error_detail?: string | null;
}

export interface WecomScanStatusResponse {
  status: 'creating' | 'pending' | 'success' | 'error' | string;
  provider_mode?: string;
  official_qc_source_configured?: boolean;
  qr_code_url?: string | null;
  expires_in_seconds?: number | null;
  poll_interval_seconds: number;
  installation_id?: string | null;
  installation?: WecomInstallation;
  error_reason?: string | null;
  error_detail?: string | null;
}

export interface RegisterWecomByoPayload {
  bot_id?: string;
  secret?: string;
  bot_name?: string;
  webhook_url?: string;
  mode?: 'aibot_longconn' | 'group_webhook' | 'reused_existing';
  existing_candidate_id?: string;
  verify?: boolean;
}

export interface WechatInstallation {
  id: string;
  agent_id: string;
  bot_id: string;
  bot_name: string;
  owner_id: string;
  owner_id_masked?: string;
  base_url: string;
  token_masked?: string;
  connected?: boolean;
  runtime_state?: 'connected' | 'connecting' | 'reconnecting' | 'auth_expired' | 'disconnected' | string;
  last_connected_at?: string | null;
  last_error?: string | null;
  messages_received?: number;
  messages_replied?: number;
  status: string;
  created_at: string;
  updated_at: string;
}

export interface ListWechatInstallationsPayload {
  installations: WechatInstallation[];
  scan_install_supported?: boolean;
  protocol?: string;
}

export interface BeginWechatScanResponse {
  session_id: string;
  status: 'pending' | 'scanned' | 'needs_verify_code' | 'success' | 'error' | string;
  qr_code_url?: string | null;
  expires_in_seconds?: number;
  poll_interval_seconds: number;
  error_reason?: string | null;
  error_detail?: string | null;
}

export interface WechatScanStatusResponse {
  status: 'pending' | 'scanned' | 'needs_verify_code' | 'success' | 'error' | string;
  qr_code_url?: string | null;
  expires_in_seconds?: number | null;
  poll_interval_seconds: number;
  installation_id?: string | null;
  installation?: WechatInstallation;
  error_reason?: string | null;
  error_detail?: string | null;
}

export type GitHubAuthSource = 'github_app_device' | 'pat' | 'env_token' | 'gh_cli' | 'none' | string;
export type GitHubPrScope = 'my_prs' | 'orgs' | 'repos';

export interface GitHubStatusResponse {
  connected: boolean;
  auth_source: GitHubAuthSource;
  login?: string | null;
  name?: string | null;
  avatar_url?: string | null;
  scopes: string[];
  rate_limit_remaining?: number | null;
  token_masked?: string;
  api_base_url: string;
  web_base_url: string;
  client_id_configured: boolean;
  client_id?: string | null;
  app_id?: number | null;
  app_slug?: string | null;
  app_name?: string | null;
  app_html_url?: string | null;
  pr_scope: GitHubPrScope;
  watched_orgs: string[];
  watched_repos: string[];
  auto_watch_enabled: boolean;
  auto_watch_interval_secs: number;
  gh_cli_installed: boolean;
  gh_cli_authenticated: boolean;
  pat_create_url: string;
  fine_grained_pat_url: string;
  verify_error?: string | null;
  last_verified_at?: string | null;
}

export interface UpdateGitHubConfigPayload {
  pat_token?: string;
  client_id?: string;
  api_base_url?: string;
  web_base_url?: string;
  pr_scope?: GitHubPrScope;
  watched_orgs?: string[];
  watched_repos?: string[];
  auto_watch_enabled?: boolean;
  auto_watch_interval_secs?: number;
  skip_verify?: boolean;
}

export interface GitHubDeviceFlowBeginResponse {
  session_id: string;
  status: string;
  user_code: string;
  verification_uri: string;
  expires_in_seconds: number;
  poll_interval_seconds: number;
}

export interface GitHubDeviceFlowPollResponse {
  status: 'pending' | 'success' | 'error' | string;
  user_code?: string;
  verification_uri?: string;
  login?: string | null;
  expires_in_seconds?: number | null;
  poll_interval_seconds: number;
  error_detail?: string | null;
}

export interface GitHubAppManifestPrepareResponse {
  ok: boolean;
  state: string;
  app_name: string;
  org?: string | null;
  launch_url: string;
  callback_url: string;
  expires_in_seconds: number;
}

export interface GitHubWatchDeltaResponse {
  ok: boolean;
  connected: boolean;
  checked_at?: string;
  events: Array<{
    kind: 'ci_failed' | 'new_review_threads' | string;
    pr_id: string;
    title: string;
    url: string;
    summary?: string;
    unresolved_threads?: number;
    delta?: number;
  }>;
}

export interface EcosystemUpdatePolicy {
  auto_upgrade_enabled: boolean;
  channel: 'stable' | 'nightly' | string;
  check_interval_minutes: number;
  component_auto_upgrade: Record<string, boolean>;
  last_checked_at?: string | null;
  last_upgrade_at?: string | null;
  cached_latest?: Record<string, string>;
}

export type EcosystemHotUpdateTier =
  | 'zero_restart_skill'
  | 'atomic_sidecar'
  | 'desktop_client';

export interface EcosystemComponentCard {
  id:
    | 'dcc-mcp'
    | 'dcc-cua'
    | 'agent-buddy'
    | 'dcc-buddy'
    | 'cuemesh'
    | 'stagecut-skills'
    | 'dcc-mcp-desktop'
    | string;
  name: string;
  role_desc: string;
  repo: string;
  installed_version?: string | null;
  latest_version?: string | null;
  installed_path?: string | null;
  release_url?: string | null;
  check_error?: string | null;
  publication_note?: string | null;
  restart_required?: boolean;
  managed_by: string;
  status: 'up_to_date' | 'update_available' | 'installed' | 'not_installed' | string;
  update_available: boolean;
  auto_upgrade: boolean;
  upgrade_method: string;
  hot_update_tier?: EcosystemHotUpdateTier;
}

export interface EcosystemComponentsSnapshot {
  policy: EcosystemUpdatePolicy;
  components: EcosystemComponentCard[];
  check_errors?: Record<string, string>;
}

export interface EcosystemUpgradeResult extends EcosystemComponentsSnapshot {
  ok: boolean;
  component_id?: string;
  executed: boolean;
  upgraded?: boolean;
  previous_version?: string | null;
  installed_version?: string | null;
  latest_version?: string | null;
  restart_required?: boolean;
  restarted?: boolean;
  message?: string;
  error?: string | null;
}

export type DccMcpBindingMode = 'auto' | 'external' | 'managed';
export type DccMcpBindingScope = 'all_online' | 'selected_dccs' | 'on_demand_mention';
export type DccMcpTransportPref = 'gateway' | 'direct_per_dcc';

export interface DccMcpBindingPolicy {
  mode: DccMcpBindingMode;
  default_scope: DccMcpBindingScope;
  transport_preference: DccMcpTransportPref;
  external_gateway_url: string;
  respect_user_configs: boolean;
  backup_before_provision: boolean;
  selected_dccs: string[];
  updated_at?: string | null;
}

export interface DetectedAgentMcpConfigEntry {
  agent: string;
  path: string;
  ownership: 'user_configured' | 'desktop_managed' | string;
  preserved_safely: boolean;
}

export interface DccMcpEnvironmentDiscovery {
  registry_dir: string;
  registry_exists: boolean;
  active_registry_entries: number;
  user_cli_path?: string | null;
  user_cli_version?: string | null;
  detected_agent_configs: DetectedAgentMcpConfigEntry[];
  has_user_custom_config: boolean;
}

export interface DccMcpBindingSnapshot {
  policy: DccMcpBindingPolicy;
  discovery: DccMcpEnvironmentDiscovery;
  live_instances_count: number;
}
