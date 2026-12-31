// JSON on protected stdin. No credential, draft or selection in command arguments.
import { createInterface } from 'node:readline';
import { open } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { incidentKinds } from '../src/lib/clientHealth';
import { summarizeInterfaceActionCoverage } from '../src/lib/interfaceActionCatalog';

class RequestError extends Error {}
const valid = (value: unknown): value is string => typeof value === 'string' && value.length > 0;
function optionalText(value: unknown): string | undefined {
  if (value === undefined) return;
  if (!valid(value)) throw new RequestError('invalid_input');
  return value;
}
const requireInput = (ok: unknown) => { if (!ok) throw new RequestError('invalid_input'); };

async function diagnostics(pid: number, since = 0) {
  const file = process.env.DCC_MCP_DESKTOP_STARTUP_LOG;
  requireInput(Number.isSafeInteger(pid) && pid > 0 && Number.isSafeInteger(since) && since >= 0);
  if (!file || !isAbsolute(file) || /^[\\/]{2}/.test(file)) throw new RequestError('diagnostics_unavailable');
  const fd = await open(file, 'r');
  try {
    const stat = await fd.stat();
    if (!stat.isFile()) throw new RequestError('diagnostics_unavailable');
    const tail = Buffer.alloc(Math.min(stat.size, 128 * 1024));
    await fd.read(tail, 0, tail.length, stat.size - tail.length);
    const incidents = [];
    for (const line of tail.toString('utf8').split(/\r?\n/)) {
      if (!line.startsWith('dcc_buddy_issue ')) continue;
      try {
        const row = JSON.parse(line.slice('dcc_buddy_issue '.length));
        if (row.pid !== pid || !incidentKinds.includes(row.kind) ||
            !Number.isSafeInteger(row.seq) || !Number.isSafeInteger(row.at) || row.at <= since ||
            !Number.isInteger(row.status) || !(row.status === 0 || row.status >= 400 && row.status < 600)) continue;
        incidents.push({ seq: row.seq, at: row.at, kind: row.kind, status: row.status });
      } catch { /* A concurrent writer may still be finishing a record. */ }
    }
    return { pid, truncated: stat.size > tail.length || incidents.length > 32, incidents: incidents.slice(-32) };
  } finally { await fd.close(); }
}

type Request = Record<string, unknown>;
const limit = 65_536;
const contract = {
  version: 1,
  connection: ['origin', 'instanceId', 'token'],
  session: ['agentId', 'sessionId'],
  commands: {
    targets: { scope: 'connection' },
    readiness: { scope: 'connection', readOnly: true, mayConsumeQuota: false },
    inspect: { scope: 'session', readOnly: true, mayConsumeQuota: false,
      permissionStatus: 'policy.fullAccess', agentCanGrant: false },
    select: { scope: 'session', required: ['kind', 'value', 'expectedModel', 'expectedEffort', 'expectedRevision'],
      kinds: ['model', 'effort'], optionalInStream: ['afterRunId'] },
    switch: { scope: 'session', streamOnly: true, destination: 'existing-session' },
    cancel: { scope: 'session', streamOnly: true, required: ['id'], target: 'pending-selection' },
    reconcile: { scope: 'session', streamOnly: true, required: ['id'], target: 'pending-selection' },
    restrict: { scope: 'session', required: ['expectedRevision'], ifNative: ['expectedMode'] },
    preflight: { scope: 'session', required: ['expectedModel', 'expectedEffort', 'expectedRevision'],
      ifNative: ['expectedMode'], mayConsumeQuota: false, readOnly: true },
    submit: { scope: 'session', required: ['text', 'requestId', 'expectedModel', 'expectedRevision'],
      optional: ['expectedEffort'], ifNative: ['expectedMode'], mayConsumeQuota: true },
    observe: { scope: 'session', required: ['runId'] },
    diagnostics: { scope: 'process', required: ['pid'], optional: ['since'], singleOnly: true },
  },
};

