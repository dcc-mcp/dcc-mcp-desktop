import { isPersonaState } from '../../lib/assistantExecution.ts';
import { isVoxySkin, type VoxySkin } from '../../types/workbench.ts';
import type { PersonaState } from '../../vendor/conversation/Persona';

export const QUICK_PANEL_SNAPSHOT_EVENT = 'cuemesh://quick-panel-snapshot';
export const QUICK_PANEL_SNAPSHOT_REQUEST_EVENT = 'cuemesh://quick-panel-snapshot-request';
export const CUEMESH_OPEN_LOCATION_EVENT = 'cuemesh://open-location';
export const OPEN_CUEMESH_LOCATION_COMMAND = 'open_main_cuemesh_location';
export const QUICK_PANEL_SNAPSHOT_VERSION = 1;

export type QuickPanelContextState = 'connected' | 'reconnecting' | 'offline';
export type QuickPanelAgentState = 'idle' | 'running' | 'waiting' | 'error';
export type QuickPanelSessionState = QuickPanelAgentState | 'completed';

export function localOrigin(value: unknown): string | undefined {
  if (typeof value !== 'string') return;
  try {
    const url = new URL(value);
    if (url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
      && url.port && url.pathname === '/' && !url.search && !url.hash && !url.username && !url.password) {
      return url.origin;
    }
  } catch { /* The launcher cannot resolve an unbound gateway. */ }
}

export interface QuickPanelContext {
  desktop_origin?: string;
  context_id: string;
  display_name: string;
  state: QuickPanelContextState;
}

export interface QuickPanelMainAgent {
  id: string;
  name: string;
  avatar?: string | null;
  skin?: VoxySkin;
  activity?: PersonaState;
  state: QuickPanelAgentState;
  active_session_id?: string;
}

export interface QuickPanelRecentSession {
  id: string;
  agent_id: string;
  title: string;
  updated_at: string;
  state: QuickPanelSessionState;
  subagent_count: number;
}

export interface QuickPanelSnapshotV1 {
  schema_version: 1;
  /** Monotonic across the main window's snapshot stream, including context switches. */
  revision: number;
  published_at: string;
  context: QuickPanelContext;
  main_agent: QuickPanelMainAgent | null;
  recent_sessions: QuickPanelRecentSession[];
}

export type CueMeshOpenLocation =
  | { kind: 'agent'; context_id: string; main_agent_id: string }
  | { kind: 'conversation'; context_id: string; main_agent_id: string; session_id: string }
  | { kind: 'settings'; context_id?: string; section?: 'agents' | 'connectors' | 'appearance' };

export interface QuickPanelSnapshotCursor {
  snapshot: QuickPanelSnapshotV1 | null;
  revision: number;
}

export interface SnapshotDecision {
  cursor: QuickPanelSnapshotCursor;
  snapshot: QuickPanelSnapshotV1 | null;
  accepted: boolean;
  reason?: 'invalid' | 'stale';
}

const contextStates = new Set<QuickPanelContextState>(['connected', 'reconnecting', 'offline']);
const agentStates = new Set<QuickPanelAgentState>(['idle', 'running', 'waiting', 'error']);
const sessionStates = new Set<QuickPanelSessionState>(['idle', 'running', 'waiting', 'error', 'completed']);

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function text(value: unknown, maxLength: number): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= maxLength;
}

function optionalText(value: unknown, maxLength: number): value is string | null | undefined {
  return value == null || text(value, maxLength);
}

function timestamp(value: unknown): value is string {
  return text(value, 64) && Number.isFinite(Date.parse(value));
}

function identifier(value: unknown, maxLength: number): value is string {
  return text(value, maxLength) && value.trim() === value && !/[\u0000-\u001f\u007f]/.test(value);
}

function parseMainAgent(value: unknown): QuickPanelMainAgent | null | undefined {
  if (value === null) return null;
  if (!record(value)
    || !text(value.id, 256)
    || !text(value.name, 160)
    || !optionalText(value.avatar, 4096)
    || (value.skin !== undefined && !isVoxySkin(value.skin))
    || (value.activity !== undefined && !isPersonaState(value.activity))
    || typeof value.state !== 'string'
    || !agentStates.has(value.state as QuickPanelAgentState)
    || !optionalText(value.active_session_id, 256)) return undefined;
  return {
    id: value.id,
    name: value.name,
    avatar: value.avatar as string | null | undefined,
    skin: value.skin as VoxySkin | undefined,
    activity: value.activity as PersonaState | undefined,
    state: value.state as QuickPanelAgentState,
    ...(value.active_session_id ? { active_session_id: value.active_session_id } : {}),
  };
}

