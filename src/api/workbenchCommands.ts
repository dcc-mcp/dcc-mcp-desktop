import { invoke } from '@tauri-apps/api/core';
import { linkedDcc, readLinkedInstances } from '../platform/linkedDcc';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import type { DetectedAgent, IngressMode, ProvisionResult } from '../types/agent';
import type { DetectedDcc } from '../types/dcc';
import type { SidecarLog, SidecarStatus } from '../types/gateway';
export interface WorkbenchGatewayHealth {
  status: string;
  version: string;
  listen_mode: string;
  address: string;
  uptime_seconds: number;
}
import {
  isLoopbackOriginForPort,
  isLoopbackHostname,
  resolveCueMeshOrigin,
  resolveLocalStudioBridgeOrigin,
  usesManagedCueMeshOrigin,
} from '../platform/platformAdapter';
import { cuemeshClient } from './cuemeshClient';
import { scanLocalAgents as scanLocalAgentsTauri } from './tauriCommands';
import type { MarketplaceSource } from '../types/marketplace';
import type {
  BotChannelBinding,
  BuddyInstance,
  CompanionIpcEvent,
  CaptureGateAck,
  CustomDccEndpointConfig,
  EcosystemStatus,
  FeedDispatchReport,
  FeedPreferences,
  FeedResponse,
  GatewayRegistrationOutcome,
  HydratedSkill,
  LiveDccEndpoint,
  RunningDccWindow,
  SkillStub,
} from '../types/workbench';
import type { BlenderObjectLink } from '../lib/blenderObjectLink.mjs';
import {
  blenderFrameProgram, blenderFrameStatus, blenderScriptSelection, blenderSelectionProgram,
} from '../../scripts/lib/blender-legacy-scene.mjs';
import { blenderToolCatalog } from '../../scripts/lib/blender-outliner.mjs';
import { liveDccInstances } from '../lib/dccRunTarget';
import type { DccDeepLinkResult } from '../types/workbench';
import { callDccTool, loadDccSkill } from './tauriCommands';

const BROWSER_CHANNEL = 'dcc-buddy-browser-bus';
export const LIVE_BRIDGE_HTTP = 'http://127.0.0.1:17475';

export interface MagpieWebStatus {
  state: 'unavailable' | 'starting' | 'running' | 'failed' | 'stopped';
  source: 'unavailable' | 'bundled' | 'existing' | 'stopped' | string;
  url?: string | null;
  pid?: number | null;
  last_error?: string | null;
}

export async function ensureMagpieWeb(): Promise<MagpieWebStatus> {
  if (!isTauriRuntime()) {
    return {
      state: 'unavailable',
      source: 'unavailable',
      last_error: 'Magpie management pages are launched by the DCC Buddy desktop shell',
    };
  }
  return invoke<MagpieWebStatus>('ensure_magpie_web');
}

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

let browserPetVisible = false;

function broadcastBrowserEvent(payload: CompanionIpcEvent): void {
  if (typeof BroadcastChannel !== 'undefined') {
    const ch = new BroadcastChannel(BROWSER_CHANNEL);
    ch.postMessage(payload);
    ch.close();
  }
}

interface NativeGatewayRuntimeStatus {
  sidecar?: {
    mode?: string;
    host?: string;
    port?: number;
  };
  health?: {
    reachable?: boolean;
    status?: string;
    version?: string | null;
  };
  status?: string;
  version?: string;
  listen_mode?: string;
  address?: string;
  uptime_seconds?: number;
}

export async function getGatewayStatus(): Promise<WorkbenchGatewayHealth> {
  if (isTauriRuntime()) {
    const raw = await invoke<NativeGatewayRuntimeStatus>('get_gateway_status');
    const host = raw.sidecar?.host || '127.0.0.1';
    const port = raw.sidecar?.port ?? 9765;
    const online = Boolean(raw.health?.reachable) || raw.status === 'ok';
    return {
      status: raw.health?.status || raw.status || (online ? 'ok' : 'offline'),
      version: raw.health?.version || raw.version || (online ? 'core-v1' : 'offline'),
      listen_mode: raw.sidecar?.mode || raw.listen_mode || 'loopback',
      address: raw.address || `${host}:${port}`,
      uptime_seconds: typeof raw.uptime_seconds === 'number' ? raw.uptime_seconds : 0,
    };
  }
  try {
    const resp = await fetch('http://127.0.0.1:9765/health', {
      headers: { Accept: 'application/json' },
    });
    if (resp.ok) {
      const data = (await resp.json().catch(() => ({}))) as Partial<WorkbenchGatewayHealth>;
      return {
        status: data.status || 'ok',
        version: data.version || 'core-v1',
        listen_mode: data.listen_mode || 'loopback',
        address: data.address || '127.0.0.1:9765',
        uptime_seconds: typeof data.uptime_seconds === 'number' ? data.uptime_seconds : 0,
      };
    }
  } catch {
    // Gateway offline
  }
  return {
    status: 'offline',
    version: 'offline',
    listen_mode: 'loopback',
    address: '127.0.0.1:9765',
    uptime_seconds: 0,
  };
}

export async function getEcosystemStatus(): Promise<EcosystemStatus> {
  if (isTauriRuntime()) {
    const status = await invoke<EcosystemStatus>('get_ecosystem_status');
    if (status.cuemesh?.online && status.cuemesh.endpoint) {
      cuemeshClient.setEndpoint(status.cuemesh.endpoint);
    }
    return status;
  }
  const cuemeshOrigin = resolveCueMeshOrigin();
  const localBridge = resolveLocalStudioBridgeOrigin();
  let cuemeshOnline = false;
  let cuemeshVersion = 'offline';
  let cuemeshDetail = `CueMesh HTTP service unreachable on ${cuemeshOrigin}`;
  try {
    const r = await fetch(`${cuemeshOrigin}/api/v1/runtime`, { credentials: 'include' });
    if (r.ok) {
      const data = (await r.json()) as { api_version?: string; database?: string; mode?: string };
      cuemeshOnline = true;
      cuemeshVersion = data.api_version || 'v1';
      cuemeshDetail = `CueMesh (${data.mode || 'local'} · ${data.database || 'sqlite'}) active on ${cuemeshOrigin}`;
    }
  } catch {
    // Offline
  }

  let gatewayOnline = false;
  try {
    if (localBridge) {
      const g = await fetch('http://127.0.0.1:9765/health');
      gatewayOnline = g.ok;
    } else {
      const g = await fetch(`${cuemeshOrigin}/api/v1/gateway`, { credentials: 'include' });
      gatewayOnline = g.ok;
    }
  } catch {
    gatewayOnline = false;
  }

  let bridgeOnline = false;
  try {
    if (localBridge) {
      const b = await fetch(`${localBridge}/health`);
      bridgeOnline = b.ok;
    }
  } catch {
    bridgeOnline = false;
  }

  return {
    cuemesh: {
      id: 'cuemesh',
      name: 'CueMesh',
      online: cuemeshOnline,
      endpoint: cuemeshOrigin,
      version: cuemeshVersion,
      mode: 'local',
      detail: cuemeshDetail,
    },
    gateway: {
      id: 'dcc-mcp-gateway',
      name: 'DCC-MCP Gateway',
      online: gatewayOnline,
      endpoint: 'http://127.0.0.1:9765',
      version: gatewayOnline ? 'core-v1' : 'offline',
      mode: 'loopback',
      detail: gatewayOnline
        ? 'Loopback MCP / CLI bridge ready on 127.0.0.1:9765'
        : 'Gateway offline on 127.0.0.1:9765',
    },
    buddy: {
      id: 'agent-buddy',
      name: 'DCC Buddy',
      online: bridgeOnline,
      endpoint: `${LIVE_BRIDGE_HTTP}`,
      version: 'v0.3.0',
      mode: 'studio-bridge',
      detail: bridgeOnline
        ? 'Studio companion & Unreal MCP bridge active on 127.0.0.1:17475'
        : 'Studio companion bridge offline on 127.0.0.1:17475',
    },
    cua: {
      id: 'dcc-cua',
      name: 'DCC-CUA',
      online: bridgeOnline,
      endpoint: 'cua_window (P0 YieldOverlay)',
      version: '1.25.0',
      mode: 'non-mouse-stealing',
      detail: 'Zero-occlusion P0 YieldOverlay capture gate ready (<= 15ms)',
    },
  };
}

