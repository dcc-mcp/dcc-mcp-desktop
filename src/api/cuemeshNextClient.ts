/**
 * Typed CueMesh Next API client for DCC Buddy Desktop:
 * - P0: Private Local Custom Runtime Registry (`$CUEMESH_HOME/runtimes/*.yaml`)
 * - P1: Codex-style Named Subagents, Live Model Verification & Split-Pane Tabs
 * - P2: Unified WorkTrackers (`dcc-mcp-fpt`, `fpt-cli`, Kitsu, AYON, Multica, GitHub)
 *       and Orca-style `Needs You` Human-in-the-Loop Inbox
 */

import { resolveCueMeshOrigin } from '../platform/platformAdapter';
import { loopbackAwareFetch as fetch } from './tauriLoopbackFetch';

// ---------------------------------------------------------------------------
// Auth & HTTP helpers
// ---------------------------------------------------------------------------

function readBearerToken(): string | null {
  try {
    const raw =
      typeof window !== 'undefined' ? window.localStorage.getItem('cuemesh_token') : null;
    return raw && raw.trim() ? raw.trim() : null;
  } catch {
    return null;
  }
}

function buildHeaders(extra: Record<string, string> = {}): Record<string, string> {
  const token = readBearerToken();
  return token ? { ...extra, Authorization: `Bearer ${token}` } : extra;
}

export async function requestJson<T>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const origin = resolveCueMeshOrigin();
  const res = await fetch(`${origin}${path}`, {
    ...init,
    headers: buildHeaders({
      Accept: 'application/json',
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init.headers as Record<string, string> | undefined),
    }),
  });
  const text = await res.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = { message: text };
    }
  }
  if (!res.ok) {
    const msg =
      (parsed && typeof parsed === 'object' && 'error' in parsed && typeof (parsed as { error?: unknown }).error === 'string'
        ? (parsed as { error: string }).error
        : parsed && typeof parsed === 'object' && 'message' in parsed && typeof (parsed as { message?: unknown }).message === 'string'
          ? (parsed as { message: string }).message
          : null) || `CueMesh HTTP ${res.status}`;
    throw Object.assign(new Error(msg), { status: res.status });
  }
  return parsed as T;
}

// ---------------------------------------------------------------------------
// P0 — Private Local Custom Runtime Registry
// ---------------------------------------------------------------------------

export type CustomRuntimeKind =
  | 'codex-app-server'
  | 'acp-cli'
  | 'model-api'
  | 'mcp-remote'
  | 'a2a-remote'
  | 'work-tracker';

export type RuntimeDirection = 'outbound' | 'inbound' | 'bidirectional';

export type RuntimeAuthMode = 'inherit_session' | 'oauth_local' | 'secret_ref' | 'none';

export interface CustomRuntimeSpec {
  id: string;
  name: string;
  kind: CustomRuntimeKind;
  enabled: boolean;
  direction?: RuntimeDirection;
  auth_mode?: RuntimeAuthMode;
  subscription_label?: string | null;
  chat_enabled?: boolean;
  delegate_enabled?: boolean;
  description?: string | null;
  role?: string | null;
  capability_tags?: string[];
  cua_fallback?: {
    enabled: boolean;
    window_title_pattern?: string | null;
    executable_hint?: string | null;
  } | null;
  config: Record<string, unknown>;
}

export interface RuntimeProbeSnapshot {
  status: 'online' | 'degraded' | 'offline' | 'unknown' | string;
  checked_at: string;
  latency_ms?: number | null;
  detected_endpoint?: string | null;
  resolved_endpoint?: string | null;
  detected_models?: string[];
  message?: string | null;
  details?: Record<string, unknown> | null;
}

export interface CustomRuntimeEnvelope {
  spec: CustomRuntimeSpec;
  health?: RuntimeProbeSnapshot | null;
  projected_agent: boolean;
}

export interface CustomRuntimesListResponse {
  count: number;
  runtimes_dir: string;
  runtimes: CustomRuntimeEnvelope[];
}

export interface RuntimeHandshakeResponse {
  runtime_id: string;
  format: 'codex_toml' | 'mcp_json' | 'stdio_cli' | 'a2a_card' | string;
  mode?: 'super-agent' | 'legacy' | string;
  server_name?: string;
  cuemesh_mcp_url: string;
  target_path_hint?: string | null;
  snippet: string;
  applied: boolean;
  backup_path?: string | null;
}

export interface RuntimeExportResponse {
  id: string;
  spec: CustomRuntimeSpec;
  yaml: string;
}

export function listCustomRuntimes(): Promise<CustomRuntimesListResponse> {
  return requestJson<CustomRuntimesListResponse>('/api/v1/custom-runtimes');
}

