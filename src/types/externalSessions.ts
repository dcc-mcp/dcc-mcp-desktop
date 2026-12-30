export type LiveExternalSource =
  | 'codex'
  | 'claude-code'
  | 'claude'
  | 'antigravity'
  | 'codebuddy'
  | 'workbuddy'
  | 'openmausbot'
  | 'grok-bot'
  | 'dsh'
  | (string & {});

export type NativeResumeMode =
  | 'acp_thread_resume'
  | 'cli_resume'
  | 'child_conversation'
  | 'fork_only';

export interface ExternalProviderCapabilities {
  can_list: boolean;
  can_read: boolean;
  can_search: boolean;
  can_digest: boolean;
  can_native_resume: boolean;
  can_fork: boolean;
  native_resume_mode: NativeResumeMode;
}

export interface ExternalProviderDescriptor {
  id: string;
  aliases: string[];
  display_name: string;
  icon_id: string;
  data_roots: string[];
  available: boolean;
  capabilities: ExternalProviderCapabilities;
}

export interface LiveExternalSessionSummary {
  id: string;
  source: LiveExternalSource;
  icon_id?: string;
  external_id: string;
  title: string;
  preview: string;
  project_dir: string | null;
  space_name: string | null;
  git_branch: string | null;
  updated_at: string;
  updated_epoch: number;
  message_count: number;
  file_path: string;
  can_native_resume?: boolean;
  native_resume_mode?: NativeResumeMode;
  resume_command: string | null;
  parent_session_id?: string | null;
  agent_nickname?: string | null;
  agent_role?: string | null;
  is_subagent?: boolean;
}

export interface LiveExternalImage {
  src: string;
  alt?: string | null;
}

export interface LiveExternalMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  timestamp: string | null;
  model: string | null;
  /** CueMesh exposes attachment metadata only, never an image URL. */
  attachments?: { kind: string; media_type?: string }[];
  images?: LiveExternalImage[];
  tools?: string[];
}

export interface LiveExternalSessionsResponse {
  generated_at: string;
  sessions: LiveExternalSessionSummary[];
  counts: Record<string, number>;
  truncated?: boolean;
  scanned_per_provider?: number;
}

export interface LiveExternalSessionDetailResponse {
  session: LiveExternalSessionSummary;
  messages: LiveExternalMessage[];
}

export interface ExternalSessionDigest {
  source: string;
  icon_id: string;
  external_id: string;
  title: string;
  space_name: string | null;
  project_dir: string | null;
  git_branch: string | null;
  summary: string;
  recent_turns: LiveExternalMessage[];
  prompt_context: string;
  message_count: number;
  estimated_tokens: number;
}

export interface PendingExternalSessionRef {
  key: string;
  requestId: number;
  source: LiveExternalSource;
  iconId: string;
  externalId: string;
  title: string;
  spaceName?: string | null;
  gitBranch?: string | null;
  summary: string;
  promptContext: string;
  estimatedTokens: number;
  loading?: boolean;
  failed?: boolean;
  error?: string;
  sourceSession?: LiveExternalSessionSummary;
}

export interface NativeResumeSpec {
  mode: NativeResumeMode;
  command: string;
  protocol: string;
  bidirectional: boolean;
}

export interface ResolvedContinuePlan {
  mode: 'resume' | 'fork';
  bidirectional: boolean;
  source: string;
  target_backend: string;
  reason: string;
  resume_spec?: NativeResumeSpec;
}

export type ExternalContinueMode = 'auto' | 'resume' | 'fork';

export interface ExternalContinueRequest {
  prompt: string;
  target_backend?: string;
  mode?: ExternalContinueMode;
  file_path?: string;
  agent_id?: string;
  plan_only?: boolean;
}

export interface ExternalContinueResponse {
  executed: boolean;
  planned_only: boolean;
  replayed?: boolean;
  plan: ResolvedContinuePlan;
  agent_id?: string;
  cuemesh_session?: {
    id: string;
    agent_id?: string;
    title?: string | null;
  };
  run?: {
    id: string;
    session_id?: string;
    status?: string;
  };
  session?: LiveExternalSessionSummary;
  digest?: ExternalSessionDigest;
  composed_prompt?: string;
  run_context?: Record<string, unknown>;
}

/**
 * Runtime-confirmed effective state emitted by CueMesh via `prompt.options.accepted`
 * for both Codex (`thread/resume`) and Claude Code (`system/init`).
 */
export interface ExternalResumeReceipt {
  provider: string;
  run_id?: string;
  model?: string;
  effort?: string;
  cwd?: string;
  sandbox?: string;
  approval_policy?: string;
  permission_mode?: string;
  thread_id?: string;
  session_id?: string;
  turn_id?: string;
  resumed?: boolean;
}

export type ExternalContinueErrorCode =
  | 'provider_mismatch'
  | 'unsupported_resume'
  | 'idempotency_conflict'
  | 'uncertain'
  | 'http_error'
  | 'invalid_request';

export interface UncertainContinuationAttempt {
  idempotencyKey: string;
  mode: 'resume' | 'fork';
  targetBackend: string;
  agentId?: string;
  cuemeshSessionId?: string;
  runId?: string;
  status: 'unresolved' | 'recovering';
  error: string;
  createdAtIso: string;
}

export interface ResolvedWorkspaceContext {
  matched: boolean;
  project_dir?: string;
  space_name?: string;
  git_branch?: string | null;
  confidence?: number;
  reason?: string;
}