export interface CueMeshHostStatus {
  online: boolean;
  mode: string;
  bind: string;
  loopback_url: string;
  port: number;
  lan_enabled: boolean;
  token_required: boolean;
  web_bundle_hosted: boolean;
  version: string;
  home_dir: string;
  sse_token?: string | null;
  last_error?: string | null;
}

export async function getCueMeshHostStatus(): Promise<CueMeshHostStatus | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await invoke<CueMeshHostStatus>('get_cuemesh_host_status');
  } catch {
    return null;
  }
}

export async function setCueMeshLanAccess(enabled: boolean): Promise<CueMeshHostStatus> {
  if (!isTauriRuntime()) {
    throw new Error('LAN listener management is only supported inside the DCC Buddy desktop host');
  }
  return invoke<CueMeshHostStatus>('set_cuemesh_lan_access', { enabled });
}

export async function startEcosystemService(serviceId: string): Promise<string> {
  if (isTauriRuntime()) {
    return invoke<string>('start_ecosystem_service', { serviceId });
  }
  return `Service ${serviceId} managed by host runtime`;
}

export async function switchGatewayProfile(profileId: string): Promise<void> {
  if (isTauriRuntime()) {
    return invoke<void>('switch_gateway_profile', { profileId });
  }
}

export async function startNativeGateway(): Promise<SidecarStatus | null> {
  if (!isTauriRuntime()) return null;
  return invoke<SidecarStatus>('start_gateway');
}

export async function stopNativeGateway(): Promise<SidecarStatus | null> {
  if (!isTauriRuntime()) return null;
  return invoke<SidecarStatus>('stop_gateway');
}

export async function restartNativeGateway(): Promise<SidecarStatus | null> {
  if (!isTauriRuntime()) return null;
  return invoke<SidecarStatus>('restart_gateway');
}

export async function getNativeGatewayLogs(): Promise<SidecarLog[]> {
  if (!isTauriRuntime()) return [];
  try {
    return await invoke<SidecarLog[]>('get_gateway_logs');
  } catch {
    return [];
  }
}

export interface GatewayProfileItem {
  id: string;
  name: string;
  base_url: string;
  active?: boolean;
  builtin?: boolean;
}

export async function listNativeGatewayProfiles(): Promise<GatewayProfileItem[]> {
  if (!isTauriRuntime()) {
    return [
      {
        id: 'local-default',
        name: 'Local Gateway (127.0.0.1:9765)',
        base_url: 'http://127.0.0.1:9765',
        active: true,
        builtin: true,
      },
    ];
  }
  try {
    const raw = await invoke<{
      active_profile_id?: string;
      profiles?: Array<{
        id?: string;
        name?: string;
        base_url?: string;
        url?: string;
        active?: boolean;
        builtin?: boolean;
      }>;
    }>('list_gateway_profiles');
    const activeId = raw.active_profile_id || '';
    return (raw.profiles ?? []).map((p, idx) => {
      const id = p.id || `profile-${idx}`;
      return {
        id,
        name: p.name || id,
        base_url: p.base_url || p.url || 'http://127.0.0.1:9765',
        active: Boolean(p.active) || id === activeId,
        builtin: Boolean(p.builtin),
      };
    });
  } catch {
    return [];
  }
}

export async function registerNativeGatewayProfile(
  name: string,
  baseUrl: string,
): Promise<void> {
  if (isTauriRuntime()) {
    await invoke('register_gateway_profile', { name, baseUrl });
  }
}

export interface GatewayToolSearchHit {
  slug: string;
  name: string;
  dcc_type: string;
  description: string;
}

export async function searchNativeGatewayTools(
  query: string,
  dccType?: string,
): Promise<GatewayToolSearchHit[]> {
  if (isTauriRuntime()) {
    try {
      const raw = await invoke<{
        tools?: Array<Record<string, unknown>>;
        hits?: Array<Record<string, unknown>>;
        items?: Array<Record<string, unknown>>;
      }>('search_dcc_tools', {
        request: {
          query: query.trim() || undefined,
          dcc_type: dccType?.trim() || undefined,
          include_unloaded: true,
          limit: 24,
        },
      });
      const rows = raw.tools ?? raw.hits ?? raw.items ?? [];
      return rows.map((row, idx) => ({
        slug: String(row.slug ?? row.tool_slug ?? row.name ?? `tool_${idx}`),
        name: String(row.name ?? row.slug ?? `tool_${idx}`),
        dcc_type: String(row.dcc_type ?? row.dcc ?? 'dcc'),
        description: String(row.description ?? row.summary ?? ''),
      }));
    } catch {
      // Fall back to HTTP gateway probe below
    }
  }
  try {
    const qs = new URLSearchParams();
    if (query.trim()) qs.set('query', query.trim());
    if (dccType?.trim()) qs.set('dcc_type', dccType.trim());
    const resp = await fetch(`http://127.0.0.1:9765/tools?${qs.toString()}`, {
      headers: { Accept: 'application/json' },
    });
    if (resp.ok) {
      const data = (await resp.json()) as { tools?: Array<Record<string, unknown>> };
      return (data.tools ?? []).slice(0, 24).map((row, idx) => ({
        slug: String(row.slug ?? row.name ?? `tool_${idx}`),
        name: String(row.name ?? row.slug ?? `tool_${idx}`),
        dcc_type: String(row.dcc_type ?? 'dcc'),
        description: String(row.description ?? ''),
      }));
    }
  } catch {
    // Ignore when offline
  }
  return [];
}

export async function scanLocalAgents(): Promise<DetectedAgent[]> {
  if (isTauriRuntime()) return scanLocalAgentsTauri();
  try {
    const resp = await fetch(`${LIVE_BRIDGE_HTTP}/api/local/cli-agents`, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(3500),
    });
    if (resp.ok) {
      const data = (await resp.json()) as { agents?: DetectedAgent[] };
      if (Array.isArray(data.agents)) {
        return data.agents;
      }
    }
  } catch {
    // Browser hosts can continue with CueMesh discovery when the bridge is offline.
  }
  return [];
}

