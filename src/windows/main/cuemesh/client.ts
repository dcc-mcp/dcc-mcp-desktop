import { invoke } from '@tauri-apps/api/core';
import type { WorkRequest } from './workTypes';

export interface Agent {
  id: string;
  type?: string;
  name: string | null;
  provider: string | null;
  avatar: string | null;
  description: string | null;
  instructions: string | null;
  model: string | null;
  capabilities: { acp: string; skills?: string; mcp?: string };
}

export interface Session {
  id: string;
  agent_id: string;
  updated_at: string;
  title?: string | null;
}

export interface Message {
  id: string;
  role: string;
  content: string;
  context?: { kind: string; app: string; host?: string; captured_at?: string; attrs?: Record<string, unknown> };
  seq?: number;
  created_at?: string;
}

export interface BotConfig {
  name: string;
  agent_id: string;
  workflow_id: string;
  instance_id: string;
  input: Record<string, unknown>;
  enabled: boolean;
}
export interface Bot { id: string; revision: number; config: BotConfig }
export interface CalendarSchedule { timezone: string; local_time: string; weekdays: number[] }
export type ScheduleConfig = { enabled: boolean } & (
  | { interval_seconds: number; start_at_unix: number; calendar?: never }
  | { calendar: CalendarSchedule; interval_seconds?: never; start_at_unix?: never }
);
export interface BotSchedule {
  id: string; revision: number; config: ScheduleConfig;
  next_run_at_unix: number; last_run_id?: string | null; last_error?: string | null;
}

export interface DccInstance {
  id: string;
  app: string;
  label: string;
  version?: string | null;
  instance_type?: 'gui' | 'standalone' | null;
  files?: string[];
}

export interface DccSkill { name: string; loaded: boolean; tool_count: number }

export interface Run {
  id: string;
  status: string;
  output?: string;
  error?: string;
}

export interface TeamStep {
  id: string;
  label: string;
  agent_id: string;
}

export interface TeamRun {
  id: string;
  workflow_id: string;
  name: string;
  status: string;
  instance_id: string;
  error?: string | null;
  steps: (TeamStep & { status: string; result?: {
    output: unknown; request_id?: string; run_id?: string; error?: string;
  } | null })[];
}

export interface PromptEvent {
  seq: number;
  event_type: string;
  data: { run_id?: string; delta?: string };
}

export interface SessionEventPage {
  events: PromptEvent[];
  next_after: number;
}

export interface MessageHistory {
  messages: Message[];
  event_cursor: number;
}

export interface InboxItem {
  id: string;
  kind: 'conversation' | 'approval' | 'run_outcome' | 'delivery_issue';
  agent_id?: string | null;
  title: string;
  preview: string;
  source: string;
  updated_at: string;
  activity_revision: number;
  revision: number;
  unread: boolean;
  pinned: boolean;
  archived: boolean;
  pending: boolean;
  target: { session_id?: string | null; message_seq?: number; run_id?: string | null; approval_id?: string | null;
    team_run_id?: string | null; instance_id?: string | null };
}

export type InboxFilter = 'all' | 'unread' | 'archived';
export interface InboxPage {
  items: InboxItem[];
  next_cursor: string | null;
  sync_cursor: number;
  counts: { active_unread: number; pending_approvals: number };
}

export interface Provider {
  id: string;
  name: string;
  runtime_kind: string;
  health_status: string;
  actions: string[];
}

export interface Operation {
  id: string;
  state: 'queued' | 'running' | 'succeeded' | 'failed';
}

export interface Channel {
  id: string;
  type: string;
  status: { configured: boolean; connected: boolean; transport: string };
}

export interface Preferences {
  theme: 'system' | 'light' | 'dark';
  locale: string | null;
}

export type AgentProfile = Record<'name' | 'avatar' | 'description' | 'instructions', string>;
export interface Connection { baseUrl: string; token: string }
export interface Reply<T> { data: T; revision: number | null }

export type RunOptions = Partial<{ model: string; effort: string; tier: string }>;
export interface RunOptionsCatalog { models: string[]; model_labels?: Record<string, string>; efforts: string[]; tiers: string[]; fast_models?: string[] }

