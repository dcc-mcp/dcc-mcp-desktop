import { parseExecutionNode, type ExecutionNode } from './commandReceipts';

export const NODE_PROTOCOL = 'cuemesh.node.v1';

interface Worker {
  id: string;
  instance: string;
  version: string;
}

interface ExecutionBinding extends Worker {
  repository: string;
  directory?: string;
  baseCommit?: string;
  guest?: string;
  mcp?: string;
  dccInstance?: string;
}

export type WorkspaceNode = {
  tenant: string;
  id: string;
  name: string;
  os?: string;
  instance?: string;
  status: 'online' | 'offline' | 'degraded' | 'unknown';
  isLocal: boolean;
  target: ExecutionNode;
  capabilities: string[];
  runtimes: string[];
  worker?: Worker;
};

export type WorkspaceRun = {
  id: string;
  session: string;
  agent: string;
  status: string;
  attempts: number;
  uncertain: boolean;
  execution?: ExecutionBinding;
  localAttempts?: readonly number[];
};

export type WorkspaceTask = WorkspaceRun & {
  node: WorkspaceNode;
  directory?: string;
  dcc?: { app: string; instance: string; pid?: number; file?: string };
};

export function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export function identifier(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 200 &&
    value === value.trim() && value !== '.' && value !== '..' && !/[\x00-\x1f\x7f/\\]/.test(value);
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter(identifier) : [];
}

function workerIdentifier(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(value);
}

function advertisedWorker(row: Record<string, unknown>, caps: string[], target: string): Worker | undefined {
  const claim = (prefix: string) => {
    const values = caps.filter((cap) => cap.startsWith(prefix));
    return values.length === 1 ? values[0].slice(prefix.length) : undefined;
  };
  const instance = claim('execution_instance:');
  const version = claim('runtime_version:');
  if (!caps.includes(NODE_PROTOCOL) || !caps.includes('desktop:headless') ||
      !workerIdentifier(instance) || !workerIdentifier(version)) return;
  if (row.is_local) {
    // The controller's lifetime and the registered local worker's identity are distinct.
    if (target !== 'local') return;
  } else if (row.node_id !== target || row.instance_id !== instance ||
      !/^(ssh|sandbox):/.test(target) || !workerIdentifier(target.slice(target.indexOf(':') + 1))) return;
  return { id: target, instance, version };
}

export function parseWorkspaceNodes(raw: unknown): WorkspaceNode[] {
  if (!record(raw) || raw.ok !== true || !identifier(raw.tenant_id) || !Array.isArray(raw.nodes)) {
    throw new Error('Invalid CueMesh roster');
  }
  const nodes = new Map<string, WorkspaceNode>();
  for (const row of raw.nodes) {
    if (!record(row) || !identifier(row.node_id) || row.tenant_id !== raw.tenant_id ||
        nodes.has(row.node_id) || typeof row.is_local !== 'boolean') throw new Error('Ambiguous CueMesh node');
    const capabilities = strings(row.capabilities);
    const targets = capabilities.filter((s) => s.startsWith('execution_node:'));
    // v0.17.0 identifies the controller by an explicit local-only transport, before
    // execution_node existed. A peer, a missing capability list or an unknown target never qualifies.
    const legacyLocal = row.is_local && Array.isArray(row.transports) && row.transports.length === 1 &&
      row.transports[0] === 'local' && identifier(row.os) && Array.isArray(row.capabilities) &&
      row.capabilities.length === 1 && capabilities[0] === 'os:' + row.os;
    const selector = targets.length === 1 ? targets[0].slice('execution_node:'.length) : legacyLocal ? 'local' : '';
    const worker = advertisedWorker(row, capabilities, selector);
    const target = parseExecutionNode(capabilities.includes(NODE_PROTOCOL) && !worker ? null : selector);
    nodes.set(row.node_id, {
      tenant: row.tenant_id, id: row.node_id,
      name: identifier(row.alias) ? row.alias : identifier(row.node_label) ? row.node_label : row.node_id,
      os: identifier(row.os) ? row.os : undefined,
      instance: identifier(row.instance_id) ? row.instance_id : undefined,
      status: row.status === 'online' || row.status === 'offline' || row.status === 'degraded' ? row.status : 'unknown',
      target, isLocal: row.is_local, capabilities, runtimes: strings(row.runtimes), worker,
    });
  }
  if ([...nodes.values()].filter((n) => n.isLocal).length > 1) throw new Error('Ambiguous local node');
  return [...nodes.values()];
}

export function canInspectNode(node: WorkspaceNode): boolean {
  // A v1 roster is passive. Degraded workers allow inspection of persisted tasks only.
  if (!node.instance || (node.status !== 'online' && !(node.worker && !node.isLocal && node.status === 'degraded'))) return false;
  if (node.isLocal) return node.target.kind === 'local';
  return (node.target.kind === 'remote' || node.target.kind === 'sandbox') && identifier(node.target.id);
}

export function finishedTask(task: WorkspaceRun): boolean {
  return task.status === 'completed' || task.status === 'failed' || task.status === 'cancelled';
}

