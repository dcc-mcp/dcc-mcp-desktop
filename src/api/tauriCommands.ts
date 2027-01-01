import { invoke } from '@tauri-apps/api/core';
import type {
  AcpPermissionDecision,
  AgentChatResponse,
  AgentProfile,
  AgentSkill,
  DetectedAgent,
  IngressMode,
  ProvisionResult,
} from '../types/agent';
import type { BuddySidecarStatus, DaemonSnapshot } from '../types/buddy';
import type { GatewayRuntimeStatus, SidecarLog, SidecarStatus } from '../types/gateway';
import type { InstalledMarketplaceSkill, MarketplaceSkillHit, MarketplaceSource } from '../types/marketplace';
import type { DetectedDcc } from '../types/dcc';

export const getGatewayStatus = () => invoke<GatewayRuntimeStatus>('get_gateway_status');

export const getGatewayLogs = () => invoke<SidecarLog[]>('get_gateway_logs');

export const getBuddyStatus = () => invoke<BuddySidecarStatus>('get_buddy_status');

export const getBuddyLogs = () => invoke<SidecarLog[]>('get_buddy_logs');

export const queryBuddySnapshot = (session?: string) =>
  invoke<DaemonSnapshot>('query_buddy_snapshot', { session: session ?? null });

export const emitBuddyDaemonEvent = (event: Record<string, unknown>) =>
  invoke<boolean>('emit_buddy_daemon_event', { event });

export const startGateway = () => invoke<SidecarStatus>('start_gateway');

export const stopGateway = () => invoke<SidecarStatus>('stop_gateway');

export const restartGateway = () => invoke<SidecarStatus>('restart_gateway');

export const switchGatewayProfile = (profileId: string) =>
  invoke<void>('switch_gateway_profile', { profileId });

export const listGatewayProfiles = () =>
  invoke<Record<string, unknown>>('list_gateway_profiles');

export const registerGatewayProfile = (name: string, baseUrl: string) =>
  invoke<Record<string, unknown>>('register_gateway_profile', { name, baseUrl });

export interface DccToolSearchParams {
  query?: string;
  dcc_type?: string;
  category?: string;
  tags?: string[];
  instance?: string;
  include_unloaded?: boolean;
  limit?: number;
}

export const listLocalDccInstances = () =>
  invoke<Record<string, unknown>>('list_local_dcc_instances');

export const searchDccTools = (request: DccToolSearchParams) =>
  invoke<Record<string, unknown>>('search_dcc_tools', { request });

export const describeDccTool = (toolSlug: string) =>
  invoke<Record<string, unknown>>('describe_dcc_tool', { toolSlug });

export const loadDccSkill = (body: Record<string, unknown>) =>
  invoke<Record<string, unknown>>('load_dcc_skill', { body });

export const callDccTool = (params: {
  toolSlug: string;
  dccType?: string | null;
  instanceId?: string | null;
  arguments?: Record<string, unknown>;
  meta?: Record<string, unknown> | null;
}) => invoke<Record<string, unknown>>('call_dcc_tool', {
  toolSlug: params.toolSlug,
  dccType: params.dccType ?? null,
  instanceId: params.instanceId ?? null,
  arguments: params.arguments ?? {},
  meta: params.meta ?? null,
});

let agentScan: Promise<DetectedAgent[]> | undefined;
export const invalidateAgentScan = () => { agentScan = undefined; };
export const scanLocalAgents = () => {
  const current = agentScan;
  if (current) return current;
  const pending = invoke<DetectedAgent[]>('scan_local_agents').finally(() => {
    if (agentScan === pending) agentScan = undefined;
  });
  agentScan = pending;
  return pending;
};

export const provisionAgent = (agentId: string, mode: IngressMode, enabled: boolean) =>
  invoke<ProvisionResult>('provision_agent', { agentId, mode, enabled });

let dccScan: Promise<DetectedDcc[]> | undefined;
export const scanDccInstallations = () => {
  dccScan ??= invoke<DetectedDcc[]>('scan_dcc_installations').finally(() => { dccScan = undefined; });
  return dccScan;
};

export const uninstallDccSoftware = (dccId: string) =>
  invoke<void>('uninstall_dcc_software', { dccId });

export const listMarketplaceSources = () =>
  invoke<MarketplaceSource[]>('list_marketplace_sources');

export const syncMarketplaceSource = (sourceId: string) =>
  invoke<void>('sync_marketplace_source', { sourceId });

export const searchMarketplaceSkills = (query: string) =>
  invoke<{ hits: MarketplaceSkillHit[] }>('search_marketplace_skills', { query });

export const listInstalledMarketplaceSkills = () =>
  invoke<{ packages: InstalledMarketplaceSkill[] }>('list_installed_marketplace_skills');

