import type { DccInstance, GatewayCallRecord } from '../types/gateway';
import { parseUnrealCanvasReceipt, type CanvasState } from './liveCanvas.ts';
import type { DashboardLog, DashboardRange, DashboardStats, DashboardTrace } from './gatewayDashboard';

export interface GatewayClientOptions {
  baseUrl: string;
}

export type EventListener = (event: Record<string, unknown>) => void;

export function normalizeGatewayInstance(value: unknown): DccInstance | null {
  if (!value || typeof value !== 'object') return null;
  const row = value as Record<string, unknown>;
  const text = (entry: unknown) => typeof entry === 'string' && entry.trim() ? entry : undefined;
  const id = text(row.instance_id);
  const app = text(row.dcc_type) ?? text(row.dcc_app);
  if (!id || !app || row.stale === true) return null;
  const lifecycle = row.lifecycle as { instance_type?: unknown } | undefined;
  const mode = lifecycle?.instance_type ?? row.instance_type;
  const scene = text(row.scene) ?? text(row.scene_path) ?? null;
  const documents = Array.isArray(row.documents) ? row.documents : [scene];
  return {
    instance_id: id,
    ...(text(row.instance_short) ? { instance_short: text(row.instance_short) } : {}),
    dcc_app: app,
    display_id: text(row.display_id),
    display_name: text(row.display_name),
    version: text(row.version) ?? '',
    instance_type: mode === 'gui' || mode === 'standalone' ? mode : undefined,
    files: [...new Set(documents.flatMap((file) => text(file)?.split(/[\\/]/).at(-1) || []))],
    pid: typeof row.host_pid === 'number' ? row.host_pid : typeof row.pid === 'number' ? row.pid : 0,
    protocol: 'gateway_http',
    scene_path: scene,
    scene_basename: scene?.split(/[\\/]/).at(-1) ?? null,
    is_dirty: row.is_dirty === true,
    status: row.status === 'busy' ? 'busy' : ['available', 'connected'].includes(String(row.status)) ? 'connected' : 'error',
    loaded_skills: Array.isArray(row.loaded_skills) ? row.loaded_skills.filter((skill): skill is string => typeof skill === 'string') : [],
    active_trace_id: text(row.active_trace_id),
  };
}

export function gatewayInstanceLabel(instance: DccInstance): string {
  if (!instance.version && instance.display_name) return instance.display_name;
  return instance.display_id ?? instance.display_name ?? [instance.dcc_app, instance.version].filter(Boolean).join(' ');
}

export function normalizeGatewayCall(value: unknown): GatewayCallRecord | null {
  if (!value || typeof value !== 'object') return null;
  const row = value as Record<string, unknown>;
  if (typeof row.trace_id !== 'string' || typeof row.timestamp !== 'string') return null;
  if (typeof row.skill_action === 'string' && row.agent && row.target) return row as unknown as GatewayCallRecord;
  if (typeof row.tool !== 'string') return null;
  const state = row.success === true ? 'completed' : row.success === false ? 'failed' : 'running';
  const ingress = row.transport === 'cli' ? 'cli' : row.transport === 'mcp' ? 'mcp' : 'http';
  return {
    trace_id: row.trace_id,
    request_id: typeof row.request_id === 'string' ? row.request_id : undefined,
    timestamp: row.timestamp,
    event_type: state === 'completed' ? 'call_completed' : state === 'failed' ? 'call_failed' : 'call_started',
    ingress,
    skill_action: row.tool,
    status: state,
    duration_ms: typeof row.duration_ms === 'number' ? row.duration_ms : undefined,
    agent: {
      id: typeof row.agent_id === 'string' ? row.agent_id : 'unknown',
      display_name: typeof row.agent_name === 'string' ? row.agent_name : '未知 Agent',
    },
    target: {
      instance_id: typeof row.instance_id === 'string' ? row.instance_id : 'unknown',
      dcc_app: typeof row.dcc_type === 'string' ? row.dcc_type : 'DCC',
      protocol: 'gateway_http',
    },
    error: typeof row.error === 'string' && row.error ? { code: 'gateway_call', message: row.error } : undefined,
  };
}

export class GatewayClient {
  private readonly baseUrl: string;
  private eventSource: EventSource | null = null;
  private stopped = false;

