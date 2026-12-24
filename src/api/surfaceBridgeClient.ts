/**
 * Bidirectional Surface Bridge client connecting DCC Buddy to CueMesh:
 * 1. Pushes bounded live desktop environment & curated hotspots snapshot via
 *    `POST /api/v1/client/state` so any agent turn (chat, voice, subagent) knows
 *    what view, mode, open tabs, online DCCs, and hotspots are currently active.
 * 2. Subscribes to `GET /api/v1/client/actions/stream` (SSE) so agent-dispatched
 *    `control_desktop_ui` & `schedules_updated` actions execute immediately in
 *    Desktop's right split pane and sidebar.
 */

import {
  isLoopbackHostname,
  isTauriShell,
  resolveCueMeshOrigin,
} from '../platform/platformAdapter';
import { loopbackAwareFetch as fetch } from './tauriLoopbackFetch';
import { getCueMeshHostStatus } from './workbenchCommands';

export interface ClientSurfaceTabSnapshot {
  id: string;
  kind: string;
  title: string;
  url?: string;
  filePath?: string;
}

export interface ClientSurfaceDccSnapshot {
  id: string;
  dccApp: string;
  name: string;
  scene?: string;
  port?: number;
}

export interface ClientSurfaceHotspotSnapshot {
  id: string;
  title: string;
  summary?: string;
  topicTag?: string;
  source?: string;
  linkUrl?: string;
  publishedAt?: string;
  liked?: boolean;
}

export interface ClientSurfaceSnapshotPayload {
  clientId: string;
  appName: string;
  appVersion?: string;
  workspaceMode?: string;
  activeView?: string;
  activeSessionId?: string | null;
  activeAgentId?: string | null;
  sidebarCollapsed: boolean;
  rightPaneCollapsed: boolean;
  openTabs: ClientSurfaceTabSnapshot[];
  onlineDccs: ClientSurfaceDccSnapshot[];
  hotspots: ClientSurfaceHotspotSnapshot[];
  supportedActions: string[];
}

export interface ClientSurfaceActionEvent {
  seq: number;
  id: string;
  action:
    | 'open_url'
    | 'open_file'
    | 'open_report'
    | 'open_artifact'
    | 'open_session_tab'
    | 'navigate_view'
    | 'toggle_right_pane'
    | 'toggle_sidebar'
    | 'switch_workspace_mode'
    | 'refresh_feed'
    | 'schedules_updated'
    | string;
  params: Record<string, unknown>;
  agentId?: string;
  runId?: string;
  sessionId?: string;
  createdAt: string;
}

function readBearerToken(): string | null {
  try {
    const raw = typeof window !== 'undefined' ? window.localStorage.getItem('cuemesh_token') : null;
    return raw && raw.trim() ? raw.trim() : null;
  } catch {
    return null;
  }
}

function authHeaders(extra: Record<string, string> = {}): Record<string, string> {
  const token = readBearerToken();
  return token ? { ...extra, Authorization: `Bearer ${token}` } : extra;
}

export async function pushClientSurfaceState(
  payload: ClientSurfaceSnapshotPayload,
): Promise<boolean> {
  try {
    const origin = resolveCueMeshOrigin();
    const response = await fetch(`${origin}/api/v1/client/state`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(payload),
    });
    return response.ok;
  } catch {
    return false;
  }
}

function matchesHostedCueMeshOrigin(
  origin: string,
  host: { port?: number } | null,
): boolean {
  if (!host || typeof host.port !== 'number' || host.port <= 0) return false;
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== 'http:') return false;
    if (!isLoopbackHostname(parsed.hostname)) return false;
    const targetPort = parsed.port ? Number.parseInt(parsed.port, 10) : 80;
    return targetPort === host.port;
  } catch {
    return false;
  }
}

export async function resolveScopedCueMeshSseHeaders(
  origin: string,
  extra: Record<string, string> = {},
): Promise<Record<string, string>> {
  let token = readBearerToken();
  if (!token && isTauriShell()) {
    const host = await getCueMeshHostStatus().catch(() => null);
    if (host?.sse_token && host.sse_token.trim() && matchesHostedCueMeshOrigin(origin, host)) {
      token = host.sse_token.trim();
    }
  }
  return token ? { ...extra, Authorization: `Bearer ${token}` } : extra;
}

