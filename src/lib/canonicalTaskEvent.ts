/**
 * Small, transport-neutral receipt contract shared by voice, text, and sidebar
 * surfaces. This module deliberately does not admit, cancel, or retry runs.
 */

export type CanonicalTaskSource = 'voice' | 'text' | 'sidebar' | 'unknown';
export type CanonicalTaskStatus =
  | 'queued'
  | 'running'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'unknown';

export interface CanonicalTaskInstance {
  app?: string;
  id?: string;
  gatewayId?: string;
}

export interface CanonicalTaskReceipt {
  sessionId: string;
  runId: string;
  taskId?: string;
  instance?: CanonicalTaskInstance;
  source: CanonicalTaskSource;
  status: CanonicalTaskStatus;
  phase?: string;
  updatedAt?: string;
  errorClass?: 'admission' | 'routing' | 'execution' | 'transport' | 'unknown';
}

export interface CanonicalTaskEventInput {
  event?: string | null;
  session_id?: string | null;
  sessionId?: string | null;
  run_id?: string | null;
  runId?: string | null;
  task_id?: string | null;
  taskId?: string | null;
  source?: CanonicalTaskSource | string | null;
  status?: string | null;
  phase?: string | null;
  instance?: { app?: string; id?: string; gateway_id?: string; gatewayId?: string } | null;
  updated_at?: string | null;
  updatedAt?: string | null;
  error_class?: CanonicalTaskReceipt['errorClass'] | null;
  errorClass?: CanonicalTaskReceipt['errorClass'] | null;
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

export function canonicalStatus(event: CanonicalTaskEventInput): CanonicalTaskStatus {
  const value = `${event.status ?? ''} ${event.event ?? ''}`.toLowerCase();
  if (/cancel/.test(value)) return 'cancelled';
  if (/complete|success|done|result/.test(value)) return 'completed';
  if (/fail|error/.test(value)) return 'failed';
  if (/queue|admit|pending|wait/.test(value)) return 'queued';
  if (/run|progress|start|delta|milestone/.test(value)) return 'running';
  return 'unknown';
}

export function canonicalTaskReceipt(input: CanonicalTaskEventInput): CanonicalTaskReceipt | null {
  const sessionId = text(input.session_id) ?? text(input.sessionId);
  const runId = text(input.run_id) ?? text(input.runId);
  if (!sessionId || !runId) return null;
  const source = text(input.source);
  const instance = input.instance
    ? {
        app: text(input.instance.app),
        id: text(input.instance.id),
        gatewayId: text(input.instance.gateway_id) ?? text(input.instance.gatewayId),
      }
    : undefined;
  return {
    sessionId,
    runId,
    ...(text(input.task_id) ?? text(input.taskId) ? { taskId: text(input.task_id) ?? text(input.taskId) } : {}),
    ...(instance ? { instance } : {}),
    source: source === 'voice' || source === 'text' || source === 'sidebar' ? source : 'unknown',
    status: canonicalStatus(input),
    ...(text(input.phase) ? { phase: text(input.phase) } : {}),
    ...(text(input.updated_at) ?? text(input.updatedAt) ? { updatedAt: text(input.updated_at) ?? text(input.updatedAt) } : {}),
    ...(input.error_class ?? input.errorClass ? { errorClass: input.error_class ?? input.errorClass ?? 'unknown' } : {}),
  };
}

/** Hang-up ends the voice transport; it must not discard an admitted task receipt. */
export function retainReceiptAfterHangUp(receipt: CanonicalTaskReceipt): CanonicalTaskReceipt {
  return { ...receipt };
}

/** Canonical read-back path; callers decide when/how to fetch it. */
export function canonicalRunLookupPath(runId: string): string {
  const id = text(runId);
  if (!id) throw new Error('runId is required');
  return `/api/v1/runs/${encodeURIComponent(id)}`;
}
