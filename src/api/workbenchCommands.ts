import { invoke } from '@tauri-apps/api/core';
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
  resolveCueMeshOrigin,
  resolveLocalStudioBridgeOrigin,
} from '../platform/platformAdapter';
import { cuemeshClient } from './cuemeshClient';
import type { MarketplaceSource } from '../types/marketplace';
import type {
  BuddyIdentitySnapshot,
  BuddyIdentitySyncReport,
  MemoryIdentityVerification,
  UpdateBuddyIdentityRequest,
} from '../utils/buddyIdentity';
import type {
  SidebarBrowserHandoffState,
  SidebarBrowserOriginApproval,
  SidebarBrowserRuntimeSnapshot,
} from '../utils/sidebarBrowserContext';
import type {
  BotChannelBinding,
  BuddyIpcEvent,
  CaptureGateAck,
  EcosystemStatus,
  FeedDispatchReport,
  FeedPreferences,
  FeedResponse,
  HydratedSkill,
  LiveDccEndpoint,
  SkillStub,
} from '../types/workbench';

const BROWSER_CHANNEL = 'dcc-buddy-browser-bus';
const IDENTITY_CHANNEL = 'dcc-buddy-identity-bus';
export const LIVE_BRIDGE_HTTP = 'http://127.0.0.1:17475';

export async function invokeNativeGetBuddyIdentity(): Promise<BuddyIdentitySnapshot | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await invoke<BuddyIdentitySnapshot>('get_buddy_identity');
  } catch {
    return null;
  }
}

export async function invokeNativeUpdateBuddyIdentity(
  request: UpdateBuddyIdentityRequest,
): Promise<BuddyIdentitySyncReport | null> {
  if (!isTauriRuntime()) return null;
  return invoke<BuddyIdentitySyncReport>('update_buddy_identity', { request });
}

export async function invokeNativeVerifyBuddyIdentityMemory(): Promise<MemoryIdentityVerification | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await invoke<MemoryIdentityVerification>('verify_buddy_identity_memory');
  } catch {
    return null;
  }
}

export function broadcastBuddyIdentityToWebWindows(report: BuddyIdentitySyncReport): void {
  if (typeof BroadcastChannel !== 'undefined') {
    try {
      const ch = new BroadcastChannel(IDENTITY_CHANNEL);
      ch.postMessage(report);
      ch.close();
    } catch {
      // Ignore unsupported browser environments
    }
  }
}

export async function subscribeBuddyIdentityChanged(
  handler: (report: BuddyIdentitySyncReport) => void,
): Promise<UnlistenFn> {
  let ch: BroadcastChannel | null = null;
  if (typeof BroadcastChannel !== 'undefined') {
    ch = new BroadcastChannel(IDENTITY_CHANNEL);
    ch.onmessage = (ev) => {
      if (ev.data && typeof ev.data === 'object') {
        handler(ev.data as BuddyIdentitySyncReport);
      }
    };
  }
  if (isTauriRuntime()) {
    const unlistenTauri = await listen<BuddyIdentitySyncReport>(
      'buddy-identity://changed',
      (ev) => {
        if (ev.payload) {
          handler(ev.payload);
        }
      },
    );
    return () => {
      unlistenTauri();
      ch?.close();
    };
  }
  return () => {
    ch?.close();
  };
}

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

let browserPetVisible = false;

function broadcastBrowserEvent(payload: BuddyIpcEvent): void {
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
      name: 'Agent Buddy',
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
  try {
    const resp = await fetch(`${LIVE_BRIDGE_HTTP}/api/local/cli-agents`, {
      headers: { Accept: 'application/json' },
    });
    if (resp.ok) {
      const data = (await resp.json()) as { agents?: DetectedAgent[] };
      if (Array.isArray(data.agents)) {
        return data.agents;
      }
    }
  } catch {
    // Fall through to native Tauri scan when bridge is unreachable
  }
  if (isTauriRuntime()) {
    return invoke<DetectedAgent[]>('scan_local_agents');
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

export async function emitBuddyEvent(payload: BuddyIpcEvent): Promise<boolean> {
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

export interface SidebarBrowserUiEvent {
  kind: string;
  tab_id?: string;
  url?: string;
  title?: string;
  origin?: string;
  phase?: string;
  controlled_by?: string;
  handoff?: SidebarBrowserHandoffState;
  approval?: SidebarBrowserOriginApproval;
  background?: boolean;
}

export async function syncEmbeddedBrowser(params: {
  url: string;
  x: number;
  y: number;
  width: number;
  height: number;
  visible: boolean;
  tabId?: string;
  title?: string;
  theme?: 'dark' | 'light';
}): Promise<void> {
  if (isTauriRuntime()) {
    await invoke<void>('sync_embedded_browser', {
      url: params.url,
      x: params.x,
      y: params.y,
      width: params.width,
      height: params.height,
      visible: params.visible,
      tabId: params.tabId ?? null,
      title: params.title ?? null,
      theme: params.theme ?? null,
    });
  }
}

export async function setEmbeddedBrowserTheme(theme: 'dark' | 'light'): Promise<void> {
  if (isTauriRuntime()) {
    try {
      await invoke<string>('set_embedded_browser_theme', { theme });
    } catch {
      // Best-effort native theme sync
    }
  }
}

export async function embeddedBrowserAction(
  action: 'back' | 'forward' | 'reload' | 'hide',
  tabId?: string,
): Promise<void> {
  if (isTauriRuntime()) {
    await invoke<void>('embedded_browser_action', {
      action,
      tabId: tabId ?? null,
    });
  }
}

export async function closeEmbeddedBrowserTab(tabId: string): Promise<boolean> {
  if (isTauriRuntime()) {
    return invoke<boolean>('close_embedded_browser_tab', { tabId });
  }
  return false;
}

export async function getSidebarBrowserState(): Promise<SidebarBrowserRuntimeSnapshot | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await invoke<SidebarBrowserRuntimeSnapshot>('get_sidebar_browser_state');
  } catch {
    return null;
  }
}

export async function authorizeSidebarBrowserOrigin(
  origin: string,
  allowed: boolean,
): Promise<SidebarBrowserRuntimeSnapshot | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await invoke<SidebarBrowserRuntimeSnapshot>('authorize_sidebar_browser_origin', {
      origin,
      allowed,
    });
  } catch {
    return null;
  }
}

