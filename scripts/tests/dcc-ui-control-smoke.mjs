import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

const cliExecutable = process.env.DCCMCP_EXECUTABLE ?? 'dccmcp';

const instanceId = process.env.DCC_MCP_UI_INSTANCE_ID;
const dccType = process.env.DCC_MCP_UI_DCC_TYPE;
if (!instanceId) {
  console.log(JSON.stringify({ status: 'skipped', reason: 'DCC_MCP_UI_INSTANCE_ID is not set' }, null, 2));
  process.exit(0);
}

const sessionId = `desktop-ui-smoke-${Date.now()}`;
const common = ['--no-update-maintenance', '--non-interactive', '--output', 'json', ...(dccType ? ['--dcc-type', dccType] : []), '--instance-id', instanceId, '--agent-session-id', sessionId];
let snapshot;
try {
  const raw = execFileSync(cliExecutable, ['ui-control', 'snapshot', ...common, '--json', JSON.stringify({ session_id: sessionId })], { encoding: 'utf8', timeout: 30_000 });
  snapshot = JSON.parse(raw.split(/\r?\n/).reverse().find((line) => line.trim().startsWith('{')));
  assert.ok(snapshot, 'ui-control snapshot returned no JSON');
  assert.ok(snapshot.snapshot_id || snapshot.observation_id || snapshot.id, 'snapshot has no stable observation id');
  console.log(JSON.stringify({ status: 'snapshot_ok', dcc_type: dccType ?? null, instance_id: instanceId, session_id: sessionId }, null, 2));
} finally {
  try {
    execFileSync(cliExecutable, ['ui-control', 'stop', ...common, '--json', JSON.stringify({ session_id: sessionId })], { encoding: 'utf8', timeout: 15_000 });
  } catch (error) {
    if (snapshot) throw error;
  }
}
