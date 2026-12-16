import { invoke } from '@tauri-apps/api/core';
import { isTauriShell } from '../platform/platformAdapter';

/** A deterministic, zero-token automation: no LLM call happens on poll. */
export type ScriptSchedule =
  | { kind: 'interval'; intervalSecs: number }
  | { kind: 'cron'; expr: string };

export type OnEventAction =
  | { kind: 'log' }
  /** Local desktop notification by default; external channels only when selected. */
  | { kind: 'notify'; channelIds?: string[] }
  | { kind: 'webhook'; url: string }
  | { kind: 'agent'; promptPrefix: string };

export interface ScriptTaskConfig {
  id: string;
  name: string;
  command: string;
  schedule: ScriptSchedule;
  timeoutSecs: number;
  singleFlight: boolean;
  onEvent: OnEventAction;
  enabled: boolean;
  workingDir?: string | null;
  env: Record<string, string>;
}

export interface TaskRuntimeState {
  state: 'idle' | 'running' | 'error' | 'paused';
  lastRunAt: string | null;
  lastDueKey: string | null;
  lastDurationMs: number;
  lastOutputSummary: string;
  lastError: string | null;
  totalRuns: number;
  totalEvents: number;
}

export interface StoredTask {
  id: string;
  name: string;
  command: string;
  schedule: ScriptSchedule;
  timeoutSecs: number;
  singleFlight: boolean;
  onEvent: OnEventAction;
  enabled: boolean;
  workingDir?: string | null;
  env: Record<string, string>;
  runtime: TaskRuntimeState;
}

export interface RunLog {
  taskId: string;
  taskName: string;
  startedAt: string;
  durationMs: number;
  status: 'ok' | 'error';
  summary: string;
  events: Array<Record<string, unknown>>;
}

export interface EventRecord {
  taskId: string;
  taskName: string;
  receivedAt: string;
  event: Record<string, unknown>;
}

export interface AutomationSnapshot {
  tasks: StoredTask[];
  events: EventRecord[];
  schedulerRunning: boolean;
  tokenCostPerPoll: number;
}

export interface TaskLogs {
  taskId: string;
  logs: RunLog[];
}

/** Structured stdout contract shared with the watcher scripts. */
export interface ScriptEvent {
  type: string;
  [key: string]: unknown;
}

/** A channel the native runtime can resolve for external delivery. */
export interface DeliverableChannel {
  id: string;
  label: string;
}

export const ZERO_TOKEN_COST = 0;

export function isScriptAutomationAvailable(): boolean {
  return isTauriShell();
}

export function makeId(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40);
  return `${slug || 'automation'}-${Date.now().toString(36)}`;
}

export function scheduleLabel(schedule: ScriptSchedule): string {
  if (schedule.kind === 'interval') return `Every ${schedule.intervalSecs}s`;
  return schedule.expr;
}

export function actionLabel(action: OnEventAction): string {
  switch (action.kind) {
    case 'notify':
      return action.channelIds?.length
        ? `Desktop + ${action.channelIds.length} external channel(s)`
        : 'Desktop notification (local only)';
    case 'webhook':
      return `Webhook: ${action.url}`;
    case 'agent':
      return 'Wake Personal Agent';
    default:
      return 'Log only';
  }
}

export function listAutomations(): Promise<AutomationSnapshot> {
  if (!isScriptAutomationAvailable()) {
    return Promise.resolve({ tasks: [], events: [], schedulerRunning: false, tokenCostPerPoll: 0 });
  }
  return invoke<AutomationSnapshot>('script_automation_list');
}

export function upsertAutomation(task: ScriptTaskConfig): Promise<AutomationSnapshot> {
  return invoke<AutomationSnapshot>('script_automation_upsert', { task });
}

export function deleteAutomation(id: string): Promise<AutomationSnapshot> {
  return invoke<AutomationSnapshot>('script_automation_delete', { id });
}

export function setAutomationEnabled(id: string, enabled: boolean): Promise<AutomationSnapshot> {
  return invoke<AutomationSnapshot>('script_automation_set_enabled', { id, enabled });
}

export function runAutomationNow(id: string): Promise<RunLog> {
  return invoke<RunLog>('script_automation_run_now', { id });
}

export function getAutomationLogs(id: string, limit = 20): Promise<TaskLogs> {
  return invoke<TaskLogs>('script_automation_logs', { id, limit });
}

/** Channels that external notification delivery can actually resolve at runtime. */
export function listDeliverableChannels(): Promise<DeliverableChannel[]> {
  if (!isScriptAutomationAvailable()) return Promise.resolve([]);
  return invoke<DeliverableChannel[]>('script_automation_channels');
}
