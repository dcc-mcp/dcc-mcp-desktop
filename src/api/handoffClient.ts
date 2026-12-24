/**
 * Unified durable handoff client for delegated subagent work and read-only cross-host
 * DCC assistant handoffs (#105).
 *
 * Reads from:
 * 1. CueMesh durable handoff API (`GET /api/v1/sessions/{id}/handoffs`) when supported;
 * 2. Desktop's SQLite durable ledger (`list_durable_handoffs` via Tauri IPC) so cross-host
 *    and delegated records survive Desktop restarts;
 * 3. Live CueMesh subagent children (`listSessionSubagents`) reconciled into durable records.
 *
 * Security & display invariants:
 * - Cross-host handoffs are always strictly `readOnly: true` (no cross-host write).
 * - `delivered_to_inbox` is explicitly distinguished from target execution (`completed`).
 * - `expired` and `revoked` grants are never displayed as successful handoffs.
 */

import { cuemeshClient } from './cuemeshClient';
import { listSessionSubagents, type SubagentChildSummary } from './cuemeshNextClient';

export type HandoffStatus =
  | 'queued'
  | 'delivered_to_inbox'
  | 'running'
  | 'waiting_for_input'
  | 'completed'
  | 'failed'
  | 'expired'
  | 'revoked'
  | 'cancelled';

export type HandoffKind = 'delegated' | 'cross_host';

export interface HandoffAuditEntry {
  fromStatus?: HandoffStatus | null;
  toStatus: HandoffStatus;
  reason: string;
  at: string;
}

export interface HandoffTargetInstance {
  dccType?: string;
  instanceId?: string;
  pid?: number;
}

export interface HandoffResultRef {
  kind: 'subagent_session' | 'handoff_snapshot' | 'message' | 'event';
  sessionId?: string;
  parentSessionId?: string;
  messageId?: string;
  eventId?: string;
  handoffId?: string;
  contextId?: string;
  sha256?: string;
  readOnly?: boolean;
}

export interface DurableHandoffRecord {
  handoffId: string;
  rootId: string;
  parentHandoffId?: string | null;
  depth: number;
  kind: HandoffKind;
  readOnly: boolean;
  sourceSessionId: string;
  sourceRunId?: string | null;
  sourceInstanceId?: string | null;
  sourceLabel: string;
  targetAgentId?: string | null;
  targetInstanceId?: string | null;
  targetLabel: string;
  targetInstance?: HandoffTargetInstance | null;
  status: HandoffStatus;
  summary: string;
  detail?: string | null;
  sha256?: string | null;
  resultRef?: HandoffResultRef | null;
  expiresAt?: string | null;
  createdAt: string;
  updatedAt: string;
  idempotencyKey?: string | null;
  auditTrail: HandoffAuditEntry[];
}

const LOCAL_MIRROR_STORAGE_KEY = 'dcc_buddy_durable_handoffs_v1';
const MAX_LOCAL_MIRROR_RECORDS = 60;

export function normalizeHandoffStatus(raw?: string | null): HandoffStatus {
  switch ((raw ?? '').trim().toLowerCase()) {
    case 'queued':
    case 'pending':
      return 'queued';
    case 'delivered_to_inbox':
    case 'delivered':
      return 'delivered_to_inbox';
    case 'running':
    case 'in_progress':
    case 'active':
      return 'running';
    case 'waiting_for_input':
    case 'waiting':
    case 'needs_input':
    case 'awaiting_approval':
      return 'waiting_for_input';
    case 'completed':
    case 'done':
    case 'succeeded':
      return 'completed';
    case 'expired':
      return 'expired';
    case 'revoked':
      return 'revoked';
    case 'cancelled':
    case 'canceled':
    case 'stopped':
      return 'cancelled';
    case 'failed':
    case 'error':
      return 'failed';
    default:
      return 'queued';
  }
}

