export type IngressMode = 'cli' | 'mcp' | 'dual';

export type AgentTransport = 'acp' | 'stream' | 'mcp';

export interface DetectedAgent {
  id: string;
  display_name: string;
  version: string;
  installed: boolean;
  connected: boolean;
  config_path: string | null;
  supported_ingress: IngressMode[];
  supported_transports?: AgentTransport[];
  executable?: string | null;
  preferred_executable?: string | null;
  managed_executable?: string | null;
  default_args?: string[];
  detected_from?: string[];
  provider_count?: number | null;
  managed_config_supported?: boolean;
}

export interface ProvisionResult {
  agent_id: string;
  enabled: boolean;
  changed_files: string[];
  backup_files: string[];
  message: string;
}

export interface AgentProfile {
  id: string;
  name: string;
  description: string;
  transport: AgentTransport;
  command: string | null;
  args: string[];
  endpoint: string | null;
  model: string | null;
  system_prompt: string;
  skills: string[];
  dcc_mcp_enabled: boolean;
  enabled: boolean;
  created_at: string;
  updated_at: string;
}

export interface AgentSkill {
  id: string;
  name: string;
  description: string;
  source: string;
}

export const ACP_PERMISSION_REQUEST_EVENT = 'acp-permission-request';

export type AcpPermissionDecision =
  | { outcome: 'selected'; optionId: string }
  | { outcome: 'cancelled' };

export interface AcpPermissionOption {
  optionId: string;
  name?: string;
  kind?: string;
  [key: string]: unknown;
}

export interface AcpPermissionRequestEvent {
  request_id: string;
  profile_id: string;
  session_id: string;
  tool_call: Record<string, unknown> | null;
  options: AcpPermissionOption[];
}

export interface AgentChatResponse {
  text: string;
  session_id: string | null;
  transport: AgentTransport;
  stop_reason?: string | null;
}