async function connect(request: Request) {
  const { origin, instanceId, token } = request;
  if (!valid(origin) || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) ||
      !valid(token) || /[\r\n]/.test(token) || !valid(instanceId)) throw new RequestError('invalid_input');
  const verifyInstance = async () => {
    const res = await fetch(origin + '/api/v1/daemon/status', {
      headers: { Authorization: 'Bearer ' + token }, redirect: 'error', signal: AbortSignal.timeout(5000),
    });
    if (res.status === 401 || res.status === 403) throw new RequestError('forbidden');
    if (!res.ok) throw new RequestError('service_unavailable');
    const status = await res.json();
    if (status.product !== 'CueMesh' || status.instance_id !== instanceId || status.status !== 'running') {
      throw new RequestError('instance_mismatch');
    }
    return {
      instanceId,
      product: 'CueMesh' as const,
      version: typeof status.version === 'string' && status.version.length > 0 ? status.version : null,
      status: 'running' as const,
    };
  };
  // Keep informational startup output off the machine-readable stream.
  console.info = console.error;
  const { CueMeshClient } = await import('../src/api/cuemeshClient');
  const { agentDirectory, AgentControl } = await import('../src/api/agentControl');
  const { checkScheduler, SessionOperationError } = await import('../src/api/agentSession');
  const { SessionPolicyError } = await import('../src/api/sessionPolicy');
  const client = new CueMeshClient(origin, origin, token);
  let active: InstanceType<typeof AgentControl> | undefined;
  return async (entry: Request, stream: boolean) => {
    const { operation, sessionId, agentId, runId, id, expectedRevision } = entry;
    const expectedMode = optionalText(entry.expectedMode);
    try {
      if (typeof operation !== 'string' || !Object.hasOwn(contract.commands, operation)) {
        throw new RequestError('invalid_input');
      }
      const daemon = await verifyInstance();
      if (operation === 'targets') return { agents: await agentDirectory(client) };
      if (operation === 'readiness') {
        const issues: Array<{ code: string; scope: 'scheduler' | 'runtime'; target?: string; action: string }> = [];
        const [scheduler, entries] = await Promise.all([
          checkScheduler(client, instanceId).then(h => h.state).catch(() => 'unavailable' as const),
          agentDirectory(client),
        ]);
        if (scheduler !== 'advancing') {
          issues.push({
            code: 'scheduler_unavailable',
            scope: 'scheduler',
            action: 'Wait for the CueMesh scheduler to advance or inspect daemon logs.',
          });
        }
        let available = 0;
        let checking = 0;
        let unavailable = 0;
        for (const entry of entries) {
          if (entry.available) {
            available += 1;
          } else if (entry.checking) {
            checking += 1;
            issues.push({
              code: 'runtime_checking',
              scope: 'runtime',
              target: entry.agentId,
              action: 'Wait for runtime discovery to finish and retry readiness.',
            });
          } else {
            unavailable += 1;
            issues.push({
              code: 'runtime_unavailable',
              scope: 'runtime',
              target: entry.agentId,
              action: 'Check local runtime configuration and availability in Desktop settings.',
            });
          }
        }
        return {
          evidenceTier: 'live_connection' as const,
          readOnly: true as const,
          mutatedState: false as const,
          connection: { ...daemon, scheduler },
          runtime: { total: entries.length, available, checking, unavailable, entries },
          capabilities: summarizeInterfaceActionCoverage(),
          issues,
        };
      }
      if (!valid(agentId) || !valid(sessionId)) throw new RequestError('invalid_input');
      const control = active ?? new AgentControl(client, agentId, sessionId, instanceId);
      if (operation === 'switch' && stream) {
        const view = await control.switchTo(agentId, sessionId);
        active = control;
        return view;
      }
      active = control;
      const api = active.session;
      if (!active.owns(agentId, sessionId)) throw new RequestError('stale');
      if (operation === 'observe' && valid(runId)) return await api.observe(runId);
      if (operation === 'cancel' && stream && valid(id)) return active.cancel(id);
      if (operation === 'reconcile' && stream && valid(id)) return await active.reconcile(id);
      if (operation === 'restrict' && typeof expectedRevision === 'number') {
        if (active.hasPending()) throw new RequestError('busy');
        return await api.restrict(expectedRevision, expectedMode);
      }
      await client.listRuntimes();
      if (operation === 'inspect') {
        const state = await active.inspect();
        const scheduler = await checkScheduler(client, instanceId).then(h => h.state).catch(() => 'unverified');
        return { ...state, scheduler };
      }
      if (operation === 'select') {
        const { kind, expectedModel, value } = entry;
        const afterRunId = optionalText(entry.afterRunId);
        const expectedEffort = entry.expectedEffort === null ? null : optionalText(entry.expectedEffort);
        if ((kind !== 'model' && kind !== 'effort') || !valid(value) || !valid(expectedModel) ||
            expectedEffort === undefined || typeof expectedRevision !== 'number' ||
            (afterRunId && !stream)) throw new RequestError('invalid_input');
        return await active.select({ kind, expectedModel, expectedEffort, expectedRevision, value }, afterRunId);
      }
      if ((operation === 'preflight' || operation === 'submit') &&
          valid(entry.expectedModel) && typeof expectedRevision === 'number') {
        if (active.hasPending()) throw new RequestError('busy');
        const expectedEffort = entry.expectedEffort === null ? null : optionalText(entry.expectedEffort);
        if (operation === 'preflight') {
          if ('text' in entry || 'requestId' in entry || expectedEffort === undefined) throw new RequestError('invalid_input');
          return await api.preflight({ expectedModel: entry.expectedModel, expectedEffort, expectedRevision, expectedMode });
        }
        if (!valid(entry.text) || !valid(entry.requestId)) throw new RequestError('invalid_input');
        return await api.submit(entry.text, entry.requestId, entry.expectedModel, expectedRevision, expectedMode, expectedEffort);
      }
      throw new RequestError('invalid_input');
    } catch (error) {
      if (error instanceof SessionOperationError || error instanceof SessionPolicyError) throw new RequestError(error.code);
      throw error;
    }
  };
}

