import { invoke } from '@tauri-apps/api/core';
import {
  resolveCueMeshOrigin,
  resolveLocalStudioBridgeOrigin,
} from '../platform/platformAdapter';
import { cuemeshClient } from './cuemeshClient';
import { loopbackAwareFetch as fetch } from './tauriLoopbackFetch';
import type {
  BeginWecomScanResponse,
  DccMcpBindingPolicy,
  DccMcpBindingSnapshot,
  EcosystemComponentsSnapshot,
  ListWecomInstallationsPayload,
  RegisterWecomByoPayload,
  WecomInstallation,
  WecomScanStatusResponse,
} from '../types/ecosystem';
import { isTauriRuntime } from './workbenchCommands';

function resolveCandidateBases(): string[] {
  const active = cuemeshClient.getBaseUrl();
  const primary = resolveCueMeshOrigin();
  const bridge = resolveLocalStudioBridgeOrigin();
  const out: string[] = [];
  for (const cand of [active, primary, bridge]) {
    if (cand && !out.includes(cand)) out.push(cand);
  }
  return out;
}

async function fetchJsonWithBridgeFallback<T>(
  path: string,
  init?: RequestInit,
): Promise<T> {
  const bases = resolveCandidateBases();
  let lastError: Error | null = null;
  for (const base of bases) {
    try {
      const resp = await fetch(`${base}${path}`, {
        ...init,
        credentials: 'include',
        headers: {
          Accept: 'application/json',
          ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
          ...(init?.headers ?? {}),
        },
      });
      if (resp.ok) {
        return (await resp.json()) as T;
      }
      const errBody = (await resp.json().catch(() => ({}))) as { error?: string; message?: string };
      lastError = new Error(errBody.error || errBody.message || `HTTP ${resp.status}`);
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
    }
  }
  throw lastError || new Error(`Failed request: ${path}`);
}

// ============================================================================
// 1. Enterprise WeChat (WeCom) Scan-Code & BYO / Existing Bot Integration API
// ============================================================================

export async function listWecomInstallations(
  agentId = 'voxy-lead',
): Promise<ListWecomInstallationsPayload> {
  return fetchJsonWithBridgeFallback<ListWecomInstallationsPayload>(
    `/api/v1/personal/${encodeURIComponent(agentId)}/wecom/installations`,
  );
}

export async function beginWecomScanInstall(
  agentId = 'voxy-lead',
  options?: { source_id?: string; bot_name?: string },
): Promise<BeginWecomScanResponse> {
  return fetchJsonWithBridgeFallback<BeginWecomScanResponse>(
    `/api/v1/personal/${encodeURIComponent(agentId)}/wecom/install/begin`,
    {
      method: 'POST',
      body: JSON.stringify(options ?? {}),
    },
  );
}

export async function pollWecomScanStatus(
  agentId: string,
  sessionId: string,
): Promise<WecomScanStatusResponse> {
  return fetchJsonWithBridgeFallback<WecomScanStatusResponse>(
    `/api/v1/personal/${encodeURIComponent(agentId)}/wecom/install/${encodeURIComponent(sessionId)}`,
  );
}

export async function confirmWecomScanSession(
  agentId: string,
  sessionId: string,
  payload?: { bot_id?: string; bot_name?: string },
): Promise<{ ok: boolean; installation: WecomInstallation }> {
  return fetchJsonWithBridgeFallback<{ ok: boolean; installation: WecomInstallation }>(
    `/api/v1/personal/${encodeURIComponent(agentId)}/wecom/install/${encodeURIComponent(sessionId)}/confirm`,
    {
      method: 'POST',
      body: JSON.stringify(payload ?? {}),
    },
  );
}

export async function registerWecomByo(
  agentId: string,
  payload: RegisterWecomByoPayload,
): Promise<{ ok: boolean; installation: WecomInstallation }> {
  return fetchJsonWithBridgeFallback<{ ok: boolean; installation: WecomInstallation }>(
    `/api/v1/personal/${encodeURIComponent(agentId)}/wecom/byo`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
  );
}

export async function removeWecomInstallation(
  agentId: string,
  installId: string,
): Promise<{ ok: boolean; installations: WecomInstallation[] }> {
  return fetchJsonWithBridgeFallback<{ ok: boolean; installations: WecomInstallation[] }>(
    `/api/v1/personal/${encodeURIComponent(agentId)}/wecom/installations/${encodeURIComponent(installId)}`,
    { method: 'DELETE' },
  );
}