export interface SurfaceActionSubscriptionOptions {
  onConnected?: (info: { reconnected: boolean; instanceReset: boolean }) => void;
}

export function subscribeClientSurfaceActions(
  onAction: (event: ClientSurfaceActionEvent) => void,
  options?: SurfaceActionSubscriptionOptions,
): () => void {
  const controller = new AbortController();
  let lastSeq = 0;
  let lastInstanceKey: string | null = null;
  let hasConnectedOnce = false;

  const connectLoop = async () => {
    let backoffMs = 1500;
    while (!controller.signal.aborted) {
      try {
        const origin = resolveCueMeshOrigin();
        const headers = await resolveScopedCueMeshSseHeaders(origin, {
          Accept: 'text/event-stream',
        });

        let instanceReset = false;
        try {
          const statusHeaders = await resolveScopedCueMeshSseHeaders(origin, {
            Accept: 'application/json',
          });
          const statusResp = await globalThis.fetch(`${origin}/api/v1/daemon/status`, {
            method: 'GET',
            headers: statusHeaders,
            signal: controller.signal,
          });
          if (statusResp.ok) {
            const body = (await statusResp.json()) as {
              instance_id?: string;
              started_at?: string;
              pid?: number;
            };
            const key = `${body.instance_id ?? ''}|${body.started_at ?? ''}|${body.pid ?? ''}`;
            if (key !== '||') {
              if (lastInstanceKey !== null && lastInstanceKey !== key) {
                lastSeq = 0;
                instanceReset = true;
              }
              lastInstanceKey = key;
            }
          } else if (lastSeq > 0) {
            const stateResp = await globalThis.fetch(`${origin}/api/v1/client/state`, {
              method: 'GET',
              headers: statusHeaders,
              signal: controller.signal,
            });
            if (stateResp.ok) {
              const stateBody = (await stateResp.json()) as { snapshot?: unknown };
              if (stateBody.snapshot == null) {
                lastSeq = 0;
                instanceReset = true;
              }
            }
          }
        } catch {
          // Non-fatal probe failure; proceed to SSE connect.
        }

        const url = `${origin}/api/v1/client/actions/stream?after=${lastSeq}`;
        // Always use native streaming fetch for SSE (loopbackAwareFetch buffers full body).
        const response = await globalThis.fetch(url, {
          method: 'GET',
          headers,
          signal: controller.signal,
        });
        if (!response.ok || !response.body) {
          throw new Error(`HTTP ${response.status}`);
        }
        backoffMs = 1500;
        const reconnected = hasConnectedOnce;
        hasConnectedOnce = true;
        options?.onConnected?.({ reconnected, instanceReset });
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        while (!controller.signal.aborted) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let boundary = buffer.indexOf('\n\n');
          while (boundary !== -1) {
            const chunk = buffer.slice(0, boundary);
            buffer = buffer.slice(boundary + 2);
            const dataLines: string[] = [];
            for (const line of chunk.split(/\r?\n/)) {
              if (line.startsWith('data:')) {
                dataLines.push(line.slice(5).trim());
              }
            }
            if (dataLines.length > 0) {
              try {
                const parsed = JSON.parse(dataLines.join('\n')) as ClientSurfaceActionEvent;
                if (typeof parsed.seq === 'number' && parsed.seq > lastSeq) {
                  lastSeq = parsed.seq;
                  onAction(parsed);
                }
              } catch {
                // Ignore non-JSON keep-alive frames.
              }
            }
            boundary = buffer.indexOf('\n\n');
          }
        }
      } catch {
        // Reconnect with bounded backoff while CueMesh restarts or comes online.
      }
      if (controller.signal.aborted) break;
      await new Promise((resolve) => setTimeout(resolve, backoffMs));
      backoffMs = Math.min(backoffMs * 2, 12_000);
    }
  };

  void connectLoop();
  return () => controller.abort();
}
