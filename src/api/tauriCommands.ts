import { invoke } from '@tauri-apps/api/core';
import type {
  AgentChatResponse,
  AgentProfile,
  AgentSkill,
  DetectedAgent,
  IngressMode,
  ProvisionResult,
} from '../types/agent';
import type { GatewayRuntimeStatus, SidecarLog, SidecarStatus } from '../types/gateway';
import type { MarketplaceSearchPage, MarketplaceSource } from '../types/marketplace';
import type { DetectedDcc } from '../types/dcc';

export const getGatewayStatus = () => invoke<GatewayRuntimeStatus>('get_gateway_status');

export const getGatewayLogs = () => invoke<SidecarLog[]>('get_gateway_logs');

export const startGateway = () => invoke<SidecarStatus>('start_gateway');

export const stopGateway = () => invoke<SidecarStatus>('stop_gateway');

export const restartGateway = () => invoke<SidecarStatus>('restart_gateway');

export const switchGatewayProfile = (profileId: string) =>
  invoke<void>('switch_gateway_profile', { profileId });

let agentScan: Promise<DetectedAgent[]> | undefined;
export const scanLocalAgents = () => {
  agentScan ??= invoke<DetectedAgent[]>('scan_local_agents').finally(() => { agentScan = undefined; });
  return agentScan;
};

export const provisionAgent = (agentId: string, mode: IngressMode, enabled: boolean) =>
  invoke<ProvisionResult>('provision_agent', { agentId, mode, enabled });

let dccScan: Promise<DetectedDcc[]> | undefined;
export const scanDccInstallations = () => {
  dccScan ??= invoke<DetectedDcc[]>('scan_dcc_installations').finally(() => { dccScan = undefined; });
  return dccScan;
};

export const installDccBridge = (dccId: string) =>
  invoke<void>('install_dcc_bridge', { dccId });

export const listMarketplaceSources = () =>
  invoke<MarketplaceSource[]>('list_marketplace_sources');

export const syncMarketplaceSource = (sourceId: string) =>
  invoke<void>('sync_marketplace_source', { sourceId });

export const openMainWindow = (route?: string) =>
  invoke<void>('open_main_window', { route: route ?? null });

export const quitApp = () => invoke<void>('quit_app');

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

export const resetAgentSession = (profileId: string) =>
  invoke<void>('reset_agent_session', { profileId });

export const searchMarketplace = (query: string, source: string | null) =>
  invoke<MarketplaceSearchPage>('search_marketplace', { query, source });
