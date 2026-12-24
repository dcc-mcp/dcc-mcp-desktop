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
  images?: LiveExternalImage[];
  tools?: string[];
}

export interface LiveExternalSessionsResponse {
  generated_at: string;
  sessions: LiveExternalSessionSummary[];
  counts: Record<string, number>;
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

export interface ResolvedContinuePlan {
  mode: 'resume' | 'fork';
  bidirectional: boolean;
  source: string;
  target_backend: string;
  reason: string;
}

export interface ResolvedWorkspaceContext {
  matched: boolean;
  project_dir?: string;
  space_name?: string;
  git_branch?: string | null;
  confidence?: number;
  reason?: string;
}
