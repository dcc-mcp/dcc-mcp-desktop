import { Channel, invoke } from '@tauri-apps/api/core';
import { version as desktopVersion } from '../../package.json';
import {
  resolveCueMeshOrigin,
  resolveLocalStudioBridgeOrigin,
} from '../platform/platformAdapter';
import { cuemeshClient } from './cuemeshClient';
import { loopbackAwareFetch as fetch } from './tauriLoopbackFetch';
import type {
  ComponentUpgradeReport,
  EcosystemComponentCheck,
  ComponentVersionStatus,
  EcosystemUpdateCheckReport,
} from './tauriCommands';
import type {
  BeginWechatScanResponse,
  BeginWecomScanResponse,
  DccMcpBindingPolicy,
  DccMcpBindingSnapshot,
  EcosystemComponentCard,
  EcosystemComponentsSnapshot,
  EcosystemHotUpdateTier,
  EcosystemUpdatePolicy,
  EcosystemUpgradeResult,
  GitHubAppManifestPrepareResponse,
  GitHubDeviceFlowBeginResponse,
  GitHubDeviceFlowPollResponse,
  GitHubStatusResponse,
  GitHubWatchDeltaResponse,
  ListWechatInstallationsPayload,
  ListWecomInstallationsPayload,
  RegisterWecomByoPayload,
  UpdateGitHubConfigPayload,
  WechatInstallation,
  WechatScanStatusResponse,
  WecomInstallation,
  WecomProbeResult,
  WecomScanStatusResponse,
} from '../types/ecosystem';
import type { LivePrStatusResponse } from '../types/assay';
import {
  isTauriRuntime,
  listMarketplaceSources,
  listProgressiveSkills,
  syncMarketplaceSource,
} from './workbenchCommands';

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
): Promise<{ ok: boolean; installation: WecomInstallation; probe?: WecomProbeResult | null }> {
  return fetchJsonWithBridgeFallback<{
    ok: boolean;
    installation: WecomInstallation;
    probe?: WecomProbeResult | null;
  }>(
    `/api/v1/personal/${encodeURIComponent(agentId)}/wecom/byo`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
  );
}

export async function probeWecomCredentials(
  agentId: string,
  bot_id: string,
  secret: string,
): Promise<WecomProbeResult> {
  return fetchJsonWithBridgeFallback<WecomProbeResult>(
    `/api/v1/personal/${encodeURIComponent(agentId)}/wecom/probe`,
    {
      method: 'POST',
      body: JSON.stringify({ bot_id, secret }),
    },
  );
}

