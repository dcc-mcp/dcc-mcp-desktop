export type LifecycleState = 'connected' | 'running' | 'failed' | 'completed';
export type SidecarState = 'stopped' | 'starting' | 'running' | 'failed';
export type GatewayRegistryState =
  | 'not_applicable'
  | 'pending'
  | 'confirmed'
  | 'mismatch'
  | 'unknown';

export type GatewayIngress = 'cli' | 'mcp' | 'http';
export type GatewayDataScope = 'verified_registry' | 'external_unverified';

export type DccProtocol =
  | 'python_socket'
  | 'command_port'
  | 'editor_ws'
  | 'gateway_http'
  | 'cua_window';

export interface GatewayHealth {
  status: string;
  reachable: boolean;
  verified: boolean;
  version: string | null;
  pid: number | null;
  instance_id: string | null;
}

export interface GatewayRegistryStatus {
  state: GatewayRegistryState;
  configured_dir: string | null;
  reported_pid: number | null;
  reported_instance_id: string | null;
  registered_pid: number | null;
  registered_instance_id: string | null;
  registered_sentinel_path: string | null;
  message: string;
}

export interface SidecarStatus {
  state: SidecarState;
  mode: 'stopped' | 'inproc' | 'bundled' | 'external' | 'configuration';
  pid: number | null;
  started_at: string | null;
  last_error: string | null;
  binary: string;
  host: string;
  port: number;
  registry: GatewayRegistryStatus;
}

export interface GatewayRuntimeStatus {
  sidecar: SidecarStatus;
  health: GatewayHealth;
}

export interface SidecarLog {
  timestamp: string;
  stream: string;
  message: string;
}

export interface GatewayCallEvent {
  event_type:
    | 'call_started'
    | 'call_progress'
    | 'call_completed'
    | 'call_failed'
    | 'instance_updated';
  trace_id: string;
  request_id?: string;
  timestamp: string;
  ingress: GatewayIngress;
  agent: {
    id: string;
    display_name: string;
    session_id?: string;
    raw_command?: string;
  };
  target: {
    instance_id: string;
    dcc_app: string;
    protocol: DccProtocol;
    scene_name?: string;
  };
  skill_action: string;
  status: LifecycleState;
  duration_ms?: number;
  retry_count?: number;
  error?: {
    code: string;
    message: string;
    screenshot_path?: string;
  };
  artifact?: {
    id: string;
    filename: string;
    path: string;
    preview_url?: string;
  };
}

export interface DccInstance {
  instance_id: string;
  display_id?: string;
  instance_type?: 'gui' | 'standalone';
  files?: string[];
  dcc_app: string;
  version: string;
  pid: number;
  protocol: DccProtocol;
  scene_path: string | null;
  scene_basename: string | null;
  is_dirty: boolean;
  status: 'connected' | 'busy' | 'error';
  loaded_skills: string[];
  active_trace_id?: string;
  gateway_scope?: GatewayDataScope;
  gateway_url?: string;
  registry_state?: GatewayRegistryState;
}

export interface GatewayCallRecord extends GatewayCallEvent {
  completed_at?: string;
}

export interface OpenApiOperation {
  summary?: string;
  description?: string;
  tags?: string[];
  operationId?: string;
  parameters?: Array<Record<string, unknown>>;
  requestBody?: Record<string, unknown>;
  responses?: Record<string, Record<string, unknown>>;
}

export interface OpenApiDocument {
  openapi?: string;
  info?: {
    title?: string;
    version?: string;
    description?: string;
  };
  servers?: Array<{ url?: string; description?: string }>;
  paths: Record<string, Record<string, OpenApiOperation | Record<string, unknown>>>;
}
