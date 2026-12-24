/**
 * Types for CueMesh Magpie-compatible Interactive Artifacts (`/a/:id`),
 * `dcc-mcp-core#3069` Gateway Review Publications (`/reviews/:id`),
 * viewer review comments, and Mobile HTTP QR pairing.
 */

export interface StoredArtifactFileMeta {
  sha256: string;
  size_bytes: number;
  mime: string;
}

export interface MagpieArtifactSummary {
  id: string;
  version: number;
  head_version: number;
  title: string;
  label?: string | null;
  description?: string | null;
  capabilities: Record<string, unknown>;
  author_agent?: string | null;
  project_id?: string | null;
  job_id?: string | null;
  gateway_review_id?: string | null;
  comment_count: number;
  created_at: string;
  updated_at: string;
  path: string;
  version_path: string;
  url: string;
  version_url: string;
}

export interface MagpieArtifactManifest extends MagpieArtifactSummary {
  files: Record<string, StoredArtifactFileMeta>;
  html?: string | null;
}

export interface ArtifactViewerComment {
  id: string;
  target_kind: 'artifact' | 'gateway_review' | string;
  target_id: string;
  version?: number | null;
  author: string;
  surface: string;
  anchor?: Record<string, unknown> | null;
  body: string;
  status: 'open' | 'resolved' | 'approved' | 'changes_requested' | string;
  created_at: string;
}

export interface GatewayPublicationFile {
  digest: string;
  size_bytes: number;
  mime: string;
  uri?: string;
  proxy_url?: string;
  source_uri?: string | null;
  instance_id?: string | null;
  producer_job_id?: string | null;
  tool_call_id?: string | null;
}

export interface GatewayReviewSummary {
  id: string;
  version: number;
  title: string;
  project_id?: string | null;
  job_id?: string | null;
  created_at: string;
  url?: string;
  version_url?: string;
  path?: string;
  version_path?: string;
  comment_count?: number;
  proxy_manifest_path?: string;
  proxy_page_path?: string;
}

export interface GatewayReviewManifest extends GatewayReviewSummary {
  files: Record<string, GatewayPublicationFile>;
  comments?: ArtifactViewerComment[];
}

export interface GatewayReviewsListResponse {
  available: boolean;
  gateway_url: string;
  detail?: string;
  publications: GatewayReviewSummary[];
  next_cursor?: number | null;
}

export interface PairedMobileDeviceSession {
  id: string;
  label: string;
  user_agent: string;
  paired_at: string;
  expires_at: number;
}

export interface MobileNetworkStatus {
  mode: string;
  bind: string;
  port: number;
  loopback_only: boolean;
  token_configured: boolean;
  web_bundle_hosted: boolean;
  mcp_http_url: string;
  lan_hosts: string[];
  workbench_urls: string[];
  relay_connected?: boolean;
  relay_public_url?: string | null;
  paired_sessions: PairedMobileDeviceSession[];
}

export interface MobilePairTicketPayload {
  ticket: string;
  label: string;
  expires_in: number;
  expires_at: number;
  bind: string;
  loopback_only: boolean;
  primary_redeem_url: string;
  relay_connected?: boolean;
  relay_public_url?: string | null;
  relay_redeem_url?: string | null;
  redeem_urls: string[];
  lan_hosts: string[];
}

export interface HostedTunnelPeer {
  node_id: string;
  node_label: string;
  agent_uid: string;
  hostname: string;
  connected_at: string;
}

export interface RelayStatusSnapshot {
  enabled: boolean;
  connected: boolean;
  relay_url?: string | null;
  relay_token_configured: boolean;
  node_id: string;
  node_label: string;
  agent_uid: string;
  public_base_url?: string | null;
  public_mobile_url?: string | null;
  last_connected_at?: string | null;
  last_latency_ms?: number | null;
  last_error?: string | null;
  hosted_tunnels: HostedTunnelPeer[];
}

export interface UpdateRelayConfigRequest {
  enabled?: boolean;
  relay_url?: string;
  relay_token?: string;
  clear_relay_token?: boolean;
  node_label_override?: string;
}
