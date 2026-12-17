export type ReasoningDisplayMode = 'hidden' | 'minimal' | 'steps_only' | 'expanded';

export interface WecomInstallation {
  id: string;
  agent_id: string;
  bot_id: string;
  bot_name: string;
  mode: 'aibot_longconn' | 'group_webhook' | 'reused_existing' | string;
  webhook_url?: string | null;
  secret_configured: boolean;
  status: 'active' | 'revoked' | string;
  source_origin: string;
  created_at: string;
  updated_at: string;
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
}

export interface BeginWecomScanResponse {
  session_id: string;
  status: 'creating' | 'pending' | 'success' | 'error' | string;
  provider_mode?: 'official_wecom_qc' | 'local_companion_qr' | string;
  official_qc_source_configured?: boolean;
  qr_code_url?: string | null;
  expires_in_seconds?: number;
  poll_interval_seconds: number;
  error_reason?: string | null;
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
}

export interface RegisterWecomByoPayload {
  bot_id?: string;
  secret?: string;
  bot_name?: string;
  webhook_url?: string;
  mode?: 'aibot_longconn' | 'group_webhook' | 'reused_existing';
  existing_candidate_id?: string;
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