export async function reconnectWecomInstallation(
  agentId: string,
  installId: string,
): Promise<{ ok: boolean; installation: WecomInstallation }> {
  return fetchJsonWithBridgeFallback<{ ok: boolean; installation: WecomInstallation }>(
    `/api/v1/personal/${encodeURIComponent(agentId)}/wecom/installations/${encodeURIComponent(installId)}/reconnect`,
    { method: 'POST' },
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
// 1b. Personal WeChat (Tencent iLink) Native Rust QR Pairing & Bridge API
// ============================================================================

export async function listWechatInstallations(
  agentId = 'voxy-lead',
): Promise<ListWechatInstallationsPayload> {
  return fetchJsonWithBridgeFallback<ListWechatInstallationsPayload>(
    `/api/v1/personal/${encodeURIComponent(agentId)}/wechat/installations`,
  );
}

export async function beginWechatScanInstall(
  agentId = 'voxy-lead',
  options?: { bot_name?: string },
): Promise<BeginWechatScanResponse> {
  return fetchJsonWithBridgeFallback<BeginWechatScanResponse>(
    `/api/v1/personal/${encodeURIComponent(agentId)}/wechat/install/begin`,
    {
      method: 'POST',
      body: JSON.stringify(options ?? {}),
    },
  );
}

export async function pollWechatScanStatus(
  agentId: string,
  sessionId: string,
): Promise<WechatScanStatusResponse> {
  return fetchJsonWithBridgeFallback<WechatScanStatusResponse>(
    `/api/v1/personal/${encodeURIComponent(agentId)}/wechat/install/${encodeURIComponent(sessionId)}`,
  );
}

export async function verifyWechatScanPin(
  agentId: string,
  sessionId: string,
  verify_code: string,
): Promise<WechatScanStatusResponse> {
  return fetchJsonWithBridgeFallback<WechatScanStatusResponse>(
    `/api/v1/personal/${encodeURIComponent(agentId)}/wechat/install/${encodeURIComponent(sessionId)}/verify`,
    {
      method: 'POST',
      body: JSON.stringify({ verify_code }),
    },
  );
}

export async function reconnectWechatInstallation(
  agentId: string,
  installId: string,
): Promise<{ ok: boolean; installation: WechatInstallation }> {
  return fetchJsonWithBridgeFallback<{ ok: boolean; installation: WechatInstallation }>(
    `/api/v1/personal/${encodeURIComponent(agentId)}/wechat/installations/${encodeURIComponent(installId)}/reconnect`,
    { method: 'POST' },
  );
}

export async function removeWechatInstallation(
  agentId: string,
  installId: string,
): Promise<{ ok: boolean; installations: WechatInstallation[] }> {
  return fetchJsonWithBridgeFallback<{ ok: boolean; installations: WechatInstallation[] }>(
    `/api/v1/personal/${encodeURIComponent(agentId)}/wechat/installations/${encodeURIComponent(installId)}`,
    { method: 'DELETE' },
  );
}

// ============================================================================
// 1c. Unified CueMesh GitHub Integration (App Manifest / Device Flow / PAT / PRs)
// ============================================================================

export async function getGitHubStatus(
  agentId = 'voxy-lead',
  refresh = false,
): Promise<GitHubStatusResponse> {
  const qs = refresh ? '?refresh=true' : '';
  return fetchJsonWithBridgeFallback<GitHubStatusResponse>(
    `/api/v1/personal/${encodeURIComponent(agentId)}/github/status${qs}`,
  );
}

export async function updateGitHubConfig(
  agentId = 'voxy-lead',
  payload: UpdateGitHubConfigPayload,
): Promise<GitHubStatusResponse> {
  return fetchJsonWithBridgeFallback<GitHubStatusResponse>(
    `/api/v1/personal/${encodeURIComponent(agentId)}/github/config`,
    {
      method: 'PUT',
      body: JSON.stringify(payload),
    },
  );
}

export async function disconnectGitHubToken(
  agentId = 'voxy-lead',
): Promise<{ ok: boolean }> {
  return fetchJsonWithBridgeFallback<{ ok: boolean }>(
    `/api/v1/personal/${encodeURIComponent(agentId)}/github/token`,
    { method: 'DELETE' },
  );
}

export async function beginGitHubDeviceFlow(
  agentId = 'voxy-lead',
  payload?: { client_id?: string; scope?: string },
): Promise<GitHubDeviceFlowBeginResponse> {
  return fetchJsonWithBridgeFallback<GitHubDeviceFlowBeginResponse>(
    `/api/v1/personal/${encodeURIComponent(agentId)}/github/device/begin`,
    {
      method: 'POST',
      body: JSON.stringify(payload ?? {}),
    },
  );
}

export async function pollGitHubDeviceFlow(
  agentId: string,
  sessionId: string,
): Promise<GitHubDeviceFlowPollResponse> {
  return fetchJsonWithBridgeFallback<GitHubDeviceFlowPollResponse>(
    `/api/v1/personal/${encodeURIComponent(agentId)}/github/device/${encodeURIComponent(sessionId)}`,
  );
}

export async function prepareGitHubAppManifest(
  agentId = 'voxy-lead',
  payload?: { app_name?: string; org?: string; cuemesh_origin?: string },
): Promise<GitHubAppManifestPrepareResponse> {
  return fetchJsonWithBridgeFallback<GitHubAppManifestPrepareResponse>(
    `/api/v1/personal/${encodeURIComponent(agentId)}/github/app-manifest/prepare`,
    {
      method: 'POST',
      body: JSON.stringify({
        ...(payload ?? {}),
        cuemesh_origin: payload?.cuemesh_origin || cuemeshClient.getBaseUrl() || resolveCueMeshOrigin(),
      }),
    },
  );
}

export async function fetchCueMeshGitHubPrs(
  agentId = 'voxy-lead',
  options?: { force?: boolean; orgs?: string[] },
): Promise<
  LivePrStatusResponse & {
    connected?: boolean;
    auth_source?: string;
    auth_error?: string;
    login?: string | null;
    pr_scope?: string;
    gh_cli_installed?: boolean;
    client_id_configured?: boolean;
    pat_create_url?: string;
  }
> {
  const params = new URLSearchParams();
  if (options?.force) params.set('force', 'true');
  if (options?.orgs && options.orgs.length > 0) params.set('orgs', options.orgs.join(','));
  const qs = params.toString();
  return fetchJsonWithBridgeFallback(
    `/api/v1/personal/${encodeURIComponent(agentId)}/github/prs${qs ? `?${qs}` : ''}`,
  );
}

export async function submitGitHubPrReview(
  agentId = 'voxy-lead',
  payload: { repo: string; number: number; event: 'COMMENT' | 'APPROVE' | 'REQUEST_CHANGES'; body: string },
): Promise<{ ok: boolean }> {
  return fetchJsonWithBridgeFallback<{ ok: boolean }>(
    `/api/v1/personal/${encodeURIComponent(agentId)}/github/prs/review`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
  );
}

export async function mergeGitHubPr(
  agentId = 'voxy-lead',
  payload: { repo: string; number: number; merge_method: 'squash' | 'merge' | 'rebase'; commit_title?: string },
): Promise<{ ok: boolean }> {
  return fetchJsonWithBridgeFallback<{ ok: boolean }>(
    `/api/v1/personal/${encodeURIComponent(agentId)}/github/prs/merge`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
  );
}

export async function checkGitHubWatchDeltas(
  agentId = 'voxy-lead',
): Promise<GitHubWatchDeltaResponse> {
  return fetchJsonWithBridgeFallback<GitHubWatchDeltaResponse>(
    `/api/v1/personal/${encodeURIComponent(agentId)}/github/watch/check`,
    { method: 'POST' },
  );
}

// ============================================================================
// 2. Ecosystem Stack Versions & Background Auto-Updater API
// ============================================================================

const SEMVER_TOKEN_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

export function normalizeSemver(raw?: string | null): string | null {
  if (!raw) return null;
  for (const line of raw.split(/\r?\n/)) {
    for (const token of line.trim().split(/\s+/)) {
      const cleaned = token.replace(/^[([,;:]+|[)\],;:]+$/g, '');
      const match = SEMVER_TOKEN_RE.exec(cleaned);
      if (match) {
        return `${match[1]}.${match[2]}.${match[3]}${match[4] ? `-${match[4]}` : ''}`;
      }
    }
  }
  return null;
}

function parseSemverParts(version?: string | null): {
  major: number;
  minor: number;
  patch: number;
  pre: Array<number | string>;
} | null {
  const clean = normalizeSemver(version);
  if (!clean) return null;
  const match = SEMVER_TOKEN_RE.exec(clean);
  if (!match) return null;
  const pre = match[4]
    ? match[4].split('.').map((part) => (/^\d+$/.test(part) ? Number(part) : part))
    : [];
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    pre,
  };
}

export function isNewerSemver(installed?: string | null, latest?: string | null): boolean {
  const a = parseSemverParts(installed);
  const b = parseSemverParts(latest);
  if (!a || !b) return false;
  if (b.major !== a.major) return b.major > a.major;
  if (b.minor !== a.minor) return b.minor > a.minor;
  if (b.patch !== a.patch) return b.patch > a.patch;
  if (a.pre.length === 0 && b.pre.length === 0) return false;
  if (a.pre.length === 0) return false;
  if (b.pre.length === 0) return true;
  const len = Math.max(a.pre.length, b.pre.length);
  for (let i = 0; i < len; i += 1) {
    const ai = a.pre[i];
    const bi = b.pre[i];
    if (ai === undefined) return true;
    if (bi === undefined) return false;
    if (ai === bi) continue;
    if (typeof ai === 'number' && typeof bi === 'number') return bi > ai;
    if (typeof ai === 'number') return true;
    if (typeof bi === 'number') return false;
    return bi > ai;
  }
  return false;
}

export function normalizeEcosystemComponentId(id: string): string {
  switch (id.trim().toLowerCase()) {
    case 'dcc-buddy':
    case 'agent-buddy':
    case 'agent-buddy-daemon':
    case 'dcc-buddy-daemon':
      return 'agent-buddy';
    case 'cli':
    case 'dccmcp':
    case 'dcc-mcp':
    case 'dcc-mcp-cli':
      return 'dcc-mcp';
    case 'dcc-cua':
    case 'cua':
      return 'dcc-cua';
    case 'cuemesh':
      return 'cuemesh';
    case 'stagecut':
    case 'stagecut-skills':
    case 'skills':
    case 'dcc-mcp-skills':
      return 'stagecut-skills';
    case 'desktop':
    case 'dcc-mcp-desktop':
      return 'dcc-mcp-desktop';
    default:
      return id.trim();
  }
}

export function resolveHotUpdateTier(componentId: string): EcosystemHotUpdateTier {
  const canonical = normalizeEcosystemComponentId(componentId);
  if (canonical === 'stagecut-skills') return 'zero_restart_skill';
  if (canonical === 'dcc-mcp-desktop') return 'desktop_client';
  return 'atomic_sidecar';
}

interface CanonicalComponentMeta {
  id: string;
  name: string;
  role_desc: string;
  repo: string;
  upgrade_method: string;
  nativeKey: string;
  hot_update_tier: EcosystemHotUpdateTier;
}

const CANONICAL_COMPONENTS: CanonicalComponentMeta[] = [
  {
    id: 'dcc-mcp',
    name: 'DCC-MCP CLI',
    role_desc: 'Unified MCP gateway CLI and component manager across 40+ creative DCC hosts',
    repo: 'dcc-mcp/dcc-mcp-cli',
    upgrade_method: 'dccmcp update apply / verified GitHub release',
    nativeKey: 'cli',
    hot_update_tier: 'atomic_sidecar',
  },
  {
    id: 'dcc-cua',
    name: 'DCC-CUA',
    role_desc: 'Exact-window DCC, browser, and non-intrusive desktop UI automation runtime',
    repo: 'dcc-mcp/dcc-cua',
    upgrade_method: 'dccmcp components ensure dcc-cua / verified release swap',
    nativeKey: 'dcc-cua',
    hot_update_tier: 'atomic_sidecar',
  },
  {
    id: 'agent-buddy',
    name: 'Agent Buddy',
    role_desc: 'Cross-host companion overlay daemon and viewport IPC service',
    repo: 'dcc-mcp/agent-buddy',
    upgrade_method: 'verified agent-buddy release swap + live restart',
    nativeKey: 'agent-buddy-daemon',
    hot_update_tier: 'atomic_sidecar',
  },
  {
    id: 'cuemesh',
    name: 'CueMesh Kernel',
    role_desc: 'Personal Agent multi-lane scheduler, memory, and federated relay kernel',
    repo: 'dcc-mcp/cuemesh',
    upgrade_method: 'verified CueMesh release archive + SHA-256 atomic swap',
    nativeKey: 'cuemesh',
    hot_update_tier: 'atomic_sidecar',
  },
  {
    id: 'stagecut-skills',
    name: 'StageCut & Skills Pack',
    role_desc: 'Zero-restart StageCut demo renderer, showcase skills, and DCC-MCP skill bundles',
    repo: 'dcc-mcp/stagecut',
    upgrade_method: 'zero-restart skills registry sync & StageCut hot-reload',
    nativeKey: 'stagecut',
    hot_update_tier: 'zero_restart_skill',
  },
  {
    id: 'dcc-mcp-desktop',
    name: 'DCC Buddy',
    role_desc: 'Tauri v2 desktop control plane, bundled @auroraview/agent-ui, and DCC sidebar',
    repo: 'dcc-mcp/dcc-mcp-desktop',
    upgrade_method: 'Tauri signed release updater (quiet background staging)',
    nativeKey: 'desktop',
    hot_update_tier: 'desktop_client',
  },
];

const DEFAULT_POLICY: EcosystemUpdatePolicy = {
  auto_upgrade_enabled: true,
  channel: 'stable',
  check_interval_minutes: 60,
  component_auto_upgrade: {
    'dcc-mcp': true,
    'dcc-cua': true,
    'agent-buddy': true,
    cuemesh: true,
    'stagecut-skills': true,
    'dcc-mcp-desktop': true,
  },
};

export function reconcileEcosystemSnapshot(
  snapshot: EcosystemComponentsSnapshot,
  nativeVersions?: ComponentVersionStatus[],
  nativeCheck?: EcosystemUpdateCheckReport,
): EcosystemComponentsSnapshot {
  const nativeById = new Map<string, ComponentVersionStatus>();
  for (const item of nativeVersions ?? []) {
    nativeById.set(item.id, item);
    nativeById.set(normalizeEcosystemComponentId(item.id), item);
  }
  const snapshotChannel = snapshot.policy?.channel;
  const checkMatchesChannel =
    !nativeCheck || !snapshotChannel || nativeCheck.channel === snapshotChannel;
  const activeCheck = checkMatchesChannel ? nativeCheck : undefined;
  const checkById = new Map(
    (activeCheck?.components ?? []).map((item) => [normalizeEcosystemComponentId(item.id), item]),
  );

  const policy: EcosystemUpdatePolicy = {
    ...DEFAULT_POLICY,
    ...snapshot.policy,
    channel: snapshotChannel || activeCheck?.channel || 'stable',
    last_checked_at: activeCheck?.checked_at || snapshot.policy?.last_checked_at || null,
    cached_latest: {
      ...(snapshot.policy?.cached_latest ?? {}),
    },
  };

  for (const [id, hit] of checkById.entries()) {
    if (hit.error || !hit.latest_version) delete policy.cached_latest![id];
    else policy.cached_latest![id] = hit.latest_version;
  }

  const byCanonical = new Map<string, EcosystemComponentCard>();
  for (const raw of snapshot.components ?? []) {
    const id = normalizeEcosystemComponentId(raw.id);
    byCanonical.set(id, { ...raw, id });
  }

  const orderedIds = [
    ...CANONICAL_COMPONENTS.map((c) => c.id),
    ...Array.from(byCanonical.keys()).filter(
      (id) => !CANONICAL_COMPONENTS.some((c) => c.id === id),
    ),
  ];

  const components: EcosystemComponentCard[] = orderedIds.map((id) => {
    const meta = CANONICAL_COMPONENTS.find((c) => c.id === id);
    const existing = byCanonical.get(id);
    const nativeHit =
      nativeById.get(id) ?? (meta ? nativeById.get(meta.nativeKey) : undefined);
    const checkHit = checkById.get(id);

    const installedVersion = nativeHit ? normalizeSemver(nativeHit.version)
      : checkHit ? normalizeSemver(checkHit.installed_version)
      : normalizeSemver(existing?.installed_version);
    const checkError = checkHit ? checkHit.error ?? activeCheck?.errors?.[id] ?? null
      : activeCheck?.errors?.[id] ?? snapshot.check_errors?.[id] ?? existing?.check_error ?? null;
    const cachedRaw = policy.cached_latest?.[id] ??
      (id === 'agent-buddy' ? policy.cached_latest?.['dcc-buddy'] : undefined);
    // A failed check invalidates stale offers. A successful retry clears old errors.
    const latestVersion = checkError ? null : checkHit ? normalizeSemver(checkHit.latest_version)
      : normalizeSemver(cachedRaw) ?? (policy.last_checked_at ? normalizeSemver(existing?.latest_version) : null);
    const sameObservation = checkHit && installedVersion === normalizeSemver(checkHit.installed_version);
    const updateAvailable = !checkError && !(sameObservation && checkHit.update_available === false)
      && isNewerSemver(installedVersion, latestVersion);
    const status = checkError ? 'check_failed' : updateAvailable ? 'update_available'
      : checkHit?.status === 'verified' && installedVersion === checkHit.installed_version ? 'verified'
      : installedVersion ? latestVersion ? 'up_to_date' : 'installed' : 'not_installed';

    const autoUpgrade =
      policy.component_auto_upgrade?.[id] ??
      (id === 'agent-buddy' ? policy.component_auto_upgrade?.['dcc-buddy'] : undefined) ??
      existing?.auto_upgrade ??
      true;

    return {
      id,
      name: meta?.name ?? existing?.name ?? id,
      role_desc: existing?.role_desc || meta?.role_desc || '',
      repo: meta?.repo ?? existing?.repo ?? '',
      installed_version: installedVersion,
      latest_version: latestVersion,
      installed_path:
        nativeHit?.path || checkHit?.installed_path || existing?.installed_path || null,
      release_url: checkHit ? checkHit.release_url : existing?.release_url ?? null,
      check_error: checkError,
      publication_note: checkHit ? checkHit.publication_note : existing?.publication_note,
      managed_by: nativeHit?.managed_by || checkHit?.managed_by || existing?.managed_by || '',
      status,
      update_available: updateAvailable,
      auto_upgrade: autoUpgrade,
      upgrade_method: meta?.upgrade_method || existing?.upgrade_method || '',
      hot_update_tier: meta?.hot_update_tier ?? existing?.hot_update_tier ?? resolveHotUpdateTier(id),
    };
  });

  return {
    policy,
    components,
    check_errors: Object.fromEntries(components.flatMap((row) =>
      row.check_error ? [[row.id, row.check_error]] : [])),
  };
}

let cachedLastCheck: EcosystemUpdateCheckReport | undefined;
// Local version probes read the file, not the running process. Keep the
// activation reminder until a confirmed restart or a new desktop session.
const pendingActivation = new Set<string>();
let latestSnapshot: EcosystemComponentsSnapshot | undefined;
let revision = 0;
let checking: { channel: string; promise: Promise<EcosystemComponentsSnapshot> } | undefined;
const subscribers = new Set<(snapshot: EcosystemComponentsSnapshot) => void>();

export function subscribeEcosystemUpdates(listener: (snapshot: EcosystemComponentsSnapshot) => void) {
  subscribers.add(listener);
  if (latestSnapshot) listener(latestSnapshot);
  return () => { subscribers.delete(listener); };
}

function publish(snapshot: EcosystemComponentsSnapshot) {
  for (const row of snapshot.components) row.restart_required = pendingActivation.has(row.id);
  latestSnapshot = snapshot;
  for (const listener of subscribers) listener(snapshot);
  return snapshot;
}

function bounded<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Version check timed out. Please retry.')), timeoutMs);
    promise.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

function localSnapshot(channel = 'stable'): EcosystemComponentsSnapshot {
  const policy = latestSnapshot?.policy.channel === channel ? latestSnapshot.policy : { ...DEFAULT_POLICY, channel };
  const components = latestSnapshot?.policy.channel === channel ? latestSnapshot.components : [];
  return reconcileEcosystemSnapshot({ policy, components }, [{
    id: 'desktop', label: 'DCC Buddy', version: desktopVersion, path: null, repo: null,
    status: 'installed', managed_by: 'DCC Buddy updater', update_supported: true,
  }]);
}

function readBridge() {
  return fetchJsonWithBridgeFallback<EcosystemComponentsSnapshot>('/api/v1/ecosystem/components');
}

// CueMesh can cache a tag before any platform artifacts exist. Only native
// catalog results may authorize a desktop component offer.
function desktopBase(snapshot: EcosystemComponentsSnapshot): EcosystemComponentsSnapshot {
  const skill = snapshot.components.find(row => resolveHotUpdateTier(row.id) === 'zero_restart_skill');
  const version = snapshot.policy.cached_latest?.['stagecut-skills'] ??
    (snapshot.policy.last_checked_at && skill?.latest_version);
  return {
    policy: { ...snapshot.policy, cached_latest: version ? { 'stagecut-skills': version } : {}, last_checked_at: null },
    components: snapshot.components.map(row => resolveHotUpdateTier(row.id) === 'zero_restart_skill' ? row : ({
      ...row, latest_version: null, update_available: false, check_error: null, release_url: null,
    })),
  };
}

let refreshing: Promise<EcosystemComponentsSnapshot> | undefined;

/** Refresh operation actually executed, carried on failures so diagnostics
 * never guess a check-updates route from default policy before reading the bridge. */
export type EcosystemRefreshOperation = 'check_updates' | 'fetch_components';

export class EcosystemRefreshError extends Error {
  readonly operation: EcosystemRefreshOperation;
  constructor(cause: unknown, operation: EcosystemRefreshOperation) {
    super(cause instanceof Error ? cause.message : String(cause));
    this.name = 'EcosystemRefreshError';
    this.cause = cause;
    this.operation = operation;
  }
}

export function refreshEcosystemIfDue(autoCheck: boolean): Promise<EcosystemComponentsSnapshot> {
  if (!autoCheck || !isTauriRuntime()) {
    return fetchEcosystemComponents().catch((cause) => {
      throw new EcosystemRefreshError(cause, 'fetch_components');
    });
  }
  if (checking) {
    return checking.promise.catch((cause) => {
      throw new EcosystemRefreshError(cause, 'check_updates');
    });
  }
  if (refreshing) return refreshing;
  const generation = revision;
  refreshing = (async () => {
    let operation: EcosystemRefreshOperation = 'check_updates';
    try {
      if (!latestSnapshot) {
        const initial = await bounded(readBridge(), 1500).catch(() => null);
        if (generation !== revision) return checking?.promise ?? latestSnapshot ?? localSnapshot();
        publish(initial ? reconcileEcosystemSnapshot(desktopBase(initial)) : localSnapshot());
      }
      const policy = latestSnapshot?.policy ?? DEFAULT_POLICY;
      if (!policy.auto_upgrade_enabled) {
        operation = 'fetch_components';
        return await fetchEcosystemComponents();
      }
      const age = Date.now() - Date.parse(policy.last_checked_at ?? '');
      if (latestSnapshot && age >= 0 && age < policy.check_interval_minutes * 60_000) return latestSnapshot;
      return await checkEcosystemUpdatesNow(policy.channel);
    } catch (cause) {
      throw new EcosystemRefreshError(cause, operation);
    }
  })().finally(() => { refreshing = undefined; });
  return refreshing;
}

let loading: Promise<EcosystemComponentsSnapshot> | undefined;
export function fetchEcosystemComponents(): Promise<EcosystemComponentsSnapshot> {
  if (loading) return loading;
  const generation = revision;
  const native = isTauriRuntime();
  const bridge = native ? bounded(readBridge(), 1500).catch(() => null) : readBridge();
  const local = native
    ? bounded(invoke<ComponentVersionStatus[]>('get_component_versions'), 6500).catch(() => undefined)
    : Promise.resolve(undefined);
  loading = Promise.all([bridge, local]).then(([base, versions]) => {
    if ((generation !== revision || checking) && latestSnapshot) return latestSnapshot;
    const source = base ? (native ? desktopBase(base) : base) : localSnapshot(latestSnapshot?.policy.channel);
    return publish(reconcileEcosystemSnapshot(source, versions, cachedLastCheck));
  }).finally(() => { loading = undefined; });
  return loading;
}

export async function updateEcosystemPolicy(patch: {
  auto_upgrade_enabled?: boolean;
  channel?: string;
  check_interval_minutes?: number;
  component_id?: string;
  component_auto_upgrade?: boolean;
}): Promise<EcosystemComponentsSnapshot> {
  const normalizedPatch = patch.component_id
    ? { ...patch, component_id: normalizeEcosystemComponentId(patch.component_id) }
    : patch;
  const snapshot = await fetchJsonWithBridgeFallback<EcosystemComponentsSnapshot>(
    '/api/v1/ecosystem/update-policy',
    {
      method: 'PUT',
      body: JSON.stringify(normalizedPatch),
    },
  );
  const channel = snapshot.policy.channel;
  if (checking?.channel === channel && isTauriRuntime()) {
    const current = latestSnapshot?.policy.channel === channel ? latestSnapshot : desktopBase(snapshot);
    const policy = { ...snapshot.policy, cached_latest: current.policy.cached_latest,
      last_checked_at: current.policy.last_checked_at };
    return publish(reconcileEcosystemSnapshot({ ...current, policy }));
  }
  if (cachedLastCheck?.channel !== channel) cachedLastCheck = undefined;
  revision++;
  checking = undefined;
  return publish(reconcileEcosystemSnapshot(isTauriRuntime() ? desktopBase(snapshot) : snapshot, undefined, cachedLastCheck));
}

async function checkNative(channel: string, generation: number): Promise<EcosystemComponentsSnapshot> {
  const base = () => desktopBase(localSnapshot(channel));
  const rows = new Map<string, EcosystemComponentCheck>();
  const progress = new Channel<EcosystemComponentCheck>();
  let finished = false;
  progress.onmessage = (row) => {
    if (finished || generation !== revision) return;
    rows.set(row.id, row);
    publish(reconcileEcosystemSnapshot(base(), undefined, {
      channel, checked_at: '', errors: {}, components: [...rows.values()],
    }));
  };
  try {
    const report = await bounded(invoke<EcosystemUpdateCheckReport>('check_ecosystem_updates', {
      channel, onComponent: progress,
    }), 9000);
    if (generation !== revision) throw new Error('Update check superseded. Check again.');
    if (report.channel !== channel || !report.components.length) throw new Error('Invalid update response. Please retry.');
    for (const item of CANONICAL_COMPONENTS) {
      if (item.hot_update_tier === 'atomic_sidecar' && !report.components.some(c => c.id === item.id)) {
        report.errors[item.id] ??= 'No result from the version source. Please retry.';
      }
    }
    cachedLastCheck = report;
    return publish(reconcileEcosystemSnapshot(base(), undefined, report));
  } catch (error) {
    if (generation !== revision) throw error;
    const message = error instanceof Error ? error.message : String(error);
    const missing = CANONICAL_COMPONENTS.filter((item) => item.hot_update_tier === 'atomic_sidecar' && !rows.has(item.id));
    cachedLastCheck = { channel, checked_at: new Date().toISOString(), components: [...rows.values()],
      errors: Object.fromEntries(missing.map((item) => [item.id, message])) };
    publish(reconcileEcosystemSnapshot(base(), undefined, cachedLastCheck));
    throw error;
  } finally {
    finished = true;
  }
}

export function checkEcosystemUpdatesNow(channel = latestSnapshot?.policy.channel ?? 'stable'): Promise<EcosystemComponentsSnapshot> {
  if (checking?.channel === channel) return checking.promise;
  const generation = ++revision;
  const request = isTauriRuntime() ? checkNative(channel, generation)
    : fetchJsonWithBridgeFallback<EcosystemComponentsSnapshot>('/api/v1/ecosystem/check-updates', { method: 'POST' })
        .then((snapshot) => publish(reconcileEcosystemSnapshot(snapshot)));
  const promise = request.finally(() => {
    if (checking?.promise === promise) checking = undefined;
  });
  checking = { channel, promise };
  return promise;
}

export async function upgradeEcosystemComponent(
  componentId: string,
  channel?: string,
  expectedVersion?: string | null,
): Promise<EcosystemUpgradeResult> {
  const canonicalId = normalizeEcosystemComponentId(componentId);

  // Zero-restart skills & StageCut pack hot-reload: sync marketplace registries and reload skills in place.
  if (canonicalId === 'stagecut-skills' && isTauriRuntime()) {
    const sources = await listMarketplaceSources();
    let syncedSources = 0;
    const syncErrors: string[] = [];
    for (const src of sources) {
      try {
        await syncMarketplaceSource(src.id);
        syncedSources += 1;
      } catch (err) {
        syncErrors.push(
          `${src.id}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    if (sources.length > 0 && syncedSources === 0) {
      throw new Error(
        `Failed to sync skill registries (${syncErrors.join('; ') || 'unknown error'})`,
      );
    }
    const skills = await listProgressiveSkills().catch(() => []);
    const snapshot = await fetchEcosystemComponents().catch(() =>
      reconcileEcosystemSnapshot({ policy: { ...DEFAULT_POLICY }, components: [] }),
    );
    const didUpgrade = syncedSources > 0;
    return {
      ...snapshot,
      ok: true,
      component_id: canonicalId,
      executed: true,
      upgraded: didUpgrade,
      restart_required: false,
      restarted: false,
      message: didUpgrade
        ? `Hot-reloaded ${syncedSources} skill registries and ${skills.length} skills without restart`
        : `No external skill registries configured (${skills.length} active skills verified; nothing upgraded)`,
    };
  }

  if (isTauriRuntime()) {
    revision++;
    checking = undefined;
    const selected = channel ?? latestSnapshot?.policy.channel ?? 'stable';
    const report = await invoke<ComponentUpgradeReport>('upgrade_ecosystem_component', {
      componentId: canonicalId, channel: selected, expectedVersion: expectedVersion ?? null,
    });
    const observed = normalizeSemver(report.installed_version);
    const target = normalizeSemver(report.latest_version);
    if (!report.ok || !report.executed || report.component_id !== canonicalId || !observed || !target ||
        isNewerSemver(observed, target) || (expectedVersion && target !== normalizeSemver(expectedVersion))) {
      throw new Error(report.error || (!report.ok && report.message) ||
        `Could not confirm ${canonicalId} at the requested version. Check again before retrying.`);
    }
    // Use the native command's exact-path readback instead of a second full network sweep.
    if (report.restart_required && !report.restarted) pendingActivation.add(canonicalId);
    else if (report.restarted) pendingActivation.delete(canonicalId);
    if (latestSnapshot && latestSnapshot.policy.channel !== selected) return { ...latestSnapshot, ...report };
    revision++;
    checking = undefined;
    const base = localSnapshot(selected);
    const checked: EcosystemComponentCheck = {
      id: canonicalId, repo: base.components.find(c => c.id === canonicalId)?.repo ?? '',
      installed_version: observed, latest_version: null, installed_path: report.installed_path,
      managed_by: 'Verified installation', update_available: false, status: 'verified',
      release_url: null, error: null,
    };
    const prior = cachedLastCheck?.channel === selected ? cachedLastCheck : undefined;
    const errors = { ...prior?.errors };
    delete errors[canonicalId];
    cachedLastCheck = {
      channel: selected, checked_at: prior?.checked_at ?? '',
      components: [...(prior?.components ?? []).filter(c => c.id !== canonicalId), checked], errors,
    };
    const snapshot = publish(reconcileEcosystemSnapshot(base, undefined, cachedLastCheck));
    return { ...snapshot, ...report };
  }

  const res = await fetchJsonWithBridgeFallback<EcosystemUpgradeResult>('/api/v1/ecosystem/upgrade', {
    method: 'POST',
    body: JSON.stringify({ component_id: canonicalId, channel }),
  });
  if (res.ok === false || res.executed === false) {
    throw new Error(res.error || res.message || `Failed to upgrade ${canonicalId}`);
  }
  const reconciled = reconcileEcosystemSnapshot(res);
  return {
    ...res,
    ...reconciled,
    ok: true,
    executed: true,
  };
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
