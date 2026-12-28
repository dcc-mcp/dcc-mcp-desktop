/**
 * Verify that a disconnected DCC-CUA writer releases only its own window lease.
 * Run against an explicitly bound disposable DCC Buddy window. This probe never
 * sends input, changes focus, captures the screen or terminates the application.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';

function identity(args, key) {
  const index = args.indexOf(key);
  const value = index < 0 ? 0 : Number(args[index + 1]);
  assert(Number.isSafeInteger(value) && value > 0, 'Provide an exact positive ' + key);
  return value;
}

export function leaseTarget(args) {
  const index = args.indexOf('--runtime');
  assert(index >= 0 && /^\d+\.\d+\.\d+(?:[-+].+)?$/.test(args[index + 1]), 'Provide the attested --runtime');
  return {
    pid: identity(args, '--pid'), hwnd: identity(args, '--hwnd'), runtime: args[index + 1],
  };
}

export function verifyScope(body, { runtime, pid, hwnd }) {
  assert.equal(body.status, 'started');
  assert.equal(body.provider, 'dcc-cua');
  assert.equal(body.runtime_version, runtime);
  assert.equal(body.target?.process_id, pid);
  assert.equal(body.target?.window_handle, hwnd);
  assert(typeof body.task_id === 'string' && body.task_id);
  return body.task_id;
}

export function unpackResult(packet) {
  const result = packet.result ?? packet;
  const body = result.structuredContent ?? result;
  if (packet.error || result.isError || body?.ok === false || body?.type === 'error') {
    const message = typeof packet.error === 'string' ? packet.error : result.content?.[0]?.text;
    const code = packet.error?.code ?? body?.error_code ?? body?.code ??
      message?.match(/^[a-zA-Z0-9_ .:-]{1,120}/)?.[0] ?? 'request_refused';
    throw new Error('DCC-CUA refused a lease request (' + code + ')');
  }
  return body;
}

function connection(transport) {
  const mcp = transport === 'mcp-server';
  const child = spawn('dccmcp', ['cua', '--', transport, '--via', 'host'], {
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'ignore'],
    env: { ...process.env, DCC_CUA_NO_UPDATE_CHECK: '1' },
  });
  const done = new Promise(resolve => {
    child.once('error', () => resolve(-1));
    child.once('close', code => resolve(code));
  });
  const reader = createInterface({ input: child.stdout, crlfDelay: Infinity })[Symbol.asyncIterator]();
  let seq = 0;
  const send = msg => child.stdin.write(JSON.stringify(msg) + '\n');
  const request = async (method, params) => {
    const id = ++seq;
    send(mcp ? { id, jsonrpc: '2.0', method, params } : { id, ...params });
    while (true) {
      const line = await reader.next();
      assert(!line.done, 'DCC-CUA connection closed before its receipt');
      const packet = JSON.parse(line.value);
      if (packet.id == null && mcp) continue;
      assert.equal(String(packet.id), String(id), 'Unexpected response on the scoped connection');
      return unpackResult(packet);
    }
  };
  return {
    async initialize(runtime) {
      if (!mcp) return;
      const hello = await request('initialize', {
        protocolVersion: '2025-03-26', capabilities: {},
        clientInfo: { name: 'DCC Buddy lease regression', version: '1' },
      });
      assert.equal(hello.serverInfo?.version, runtime);
      send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    },
    tool(name, args) { return request('tools/call', { name, arguments: args }); },
    async close() {
      child.stdin.end();
      const timeout = setTimeout(() => child.kill(), 90_000);
      try { assert.equal(await done, 0, 'The owned DCC-CUA client did not finish cleanup'); }
      finally { clearTimeout(timeout); }
    },
  };
}

export async function verifyLeaseHandoff(target, open = connection) {
  const results = [];
  for (const [transport, lost] of [
    ['task-jsonl', true], ['mcp-server', false], ['mcp-server', true], ['task-jsonl', false],
  ]) {
    const client = open(transport);
    try {
      await client.initialize(target.runtime);
      const granted = await client.tool('start_task', {
        application_label: 'DCC Buddy', surface: 'window',
        target_process_id: target.pid, target_window_handle: target.hwnd,
        observation_mode: 'pixels_only', decision_mode: 'program',
        allowed_methods: ['get_window_state', 'snapshot', 'execute_action'],
        allowed_actions: [{ action: 'click', input_kind: 'raw_input', authorization_category: 'raw_input', secret_input: false }],
      });
      const taskId = verifyScope(granted, target);
      if (!lost) {
        const stopped = await client.tool('stop_task', { task_id: taskId });
        assert.equal(stopped.status, 'stopped');
        const cleanup = stopped.cleanup;
        assert.equal(cleanup?.success, true);
        assert.equal(cleanup.cleanup_pending, false);
        // Persistent stdio returns session_stopped directly. A host-managed
        // connection additionally reports completion of the outer connection.
        const session = cleanup.session_cleanup ?? cleanup;
        assert.equal(session.type, 'session_stopped');
        assert.equal(session.success, true);
        assert.equal(session.active, false);
        assert.equal(session.cleanup_pending, false);
        assert.deepEqual(session.cleanup_issues, []);
        if (cleanup.session_cleanup || cleanup.host_connection_completion) {
          assert.equal(cleanup.host_connection_completion?.completed, true);
          assert.equal(cleanup.host_connection_completion?.success, true);
        }
        results.push({ transport, cleanup: 'session_stopped', completed: true });
      } else {
        // Exercise EOF with a live task. The next independent writer must acquire
        // exactly the same PID/HWND without a global interrupt or application restart.
        results.push({ transport, cleanup: 'disconnect' });
      }
    } catch (error) {
      try { await client.close(); }
      catch (cleanup) { throw new AggregateError([error, cleanup], transport + ' request and cleanup failed'); }
      throw error;
    }
    await client.close();
  }
  return results;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const target = leaseTarget(process.argv.slice(2));
  console.log('provider=dcc-cua runtime=' + target.runtime + ' pid=' + target.pid + ' hwnd=' + target.hwnd);
  console.log(JSON.stringify(await verifyLeaseHandoff(target)));
}