export const installMarketplaceSkill = (hit: MarketplaceSkillHit) =>
  invoke<void>('install_marketplace_skill', { name: hit.entry.name, source: hit.source.url, version: hit.entry.version ?? '' });

export const openMainWindow = (route?: string) =>
  invoke<void>('open_main_window', { route: route ?? null });

export const quitApp = () => invoke<void>('quit_app');

export interface DesktopUpdateCheckResult {
  channel: 'stable' | 'nightly';
  endpoint: string;
  currentVersion: string;
  available: boolean;
  availableVersion?: string | null;
  notes?: string | null;
  pubDate?: string | null;
  downloadUrl?: string | null;
  target?: string | null;
  noReleasePublished: boolean;
  error?: string | null;
  isMultiVersionJump: boolean;
  directUpgradeSupported: boolean;
  bridgeRequiredVersion?: string | null;
  bridgeDownloadUrl?: string | null;
  compareChangelogUrl?: string | null;
}

export interface DesktopUpdateInstallResult {
  installed: boolean;
  version: string;
  restarting: boolean;
}

export const checkDesktopAppUpdate = (channel: 'stable' | 'nightly' = 'stable') =>
  invoke<DesktopUpdateCheckResult>('check_desktop_app_update', { channel });

export const installDesktopAppUpdate = (
  expectedVersion: string,
  channel: 'stable' | 'nightly' = 'stable',
) =>
  invoke<DesktopUpdateInstallResult>('install_desktop_app_update', {
    channel,
    expectedVersion,
    restartAfterInstall: true,
  });

export const listAgentProfiles = () => invoke<AgentProfile[]>('list_agent_profiles');

export const saveAgentProfile = (profile: AgentProfile) =>
  invoke<AgentProfile[]>('save_agent_profile', { profile });

export const deleteAgentProfile = (profileId: string) =>
  invoke<AgentProfile[]>('delete_agent_profile', { profileId });

export const listAgentSkills = () => invoke<AgentSkill[]>('list_agent_skills');

export const runAgentPrompt = ({ gatewayUrl, ...request }: {
  profile: AgentProfile;
  prompt: string;
  gatewayUrl: string;
  history?: Array<{ role: 'user' | 'assistant'; text: string }>;
}) => invoke<AgentChatResponse>('run_agent_prompt', {
  request: { ...request, gateway_url: gatewayUrl },
});

export const respondAgentPermission = (
  requestId: string,
  decision: AcpPermissionDecision,
) => invoke<void>('respond_agent_permission', { requestId, decision });

export const cancelAgentPrompt = (profileId: string) =>
  invoke<boolean>('cancel_agent_prompt', { profileId });

export const resetAgentSession = (profileId: string) =>
  invoke<void>('reset_agent_session', { profileId });

export interface RuntimeUpdateStatus {
  component: string;
  installed_version: string | null;
  latest_version?: string | null;
  update_available?: boolean;
  installed_path: string | null;
  release_url?: string | null;
  status: string;
  update_supported: boolean;
  message: string;
}

export const checkDccCuaUpdate = () => invoke<RuntimeUpdateStatus>('check_dcc_cua_update');

export const updateDccCua = () => invoke<RuntimeUpdateStatus>('update_dcc_cua');

export interface ComponentVersionStatus {
  id: string;
  label: string;
  repo?: string | null;
  version: string | null;
  path: string | null;
  status: string;
  managed_by: string;
  update_supported: boolean;
}

export const getComponentVersions = () =>
  invoke<ComponentVersionStatus[]>('get_component_versions');

export interface EcosystemComponentCheck {
  publication_note?: string | null;
  id: string;
  repo: string;
  installed_version: string | null;
  latest_version: string | null;
  installed_path: string | null;
  managed_by: string;
  update_available: boolean;
  release_url: string | null;
  status: string;
  error: string | null;
}

export interface EcosystemUpdateCheckReport {
  channel: string;
  checked_at: string;
  components: EcosystemComponentCheck[];
  errors: Record<string, string>;
}

export interface ComponentUpgradeReport {
  ok: boolean;
  component_id: string;
  executed: boolean;
  upgraded: boolean;
  previous_version: string | null;
  installed_version: string | null;
  latest_version: string | null;
  installed_path: string | null;
  restart_required: boolean;
  restarted: boolean;
  message: string;
  error: string | null;
}

export const checkEcosystemUpdatesNative = (channel?: string) =>
  invoke<EcosystemUpdateCheckReport>('check_ecosystem_updates', { channel: channel ?? null });

export const upgradeEcosystemComponentNative = (componentId: string, channel?: string) =>
  invoke<ComponentUpgradeReport>('upgrade_ecosystem_component', {
    componentId,
    channel: channel ?? null,
  });