/** True when the handoff only proved delivery to an inbox and NOT target execution. */
export function isHandoffDeliveredOnly(record: Pick<DurableHandoffRecord, 'status'>): boolean {
  return record.status === 'delivered_to_inbox';
}

/** True ONLY when the target explicitly completed execution. Never true for inbox delivery, expired, or revoked. */
export function isHandoffSuccessful(record: Pick<DurableHandoffRecord, 'status'>): boolean {
  return record.status === 'completed';
}

/** True when the backing instance grant expired or was revoked. */
export function isHandoffGrantInvalid(record: Pick<DurableHandoffRecord, 'status'>): boolean {
  return record.status === 'expired' || record.status === 'revoked';
}

function isTauriRuntime(): boolean {
  return (
    typeof window !== 'undefined' &&
    Boolean((window as unknown as Record<string, unknown>).__TAURI_INTERNALS__)
  );
}

async function invokeTauri<T>(cmd: string, args?: Record<string, unknown>): Promise<T | null> {
  if (!isTauriRuntime()) return null;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    return await invoke<T>(cmd, args);
  } catch {
    return null;
  }
}

function readLocalMirror(): DurableHandoffRecord[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(LOCAL_MIRROR_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map(normalizeRawRecord).filter((r): r is DurableHandoffRecord => r !== null);
  } catch {
    return [];
  }
}

function writeLocalMirror(records: DurableHandoffRecord[]): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(
      LOCAL_MIRROR_STORAGE_KEY,
      JSON.stringify(records.slice(0, MAX_LOCAL_MIRROR_RECORDS)),
    );
  } catch {
    // Ignore quota failures.
  }
}