export async function sidebarBrowserTakeover(
  tabId: string | undefined,
  action: 'takeover' | 'resume',
): Promise<SidebarBrowserRuntimeSnapshot | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await invoke<SidebarBrowserRuntimeSnapshot>('sidebar_browser_takeover', {
      tabId: tabId ?? null,
      action,
    });
  } catch {
    return null;
  }
}

export async function releaseSidebarBrowserTurn(ownerId?: string): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke<void>('release_sidebar_browser_turn', { ownerId: ownerId ?? null });
  } catch {
    // Best-effort turn release
  }
}

export async function subscribeSidebarBrowserEvents(
  handler: (event: SidebarBrowserUiEvent) => void,
): Promise<UnlistenFn> {
  if (isTauriRuntime()) {
    return listen<SidebarBrowserUiEvent>('sidebar-browser://event', (ev) => {
      if (ev.payload && typeof ev.payload === 'object') {
        handler(ev.payload);
      }
    });
  }
  return () => {};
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
    webviewProfileDir: bridgeData.webviewProfileDir || '~/.dcc-buddy/browser-profile',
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

export async function discoverLiveDccs(): Promise<LiveDccEndpoint[]> {
  try {
    const resp = await fetch(`${LIVE_BRIDGE_HTTP}/api/live/dccs`, {
      headers: { Accept: 'application/json' },
    });
    if (resp.ok) {
      const list = (await resp.json()) as LiveDccEndpoint[];
      if (Array.isArray(list) && list.length > 0) {
        return list;
      }
    }
  } catch {
    // Fall through to direct DCC-MCP Gateway (:9765) discovery so online DCCs never falsely show offline!
  }

  try {
    const gwResp = await fetch('http://127.0.0.1:9765/instances', {
      headers: { Accept: 'application/json' },
    });
    if (gwResp.ok) {
      const gwData = (await gwResp.json()) as {
        instances?: Array<{
          instance_id?: string;
          dcc_type?: string;
          version?: string;
          host?: string;
          port?: number;
          scene?: string;
          mcp_url?: string;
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
          return {
            id: i.instance_id || `${app}-${port}`,
            name: `${app.charAt(0).toUpperCase() + app.slice(1)} ${i.version || ''}`.trim(),
            dcc_app: app,
            version: i.version || '',
            scene: i.scene || 'connected',
            protocol: `gateway · ${host}:${port}`,
            port,
            endpoint_url: i.mcp_url || `http://${host}:${port}/mcp`,
            transport: 'mcp' as const,
            online: true,
          };
        });
      if (valid.length > 0) return valid;
    }
  } catch {
    // Fall through to native Tauri loopback TCP probe
  }

  if (isTauriRuntime()) {
    return invoke<LiveDccEndpoint[]>('discover_live_dccs');
  }
  return [];
}

export async function openExternalUrl(url: string): Promise<void> {
  if (isTauriRuntime()) {
    return invoke<void>('open_external_url', { url });
  }
  const normalized = url.startsWith('http://') || url.startsWith('https://') ? url : `http://${url}`;
  window.open(normalized, '_blank', 'noopener,noreferrer');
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
  handler: (event: BuddyIpcEvent) => void,
): Promise<UnlistenFn> {
  let ch: BroadcastChannel | null = null;
  if (typeof BroadcastChannel !== 'undefined') {
    ch = new BroadcastChannel(BROWSER_CHANNEL);
    ch.onmessage = (ev) => {
      if (ev.data && typeof ev.data === 'object') {
        handler(ev.data as BuddyIpcEvent);
      }
    };
  }

  if (isTauriRuntime()) {
    const unlistenTauri = await listen<BuddyIpcEvent>('buddy-event', (ev) => {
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
    void getCurrentWindow().hide();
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