function parseSession(value: unknown): QuickPanelRecentSession | undefined {
  if (!record(value)
    || !text(value.id, 256)
    || !text(value.agent_id, 256)
    || !text(value.title, 512)
    || !timestamp(value.updated_at)
    || typeof value.state !== 'string'
    || !sessionStates.has(value.state as QuickPanelSessionState)
    || !Number.isInteger(value.subagent_count)
    || (value.subagent_count as number) < 0
    || (value.subagent_count as number) > 10_000) return undefined;
  return {
    id: value.id,
    agent_id: value.agent_id,
    title: value.title,
    updated_at: value.updated_at,
    state: value.state as QuickPanelSessionState,
    subagent_count: value.subagent_count as number,
  };
}

export function parseQuickPanelSnapshot(value: unknown): QuickPanelSnapshotV1 | null {
  if (!record(value)
    || value.schema_version !== QUICK_PANEL_SNAPSHOT_VERSION
    || !Number.isInteger(value.revision)
    || (value.revision as number) < 0
    || !timestamp(value.published_at)
    || !record(value.context)
    || !text(value.context.context_id, 256)
    || !text(value.context.display_name, 160)
    || typeof value.context.state !== 'string'
    || !contextStates.has(value.context.state as QuickPanelContextState)
    || !Array.isArray(value.recent_sessions)
    || value.recent_sessions.length > 16) return null;

  const mainAgent = parseMainAgent(value.main_agent);
  if (mainAgent === undefined) return null;
  const sessions = value.recent_sessions.map(parseSession);
  if (sessions.some((session) => session === undefined)) return null;

  const parsedSessions = sessions as QuickPanelRecentSession[];
  if (new Set(parsedSessions.map(({ id }) => id)).size !== parsedSessions.length) return null;
  if (mainAgent) {
    if (parsedSessions.some(({ agent_id }) => agent_id !== mainAgent.id)) return null;
    if (mainAgent.active_session_id
      && !parsedSessions.some(({ id }) => id === mainAgent.active_session_id)) return null;
  } else if (parsedSessions.length > 0) return null;

  return {
    schema_version: QUICK_PANEL_SNAPSHOT_VERSION,
    revision: value.revision as number,
    published_at: value.published_at,
    context: {
      ...(localOrigin(value.context.desktop_origin) ? { desktop_origin: localOrigin(value.context.desktop_origin) } : {}),
      context_id: value.context.context_id,
      display_name: value.context.display_name,
      state: value.context.state as QuickPanelContextState,
    },
    main_agent: mainAgent,
    recent_sessions: parsedSessions,
  };
}

export function applyQuickPanelSnapshot(
  cursor: QuickPanelSnapshotCursor,
  payload: unknown,
): SnapshotDecision {
  const snapshot = parseQuickPanelSnapshot(payload);
  if (!snapshot) return { cursor, snapshot: cursor.snapshot, accepted: false, reason: 'invalid' };
  if (cursor.snapshot && snapshot.revision <= cursor.revision) {
    return { cursor, snapshot: cursor.snapshot, accepted: false, reason: 'stale' };
  }
  return { cursor: { snapshot, revision: snapshot.revision }, snapshot, accepted: true };
}

export function parseCueMeshOpenLocation(value: unknown): CueMeshOpenLocation | null {
  if (!record(value)) return null;
  if (value.kind === 'agent') {
    if (!identifier(value.context_id, 256) || !identifier(value.main_agent_id, 256)) return null;
    return { kind: 'agent', context_id: value.context_id, main_agent_id: value.main_agent_id };
  }
  if (value.kind === 'conversation') {
    if (!identifier(value.context_id, 256)
      || !identifier(value.main_agent_id, 256)
      || !identifier(value.session_id, 256)) return null;
    return {
      kind: 'conversation',
      context_id: value.context_id,
      main_agent_id: value.main_agent_id,
      session_id: value.session_id,
    };
  }
  if (value.kind === 'settings') {
    const contextId = value.context_id == null
      ? undefined
      : identifier(value.context_id, 256) ? value.context_id : undefined;
    if (value.context_id != null && !contextId) return null;
    const section = value.section == null
      ? undefined
      : ['agents', 'connectors', 'appearance'].includes(value.section as string)
        ? value.section as 'agents' | 'connectors' | 'appearance'
        : undefined;
    if (value.section != null && !section) return null;
    return {
      kind: 'settings',
      ...(contextId ? { context_id: contextId } : {}),
      ...(section ? { section } : {}),
    };
  }
  return null;
}