function normalizeRawRecord(raw: unknown): DurableHandoffRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const handoffId = String(obj.handoffId ?? obj.handoff_id ?? obj.id ?? '').trim();
  if (!handoffId) return null;

  const kindRaw = String(obj.kind ?? 'delegated').trim().toLowerCase();
  const kind: HandoffKind = kindRaw === 'cross_host' ? 'cross_host' : 'delegated';
  const status = normalizeHandoffStatus(String(obj.status ?? 'queued'));

  // Cross-host handoffs are strictly read-only; never allow a write claim.
  const readOnly = kind === 'cross_host' ? true : Boolean(obj.readOnly ?? obj.read_only ?? false);

  const auditRaw = Array.isArray(obj.auditTrail ?? obj.audit_trail)
    ? ((obj.auditTrail ?? obj.audit_trail) as unknown[])
    : [];
  const auditTrail: HandoffAuditEntry[] = auditRaw
    .map((entry): HandoffAuditEntry | null => {
      if (!entry || typeof entry !== 'object') return null;
      const e = entry as Record<string, unknown>;
      return {
        fromStatus:
          e.fromStatus || e.from_status
            ? normalizeHandoffStatus(String(e.fromStatus ?? e.from_status))
            : null,
        toStatus: normalizeHandoffStatus(String(e.toStatus ?? e.to_status ?? status)),
        reason: String(e.reason ?? ''),
        at: String(e.at ?? ''),
      };
    })
    .filter((e): e is HandoffAuditEntry => e !== null);

  const now = new Date().toISOString();
  const resultRefRaw = (obj.resultRef ?? obj.result_ref) as Record<string, unknown> | null | undefined;
  const resultRef: HandoffResultRef | null =
    resultRefRaw && typeof resultRefRaw === 'object'
      ? {
          kind: (resultRefRaw.kind as HandoffResultRef['kind']) || (kind === 'cross_host' ? 'handoff_snapshot' : 'subagent_session'),
          sessionId: typeof resultRefRaw.sessionId === 'string'
            ? resultRefRaw.sessionId
            : typeof resultRefRaw.session_id === 'string'
              ? resultRefRaw.session_id
              : undefined,
          parentSessionId: typeof resultRefRaw.parentSessionId === 'string'
            ? resultRefRaw.parentSessionId
            : typeof resultRefRaw.parent_session_id === 'string'
              ? resultRefRaw.parent_session_id
              : undefined,
          messageId: typeof resultRefRaw.messageId === 'string'
            ? resultRefRaw.messageId
            : typeof resultRefRaw.message_id === 'string'
              ? resultRefRaw.message_id
              : undefined,
          eventId: typeof resultRefRaw.eventId === 'string'
            ? resultRefRaw.eventId
            : typeof resultRefRaw.event_id === 'string'
              ? resultRefRaw.event_id
              : undefined,
          handoffId: typeof resultRefRaw.handoffId === 'string'
            ? resultRefRaw.handoffId
            : typeof resultRefRaw.handoff_id === 'string'
              ? resultRefRaw.handoff_id
              : undefined,
          contextId: typeof resultRefRaw.contextId === 'string'
            ? resultRefRaw.contextId
            : typeof resultRefRaw.context_id === 'string'
              ? resultRefRaw.context_id
              : undefined,
          sha256: typeof resultRefRaw.sha256 === 'string' ? resultRefRaw.sha256 : undefined,
          readOnly: kind === 'cross_host' ? true : Boolean(resultRefRaw.readOnly ?? resultRefRaw.read_only ?? false),
        }
      : null;

  const targetInstanceRaw = (obj.targetInstance ?? obj.target_instance) as Record<string, unknown> | null | undefined;
  const targetInstance: HandoffTargetInstance | null =
    targetInstanceRaw && typeof targetInstanceRaw === 'object'
      ? {
          dccType: typeof targetInstanceRaw.dccType === 'string'
            ? targetInstanceRaw.dccType
            : typeof targetInstanceRaw.dcc_type === 'string'
              ? targetInstanceRaw.dcc_type
              : undefined,
          instanceId: typeof targetInstanceRaw.instanceId === 'string'
            ? targetInstanceRaw.instanceId
            : typeof targetInstanceRaw.instance_id === 'string'
              ? targetInstanceRaw.instance_id
              : undefined,
          pid: typeof targetInstanceRaw.pid === 'number' ? targetInstanceRaw.pid : undefined,
        }
      : null;

  return {
    handoffId,
    rootId: String(obj.rootId ?? obj.root_id ?? handoffId),
    parentHandoffId:
      typeof (obj.parentHandoffId ?? obj.parent_handoff_id) === 'string'
        ? String(obj.parentHandoffId ?? obj.parent_handoff_id)
        : null,
    depth: Number(obj.depth ?? 0) || 0,
    kind,
    readOnly,
    sourceSessionId: String(obj.sourceSessionId ?? obj.source_session_id ?? ''),
    sourceRunId:
      typeof (obj.sourceRunId ?? obj.source_run_id) === 'string'
        ? String(obj.sourceRunId ?? obj.source_run_id)
        : null,
    sourceInstanceId:
      typeof (obj.sourceInstanceId ?? obj.source_instance_id) === 'string'
        ? String(obj.sourceInstanceId ?? obj.source_instance_id)
        : null,
    sourceLabel: String(obj.sourceLabel ?? obj.source_label ?? 'Main Conversation'),
    targetAgentId:
      typeof (obj.targetAgentId ?? obj.target_agent_id) === 'string'
        ? String(obj.targetAgentId ?? obj.target_agent_id)
        : null,
    targetInstanceId:
      typeof (obj.targetInstanceId ?? obj.target_instance_id) === 'string'
        ? String(obj.targetInstanceId ?? obj.target_instance_id)
        : null,
    targetLabel: String(
      obj.targetLabel ?? obj.target_label ?? obj.targetAgentId ?? obj.target_agent_id ?? 'Target',
    ),
    targetInstance,
    status,
    summary: String(obj.summary ?? ''),
    detail: typeof obj.detail === 'string' ? obj.detail : null,
    sha256: typeof obj.sha256 === 'string' ? obj.sha256 : null,
    resultRef,
    expiresAt:
      typeof (obj.expiresAt ?? obj.expires_at) === 'string'
        ? String(obj.expiresAt ?? obj.expires_at)
        : null,
    createdAt: String(obj.createdAt ?? obj.created_at ?? now),
    updatedAt: String(obj.updatedAt ?? obj.updated_at ?? now),
    idempotencyKey:
      typeof (obj.idempotencyKey ?? obj.idempotency_key) === 'string'
        ? String(obj.idempotencyKey ?? obj.idempotency_key)
        : null,
    auditTrail,
  };
}