export async function provisionAgent(
  agentId: string,
  mode: IngressMode,
  enabled: boolean,
): Promise<ProvisionResult> {
  if (isTauriRuntime()) {
    return invoke<ProvisionResult>('provision_agent', { agentId, mode, enabled });
  }
  const cfgPath = `~/.${agentId === 'antigravity' ? 'agents' : agentId === 'claude-code' ? 'claude' : 'codex'}/skills/dcc-buddy-bridge/SKILL.md`;
  return {
    agent_id: agentId,
    enabled,
    changed_files: [cfgPath],
    backup_files: enabled ? [`${cfgPath}.bak`] : [],
    message: enabled
      ? `Enabled ${agentId} (${mode}) with backup-first (.bak) protection.`
      : `Removed owned ${agentId} entry and restored any .bak file.`,
  };
}

export async function scanDccInstallations(): Promise<DetectedDcc[]> {
  if (isTauriRuntime()) {
    try {
      return await invoke<DetectedDcc[]>('scan_dcc_installations');
    } catch {
      return [];
    }
  }
  return [];
}

export async function installDccBridge(dccId: string): Promise<void> {
  if (isTauriRuntime()) {
    return invoke<void>('install_dcc_bridge', { dccId });
  }
}

export async function listMarketplaceSources(): Promise<MarketplaceSource[]> {
  if (isTauriRuntime()) {
    return invoke<MarketplaceSource[]>('list_marketplace_sources');
  }
  return [];
}

export async function syncMarketplaceSource(sourceId: string): Promise<void> {
  if (isTauriRuntime()) {
    return invoke<void>('sync_marketplace_source', { sourceId });
  }
}

export async function listProgressiveSkills(): Promise<SkillStub[]> {
  try {
    const resp = await fetch(`${LIVE_BRIDGE_HTTP}/api/workspace/skills`, {
      headers: { Accept: 'application/json' },
    });
    if (resp.ok) {
      const data = (await resp.json()) as { items?: SkillStub[] };
      if (Array.isArray(data.items)) {
        return data.items;
      }
    }
  } catch {
    // Fall through to Tauri command
  }
  if (isTauriRuntime()) {
    return invoke<SkillStub[]>('list_progressive_skills');
  }
  return [];
}

export async function hydrateSkill(skillId: string): Promise<HydratedSkill> {
  if (isTauriRuntime()) {
    return invoke<HydratedSkill>('hydrate_skill', { skillId });
  }
  const clean = skillId.replace(/^\//, '');
  const skills = await listProgressiveSkills();
  const stub = skills.find((s) => s.id === clean);
  if (stub?.path) {
    try {
      const resp = await fetch(
        `${LIVE_BRIDGE_HTTP}/api/workspace/file?path=${encodeURIComponent(stub.path)}`,
        { headers: { Accept: 'application/json' } },
      );
      if (resp.ok) {
        const fileData = (await resp.json()) as { content?: string };
        const content = fileData.content || '';
        return {
          id: clean,
          name: stub.name,
          content,
          tools_yaml: null,
          token_estimate: Math.max(64, Math.ceil(content.length / 4)),
        };
      }
    } catch {
      // Return empty skill envelope if file cannot be read
    }
  }
  throw new Error(`Skill ${clean} not found on disk`);
}

export async function emitBuddyEvent(payload: CompanionIpcEvent): Promise<boolean> {
  broadcastBrowserEvent(payload);
  if (isTauriRuntime()) {
    return invoke<boolean>('emit_buddy_event', { payload });
  }
  return true;
}

export async function triggerP0CaptureGate(ttlMs = 650): Promise<CaptureGateAck> {
  broadcastBrowserEvent({ type: 'yield_overlay', ttl_ms: ttlMs, ack_ms: 8 });
  if (isTauriRuntime()) {
    return invoke<CaptureGateAck>('trigger_p0_capture_gate', { ttlMs });
  }
  return { ack_ms: 8, layers_cleared: true };
}

export async function togglePetWindow(visible?: boolean): Promise<boolean> {
  if (isTauriRuntime()) {
    return invoke<boolean>('toggle_pet_window', { visible: visible ?? null });
  }
  browserPetVisible = visible ?? !browserPetVisible;
  return browserPetVisible;
}

export async function syncEmbeddedBrowser(params: {
  url: string;
  x: number;
  y: number;
  width: number;
  height: number;
  visible: boolean;
  theme?: 'dark' | 'light';
}): Promise<boolean | null> {
  if (isTauriRuntime()) {
    const loading = await invoke<boolean | null>('sync_embedded_browser', params);
    return typeof loading === 'boolean' ? loading : null;
  }
  return null;
}

export interface EmbeddedBrowserAgentOp {
  action: 'navigate' | 'click' | 'fill' | 'press' | 'scroll' | 'highlight' | 'extract' | 'status';
  url?: string;
  selector?: string;
  text?: string;
  key?: string;
  deltaY?: number;
  label?: string;
}

export interface EmbeddedBrowserAgentResult {
  ok: boolean;
  action: string;
  url?: string;
  title?: string;
  selector?: string | null;
  tag?: string;
  text?: string;
  value?: string;
  headings?: string[];
  interactiveCount?: number;
  scrollY?: number;
  scrollHeight?: number;
  error?: string;
  timedOutReadback?: boolean;
}

export async function runEmbeddedBrowserAgentOp(
  op: EmbeddedBrowserAgentOp,
): Promise<EmbeddedBrowserAgentResult> {
  if (!isTauriRuntime()) {
    return { ok: false, action: op.action, error: 'not in Tauri runtime' };
  }
  return await invoke<EmbeddedBrowserAgentResult>('embedded_browser_agent_op', { op });
}

export async function embeddedBrowserAction(
  action:
    | 'back'
    | 'forward'
    | 'reload'
    | 'picker:start'
    | 'picker:stop'
    | 'theme:dark'
    | 'theme:light'
    | `highlight:${string}`,
): Promise<void> {
  if (isTauriRuntime()) {
    await invoke<void>('embedded_browser_action', { action });
  }
}

export interface BrowserDownloadEventPayload {
  phase: 'started' | 'completed' | 'failed';
  fileName: string;
  path: string | null;
  url: string;
  bytes: number | null;
  error: string | null;
}

export async function downloadBrowserUrl(
  url: string,
  suggestedName?: string | null,
): Promise<BrowserDownloadEventPayload | null> {
  if (!isTauriRuntime()) return null;
  return await invoke<BrowserDownloadEventPayload>('download_browser_url', {
    url,
    suggestedName: suggestedName ?? null,
  });
}

export interface HostModelCatalogNative {
  backend: string;
  defaultModel?: string | null;
  models: Array<{ value: string; label: string }>;
  efforts: Array<{ value: string; label: string }>;
}

export async function discoverHostModelsNative(
  backend?: string,
): Promise<HostModelCatalogNative | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await invoke<HostModelCatalogNative>('discover_host_models', {
      backend: backend ?? null,
    });
  } catch {
    return null;
  }
}

export async function getDccViewportStreamUrlNative(
  dcc: string,
  pid?: number | null,
  fps = 60,
  maxWidth = 1080,
): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await invoke<string | null>('get_dcc_viewport_stream_url', {
      dcc,
      pid: pid ?? null,
      fps: Math.min(60, Math.max(1, Math.round(fps))),
      maxWidth: Math.min(1440, Math.max(320, Math.round(maxWidth))),
    });
  } catch {
    return null;
  }
}