export function saveCustomRuntime(spec: CustomRuntimeSpec): Promise<CustomRuntimeEnvelope> {
  return requestJson<CustomRuntimeEnvelope>('/api/v1/custom-runtimes', {
    method: 'POST',
    body: JSON.stringify(spec),
  });
}

export function deleteCustomRuntime(id: string): Promise<{ deleted: boolean; id: string }> {
  return requestJson<{ deleted: boolean; id: string }>(
    `/api/v1/custom-runtimes/${encodeURIComponent(id)}`,
    { method: 'DELETE' },
  );
}

export function probeCustomRuntime(
  id: string,
): Promise<{ runtime_id: string; health: RuntimeProbeSnapshot } & Partial<RuntimeProbeSnapshot>> {
  return requestJson(`/api/v1/custom-runtimes/${encodeURIComponent(id)}/probe`, {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

export function handshakeCustomRuntime(
  id: string,
  options: {
    format?: 'codex_toml' | 'mcp_json' | 'stdio_cli' | 'a2a_card';
    mode?: 'super-agent' | 'legacy';
    apply?: boolean;
    target_path?: string;
  } = {},
): Promise<RuntimeHandshakeResponse> {
  return requestJson<RuntimeHandshakeResponse>(
    `/api/v1/custom-runtimes/${encodeURIComponent(id)}/handshake`,
    {
      method: 'POST',
      body: JSON.stringify({
        format: options.format,
        mode: options.mode ?? 'super-agent',
        apply: Boolean(options.apply),
        ...(options.target_path ? { target_path: options.target_path } : {}),
      }),
    },
  );
}

export function exportCustomRuntimeYaml(id: string): Promise<RuntimeExportResponse> {
  return requestJson<RuntimeExportResponse>(
    `/api/v1/custom-runtimes/${encodeURIComponent(id)}/export`,
  );
}

// ---------------------------------------------------------------------------
// P1 — Codex-Style Named Subagents & Split-Pane Tabs
// ---------------------------------------------------------------------------

export interface SubagentChildSummary {
  proposal_id: string;
  agent_id: string;
  session_id: string;
  run_id: string;
  label: string;
  role?: string | null;
  requested_model?: string | null;
  requested_effort?: string | null;
  actual_model?: string | null;
  actual_effort?: string | null;
  model_verified?: boolean | null;
  strict_model?: boolean;
  status?: string | null;
  mode?: string;
  can_continue?: boolean;
  effective_skill_ids?: string[];
}

export interface SubagentsStateResponse {
  proposal?: unknown;
  children: SubagentChildSummary[];
  parent?: {
    session_id: string;
    proposal_id: string;
    mode?: string;
  } | null;
}

export interface AssignSubagentParams {
  key: string;
  agent_id: string;
  label: string;
  task: string;
  role?: string;
  model?: string;
  effort?: string;
  strict_model?: boolean;
  open_in_pane?: boolean;
  issue_id?: string;
  auto_create_issue?: boolean;
  instructions?: string;
  skill_ids?: string[];
}

export interface SubagentSessionMessage {
  id: string;
  role: string;
  content: string;
  run_id?: string | null;
  seq?: number;
  created_at?: string;
}

/** Keep credentials out of serializable state and reject a change of service or account. */
export function bindCueMeshConnection(): () => boolean {
  const origin = resolveCueMeshOrigin();
  const token = readBearerToken();
  return () => resolveCueMeshOrigin() === origin && readBearerToken() === token;
}

export const bindSubagentConnection = bindCueMeshConnection;

async function subagentRequest<T>(
  current: () => boolean,
  path: string,
  init: RequestInit = {},
): Promise<T> {
  if (!current()) throw new Error('Subagent connection changed');
  const result = await requestJson<T>(path, { ...init, redirect: 'error' });
  if (!current()) throw new Error('Subagent connection changed');
  return result;
}

export async function listSessionSubagents(
  parentSessionId: string,
  current?: () => boolean,
): Promise<SubagentsStateResponse> {
  return subagentRequest<SubagentsStateResponse>(
    current ?? bindSubagentConnection(),
    `/api/v1/sessions/${encodeURIComponent(parentSessionId)}/subagents`,
  );
}

export async function assignSubagent(
  parentSessionId: string,
  params: AssignSubagentParams,
  current = bindSubagentConnection(),
): Promise<SubagentChildSummary> {
  const res = await subagentRequest<{
    children?: SubagentChildSummary[];
    subagent?: SubagentChildSummary;
  } & Partial<SubagentChildSummary>>(
    current,
    `/api/v1/sessions/${encodeURIComponent(parentSessionId)}/subagents/assign`,
    {
      method: 'POST',
      body: JSON.stringify({
        key: params.key,
        recipient: {
          agent_id: params.agent_id,
          label: params.label,
          task: params.task,
          role: params.role || 'worker',
          instructions: params.instructions || '',
          skill_ids: params.skill_ids || [],
        },
        options: {
          ...(params.model ? { model: params.model } : {}),
          ...(params.effort ? { effort: params.effort } : {}),
          ...(params.strict_model !== undefined ? { strict_model: params.strict_model } : {}),
          ...(params.issue_id ? { issue_id: params.issue_id } : {}),
          ...(params.auto_create_issue !== undefined
            ? { auto_create_issue: params.auto_create_issue }
            : {}),
          open_in_pane: params.open_in_pane ?? true,
        },
      }),
    },
  );
  const child = res.children?.[0] ?? res.subagent ?? (res.session_id ? (res as SubagentChildSummary) : null);
  if (!child?.run_id?.trim() || !child.session_id?.trim() || child.session_id === parentSessionId
      || child.agent_id !== params.agent_id) {
    throw new Error('CueMesh did not confirm the assigned subagent');
  }
  return child;
}

export async function inspectSubagent(
  parentSessionId: string,
  childSessionId: string,
  current = bindSubagentConnection(),
): Promise<{
  child: SubagentChildSummary | null;
  messages: SubagentSessionMessage[];
}> {
  const res = await subagentRequest<{
    parent_session_id?: string;
    subagent?: SubagentChildSummary | null;
    child?: SubagentChildSummary | null;
    messages?: SubagentSessionMessage[];
  }>(
    current,
    `/api/v1/sessions/${encodeURIComponent(parentSessionId)}/subagents/${encodeURIComponent(childSessionId)}`,
  );
  const child = res.subagent ?? res.child ?? null;
  if (res.parent_session_id !== parentSessionId || child?.session_id !== childSessionId) {
    throw new Error('CueMesh returned a different subagent session');
  }
  return {
    child,
    messages: Array.isArray(res.messages) ? res.messages : [],
  };
}

export async function sendSubagentFollowup(
  parentSessionId: string,
  childSessionId: string,
  input: { message: string; model?: string; effort?: string },
  current = bindSubagentConnection(),
): Promise<{ session_id: string; run_id: string; status?: string }> {
  const res = await subagentRequest<{
    parent_session_id?: string;
    session_id?: string;
    run_id?: string;
    subagent?: SubagentChildSummary;
  }>(
    current,
    `/api/v1/sessions/${encodeURIComponent(parentSessionId)}/subagents/${encodeURIComponent(childSessionId)}/messages`,
    {
      method: 'POST',
      body: JSON.stringify({
        message: input.message,
        ...(input.model ? { model: input.model } : {}),
        ...(input.effort ? { effort: input.effort } : {}),
      }),
    },
  );
  const session = res.subagent?.session_id ?? res.session_id;
  if (res.parent_session_id !== parentSessionId || session !== childSessionId
      || !res.run_id?.trim() || (res.subagent && res.subagent.run_id !== res.run_id)) {
    throw new Error('CueMesh did not confirm the follow-up');
  }
  return { session_id: session, run_id: res.run_id, status: res.subagent?.status };
}

type RunTarget = Pick<SubagentChildSummary, 'run_id' | 'session_id' | 'agent_id' | 'status'>;
export interface SubagentRunReceipt {
  status: string;
  outcomeUnconfirmed: boolean;
  blocked: boolean;
}

export async function readSubagentRun(
  target: RunTarget,
  current: () => boolean,
): Promise<SubagentRunReceipt> {
  return requestSubagentRun(target, current, false);
}

async function requestSubagentRun(
  target: RunTarget,
  current: () => boolean,
  cancel: boolean,
): Promise<SubagentRunReceipt> {
  const { run_id, session_id, agent_id } = target;
  if (!run_id?.trim() || run_id === '.' || run_id === '..' || !session_id?.trim() || !agent_id?.trim()) {
    throw new Error('Missing subagent run identity');
  }
  const path = `/api/v1/runs/${encodeURIComponent(run_id)}`;
  const run = await subagentRequest<Record<string, unknown>>(
    current, cancel ? path + '/cancel' : path, cancel ? { method: 'POST' } : {},
  );
  if (run?.id !== run_id || run.session_id !== session_id || run.agent_id !== agent_id
      || (run.source !== 'subagent' && run.source !== 'subagent_followup')
      || typeof run.status !== 'string') {
    throw new Error('CueMesh returned a different subagent run');
  }
  return {
    status: run.status,
    outcomeUnconfirmed: run.needs_reconciliation === true || run.original_outcome_unconfirmed === true,
    blocked: typeof run.error === 'string' && run.error.startsWith('blocked_by_uncertain_predecessor:'),
  };
}

/** The session cancel route also stops queued follow-ups. Only address the displayed run. */
export async function cancelSubagentRun(
  target: RunTarget,
  current: () => boolean,
): Promise<SubagentRunReceipt> {
  let receipt = await readSubagentRun(target, current);
  if (receipt.status === 'queued' || receipt.status === 'running' || receipt.status === 'retry_wait') {
    if (target.status === 'queued' && receipt.status !== 'queued') {
      throw new Error('The queued subagent turn has already started');
    }
    receipt = await requestSubagentRun(target, current, true);
  }
  if (['cancel_requested', 'cancelled', 'completed', 'failed'].includes(receipt.status)) return receipt;
  throw new Error('CueMesh did not confirm the run status');
}

export async function fetchRawSessionMessages(
  sessionId: string,
): Promise<SubagentSessionMessage[]> {
  const res = await requestJson<{ messages?: SubagentSessionMessage[] }>(
    `/api/v1/sessions/${encodeURIComponent(sessionId)}/messages`,
  );
  return Array.isArray(res?.messages) ? res.messages : [];
}

// ---------------------------------------------------------------------------
// P2 — Unified WorkTrackers (AYON-Normalized) & Orca `Needs You` Inbox
// ---------------------------------------------------------------------------

export interface IssueBridgeCapabilities {
  read: boolean;
  create: boolean;
  transition: boolean;
  comment: boolean;
  pr_link: boolean;
  artifact_attach: boolean;
  bidirectional_sync: boolean;
  custom_metadata: boolean;
  dry_run_gate: boolean;
}

export interface WorkTrackerSummary {
  id: string;
  name: string;
  driver: string;
  enabled: boolean;
  default_project?: string | null;
  endpoint?: string | null;
  bridge_capabilities?: IssueBridgeCapabilities | null;
  health?: RuntimeProbeSnapshot | null;
}

export interface WorkItemFolderRef {
  project: string;
  path: string;
  folder_type: string;
}

export interface TrackerAgentSession {
  session_id: string;
  super_run_id?: string | null;
  agent_id: string;
  state: 'idle' | 'working' | 'needs_input' | 'completed' | 'failed' | string;
  updated_at: string;
}

export interface WorkItem {
  tracker_id: string;
  external_id: string;
  kind: 'issue' | 'task' | 'shot' | 'asset' | 'version' | 'note' | string;
  title: string;
  description?: string;
  raw_status: string;
  status_state: 'not_started' | 'in_progress' | 'review' | 'blocked' | 'done' | string;
  task_type?: string | null;
  dcc_app?: string | null;
  assignee?: string | null;
  priority?: string | null;
  labels?: string[];
  folder?: WorkItemFolderRef | null;
  url?: string | null;
  updated_at?: string | null;
  agent_session?: TrackerAgentSession | null;
}

export interface TrackerWritePlan {
  tracker_id: string;
  action: string;
  external_id: string;
  dry_run: boolean;
  changes: Record<string, unknown>;
  approval_id?: string | null;
}

export interface TrackerWriteOutcome {
  executed?: boolean;
  status?: 'requires_approval' | string;
  approval_id?: string;
  message?: string;
  plan?: TrackerWritePlan;
  result?: unknown;
}

export interface NeedsYouApprovalItem {
  kind: 'approval';
  priority: string;
  id: string;
  title: string;
  summary: string;
  session_id?: string | null;
  run_id?: string | null;
  created_at?: string;
  ts_ms?: number;
}

export interface NeedsYouTrackerItem {
  kind: 'tracker_attention';
  priority: string;
  tracker_id: string;
  external_id: string;
  title: string;
  folder_path?: string | null;
  agent_session: TrackerAgentSession;
  ts_ms?: number;
}

export interface NeedsYouFailedRunItem {
  kind: 'super_run_failed';
  priority: string;
  id: string;
  title: string;
  agent_id: string;
  session_id?: string | null;
  error?: string | null;
  updated_at?: string;
  ts_ms?: number;
}

export type NeedsYouInboxEntry =
  | NeedsYouApprovalItem
  | NeedsYouTrackerItem
  | NeedsYouFailedRunItem;

export interface NeedsYouInboxResponse {
  total: number;
  counts: {
    approvals: number;
    tracker_attention: number;
    failed_runs: number;
  };
  items: NeedsYouInboxEntry[];
}

export function listWorkTrackers(): Promise<{ count: number; trackers: WorkTrackerSummary[] }> {
  return requestJson('/api/v1/trackers');
}

export function listTrackerItems(
  trackerId: string,
  filter: { project?: string; status?: string; limit?: number } = {},
): Promise<{ tracker_id: string; driver?: string; count: number; items: WorkItem[] }> {
  const qs = new URLSearchParams();
  if (filter.project) qs.set('project', filter.project);
  if (filter.status) qs.set('status', filter.status);
  if (filter.limit) qs.set('limit', String(filter.limit));
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return requestJson(`/api/v1/trackers/${encodeURIComponent(trackerId)}/items${suffix}`);
}

export function dispatchTrackerItem(
  trackerId: string,
  externalId: string,
  input: {
    mode?: 'auto' | 'fast' | 'fanout' | 'hyra';
    agent_id?: string;
    instruction?: string;
    project?: string;
    wait?: boolean;
  } = {},
): Promise<{ work_item: WorkItem; agent_session: TrackerAgentSession; super_run: unknown }> {
  return requestJson(
    `/api/v1/trackers/${encodeURIComponent(trackerId)}/items/${encodeURIComponent(externalId)}/dispatch`,
    {
      method: 'POST',
      body: JSON.stringify(input),
    },
  );
}

export function transitionTrackerItem(
  trackerId: string,
  externalId: string,
  input: {
    status: string;
    dry_run?: boolean;
    approval_id?: string;
    comment?: string;
    project?: string;
  },
): Promise<TrackerWriteOutcome> {
  return requestJson<TrackerWriteOutcome>(
    `/api/v1/trackers/${encodeURIComponent(trackerId)}/items/${encodeURIComponent(externalId)}/transition`,
    {
      method: 'POST',
      body: JSON.stringify(input),
    },
  );
}

export function commentTrackerItem(
  trackerId: string,
  externalId: string,
  input: {
    body: string;
    dry_run?: boolean;
    approval_id?: string;
    project?: string;
  },
): Promise<TrackerWriteOutcome> {
  return requestJson<TrackerWriteOutcome>(
    `/api/v1/trackers/${encodeURIComponent(trackerId)}/items/${encodeURIComponent(externalId)}/comment`,
    {
      method: 'POST',
      body: JSON.stringify(input),
    },
  );
}

export function getNeedsYouInbox(limit = 30): Promise<NeedsYouInboxResponse> {
  return requestJson<NeedsYouInboxResponse>(`/api/v1/inbox/needs-you?limit=${limit}`);
}

export function decidePolicyApproval(
  approvalId: string,
  decision: 'allow' | 'deny',
  decidedBy = 'dcc-buddy-desktop',
): Promise<{ id: string; status: string }> {
  return requestJson<{ id: string; status: string }>(
    `/api/v1/approvals/${encodeURIComponent(approvalId)}`,
    {
      method: 'POST',
      body: JSON.stringify({ decision, decided_by: decidedBy }),
    },
  );
}

// ---------------------------------------------------------------------------
// P2+ — Unified Issue Spine & Bidirectional Bridge (`/api/v1/issues`)
// ---------------------------------------------------------------------------

export type SyncDirection = 'pull' | 'push' | 'bidirectional';
export type SyncState = 'local_only' | 'synced' | 'pending_push' | 'pending_pull' | 'conflict';

export interface ExternalIssueBinding {
  tracker_id: string;
  driver: string;
  external_id: string;
  external_key?: string | null;
  url?: string | null;
  sync_direction: SyncDirection;
  sync_state: SyncState;
  last_synced_at?: string | null;
  remote_status?: string | null;
  raw_metadata?: Record<string, unknown>;
}

export interface IssueSessionBinding {
  session_id: string;
  parent_session_id?: string | null;
  agent_id: string;
  label?: string | null;
  role?: string | null;
  relation: 'primary' | 'subagent' | 'dispatched' | string;
  state: 'working' | 'needs_input' | 'completed' | 'failed' | string;
  bound_at: string;
}

export interface IssuePrLink {
  id: string;
  repo: string;
  number: number;
  title: string;
  url: string;
  branch?: string | null;
  status: 'draft' | 'open' | 'merged' | 'closed' | string;
  ci_status: 'passing' | 'failing' | 'pending' | 'unknown' | string;
  linked_at: string;
}

export interface IssueArtifactLink {
  output_id: string;
  kind: string;
  title: string;
  path: string;
  preview_url?: string | null;
  session_id?: string | null;
  message_id?: string | null;
  created_at: string;
}

export interface IssueComment {
  id: string;
  author: string;
  body: string;
  created_at: string;
  synced_to_tracker?: string | null;
}

export type WorkItemKind =
  | 'epic'
  | 'story'
  | 'task'
  | 'bug'
  | 'subtask'
  | 'dcc_task'
  | 'review_note'
  | 'issue';

export interface IssueRecord {
  id: string;
  key: string;
  kind: WorkItemKind | string;
  raw_type?: string | null;
  parent_id?: string | null;
  parent_key?: string | null;
  subtask_count?: number;
  title: string;
  description: string;
  status_state: 'not_started' | 'in_progress' | 'review' | 'blocked' | 'done' | string;
  raw_status: string;
  priority?: string | null;
  assignee?: string | null;
  dcc_app?: string | null;
  task_type?: string | null;
  folder?: WorkItemFolderRef | null;
  labels?: string[];
  external_bindings: ExternalIssueBinding[];
  bound_sessions: IssueSessionBinding[];
  linked_prs: IssuePrLink[];
  linked_artifacts: IssueArtifactLink[];
  comments: IssueComment[];
  metadata?: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface IssueProjectSummary {
  id: string;
  name?: string;
  count: number;
  issue_count?: number;
  open_count?: number;
}

export interface IssuesListResponse {
  count: number;
  compact: boolean;
  counts_by_status: Record<string, number>;
  sources: WorkTrackerSummary[];
  projects?: IssueProjectSummary[];
  items: IssueRecord[];
}

export interface IssuePrRow {
  id: string;
  repo: string;
  number: number;
  title: string;
  url: string;
  branch?: string | null;
  status: 'draft' | 'open' | 'merged' | 'closed' | string;
  ci_status: 'passing' | 'failing' | 'pending' | 'unknown' | string;
  linked_at: string;
  issue_id: string;
  issue_key: string;
  issue_title: string;
  issue_kind?: string;
  issue_status_state?: string;
  assignee?: string | null;
  project?: string | null;
}

export interface IssuePrsListResponse {
  count: number;
  items: IssuePrRow[];
}

export function normalizeIssueRecord(raw: IssueRecord): IssueRecord {
  return {
    ...raw,
    description: raw.description ?? '',
    labels: Array.isArray(raw.labels) ? raw.labels : [],
    external_bindings: Array.isArray(raw.external_bindings) ? raw.external_bindings : [],
    bound_sessions: Array.isArray(raw.bound_sessions) ? raw.bound_sessions : [],
    linked_prs: Array.isArray(raw.linked_prs) ? raw.linked_prs : [],
    linked_artifacts: Array.isArray(raw.linked_artifacts) ? raw.linked_artifacts : [],
    comments: Array.isArray(raw.comments) ? raw.comments : [],
    metadata: raw.metadata && typeof raw.metadata === 'object' ? raw.metadata : {},
  };
}

export async function listIssues(
  params: {
    source?: string;
    project?: string;
    kind?: string;
    parent_id?: string;
    status?: string;
    priority?: string;
    q?: string;
    session_id?: string;
    has_pr?: boolean;
    compact?: boolean;
    limit?: number;
  } = {},
): Promise<IssuesListResponse> {
  const qs = new URLSearchParams();
  if (params.source) qs.set('source', params.source);
  if (params.project) qs.set('project', params.project);
  if (params.kind) qs.set('kind', params.kind);
  if (params.parent_id) qs.set('parent_id', params.parent_id);
  if (params.status) qs.set('status', params.status);
  if (params.priority) qs.set('priority', params.priority);
  if (params.q) qs.set('q', params.q);
  if (params.session_id) qs.set('session_id', params.session_id);
  if (params.has_pr) qs.set('has_pr', 'true');
  if (params.compact) qs.set('compact', 'true');
  if (params.limit) qs.set('limit', String(params.limit));
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  const res = await requestJson<IssuesListResponse>(`/api/v1/issues${suffix}`);
  return {
    ...res,
    sources: Array.isArray(res.sources) ? res.sources : [],
    projects: Array.isArray(res.projects)
      ? res.projects.map((p) => {
          const id = p.id || p.name || 'default';
          return {
            ...p,
            id,
            name: p.name || id,
            count: typeof p.count === 'number' ? p.count : (p.issue_count ?? 0),
          };
        })
      : [],
    items: Array.isArray(res.items) ? res.items.map(normalizeIssueRecord) : [],
  };
}

export async function listIssuePrs(
  params: {
    status?: string;
    ci_status?: string;
    repo?: string;
    q?: string;
    limit?: number;
  } = {},
): Promise<IssuePrsListResponse> {
  const qs = new URLSearchParams();
  if (params.status) qs.set('status', params.status);
  if (params.ci_status) qs.set('ci_status', params.ci_status);
  if (params.repo) qs.set('repo', params.repo);
  if (params.q) qs.set('q', params.q);
  if (params.limit) qs.set('limit', String(params.limit));
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  const res = await requestJson<IssuePrsListResponse>(`/api/v1/issues/prs${suffix}`);
  return {
    count: res.count ?? (Array.isArray(res.items) ? res.items.length : 0),
    items: Array.isArray(res.items) ? res.items : [],
  };
}

export async function createIssue(input: {
  title: string;
  description?: string;
  kind?: WorkItemKind | string;
  raw_type?: string;
  parent_id?: string;
  status?: string;
  priority?: string;
  assignee?: string;
  dcc_app?: string;
  labels?: string[];
  session_binding?: IssueSessionBinding;
  pr?: {
    repo: string;
    number: number;
    title: string;
    url: string;
    branch?: string;
    status?: string;
    ci_status?: string;
  };
  metadata?: Record<string, unknown>;
  source_surface?: string;
}): Promise<{ issue: IssueRecord }> {
  const res = await requestJson<{ issue: IssueRecord }>('/api/v1/issues', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  return { issue: normalizeIssueRecord(res.issue) };
}

export async function importExternalIssue(input: {
  tracker_id: string;
  external_id: string;
  project?: string;
  sync_direction?: SyncDirection;
}): Promise<{ reused: boolean; issue: IssueRecord }> {
  const res = await requestJson<{ reused: boolean; issue: IssueRecord }>('/api/v1/issues/import', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  return { ...res, issue: normalizeIssueRecord(res.issue) };
}

export async function getIssue(idOrKey: string): Promise<{
  issue: IssueRecord;
  subtasks: IssueRecord[];
  pending_approvals: Array<{
    id: string;
    status: string;
    summary: string;
    session_id?: string | null;
    created_at: string;
  }>;
}> {
  const res = await requestJson<{
    issue: IssueRecord;
    subtasks?: IssueRecord[];
    pending_approvals?: Array<{
      id: string;
      status: string;
      summary: string;
      session_id?: string | null;
      created_at: string;
    }>;
  }>(`/api/v1/issues/${encodeURIComponent(idOrKey)}`);
  return {
    issue: normalizeIssueRecord(res.issue),
    subtasks: Array.isArray(res.subtasks) ? res.subtasks.map(normalizeIssueRecord) : [],
    pending_approvals: Array.isArray(res.pending_approvals) ? res.pending_approvals : [],
  };
}

export async function patchIssue(
  idOrKey: string,
  input: {
    title?: string;
    description?: string;
    kind?: WorkItemKind | string;
    raw_type?: string;
    parent_id?: string | null;
    status?: string;
    priority?: string;
    assignee?: string;
    labels?: string[];
    metadata?: Record<string, unknown>;
  },
): Promise<{ issue: IssueRecord }> {
  const res = await requestJson<{ issue: IssueRecord }>(
    `/api/v1/issues/${encodeURIComponent(idOrKey)}`,
    {
      method: 'PATCH',
      body: JSON.stringify(input),
    },
  );
  return { issue: normalizeIssueRecord(res.issue) };
}

export async function deleteIssue(
  idOrKey: string,
): Promise<{ deleted: boolean; id: string; count: number }> {
  return requestJson<{ deleted: boolean; id: string; count: number }>(
    `/api/v1/issues/${encodeURIComponent(idOrKey)}`,
    { method: 'DELETE' },
  );
}

export async function syncIssue(
  idOrKey: string,
  input: {
    tracker_id?: string;
    direction?: SyncDirection;
    dry_run?: boolean;
    status?: string;
    approval_id?: string;
  },
): Promise<{
  direction: SyncDirection;
  dry_run: boolean;
  tracker_id: string;
  external_id: string;
  pull?: unknown;
  push?: TrackerWriteOutcome;
  conflict_preserved?: boolean;
  partial_outcome?: boolean;
  local_persist_error?: string;
  issue?: IssueRecord | null;
}> {
  const res = await requestJson<{
    direction: SyncDirection;
    dry_run: boolean;
    tracker_id: string;
    external_id: string;
    pull?: unknown;
    push?: TrackerWriteOutcome;
    conflict_preserved?: boolean;
    partial_outcome?: boolean;
    local_persist_error?: string;
    issue?: IssueRecord | null;
  }>(`/api/v1/issues/${encodeURIComponent(idOrKey)}/sync`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
  return {
    ...res,
    issue: res.issue ? normalizeIssueRecord(res.issue) : null,
  };
}

export async function bindSessionToIssue(
  idOrKey: string,
  input: {
    session_id: string;
    parent_session_id?: string;
    agent_id: string;
    label?: string;
    role?: string;
    relation?: string;
  },
): Promise<{ issue: IssueRecord }> {
  const res = await requestJson<{ issue: IssueRecord }>(
    `/api/v1/issues/${encodeURIComponent(idOrKey)}/sessions`,
    {
      method: 'POST',
      body: JSON.stringify(input),
    },
  );
  return { issue: normalizeIssueRecord(res.issue) };
}

export async function linkPrToIssue(
  idOrKey: string,
  input: {
    repo: string;
    number: number;
    title: string;
    url: string;
    branch?: string;
    status?: string;
    ci_status?: string;
  },
): Promise<{ issue: IssueRecord }> {
  const res = await requestJson<{ issue: IssueRecord }>(
    `/api/v1/issues/${encodeURIComponent(idOrKey)}/prs`,
    {
      method: 'POST',
      body: JSON.stringify(input),
    },
  );
  return { issue: normalizeIssueRecord(res.issue) };
}

export async function unlinkPrFromIssue(
  idOrKey: string,
  prId: string,
): Promise<{ issue: IssueRecord }> {
  const res = await requestJson<{ issue: IssueRecord }>(
    `/api/v1/issues/${encodeURIComponent(idOrKey)}/prs/${encodeURIComponent(prId)}`,
    { method: 'DELETE' },
  );
  return { issue: normalizeIssueRecord(res.issue) };
}

export async function commentOnIssue(
  idOrKey: string,
  input: {
    body: string;
    author?: string;
    sync_external?: boolean;
    dry_run?: boolean;
    approval_id?: string;
  },
): Promise<{ issue: IssueRecord; external_sync?: TrackerWriteOutcome | null }> {
  const res = await requestJson<{ issue: IssueRecord; external_sync?: TrackerWriteOutcome | null }>(
    `/api/v1/issues/${encodeURIComponent(idOrKey)}/comments`,
    {
      method: 'POST',
      body: JSON.stringify(input),
    },
  );
  return { ...res, issue: normalizeIssueRecord(res.issue) };
}

export async function dispatchIssueAgent(
  idOrKey: string,
  input: {
    parent_session_id?: string;
    agent_id?: string;
    label?: string;
    role?: string;
    model?: string;
    effort?: string;
    strict_model?: boolean;
    open_in_pane?: boolean;
    prompt?: string;
  },
): Promise<{ issue?: IssueRecord | null; dispatch?: unknown }> {
  const res = await requestJson<{ issue?: IssueRecord | null; dispatch?: unknown }>(
    `/api/v1/issues/${encodeURIComponent(idOrKey)}/dispatch`,
    {
      method: 'POST',
      body: JSON.stringify(input),
    },
  );
  return { ...res, issue: res.issue ? normalizeIssueRecord(res.issue) : null };
}

// ---------------------------------------------------------------------------
// P3 — Muse-Style Global Library & Thread Deliverable Locator
// ---------------------------------------------------------------------------

export type OutputAssetKind =
  | 'video'
  | 'image'
  | 'audio'
  | 'document'
  | 'space'
  | 'model3d'
  | 'code'
  | 'archive';

export interface OutputAssetRecord {
  id: string;
  kind: OutputAssetKind;
  title: string;
  path: string;
  preview_url?: string | null;
  mime_type?: string | null;
  size_bytes?: number | null;
  duration_ms?: number | null;
  session_id?: string | null;
  parent_session_id?: string | null;
  session_title?: string | null;
  message_id?: string | null;
  turn_index?: number | null;
  agent_id?: string | null;
  issue_id?: string | null;
  issue_key?: string | null;
  snippet?: string | null;
  metadata?: Record<string, unknown>;
  created_at: string;
}

export interface LibraryOutputsResponse {
  session_id?: string;
  count: number;
  facet_counts: Record<string, number>;
  items: OutputAssetRecord[];
}

export function listLibraryOutputs(
  params: {
    q?: string;
    kind?: OutputAssetKind | 'all';
    session_id?: string;
    issue_id?: string;
    limit?: number;
  } = {},
): Promise<LibraryOutputsResponse> {
  const qs = new URLSearchParams();
  if (params.q) qs.set('q', params.q);
  if (params.kind && params.kind !== 'all') qs.set('kind', params.kind);
  if (params.session_id) qs.set('session_id', params.session_id);
  if (params.issue_id) qs.set('issue_id', params.issue_id);
  if (params.limit) qs.set('limit', String(params.limit));
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return requestJson<LibraryOutputsResponse>(`/api/v1/library/outputs${suffix}`);
}

export function listSessionOutputs(
  sessionId: string,
  params: {
    q?: string;
    kind?: OutputAssetKind | 'all';
    include_subagents?: boolean;
    limit?: number;
  } = {},
): Promise<LibraryOutputsResponse> {
  const qs = new URLSearchParams();
  if (params.q) qs.set('q', params.q);
  if (params.kind && params.kind !== 'all') qs.set('kind', params.kind);
  if (params.include_subagents !== undefined) {
    qs.set('include_subagents', String(params.include_subagents));
  }
  if (params.limit) qs.set('limit', String(params.limit));
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return requestJson<LibraryOutputsResponse>(
    `/api/v1/sessions/${encodeURIComponent(sessionId)}/outputs${suffix}`,
  );
}

export function registerSessionOutput(
  sessionId: string,
  input: {
    title: string;
    path: string;
    kind?: OutputAssetKind;
    preview_url?: string;
    mime_type?: string;
    size_bytes?: number;
    duration_ms?: number;
    parent_session_id?: string;
    message_id?: string;
    turn_index?: number;
    agent_id?: string;
    issue_id?: string;
    snippet?: string;
    metadata?: Record<string, unknown>;
  },
): Promise<{ output: OutputAssetRecord }> {
  return requestJson(`/api/v1/sessions/${encodeURIComponent(sessionId)}/outputs`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}
