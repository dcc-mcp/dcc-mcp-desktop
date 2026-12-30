// One JSON request on stdin, one JSON result. No credential or prompt in argv.
import { open } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { incidentKinds } from '../src/lib/clientHealth';

class RequestError extends Error {}
const valid = (value: unknown): value is string => typeof value === 'string' && value.length > 0;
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

async function main() {
  let input = '';
  for await (const part of process.stdin.setEncoding('utf8')) {
    input += part;
    requireInput(input.length <= 65536);
  }
  const request = JSON.parse(input);
  if (request.operation === 'diagnostics') return diagnostics(request.pid, request.since);
  const { origin, instanceId, token, sessionId, agentId, operation } = request;
  requireInput(valid(origin) && /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) &&
    valid(token) && !/[\r\n]/.test(token) && valid(instanceId) && valid(agentId) && valid(sessionId));
  requireInput(['inspect', 'restrict', 'submit', 'observe'].includes(operation));
  const res = await fetch(origin + '/api/v1/daemon/status', {
    headers: { Authorization: 'Bearer ' + token }, redirect: 'error', signal: AbortSignal.timeout(5000),
  });
  if (res.status === 401 || res.status === 403) throw new RequestError('forbidden');
  if (!res.ok) throw new RequestError('service_unavailable');
  const status = await res.json();
  if (status.product !== 'CueMesh' || status.instance_id !== instanceId || status.status !== 'running') {
    throw new RequestError('instance_mismatch');
  }
  // Keep informational startup output off the machine-readable stream.
  console.info = console.error;
  const { CueMeshClient } = await import('../src/api/cuemeshClient');
  const { agentSession, checkScheduler, SessionOperationError } = await import('../src/api/agentSession');
  const client = new CueMeshClient(origin, origin, token);
  const api = agentSession(client, {
    sessionId, agentId, connectionRevision: client.getConnectionRevision(),
  }, instanceId);
  try {
    if (operation === 'observe') return await api.observe(request.runId);
    if (operation === 'restrict') return await api.restrict(request.expectedRevision, request.expectedMode);
    await client.listRuntimes();
    if (operation === 'inspect') {
      const state = await api.inspect();
      const scheduler = await checkScheduler(client, instanceId).then(h => h.state).catch(() => 'unverified');
      return { ...state, scheduler };
    }
    requireInput(valid(request.text) && valid(request.requestId) && valid(request.expectedModel));
    return await api.submit(request.text, request.requestId, request.expectedModel,
      request.expectedRevision, request.expectedMode);
  } catch (error) {
    if (error instanceof SessionOperationError) throw new RequestError(error.code);
    throw error;
  }
}

function finish(value: object, code: number) {
  process.stdout.write(JSON.stringify(value) + '\n', () => process.exit(code));
}

main().then(result => finish({ ok: true, result }, 0)).catch(error => {
  const code = error instanceof RequestError ? error.message : error instanceof SyntaxError ? 'invalid_input' : 'unavailable';
  finish({ ok: false, code }, 1);
});