export async function captureDccLiveFrameNative(
  dcc: string,
  pid?: number | null,
  maxWidth?: number | null,
  quality?: number | null,
): Promise<{
  ok: boolean;
  dcc: string;
  liveWindowFound: boolean;
  iconic?: boolean;
  source: 'win32_dwm' | 'snapshot_fallback' | 'none';
  windowTitle?: string;
  pid?: number;
  width?: number;
  height?: number;
  frameMs?: number;
  frameUrl?: string;
} | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await invoke('capture_dcc_live_frame', {
      dcc,
      pid: pid ?? null,
      maxWidth: maxWidth ?? null,
      quality: quality ?? null,
    });
  } catch {
    return null;
  }
}

export async function wakeDccWindowBehindNative(
  dcc: string,
  pid?: number | null,
): Promise<{ ok: boolean; dcc: string; mode?: string; title?: string; reason?: string } | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await invoke('wake_dcc_window_behind', { dcc, pid: pid ?? null });
  } catch {
    return null;
  }
}

export async function snapDccWindowNative(
  dcc: string,
  mode: 'snap-side-by-side' | 'focus-dcc' = 'snap-side-by-side',
): Promise<{ ok: boolean; dcc: string; mode?: string; title?: string; reason?: string } | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await invoke('snap_dcc_window', { dcc, mode });
  } catch {
    return null;
  }
}

export interface DccRemoteInputEventNative {
  kind: 'click' | 'dblclick' | 'rightclick' | 'drag' | 'wheel' | 'key' | 'text';
  nx?: number;
  ny?: number;
  endNx?: number;
  endNy?: number;
  button?: 'left' | 'right' | 'middle';
  deltaY?: number;
  key?: string;
  text?: string;
  ctrl?: boolean;
  shift?: boolean;
  alt?: boolean;
}

export async function sendDccViewportInputNative(
  dcc: string,
  event: DccRemoteInputEventNative,
): Promise<{ ok: boolean; dcc: string; reason?: string } | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await invoke('send_dcc_viewport_input', { dcc, event });
  } catch {
    return null;
  }
}

export interface GitWorktreeItemNative {
  path: string;
  branch?: string | null;
}

export interface GitProjectInfoNative {
  path: string;
  name: string;
  isGit: boolean;
  branch?: string | null;
  branches: string[];
  worktrees: GitWorktreeItemNative[];
}

export async function pickProjectFolderNative(): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await invoke<string | null>('pick_project_folder');
  } catch {
    return null;
  }
}

export async function inspectGitProjectNative(dir: string): Promise<GitProjectInfoNative | null> {
  if (!isTauriRuntime() || !dir.trim()) return null;
  try {
    return await invoke<GitProjectInfoNative>('inspect_git_project', { dir });
  } catch {
    return null;
  }
}

// ============================================================================
// Native Rust Feed Engine & Shared IM Channel Bindings IPC
// ============================================================================

export async function invokeNativeGetFeed(force = false): Promise<FeedResponse | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await invoke<FeedResponse>('get_feed', { force });
  } catch {
    return null;
  }
}

export async function invokeNativeRefreshFeed(
  patch?: Partial<FeedPreferences>,
): Promise<FeedResponse | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await invoke<FeedResponse>('refresh_feed', { patch: patch ?? null });
  } catch {
    return null;
  }
}

export async function invokeNativeUpdateFeedPreferences(
  patch: Partial<FeedPreferences> & { refresh?: boolean },
): Promise<FeedResponse | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await invoke<FeedResponse>('update_feed_preferences', { patch });
  } catch {
    return null;
  }
}

export async function invokeNativeToggleFeedLike(
  id: string,
): Promise<{ ok: boolean; id: string; liked: boolean; likedIds: string[] } | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await invoke<{ ok: boolean; id: string; liked: boolean; likedIds: string[] }>(
      'toggle_feed_like',
      { id },
    );
  } catch {
    return null;
  }
}

export async function invokeNativeListBotBindings(): Promise<BotChannelBinding[] | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await invoke<BotChannelBinding[]>('list_bot_bindings');
  } catch {
    return null;
  }
}

export async function invokeNativeSaveBotBinding(
  binding: Partial<BotChannelBinding>,
): Promise<BotChannelBinding[] | null> {
  if (!isTauriRuntime()) return null;
  return invoke<BotChannelBinding[]>('save_bot_binding', { binding });
}

export async function invokeNativeDeleteBotBinding(
  bindingId: string,
): Promise<BotChannelBinding[] | null> {
  if (!isTauriRuntime()) return null;
  return invoke<BotChannelBinding[]>('delete_bot_binding', { bindingId });
}

export async function invokeNativeDispatchFeedToChannels(params?: {
  channelIds?: string[];
  topicFilter?: string;
  limit?: number;
}): Promise<FeedDispatchReport | null> {
  if (!isTauriRuntime()) return null;
  return invoke<FeedDispatchReport>('dispatch_feed_to_channels', {
    channelIds: params?.channelIds ?? null,
    topicFilter: params?.topicFilter ?? null,
    limit: params?.limit ?? null,
  });
}

// The native directory is rooted at the user's home. Keep that prefix out of UI text.
export const BROWSER_PROFILE_DISPLAY_PATH = '~/.dcc-buddy/browser-profile';

export interface BrowserAuthLiveStatus {
  ok?: boolean;
  webviewProfileDir: string;
  webviewCookiesPresent: boolean;
  cdpProfileDir: string;
  cdpOnline: boolean;
  cdpBrowserName: string;
  githubUser: string | null;
  systemBrowsers?: Array<{ id: string; name: string; executable: string }>;
}

export async function fetchBrowserAuthLiveStatus(): Promise<BrowserAuthLiveStatus> {
  let bridgeData: Partial<BrowserAuthLiveStatus> = {};
  try {
    const resp = await fetch(`${LIVE_BRIDGE_HTTP}/api/browser/auth-status`);
    if (resp.ok) {
      bridgeData = (await resp.json()) as Partial<BrowserAuthLiveStatus>;
    }
  } catch {
    // Ignore
  }
  if (isTauriRuntime()) {
    try {
      const native = await invoke<{
        persistent_profile_dir: string;
        webview_cookies_present: boolean;
        cdp_shared_profile_dir: string;
        system_browsers: Array<{ id: string; name: string; executable: string }>;
      }>('get_browser_auth_status');
      return {
        webviewProfileDir: native.persistent_profile_dir,
        webviewCookiesPresent: native.webview_cookies_present || Boolean(bridgeData.webviewCookiesPresent),
        cdpProfileDir: native.cdp_shared_profile_dir,
        cdpOnline: Boolean(bridgeData.cdpOnline),
        cdpBrowserName: bridgeData.cdpBrowserName || '',
        githubUser: bridgeData.githubUser ?? null,
        systemBrowsers: native.system_browsers,
      };
    } catch {
      // Fallback to bridge status
    }
  }
  return {
    webviewProfileDir: bridgeData.webviewProfileDir || BROWSER_PROFILE_DISPLAY_PATH,
    webviewCookiesPresent: Boolean(bridgeData.webviewCookiesPresent),
    cdpProfileDir: bridgeData.cdpProfileDir || '~/.dcc-buddy/cdp-chrome-profile',
    cdpOnline: Boolean(bridgeData.cdpOnline),
    cdpBrowserName: bridgeData.cdpBrowserName || '',
    githubUser: bridgeData.githubUser ?? null,
  };
}

