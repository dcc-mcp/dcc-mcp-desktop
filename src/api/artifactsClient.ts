import { isTauriShell, resolveCueMeshOrigin } from '../platform/platformAdapter';
import { cuemeshClient } from './cuemeshClient';
import { loopbackAwareFetch as fetch } from './tauriLoopbackFetch';
import { getCueMeshHostStatus } from './workbenchCommands';
import type {
  ArtifactViewerComment,
  GatewayReviewManifest,
  GatewayReviewsListResponse,
  MagpieArtifactManifest,
  MagpieArtifactSummary,
  MobileNetworkStatus,
  MobilePairTicketPayload,
  RelayStatusSnapshot,
  UpdateRelayConfigRequest,
} from '../types/artifacts';

async function fetchCueMeshJson<T>(path: string, init?: RequestInit): Promise<T> {
  const origin = cuemeshClient.getBaseUrl() || resolveCueMeshOrigin();
  const resp = await fetch(`${origin}${path}`, {
    ...init,
    credentials: 'include',
    headers: {
      Accept: 'application/json',
      ...cuemeshClient.getAuthHeaders(),
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
  });
  if (!resp.ok) {
    const errBody = (await resp.json().catch(() => ({}))) as { error?: string; message?: string };
    throw Object.assign(new Error(errBody.error || errBody.message || `HTTP ${resp.status}`), {
      status: resp.status,
    });
  }
  return (await resp.json()) as T;
}

// ============================================================================
// 1. CueMesh Magpie-Compatible Interactive Artifacts (`/api/v1/artifacts`)
// ============================================================================

export async function listMagpieArtifacts(options?: {
  project_id?: string;
  limit?: number;
  signal?: AbortSignal;
  requireList?: boolean;
}): Promise<MagpieArtifactSummary[]> {
  const qs = new URLSearchParams();
  if (options?.project_id) qs.set('project_id', options.project_id);
  if (options?.limit) qs.set('limit', String(options.limit));
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  const data = await fetchCueMeshJson<{ artifacts: MagpieArtifactSummary[] }>(
    `/api/v1/artifacts${suffix}`,
    { redirect: 'error', cache: 'no-store', signal: options?.signal },
  );
  if (Array.isArray(data?.artifacts)) return data.artifacts;
  if (data?.artifacts == null && !options?.requireList) return [];
  throw new Error('Invalid artifact list');
}

export async function readMagpieArtifact(
  id: string,
  version?: number,
): Promise<MagpieArtifactManifest> {
  const qs = typeof version === 'number' ? `?version=${version}` : '';
  return fetchCueMeshJson<MagpieArtifactManifest>(
    `/api/v1/artifacts/${encodeURIComponent(id)}${qs}`,
  );
}

export async function listMagpieArtifactVersions(id: string): Promise<MagpieArtifactSummary[]> {
  const data = await fetchCueMeshJson<{ versions: MagpieArtifactSummary[] }>(
    `/api/v1/artifacts/${encodeURIComponent(id)}/versions`,
  );
  return data.versions || [];
}

export async function publishMagpieArtifact(payload: {
  id?: string;
  version?: number;
  title?: string;
  label?: string;
  description?: string;
  html: string;
  capabilities?: Record<string, unknown>;
  project_id?: string;
  gateway_review_id?: string;
}): Promise<MagpieArtifactManifest> {
  return fetchCueMeshJson<MagpieArtifactManifest>('/api/v1/artifacts', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function listArtifactDataCollection(
  id: string,
  collection = 'default',
): Promise<Array<{ id: string; data: unknown; updated_at: string }>> {
  const data = await fetchCueMeshJson<{
    documents?: Array<{ id: string; data: unknown; updated_at: string }>;
  }>(
    `/api/v1/artifacts/${encodeURIComponent(id)}/data?collection=${encodeURIComponent(collection)}`,
  );
  return data.documents || [];
}

export async function listArtifactComments(id: string): Promise<ArtifactViewerComment[]> {
  const data = await fetchCueMeshJson<{ comments: ArtifactViewerComment[] }>(
    `/api/v1/artifacts/${encodeURIComponent(id)}/comments`,
  );
  return data.comments || [];
}

export async function postArtifactComment(
  id: string,
  payload: {
    body: string;
    version?: number;
    status?: 'open' | 'resolved' | 'approved' | 'changes_requested';
    surface?: string;
    author?: string;
  },
): Promise<ArtifactViewerComment> {
  return fetchCueMeshJson<ArtifactViewerComment>(
    `/api/v1/artifacts/${encodeURIComponent(id)}/comments`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
  );
}

// ============================================================================
// 2. `dcc-mcp-core#3069` Gateway Review Publications Single-Port Proxy
// ============================================================================

export async function listGatewayReviews(options?: {
  project_id?: string;
  job_id?: string;
  id?: string;
  limit?: number;
}): Promise<GatewayReviewsListResponse> {
  const qs = new URLSearchParams();
  if (options?.project_id) qs.set('project_id', options.project_id);
  if (options?.job_id) qs.set('job_id', options.job_id);
  if (options?.id) qs.set('id', options.id);
  if (options?.limit) qs.set('limit', String(options.limit));
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return fetchCueMeshJson<GatewayReviewsListResponse>(`/api/v1/gateway/reviews${suffix}`);
}

export async function readGatewayReview(
  id: string,
  version?: number,
): Promise<GatewayReviewManifest> {
  const qs = typeof version === 'number' ? `?version=${version}` : '';
  return fetchCueMeshJson<GatewayReviewManifest>(
    `/api/v1/gateway/reviews/${encodeURIComponent(id)}${qs}`,
  );
}

export async function postGatewayReviewComment(
  id: string,
  payload: {
    body: string;
    version?: number;
    status?: 'open' | 'resolved' | 'approved' | 'changes_requested';
    surface?: string;
    author?: string;
  },
): Promise<ArtifactViewerComment> {
  return fetchCueMeshJson<ArtifactViewerComment>(
    `/api/v1/gateway/reviews/${encodeURIComponent(id)}/comments`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
  );
}

// ============================================================================
// 3. Mobile HTTP Network Discovery & One-Time QR Pairing
// ============================================================================

export async function getMobileNetworkStatus(): Promise<MobileNetworkStatus> {
  return fetchCueMeshJson<MobileNetworkStatus>('/api/v1/web-auth/network');
}

function isValidPairingUrl(value: unknown): value is string {
  return typeof value === 'string' && /^https?:\/\//i.test(value) && URL.canParse(value);
}

function isMalformedIpv6LanHost(host: string): boolean {
  if (host.startsWith('[')) {
    return !host.endsWith(']');
  }
  return host.includes(':');
}

function matchMalformedIpv6LanHost(value: unknown, lanHosts: string[]): string | null {
  if (typeof value !== 'string' || !/^https?:\/\//i.test(value)) return null;
  const authorityAndRest = value.replace(/^https?:\/\//i, '');
  const authorityEnd = authorityAndRest.search(/[/?#]/);
  const authority = authorityEnd === -1 ? authorityAndRest : authorityAndRest.slice(0, authorityEnd);
  for (const host of lanHosts) {
    if (!isMalformedIpv6LanHost(host)) continue;
    if (authority === host) return host;
    if (authority.startsWith(`${host}:`) && /^\d+$/.test(authority.slice(host.length + 1))) {
      return host;
    }
  }
  return null;
}

export async function createMobilePairingTicket(label?: string): Promise<MobilePairTicketPayload> {
  const payload = await fetchCueMeshJson<MobilePairTicketPayload>('/api/v1/web-auth/pair', {
    method: 'POST',
    body: JSON.stringify({ label }),
  });
  if (typeof payload?.ticket !== 'string' || !payload.ticket.trim() ||
      !Number.isSafeInteger(payload.expires_at) || payload.expires_at <= Date.now() / 1000 ||
      !Array.isArray(payload.redeem_urls) || !Array.isArray(payload.lan_hosts) ||
      !payload.lan_hosts.every(host => typeof host === 'string')) {
    throw new Error('Invalid pairing response');
  }

  const droppedLanHosts = new Set<string>();
  const validRedeemUrls: string[] = [];
  const validLanHosts: string[] = [];
  const alignLanHosts = payload.lan_hosts.length === payload.redeem_urls.length;

  for (let i = 0; i < payload.redeem_urls.length; i += 1) {
    const url = payload.redeem_urls[i];
    if (url == null || url === '') continue;
    if (isValidPairingUrl(url)) {
      validRedeemUrls.push(url);
      if (alignLanHosts) validLanHosts.push(payload.lan_hosts[i]);
    } else {
      const malformedHost = matchMalformedIpv6LanHost(url, payload.lan_hosts);
      if (malformedHost !== null) {
        droppedLanHosts.add(malformedHost);
      } else {
        throw new Error('Invalid pairing link');
      }
    }
  }

  const relayUrl = payload.relay_redeem_url;
  if (relayUrl != null && relayUrl !== '' && !isValidPairingUrl(relayUrl)) {
    throw new Error('Invalid pairing link');
  }

  let primaryUrl = payload.primary_redeem_url;
  if (primaryUrl != null && primaryUrl !== '' && !isValidPairingUrl(primaryUrl)) {
    const malformedHost = matchMalformedIpv6LanHost(primaryUrl, payload.lan_hosts);
    if (malformedHost !== null) {
      droppedLanHosts.add(malformedHost);
      primaryUrl = isValidPairingUrl(relayUrl) ? relayUrl : validRedeemUrls[0] ?? null;
    } else {
      throw new Error('Invalid pairing link');
    }
  }

  if (validRedeemUrls.length === 0 && !isValidPairingUrl(primaryUrl) && !isValidPairingUrl(relayUrl)) {
    throw new Error('Invalid pairing link');
  }

  if (droppedLanHosts.size === 0) {
    return payload;
  }

  return {
    ...payload,
    lan_hosts: (alignLanHosts ? validLanHosts : payload.lan_hosts)
      .filter(host => !droppedLanHosts.has(host)),
    redeem_urls: validRedeemUrls,
    primary_redeem_url: primaryUrl,
  };
}

// ============================================================================
// 4. Outbound Cloud Relay Reverse WebSocket Tunnel (4G/5G Mobile Access)
// ============================================================================

export async function getCloudRelayStatus(): Promise<RelayStatusSnapshot> {
  return fetchCueMeshJson<RelayStatusSnapshot>('/api/v1/relay/status');
}

export async function updateCloudRelayConfig(
  payload: UpdateRelayConfigRequest,
): Promise<RelayStatusSnapshot> {
  return fetchCueMeshJson<RelayStatusSnapshot>('/api/v1/relay/config', {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export async function reconnectCloudRelay(): Promise<RelayStatusSnapshot> {
  return fetchCueMeshJson<RelayStatusSnapshot>('/api/v1/relay/reconnect', {
    method: 'POST',
  });
}

export function subscribeArtifactWorkspaceEvents(
  onEvent: (event: {
    kind: string;
    artifact_id?: string;
    review_id?: string;
    version?: number;
    title?: string;
    url?: string;
  }) => void,
): () => void {
  if (typeof window === 'undefined' || typeof EventSource === 'undefined') {
    return () => {};
  }
  let closed = false;
  let es: EventSource | null = null;
  const connect = (sseToken?: string | null) => {
    if (closed) return;
    const base = cuemeshClient.getBaseUrl() || resolveCueMeshOrigin();
    const qs = sseToken ? `?access_token=${encodeURIComponent(sseToken)}` : '';
    es = new EventSource(`${base}/api/v1/artifacts/events${qs}`, {
      withCredentials: true,
    });
    es.onmessage = (ev) => {
      try {
        const parsed = JSON.parse(ev.data) as {
          kind: string;
          artifact_id?: string;
          review_id?: string;
          version?: number;
          title?: string;
          url?: string;
        };
        onEvent(parsed);
      } catch {
        // Ignore heartbeat
      }
    };
  };

  if (isTauriShell()) {
    void getCueMeshHostStatus().then((host) => connect(host?.sse_token));
  } else {
    connect();
  }

  return () => {
    closed = true;
    es?.close();
  };
}
