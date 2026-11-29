export type LifecycleState = 'connected' | 'running' | 'failed' | 'completed';
export type SidecarState = 'stopped' | 'starting' | 'running' | 'failed';

export type GatewayIngress = 'cli' | 'mcp' | 'http';

export type DccProtocol =
  | 'python_socket'
  | 'command_port'
  | 'editor_ws'
  | 'gateway_http'
  | 'cua_window';

export interface GatewayHealth {
  status: string;
  version: string;
  listen_mode: string;
  address: string;
  uptime_seconds: number;
}

export interface SidecarStatus {
  state: SidecarState;
  mode: 'stopped' | 'bundled' | 'external';
  pid: number | null;
  started_at: string | null;
  last_error: string | null;
  binary: string;
  host: string;
  port: number;
}

export interface GatewayRuntimeStatus {
  sidecar: SidecarStatus;
  health: {
    reachable: boolean;
    status: string;
    version: string | null;
  };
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
  instance_short?: string;
  display_id?: string;
  display_name?: string;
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