export async function launchSharedCdpBrowser(
  browserKind: 'chrome' | 'edge' = 'chrome',
  port = 9222,
  initialUrl?: string,
): Promise<string> {
  if (isTauriRuntime()) {
    return invoke<string>('launch_shared_cdp_browser', {
      browserKind,
      port,
      initialUrl: initialUrl ?? null,
    });
  }
  return `chrome.exe --remote-debugging-port=${port} --user-data-dir="%USERPROFILE%\\.dcc-buddy\\cdp-chrome-profile"`;
}

export interface DiscoverLiveDccsOptions {
  gatewayUrl?: string;
  customEndpoints?: CustomDccEndpointConfig[];
}

function normalizeGatewayOrigin(gatewayUrl?: string): string {
  const raw = (gatewayUrl || '').trim();
  if (!raw) return 'http://127.0.0.1:9765';
  try {
    const parsed = new URL(raw.startsWith('http://') || raw.startsWith('https://') ? raw : `http://${raw}`);
    return parsed.origin;
  } catch {
    return 'http://127.0.0.1:9765';
  }
}

export async function listRunningDccWindows(): Promise<RunningDccWindow[]> {
  if (!isTauriRuntime()) return [];
  try {
    const rows = await invoke<RunningDccWindow[]>('list_running_dcc_windows');
    return Array.isArray(rows) ? rows : [];
  } catch {
    return [];
  }
}

export async function registerGatewayDccEndpoint(
  endpoint: CustomDccEndpointConfig,
): Promise<GatewayRegistrationOutcome | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await invoke<GatewayRegistrationOutcome>('register_gateway_dcc_endpoint', {
      endpoint,
    });
  } catch {
    return null;
  }
}

export async function deregisterGatewayDccEndpoint(params: {
  dccApp: string;
  endpointUrl: string;
  instanceId?: string;
}): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  try {
    return await invoke<boolean>('deregister_gateway_dcc_endpoint', {
      dccApp: params.dccApp,
      endpointUrl: params.endpointUrl,
      instanceId: params.instanceId ?? null,
    });
  } catch {
    return false;
  }
}

// Share only an outstanding GET to the same bridge. Native probes and gateway fallbacks
// remain caller-specific, and a settled result never replaces the next discovery.
const pendingBridgeLists = new Map<string, Promise<unknown>>();

function exactLiveDccIdentity(endpoint: LiveDccEndpoint): string {
  return [
    endpoint.id.trim(),
    endpoint.dcc_app.trim().toLowerCase(),
    endpoint.endpoint_url.trim(),
    endpoint.port ?? 0,
    endpoint.host_pid ?? endpoint.pid ?? 0,
    endpoint.pid ?? 0,
    endpoint.parent_pid ?? 0,
    endpoint.launch_id?.trim() ?? '',
  ].join('\u001f');
}

function dedupeExactLiveDccs(endpoints: LiveDccEndpoint[]): LiveDccEndpoint[] {
  const seen = new Set<string>();
  return endpoints.filter((endpoint) => {
    const identity = exactLiveDccIdentity(endpoint);
    if (seen.has(identity)) return false;
    seen.add(identity);
    return true;
  });
}

const fetchJsonWithDeadline = async (url: string, timeoutMs = 4500): Promise<unknown> => {
  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      headers: { Accept: 'application/json' },
      redirect: 'error',
      signal: controller.signal,
    });
    return resp.ok ? await resp.json() : null;
  } finally {
    globalThis.clearTimeout(timer);
  }
};

const mcpSessionIds = new Map<string, string>();
let rpcRequestId = 0;

async function ensureMcpSessionId(endpointUrl: string, timeoutMs = 4000): Promise<string | null> {
  const cached = mcpSessionIds.get(endpointUrl);
  if (cached) return cached;
  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(endpointUrl, {
      method: 'POST',
      redirect: 'error',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: ++rpcRequestId,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'dcc-buddy-desktop', version: '0.1.16' },
        },
      }),
    });
    const sid = resp.headers.get('mcp-session-id');
    await resp.text().catch(() => '');
    if (sid) mcpSessionIds.set(endpointUrl, sid);
    return sid;
  } catch {
    return null;
  } finally {
    globalThis.clearTimeout(timer);
  }
}

async function fetchJsonRpc(
  endpointUrl: string,
  method: string,
  params: Record<string, unknown>,
  timeoutMs = 6000,
  _retried = false,
): Promise<Record<string, unknown>> {
  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);
  const id = ++rpcRequestId;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
  };
  if (method !== 'initialize') {
    const sid = mcpSessionIds.get(endpointUrl);
    if (sid) headers['mcp-session-id'] = sid;
  }
  try {
    const resp = await fetch(endpointUrl, {
      method: 'POST',
      redirect: 'error',
      signal: controller.signal,
      headers,
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
    });
    const returnedSid = resp.headers.get('mcp-session-id');
    if (returnedSid) mcpSessionIds.set(endpointUrl, returnedSid);
    if (!resp.ok && !_retried && method !== 'initialize' && (resp.status === 400 || resp.status === 404)) {
      mcpSessionIds.delete(endpointUrl);
      const freshSid = await ensureMcpSessionId(endpointUrl, Math.min(timeoutMs, 4000));
      if (freshSid) return fetchJsonRpc(endpointUrl, method, params, timeoutMs, true);
    }
    if (!resp.ok) throw new Error(`Blender MCP ${method} failed: ${resp.status}`);
    const contentType = String(resp.headers.get('content-type') || '').toLowerCase();
    if (contentType.includes('text/event-stream') && resp.body?.getReader) {
      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split(/\r?\n/);
          buffer = lines.pop() ?? '';
          for (const line of lines) {
            if (!line.startsWith('data:')) continue;
            const payload = line.slice(5).trim();
            if (!payload.startsWith('{')) continue;
            const parsed = JSON.parse(payload) as Record<string, unknown>;
            if (parsed.id === id) {
              void reader.cancel().catch(() => {});
              return parsed;
            }
          }
        }
      } finally {
        reader.releaseLock();
      }
      throw new Error('Blender MCP stream ended without a response');
    }
    return await resp.json() as Record<string, unknown>;
  } finally {
    globalThis.clearTimeout(timer);
  }
}

async function ownsSceneOrigin(origin: string): Promise<boolean> {
  if (origin !== cuemeshClient.getBaseUrl() || !usesManagedCueMeshOrigin(origin)) return false;
  const owner = await getCueMeshHostStatus();
  return owner?.online === true && owner.mode === 'inproc' &&
    owner.loopback_url === origin && isLoopbackOriginForPort(origin, owner.port);
}

async function bridgeDccInventory(): Promise<LiveDccEndpoint[]> {
  const native = isTauriRuntime();
  const revision = cuemeshClient.getConnectionRevision();
  const preferredBridge = cuemeshClient.getStudioBridgeUrl();
  const current = () => revision === cuemeshClient.getConnectionRevision() &&
    preferredBridge === cuemeshClient.getStudioBridgeUrl();
  // A listener on the historical companion port is not proof of ownership.
  // Only the current in-process origin can contribute additional native rows.
  if (native && (!(await ownsSceneOrigin(preferredBridge)) || !current())) return [];
  const bridgeCandidates = native || preferredBridge === LIVE_BRIDGE_HTTP
    ? [preferredBridge]
    : [preferredBridge, LIVE_BRIDGE_HTTP].filter(Boolean);
  for (const bridgeOrigin of bridgeCandidates) {
    try {
      const key = JSON.stringify([native, revision, bridgeOrigin]);
      let pending = pendingBridgeLists.get(key);
      if (!pending) {
        pending = fetchJsonWithDeadline(`${bridgeOrigin}/api/live/dccs`)
          .finally(() => pendingBridgeLists.delete(key));
        pendingBridgeLists.set(key, pending);
      }
      const list = await pending;
      if (Array.isArray(list) && list.length > 0) {
        if (!native) return list;
        if (!current() || !(await ownsSceneOrigin(preferredBridge)) || !current()) return [];
        return list.filter(localRegistration);
      }
    } catch {
      // Try next bridge candidate
    }
  }
  return [];
}