// ============================================================================
// 2. Ecosystem Stack Versions & Background Auto-Updater API
// ============================================================================

interface TauriComponentVersionStatus {
  id: string;
  label: string;
  version?: string | null;
  path?: string | null;
  status: string;
  managed_by: string;
  update_supported: boolean;
}

export async function fetchEcosystemComponents(): Promise<EcosystemComponentsSnapshot> {
  const snapshot = await fetchJsonWithBridgeFallback<EcosystemComponentsSnapshot>(
    '/api/v1/ecosystem/components',
  );

  // Enrich with in-process Tauri native sidecar versions when running inside Tauri Desktop
  if (isTauriRuntime()) {
    try {
      const nativeVersions = await invoke<TauriComponentVersionStatus[]>('get_component_versions');
      const byId = new Map(nativeVersions.map((item) => [item.id, item]));
      snapshot.components = snapshot.components.map((comp) => {
        const isBuddy = comp.id === 'agent-buddy' || comp.id === 'dcc-buddy';
        const mappedKey =
          comp.id === 'dcc-mcp-desktop'
            ? 'desktop'
            : isBuddy
              ? 'agent-buddy-daemon'
              : comp.id === 'dcc-mcp'
                ? 'cli'
                : comp.id;
        const nativeHit =
          byId.get(mappedKey) ?? (isBuddy ? byId.get('dcc-buddy-daemon') : undefined);
        if (!nativeHit) return comp;
        return {
          ...comp,
          ...(isBuddy
            ? {
                id: 'agent-buddy',
                name: 'Agent Buddy Daemon',
                repo: 'dcc-mcp/agent-buddy',
              }
            : {}),
          installed_version: nativeHit.version || comp.installed_version,
          installed_path: nativeHit.path || comp.installed_path,
          managed_by: nativeHit.managed_by || comp.managed_by,
          status: nativeHit.version && comp.status === 'not_installed' ? 'up_to_date' : comp.status,
        };
      });
    } catch {
      // Fall back to CueMesh / Bridge probed versions
    }
  }
  return snapshot;
}

export async function updateEcosystemPolicy(patch: {
  auto_upgrade_enabled?: boolean;
  channel?: string;
  check_interval_minutes?: number;
  component_id?: string;
  component_auto_upgrade?: boolean;
}): Promise<EcosystemComponentsSnapshot> {
  return fetchJsonWithBridgeFallback<EcosystemComponentsSnapshot>(
    '/api/v1/ecosystem/update-policy',
    {
      method: 'PUT',
      body: JSON.stringify(patch),
    },
  );
}

export async function checkEcosystemUpdatesNow(): Promise<EcosystemComponentsSnapshot> {
  return fetchJsonWithBridgeFallback<EcosystemComponentsSnapshot>(
    '/api/v1/ecosystem/check-updates',
    { method: 'POST' },
  );
}

export async function upgradeEcosystemComponent(
  componentId: string,
): Promise<EcosystemComponentsSnapshot & { message?: string }> {
  if (isTauriRuntime() && componentId === 'dcc-cua') {
    await invoke('update_dcc_cua').catch(() => undefined);
  }
  return fetchJsonWithBridgeFallback<EcosystemComponentsSnapshot & { message?: string }>(
    '/api/v1/ecosystem/upgrade',
    {
      method: 'POST',
      body: JSON.stringify({ component_id: componentId }),
    },
  );
}

// ============================================================================
// 3. Flexible DCC-MCP Default Binding & User Config Coexistence API
// ============================================================================

export async function fetchDccMcpBindingSnapshot(): Promise<DccMcpBindingSnapshot> {
  return fetchJsonWithBridgeFallback<DccMcpBindingSnapshot>('/api/v1/ecosystem/dcc-mcp-binding');
}

export async function saveDccMcpBindingPolicy(
  policy: DccMcpBindingPolicy,
): Promise<DccMcpBindingSnapshot> {
  return fetchJsonWithBridgeFallback<DccMcpBindingSnapshot>('/api/v1/ecosystem/dcc-mcp-binding', {
    method: 'PUT',
    body: JSON.stringify(policy),
  });
}
