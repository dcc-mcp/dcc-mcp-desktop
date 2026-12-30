import { invoke } from '@tauri-apps/api/core';
import { logTelemetry } from '../lib/telemetryLogger';
import { isDraftThreadId } from '../lib/threadLifecycle';
import { isTauriShell } from '../platform/platformAdapter';
import type { CueMeshClient, CueMeshRunRecord } from './cuemeshClient';

export type EngineId = 'claude-code' | 'codex';

export interface EngineOption {
  engine_id: EngineId;
  fingerprint: string;
  revision: string;
  available: boolean;
  models: { value: string; label: string }[];
  reason?: string;
}

export interface EngineOptions {
  agent_id: string;
  session_id: string | null;
  current_engine: EngineId | 'other';
  execution_required: boolean;
  engines: EngineOption[];
}

export interface EngineExecution {
  engine_id: EngineId;
  agent_id: string;
  session_id: string;
  revision: string;
  confirmed: true;
  context: 'none' | 'recent';
}

export type EngineRunOptions = {
  model: string;
  execution: EngineExecution;
};

/** Admission evidence only. Native confirmation belongs to the run's accepted event. */
export interface EngineExecutionReceipt {
  engine_id: EngineId;
  model: string;
  context: EngineExecution['context'];
  revision: string;
}

export class EngineSelectionError extends Error {
  constructor(readonly code: 'stale' | 'denied' | 'not-confirmed', readonly status = 0) {
    super('Engine selection ' + code + (status ? ' (HTTP ' + status + ')' : ''));
    this.name = 'EngineSelectionError';
  }
}

type Connection = Pick<CueMeshClient, 'getBaseUrl' | 'getConnectionRevision' | 'getAuthHeaders'>;