function failure(error: unknown) {
  const code = error instanceof RequestError ? error.message : error instanceof SyntaxError ? 'invalid_input' : 'unavailable';
  return { ok: false, code };
}

async function main() {
  if (process.argv.includes('--stream')) {
    let invoke: Awaited<ReturnType<typeof connect>> | undefined;
    const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
    for await (const line of lines) {
      let output;
      try {
        requireInput(line.length <= limit);
        const request = JSON.parse(line);
        if (request?.operation === 'describe') output = { ok: true, result: contract };
        else {
          if (!invoke) invoke = await connect(request);
          else if (['origin', 'token', 'instanceId'].some(key => key in request)) throw new RequestError('already_bound');
          output = { ok: true, result: await invoke(request, true) };
        }
      } catch (error) {
        output = failure(error);
      }
      await new Promise<void>(resolve => process.stdout.write(JSON.stringify(output) + '\n', () => resolve()));
    }
    return;
  }
  let input = '';
  for await (const part of process.stdin.setEncoding('utf8')) {
    input += part;
    requireInput(input.length <= limit);
  }
  const request = JSON.parse(input);
  if (request?.operation === 'describe') return contract;
  if (request?.operation === 'diagnostics') return diagnostics(request.pid, request.since);
  return (await connect(request))(request, false);
}

function finish(value: object, code: number) {
  process.stdout.write(JSON.stringify(value) + '\n', () => process.exit(code));
}

main().then(result => {
  if (result === undefined) process.exit(0);
  else finish({ ok: true, result }, 0);
}).catch(error => finish(failure(error), 1));