  constructor(options: GatewayClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/$/, '');
  }

  async getHealth(): Promise<Record<string, unknown>> {
    try {
      return await this.get<Record<string, unknown>>('/health');
    } catch (error) {
      if (error instanceof Error && error.message.includes('HTTP 404')) {
        return this.get<Record<string, unknown>>('/admin/api/health');
      }
      throw error;
    }
  }

  async getInstances(): Promise<DccInstance[]> {
    let payload: { instances?: unknown[] } | unknown[];
    try {
      payload = await this.get<{ instances?: unknown[] } | unknown[]>('/instances');
    } catch (error) {
      if (!(error instanceof Error) || !error.message.includes('HTTP 404')) {
        throw error;
      }
      payload = await this.get<{ instances?: unknown[] } | unknown[]>(
        '/admin/api/instances',
      );
    }
    const rows = Array.isArray(payload) ? payload : (payload.instances ?? []);
    const instances = new Map<string, DccInstance>();
    for (const item of rows) {
      const instance = normalizeGatewayInstance(item);
      if (instance) instances.set(instance.instance_id, instance);
    }
    return [...instances.values()];
  }

  async getCalls(limit = 200): Promise<GatewayCallRecord[]> {
    const params = new URLSearchParams({ limit: String(limit) });
    const payload = await this.get<{ calls?: unknown[] } | unknown[]>(
      `/admin/api/calls?${params.toString()}`,
    );
    const entries = Array.isArray(payload) ? payload : (payload.calls ?? []);
    return entries.flatMap((entry) => {
      const call = normalizeGatewayCall(entry);
      return call ? [call] : [];
    });
  }

  getDashboardStats(range: DashboardRange): Promise<DashboardStats> {
    return this.get(`/admin/api/stats?range=${range}`);
  }

  async getDashboardLogs(): Promise<DashboardLog[]> {
    const response = await this.get<{ logs: DashboardLog[] }>('/admin/api/logs?limit=20');
    return response.logs;
  }

  async getDashboardTrace(requestId: string): Promise<DashboardTrace> {
    const detail = await this.get<DashboardTrace>(`/admin/api/traces/${encodeURIComponent(requestId)}`);
    if (detail.request_id !== requestId) throw new Error('Gateway 返回了不同的请求 ID');
    return detail;
  }

  async getUnrealCanvas(instance: DccInstance, signal: AbortSignal): Promise<CanvasState> {
    const short = instance.instance_short;
    if (instance.dcc_app !== 'unreal' || !short || !/^[a-zA-Z0-9_-]+$/.test(short)) {
      throw new Error('Unreal Canvas requires a registered Unreal instance');
    }
    const response = await fetch(`${this.baseUrl}/v1/call`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tool_slug: `unreal.${short}.unreal_canvas__get_live_canvas`,
        arguments: {},
        response_format: 'json',
      }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
    });
    if (!response.ok) throw new Error(`Unreal Canvas request failed with HTTP ${response.status}`);
    return parseUnrealCanvasReceipt(await response.json(), instance.instance_id);
  }


  subscribe(listener: EventListener): () => void {
    this.stopped = false;
    this.eventSource?.close();
    const source = new EventSource(`${this.baseUrl}/admin/api/events`);
    this.eventSource = source;
    source.onmessage = (message) => {
      try {
        const parsed = JSON.parse(message.data) as { data?: Record<string, unknown> };
        listener(parsed.data ?? parsed);
      } catch {
        // Ignore malformed frames so a single bad event cannot kill the stream.
      }
    };
    source.onerror = () => {
      // EventSource reconnects by itself. Keep the client alive so the next
      // gateway event can restore the live route without rebuilding the UI.
    };
    return () => this.stop();
  }

  stop(): void {
    this.stopped = true;
    this.eventSource?.close();
    this.eventSource = null;
  }

  private async get<T>(path: string): Promise<T> {
    if (this.stopped) {
      throw new Error('Gateway client is stopped');
    }
    const response = await fetch(`${this.baseUrl}${path}`, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) {
      throw new Error(`Gateway request failed with HTTP ${response.status}`);
    }
    return response.json() as Promise<T>;
  }
}

export const localGatewayClient = new GatewayClient({
  baseUrl: 'http://127.0.0.1:9765',
});
