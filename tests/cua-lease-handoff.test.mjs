import assert from 'node:assert/strict';
import { test } from 'node:test';
import { leaseTarget, unpackResult, verifyLeaseHandoff, verifyScope } from '../scripts/tests/cua-lease-handoff.mjs';

const target = leaseTarget(['--pid', '101', '--hwnd', '302', '--runtime', '1.36.1']);
const grant = {
  provider: 'dcc-cua', runtime_version: target.runtime, status: 'started', task_id: 'lease-1',
  target: { process_id: target.pid, window_handle: target.hwnd },
};

test('DCC-CUA lease regression rejects unbound, stale, and denied targets', () => {
  assert.throws(() => leaseTarget([]));
  assert.throws(() => leaseTarget(['--pid', '0', '--hwnd', '4', '--runtime', target.runtime]));
  assert.throws(() => unpackResult({ result: { isError: true } }));
  assert.throws(() => unpackResult({ error: { code: -1 } }));
  assert.equal(verifyScope(unpackResult({ result: { structuredContent: grant } }), target), grant.task_id);
  assert.throws(() => verifyScope(grant, { ...target, pid: 999 }));
  assert.throws(() => verifyScope(grant, { ...target, hwnd: 999 }));
  assert.throws(() => verifyScope({ ...grant, provider: 'unexpected' }, target));
});

test('EOF and normal stop release scoped writers in both directions without sending input', async () => {
  const opens = [];
  const stops = [];
  let held = false;
  const receipts = await verifyLeaseHandoff(target, transport => ({
    async initialize() { assert.equal(held, false); opens.push(transport); },
    async tool(method, args) {
      if (method === 'start_task') {
        assert.equal(args.target_process_id, target.pid);
        assert.equal(args.target_window_handle, target.hwnd);
        held = true;
        return grant;
      }
      assert.equal(method, 'stop_task');
      assert.equal(args.task_id, grant.task_id);
      stops.push(transport);
      held = false;
      const session = {
        type: 'session_stopped', success: true, active: false, cleanup_pending: false, cleanup_issues: [],
      };
      if (transport === 'task-jsonl') return { status: 'stopped', cleanup: session };
      return {
        status: 'stopped',
        cleanup: {
          success: true, cleanup_pending: false, session_cleanup: session,
          host_connection_completion: { completed: true, success: true },
        },
      };
    },
    async close() { held = false; },
  }));
  assert.deepEqual(opens, ['task-jsonl', 'mcp-server', 'mcp-server', 'task-jsonl']);
  assert.deepEqual(stops, ['mcp-server', 'task-jsonl']);
  assert.equal(receipts.length, 4);
  assert.equal(held, false);
});