function endpointIdentity(ep: LiveDccEndpoint): string | null {
  const raw = ep.endpoint_url?.trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    const normalizedHost = host === 'localhost' || host === '::1' ? '127.0.0.1' : host;
    const port = url.port || (url.protocol === 'https:' ? '443' : '80');
    return `${ep.dcc_app.trim().toLowerCase()}|${normalizedHost}|${port}|${url.pathname.replace(/\/+$/, '')}`;
  } catch {
    return null;
  }
}

function localRegistration(row: LiveDccEndpoint): boolean {
  if (!row || row.online !== true || typeof row.id !== 'string' || !row.id.trim() ||
      typeof row.dcc_app !== 'string' || !row.dcc_app.trim() || !Number.isInteger(row.port) ||
      typeof row.endpoint_url !== 'string' || row.port <= 0) return false;
  try {
    const url = new URL(row.endpoint_url);
    return url.protocol === 'http:' && isLoopbackHostname(url.hostname) &&
      Number(url.port || 80) === row.port && !url.username && !url.password && !url.search && !url.hash;
  } catch {
    return false;
  }
}

// The UI selection must still name the same registered process on the currently
// owned transport. Never use a discovered MCP address as a Studio HTTP origin.
// Remote and PID-less gateway registrations are verified by their owned
// registration identity rather than by a local process ID.
export async function hasNativeBlenderTarget(host: BuddyInstance): Promise<boolean> {
  if (!isTauriRuntime() || !host.online || host.dccApp.toLowerCase() !== 'blender') return false;
  const revision = cuemeshClient.getConnectionRevision();
  const origin = cuemeshClient.getStudioBridgeUrl();
  const rows = await discoverLiveDccs();
  if (revision !== cuemeshClient.getConnectionRevision() ||
      origin !== cuemeshClient.getStudioBridgeUrl() ||
      !await ownsSceneOrigin(cuemeshClient.getStudioBridgeUrl()) ||
      revision !== cuemeshClient.getConnectionRevision() ||
      origin !== cuemeshClient.getStudioBridgeUrl()) return false;
  const matches = rows.filter(row => row.id === host.id);
  if (matches.length !== 1 || matches[0].dcc_app !== 'blender' || matches[0].online !== true) return false;
  const row = matches[0];
  return row.endpoint_url === host.endpointUrl && String(row.port) === host.port &&
    row.launch_id === host.launchId &&
    (row.host_pid ?? row.pid) === (host.hostPid ?? host.pid) && row.pid === host.pid;
}

function unwrapToolResult(value: Record<string, unknown>): Record<string, unknown> {
  const result = value.result;
  if (result && typeof result === 'object') {
    const structured = (result as Record<string, unknown>).structuredContent;
    if (structured && typeof structured === 'object') return structured as Record<string, unknown>;
    const content = (result as Record<string, unknown>).content;
    if (Array.isArray(content) && content[0] && typeof content[0] === 'object') {
      const text = (content[0] as Record<string, unknown>).text;
      if (typeof text === 'string') {
        try {
          const parsed = JSON.parse(text);
          if (parsed && typeof parsed === 'object') return parsed;
        } catch {
          // Keep the outer receipt when the content is not JSON.
        }
      }
    }
  }
  const structured = value.structuredContent;
  return structured && typeof structured === 'object'
    ? structured as Record<string, unknown>
    : value;
}

function matchesBlenderReceipt(reply: Record<string, unknown>, instanceId: string, tool: string) {
  if (reply.success === false || reply.isError === true || record(reply.result).isError === true) return false;
  if (reply.source === 'local_mcp') {
    return reply.success === true && reply.instance_id === instanceId &&
      reply.dcc_type === 'blender' && reply.backend_tool === tool;
  }
  return (reply.instance_id === undefined || reply.instance_id === instanceId) &&
    (reply.dcc_type === undefined || reply.dcc_type === 'blender') &&
    (reply.backend_tool === undefined || reply.backend_tool === tool);
}

function selectionReceipt(value: Record<string, unknown>, instanceId: string, target: string): DccDeepLinkResult {
  const payload = unwrapToolResult(value);
  const context = payload.context && typeof payload.context === 'object'
    ? payload.context as Record<string, unknown>
    : payload;
  const selected = context.selected;
  const active = context.active_object;
  const success = matchesBlenderReceipt(value, instanceId, 'blender_objects__set_selection') &&
    payload.success === true && Array.isArray(selected) &&
    selected.length === 1 && selected[0] === target && active === target;
  return {
    ok: success,
    dcc: 'blender',
    instanceId,
    selected: success ? [target] : [],
    detail: success ? target : String(payload.message || 'Blender rejected the guarded selection'),
    staleScene: !success,
  };
}

// Legacy scene readers emit `scope`-only links. Resolve their exact registered
// Blender endpoint through the owned gateway and verify the legacy scope inside
// that instance, without passing scope as a typed selection reference.
function inactiveBlenderTarget(link: BlenderObjectLink): DccDeepLinkResult {
  return { ok: false, dcc: 'blender', instanceId: link.instanceId, selected: [],
    detail: 'The Blender target is no longer current.' };
}