export function sameNode(a: WorkspaceNode, b: WorkspaceNode): boolean {
  return a.tenant === b.tenant && a.id === b.id && a.instance === b.instance &&
    a.isLocal === b.isLocal && a.target.kind === b.target.kind && a.target.id === b.target.id &&
    a.worker?.id === b.worker?.id && a.worker?.instance === b.worker?.instance && a.worker?.version === b.worker?.version;
}

export function matchesExecution(node: WorkspaceNode, raw: unknown): boolean {
  const target = parseExecutionNode(raw);
  return canInspectNode(node) && target.kind === node.target.kind &&
    (node.isLocal ? !target.id || target.id === node.id :
      node.worker && record(raw) ? target.id === node.worker.id : target.id === node.target.id);
}

function opaquePath(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 4096 && !!value.trim() && !/[\x00-\x1f\x7f]/.test(value);
}

function executionBinding(raw: Record<string, unknown>, node: WorkspaceNode): ExecutionBinding | undefined {
  const worker = node.worker;
  const context = raw.context;
  if (!worker || !record(context) || !record(context.node_binding) ||
      raw.source !== 'mesh' || raw.agent_id !== 'node_execution' || raw.attempts !== 1 ||
      !/^node_[a-fA-F0-9]{32}$/.test(String(raw.id)) || raw.session_id !== 'session_' + raw.id ||
      (raw.worker_id != null && raw.worker_id !== worker.id)) return;
  const binding = context.node_binding;
  const workspace = context.workspace;
  const guest = context.sandbox_guest_id;
  if (binding.node_id !== worker.id || binding.instance_id !== worker.instance ||
      binding.runtime_version !== worker.version || !opaquePath(binding.repository) ||
      (workspace != null && (!record(workspace) || !opaquePath(workspace.cwd) || !identifier(workspace.base_commit))) ||
      (raw.workspace != null && (!record(raw.workspace) || !record(workspace) ||
        raw.workspace.cwd !== workspace.cwd || raw.workspace.base_commit !== workspace.base_commit)) ||
      (raw.execution_dir != null && (!record(workspace) || raw.execution_dir !== workspace.cwd)) ||
      (guest != null && (node.target.kind !== 'sandbox' || !workerIdentifier(guest)))) return;
  for (const row of [raw, context, binding]) {
    if ((row.execution_node != null && row.execution_node !== worker.id) ||
        (row.resolved_node_id != null && row.resolved_node_id !== worker.id) ||
        (row.resolved_instance_id != null && row.resolved_instance_id !== worker.instance) ||
        (row.local_fallback !== undefined && row.local_fallback !== false)) return;
  }
  const endpoint = binding.mcp_endpoint;
  if (endpoint != null) {
    const port = typeof endpoint === 'string' && /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/mcp$/.exec(endpoint);
    if (!port || Number(port[1]) > 65535) return;
  }
  if (binding.dcc_instance_id != null && (!endpoint || !workerIdentifier(binding.dcc_instance_id))) return;
  return {
    ...worker, repository: binding.repository,
    directory: record(workspace) ? String(workspace.cwd) : undefined,
    baseCommit: record(workspace) ? String(workspace.base_commit) : undefined,
    guest: typeof guest === 'string' ? guest : undefined,
    mcp: typeof endpoint === 'string' ? endpoint : undefined,
    dccInstance: typeof binding.dcc_instance_id === 'string' ? binding.dcc_instance_id : undefined,
  };
}

// Allow preparation to fill in an initially absent checkout and guest, never to replace either.
export function sameRunOwner(a: WorkspaceRun, b: WorkspaceRun): boolean {
  const left = a.execution;
  const right = b.execution;
  return a.id === b.id && a.session === b.session && a.agent === b.agent &&
    (!left ? !right : !!right && left.id === right.id && left.instance === right.instance &&
      left.version === right.version && left.repository === right.repository && left.mcp === right.mcp &&
      left.dccInstance === right.dccInstance && (!left.guest || left.guest === right.guest) &&
      (!left.directory || left.directory === right.directory && left.baseCommit === right.baseCommit));
}

function localDeployment(value: unknown): boolean {
  return record(value) && value.execution_node === 'local' && value.deployment_mode === 'local' &&
    (value.local_fallback == null || value.local_fallback === false) &&
    (value.host_kind === 'shared_service' || value.host_kind === 'desktop_owned');
}

function ordinarySource(value: unknown): boolean {
  return value === 'web' || value === 'api' || value === 'local';
}

// The run index carries the service's admission ledger. Prompt context is caller-supplied.
function admittedLocalAttempts(raw: Record<string, unknown>, run: WorkspaceRun): number[] | undefined {
  if (!localDeployment(raw.deployment_contract) || !Array.isArray(raw.deployment_attempts)) return;
  const attempts = new Set<number>();
  for (const entry of raw.deployment_attempts) {
    if (!record(entry) || typeof entry.attempt !== 'number' || !Number.isSafeInteger(entry.attempt) ||
        entry.attempt < 1 || entry.attempt > run.attempts || attempts.has(entry.attempt) ||
        entry.runtime !== run.agent || !localDeployment(entry.deployment_contract)) return;
    attempts.add(entry.attempt);
  }
  if (attempts.size) return [...attempts];
}