/** Convert a live CueMesh subagent summary into a durable delegated handoff record. */
export function subagentToDurableHandoff(
  parentSessionId: string,
  child: SubagentChildSummary,
): DurableHandoffRecord {
  const status = normalizeHandoffStatus(child.status);
  const handoffId = `subagent:${parentSessionId}:${child.session_id}`;
  const ts = new Date().toISOString();
  return {
    handoffId,
    rootId: handoffId,
    parentHandoffId: null,
    depth: 1,
    kind: 'delegated',
    readOnly: false,
    sourceSessionId: parentSessionId,
    sourceRunId: child.run_id ?? null,
    sourceInstanceId: null,
    sourceLabel: 'Main Conversation',
    targetAgentId: child.agent_id,
    targetInstanceId: null,
    targetLabel: child.label || child.agent_id,
    targetInstance: null,
    status,
    summary: child.role ? `${child.label} (${child.role})` : child.label || child.agent_id,
    detail: child.actual_model || child.requested_model || null,
    sha256: null,
    resultRef: {
      kind: 'subagent_session',
      sessionId: child.session_id,
      parentSessionId,
    },
    expiresAt: null,
    createdAt: ts,
    updatedAt: ts,
    idempotencyKey: handoffId,
    auditTrail: [
      {
        fromStatus: null,
        toStatus: status,
        reason: 'subagent_delegation',
        at: ts,
      },
    ],
  };
}

/**
 * Merge records from CueMesh, Tauri SQLite ledger, and local mirror.
 * Never promotes an `expired` or `revoked` grant record to `completed`.
 */
export function mergeDurableHandoffs(
  ...sources: ReadonlyArray<ReadonlyArray<DurableHandoffRecord>>
): DurableHandoffRecord[] {
  const byId = new Map<string, DurableHandoffRecord>();

  for (const list of sources) {
    for (const incoming of list) {
      const existing = byId.get(incoming.handoffId);
      if (!existing) {
        byId.set(incoming.handoffId, incoming);
        continue;
      }
      // Expired or revoked grants are authoritative fail-closed terminal states.
      if (isHandoffGrantInvalid(existing) && isHandoffSuccessful(incoming)) {
        continue;
      }
      if (isHandoffGrantInvalid(incoming) && isHandoffSuccessful(existing)) {
        byId.set(incoming.handoffId, incoming);
        continue;
      }
      const existingTime = Date.parse(existing.updatedAt) || 0;
      const incomingTime = Date.parse(incoming.updatedAt) || 0;
      if (incomingTime >= existingTime) {
        byId.set(incoming.handoffId, {
          ...existing,
          ...incoming,
          readOnly: existing.kind === 'cross_host' || incoming.kind === 'cross_host' ? true : incoming.readOnly,
          auditTrail:
            incoming.auditTrail.length >= existing.auditTrail.length
              ? incoming.auditTrail
              : existing.auditTrail,
        });
      }
    }
  }

  return Array.from(byId.values()).sort((a, b) => {
    const ta = Date.parse(a.updatedAt) || 0;
    const tb = Date.parse(b.updatedAt) || 0;
    return tb - ta;
  });
}