export async function activateLegacyBlenderScope(
  link: BlenderObjectLink, current: () => boolean = () => true,
): Promise<DccDeepLinkResult> {
  if (!isTauriRuntime() || !link.scope) {
    throw new Error('Legacy Blender scope routing requires DCC Buddy Desktop');
  }
  const instances = liveDccInstances(await discoverLiveDccs()).filter(row =>
    row.online && row.dccApp === 'blender' && row.id === link.instanceId);
  if (instances.length !== 1 || !await hasNativeBlenderTarget(instances[0])) {
    return {
      ok: false, dcc: 'blender', instanceId: link.instanceId, selected: [],
      detail: 'The Blender instance is not available on the owned gateway.', staleScene: false,
    };
  }
  const host = instances[0];
  const endpoint = host.endpointUrl;
  let validEndpoint = false;
  try {
    const parsed = new URL(endpoint);
    validEndpoint = parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    validEndpoint = false;
  }
  if (!validEndpoint) {
    return {
      ok: false, dcc: 'blender', instanceId: link.instanceId, selected: [],
      detail: 'The Blender instance has no valid registered MCP endpoint.', staleScene: false,
    };
  }
  const rpc = (url: string, method: string, params: Record<string, unknown>, timeoutMs = 6000) =>
    fetchJsonRpc(url, method, params, timeoutMs);
  let receipt: DccDeepLinkResult;
  let scriptTool = '';
  try {
    const tools = await blenderToolCatalog(endpoint, rpc);
    const script = tools.filter(tool =>
      ['execute_python', 'blender_scripting__execute_python'].includes(tool.name) &&
      Object.hasOwn(tool.inputSchema?.properties ?? {}, 'code'));
    if (script.length !== 1) throw new Error('No unique Blender script tool');
    if (!current()) return inactiveBlenderTarget(link);
    scriptTool = script[0].name;
    const reply = await rpc(endpoint, 'tools/call', {
      name: scriptTool,
      arguments: { code: blenderSelectionProgram(link.instanceId, link.target, link.scope) },
    });
    receipt = { ...blenderScriptSelection(reply, link.target), instanceId: link.instanceId };
  } catch {
    return {
      ok: false, dcc: 'blender', instanceId: link.instanceId, selected: [],
      detail: 'The legacy Blender selection tool is unavailable.', staleScene: false,
    };
  }
  if (!current()) return inactiveBlenderTarget(link);
  if (!receipt.ok || !link.frame) return receipt;
  try {
    const framing = await rpc(endpoint, 'tools/call', {
      name: scriptTool,
      arguments: { code: blenderFrameProgram(link) },
    });
    const status = blenderFrameStatus(framing, host, link.target);
    if (status === 'stale') {
      return { ok: false, dcc: 'blender', instanceId: link.instanceId, staleScene: true, selected: [],
        detail: 'The active Blender object changed before framing.' };
    }
    return { ...receipt, framed: status === 'framed' };
  } catch {
    return { ...receipt, framed: false };
  }
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

// A successful dispatch alone cannot confirm the active 3D View changed.
function verifiedBlenderFrame(reply: Record<string, unknown>, link: BlenderObjectLink): boolean {
  const { target, instanceId } = link;
  const payload = unwrapToolResult(reply);
  const context = record(payload.context);
  const proof = record(payload.postcondition);
  const actual = record(proof.actual);
  const location = actual.view_location;
  return matchesBlenderReceipt(reply, instanceId, 'blender_objects__frame_selected') &&
    payload.success === true && context.framed === true && context.object_name === target &&
    proof.method === 'viewport_readback' && proof.verified === true &&
    record(proof.expected).object_name === target && actual.object_name === target &&
    Array.isArray(location) && location.length === 3 && location.every(Number.isFinite) &&
    typeof actual.view_distance === 'number' && Number.isFinite(actual.view_distance) && actual.view_distance > 0;
}

export async function activateNativeBlenderObject(
  link: BlenderObjectLink, current: () => boolean = () => true,
): Promise<DccDeepLinkResult> {
  if (!isTauriRuntime()) {
    throw new Error('Native Blender routing requires DCC Buddy Desktop');
  }
  const expected = link.ref;
  if (!expected) {
    return activateLegacyBlenderScope(link, current);
  }
  try {
    const loaded = await loadDccSkill({
      dcc_type: 'blender',
      instance_id: link.instanceId,
      skill_name: 'blender-objects',
    });
    if (!current()) return inactiveBlenderTarget(link);
    if (loaded.success === false || loaded.isError === true) throw new Error('Object tools unavailable');
  } catch {
    return {
      ok: false, dcc: 'blender', instanceId: link.instanceId, selected: [],
      detail: 'The typed Blender object tools are unavailable.', staleScene: false,
    };
  }
  let selection: Record<string, unknown>;
  try {
    selection = await callDccTool({
      toolSlug: 'blender_objects__set_selection',
      dccType: 'blender',
      instanceId: link.instanceId,
      arguments: {
        object_names: [link.target],
        mode: 'replace',
        expected_selection_ref: expected,
      },
    });
  } catch {
    return {
      ok: false, dcc: 'blender', instanceId: link.instanceId, selected: [],
      detail: 'The typed Blender selection tool is unavailable.', staleScene: false,
    };
  }
  const receipt = selectionReceipt(selection, link.instanceId, link.target);
  if (!current()) return inactiveBlenderTarget(link);
  if (!receipt.ok || !link.frame) return receipt;
  try {
    const framing = await callDccTool({
      toolSlug: 'blender_objects__frame_selected',
      dccType: 'blender',
      instanceId: link.instanceId,
      arguments: {
        object_name: link.target,
        expected_selection_ref: expected,
      },
    });
    if (!current()) return inactiveBlenderTarget(link);
    return { ...receipt, framed: verifiedBlenderFrame(framing, link) };
  } catch {
    return { ...receipt, framed: false };
  }
}

function mergeBridgeEndpoints(
  primary: LiveDccEndpoint[],
  bridge: LiveDccEndpoint[],
): LiveDccEndpoint[] {
  if (!bridge.length) return primary;
  const seenIds = new Set(primary.map((ep) => ep.id));
  const seenEndpoints = new Set(primary.map(endpointIdentity).filter(Boolean));
  return [...primary, ...bridge.filter((ep) => {
    if (!ep.online || !ep.endpoint_url?.trim()) return false;
    if (seenIds.has(ep.id)) return false;
    const identity = endpointIdentity(ep);
    if (!identity || seenEndpoints.has(identity)) return false;
    seenIds.add(ep.id);
    seenEndpoints.add(identity);
    return true;
  })];
}

export async function discoverLiveDccs(
  options?: DiscoverLiveDccsOptions,
): Promise<LiveDccEndpoint[]> {
  const bound = linkedDcc();
  if (bound !== undefined) return bound ? readLinkedInstances(bound) : [];
  const customEndpoints = (options?.customEndpoints ?? []).filter(
    (ep) => ep && ep.enabled !== false && Boolean(ep.endpoint_url?.trim()),
  );

  // In packaged Tauri Desktop, use the native control-plane command first: it respects
  // the active gateway profile / DCC_MCP_REGISTRY_DIR, checks standard dcc-mcp-core
  // fallback registries with live liveness verification, and probes user-configured
  // custom loopback MCP endpoints. Only supplement it with the same managed origin.
  if (isTauriRuntime()) {
    try {
      const revision = cuemeshClient.getConnectionRevision();
      const origin = cuemeshClient.getStudioBridgeUrl();
      const native = await invoke<LiveDccEndpoint[]>('discover_live_dccs', {
        customEndpoints: customEndpoints.length > 0 ? customEndpoints : null,
      });
      if (Array.isArray(native)) {
        const bridge = await bridgeDccInventory();
        if (revision !== cuemeshClient.getConnectionRevision() || origin !== cuemeshClient.getStudioBridgeUrl()) return [];
        return mergeBridgeEndpoints(native, bridge);
      }
    } catch {
      // Never change profiles or consult another port after a native failure.
    }
    return [];
  }

  const bridge = await bridgeDccInventory();
  if (bridge.length > 0) return bridge;

  const gatewayOrigin = normalizeGatewayOrigin(options?.gatewayUrl);
  try {
    const listing = await fetchJsonWithDeadline(`${gatewayOrigin}/instances`);
    if (listing) {
      const gwData = listing as {
        instances?: Array<{
          instance_id?: string;
          dcc_type?: string;
          version?: string;
          host?: string;
          port?: number;
          pid?: number;
          host_pid?: number;
          parent_pid?: number;
          launch_id?: string;
          role?: string;
          display_name?: string;
          source?: string;
          scene?: string;
          mcp_url?: string;
          metadata?: Record<string, unknown>;
          stale?: boolean;
          diagnostics?: { probe_failure?: unknown };
        }>;
      };
      const valid = (gwData.instances ?? [])
        .filter((i) => i.dcc_type && i.port && !i.stale && !i.diagnostics?.probe_failure)
        .map((i) => {
          const host = i.host || '127.0.0.1';
          const port = Number(i.port);
          const app = String(i.dcc_type).toLowerCase();
          const hostPid = Number(i.host_pid ?? 0);
          const rawPid = Number(i.pid ?? 0);
          const parentPid = Number(i.parent_pid ?? i.metadata?.parent_pid ?? 0);
          const pid = rawPid || hostPid;
          const rawInstType = String(i.metadata?.dcc_mcp_instance_type ?? '').toLowerCase();
          const role = String(i.role ?? i.metadata?.dcc_mcp_role ?? '').trim() || undefined;
          const instance_type: LiveDccEndpoint['instance_type'] =
            rawInstType === 'standalone'
              ? 'standalone'
              : rawInstType === 'headless' || rawInstType === 'batch'
                ? 'headless'
                : rawInstType === 'worker' || rawInstType === 'farm'
                  ? 'worker'
                  : parentPid > 0 && !hostPid
                    ? 'standalone'
                    : 'gui';
          return {
            id: i.instance_id || `${app}-${port}`,
            name:
              i.display_name?.trim() ||
              `${app.charAt(0).toUpperCase() + app.slice(1)} ${i.version || ''}`.trim(),
            dcc_app: app,
            version: i.version || '',
            scene: i.scene || 'connected',
            protocol: `gateway · ${host}:${port}`,
            port,
            endpoint_url: i.mcp_url || `http://${host}:${port}/mcp`,
            transport: 'mcp' as const,
            online: true,
            instance_type,
            ...(pid > 0 ? { pid } : {}),
            ...(hostPid > 0 ? { host_pid: hostPid } : {}),
            ...(parentPid > 0 ? { parent_pid: parentPid } : {}),
            ...(i.launch_id ? { launch_id: i.launch_id } : {}),
            ...(role ? { role } : {}),
            ...(i.display_name ? { display_name: i.display_name } : {}),
            ...(i.source ? { source: i.source } : {}),
          };
        });
      const unique = dedupeExactLiveDccs(valid);
      if (unique.length > 0) return unique;
    }
  } catch {
    // Gateway unavailable in current browser session
  }

  return [];
}

/** Clears the embedded browser's cookies, cache and site data. alse = browser not open. */
export async function clearEmbeddedBrowserData(): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  return invoke<boolean>('clear_embedded_browser_data');
}