// The service owns ordinary prompts. Mesh prompts additionally identify the worker in
// context.attrs. This is only an index hint. Non-local output also needs a pinned receipt.
function parseRun(raw: unknown, node: WorkspaceNode): WorkspaceRun | undefined {
  if (!record(raw) || !identifier(raw.id) || !identifier(raw.session_id) ||
      !identifier(raw.agent_id) || !identifier(raw.status) || !Number.isSafeInteger(raw.attempts) ||
      (raw.attempts as number) < 0 || raw.local_fallback === true) return;
  const context = record(raw.context) ? raw.context : {};
  const attrs = record(context.attrs) ? context.attrs : {};
  const run: WorkspaceRun = {
    id: raw.id, session: raw.session_id, agent: raw.agent_id, status: raw.status,
    attempts: Number(raw.attempts), uncertain: raw.needs_reconciliation === true ||
      raw.original_outcome_unconfirmed === true,
  };
  if (raw.kind === 'node_execution') {
    const execution = executionBinding(raw, node);
    return execution ? { ...run, execution } : undefined;
  }
  if (raw.kind !== 'prompt' || context.node_binding != null || raw.agent_id === 'node_execution' ||
      (!node.isLocal && node.worker)) return;
  if (raw.source === 'mesh') {
    if (context.app !== 'mesh' || attrs.origin_node_id !== node.id) return;
    const requested = attrs.target_node;
    if (requested != null && requested !== node.id && requested !== 'node:' + node.id &&
        !(node.isLocal && (requested === 'local' || requested === 'self'))) return;
  } else {
    // The pinned session-runs route records ordinary desktop prompts as "web".
    // An unknown source without an explicit target cannot be assigned to this service.
    if (!node.isLocal || context.app === 'mesh' || attrs.origin_node_id != null || attrs.target_node != null) return;
    const ordinary = ordinarySource(raw.source);
    if (!ordinary && (raw.execution_node === null || raw.execution_node === undefined)) return;
    const admitted = ordinary && admittedLocalAttempts(raw, run);
    if (admitted) run.localAttempts = admitted;
  }
  for (const binding of [raw, context, attrs]) {
    if ((binding.execution_node != null && !matchesExecution(node, binding.execution_node)) ||
        (binding.local_fallback != null && binding.local_fallback !== false) ||
        (binding.resolved_node_id != null && binding.resolved_node_id !== node.id) ||
        (binding.resolved_instance_id != null && binding.resolved_instance_id !== node.instance)) return;
  }
  return run;
}

export function workspaceRuns(raw: unknown, node: WorkspaceNode): WorkspaceRun[] {
  if (!canInspectNode(node) || !record(raw) || !Array.isArray(raw.runs)) throw new Error('Unavailable run index');
  const runs = new Map<string, WorkspaceRun>();
  for (const row of raw.runs) {
    const run = parseRun(row, node);
    if (!run) continue;
    const previous = runs.get(run.id);
    if (previous && !sameRunOwner(previous, run)) {
      throw new Error('Conflicting run owner');
    }
    if (!previous || run.attempts > previous.attempts ||
        (run.attempts === previous.attempts && finishedTask(run) && !finishedTask(previous))) {
      runs.set(run.id, run);
    }
  }
  return [...runs.values()];
}

export function workspaceTask(raw: unknown, node: WorkspaceNode, expected: WorkspaceRun): WorkspaceTask {
  // CueMesh replaces worker_id with the scheduler lease owner at claim time.
  // It cannot establish which machine executed a command.
  const run = parseRun(raw, node);
  if (!record(raw) || !canInspectNode(node) || !run || !sameRunOwner(expected, run) ||
      run.attempts !== expected.attempts || run.status !== expected.status) {
    throw new Error('Task identity changed');
  }
  const task: WorkspaceTask = { ...run, uncertain: expected.uncertain || run.uncertain, node };
  if (run.execution) return { ...task, directory: run.execution.directory };
  if (expected.localAttempts && ordinarySource(raw.source)) task.localAttempts = expected.localAttempts;
  const context = record(raw.context) ? raw.context : {};
  const cwd = record(context.workspace) ? context.workspace.cwd : undefined;
  if (opaquePath(cwd)) task.directory = cwd;
  else if (opaquePath(raw.execution_dir)) task.directory = raw.execution_dir;
  if (!node.isLocal && !task.directory) throw new Error('Missing remote directory');
  const attrs = record(context.attrs) ? context.attrs : {};
  if (context.kind === 'dcc' || attrs.gateway_session != null || attrs.dcc_lock != null) {
    if (context.kind !== 'dcc' || !identifier(context.app) || !identifier(attrs.gateway_session) ||
        attrs.dcc_lock !== attrs.gateway_session) throw new Error('Unverified DCC binding');
    task.dcc = {
      app: context.app, instance: attrs.gateway_session,
      pid: Number.isSafeInteger(attrs.pid) && Number(attrs.pid) > 0 ? Number(attrs.pid) : undefined,
      file: typeof attrs.file === 'string' ? attrs.file : undefined,
    };
  }
  return task;
}
