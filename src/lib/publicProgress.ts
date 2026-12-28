import type { CueMeshPromptEvent } from '../api/cuemeshClient';
import type { ExecutionStep } from '../types/workbench';

export interface PublicProgressContext {
  sessionId: string;
  runId: string;
  attempt: number;
}

export interface PublicProgressIdentity {
  sessionId: string;
  runId: string;
  attempt: number;
  seq: number;
}

/** The store-owned structural extension for a verified public progress step. */
export type PublicProgressExecutionStep = ExecutionStep & {
  publicProgress: PublicProgressIdentity;
};

type PublicProgressEvent = Pick<CueMeshPromptEvent, 'event_type' | 'session_id' | 'seq' | 'data'>;

const unsafeSummary = /(?:authorization|bearer|token|password|secret|credential|api[_-]?key|private|reasoning|thought|payload)/i;
const pathLike = /(?:[a-z]:[\\/]|\\\\|(?:^|\s)~?[\\/][\w.-]+|(?:^|\s)--?[\w-]+(?:[=\s]|$))/;
const parameterLike = /(?:^|\s)(?:args?|parameters?|options?)\s*[:=]/i;

function isSafeId(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 256;
}

function isSafeSequence(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/**
 * Accept only the explicit public CueMesh contract. This intentionally fails
 * closed for summaries that look like reasoning, parameters, paths or grants.
 */
function safeSummary(value: unknown): string | undefined {
  if (typeof value !== 'string') return;
  const summary = value.trim();
  if (!summary || summary.length > 240 || /[\u0000-\u001f\u007f]/.test(summary)) return;
  if (unsafeSummary.test(summary) || pathLike.test(summary) || parameterLike.test(summary)) return;
  if (/[{}[\]]/.test(summary) || /https?:\/\//i.test(summary)) return;
  return summary;
}

function publicProgressKey(identity: PublicProgressIdentity): string {
  return [identity.sessionId, identity.runId, identity.attempt, identity.seq]
    .map(value => encodeURIComponent(String(value))).join(':');
}

function progressStatus(value: unknown): Pick<ExecutionStep, 'status' | 'cancelled'> {
  if (value === 'failed' || value === 'error') return { status: 'failed' };
  if (value === 'cancelled' || value === 'canceled') return { status: 'done', cancelled: true };
  if (value === 'done' || value === 'completed' || value === 'success') return { status: 'done' };
  return { status: 'running' };
}

/** Convert one real prompt.progress event into a safe step for the existing feed. */
export function publicProgressStep(
  event: PublicProgressEvent,
  context: PublicProgressContext,
): PublicProgressExecutionStep | undefined {
  if (event.event_type !== 'prompt.progress' || event.session_id !== context.sessionId) return;
  const data = event.data as Record<string, unknown> | undefined;
  if (!data || data.visibility !== 'public' || data.run_id !== context.runId ||
      data.attempt !== context.attempt || !isSafeSequence(event.seq)) return;
  const summary = safeSummary(data.summary);
  if (!summary) return;
  const identity = { sessionId: context.sessionId, runId: context.runId,
    attempt: context.attempt, seq: event.seq };
  return {
    id: `step_public_progress_${publicProgressKey(identity)}`,
    status: progressStatus(data.status).status,
    cancelled: progressStatus(data.status).cancelled,
    text: summary,
    toolName: 'public_progress',
    publicProgress: identity,
  };
}

export function isPublicProgressStep(step: ExecutionStep): step is PublicProgressExecutionStep {
  const identity = (step as Partial<PublicProgressExecutionStep>).publicProgress;
  return Boolean(identity && isSafeId(identity.sessionId) && isSafeId(identity.runId) &&
    Number.isSafeInteger(identity.attempt) && identity.attempt >= 0 &&
    Number.isSafeInteger(identity.seq) && identity.seq >= 0);
}

export function publicProgressLabel(step: ExecutionStep): string | undefined {
  return isPublicProgressStep(step) ? safeSummary(step.text) : undefined;
}

function compareProgress(left: PublicProgressExecutionStep, right: PublicProgressExecutionStep): number {
  return left.publicProgress.seq - right.publicProgress.seq ||
    left.publicProgress.attempt - right.publicProgress.attempt ||
    left.publicProgress.runId.localeCompare(right.publicProgress.runId);
}

/**
 * Add a raw event batch to the existing step feed. Event identity, rather than
 * text, controls deduplication, so equal summaries from different events remain.
 */
export function mergePublicProgressSteps(
  steps: readonly ExecutionStep[],
  events: readonly PublicProgressEvent[],
  context: PublicProgressContext,
): ExecutionStep[] {
  const next = [...steps];
  const known = new Set(next.filter(isPublicProgressStep).map(step => publicProgressKey(step.publicProgress)));
  const additions = events.map(event => publicProgressStep(event, context))
    .filter((step): step is PublicProgressExecutionStep => Boolean(step))
    .sort(compareProgress)
    .filter(step => {
      const key = publicProgressKey(step.publicProgress);
      if (known.has(key)) return false;
      known.add(key);
      return true;
    });
  for (const step of additions) {
    const insertBefore = next.findIndex(candidate => isPublicProgressStep(candidate) && compareProgress(candidate, step) > 0);
    if (insertBefore < 0) next.push(step);
    else next.splice(insertBefore, 0, step);
  }
  return next;
}