export async function openExternalUrl(url: string): Promise<void> {
  if (isTauriRuntime()) {
    return invoke<void>('open_external_url', { url });
  }
  const normalized = url.startsWith('http://') || url.startsWith('https://') ? url : `http://${url}`;
  window.open(normalized, '_blank', 'noopener,noreferrer');
}

export async function revealPathInExplorer(path: string): Promise<void> {
  if (isTauriRuntime()) {
    return invoke<void>('reveal_path_in_explorer', { path });
  }
  if (typeof navigator !== 'undefined' && navigator.clipboard) {
    await navigator.clipboard.writeText(path).catch(() => undefined);
  }
}

export async function openPathInOs(path: string): Promise<void> {
  if (isTauriRuntime()) {
    return invoke<void>('open_path_in_os', { path });
  }
  if (typeof navigator !== 'undefined' && navigator.clipboard) {
    await navigator.clipboard.writeText(path).catch(() => undefined);
  }
}

export async function openMainWindow(route?: string): Promise<void> {
  if (isTauriRuntime()) {
    return invoke<void>('open_main_window', { route: route ?? null });
  }
  window.location.href = '/';
}

export async function quitApp(): Promise<void> {
  if (isTauriRuntime()) {
    return invoke<void>('quit_app');
  }
  window.close();
}

export async function subscribeBuddyEvents(
  handler: (event: CompanionIpcEvent) => void,
): Promise<UnlistenFn> {
  let ch: BroadcastChannel | null = null;
  if (typeof BroadcastChannel !== 'undefined') {
    ch = new BroadcastChannel(BROWSER_CHANNEL);
    ch.onmessage = (ev) => {
      if (ev.data && typeof ev.data === 'object') {
        handler(ev.data as CompanionIpcEvent);
      }
    };
  }

  if (isTauriRuntime()) {
    const unlistenTauri = await listen<CompanionIpcEvent>('buddy-event', (ev) => {
      handler(ev.payload);
    });
    return () => {
      unlistenTauri();
      ch?.close();
    };
  }

  return () => {
    ch?.close();
  };
}

export async function subscribeMainRouteEvents(
  handler: (route: string) => void,
): Promise<UnlistenFn> {
  if (isTauriRuntime()) {
    return listen<string>('open-main-route', (ev) => {
      if (ev.payload) {
        handler(ev.payload);
      }
    });
  }
  return () => {};
}

export async function subscribeCloseRequestedEvents(
  handler: () => void,
): Promise<UnlistenFn> {
  if (isTauriRuntime()) {
    return listen('desktop://close-requested', () => {
      handler();
    });
  }
  return () => {};
}

export function windowMinimize(): void {
  if (isTauriRuntime()) {
    void getCurrentWindow().minimize();
  }
}

export function windowToggleMaximize(): void {
  if (isTauriRuntime()) {
    void getCurrentWindow().toggleMaximize();
  }
}

export async function windowIsMaximized(): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  try {
    return await getCurrentWindow().isMaximized();
  } catch {
    return false;
  }
}

export async function subscribeWindowMaximized(
  handler: (maximized: boolean) => void,
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    handler(false);
    return () => {};
  }
  const win = getCurrentWindow();
  let disposed = false;
  let latestRequestId = 0;
  const sync = async () => {
    const requestId = ++latestRequestId;
    try {
      const next = await win.isMaximized();
      if (!disposed && requestId === latestRequestId) {
        if (typeof document !== 'undefined') {
          document.documentElement.dataset.maximized = next ? 'true' : 'false';
        }
        handler(next);
      }
    } catch {
      // Ignore transient query errors during window teardown
    }
  };
  void sync();
  const unlistenResized = await win.onResized(() => {
    void sync();
  });
  const onDomResize = () => {
    void sync();
  };
  if (typeof window !== 'undefined') {
    window.addEventListener('resize', onDomResize);
  }
  return () => {
    disposed = true;
    unlistenResized();
    if (typeof window !== 'undefined') {
      window.removeEventListener('resize', onDomResize);
    }
  };
}

export function windowClose(): void {
  if (isTauriRuntime()) {
    void getCurrentWindow().close();
  }
}

export function windowHide(): void {
  if (isTauriRuntime()) {
    void invoke('hide_main_window');
  }
}

export function windowStartDragging(): void {
  if (isTauriRuntime()) {
    void getCurrentWindow().startDragging();
  }
}

export function windowSetAlwaysOnTop(alwaysOnTop: boolean): void {
  if (isTauriRuntime()) {
    void getCurrentWindow().setAlwaysOnTop(alwaysOnTop);
  }
}

export interface LanAdapterCandidate {
  ip: string;
  adapterName: string;
  kind: 'lan' | 'tailscale' | 'corporate' | string;
  recommended: boolean;
}

export interface LanDiagnosticsReport {
  candidates: LanAdapterCandidate[];
  filteredOut: string[];
  activeNetworkProfile?: string | null;
  firewallRulePresent?: boolean | null;
  currentExePath?: string | null;
  firewallFixCommand?: string | null;
  corporateVlanWarning: boolean;
}

export async function diagnoseLanAccess(): Promise<LanDiagnosticsReport | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  try {
    return await invoke<LanDiagnosticsReport>('diagnose_lan_access');
  } catch {
    return null;
  }
}
