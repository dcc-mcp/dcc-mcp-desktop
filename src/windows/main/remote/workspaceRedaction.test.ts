import { expect, it } from 'vitest';
import { parseWorkspaceNodes, workspaceRuns, workspaceTask } from '../../../lib/remoteWorkspace';
import { workspaceEvidence } from '../../../lib/workspaceReceipts';
import { loadOutput, taskMessages, type WorkspaceLink } from './workspaceClient';

const roster = { ok: true, tenant_id: 'qa', nodes: [{
  tenant_id: 'qa', node_id: 'local', instance_id: 'fixture', is_local: true,
  status: 'online', capabilities: ['execution_node:local'], runtimes: ['demo'],
}] };
const [node] = parseWorkspaceNodes(roster);
const run = {
  id: 'run', session_id: 'session', agent_id: 'demo', source: 'web', kind: 'prompt',
  attempts: 1, status: 'failed', execution_dir: '/fixture',
};
const [owner] = workspaceRuns({ runs: [run] }, node);
const task = workspaceTask(run, node, owner);
const grant = {
  id: 'output', file: 'tool-output.txt', run_id: 'run', session_id: 'session',
  read_token: 'qa-read-marker', bytes: 1000, chars: 1000, version: 1, sha256: 'fixture',
};

function fixture(read: WorkspaceLink['read']): WorkspaceLink {
  return {
    scope: 'qa', name: 'Fixture', session: 'session',
    async read(op) {
      if (op.kind === 'workspace' && op.op === 'nodes') return roster;
      if (op.kind === 'workspace' && op.op === 'task') return run;
      return read(op);
    },
  };
}

it('redacts userinfo before clipping a native event title or an original-session message', async () => {
  const content = 'before ' + 'https://' + 'reader:' + 'QA_SEGMENT'.repeat(140) + '@example.invalid/path';
  const event = {
    seq: 1, session_id: 'session', event_type: 'prompt.tool.started', created_at: '2026-01-01T00:00:00Z',
    data: { run_id: 'run', attempt: 1, tool_id: 'tool', tool_transport: 'native', kind: 'commandExecution', title: content },
  };
  const title = workspaceEvidence(task, [event]).commands[0].title!;
  const link = fixture(async () => ({ session_id: 'session', messages: [
    { id: 'reply', session_id: 'session', run_id: 'run', role: 'assistant', content },
  ] }));
  const [reply] = await taskMessages(link, task, new AbortController().signal);
  for (const visible of [title, reply.text]) {
    expect(visible.includes('QA_SEGMENT')).toBe(false);
    expect(visible).toContain('before ');
    expect(visible).toContain('[redacted]');
  }
});

it('withholds unknown partial input even if it contains a separate read grant', async () => {
  const link = fixture(async op => {
    if (op.kind !== 'workspace' || op.op !== 'output') throw new Error('Unexpected fixture request');
    expect(op.start_line).toBe(3);
    expect(op.char_offset).toBe(42);
    return { id: grant.id, file: grant.file, version: 1, start_line: 3, truncated: false,
      lines: ['QA_UNKNOWN ' + grant.read_token + ' QA_SUFFIX', 'complete output'] };
  });
  const result = await loadOutput(link, task, grant, { line: 3, offset: 42 });
  expect(result.text).toBe('[redacted]\ncomplete output');
});

it('keeps multiline redaction local while preserving the exact next read coordinates', async () => {
  const marker = 'QA_PRIVATE';
  const requests: Array<[number, number]> = [];
  const link = fixture(async op => {
    if (op.kind !== 'workspace' || op.op !== 'output') throw new Error('Unexpected fixture request');
    expect(Object.keys(op).sort()).toEqual([
      'artifact_id', 'char_offset', 'kind', 'op', 'read_token', 'session_id', 'start_line',
    ]);
    requests.push([op.start_line, op.char_offset]);
    const common = { id: grant.id, file: grant.file, version: 1, start_line: op.start_line };
    return op.start_line === 0
      ? { ...common, lines: ['build', 'secret="' + marker], truncated: true, next_line: 2, next_char_offset: 0 }
      : { ...common, lines: [marker, marker + '"', 'done'], truncated: false };
  });
  const first = await loadOutput(link, task, grant, { line: 0, offset: 0 });
  expect(first.text).toContain('build');
  expect(JSON.stringify(first).includes(marker)).toBe(false);
  expect(JSON.stringify(first).includes(grant.read_token)).toBe(false);
  const second = await loadOutput(link, task, grant, { ...first.next! });
  expect(second).toEqual({ text: '[redacted]\ndone', next: undefined });
  expect(requests).toEqual([[0, 0], [2, 0]]);
});