export type Request =
  | WorkRequest
  | { kind: 'mcp_app_servers'; session_id: string }
  | { kind: 'mcp_app_tools'; session_id: string; server_id: string }
  | { kind: 'open_mcp_app'; session_id: string; server_id: string; tool: string; arguments: Record<string, unknown> }
  | { kind: 'mcp_app_resource'; session_id: string; app_id: string }
  | { kind: 'mcp_app_call'; session_id: string; app_id: string; name: string; arguments: Record<string, unknown> }
  | { kind: 'usage'; from: string }
  | { kind: 'agent_mcp_servers' | 'agent_skills'; id: string }
  | { kind: 'plugin_search'; query: string; cursor?: string }
  | { kind: 'set_agent_plugin'; id: string; plugin_id: string; enabled: boolean }
  | { kind: 'team_workflows' | 'team_runs' }
  | { kind: 'bots' }
  | { kind: 'save_bot'; id: string; revision: number; config: BotConfig }
  | { kind: 'bot_schedules'; id: string }
  | { kind: 'save_bot_schedule'; id: string; schedule_id: string; revision: number; config: ScheduleConfig }
  | { kind: 'start_bot'; id: string; key: string }
  | { kind: 'upload_image'; session_id: string; name: string; mime_type: string; data: string }
  | { kind: 'reference_image'; session_id: string; id: string }
  | { kind: 'team_run' | 'cancel_team_run'; id: string }
  | { kind: 'start_team_run'; id: string; instance_id: string; input: Record<string, unknown>; key: string }
  | { kind: 'dcc_instances' }
  | { kind: 'dcc_canvas'; instance_id: string }
  | { kind: 'dcc_context'; instance_id: string }
  | { kind: 'dcc_skills'; instance_id: string }
  | { kind: 'load_dcc_skill'; instance_id: string; name: string }
  | { kind: 'create_agent'; template_id: string; profile: AgentProfile }
  | { kind: 'agents' | 'sessions' | 'runtimes' | 'preferences' | 'providers' | 'connections' }
  | { kind: 'agent' | 'run' | 'cancel_run' | 'check_provider' | 'operation'; id: string }
  | { kind: 'messages'; session_id: string }
  | { kind: 'events'; session_id: string; after: number }
  | { kind: 'create_session'; agent_id: string }
  | { kind: 'create_run'; session_id: string; content: string; key: string; options: RunOptions; context?: Message['context'] }
  | { kind: 'options' | 'studio_instances'; id: string }
  | { kind: 'studio_scene' | 'studio_preview'; id: string; instance_id: string }
  | { kind: 'dcc_plan'; session_id: string }
  | { kind: 'approve_plan'; session_id: string; instance_id: string; message_id: string }
  | { kind: 'inbox'; view: InboxFilter; cursor?: string; item_kind?: InboxItem['kind'] }
  | { kind: 'read_inbox'; id: string; through: number }
  | { kind: 'update_inbox'; id: string; revision: number; pinned?: boolean; archived?: boolean }
  | { kind: 'update_agent'; id: string; revision: number; profile: AgentProfile }
  | { kind: 'update_preferences'; revision: number; theme: Preferences['theme']; locale: string };

export function request<T>(connection: Connection, request: Request) {
  return invoke<Reply<T>>('cuemesh_request', { ...connection, request });
}

export async function read<T>(connection: Connection, operation: Request): Promise<T> {
  return (await request<T>(connection, operation)).data;
}

export function errorMessage(cause: unknown) {
  const detail = cause instanceof Error ? cause.message : String(cause);
  return detail.includes('412') ? '内容已在其他窗口更新，请刷新后重试。' : detail;
}

export const field = 'w-full rounded-lg border border-[var(--dcc-divider)] bg-[#17171a] px-3 py-2 text-sm text-[var(--dcc-text)] placeholder:text-[var(--dcc-muted)] disabled:opacity-50';
export const secondary = 'rounded-lg border border-[var(--dcc-divider)] bg-[var(--dcc-card)] px-3 py-2 text-sm text-[var(--dcc-text)] hover:bg-[#2b2b2f] disabled:opacity-50';
export const primary = 'rounded-lg bg-[#d9f99d] px-3 py-2 text-sm font-semibold text-[#17220f] hover:bg-[#ecfccb] disabled:opacity-50';