async function fetchCueMeshHandoffApi(sessionId: string): Promise<DurableHandoffRecord[]> {
  if (!sessionId.trim()) return [];
  try {
    const origin = cuemeshClient.getBaseUrl().replace(/\/$/, '');
    const resp = await fetch(
      `${origin}/api/v1/sessions/${encodeURIComponent(sessionId)}/handoffs`,
      { credentials: 'include', headers: { Accept: 'application/json' } },
    );
    if (!resp.ok) return [];
    const data = (await resp.json()) as { handoffs?: unknown[] };
    if (!Array.isArray(data?.handoffs)) return [];
    return data.handoffs
      .map(normalizeRawRecord)
      .filter((r): r is DurableHandoffRecord => r !== null);
  } catch {
    return [];
  }
}

/** Persist a delegated record into Desktop's SQLite ledger when running in Tauri. */
async function persistDelegatedToDesktopLedger(record: DurableHandoffRecord): Promise<void> {
  if (record.kind !== 'delegated' || !record.targetAgentId) return;
  await invokeTauri('upsert_delegated_handoff', {
    input: {
      handoffId: record.handoffId,
      rootId: record.rootId,
      parentHandoffId: record.parentHandoffId ?? null,
      depth: record.depth,
      sourceSessionId: record.sourceSessionId,
      sourceRunId: record.sourceRunId ?? null,
      sourceLabel: record.sourceLabel,
      targetAgentId: record.targetAgentId,
      targetLabel: record.targetLabel,
      targetInstance: record.targetInstance ?? null,
      status: record.status,
      summary: record.summary,
      detail: record.detail ?? null,
      resultRef: record.resultRef ?? null,
      idempotencyKey: record.idempotencyKey ?? record.handoffId,
      reason: 'synced_from_cuemesh_subagent',
    },
  });
}

/**
 * Load durable delegated and read-only cross-host handoffs for a conversation session.
 */
export async function fetchDurableHandoffs(
  sessionId?: string | null,
  options?: { includeCrossHost?: boolean; limit?: number },
): Promise<DurableHandoffRecord[]> {
  const sid = (sessionId ?? '').trim();
  const includeCrossHost = options?.includeCrossHost ?? true;
  const limit = options?.limit ?? 40;

  const [cuemeshHandoffs, subagentResp, tauriRecords] = await Promise.all([
    sid ? fetchCueMeshHandoffApi(sid) : Promise.resolve<DurableHandoffRecord[]>([]),
    sid ? listSessionSubagents(sid).catch(() => ({ children: [] as SubagentChildSummary[] })) : Promise.resolve({ children: [] as SubagentChildSummary[] }),
    invokeTauri<unknown[]>('list_durable_handoffs', {
      sessionId: sid || null,
      includeCrossHost,
      limit,
    }),
  ]);

  const subagentChildren = Array.isArray(subagentResp?.children) ? subagentResp.children : [];
  const delegatedFromSubagents = sid
    ? subagentChildren.map((child) => subagentToDurableHandoff(sid, child))
    : [];

  // Mirror newly observed delegated handoffs into Desktop's durable SQLite ledger in background.
  if (delegatedFromSubagents.length > 0) {
    for (const rec of delegatedFromSubagents) {
      void persistDelegatedToDesktopLedger(rec);
    }
  }

  const desktopRecords = Array.isArray(tauriRecords)
    ? tauriRecords.map(normalizeRawRecord).filter((r): r is DurableHandoffRecord => r !== null)
    : [];

  const localMirror = readLocalMirror().filter(
    (rec) => !sid || rec.sourceSessionId === sid || (includeCrossHost && rec.kind === 'cross_host'),
  );

  const merged = mergeDurableHandoffs(
    localMirror,
    desktopRecords,
    delegatedFromSubagents,
    cuemeshHandoffs,
  ).slice(0, limit);

  if (merged.length > 0) {
    const allLocal = mergeDurableHandoffs(readLocalMirror(), merged);
    writeLocalMirror(allLocal);
  }

  return merged;
}