function requireValid(condition: unknown): asserts condition {
  if (!condition) throw new EngineSelectionError('not-confirmed');
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function text(value: unknown, max: number): value is string {
  return typeof value === 'string' && !!value && value === value.trim() && value.length <= max &&
    !/[\x00-\x1f\x7f\ud800-\udfff]/u.test(value);
}

function identifier(value: unknown): value is string {
  return text(value, 256) && value !== '.' && value !== '..' && !/[/\\?#%]/.test(value);
}

function engine(value: unknown): value is EngineId {
  return value === 'codex' || value === 'claude-code';
}

function modelId(value: unknown): value is string {
  return text(value, 128) && !/^(default|auto)$/i.test(value) && !value.startsWith('-') &&
    /^[a-zA-Z0-9_.:/@\[\]-]+$/.test(value);
}

function revisionId(value: unknown): value is string {
  return text(value, 96) && /^[\x21-\x7e]+$/.test(value);
}

function parseRow(raw: unknown): EngineOption {
  requireValid(record(raw));
  const { engine_id, revision, fingerprint, available, models, reason } = raw;
  requireValid(engine(engine_id) && typeof available === 'boolean' && Array.isArray(models));
  requireValid(revisionId(revision) || (!available && revision === ''));
  requireValid(text(fingerprint, 512) || (!available && fingerprint === ''));
  requireValid(reason == null || (typeof reason === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(reason)));
  requireValid(models.length <= 256 && (!available || models.length > 0));
  const seen = new Set<string>();
  const choices = models.map(item => {
    requireValid(record(item) && modelId(item.value) && text(item.label, 256) && !seen.has(item.value));
    seen.add(item.value);
    return { value: item.value, label: item.label };
  });
  return { engine_id, revision, fingerprint, available, models: choices, ...(typeof reason === 'string' && { reason }) };
}

function statusError(status: number): EngineSelectionError {
  if (status === 401 || status === 403) return new EngineSelectionError('denied', status);
  if ([409, 410, 412, 423].includes(status)) return new EngineSelectionError('stale', status);
  return new EngineSelectionError('not-confirmed', status);
}

const missing = Symbol('legacy engine route');
type Send = { key: string; body: object };

// The shared HTTP logger includes exception text, which can contain a whole
// offer. Keep the same native command and emit only operation and status here.
async function engineFetch(client: Connection, url: string, signal?: AbortSignal, send?: Send) {
  const method = send ? 'POST' : 'GET';
  const headers = { Accept: 'application/json', ...client.getAuthHeaders(),
    ...(send && { 'Content-Type': 'application/json', 'Idempotency-Key': send.key }) };
  const body = send ? JSON.stringify(send.body) : undefined;
  if (isTauriShell() && url.startsWith('http:')) {
    const reply = await invoke<{ status: number; body: string }>('cuemesh_workbench_fetch', {
      url, method, headers, body: body ?? null,
    });
    return new Response([204, 205, 304].includes(reply.status) ? null : reply.body, { status: reply.status });
  }
  return globalThis.fetch(url, { method, headers, body, credentials: 'include', cache: 'no-store', redirect: 'error', signal });
}

/** A request stays on the selected connection. Never read or forward a rejection body. */
async function request(
  client: Connection, path: string, signal?: AbortSignal, send?: Send,
): Promise<unknown> {
  const generation = client.getConnectionRevision();
  const current = () => !signal?.aborted && generation === client.getConnectionRevision();
  if (!current()) throw new EngineSelectionError('stale');
  let status = 0;
  try {
    const base = new URL(client.getBaseUrl());
    const local = ['http:', 'https:'].includes(base.protocol) &&
      ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname);
    if (!local || base.pathname !== '/' || base.username || base.password || base.search || base.hash) {
      throw new EngineSelectionError('denied');
    }
    const url = base.origin + '/api/v1/' + path;
    const res = await engineFetch(client, url, signal, send);
    status = res.status;
    if (!current()) throw new EngineSelectionError('stale');
    if (res.redirected || (res.url && res.url !== url)) throw new EngineSelectionError('not-confirmed', status);
    if (!send && status === 404 && path.startsWith('agents/')) return missing;
    if (!res.ok) throw statusError(status);
    const payload: unknown = await res.json();
    if (!current()) throw new EngineSelectionError('stale');
    return payload;
  } catch (error) {
    if (!current()) throw new EngineSelectionError('stale');
    if (error instanceof EngineSelectionError) throw error;
    throw new EngineSelectionError('not-confirmed', status);
  } finally {
    const ok = status >= 200 && status < 300;
    logTelemetry({ category: 'http', action: send ? 'engine.run.start'
      : path.startsWith('agents/') ? 'engine.options.read' : 'engine.run.read', status, ok, level: ok ? 'debug' : 'warn' });
  }
}

export async function readEngineOptions(
  client: Connection, agentId: string, sessionId?: string, signal?: AbortSignal,
): Promise<EngineOptions | null> {
  requireValid(identifier(agentId) && (sessionId === undefined || (identifier(sessionId) && !isDraftThreadId(sessionId))));
  const suffix = sessionId === undefined ? '' : '?session_id=' + encodeURIComponent(sessionId);
  const raw = await request(client, 'agents/' + encodeURIComponent(agentId) + '/engine-options' + suffix, signal);
  if (raw === missing) return null;
  requireValid(record(raw));
  if (raw.agent_id !== agentId || (raw.session_id ?? null) !== (sessionId ?? null)) throw new EngineSelectionError('stale');
  const { current_engine, execution_required } = raw;
  requireValid((engine(current_engine) || current_engine === 'other') &&
    typeof execution_required === 'boolean' && Array.isArray(raw.engines));
  const engines = raw.engines.map(parseRow);
  requireValid(new Set(engines.map(row => row.engine_id)).size === engines.length);
  return { agent_id: agentId, session_id: sessionId ?? null, current_engine, execution_required, engines };
}

/** A preflight is scoped to the current loopback connection and editor. It
 * cannot authorize a future tool call. Do not send chat content or paths. */
export async function confirmDccRuntime(
  client: Connection, agentId: string, protocol: string,
  target: { app: string; id: string; pid?: number }, signal?: AbortSignal,
) {
  if (!identifier(agentId) || !['claude-cli', 'codex-app-server'].includes(protocol) ||
      !['maya', '3dsmax', 'houdini', 'blender', 'unreal'].includes(target.app) ||
      !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(target.id) ||
      !target.pid || !Number.isSafeInteger(target.pid) || target.pid < 1 || target.pid > 0xffffffff) return false;
  const params = new URLSearchParams({ app: target.app, instance_id: target.id, host_pid: String(target.pid) });
  const reply = await request(client, 'agents/' + encodeURIComponent(agentId) + '/dcc-runtime?' + params, signal);
  return record(reply) && reply.agent_id === agentId && reply.app === target.app &&
    reply.instance_id === target.id && reply.host_pid === target.pid &&
    reply.protocol === protocol && reply.scope === 'bound-read';
}

const executionFields = new Set(['engine_id', 'agent_id', 'session_id', 'revision', 'confirmed', 'context']);

/** Snapshot only exact v1 fields. A misspelled or incompatible field cannot turn into a default run. */
export function engineRunOptions(
  source: Readonly<Record<string, unknown>>, owner?: { agentId?: string; sessionId?: string },
): EngineRunOptions {
  const { model, execution } = source;
  requireValid(Object.keys(source).length === 2 && Object.hasOwn(source, 'model') && Object.hasOwn(source, 'execution') &&
    modelId(model));
  requireValid(record(execution) && Object.keys(execution).length === executionFields.size &&
    Object.keys(execution).every(k => executionFields.has(k)));
  const { engine_id, agent_id, session_id, revision, confirmed, context } = execution;
  requireValid(engine(engine_id) && identifier(agent_id) && identifier(session_id) && !isDraftThreadId(session_id) &&
    revisionId(revision) && confirmed === true && (context === 'none' || context === 'recent'));
  if (owner && (owner.sessionId !== session_id || owner.agentId !== agent_id)) throw new EngineSelectionError('stale');
  return { model, execution: { engine_id, agent_id, session_id, revision, confirmed, context } };
}

interface RunOwner {
  agentId?: string;
  sessionId?: string;
  content: string;
  context?: Record<string, unknown>;
  source?: string;
  lane?: string;
  parentRunId?: string;
  dccLock?: string;
}

interface Admission {
  generation: number;
  options: EngineRunOptions;
  digest: Promise<string | null>;
  runId?: string;
  pending: boolean;
}

// Only a deliberate same-key call can recover a known admission. Keep neither
// prompt text nor credentials, and never manufacture a successful response.
const admissions = new WeakMap<Connection, Map<string, Admission>>();

function admissionForRun(client: Connection, runId: string): Admission | undefined {
  if (!runId) return;
  const generation = client.getConnectionRevision();
  for (const entry of admissions.get(client)?.values() ?? []) {
    if (entry.generation === generation && entry.runId === runId) return entry;
  }
}

async function requestDigest(path: string, body: object): Promise<string | null> {
  try {
    const wire = new TextEncoder().encode(JSON.stringify([path, body]));
    const digest = await globalThis.crypto.subtle.digest('SHA-256', wire);
    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  } catch {
    // An unavailable digest disables explicit replays, not a new single submission.
    return null;
  }
}

function checkOwnerFields(value: Record<string, unknown>, agent: string, session: string) {
  requireValid((value.agent_id === undefined || value.agent_id === agent) &&
    (value.session_id === undefined || value.session_id === session));
}

function verifiedRun(raw: unknown, expected?: EngineRunOptions, runId?: string): CueMeshRunRecord {
  requireValid(record(raw) && identifier(raw.id) && (runId === undefined || raw.id === runId) &&
    identifier(raw.session_id) && !isDraftThreadId(raw.session_id) && identifier(raw.agent_id) &&
    text(raw.status, 64) && /^[a-z][a-z0-9_-]*$/.test(raw.status));
  const admitted = raw.execution;
  requireValid(record(admitted));
  const { engine_id, model, context, revision } = admitted;
  requireValid(engine(engine_id) && modelId(model) && (context === 'none' || context === 'recent') && revisionId(revision));
  requireValid((raw.max_attempts === undefined || raw.max_attempts === 1) &&
    (raw.attempts === undefined || raw.attempts === 1 || (raw.attempts === 0 && raw.status !== 'completed')));
  checkOwnerFields(admitted, raw.agent_id, raw.session_id);
  requireValid((raw.personal_session_id === undefined || raw.personal_session_id === raw.session_id) &&
    (raw.lane_id === undefined || identifier(raw.lane_id)) && raw.dcc_lock == null);
  if (expected) {
    const selected = expected.execution;
    requireValid(raw.session_id === selected.session_id && raw.agent_id === selected.agent_id &&
      engine_id === selected.engine_id && model === expected.model &&
      context === selected.context && revision === selected.revision);
  }
  if (raw.options != null) {
    requireValid(record(raw.options) && (raw.options.model === undefined || raw.options.model === model));
    const nested = raw.options.execution;
    if (nested != null) {
      requireValid(record(nested) && nested.engine_id === engine_id && nested.revision === revision &&
        nested.context === context && (nested.confirmed === undefined || nested.confirmed === true));
      checkOwnerFields(nested, raw.agent_id, raw.session_id);
    }
  }
  // Do not propagate the launch envelope, prompt, provider arguments or error text.
  return {
    id: raw.id, session_id: raw.session_id, agent_id: raw.agent_id, status: raw.status,
    ...(raw.personal_session_id !== undefined && { personal_session_id: raw.session_id }),
    ...(raw.lane_id !== undefined && { lane_id: raw.lane_id }),
    ...(raw.dcc_lock === null && { dcc_lock: null }),
    ...(typeof raw.output === 'string' && { output: raw.output }),
    ...(raw.error != null && { error: 'Engine run failed' }),
    ...(record(raw.options) && raw.options.model === model && { options: { model } }),
    execution: { engine_id, model, context, revision },
  };
}

export function checkStandardRun<T extends CueMeshRunRecord>(run: T): T {
  const options: unknown = run?.options;
  requireValid(record(run) && run.execution == null && !(record(options) && options.execution != null));
  return run;
}

export function readAdmittedRun(client: Connection, id: string, signal?: AbortSignal): Promise<CueMeshRunRecord> | undefined {
  const generation = client.getConnectionRevision();
  const expected = admissionForRun(client, id)?.options;
  if (!expected) return;
  return request(client, 'runs/' + encodeURIComponent(id), signal).then(raw => {
    if (signal?.aborted || generation !== client.getConnectionRevision()) throw new EngineSelectionError('stale');
    return verifiedRun(raw, expected, id);
  });
}

export function checkRunExecution(client: Connection, run: CueMeshRunRecord, runId?: string): CueMeshRunRecord {
  const expected = admissionForRun(client, runId ?? run?.id)?.options;
  if (run?.execution == null && (!runId || !expected)) return checkStandardRun(run);
  return verifiedRun(run, expected, runId);
}

function textContext(context: RunOwner['context']) {
  if (context === undefined) return;
  if (!record(context) || Object.keys(context).some(key => key !== 'kind' && key !== 'app') ||
      !((context.kind === 'other' && context.app === 'desktop') ||
        (context.kind === 'runtime' && context.app === 'dcc-mcp-desktop'))) {
    throw new EngineSelectionError('denied');
  }
  return { kind: context.kind, app: context.app };
}

/** V1 accepts only explicit text turns. Never detach tools or attachments to make a send fit. */
export async function startEngineRun(
  client: Connection, route: 'session' | 'personal', params: RunOwner, input: EngineRunOptions, key: string,
): Promise<CueMeshRunRecord> {
  requireValid(text(key, 200) && /^[\x21-\x7e]+$/.test(key));
  const options = engineRunOptions(input, params);
  const { agent_id, session_id } = options.execution;
  const personal = route === 'personal';
  if (params.agentId !== agent_id || params.sessionId !== session_id ||
      (personal && session_id !== 'personal_' + agent_id.replace(/[^a-zA-Z0-9_-]/gu, '_'))) {
    throw new EngineSelectionError('stale');
  }
  requireValid(typeof params.content === 'string' && params.content.trim());
  const context = textContext(params.context);
  if (params.dccLock !== undefined || params.parentRunId !== undefined ||
      (params.source !== undefined && params.source !== 'desktop') ||
      (params.lane !== undefined && params.lane !== 'auto' && params.lane !== 'serial')) {
    throw new EngineSelectionError('denied');
  }
  const path = (personal ? 'personal/' + encodeURIComponent(agent_id) : 'sessions/' + encodeURIComponent(session_id)) + '/runs';
  const generation = client.getConnectionRevision();
  const body = {
    content: params.content, options,
    ...(personal && { source: 'desktop', lane: params.lane ?? 'auto' }),
    context: context ?? (personal ? { kind: 'other', app: 'desktop' } : undefined),
  };
  const entries = admissions.get(client) ?? new Map<string, Admission>();
  const prior = entries.get(key);
  if (prior && prior.generation !== generation) throw new EngineSelectionError('stale');
  requireValid(!prior || (!!prior.runId && !prior.pending));
  const digest = requestDigest(path, body);
  const entry = prior ?? { generation, options, digest, pending: false };
  if (!prior) {
    if (entries.size >= 128) {
      const oldest = [...entries].find(([, value]) => !value.pending);
      requireValid(oldest);
      entries.delete(oldest[0]);
    }
    entries.set(key, entry);
    admissions.set(client, entries);
  }
  entry.pending = true;
  try {
    if (prior) {
      const [original, replay] = await Promise.all([prior.digest, digest]);
      requireValid(original && original === replay);
      if (client.getConnectionRevision() !== generation) throw new EngineSelectionError('stale');
    }
    const payload = await request(client, path, undefined, { key, body });
    if (client.getConnectionRevision() !== generation) throw new EngineSelectionError('stale');
    const run = verifiedRun(payload, options, prior?.runId);
    const known = admissionForRun(client, run.id);
    requireValid(!known || known === entry);
    entry.runId = run.id;
    return run;
  } finally {
    entry.pending = false;
  }
}
